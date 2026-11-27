import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mintAccessToken } from './support/access-token.ts';
import { createTestFetch } from './support/http.ts';
import { countRows, startInvitationJourney } from './support/invitation-journey.ts';
import type { InvitationJourney } from './support/invitation-journey.ts';
import { createPkce, redeemWithInvitation } from './support/oauth-flow.ts';
import type { Browser } from './support/oauth-flow.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';

const BRUNO = { emailLabel: 'bruno@example.test', displayName: 'Bruno' };
const UNUSABLE = { status: 400, text: '{"error":"invitation_unusable"}' };
const CHLOE = { emailLabel: 'chloe@example.test', displayName: 'Chloé' };
const UNKNOWN_CODE = 'INV-0000-0000-0000-0000';
const Options = z.object({ challenge: z.string() });

type Cause = 'expired' | 'revoked' | 'consumed';
const CAUSES: readonly Cause[] = ['expired', 'revoked', 'consumed'];

/** Un foyer neuf (application d'admin, application publique, base) le temps d'un test. */
async function withJourney(run: (journey: InvitationJourney) => Promise<void>): Promise<void> {
  const journey = await startInvitationJourney();
  try {
    await run(journey);
  } finally {
    await journey.close();
  }
}

/** Un invité qui arrive sur l'écran de login : son navigateur et l'URL de son interaction. */
async function arrive(journey: InvitationJourney) {
  const browser = journey.newBrowser();
  const interaction = await journey.startAuthorization(browser, createPkce());
  return { browser, interaction };
}

interface Seen {
  readonly status: number;
  readonly text: string;
}

function seen(response: Seen): Seen {
  return { status: response.status, text: response.text };
}

function checkCode(browser: Browser, interaction: string, code: string): Promise<Seen> {
  return browser.postJson(`${interaction}/code/check`, { code }).then(seen);
}

/** Un enrôlement prêt à être envoyé : le code a été contrôlé (usable) et la passkey créée. */
async function stage(journey: InvitationJourney, code: string) {
  const { browser, interaction } = await arrive(journey);
  const checked = await browser.postJson(`${interaction}/code/check`, { code });
  expect(checked.status).toBe(200);
  const response = journey.newAuthenticator().register(Options.parse(JSON.parse(checked.text)));
  return { send: () => browser.postJson(`${interaction}/code/register`, response).then(seen) };
}

/** Rend l'invitation inutilisable pour la cause donnée (expiration : l'horloge avance de 7 jours). */
async function makeUnusable(
  journey: InvitationJourney,
  invitation: { readonly id: string; readonly code: string },
  cause: Cause,
): Promise<void> {
  if (cause === 'expired') {
    journey.clock.advance({ hours: 168, seconds: 1 });
  } else if (cause === 'revoked') {
    expect(await journey.revoke(invitation.id)).toBe(200);
  } else {
    await consumeByAnother(journey, invitation.code);
  }
}

/** Un autre invité consomme le code : une interaction et un enrôlement complets. */
async function consumeByAnother(journey: InvitationJourney, code: string): Promise<void> {
  const { browser, interaction } = await arrive(journey);
  const done = await redeemWithInvitation(browser, interaction, journey.newAuthenticator(), code);
  expect(done.page.status).toBe(200);
}

/**
 * Même chose pour une invitation qui devient inutilisable entre le contrôle du code et l'enrôlement :
 * l'horloge ne peut pas avancer de 7 jours (l'interaction, 1 h, et le défi, 5 min, expireraient avant
 * l'invitation), l'échéance de l'invitation est donc ramenée à une seconde.
 */
async function makeUnusableInFlight(
  journey: InvitationJourney,
  invitation: { readonly id: string; readonly code: string },
  cause: Cause,
): Promise<void> {
  if (cause === 'expired') {
    await sql`UPDATE prosperity.invitations SET expires_at = created_at + interval '1 second'`.execute(
      journey.db,
    );
    journey.clock.advance({ seconds: 2 });
  } else {
    await makeUnusable(journey, invitation, cause);
  }
}

