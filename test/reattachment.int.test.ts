import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPkce, loginWithPasskey, redeemWithInvitation } from './support/oauth-flow.ts';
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

interface PasskeyState {
  readonly credential_id: string;
  readonly disabled: boolean;
}

async function passkeyStates(db: Kysely<unknown>, memberId: string): Promise<PasskeyState[]> {
  const result = await sql<PasskeyState>`
    SELECT credential_id, disabled_at IS NOT NULL AS disabled FROM prosperity.passkeys
    WHERE member_id = ${memberId} ORDER BY created_at, id`.execute(db);
  return result.rows;
}

async function memberRow(db: Kysely<unknown>, memberId: string) {
  const result = await sql<{ status: string; revoked_at: Date | null }>`
    SELECT status, revoked_at FROM prosperity.members WHERE id = ${memberId}`.execute(db);
  return result.rows[0];
}

describe('réactivation d’un membre révoqué par la page des membres', () => {
  it('[reattachment:reactivation] révoqué → lien de réactivation → nouvelle passkey → même membre, actif, anciennes passkeys mortes', async () => {
    const before = await journey.tokensVia(enterWithPasskey(journey.bobDevice));
    const stale = before.refresh;
    expect(await journey.revokeMemberByPage(journey.bobId)).toBe(200);
    await expect(journey.householdContext(before.access)).rejects.toThrow(
      /401|unauthori[sz]ed|invalid_token/iu,
    );

    const issued = await journey.reactivateByPage(journey.bobId);
    expect(issued.status).toBe(200);
    expect(issued.headers['cache-control']).toBe('no-store');
    expect(issued.code).toMatch(/^ATT-/u);
    const newDevice = journey.newAuthenticator();
    const fresh = await journey.tokenVia(enterWithCode(newDevice, issued.code ?? ''));

    expect(await journey.memberIdOf(fresh)).toBe(journey.bobId);
    expect(await memberRow(journey.db, journey.bobId)).toMatchObject({
      status: 'active',
      revoked_at: null,
    });
    const passkeys = await passkeyStates(journey.db, journey.bobId);
    expect(passkeys.map((passkey) => passkey.disabled)).toEqual([true, false]);
    // Les refresh tokens d'avant la révocation ne reviennent pas avec le membre.
    expect(await journey.refresh(stale)).toMatchObject({ error: 'invalid_grant' });
    expect(await auditActions(journey.db, 'member.')).toEqual([
      'member.revoke',
      'member.reactivate',
    ]);
    expect(await auditActions(journey.db, 'reattachment.')).toEqual([
      'reattachment.issue',
      'reattachment.consume',
    ]);

    // L'ancien appareil reste refusé : seule la nouvelle passkey ouvre l'accès.
    const browser = journey.newBrowser();
    const interaction = await journey.startAuthorization(browser, createPkce());
    const oldDevice = await loginWithPasskey(browser, interaction, journey.bobDevice);
    expect(oldDevice.page.status).toBe(401);
  });
});

describe('un lien de rattachement inutilisable ne révèle rien', () => {
  /** Refus d'une invitation consommée : la référence que les liens doivent reproduire à l'identique. */
  async function invitationRefusal() {
    const { code } = await journey.invite({
      emailLabel: 'chloe@example.test',
      displayName: 'Chloé',
    });
    const browser = journey.newBrowser();
    const interaction = await journey.startAuthorization(browser, createPkce());
    const entered = await redeemWithInvitation(
      browser,
      interaction,
      journey.newAuthenticator(),
      code,
    );
    expect(entered.page.status).toBe(200);
    return journey.checkCode(code);
  }

  it('[reattachment:refusals] consommé, expiré (25 h), révoqué ou inconnu : même statut et même corps que les invitations', async () => {
    const reference = await invitationRefusal();
    expect(reference.status).toBe(400);
    expect(JSON.parse(reference.body)).toEqual({ error: 'invitation_unusable' });

    const consumed = await journey.issueLinkByPage(journey.bobId);
    await journey.tokenVia(enterWithCode(journey.newAuthenticator(), consumed.code ?? ''));
    const revoked = await journey.issueLinkByPage(journey.bobId);
    await sql`UPDATE prosperity.reattachment_links SET revoked_at = ${journey.clock.now().toString()}
      WHERE code_hash = sha256(convert_to(${revoked.code ?? ''}, 'UTF8'))`.execute(journey.db);
    const expired = await journey.issueLinkByPage(journey.bobId);
    journey.clock.advance({ hours: 25 });

    expect(await journey.checkCode(consumed.code ?? '')).toEqual(reference);
    expect(await journey.checkCode(revoked.code ?? '')).toEqual(reference);
    expect(await journey.checkCode(expired.code ?? '')).toEqual(reference);
    expect(await journey.checkCode('ATT-0000-0000-0000-0000')).toEqual(reference);
    expect(await journey.checkCode('n’importe quoi')).toEqual(reference);
  });

  it('[reattachment:subject] un lien de réactivation devenu sans objet (membre réactivé ailleurs) est refusé de même', async () => {
    const reference = await invitationRefusal();
    await journey.revokeMemberByPage(journey.bobId);
    const stale = await journey.reactivateByPage(journey.bobId);
    const winner = await journey.reactivateByPage(journey.bobId);
    await journey.tokenVia(enterWithCode(journey.newAuthenticator(), winner.code ?? ''));

    expect(await journey.checkCode(stale.code ?? '')).toEqual(reference);
  });
});

