import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { IdentityTables } from '../src/modules/identity/adapters/db/tables.ts';
import type { PasskeyLoginDeps } from '../src/modules/identity/public.ts';
import {
  createChallengeStore,
  createMemberDirectory,
  createPasskeyStore,
  createSimpleWebAuthnCeremonies,
  finishPasskeyLogin,
  startPasskeyLogin,
} from '../src/modules/identity/public.ts';
import { fixedClock } from '../src/shared/clock.ts';
import type { FixedClock } from '../src/shared/clock.ts';
import { createTestDatabase, databaseUri, openDatabase } from './db.ts';
import { TEST_ORIGIN, testConfig } from './support/config.ts';
import { seedHousehold, seedMember, seedPasskey, seedStandingAdmin } from './support/members.ts';
import type { SeedPasskeyInput } from './support/members.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';
import type {
  AssertionOverrides,
  VirtualAuthenticator,
  VirtualAuthenticatorOptions,
} from './support/virtual-authenticator.ts';

const APP_ROLE = 'prosperity_app';
const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');
const EVIL_ORIGIN = 'https://evil.test';

interface Fixture {
  readonly app: Kysely<unknown>;
  readonly clock: FixedClock;
  readonly deps: PasskeyLoginDeps;
  readonly rpId: string;
  readonly drop: () => Promise<void>;
}

/** Foyer et base ouverte sous le rôle applicatif, horloge figée. */
async function openFixture(): Promise<Fixture> {
  const config = await testConfig();
  const created = await createTestDatabase();
  const app = openDatabase(databaseUri(inject('pgAdminUri'), created.name), APP_ROLE);
  await seedHousehold(app);
  const clock = fixedClock(NOW);
  return {
    app,
    clock,
    rpId: config.rpId,
    deps: {
      ceremonies: createSimpleWebAuthnCeremonies({ rpId: config.rpId, rpName: 'Prosperity' }),
      challenges: createChallengeStore(app),
      passkeys: createPasskeyStore(app),
      directory: createMemberDirectory(app),
      clock,
    },
    drop: async () => {
      await app.destroy();
      await created.drop();
    },
  };
}

interface Enrolled {
  readonly memberId: string;
  readonly authenticator: VirtualAuthenticator;
  readonly credentialId: string;
}

let emailCounter = 0;

/** Un membre actif neuf, avec la passkey d'un authentificateur logiciel (aucun test n'en partage). */
async function enrol(
  fixture: Fixture,
  authenticatorOptions: Partial<VirtualAuthenticatorOptions> = {},
  passkey: SeedPasskeyInput = {},
): Promise<Enrolled> {
  emailCounter += 1;
  const memberId = await seedMember(fixture.app, {
    displayName: `Membre ${String(emailCounter)}`,
    email: `membre${String(emailCounter)}@example.test`,
    role: 'member',
  });
  const authenticator = createVirtualAuthenticator({
    rpId: fixture.rpId,
    origin: TEST_ORIGIN,
    ...authenticatorOptions,
  });
  const credentialId = await seedPasskey(fixture.app, memberId, authenticator, passkey);
  return { memberId, authenticator, credentialId };
}

/** Une connexion complète : défi émis, assertion de l'authentificateur, vérification. */
async function login(
  fixture: Fixture,
  authenticator: VirtualAuthenticator,
  overrides: AssertionOverrides = {},
  expectedOrigin = TEST_ORIGIN,
) {
  const options = await startPasskeyLogin(fixture.deps);
  const assertion = authenticator.authenticate(options, overrides);
  return finishPasskeyLogin(fixture.deps, assertion, expectedOrigin);
}

function refusal(error: string) {
  return { ok: false, error };
}

async function passkeyRow(app: Kysely<unknown>, credentialId: string) {
  return app
    .$extendTables<IdentityTables>()
    .selectFrom('prosperity.passkeys')
    .select(['counter', 'last_used_at'])
    .where('credential_id', '=', credentialId)
    .executeTakeFirstOrThrow();
}

