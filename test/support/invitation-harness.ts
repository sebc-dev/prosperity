import { createHash } from 'node:crypto';
import type { InvitationDeps } from '../../src/modules/identity/application/invitations.ts';
import type {
  CodeHash,
  IdentityTransaction,
  InvitationRecord,
  InvitationStore,
  UnitOfWork,
  VerifiedRegistration,
  WebAuthnCeremonies,
} from '../../src/modules/identity/application/ports.ts';
import {
  redeemInvitation,
  checkCode,
  createInvitation,
} from '../../src/modules/identity/application/invitations.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { fakeChallenges } from './bootstrap-harness.ts';
import type { IssuedChallenge } from './bootstrap-harness.ts';
import { enrolment } from './bootstrap-harness.ts';
import { createFakeMemberDirectory } from './identity-fakes.ts';

/** Faux en mémoire des ports des invitations : jamais `vi.mock`, jamais PostgreSQL. */
export const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');
export const PUBLIC_ORIGIN = 'https://prosperity.test';
export const ADMIN = '01900000-0000-7000-8000-0000000000ad';
export const MEMBER = '01900000-0000-7000-8000-0000000000bb';
export const NEW_MEMBER = '01900000-0000-7000-8000-0000000000cc';

type Verification = VerifiedRegistration;

const VERIFIED: Verification = {
  verified: true,
  credential: {
    id: 'credential-bob',
    publicKey: new Uint8Array([4, 5, 6]),
    counter: 0,
    transports: ['internal'],
  },
  backedUp: false,
  deviceType: 'singleDevice',
};

interface StoredInvitation extends Omit<InvitationRecord, 'revokedAt' | 'consumedAt'> {
  readonly hash: string;
  revokedAt: Temporal.Instant | undefined;
  consumedAt: Temporal.Instant | undefined;
}

export interface InvitationHarness {
  readonly deps: InvitationDeps;
  readonly clock: FixedClock;
  readonly stored: StoredInvitation[];
  readonly issued: IssuedChallenge[];
  /** Écritures de la transaction, dans l'ordre, et nombre de transactions ouvertes. */
  readonly writes: unknown[];
  readonly transactions: { opened: number };
  readonly consumptions: { codeHash: string; consumedBy: string; now: string }[];
  readonly registrations: Parameters<WebAuthnCeremonies['registrationOptions']>[0][];
  readonly verifications: Parameters<WebAuthnCeremonies['verifyRegistration']>[0][];
  readonly reservations: { count: number };
}

export interface InvitationHarnessOptions {
  readonly verification?: Verification;
  /** Un membre porte déjà cette étiquette d'email. */
  readonly takenEmail?: string;
}

