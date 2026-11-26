/** Une passkey `disabled` ne peut plus ouvrir de session (révocation du membre, retrait). */
export type PasskeyState = 'active' | 'disabled';

/** Durée de vie d'un défi WebAuthn, en minutes (usage unique, consommé atomiquement). */
const CHALLENGE_TTL_MINUTES = 5;

export function passkeyState(disabledAt: Temporal.Instant | undefined): PasskeyState {
  return disabledAt === undefined ? 'active' : 'disabled';
}

/** Instant à partir duquel un défi émis à `issuedAt` n'est plus consommable. */
export function challengeExpiry(issuedAt: Temporal.Instant): Temporal.Instant {
  return issuedAt.add({ minutes: CHALLENGE_TTL_MINUTES });
}

/**
 * Le compteur de signature d'une passkey synchronisée reste à 0 : `0 → 0` est accepté. Dans tous les
 * autres cas le compteur reçu doit dépasser le compteur stocké (un compteur qui recule trahit un
 * clone de l'authentificateur).
 */
export function acceptsSignCounter(stored: number, received: number): boolean {
  return (stored === 0 && received === 0) || received > stored;
}

/** `clientDataJSON` (base64url) → texte UTF-8, `undefined` si l'encodage est invalide. */
function decodeBase64Url(value: string): string | undefined {
  try {
    // `atob` accepte l'absence de remplissage `=` (décodage tolérant du standard WHATWG).
    const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(binary, (char) => char.charCodeAt(0)),
    );
  } catch {
    return undefined;
  }
}

/**
 * Défi annoncé par le navigateur dans `clientDataJSON` : c'est lui qui désigne le défi à consommer
 * (flux à identifiants découvrables : le serveur ne sait pas d'avance à qui répond le navigateur).
 * `undefined` si `clientDataJSON` n'est pas un JSON portant un `challenge` textuel.
 */
export function challengeFromClientData(clientDataJSON: string): string | undefined {
  const text = decodeBase64Url(clientDataJSON);
  if (text === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || !('challenge' in parsed)) {
    return undefined;
  }
  return typeof parsed.challenge === 'string' ? parsed.challenge : undefined;
}
