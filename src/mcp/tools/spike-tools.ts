import { z } from 'zod';
import type { Principal } from '../../modules/identity/public.ts';
import { defineAppTool } from '../define-tool.ts';
import type { ToolDefinition, ToolServices } from '../define-tool.ts';
import { SPIKE_RESOURCE_URI } from '../ui/spike-resource.ts';

const MemberSchema = z.object({ id: z.string(), display_name: z.string() });

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Membre du jeton relu en base par les services d'identité : jamais un argument de l'outil. */
async function memberOf(principal: Principal, services: ToolServices) {
  const context = await services.identity.getHouseholdContext(principal);
  return context.ok
    ? {
        ok: true as const,
        value: { id: context.value.member.id, display_name: context.value.member.display_name },
      }
    : context;
}

const spikeShowApp = defineAppTool(
  'spike_show_app',
  {
    title: 'Essai MCP Apps',
    description:
      "Affiche la page d'essai MCP Apps de Prosperity (vérification technique, lecture seule) : " +
      'elle montre le nom du membre connecté et permet de relancer la vérification depuis la page.',
    inputSchema: z.object({}),
    outputSchema: z.object({ member: MemberSchema }),
    annotations: READ_ONLY,
    ui: { resourceUri: SPIKE_RESOURCE_URI, visibility: ['model', 'app'] },
  },
  async (principal: Principal, _input: unknown, services: ToolServices) => {
    const member = await memberOf(principal, services);
    return member.ok ? { ok: true, value: { member: member.value } } : member;
  },
);

const spikeAppPing = defineAppTool(
  'spike_app_ping',
  {
    title: "Vérification de l'identité depuis la page",
    description:
      "Appelé par la page d'essai MCP Apps, pas par Claude : renvoie l'identité du membre du jeton " +
      "et l'instant du serveur. Lecture seule.",
    inputSchema: z.object({}),
    outputSchema: z.object({ member: MemberSchema, at: z.string() }),
    annotations: READ_ONLY,
    ui: { resourceUri: SPIKE_RESOURCE_URI, visibility: ['app'] },
  },
  async (principal: Principal, _input: unknown, services: ToolServices) => {
    const member = await memberOf(principal, services);
    return member.ok
      ? { ok: true, value: { member: member.value, at: services.clock.now().toString() } }
      : member;
  },
);

/** Outils du spike, enregistrés seulement quand `PROSPERITY_MCP_APPS_SPIKE` n'est pas `off`. */
export const SPIKE_TOOLS: readonly ToolDefinition[] = [spikeShowApp, spikeAppPing];