export function hexHash(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

function toHex(hash: CodeHash): string {
  return Buffer.from(hash).toString('hex');
}

function recordOf(entry: StoredInvitation): InvitationRecord {
  return {
    id: entry.id,
    emailLabel: entry.emailLabel,
    displayName: entry.displayName,
    createdBy: entry.createdBy,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    revokedAt: entry.revokedAt,
    consumedAt: entry.consumedAt,
  };
}

function usable(entry: StoredInvitation, now: Temporal.Instant): boolean {
  return (
    entry.consumedAt === undefined &&
    entry.revokedAt === undefined &&
    Temporal.Instant.compare(entry.expiresAt, now) > 0
  );
}

function fakeStore(
  options: InvitationHarnessOptions,
  h: Pick<InvitationHarness, 'stored' | 'consumptions'>,
): InvitationStore {
  const { stored } = h;
  return {
    create: (input) => {
      const id = `invitation-${String(stored.length + 1)}`;
      stored.push({
        id,
        hash: toHex(input.codeHash),
        emailLabel: input.emailLabel,
        displayName: input.displayName,
        createdBy: input.createdBy,
        createdAt: input.createdAt,
        expiresAt: input.expiresAt,
        revokedAt: undefined,
        consumedAt: undefined,
      });
      return Promise.resolve({ id });
    },
    list: () => Promise.resolve(stored.map(recordOf).toReversed()),
    findById: (id) => {
      const found = stored.find((entry) => entry.id === id);
      return Promise.resolve(found === undefined ? undefined : recordOf(found));
    },
    findByCodeHash: (codeHash) => {
      const found = stored.find((entry) => entry.hash === toHex(codeHash));
      return Promise.resolve(found === undefined ? undefined : recordOf(found));
    },
    revoke: (id, _revokedBy, now) => {
      const found = stored.find((entry) => entry.id === id);
      if (found === undefined || found.consumedAt !== undefined || found.revokedAt !== undefined) {
        return Promise.resolve(false);
      }
      found.revokedAt = now;
      return Promise.resolve(true);
    },
    consume: (codeHash, consumedBy, now) => {
      h.consumptions.push({ codeHash: toHex(codeHash), consumedBy, now: now.toString() });
      const found = stored.find((entry) => entry.hash === toHex(codeHash));
      if (found === undefined || !usable(found, now)) {
        return Promise.resolve(undefined);
      }
      found.consumedAt = now;
      return Promise.resolve({
        id: found.id,
        emailLabel: found.emailLabel,
        displayName: found.displayName,
      });
    },
    isEmailTaken: (email) => Promise.resolve(email === options.takenEmail),
  };
}

function fakeUnitOfWork(
  store: InvitationStore,
  h: Pick<InvitationHarness, 'writes' | 'transactions' | 'reservations'>,
): UnitOfWork {
  const tx: IdentityTransaction = {
    createHousehold: () => Promise.reject(new Error('foyer non utilisé par les invitations')),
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
    invitations: store,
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

function fakeCeremonies(
  options: InvitationHarnessOptions,
  h: Pick<InvitationHarness, 'registrations' | 'verifications'>,
): WebAuthnCeremonies {
  let challengeCount = 0;
  return {
    authenticationOptions: () => Promise.reject(new Error('authentification non utilisée ici')),
    verifyAuthentication: () => Promise.reject(new Error('authentification non utilisée ici')),
    registrationOptions: (input) => {
      h.registrations.push(input);
      challengeCount += 1;
      return Promise.resolve({
        challenge: `challenge-${String(challengeCount)}`,
        rp: { name: 'Prosperity' },
        user: { id: 'u', name: input.userName, displayName: input.displayName },
        pubKeyCredParams: [],
      });
    },
    verifyRegistration: (input) => {
      h.verifications.push(input);
      return Promise.resolve(options.verification ?? VERIFIED);
    },
  };
}

export function invitationHarness(options: InvitationHarnessOptions = {}): InvitationHarness {
  const clock = fixedClock(NOW);
  const state: Omit<InvitationHarness, 'deps' | 'clock'> = {
    stored: [],
    issued: [],
    writes: [],
    transactions: { opened: 0 },
    consumptions: [],
    registrations: [],
    verifications: [],
    reservations: { count: 0 },
  };
  const store = fakeStore(options, state);
  return {
    ...state,
    clock,
    deps: {
      ceremonies: fakeCeremonies(options, state),
      challenges: fakeChallenges(state.issued),
      directory: createFakeMemberDirectory({
        members: [
          { id: ADMIN, displayName: 'Alice', role: 'admin' },
          { id: MEMBER, displayName: 'Bob', role: 'member' },
          { id: 'revoked-admin', displayName: 'Carl', role: 'admin', status: 'revoked' },
        ],
      }),
      invitations: store,
      unitOfWork: fakeUnitOfWork(store, state),
      clock,
    },
  };
}

export const ADMIN_ACTOR = { memberId: ADMIN, role: 'admin' } as const;
export const INPUT = { emailLabel: 'bob@example.test', displayName: 'Bob' };
export const UNUSABLE = { ok: false, error: 'invitation-unusable' };

/** Crée une invitation par l'admin et rend son code. */
export async function issue(h: InvitationHarness, input = INPUT): Promise<string> {
  const created = await createInvitation(h.deps, ADMIN_ACTOR, input);
  if (!created.ok) {
    throw new Error(`invitation refusée : ${created.error}`);
  }
  return created.value.code;
}

/** Contrôle un code valide et rend le défi d'enrôlement émis. */
export async function challengeFor(h: InvitationHarness, code: string): Promise<string> {
  const checked = await checkCode(h.deps, code);
  if (!checked.ok) {
    throw new Error(`code refusé : ${checked.error}`);
  }
  return checked.value.challenge;
}

/** Contrôle puis consomme un code valide. */
export async function enrol(h: InvitationHarness, code: string) {
  return redeemInvitation(h.deps, enrolment(await challengeFor(h, code)), PUBLIC_ORIGIN);
}