/** Contrôle le code, puis envoie un enrôlement forgé (mauvaise origine) et un corps illisible : deux refus. */
async function refuseForgedPasskey(journey: InvitationJourney, code: string): Promise<void> {
  const { browser, interaction } = await arrive(journey);
  const checked = await browser.postJson(`${interaction}/code/check`, { code });
  const forged = createVirtualAuthenticator({
    rpId: journey.config.rpId,
    origin: 'https://evil.example',
  }).register(Options.parse(JSON.parse(checked.text)));

  const refused = await browser.postJson(`${interaction}/code/register`, forged);
  const garbage = await browser.postJson(`${interaction}/code/register`, { id: 1 });

  expect(refused.status).toBe(400);
  expect(JSON.parse(refused.text)).toEqual({ error: 'registration_failed' });
  expect(garbage.status).toBe(400);
  expect(JSON.parse(garbage.text)).toEqual({ error: 'invalid_request' });
}

async function membersWith(db: Kysely<unknown>, email: string): Promise<number> {
  const result = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM prosperity.members WHERE email = ${email}`.execute(db);
  return result.rows[0]?.n ?? 0;
}

async function consumeAudits(db: Kysely<unknown>): Promise<number> {
  const result = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM prosperity.audit_log WHERE action = 'invitation.consume'`.execute(
    db,
  );
  return result.rows[0]?.n ?? 0;
}

describe('refus sans oracle', () => {
  it('[invitation-refusals:check] expiré, révoqué, consommé, inconnu, mal formé : même statut, même corps', async () => {
    const results: Seen[] = [];
    for (const cause of CAUSES) {
      await withJourney(async (journey) => {
        const invitation = await journey.invite(BRUNO);
        await makeUnusable(journey, invitation, cause);
        const { browser, interaction } = await arrive(journey);
        results.push(await checkCode(browser, interaction, invitation.code));
      });
    }
    await withJourney(async (journey) => {
      const { browser, interaction } = await arrive(journey);
      results.push(await checkCode(browser, interaction, UNKNOWN_CODE));
      results.push(await checkCode(browser, interaction, 'pas-un-code'));
    });

    expect(results).toHaveLength(5);
    for (const result of results) {
      expect(result).toEqual(UNUSABLE);
    }
  });

  it('[invitation-refusals:register] un enrôlement dont l’invitation est devenue inutilisable (expirée, révoquée, consommée) : même statut, même corps', async () => {
    const results: Seen[] = [];
    for (const cause of CAUSES) {
      await withJourney(async (journey) => {
        const invitation = await journey.invite(BRUNO);
        const staged = await stage(journey, invitation.code);
        await makeUnusableInFlight(journey, invitation, cause);
        results.push(await staged.send());
        // Aucun second membre : au plus celui de la consommation légitime.
        expect(await membersWith(journey.db, BRUNO.emailLabel)).toBe(cause === 'consumed' ? 1 : 0);
      });
    }

    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(result).toEqual(UNUSABLE);
    }
  });
});

