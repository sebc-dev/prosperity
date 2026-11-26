import type {
  PasskeyRecord,
  PasskeyStore,
  StepUpStore,
  VerifiedAuthentication,
  WebAuthnCeremonies,
} from '../../src/modules/identity/application/ports.ts';
import type { StepUpDeps } from '../../src/modules/identity/application/step-up.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { createFakeMemberDirectory } from './identity-fakes.ts';

export const ADMIN_ORIGIN = 'https://admin.prosperity.test:8443';
export const ADMIN_ID = '01900000-0000-7000-8000-00000000000a';
export const OTHER_ADMIN_ID = '01900000-0000-7000-8000-00000000000d';
export const MEMBER_ID = '01900000-0000-7000-8000-00000000000b';
export const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');

type SavedNonce = Parameters<StepUpStore['save']>[0];

/** Nonce en mémoire : mêmes règles que le SQL (usage unique, échéance stricte). */
interface StoredNonce extends SavedNonce {
  consumed: boolean;
}

export interface StepUpHarness {
  readonly deps: StepUpDeps;
  readonly clock: FixedClock;
  readonly nonces: StoredNonce[];
  /** Listes d'identifiants passées à `authenticationOptions`. */
  readonly allowLists: (readonly string[] | undefined)[];
  readonly verifications: Parameters<WebAuthnCeremonies['verifyAuthentication']>[0][];
  /** Écritures de `recordUse`, dans l'ordre. */
  readonly uses: { credentialId: string; counter: number; usedAt: string }[];
}

export interface StepUpHarnessOptions {
  readonly verification?: VerifiedAuthentication;
  /** Passkeys désactivées, par identifiant de membre. */
  readonly disabledFor?: readonly string[];
  /** Membres sans passkey active. */
  readonly withoutPasskey?: readonly string[];
}

function fakeStepUps(nonces: StoredNonce[]): StepUpStore {
  return {
    save: (grant) => {
      nonces.push({ ...grant, consumed: false });
      return Promise.resolve();
    },
    consume: (nonce, now) => {
      const row = nonces.find(
        (candidate) =>
          candidate.nonce === nonce &&
          !candidate.consumed &&
          Temporal.Instant.compare(candidate.expiresAt, now) > 0,
      );
      if (row === undefined) {
        return Promise.resolve(undefined);
      }
      row.consumed = true;
      return Promise.resolve({
        memberId: row.memberId,
        action: row.action,
        paramsHash: row.paramsHash,
      });
    },
  };
}

function fakeCeremonies(
  verification: VerifiedAuthentication,
  harness: Pick<StepUpHarness, 'allowLists' | 'verifications'>,
): WebAuthnCeremonies {
  const unused = () => Promise.reject(new Error('cérémonie d’enrôlement non utilisée ici'));
  return {
    authenticationOptions: (allowCredentialIds) => {
      harness.allowLists.push(allowCredentialIds);
      return Promise.resolve({ challenge: `nonce-${String(harness.allowLists.length)}` });
    },
    verifyAuthentication: (input) => {
      harness.verifications.push(input);
      return Promise.resolve(verification);
    },
    registrationOptions: unused,
    verifyRegistration: unused,
  };
}

/** Une passkey par membre, `credential-<id du membre>`, compteur à 5. */
function fakePasskeys(disabledFor: readonly string[], uses: StepUpHarness['uses']): PasskeyStore {
  return {
    findByCredentialId: (credentialId) => {
      if (!credentialId.startsWith('credential-')) {
        return Promise.resolve(undefined);
      }
      const memberId = credentialId.slice('credential-'.length);
      const record: PasskeyRecord = {
        id: credentialId,
        memberId,
        publicKey: new Uint8Array([1, 2, 3]),
        counter: 5,
        transports: ['internal'],
        disabledAt: disabledFor.includes(memberId) ? NOW : undefined,
      };
      return Promise.resolve(record);
    },
    recordUse: (credentialId, counter, usedAt) => {
      uses.push({ credentialId, counter, usedAt: usedAt.toString() });
      return Promise.resolve();
    },
  };
}

/** Ports en mémoire : Alice et Dora (admins), Bruno (membre). Jamais PostgreSQL. */
export function stepUpHarness(options: StepUpHarnessOptions = {}): StepUpHarness {
  const clock = fixedClock(NOW);
  const nonces: StoredNonce[] = [];
  const allowLists: StepUpHarness['allowLists'] = [];
  const verifications: StepUpHarness['verifications'] = [];
  const uses: StepUpHarness['uses'] = [];
  const withoutPasskey = options.withoutPasskey ?? [];
  return {
    clock,
    nonces,
    allowLists,
    verifications,
    uses,
    deps: {
      ceremonies: fakeCeremonies(options.verification ?? { verified: true, newCounter: 6 }, {
        allowLists,
        verifications,
      }),
      passkeys: fakePasskeys(options.disabledFor ?? [], uses),
      memberPasskeys: {
        listActiveCredentialIds: (memberId) =>
          Promise.resolve(withoutPasskey.includes(memberId) ? [] : [`credential-${memberId}`]),
      },
      directory: createFakeMemberDirectory({
        members: [
          { id: ADMIN_ID, displayName: 'Alice', role: 'admin' },
          { id: OTHER_ADMIN_ID, displayName: 'Dora', role: 'admin' },
          { id: MEMBER_ID, displayName: 'Bruno', role: 'member' },
        ],
      }),
      stepUps: fakeStepUps(nonces),
      clock,
      adminOrigin: ADMIN_ORIGIN,
    },
  };
}
