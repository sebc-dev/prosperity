import { Buffer } from 'node:buffer';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { AdminSessionDeps, RosterEntry } from '../../src/modules/identity/public.ts';
import type {
  AdminSessionStore,
  ChallengePurpose,
  ChallengeStore,
  MemberRoster,
  PasskeyRecord,
  PasskeyStore,
  VerifiedAuthentication,
  WebAuthnCeremonies,
} from '../../src/modules/identity/application/ports.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { createFakeMemberDirectory } from './identity-fakes.ts';

export const ADMIN_ORIGIN = 'https://admin.prosperity.test:8443';
export const ADMIN_ID = '01900000-0000-7000-8000-00000000000a';
export const MEMBER_ID = '01900000-0000-7000-8000-00000000000b';
export const REVOKED_ADMIN_ID = '01900000-0000-7000-8000-00000000000c';
export const START = Temporal.Instant.from('2026-06-01T12:00:00Z');

/** Session en mémoire : le condensat est tenu en hexadécimal pour les comparaisons. */
interface StoredSession {
  readonly id: string;
  readonly tokenHash: string;
  readonly memberId: string;
  readonly createdAt: Temporal.Instant;
  lastSeenAt: Temporal.Instant;
  revokedAt: Temporal.Instant | undefined;
}

export interface AdminSessionHarness {
  readonly deps: AdminSessionDeps;
  readonly clock: FixedClock;
  readonly sessions: StoredSession[];
  /** Instants écrits par `touch`, dans l'ordre. */
  readonly touches: string[];
  readonly verifications: Parameters<WebAuthnCeremonies['verifyAuthentication']>[0][];
  readonly rosterCalls: { count: number };
}

export const ROSTER: readonly RosterEntry[] = [
  {
    id: ADMIN_ID,
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
    status: 'active',
  },
  {
    id: MEMBER_ID,
    displayName: 'Bruno',
    email: 'bruno@example.test',
    role: 'member',
    status: 'active',
  },
  {
    id: REVOKED_ADMIN_ID,
    displayName: 'Chloé',
    email: 'chloe@example.test',
    role: 'admin',
    status: 'revoked',
  },
];

interface IssuedChallenge {
  readonly challenge: string;
  readonly purpose: ChallengePurpose;
  readonly expiresAt: Temporal.Instant;
  consumed: boolean;
}

/** Même contrat que le SQL : usage unique, expiration, usage visé. */
function fakeChallenges(issued: IssuedChallenge[]): ChallengeStore {
  return {
    save: (challenge) => {
      issued.push({ ...challenge, consumed: false });
      return Promise.resolve();
    },
    consume: (challenge, purpose, now) => {
      const row = issued.find(
        (candidate) =>
          candidate.challenge === challenge &&
          candidate.purpose === purpose &&
          !candidate.consumed &&
          Temporal.Instant.compare(candidate.expiresAt, now) > 0,
      );
      if (row === undefined) {
        return Promise.resolve(undefined);
      }
      row.consumed = true;
      return Promise.resolve({});
    },
  };
}

function fakeCeremonies(
  verification: VerifiedAuthentication,
  verifications: AdminSessionHarness['verifications'],
): WebAuthnCeremonies {
  let issuedCount = 0;
  const unused = () => Promise.reject(new Error('cérémonie d’enrôlement non utilisée ici'));
  return {
    authenticationOptions: () => {
      issuedCount += 1;
      return Promise.resolve({ challenge: `challenge-${String(issuedCount)}` });
    },
    verifyAuthentication: (input) => {
      verifications.push(input);
      return Promise.resolve(verification);
    },
    registrationOptions: unused,
    verifyRegistration: unused,
  };
}

/** Une passkey par membre, identifiée par `credential-<id du membre>`. */
function fakePasskeys(): PasskeyStore {
  const record = (id: string): PasskeyRecord => ({
    id,
    memberId: id.slice('credential-'.length),
    publicKey: new Uint8Array([1, 2, 3]),
    counter: 5,
    transports: ['internal'],
    disabledAt: undefined,
  });
  return {
    findByCredentialId: (credentialId) =>
      Promise.resolve(credentialId.startsWith('credential-') ? record(credentialId) : undefined),
    recordUse: () => Promise.resolve(),
  };
}

function fakeSessions(sessions: StoredSession[], touches: string[]): AdminSessionStore {
  const hex = (hash: Uint8Array) => Buffer.from(hash).toString('hex');
  return {
    create: ({ tokenHash, memberId, now }) => {
      sessions.push({
        id: `session-${String(sessions.length + 1)}`,
        tokenHash: hex(tokenHash),
        memberId,
        createdAt: now,
        lastSeenAt: now,
        revokedAt: undefined,
      });
      return Promise.resolve();
    },
    findByTokenHash: (tokenHash) =>
      Promise.resolve(sessions.find((session) => session.tokenHash === hex(tokenHash))),
    touch: (id, now) => {
      const session = sessions.find((candidate) => candidate.id === id);
      if (session !== undefined && session.revokedAt === undefined) {
        session.lastSeenAt = now;
        touches.push(now.toString());
      }
      return Promise.resolve();
    },
    revoke: (tokenHash, now) => {
      const session = sessions.find((candidate) => candidate.tokenHash === hex(tokenHash));
      if (session !== undefined && session.revokedAt === undefined) {
        session.revokedAt = now;
      }
      return Promise.resolve();
    },
  };
}

export interface AdminSessionHarnessOptions {
  readonly verification?: VerifiedAuthentication;
}

/** Ports en mémoire : Alice (admin), Bruno (membre) et Chloé (admin révoquée). Jamais PostgreSQL. */
export function adminSessionHarness(options: AdminSessionHarnessOptions = {}): AdminSessionHarness {
  const clock = fixedClock(START);
  const sessions: StoredSession[] = [];
  const touches: string[] = [];
  const verifications: AdminSessionHarness['verifications'] = [];
  const rosterCalls = { count: 0 };
  const roster: MemberRoster = {
    listMembers: () => {
      rosterCalls.count += 1;
      return Promise.resolve(ROSTER);
    },
  };
  return {
    clock,
    sessions,
    touches,
    verifications,
    rosterCalls,
    deps: {
      ceremonies: fakeCeremonies(
        options.verification ?? { verified: true, newCounter: 6 },
        verifications,
      ),
      challenges: fakeChallenges([]),
      passkeys: fakePasskeys(),
      directory: createFakeMemberDirectory({
        members: [
          { id: ADMIN_ID, displayName: 'Alice', role: 'admin' },
          { id: MEMBER_ID, displayName: 'Bruno', role: 'member' },
          { id: REVOKED_ADMIN_ID, displayName: 'Chloé', role: 'admin', status: 'revoked' },
        ],
      }),
      sessions: fakeSessions(sessions, touches),
      roster,
      clock,
      adminOrigin: ADMIN_ORIGIN,
    },
  };
}

/** Assertion d'un navigateur qui répond au défi `challenge` avec la passkey du membre `memberId`. */
export function assertionFor(challenge: string, memberId: string): AuthenticationResponseJSON {
  const credentialId = `credential-${memberId}`;
  return {
    id: credentialId,
    rawId: credentialId,
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge })).toString(
        'base64url',
      ),
      authenticatorData: 'donnees',
      signature: 'signature',
    },
  };
}