describe('concurrence et enrôlement en échec', () => {
  it('[invitation-refusals:concurrent] deux code/register concurrents ne créent qu’un membre', async () => {
    await withJourney(async (journey) => {
      const { code } = await journey.invite(BRUNO);
      const first = await stage(journey, code);
      const second = await stage(journey, code);

      const results = await Promise.all([first.send(), second.send()]);

      expect(results.map((result) => result.status).toSorted((a, b) => a - b)).toEqual([200, 400]);
      expect(results.filter((result) => result.status === 400)).toEqual([UNUSABLE]);
      expect(await membersWith(journey.db, BRUNO.emailLabel)).toBe(1);
      expect(await countRows(journey.db, 'members')).toBe(2);
      expect(await countRows(journey.db, 'passkeys')).toBe(2);
      expect(await countRows(journey.db, 'unconsumed')).toBe(0);
      expect(await consumeAudits(journey.db)).toBe(1);
    });
  });

  it('[invitation-refusals:bad-passkey] une passkey invalide laisse l’invitation intacte, et la suivante, valide, réussit', async () => {
    await withJourney(async (journey) => {
      const { code } = await journey.invite(BRUNO);
      await refuseForgedPasskey(journey, code);
      expect(await countRows(journey.db, 'unconsumed')).toBe(1);
      expect(await countRows(journey.db, 'members')).toBe(1);
      expect(await countRows(journey.db, 'passkeys')).toBe(1);
      expect(await consumeAudits(journey.db)).toBe(0);

      await consumeByAnother(journey, code);
      expect(await countRows(journey.db, 'unconsumed')).toBe(0);
      expect(await membersWith(journey.db, BRUNO.emailLabel)).toBe(1);
    });
  });

  it('[invitation-refusals:no-prompt] code/check et code/register ne servent que sur une interaction de login ouverte', async () => {
    await withJourney(async (journey) => {
      const { code } = await journey.invite(BRUNO);
      const stray = journey.newBrowser();
      const interaction = `${journey.config.publicOrigin}/interaction/inconnue`;

      const check = await stray.postJson(`${interaction}/code/check`, { code });
      const register = await stray.postJson(`${interaction}/code/register`, { id: 'x' });

      expect(check.status).toBe(400);
      expect(register.status).toBe(400);
      expect(check.text).not.toContain(code);
      expect(await countRows(journey.db, 'unconsumed')).toBe(1);
    });
  });
});

describe('limiteur, journal et surface MCP', () => {
  it('[invitation-refusals:rate-limit] au-delà du seuil, code/check répond 429 ; code/register n’est pas concerné', async () => {
    await withJourney(async (journey) => {
      const { browser, interaction } = await arrive(journey);
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 30 && !statuses.includes(429); attempt += 1) {
        statuses.push((await checkCode(browser, interaction, UNKNOWN_CODE)).status);
      }

      const limited = statuses.indexOf(429);
      expect(limited).toBeGreaterThan(0);
      expect(limited).toBeLessThanOrEqual(20);
      expect(statuses.slice(0, limited).every((status) => status === 400)).toBe(true);
      const register = await browser.postJson(`${interaction}/code/register`, { id: 'x' });
      expect(register.status).toBe(400);
    });
  });

  it('[invitation-refusals:no-log] aucune ligne de journal ne contient un code, réussi ou refusé', async () => {
    await withJourney(async (journey) => {
      const invitation = await journey.invite(BRUNO);
      const other = await journey.invite(CHLOE);
      await makeUnusable(journey, other, 'consumed');
      const { browser, interaction } = await arrive(journey);
      await checkCode(browser, interaction, other.code);
      await checkCode(browser, interaction, UNKNOWN_CODE);
      await consumeByAnother(journey, invitation.code);

      const journal = journey.publicApp.logLines.join('\n');
      for (const code of [invitation.code, other.code, UNKNOWN_CODE]) {
        expect(journal).not.toContain(code);
        expect(journal).not.toContain(code.replaceAll('-', ''));
      }
      expect(journal).not.toContain('INV-');
    });
  });

  it('[invitation-refusals:no-mcp-tool] aucun outil MCP n’invite, ne révoque ni ne manipule de code (D-10)', async () => {
    await withJourney(async (journey) => {
      const token = await mintAccessToken(
        journey.config,
        { sub: journey.adminId },
        { clock: journey.clock },
      );
      const mcp = new Client({ name: 'test-client', version: '1.0.0' });
      await mcp.connect(
        new StreamableHTTPClientTransport(new URL(`${journey.config.publicOrigin}/mcp`), {
          fetch: createTestFetch({ port: journey.publicApp.port, host: 'prosperity.test' }),
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        }),
      );
      try {
        const { tools } = await mcp.listTools();
        const surface = JSON.stringify(tools);
        expect(tools.length).toBeGreaterThan(0);
        expect(surface).not.toMatch(/invit/iu);
        expect(surface).not.toMatch(/"code"/u);
      } finally {
        await mcp.close();
      }
    });
  });
});
