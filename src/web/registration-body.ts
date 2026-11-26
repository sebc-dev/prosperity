import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';

const Base64Url = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(16_384);

const Transport = z.enum(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']);

/**
 * Réponse d'enrôlement WebAuthn envoyée par une page d'admin. Seuls les champs que la vérification
 * lit sont acceptés ; le reste (résultats d'extensions, attachement) est ignoré, et rien n'est
 * transtypé : l'objet rendu est construit champ par champ.
 */
const RegistrationBody = z.object({
  id: Base64Url,
  rawId: Base64Url,
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: Base64Url,
    attestationObject: Base64Url,
    transports: z.array(Transport).max(8).exactOptional(),
  }),
});

/** Réponse validée au format `@simplewebauthn`, ou `undefined` si le corps n'a pas la forme attendue. */
export function parseRegistration(body: unknown): RegistrationResponseJSON | undefined {
  const parsed = RegistrationBody.safeParse(body);
  return parsed.success
    ? {
        id: parsed.data.id,
        rawId: parsed.data.rawId,
        type: parsed.data.type,
        clientExtensionResults: {},
        response: parsed.data.response,
      }
    : undefined;
}
