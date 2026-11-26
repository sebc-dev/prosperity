import { challengeFromClientData } from '../domain/passkey.ts';
import type { ChallengeContext, ChallengePurpose, ChallengeStore } from './ports.ts';

/**
 * Consomme le défi annoncé par le navigateur dans `clientDataJSON` (flux à identifiants
 * découvrables : le serveur ne sait pas d'avance quel défi attendre). `undefined` si
 * `clientDataJSON` n'annonce aucun défi, ou si le défi est inconnu, déjà consommé, expiré à `now` ou
 * émis pour un autre usage que `purpose`. La consommation est atomique : un seul appelant le reçoit.
 */
export async function consumeAnnouncedChallenge(
  challenges: ChallengeStore,
  clientDataJSON: string,
  purpose: ChallengePurpose,
  now: Temporal.Instant,
): Promise<{ readonly challenge: string; readonly context: ChallengeContext } | undefined> {
  const challenge = challengeFromClientData(clientDataJSON);
  if (challenge === undefined) {
    return undefined;
  }
  const context = await challenges.consume(challenge, purpose, now);
  return context === undefined ? undefined : { challenge, context };
}
