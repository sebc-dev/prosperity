import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startInvitationJourney } from './support/invitation-journey.ts';
import type { InvitationJourney } from './support/invitation-journey.ts';
import {
  CLAUDE_CALLBACK,
  answerConsent,
  createPkce,
  redeemWithInvitation,
} from './support/oauth-flow.ts';

const BRUNO = { emailLabel: 'bruno@example.test', displayName: 'Bruno' };

let journey: InvitationJourney;

// Un foyer neuf par test : l'ordre des tests est aléatoire et chacun compte les lignes d'audit.
beforeEach(async () => {
  journey = await startInvitationJourney();
});

afterEach(async () => {
  await journey.close();
});

interface AuditRow {
  readonly action: string;
  readonly actor_member_id: string | null;
  readonly target_member_id: string | null;
}

async function auditRows(db: Kysely<unknown>): Promise<AuditRow[]> {
  const result = await sql<AuditRow>`
    SELECT action, actor_member_id, target_member_id FROM prosperity.audit_log
    WHERE action LIKE 'invitation.%' ORDER BY id`.execute(db);
  return result.rows;
}

describe('traceur : de l’invitation créée par l’admin à l’identité du nouveau membre dans Claude', () => {
  it('[invitations:tracer] code reçu → « J’ai une invitation » → passkey → consentement → jeton → get_household_context sous la nouvelle identité', async () => {
    const { code } = await journey.invite(BRUNO);

    // Le parcours de l'invité : /authorize, écran de login, code, enrôlement de sa passkey.
    const browser = journey.newBrowser();
    const pkce = createPkce();
    const interaction = await journey.startAuthorization(browser, pkce);
    const login = await browser.request(interaction);
    expect(login.text).toContain("J'ai une invitation");
    expect(login.text).toContain('data-action="invitation-redeem"');
    expect(login.text).toContain('id="invitation-code"');

    const guest = journey.newAuthenticator();
    const entered = await redeemWithInvitation(browser, interaction, guest, code);
    expect(entered.options.status).toBe(200);
    expect(entered.page.status).toBe(200);
    expect(entered.page.text).toContain('Accepter');

    const done = await answerConsent(browser, entered.page.url, 'consent');
    const callback = done.external;
    expect(callback?.origin).toBe(new URL(CLAUDE_CALLBACK).origin);
    expect(callback?.searchParams.get('iss')).toBe(journey.config.issuer);

    const token = await journey.exchange(browser, pkce, callback?.searchParams.get('code') ?? '');
    const context = await journey.householdContext(token);

    // L'invité est `member`, avec l'étiquette et le nom de l'invitation.
    expect(context).toMatchObject({
      member: { role: 'member', email: BRUNO.emailLabel, display_name: BRUNO.displayName },
      household: { name: 'Foyer Dupont' },
      other_members: [{ display_name: 'Alice' }],
    });

    // Un acte, une ligne d'audit : création par l'admin, consommation par le nouveau membre.
    const memberId = z.object({ member: z.object({ id: z.string() }) }).parse(context).member.id;
    expect(memberId).not.toBe(journey.adminId);
    expect(await auditRows(journey.db)).toEqual([
      { action: 'invitation.create', actor_member_id: journey.adminId, target_member_id: null },
      { action: 'invitation.consume', actor_member_id: memberId, target_member_id: memberId },
    ]);
  });

  it('[invitations:single-use] le code consommé ne sert plus : même statut et même corps qu’un code inconnu', async () => {
    const { code } = await journey.invite({
      emailLabel: 'chloe@example.test',
      displayName: 'Chloé',
    });
    const first = journey.newBrowser();
    const interaction = await journey.startAuthorization(first, createPkce());
    const entered = await redeemWithInvitation(
      first,
      interaction,
      journey.newAuthenticator(),
      code,
    );
    expect(entered.page.status).toBe(200);

    const second = journey.newBrowser();
    const again = await journey.startAuthorization(second, createPkce());
    const replay = await redeemWithInvitation(second, again, journey.newAuthenticator(), code);

    expect(replay.page.status).toBe(400);
    expect(JSON.parse(replay.page.text)).toEqual({ error: 'invitation_unusable' });
  });
});
