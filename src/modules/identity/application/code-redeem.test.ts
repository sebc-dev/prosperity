import { describe, expect, it } from 'vitest';
import { enrolment } from '../../../../test/support/bootstrap-harness.ts';
import {
  PUBLIC_ORIGIN,
  challengeFor as inviteChallenge,
  invitationHarness,
  issue as invite,
} from '../../../../test/support/invitation-harness.ts';
import {
  BOB,
  issue as issueLink,
  reattachmentHarness,
} from '../../../../test/support/reattachment-harness.ts';
import { redeemCodeEnrolment } from './code-redeem.ts';
import type { CodeRedeemDeps } from './code-redeem.ts';
import { checkReattachmentCode } from './reattachment.ts';

/** Les deux flux sur un même magasin de défis : celui que le navigateur annonce au contrôle du code. */
function bothFlows() {
  const invitations = invitationHarness();
  const reattachments = reattachmentHarness();
  const deps: CodeRedeemDeps = {
    invitations: invitations.deps,
    reattachments: { ...reattachments.deps, challenges: invitations.deps.challenges },
  };
  return { deps, invitations, reattachments };
}

type Flows = ReturnType<typeof bothFlows>;

/** Contrôle d'un code `ATT` : le défi émis porte `flow: reattachment`. */
async function linkChallenge(flows: Flows): Promise<string> {
  const code = await issueLink(flows.reattachments, 'new_device');
  const checked = await checkReattachmentCode(flows.deps.reattachments, code);
  if (!checked.ok) {
    throw new Error(`code refusé : ${checked.error}`);
  }
  return checked.value.challenge;
}

describe('redeemCodeEnrolment', () => {
  it('un défi de rattachement achève le rattachement : passkey ajoutée au membre existant, aucune invitation touchée', async () => {
    const flows = bothFlows();
    const challenge = await linkChallenge(flows);
    flows.invitations.writes.length = 0;

    const result = await redeemCodeEnrolment(flows.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual({ ok: true, value: { memberId: BOB } });
    expect(flows.reattachments.writes).toContainEqual({ lock: BOB });
    expect(flows.reattachments.verifications).toHaveLength(1);
    expect(flows.reattachments.verifications[0]).toMatchObject({
      expectedChallenge: challenge,
      expectedOrigin: PUBLIC_ORIGIN,
    });
    expect(flows.invitations.writes).toEqual([]);
    expect(flows.invitations.verifications).toEqual([]);
  });

  it('un défi d’invitation achève l’invitation : membre créé, aucun lien de rattachement touché', async () => {
    const flows = bothFlows();
    const code = await invite(flows.invitations);
    const challenge = await inviteChallenge(flows.invitations, code);
    flows.reattachments.writes.length = 0;

    const result = await redeemCodeEnrolment(flows.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result.ok).toBe(true);
    expect(flows.invitations.verifications).toHaveLength(1);
    expect(flows.invitations.verifications[0]).toMatchObject({
      expectedChallenge: challenge,
      expectedOrigin: PUBLIC_ORIGIN,
    });
    expect(flows.reattachments.writes).toEqual([]);
    expect(flows.reattachments.verifications).toEqual([]);
  });

  it('un défi inconnu est refusé sans aucune écriture ni vérification', async () => {
    const flows = bothFlows();

    const result = await redeemCodeEnrolment(flows.deps, enrolment('inconnu'), PUBLIC_ORIGIN);

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(flows.invitations.verifications).toEqual([]);
    expect(flows.reattachments.verifications).toEqual([]);
    expect(flows.reattachments.transactions.opened).toBe(0);
    expect(flows.invitations.transactions.opened).toBe(0);
  });

  it('le défi ne sert qu’une fois : le rejeu est refusé sans nouvelle écriture', async () => {
    const flows = bothFlows();
    const challenge = await linkChallenge(flows);
    await redeemCodeEnrolment(flows.deps, enrolment(challenge), PUBLIC_ORIGIN);
    const writes = flows.reattachments.writes.length;

    const replay = await redeemCodeEnrolment(flows.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(replay).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(flows.reattachments.writes).toHaveLength(writes);
  });
});
