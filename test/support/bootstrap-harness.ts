import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { startBootstrap } from '../../src/modules/identity/application/bootstrap.ts';
import type { BootstrapDeps } from '../../src/modules/identity/application/bootstrap.ts';
import type {
  ChallengeContext,
  ChallengePurpose,
  ChallengeStore,
  IdentityTransaction,
  UnitOfWork,
  WebAuthnCeremonies,
} from '../../src/modules/identity/application/ports.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { createFakeMemberDirectory } from './identity-fakes.ts';

/** Faux en mémoire des ports du bootstrap : jamais `vi.mock`, jamais PostgreSQL. */
export const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');
export const ADMIN_ORIGIN = 'https://admin.prosperity.test:8443';
export const SECRET = 'bootstrap-secret-0123456789-abcdef';
export const WRONG_SECRET = 'wrong-secret-'.repeat(3);
export const NEW_MEMBER = '01900000-0000-7000-8000-0000000000aa';
export const INPUT = { householdName: 'Foyer', displayName: 'Alice', email: 'alice@example.test' };

type Verification = Awaited<ReturnType<WebAuthnCeremonies['verifyRegistration']>>;

export interface IssuedChallenge {
  readonly challenge: string;
  readonly purpose: ChallengePurpose;
  readonly context: ChallengeContext;
  readonly expiresAt: Temporal.Instant;
  consumed: boolean;
}

export interface Harness {
  readonly deps: BootstrapDeps;
  readonly clock: FixedClock;
  readonly issued: IssuedChallenge[];
  /** Écritures de la transaction, dans l'ordre, et nombre de transactions ouvertes. */
  readonly writes: unknown[];
  readonly transactions: { opened: number };
  readonly registrations: Parameters<WebAuthnCeremonies['registrationOptions']>[0][];
  readonly verifications: Parameters<WebAuthnCeremonies['verifyRegistration']>[0][];
  readonly reservations: { count: number };
}

export interface HarnessOptions {
  readonly household?: boolean;
  /** `null` : aucun secret configuré. */
  readonly secret?: string | null;
  readonly verification?: Verification;
  /** La transaction trouve déjà un foyer (finalisation concurrente). */
  readonly householdTaken?: boolean;
}

const VERIFIED: Verification = {
  verified: true,
  credential: {
    id: 'credential-alice',
    publicKey: new Uint8Array([1, 2, 3]),
    counter: 0,
    transports: ['internal'],
  },
  backedUp: true,
  deviceType: 'multiDevice',
};

export function fakeChallenges(issued: IssuedChallenge[]): ChallengeStore {
  return {
    save: (challenge) => {
      issued.push({ ...challenge, consumed: false });
      return Promise.resolve();
    },
    consume: (challenge, purpose, now) => {
      const found = issued.find(
        (entry) =>
          entry.challenge === challenge &&
          entry.purpose === purpose &&
          !entry.consumed &&
          entry.expiresAt.epochMilliseconds > now.epochMilliseconds,
      );
      if (found === undefined) {
        return Promise.resolve(undefined);
      }
      found.consumed = true;
      return Promise.resolve(found.context);
    },
  };
}

/** Le bootstrap n'invite personne : toute lecture ou écriture d'invitation est un bogue. */
function rejectedInvitations(): Promise<never> {
  return Promise.reject(new Error('invitations non utilisées par le bootstrap'));
}

function fakeUnitOfWork(
  options: HarnessOptions,
  h: Pick<Harness, 'writes' | 'transactions' | 'reservations'>,
): UnitOfWork {
  const tx: IdentityTransaction = {
    createHousehold: (input) => {
      if (options.householdTaken === true) {
        return Promise.resolve(false);
      }
      h.writes.push({ household: { name: input.name, at: input.initializedAt.toString() } });
      return Promise.resolve(true);
    },
    createMember: (member) => {
      h.writes.push({ member: { ...member, createdAt: member.createdAt.toString() } });
      return Promise.resolve();
    },
    addPasskey: (passkey) => {
      h.writes.push({ passkey: { ...passkey, createdAt: passkey.createdAt.toString() } });
      return Promise.resolve();
    },
    audit: {
      append: (entry) => {
        h.writes.push({ audit: { ...entry, occurredAt: entry.occurredAt.toString() } });
        return Promise.resolve();
      },
    },
    invitations: {
      create: rejectedInvitations,
      list: rejectedInvitations,
      findById: rejectedInvitations,
      findByCodeHash: rejectedInvitations,
      revoke: rejectedInvitations,
      consume: rejectedInvitations,
      isEmailTaken: rejectedInvitations,
    },
  };
  return {
    reserveMemberId: () => {
      h.reservations.count += 1;
      return Promise.resolve(NEW_MEMBER);
    },
    transact: (work) => {
      h.transactions.opened += 1;
      return work(tx);
    },
  };
}

export function harness(options: HarnessOptions = {}): Harness {
  const clock = fixedClock(NOW);
  const issued: IssuedChallenge[] = [];
  const writes: unknown[] = [];
  const transactions = { opened: 0 };
  const reservations = { count: 0 };
  const registrations: Harness['registrations'] = [];
  const verifications: Harness['verifications'] = [];
  let challengeCount = 0;
  const ceremonies: WebAuthnCeremonies = {
    authenticationOptions: () => Promise.reject(new Error('authentification non utilisée ici')),
    verifyAuthentication: () => Promise.reject(new Error('authentification non utilisée ici')),
    registrationOptions: (input) => {
      registrations.push(input);
      challengeCount += 1;
      return Promise.resolve({
        challenge: `challenge-${String(challengeCount)}`,
        rp: { name: 'Prosperity' },
        user: { id: 'u', name: input.userName, displayName: input.displayName },
        pubKeyCredParams: [],
      });
    },
    verifyRegistration: (input) => {
      verifications.push(input);
      return Promise.resolve(options.verification ?? VERIFIED);
    },
  };
  return {
    clock,
    issued,
    writes,
    transactions,
    registrations,
    verifications,
    reservations,
    deps: {
      ceremonies,
      challenges: fakeChallenges(issued),
      directory: createFakeMemberDirectory(
        options.household === true ? { household: { name: 'Existant', currency: 'EUR' } } : {},
      ),
      unitOfWork: fakeUnitOfWork(options, { writes, transactions, reservations }),
      clock,
      bootstrapSecret: options.secret === null ? undefined : (options.secret ?? SECRET),
      adminOrigin: ADMIN_ORIGIN,
    },
  };
}

/** Réponse d'enrôlement d'un navigateur au défi `challenge`. */
export function enrolment(challenge: string): RegistrationResponseJSON {
  return {
    id: 'credential-alice',
    rawId: 'credential-alice',
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge })).toString(
        'base64url',
      ),
      attestationObject: 'attestation',
    },
  };
}

export async function start(h: Harness, secret = SECRET) {
  return startBootstrap(h.deps, { secret, input: INPUT });
}
