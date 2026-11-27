import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import type { Result } from '../../../shared/result.ts';
import { consumeAnnouncedChallenge } from './challenge.ts';
import { redeemInvitation } from './invitations.ts';
import type { InvitationDeps, RedeemInvitationError } from './invitations.ts';
import type { ChallengeStore } from './ports.ts';
import { redeemReattachmentLink } from './reattachment.ts';
import type { ReattachmentDeps } from './reattachment.ts';

/** Les deux flux qui s'achèvent par l'enrôlement d'une passkey après la saisie d'un code. */
export interface CodeRedeemDeps {
  readonly invitations: InvitationDeps;
  readonly reattachments: ReattachmentDeps;
}

/**
 * Finalise l'enrôlement d'un code saisi, quel que soit son type : le navigateur ne dit pas de quel
 * flux il s'agit, c'est le défi qu'il annonce qui le porte (`context.flow`, écrit au contrôle du
 * code). Le défi est donc consommé **une seule fois**, ici, puis rendu tel quel au service du flux
 * (invitation par défaut, rattachement si `flow` vaut `reattachment`), qui le « consomme » à son tour
 * par le magasin de relecture ci-dessous : aucun second accès à la base. Un défi inconnu, périmé ou
 * déjà consommé est `challenge-invalid`, sans aucun effet.
 */
export async function redeemCodeEnrolment(
  deps: CodeRedeemDeps,
  response: RegistrationResponseJSON,
  expectedOrigin: string,
): Promise<Result<{ readonly memberId: string }, RedeemInvitationError>> {
  const issued = await consumeAnnouncedChallenge(
    deps.invitations.challenges,
    response.response.clientDataJSON,
    'registration',
    deps.invitations.clock.now(),
  );
  if (issued === undefined) {
    return { ok: false, error: 'challenge-invalid' };
  }
  const challenges: ChallengeStore = {
    save: (challenge) => deps.invitations.challenges.save(challenge),
    consume: () => Promise.resolve(issued.context),
  };
  return issued.context['flow'] === 'reattachment'
    ? redeemReattachmentLink({ ...deps.reattachments, challenges }, response, expectedOrigin)
    : redeemInvitation({ ...deps.invitations, challenges }, response, expectedOrigin);
}