describe('connexion par passkey : succès', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await openFixture();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it('[passkey:tracer] une passkey enregistrée prouve l’identité de son membre, compteur et dernier usage écrits', async () => {
    const { memberId, authenticator, credentialId } = await enrol(fixture);

    const result = await login(fixture, authenticator);

    expect(result).toEqual({ ok: true, value: { memberId } });
    const row = await passkeyRow(fixture.app, credentialId);
    expect(row.counter).toBe('1');
    expect(row.last_used_at?.getTime()).toBe(NOW.epochMilliseconds);
  });

  it('[passkey:sync-counter] un compteur à 0 est accepté, connexion après connexion (passkey synchronisée)', async () => {
    const { memberId, authenticator, credentialId } = await enrol(fixture, {
      counterMode: 'zero',
    });

    expect(await login(fixture, authenticator)).toEqual({ ok: true, value: { memberId } });
    expect(await login(fixture, authenticator)).toEqual({ ok: true, value: { memberId } });
    expect((await passkeyRow(fixture.app, credentialId)).counter).toBe('0');
  });

  it('[passkey:enrolment] l’attestation `none` de l’authentificateur logiciel passe la vérification d’enrôlement', async () => {
    const { memberId } = await enrol(fixture);
    const authenticator = createVirtualAuthenticator({ rpId: fixture.rpId, origin: TEST_ORIGIN });
    const options = await fixture.deps.ceremonies.registrationOptions({
      memberId,
      userName: 'alice@example.test',
      displayName: 'Alice',
      existingCredentialIds: [],
    });

    const verified = await fixture.deps.ceremonies.verifyRegistration({
      response: authenticator.register(options),
      expectedChallenge: options.challenge,
      expectedOrigin: TEST_ORIGIN,
    });

    expect(verified).toEqual({
      verified: true,
      credential: {
        id: authenticator.credentialId,
        publicKey: authenticator.publicKey,
        counter: 0,
        transports: ['internal'],
      },
      backedUp: false,
      deviceType: 'singleDevice',
    });
  });
});

describe('connexion par passkey : refus du défi', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await openFixture();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it('[passkey:replay] la même assertion rejouée est refusée : le défi est à usage unique', async () => {
    const { memberId, authenticator } = await enrol(fixture);
    const options = await startPasskeyLogin(fixture.deps);
    const assertion = authenticator.authenticate(options);

    expect(await finishPasskeyLogin(fixture.deps, assertion, TEST_ORIGIN)).toEqual({
      ok: true,
      value: { memberId },
    });
    expect(await finishPasskeyLogin(fixture.deps, assertion, TEST_ORIGIN)).toEqual(
      refusal('challenge-invalid'),
    );
  });

  it('[passkey:expired] un défi expiré (6 minutes) est refusé', async () => {
    const { authenticator } = await enrol(fixture);
    const options = await startPasskeyLogin(fixture.deps);
    const assertion = authenticator.authenticate(options);
    fixture.clock.advance({ minutes: 6 });

    expect(await finishPasskeyLogin(fixture.deps, assertion, TEST_ORIGIN)).toEqual(
      refusal('challenge-invalid'),
    );
  });

  it('[passkey:unknown-challenge] un défi que le serveur n’a pas émis est refusé', async () => {
    const { authenticator } = await enrol(fixture);
    const assertion = authenticator.authenticate({ challenge: 'defi-forge' });

    expect(await finishPasskeyLogin(fixture.deps, assertion, TEST_ORIGIN)).toEqual(
      refusal('challenge-invalid'),
    );
  });
});

