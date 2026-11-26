import { z } from 'zod';

/**
 * Contrat de `get_household_context` (D-16), source de l'`outputSchema` de l'outil. Forme additive :
 * aucun champ n'est retiré ni renommé, aucun `.strict()` n'est posé sur la sortie, pour que la
 * politique d'écriture (phase 5) et les comptes (phase 3) s'étendent par des champs optionnels.
 */
export const HouseholdContextSchema = z.object({
  member: z.object({
    id: z.uuid(),
    display_name: z.string(),
    email: z.string(),
    role: z.enum(['admin', 'member']),
  }),
  household: z.object({ name: z.string(), currency: z.literal('EUR') }),
  other_members: z.array(z.object({ display_name: z.string() })),
  preferences: z.object({ locale: z.string(), timezone: z.string() }),
  accounts: z.array(z.object({ id: z.uuid(), name: z.string() })),
  write_policy: z.object({ status: z.literal('not_configured') }),
});
