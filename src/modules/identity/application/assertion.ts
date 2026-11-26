import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { Clock } from '../../../shared/clock.ts';
import type { Result } from '../../../shared/result.ts';
import { acceptsSignCounter } from '../domain/passkey.ts';
import type { PasskeyRecord, PasskeyStore, WebAuthnCeremonies } from './ports.ts';

/**
 * Vérifie l'assertion d'une passkey connue contre `expectedChallenge` et `expectedOrigin` (UV exigée
 * par les cérémonies), accepte le compteur de signature, puis note l'usage de la passkey. Partagé par
 * la connexion et le step-up : une seule lecture de ce qui fait foi.
 */
export async function checkAssertion(
  deps: {
    readonly ceremonies: WebAuthnCeremonies;
    readonly passkeys: PasskeyStore;
    readonly clock: Clock;
  },
  input: {
    readonly response: AuthenticationResponseJSON;
    readonly expectedChallenge: string;
    readonly expectedOrigin: string;
    readonly passkey: PasskeyRecord;
  },
): Promise<Result<undefined, 'verification-failed' | 'counter-regression'>> {
  const { response, expectedChallenge, expectedOrigin, passkey } = input;
  const verification = await deps.ceremonies.verifyAuthentication({
    response,
    expectedChallenge,
    expectedOrigin,
    credential: passkey,
  });
  if (!verification.verified) {
    return { ok: false, error: 'verification-failed' };
  }
  if (!acceptsSignCounter(passkey.counter, verification.newCounter)) {
    return { ok: false, error: 'counter-regression' };
  }
  await deps.passkeys.recordUse(passkey.id, verification.newCounter, deps.clock.now());
  return { ok: true, value: undefined };
}