describe('connexion par passkey : refus de la passkey, du membre et de l’origine', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await openFixture();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it('[passkey:no-uv] une assertion sans vérification d’utilisateur est refusée (D-09)', async () => {
    const { authenticator, credentialId } = await enrol(fixture);

    expect(await login(fixture, authenticator, { userVerified: false })).toEqual(
      refusal('verification-failed'),
    );
    expect((await passkeyRow(fixture.app, credentialId)).last_used_at).toBeNull();
  });

  it('[passkey:no-up] une assertion sans présence d’utilisateur est refusée', async () => {
    const { authenticator } = await enrol(fixture);

    expect(await login(fixture, authenticator, { userPresent: false })).toEqual(
      refusal('verification-failed'),
    );
  });

  it('[passkey:disabled] une passkey désactivée en base est refusée', async () => {
    const { authenticator } = await enrol(fixture, {}, { disabledAt: NOW.toString() });

    expect(await login(fixture, authenticator)).toEqual(refusal('passkey-disabled'));
  });

  it('[passkey:unknown] une passkey absente de la base est refusée', async () => {
    const stranger = createVirtualAuthenticator({ rpId: fixture.rpId, origin: TEST_ORIGIN });

    expect(await login(fixture, stranger)).toEqual(refusal('unknown-passkey'));
  });

  it('[passkey:revoked] un membre passé `revoked` est refusé, passkey intacte', async () => {
    const { memberId, authenticator, credentialId } = await enrol(fixture);
    await seedStandingAdmin(fixture.app);
    await fixture.app
      .$extendTables<IdentityTables>()
      .updateTable('prosperity.members')
      .set({ status: 'revoked', revoked_at: NOW.toString() })
      .where('id', '=', memberId)
      .execute();

    expect(await login(fixture, authenticator)).toEqual(refusal('member-inactive'));
    expect((await passkeyRow(fixture.app, credentialId)).last_used_at).toBeNull();
  });

  it('[passkey:counter-clone] un compteur qui ne dépasse pas le compteur stocké est refusé', async () => {
    const { authenticator } = await enrol(fixture, {}, { counter: 5 });

    expect(await login(fixture, authenticator)).toEqual(refusal('verification-failed'));
  });

  it('[passkey:evil-origin] une assertion faite pour une origine étrangère est refusée', async () => {
    const { authenticator } = await enrol(fixture);

    expect(await login(fixture, authenticator, { origin: EVIL_ORIGIN })).toEqual(
      refusal('verification-failed'),
    );
  });

  it('[passkey:one-origin] l’origine attendue est celle du contexte appelant, pas l’union des origines', async () => {
    const { authenticator } = await enrol(fixture);

    expect(await login(fixture, authenticator, {}, EVIL_ORIGIN)).toEqual(
      refusal('verification-failed'),
    );
  });
});

/** Défi stocké à l'instant figé, valable 5 minutes. */
function issue(
  fixture: Fixture,
  challenge: string,
  purpose: 'authentication' | 'registration',
  context: Readonly<Record<string, unknown>> = {},
) {
  return fixture.deps.challenges.save({
    challenge,
    purpose,
    context,
    expiresAt: NOW.add({ minutes: 5 }),
  });
}

describe('défis WebAuthn en base', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await openFixture();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it('[passkey:atomic-consume] deux consommations simultanées : un seul appelant reçoit le défi', async () => {
    const { challenges } = fixture.deps;
    await issue(fixture, 'defi-concurrent', 'authentication', { origine: 'test' });

    const results = await Promise.all(
      Array.from({ length: 8 }, () => challenges.consume('defi-concurrent', 'authentication', NOW)),
    );

    expect(results.filter((context) => context !== undefined)).toEqual([{ origine: 'test' }]);
  });

  it('[passkey:purpose] un défi émis pour l’enrôlement ne se consomme pas comme une connexion', async () => {
    const { challenges } = fixture.deps;
    await issue(fixture, 'defi-enrolement', 'registration');

    expect(await challenges.consume('defi-enrolement', 'authentication', NOW)).toBeUndefined();
    expect(await challenges.consume('defi-enrolement', 'registration', NOW)).toEqual({});
  });

  it('[passkey:expiry-boundary] un défi est consommable juste avant son expiration, plus à l’instant exact', async () => {
    const { challenges } = fixture.deps;
    const expiry = NOW.add({ minutes: 5 });
    await issue(fixture, 'defi-limite', 'authentication');
    await issue(fixture, 'defi-limite-2', 'authentication');

    expect(
      await challenges.consume('defi-limite', 'authentication', expiry.subtract({ seconds: 1 })),
    ).toEqual({});
    expect(await challenges.consume('defi-limite-2', 'authentication', expiry)).toBeUndefined();
  });
});
