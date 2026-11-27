import type { ReattachmentDeps } from '../../src/modules/identity/application/reattachment.ts';
import type {
  ReattachmentMember,
  ReattachmentRecord,
  ReattachmentStore,
  ReattachmentUnitOfWork,
  VerifiedRegistration,
  WebAuthnCeremonies,
} from '../../src/modules/identity/application/ports.ts';
import {
  checkReattachmentCode,
  issueReattachmentLink,
  redeemReattachmentLink,
} from '../../src/modules/identity/application/reattachment.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { fakeChallenges, enrolment } from './bootstrap-harness.ts';
import type { IssuedChallenge } from './bootstrap-harness.ts';
import { createFakeMemberDirectory } from './identity-fakes.ts';

/** Faux en mémoire des ports du rattachement : jamais `vi.mock`, jamais PostgreSQL. */
export const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');
export const PUBLIC_ORIGIN = 'https://prosperity.test';
export const ADMIN = '01900000-0000-7000-8000-0000000000ad';
export const BOB = '01900000-0000-7000-8000-0000000000bb';
export const CAROL = '01900000-0000-7000-8000-0000000000cc';

const VERIFIED: VerifiedRegistration = {
  verified: true,
  credential: {
    id: 'credential-new',
    publicKey: new Uint8Array([7, 8, 9]),
    counter: 0,
    transports: ['usb'],
  },
  backedUp: false,
  deviceType: 'singleDevice',
};

interface StoredLink extends ReattachmentRecord {
  readonly hash: string;
  revokedAt: Temporal.Instant | undefined;
  consumedAt: Temporal.Instant | undefined;
}

export interface ReattachmentHarness {
  readonly deps: ReattachmentDeps;
  readonly clock: FixedClock;
  readonly links: StoredLink[];
  readonly members: Map<string, ReattachmentMember>;
  readonly issued: IssuedChallenge[];
  /** Écritures de la transaction, dans l'ordre, et nombre de transactions ouvertes. */
  readonly writes: unknown[];
  readonly transactions: { opened: number };
  readonly registrations: Parameters<WebAuthnCeremonies['registrationOptions']>[0][];
  readonly verifications: Parameters<WebAuthnCeremonies['verifyRegistration']>[0][];
}

type State = Omit<ReattachmentHarness, 'deps' | 'clock'>;

function usable(link: StoredLink, now: Temporal.Instant): boolean {
  return (
    link.consumedAt === undefined &&
    link.revokedAt === undefined &&
    Temporal.Instant.compare(link.expiresAt, now) > 0
  );
}

function memberReads(
  state: Pick<State, 'members' | 'writes'>,
): Pick<ReattachmentStore, 'findMember' | 'lockMember'> {
  return {
    findMember: (memberId) => Promise.resolve(state.members.get(memberId)),
    lockMember: (memberId) => {
      state.writes.push({ lock: memberId });
      return Promise.resolve(state.members.get(memberId));
    },
  };
}

function linkReads(
  links: StoredLink[],
): Pick<ReattachmentStore, 'create' | 'findById' | 'findByCodeHash'> {
  return {
    create: (input) => {
      const id = `link-${String(links.length + 1)}`;
      links.push({
        ...input,
        id,
        hash: Buffer.from(input.codeHash).toString('hex'),
        revokedAt: undefined,
        consumedAt: undefined,
      });
      return Promise.resolve({ id });
    },
    findById: (id) => Promise.resolve(links.find((link) => link.id === id)),
    findByCodeHash: (codeHash) =>
      Promise.resolve(links.find((link) => link.hash === Buffer.from(codeHash).toString('hex'))),
  };
}

function transitions(state: State): Pick<ReattachmentStore, 'revoke' | 'consume' | 'reactivate'> {
  return {
    revoke: (id, now) => {
      const found = state.links.find((link) => link.id === id);
      if (found === undefined || found.consumedAt !== undefined || found.revokedAt !== undefined) {
        return Promise.resolve(false);
      }
      found.revokedAt = now;
      return Promise.resolve(true);
    },
    consume: (codeHash, memberId, now) => {
      const hash = Buffer.from(codeHash).toString('hex');
      state.writes.push({ consume: { hash, memberId, now: now.toString() } });
      const found = state.links.find((link) => link.hash === hash && link.memberId === memberId);
      if (found === undefined || !usable(found, now)) {
        return Promise.resolve(undefined);
      }
      found.consumedAt = now;
      return Promise.resolve({ id: found.id, purpose: found.purpose });
    },
    reactivate: (memberId) => {
      state.writes.push({ reactivate: memberId });
      const member = state.members.get(memberId);
      if (member !== undefined) {
        state.members.set(memberId, { ...member, status: 'active' });
      }
      return Promise.resolve();
    },
  };
}

