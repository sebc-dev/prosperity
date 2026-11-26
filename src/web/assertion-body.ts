import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';

const Base64Url = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(8192);

/**
 * Assertion WebAuthn envoyée par la page de login. Seuls les champs que la vérification lit sont
 * acceptés ; le reste (résultats d'extensions, attachement) est ignoré, et rien n'est transtypé :
 * l'objet rendu est construit champ par champ.
 */
const AssertionBody = z.object({
  id: Base64Url,
  rawId: Base64Url,
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: Base64Url,
    authenticatorData: Base64Url,
    signature: Base64Url,
    userHandle: Base64Url.exactOptional(),
  }),
});

/** Assertion validée au format `@simplewebauthn`, ou `undefined` si le corps n'a pas la forme attendue. */
export function parseAssertion(body: unknown): AuthenticationResponseJSON | undefined {
  const parsed = AssertionBody.safeParse(body);
  if (!parsed.success) {
    return undefined;
  }
  const { id, rawId, type, response } = parsed.data;
  return { id, rawId, type, clientExtensionResults: {}, response };
}