describe('émission : l’objet du lien suit l’état du membre', () => {
  it('[reattachment:purpose] un lien de nouvel appareil pour un révoqué et une réactivation pour un actif sont refusés à l’émission', async () => {
    expect((await journey.reactivateByPage(journey.bobId)).status).toBe(409);
    await journey.revokeMemberByPage(journey.bobId);
    const refused = await journey.issueLinkByPage(journey.bobId);

    expect(refused.status).toBe(409);
    expect(JSON.parse(refused.body)).toEqual({ error: 'member_revoked' });
    expect(refused.code).toBeUndefined();
    expect(await auditActions(journey.db, 'reattachment.')).toEqual([]);
  });

  it('[reattachment:duration] la durée du lien est bornée de 1 à 168 heures', async () => {
    const tooShort = await journey.issueLinkByPage(journey.bobId, '0');
    const tooLong = await journey.issueLinkByPage(journey.bobId, '169');
    const malformed = await journey.issueLinkByPage(journey.bobId, '1e1');
    const shortest = await journey.issueLinkByPage(journey.bobId, '1');

    expect(JSON.parse(tooShort.body)).toEqual({ error: 'invalid_duration' });
    expect(JSON.parse(tooLong.body)).toEqual({ error: 'invalid_duration' });
    expect(malformed.status).toBe(400);
    expect(shortest.status).toBe(200);
    const row = await sql<{ hours: number }>`
      SELECT extract(epoch FROM expires_at - created_at)::int / 3600 AS hours
      FROM prosperity.reattachment_links`.execute(journey.db);
    expect(row.rows).toEqual([{ hours: 1 }]);
  });

  it('[reattachment:step-up] sans assertion fraîche, ni lien ni réactivation : 403 et aucune écriture', async () => {
    const { admin, bobId } = journey;
    const noAssertion = await admin.client.post(
      `/members/${bobId}/reattachment-link`,
      { hours: '24' },
      { cookie: admin.cookie },
    );
    const noReactivation = await admin.client.post(
      `/members/${bobId}/reactivate`,
      {},
      { cookie: admin.cookie },
    );
    const anonymous = await admin.client.post(`/members/${bobId}/reattachment-link`, {
      hours: '24',
    });

    expect([noAssertion.status, noReactivation.status]).toEqual([403, 403]);
    expect(anonymous.status).toBe(303);
    expect(await auditActions(journey.db, 'reattachment.')).toEqual([]);
  });

  it('[reattachment:page] la page des membres offre le lien aux actifs et la réactivation aux révoqués', async () => {
    const { admin, bobId } = journey;
    const active = await admin.client.get('/', { cookie: admin.cookie });
    expect(active.text).toContain('data-action="issue-link"');
    expect(active.text).toContain('id="link-hours"');
    expect(active.text).not.toContain('data-action="reactivate-member"');

    await journey.revokeMemberByPage(bobId);
    const revoked = await admin.client.get('/', { cookie: admin.cookie });
    expect(revoked.text).toContain(`data-action="reactivate-member" data-id="${bobId}"`);
  });
});
