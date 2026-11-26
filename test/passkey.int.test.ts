import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { PasskeyLoginDeps } from '../src/modules/identity/public.ts';
import {
  createChallengeStore,
  createMemberDirectory,
  createPasskeyStore,
  createSimpleWebAuthnCeremonies,
  finishPasskeyLogin,
  startPasskeyLogin,
} from '../src/modules/identity/public.ts';
import type { IdentityTables } from '../src/modules/identity/adapters/db/tables.ts';
import { fixedClock } from '../src/shared/clock.ts';
import type { FixedClock } from '../src/shared/clock.ts';
import { createTestDatabase, databaseUri, openDatabase } from './db.ts';
import { seedHousehold, seedMember, seedPasskey } from './support/members.ts';
import { TEST_ORIGIN, testConfig } from './support/config.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';
import type { VirtualAuthenticatorOptions } from './support/virtual-authenticator.ts';

const APP_ROLE = 'prosperity_app';
const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');

interface Fixture {
  readonly app: Kysely<unknown>;
  readonly clock: FixedClock;
  readonly deps: PasskeyLoginDeps;
  readonly rpId: string;
  readonly memberId: string;
  readonly drop: () => Promise<void>;
}

/** Foyer, un membre actif, base ouverte sous le rôle applicatif, horloge figée. */
async function openFixture(): Promise<Fixture> {
  const config = await testConfig();
  const created = await createTestDatabase();
  const app = openDatabase(databaseUri(inject('pgAdminUri'), created.name), APP_ROLE);
  await seedHousehold(app);
  const memberId = await seedMember(app, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  const clock = fixedClock(NOW);
  return {
    app,
    clock,
    rpId: config.rpId,
    memberId,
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

function authenticatorFor(fixture: Fixture, options: Partial<VirtualAuthenticatorOptions> = {}) {
  return createVirtualAuthenticator({ rpId: fixture.rpId, origin: TEST_ORIGIN, ...options });
}

async function passkeyRow(app: Kysely<unknown>, credentialId: string) {
  return app
    .$extendTables<IdentityTables>()
    .selectFrom('prosperity.passkeys')
    .select(['counter', 'last_used_at'])
    .where('credential_id', '=', credentialId)
    .executeTakeFirstOrThrow();
}

describe('connexion par passkey : de l’authentificateur logiciel au membre', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await openFixture();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it('[passkey:tracer] une passkey enregistrée prouve l’identité de son membre, compteur et dernier usage écrits', async () => {
    const authenticator = authenticatorFor(fixture);
    const credentialId = await seedPasskey(fixture.app, fixture.memberId, authenticator);

    const options = await startPasskeyLogin(fixture.deps);
    const assertion = authenticator.authenticate(options);
    const result = await finishPasskeyLogin(fixture.deps, assertion, TEST_ORIGIN);

    expect(result).toEqual({ ok: true, value: { memberId: fixture.memberId } });
    const row = await passkeyRow(fixture.app, credentialId);
    expect(row.counter).toBe('1');
    expect(row.last_used_at?.getTime()).toBe(NOW.epochMilliseconds);
  });

  it('[passkey:enrolment] l’attestation `none` de l’authentificateur logiciel passe la vérification d’enrôlement', async () => {
    const authenticator = authenticatorFor(fixture);
    const options = await fixture.deps.ceremonies.registrationOptions({
      memberId: fixture.memberId,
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
