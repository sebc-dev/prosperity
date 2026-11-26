import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { describe, expect, it } from 'vitest';
import { createFakeMemberDirectory } from '../../../../test/support/identity-fakes.ts';
import { fixedClock } from '../../../shared/clock.ts';
import type { FixedClock } from '../../../shared/clock.ts';
import { finishPasskeyLogin, startPasskeyLogin } from './passkey-login.ts';
import type { PasskeyLoginDeps, PasskeyLoginError } from './passkey-login.ts';
import type {
  ChallengePurpose,
  ChallengeStore,
  PasskeyRecord,
  PasskeyStore,
  VerifiedAuthentication,
  WebAuthnCeremonies,
} from './ports.ts';

const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');
const ORIGIN = 'https://prosperity.test';
const MEMBER = '01900000-0000-7000-8000-00000000000a';
const CREDENTIAL = 'credential-alice';

interface IssuedChallenge {
  readonly challenge: string;
  readonly purpose: ChallengePurpose;
  readonly context: Readonly<Record<string, unknown>>;
  readonly expiresAt: Temporal.Instant;
  consumed: boolean;
}

interface PasskeyUse {
  readonly credentialId: string;
  readonly counter: number;
  readonly usedAt: string;
}

interface Harness {
  readonly deps: PasskeyLoginDeps;
  readonly clock: FixedClock;
  readonly issued: IssuedChallenge[];
  readonly uses: PasskeyUse[];
  readonly verifications: Parameters<WebAuthnCeremonies['verifyAuthentication']>[0][];
}

interface HarnessOptions {
  /** `null` : aucune passkey en base. */
  readonly passkey?: PasskeyRecord | null;
  readonly memberStatus?: 'active' | 'revoked';
  readonly verification?: VerifiedAuthentication;
}

function storedPasskey(overrides: Partial<PasskeyRecord> = {}): PasskeyRecord {
  return {
    id: CREDENTIAL,
    memberId: MEMBER,
    publicKey: new Uint8Array([1, 2, 3]),
    counter: 5,
    transports: ['internal'],
    disabledAt: undefined,
    ...overrides,
  };
}

/** Faux du `ChallengeStore` : même contrat que le SQL (usage unique, expiration, usage visé). */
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
      return Promise.resolve(row.context);
    },
  };
}

function fakePasskeys(passkey: PasskeyRecord | null, uses: PasskeyUse[]): PasskeyStore {
  return {
    findByCredentialId: (credentialId) =>
      Promise.resolve(passkey?.id === credentialId ? passkey : undefined),
    recordUse: (credentialId, counter, usedAt) => {
      uses.push({ credentialId, counter, usedAt: usedAt.toString() });
      return Promise.resolve();
    },
  };
}

