import type {
  McpServer,
  ServerContext,
  StandardSchemaWithJSON,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { IdentityServices, Principal } from '../modules/identity/public.ts';
import type { Result } from '../shared/result.ts';

/** Services applicatifs que reçoit un outil : jamais un accès direct à la base. */
export interface ToolServices {
  readonly identity: IdentityServices;
}

/** Schéma de sortie d'un outil : un objet, car `structuredContent` est un enregistrement JSON. */
type StructuredOutputSchema = z.ZodType<Record<string, unknown>>;

/** Les quatre annotations sont obligatoires : elles pilotent les approbations côté Claude. */
interface ToolAnnotationsRequired {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

interface ToolConfig<In extends z.ZodType, Out extends StructuredOutputSchema> {
  readonly title: string;
  readonly description: string;
  readonly inputSchema: In;
  readonly outputSchema: Out;
  readonly annotations: ToolAnnotationsRequired;
}

/**
 * Handler d'outil : le `Principal` vient toujours du jeton (relu en base par le gate), jamais d'un
 * argument. Un échec métier nommé est rendu en `Result`, pas en exception.
 */
type ToolHandler<In extends z.ZodType, Out extends StructuredOutputSchema> = (
  principal: Principal,
  input: z.output<In>,
  services: ToolServices,
) => Promise<Result<z.output<Out>, string>>;

/** Outil prêt à être enregistré ; seul `registerTools` l'enregistre sur un serveur. */
export interface ToolDefinition {
  readonly name: string;
  readonly register: (server: McpServer, services: ToolServices) => void;
}

const PrincipalSchema: z.ZodType<Principal> = z.object({
  memberId: z.uuid(),
  role: z.enum(['admin', 'member']),
});

/**
 * Principal posé par le gate (`authInfo.extra.principal`), re-validé par zod. Son absence est une
 * erreur de câblage (un outil monté hors du gate) : on échoue fermé, sans jamais deviner une identité.
 */
function principalOf(ctx: ServerContext): Principal {
  const parsed = PrincipalSchema.safeParse(ctx.http?.authInfo?.extra?.['principal']);
  if (!parsed.success) {
    throw new Error('principal absent : outil appelé hors du gate d authentification');
  }
  return parsed.data;
}

/**
 * Seule porte d'enregistrement d'un outil (règles Semgrep `tool-handler-without-principal` et
 * `raw-registertool`). L'enveloppe impose les annotations, résout le `Principal` du jeton et rend
 * `content` (texte JSON, lu à coup sûr par le modèle) et `structuredContent` (validé par `outputSchema`).
 */
export function defineTool<In extends z.ZodType, Out extends StructuredOutputSchema>(
  name: string,
  config: ToolConfig<In, Out>,
  handler: ToolHandler<In, Out>,
): ToolDefinition {
  return {
    name,
    register(server, services) {
      const inputSchema: StandardSchemaWithJSON = config.inputSchema;
      const outputSchema: StandardSchemaWithJSON = config.outputSchema;
      server.registerTool(
        name,
        {
          title: config.title,
          description: config.description,
          inputSchema,
          outputSchema,
          annotations: { ...config.annotations },
        },
        async (rawInput: unknown, ctx: ServerContext) => {
          // Le SDK a déjà validé l'entrée ; `parse` la type pour le handler (et refuse tout écart).
          const input = config.inputSchema.parse(rawInput);
          const outcome = await handler(principalOf(ctx), input, services);
          if (!outcome.ok) {
            return { isError: true, content: [{ type: 'text' as const, text: outcome.error }] };
          }
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(outcome.value) }],
            structuredContent: outcome.value,
          };
        },
      );
    },
  };
}

/** Enregistre chaque outil sur le serveur (un serveur frais par requête, transport sans état). */
export function registerTools(
  server: McpServer,
  tools: readonly ToolDefinition[],
  services: ToolServices,
): void {
  for (const tool of tools) {
    tool.register(server, services);
  }
}