function fakeUnitOfWork(state: State): ReattachmentUnitOfWork {
  const reattachments: ReattachmentStore = {
    ...memberReads(state),
    ...linkReads(state.links),
    ...transitions(state),
  };
  return {
    transact: (work) => {
      state.transactions.opened += 1;
      return work({
        reattachments,
        addPasskey: (passkey) => {
          state.writes.push({ passkey: { ...passkey, createdAt: passkey.createdAt.toString() } });
          return Promise.resolve();
        },
        audit: {
          append: (entry) => {
            state.writes.push({ audit: { ...entry, occurredAt: entry.occurredAt.toString() } });
            return Promise.resolve();
          },
        },
      });
    },
  };
}

function fakeCeremonies(
  state: Pick<State, 'registrations' | 'verifications'>,
  verification: VerifiedRegistration,
): WebAuthnCeremonies {
  let challengeCount = 0;
  return {
    authenticationOptions: () => Promise.reject(new Error('authentification non utilisée ici')),
    verifyAuthentication: () => Promise.reject(new Error('authentification non utilisée ici')),
    registrationOptions: (input) => {
      state.registrations.push(input);
      challengeCount += 1;
      return Promise.resolve({
        challenge: `challenge-${String(challengeCount)}`,
        rp: { name: 'Prosperity' },
        user: { id: 'u', name: input.userName, displayName: input.displayName },
        pubKeyCredParams: [],
      });
    },
    verifyRegistration: (input) => {
      state.verifications.push(input);
      return Promise.resolve(verification);
    },
  };
}

export function reattachmentHarness(
  options: { readonly verification?: VerifiedRegistration } = {},
): ReattachmentHarness {
  const clock = fixedClock(NOW);
  const state: State = {
    links: [],
    members: new Map([
      [ADMIN, { id: ADMIN, displayName: 'Alice', email: 'alice@example.test', status: 'active' }],
      [BOB, { id: BOB, displayName: 'Bob', email: 'bob@example.test', status: 'active' }],
      [CAROL, { id: CAROL, displayName: 'Carol', email: 'carol@example.test', status: 'revoked' }],
    ]),
    issued: [],
    writes: [],
    transactions: { opened: 0 },
    registrations: [],
    verifications: [],
  };
  const unitOfWork = fakeUnitOfWork(state);
  return {
    ...state,
    clock,
    deps: {
      ceremonies: fakeCeremonies(state, options.verification ?? VERIFIED),
      challenges: fakeChallenges(state.issued),
      directory: createFakeMemberDirectory({
        members: [
          { id: ADMIN, displayName: 'Alice', role: 'admin' },
          { id: BOB, displayName: 'Bob', role: 'member' },
          { id: 'revoked-admin', displayName: 'Dora', role: 'admin', status: 'revoked' },
        ],
      }),
      passkeys: { listActiveCredentialIds: () => Promise.resolve(['credential-bob']) },
      reattachments: {
        ...memberReads(state),
        ...linkReads(state.links),
        ...transitions(state),
      },
      unitOfWork,
      clock,
    },
  };
}

export const ADMIN_ISSUER = { kind: 'member', actor: { memberId: ADMIN, role: 'admin' } } as const;
export const CLI_ISSUER = { kind: 'cli' } as const;
export const UNUSABLE = { ok: false, error: 'invitation-unusable' };

/** Émet un lien pour `memberId` et rend son code ; lève si l'émission est refusée. */
export async function issue(
  h: ReattachmentHarness,
  purpose: 'new_device' | 'reactivation',
  memberId = purpose === 'reactivation' ? CAROL : BOB,
  hours?: number,
): Promise<string> {
  const created = await issueReattachmentLink(h.deps, ADMIN_ISSUER, memberId, {
    purpose,
    ...(hours === undefined ? {} : { hours }),
  });
  if (!created.ok) {
    throw new Error(`lien refusé : ${created.error}`);
  }
  return created.value.code;
}

/** Contrôle un code valide et rend le défi d'enrôlement émis. */
export async function challengeFor(h: ReattachmentHarness, code: string): Promise<string> {
  const checked = await checkReattachmentCode(h.deps, code);
  if (!checked.ok) {
    throw new Error(`code refusé : ${checked.error}`);
  }
  return checked.value.challenge;
}

/** Contrôle puis consomme un code valide. */
export async function enrol(h: ReattachmentHarness, code: string) {
  return redeemReattachmentLink(h.deps, enrolment(await challengeFor(h, code)), PUBLIC_ORIGIN);
}
