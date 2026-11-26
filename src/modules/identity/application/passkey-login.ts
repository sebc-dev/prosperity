import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/server';
import type { Clock } from '../../../shared/clock.ts';
import type { Result } from '../../../shared/result.ts';
import {
  acceptsSignCounter,
  challengeExpiry,
  challengeFromClientData,
  passkeyState,
} from '../domain/passkey.ts';
import type { ChallengeStore, MemberDirectory, PasskeyStore, WebAuthnCeremonies } from './ports.ts';

/** Dépendances de la connexion par passkey ; le RP ID vit dans `ceremonies`. */
export interface PasskeyLoginDeps {
  readonly ceremonies: WebAuthnCeremonies;
  readonly challenges: ChallengeStore;
  readonly passkeys: PasskeyStore;
  readonly directory: MemberDirectory;
  readonly clock: Clock;
}

/**
 * Raison d'un refus. Délibérément grossière côté appelant : l'écran de login n'a pas à distinguer
 * un défi rejoué d'un défi expiré (aucune information utile à un attaquant).
 */
export type PasskeyLoginError =
  | 'challenge-invalid'
  | 'unknown-passkey'
  | 'passkey-disabled'
  | 'member-inactive'
  | 'verification-failed'
  | 'counter-regression';

/** Options à relayer au navigateur ; le défi est stocké pour 5 minutes et à usage unique. */
export async function startPasskeyLogin(
  deps: PasskeyLoginDeps,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const options = await deps.ceremonies.authenticationOptions();
  await deps.challenges.save({
    challenge: options.challenge,
    purpose: 'authentication',
    context: {},
    expiresAt: challengeExpiry(deps.clock.now()),
  });
  return options;
}

/**
 * Vérifie l'assertion d'un navigateur. `expectedOrigin` est l'origine du contexte appelant (une
 * seule, jamais l'union des origines connues). Le défi est consommé avant toute autre vérification :
 * une assertion refusée brûle son défi. Rend le membre actif propriétaire de la passkey.
 */
export async function finishPasskeyLogin(
  deps: PasskeyLoginDeps,
  response: AuthenticationResponseJSON,
  expectedOrigin: string,
): Promise<Result<{ readonly memberId: string }, PasskeyLoginError>> {
  const now = deps.clock.now();
  const challenge = challengeFromClientData(response.response.clientDataJSON);
  if (challenge === undefined) {
    return { ok: false, error: 'challenge-invalid' };
  }
  const issued = await deps.challenges.consume(challenge, 'authentication', now);
  if (issued === undefined) {
    return { ok: false, error: 'challenge-invalid' };
  }
  const passkey = await deps.passkeys.findByCredentialId(response.id);
  if (passkey === undefined) {
    return { ok: false, error: 'unknown-passkey' };
  }
  if (passkeyState(passkey.disabledAt) === 'disabled') {
    return { ok: false, error: 'passkey-disabled' };
  }
  const member = await deps.directory.findActiveMember(passkey.memberId);
  if (member === undefined) {
    return { ok: false, error: 'member-inactive' };
  }
  const verification = await deps.ceremonies.verifyAuthentication({
    response,
    expectedChallenge: challenge,
    expectedOrigin,
    credential: passkey,
  });
  if (!verification.verified) {
    return { ok: false, error: 'verification-failed' };
  }
  if (!acceptsSignCounter(passkey.counter, verification.newCounter)) {
    return { ok: false, error: 'counter-regression' };
  }
  await deps.passkeys.recordUse(passkey.id, verification.newCounter, now);
  return { ok: true, value: { memberId: member.id } };
}
