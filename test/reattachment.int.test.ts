import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPkce } from './support/oauth-flow.ts';
import {
  enterWithCode,
  enterWithPasskey,
  startReattachmentJourney,
} from './support/reattachment-journey.ts';
import type { ReattachmentJourney } from './support/reattachment-journey.ts';

let journey: ReattachmentJourney;

// Un foyer neuf par test : l'ordre des tests est aléatoire et chacun compte les lignes d'audit.
beforeEach(async () => {
  journey = await startReattachmentJourney();
});

afterEach(async () => {
  await journey.close();
});

async function activePasskeys(db: Kysely<unknown>, memberId: string): Promise<number> {
  const result = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM prosperity.passkeys
    WHERE member_id = ${memberId} AND disabled_at IS NULL`.execute(db);
  return result.rows[0]?.n ?? 0;
}

async function auditActions(db: Kysely<unknown>, prefix: string): Promise<string[]> {
  const pattern = prefix + '%';
  const result = await sql<{ action: string }>`
    SELECT action FROM prosperity.audit_log WHERE action LIKE ${pattern} ORDER BY id`.execute(db);
  return result.rows.map((row) => row.action);
}

describe('traceur : un lien de l’admin ajoute une passkey au même membre dans le flux OAuth', () => {
  it('[reattachment:tracer] lien ATT émis par la page → code saisi → seconde passkey → jeton → même member.id', async () => {
    // Avant : Bob entre avec la passkey de son appareil d'origine.
    const before = await journey.tokenVia(enterWithPasskey(journey.bobDevice));
    expect(await journey.memberIdOf(before)).toBe(journey.bobId);

    const issued = await journey.issueLinkByPage(journey.bobId);
    expect(issued.status).toBe(200);
    expect(issued.headers['cache-control']).toBe('no-store');
    expect(issued.code).toMatch(/^ATT-/u);

    // Après : Bob saisit le lien depuis un nouvel appareil et s'enrôle avec un second authentificateur.
    const newDevice = journey.newAuthenticator();
    const after = await journey.tokenVia(enterWithCode(newDevice, issued.code ?? ''));

    expect(await journey.memberIdOf(after)).toBe(journey.bobId);
    expect(await activePasskeys(journey.db, journey.bobId)).toBe(2);
    expect(await auditActions(journey.db, 'reattachment.')).toEqual([
      'reattachment.issue',
      'reattachment.consume',
    ]);

    // Et la nouvelle passkey ouvre bien l'accès à elle seule, sans le lien.
    const again = await journey.tokenVia(enterWithPasskey(newDevice));
    expect(await journey.memberIdOf(again)).toBe(journey.bobId);
  });

  it('[reattachment:single-use] le lien consommé ne sert plus : même statut et même corps que pour une invitation', async () => {
    const issued = await journey.issueLinkByPage(journey.bobId);
    await journey.tokenVia(enterWithCode(journey.newAuthenticator(), issued.code ?? ''));

    const browser = journey.newBrowser();
    const interaction = await journey.startAuthorization(browser, createPkce());
    const replay = await browser.postJson(`${interaction}/code/check`, { code: issued.code });
    const unknown = await browser.postJson(`${interaction}/code/check`, {
      code: 'INV-0000-0000-0000-0000',
    });

    expect(replay.status).toBe(400);
    expect(JSON.parse(replay.text)).toEqual({ error: 'invitation_unusable' });
    expect({ status: replay.status, body: replay.text }).toEqual({
      status: unknown.status,
      body: unknown.text,
    });
  });
});
