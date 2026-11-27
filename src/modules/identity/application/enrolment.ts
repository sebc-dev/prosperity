import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import type { Result } from '../../../shared/result.ts';
import { consumeAnnouncedChallenge } from './challenge.ts';
import type {
  ChallengeContext,
  ChallengeStore,
  NewPasskey,
  VerifiedRegistration,
  WebAuthnCeremonies,
} from './ports.ts';

/** Enrôlement vérifié : la réponse du navigateur a été acceptée par la cérémonie. */
export type AcceptedRegistration = Extract<VerifiedRegistration, { readonly verified: true }>;

/** Passkey à écrire pour `memberId` à partir d'un enrôlement vérifié, créée à `createdAt`. */
export function newPasskey(
  memberId: string,
  verification: AcceptedRegistration,
  createdAt: Temporal.Instant,
): NewPasskey {
  const { credential, backedUp, deviceType } = verification;
  return {
    memberId,
    credentialId: credential.id,
    publicKey: credential.publicKey,
    counter: credential.counter,
    transports: credential.transports,
    backedUp,
    deviceType,
    createdAt,
  };
}

export type EnrolmentError = 'challenge-invalid' | 'verification-failed';

/**
 * Début commun des consommations d'un code (invitation, lien de rattachement) : consomme le défi
 * annoncé par le navigateur (avant toute autre vérification), en lit le contexte avec `parseContext`
 * (`undefined` : contexte d'un autre flux ou forgé), puis vérifie l'enrôlement contre
 * `expectedOrigin`. Rien n'est écrit en base hors la consommation du défi.
 */
export async function verifyEnrolment<Context>(
  deps: { readonly challenges: ChallengeStore; readonly ceremonies: WebAuthnCeremonies },
  input: {
    readonly response: RegistrationResponseJSON;
    readonly expectedOrigin: string;
    readonly now: Temporal.Instant;
    readonly parseContext: (context: ChallengeContext) => Context | undefined;
  },
): Promise<
  Result<{ readonly context: Context; readonly verification: AcceptedRegistration }, EnrolmentError>
> {
  const { response, expectedOrigin, now, parseContext } = input;
  const issued = await consumeAnnouncedChallenge(
    deps.challenges,
    response.response.clientDataJSON,
    'registration',
    now,
  );
  const context = issued === undefined ? undefined : parseContext(issued.context);
  if (issued === undefined || context === undefined) {
    return { ok: false, error: 'challenge-invalid' };
  }
  const verification = await deps.ceremonies.verifyRegistration({
    response,
    expectedChallenge: issued.challenge,
    expectedOrigin,
  });
  return verification.verified
    ? { ok: true, value: { context, verification } }
    : { ok: false, error: 'verification-failed' };
}
