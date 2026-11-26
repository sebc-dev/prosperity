import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Config } from '../src/config/index.ts';
import { mintAccessToken } from './support/access-token.ts';
import { openAppDatabase, startPublicApp } from './support/app.ts';
import type { RunningPublicApp } from './support/app.ts';
import { testConfig } from './support/config.ts';
import { send } from './support/http.ts';
import { seedHousehold, seedMember } from './support/members.ts';

const HOST = 'prosperity.test';
const UNKNOWN_MEMBER = '01900000-0000-7000-8000-000000000000';
const TOOLS_LIST = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

let config: Config;
let app: RunningPublicApp;
let db: Kysely<unknown>;
let drop: () => Promise<void>;
let memberId: string;

beforeAll(async () => {
  config = await testConfig();
  const database = await openAppDatabase();
  ({ db, drop } = database);
  await seedHousehold(db);
  memberId = await seedMember(db, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  app = await startPublicApp({ config, db });
});

afterAll(async () => {
  await app.close();
  await drop();
});

/** `POST /mcp` d'une requête `tools/list` avec le jeton donné. */
function callWith(token: string) {
  return send({
    port: app.port,
    method: 'POST',
    path: '/mcp',
    host: HOST,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json, text/event-stream',
    },
    body: TOOLS_LIST,
  });
}

const FORGED_TOKENS: readonly {
  readonly name: string;
  readonly mint: () => Promise<string>;
}[] = [
  {
    name: 'audience d une autre ressource',
    mint: () =>
      mintAccessToken(config, { sub: memberId }, { audience: 'https://prosperity.test/other' }),
  },
  {
    name: 'audience avec slash final',
    mint: () => mintAccessToken(config, { sub: memberId }, { audience: `${config.mcpUrl}/` }),
  },
  {
    name: 'issuer différent',
    mint: () => mintAccessToken(config, { sub: memberId }, { issuer: 'https://autre.example' }),
  },
  {
    name: 'algorithme HS256 signé avec un secret',
    mint: () => mintAccessToken(config, { sub: memberId }, { signWith: 'hmac' }),
  },
  {
    name: 'typ JWT au lieu de at+jwt',
    mint: () => mintAccessToken(config, { sub: memberId }, { typ: 'JWT' }),
  },
  {
    name: 'jeton sans claim exp',
    mint: () => mintAccessToken(config, { sub: memberId }, { noExpiry: true }),
  },
  {
    name: 'sub qui n est pas un UUID',
    mint: () => mintAccessToken(config, { sub: 'pas-un-uuid' }),
  },
  {
    name: 'sub inconnu en base',
    mint: () => mintAccessToken(config, { sub: UNKNOWN_MEMBER }),
  },
  {
    name: 'signature d une autre clé ES256',
    mint: () => mintAccessToken(config, { sub: memberId }, { signWith: 'other' }),
  },
];

describe('matrice de refus des jetons : toujours 401, jamais un 200', () => {
  it('[token:valid] le même appel avec un jeton conforme réussit (témoin de la matrice)', async () => {
    const res = await callWith(await mintAccessToken(config, { sub: memberId }));
    expect(res.status).toBe(200);
  });

  it.each(FORGED_TOKENS)('[token:refused] $name est refusé en 401', async ({ mint }) => {
    const res = await callWith(await mint());
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer .*error="invalid_token"/);
  });

  it('[token:expired] un jeton expiré selon l horloge injectée est refusé en 401', async () => {
    const token = await mintAccessToken(
      config,
      { sub: memberId },
      { clock: app.clock, lifetimeSeconds: 60 },
    );
    expect((await callWith(token)).status).toBe(200);
    app.clock.advance({ minutes: 5 });
    expect((await callWith(token)).status).toBe(401);
  });
});

describe('statut du membre relu en base à chaque requête (CONN-07)', () => {
  it('[token:revoked] un membre passé revoked entre deux appels du même jeton : 200 puis 401', async () => {
    const bea = await seedMember(db, {
      displayName: 'Béa',
      email: 'bea@example.test',
      role: 'member',
    });
    const token = await mintAccessToken(config, { sub: bea });
    expect((await callWith(token)).status).toBe(200);
    await sql`UPDATE prosperity.members
      SET status = 'revoked', revoked_at = ${'2026-02-01T00:00:00.000Z'}::timestamptz
      WHERE id = ${bea}::uuid`.execute(db);
    expect((await callWith(token)).status).toBe(401);
  });
});

describe('scopes exigés par le gate', () => {
  it('[token:scope] un jeton sans household:write reçoit le refus du SDK pour scope insuffisant', async () => {
    const token = await mintAccessToken(config, { sub: memberId, scope: 'household:read' });
    const res = await callWith(token);
    expect(res.status).toBe(403);
    expect(res.headers['www-authenticate']).toMatch(/error="insufficient_scope"/);
  });
});
