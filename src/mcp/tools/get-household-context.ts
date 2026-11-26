import { z } from 'zod';
import type { Principal } from '../../modules/identity/public.ts';
import { HouseholdContextSchema } from '../contracts/household-context.ts';
import { defineTool } from '../define-tool.ts';
import type { ToolServices } from '../define-tool.ts';

/** Contexte du foyer pour le membre du jeton (D-16) : aucun argument, l'identité vient du jeton. */
export const getHouseholdContext = defineTool(
  'get_household_context',
  {
    title: 'Contexte du foyer',
    description:
      'Renvoie le membre connecté (id, nom affiché, email, rôle), le foyer et sa devise, les autres ' +
      'membres actifs (nom seulement), les préférences du membre, les comptes et la politique ' +
      "d'écriture. À appeler en début de conversation.",
    inputSchema: z.object({}),
    outputSchema: HouseholdContextSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  async (principal: Principal, _input: unknown, services: ToolServices) => {
    const result = await services.identity.getHouseholdContext(principal);
    // Le service rend une vue en lecture seule : le contrat D-16 la valide et la copie en sortie.
    return result.ok ? { ok: true, value: HouseholdContextSchema.parse(result.value) } : result;
  },
);