function fakeCeremonies(
  verification: VerifiedAuthentication,
  verifications: Harness['verifications'],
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

function harness(options: HarnessOptions = {}): Harness {
  const clock = fixedClock(NOW);
  const issued: IssuedChallenge[] = [];
  const uses: PasskeyUse[] = [];
  const verifications: Harness['verifications'] = [];
  const passkey = options.passkey === undefined ? storedPasskey() : options.passkey;
  return {
    clock,
    issued,
    uses,
    verifications,
    deps: {
      ceremonies: fakeCeremonies(
        options.verification ?? { verified: true, newCounter: 6 },
        verifications,
      ),
      challenges: fakeChallenges(issued),
      passkeys: fakePasskeys(passkey, uses),
      directory: createFakeMemberDirectory({
        members: [{ id: MEMBER, displayName: 'Alice', status: options.memberStatus ?? 'active' }],
      }),
      clock,
    },
  };
}

/** Assertion d'un navigateur qui répond au défi `challenge` avec la passkey `credentialId`. */
function assertion(challenge: string, credentialId = CREDENTIAL): AuthenticationResponseJSON {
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

/** Émet un défi puis soumet l'assertion qui y répond. */
async function login(h: Harness) {
  const options = await startPasskeyLogin(h.deps);
  return finishPasskeyLogin(h.deps, assertion(options.challenge), ORIGIN);
}

function refusal(error: PasskeyLoginError) {
  return { ok: false, error };
}

describe('startPasskeyLogin', () => {
  it('relaie les options et stocke le défi pour 5 minutes, à usage d’authentification', async () => {
    const h = harness();

    const options = await startPasskeyLogin(h.deps);

    expect(options).toEqual({ challenge: 'challenge-1' });
    expect(h.issued).toEqual([
      {
        challenge: 'challenge-1',
        purpose: 'authentication',
        context: {},
        expiresAt: NOW.add({ minutes: 5 }),
        consumed: false,
      },
    ]);
  });
});

describe('finishPasskeyLogin : succès', () => {
  it('rend le membre, vérifie avec le défi et l’origine reçus, écrit compteur et instant', async () => {
    const h = harness();

    const result = await login(h);

    expect(result).toEqual({ ok: true, value: { memberId: MEMBER } });
    expect(h.verifications).toHaveLength(1);
    expect(h.verifications[0]?.expectedChallenge).toBe('challenge-1');
    expect(h.verifications[0]?.expectedOrigin).toBe(ORIGIN);
    expect(h.verifications[0]?.credential).toEqual(storedPasskey());
    expect(h.uses).toEqual([{ credentialId: CREDENTIAL, counter: 6, usedAt: NOW.toString() }]);
  });

  it('accepte un compteur resté à 0 (passkey synchronisée)', async () => {
    const h = harness({
      passkey: storedPasskey({ counter: 0 }),
      verification: { verified: true, newCounter: 0 },
    });

    expect(await login(h)).toEqual({ ok: true, value: { memberId: MEMBER } });
    expect(h.uses).toEqual([{ credentialId: CREDENTIAL, counter: 0, usedAt: NOW.toString() }]);
  });

  it('écrit l’instant de la vérification, pas celui de l’émission du défi', async () => {
    const h = harness();
    const options = await startPasskeyLogin(h.deps);
    h.clock.advance({ minutes: 2 });

    await finishPasskeyLogin(h.deps, assertion(options.challenge), ORIGIN);

    expect(h.uses[0]?.usedAt).toBe(NOW.add({ minutes: 2 }).toString());
  });
});

describe('finishPasskeyLogin : défi', () => {
  it('refuse une assertion dont clientDataJSON ne porte pas de défi', async () => {
    const h = harness();
    const forged = assertion('x');
    const result = await finishPasskeyLogin(
      h.deps,
      { ...forged, response: { ...forged.response, clientDataJSON: '***' } },
      ORIGIN,
    );

    expect(result).toEqual(refusal('challenge-invalid'));
    expect(h.verifications).toEqual([]);
  });

  it('refuse un défi que le serveur n’a jamais émis', async () => {
    const h = harness();

    expect(await finishPasskeyLogin(h.deps, assertion('jamais-emis'), ORIGIN)).toEqual(
      refusal('challenge-invalid'),
    );
    expect(h.verifications).toEqual([]);
  });

  it('refuse le rejeu d’une assertion : le défi est à usage unique', async () => {
    const h = harness();
    const options = await startPasskeyLogin(h.deps);
    const replayed = assertion(options.challenge);

    expect((await finishPasskeyLogin(h.deps, replayed, ORIGIN)).ok).toBe(true);
    expect(await finishPasskeyLogin(h.deps, replayed, ORIGIN)).toEqual(
      refusal('challenge-invalid'),
    );
    expect(h.uses).toHaveLength(1);
  });

  it('refuse un défi expiré (horloge avancée de 6 minutes)', async () => {
    const h = harness();
    const options = await startPasskeyLogin(h.deps);
    h.clock.advance({ minutes: 6 });

    expect(await finishPasskeyLogin(h.deps, assertion(options.challenge), ORIGIN)).toEqual(
      refusal('challenge-invalid'),
    );
    expect(h.verifications).toEqual([]);
  });

  it('refuse un défi émis pour un autre usage que la connexion', async () => {
    const h = harness();
    h.issued.push({
      challenge: 'defi-denrolement',
      purpose: 'registration',
      context: {},
      expiresAt: NOW.add({ minutes: 5 }),
      consumed: false,
    });

    expect(await finishPasskeyLogin(h.deps, assertion('defi-denrolement'), ORIGIN)).toEqual(
      refusal('challenge-invalid'),
    );
    expect(h.issued[0]?.consumed).toBe(false);
  });
});

describe('finishPasskeyLogin : passkey et membre', () => {
  it('refuse une passkey inconnue et brûle quand même le défi', async () => {
    const h = harness({ passkey: null });
    const options = await startPasskeyLogin(h.deps);

    expect(await finishPasskeyLogin(h.deps, assertion(options.challenge), ORIGIN)).toEqual(
      refusal('unknown-passkey'),
    );
    expect(h.issued[0]?.consumed).toBe(true);
    expect(h.verifications).toEqual([]);
  });

  it('refuse une passkey désactivée sans la vérifier', async () => {
    const h = harness({ passkey: storedPasskey({ disabledAt: NOW }) });

    expect(await login(h)).toEqual(refusal('passkey-disabled'));
    expect(h.verifications).toEqual([]);
    expect(h.uses).toEqual([]);
  });

  it('refuse un membre révoqué sans vérifier la passkey', async () => {
    const h = harness({ memberStatus: 'revoked' });

    expect(await login(h)).toEqual(refusal('member-inactive'));
    expect(h.verifications).toEqual([]);
    expect(h.uses).toEqual([]);
  });
});

describe('finishPasskeyLogin : vérification', () => {
  it('refuse une vérification échouée (UV absente, signature ou origine fausses)', async () => {
    const h = harness({ verification: { verified: false } });

    expect(await login(h)).toEqual(refusal('verification-failed'));
    expect(h.uses).toEqual([]);
  });

  it.each([5, 4])(
    'refuse un compteur de signature qui ne dépasse pas 5 (reçu %i)',
    async (received) => {
      const h = harness({ verification: { verified: true, newCounter: received } });

      expect(await login(h)).toEqual(refusal('counter-regression'));
      expect(h.uses).toEqual([]);
    },
  );
});
