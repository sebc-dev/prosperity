import type { NewPasskey, VerifiedRegistration } from './ports.ts';

/** Passkey à écrire pour `memberId` à partir d'un enrôlement vérifié, créée à `createdAt`. */
export function newPasskey(
  memberId: string,
  verification: Extract<VerifiedRegistration, { readonly verified: true }>,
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
