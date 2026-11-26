import type { z } from 'zod';
import type { DiagnosticDeps, DiagnosticOptions, Verdict, VerdictStatus } from './types.ts';

/** Limite de claude.ai pour les réponses de ses endpoints : au-delà, la requête est abandonnée. */
export const DEFAULT_TIMEOUT_MS = 10_000;

/** Ce que reçoit chaque contrôle : l'origine jugée (https, sans chemin), le monde extérieur et les réglages. */
export interface Context {
  readonly base: URL;
  readonly deps: DiagnosticDeps;
  readonly options: DiagnosticOptions;
}

/** Issue d'un contrôle avant chronométrage. */
export interface Outcome {
  readonly status: VerdictStatus;
  readonly detail: string;
}

/** Un contrôle : son identifiant, son titre et sa fonction. */
export interface CheckSpec {
  readonly id: string;
  readonly title: string;
  readonly run: (ctx: Context) => Promise<Outcome>;
}

/** Réponse lue en entier (corps compris) : un contrôle n'a jamais à gérer un flux. */
export interface Probe {
  readonly status: number;
  readonly headers: Headers;
  readonly setCookies: readonly string[];
  readonly text: string;
}

export const pass = (detail: string): Outcome => ({ status: 'pass', detail });
export const warn = (detail: string): Outcome => ({ status: 'warn', detail });
export const fail = (detail: string): Outcome => ({ status: 'fail', detail });
export const skip = (detail: string): Outcome => ({ status: 'skip', detail });

/** `pass` si aucun problème n'a été relevé, sinon `fail` listant tous les problèmes. */
export function judge(problems: readonly string[], okDetail: string): Outcome {
  return problems.length === 0 ? pass(okDetail) : fail(problems.join(' ; '));
}

/** Origine https jugée, sans chemin ni identifiants ; `undefined` pour toute autre entrée. */
export function parseBaseUrl(raw: string): URL | undefined {
  const url = URL.parse(raw);
  const acceptable = url?.protocol === 'https:' && url.username === '' && url.password === '';
  return acceptable ? new URL(url.origin) : undefined;
}

/** URL du endpoint MCP de l'instance jugée : la seule qui reçoit un jeton. */
export function mcpUrlOf(ctx: Context): string {
  return new URL('/mcp', ctx.base).href;
}

/**
 * Requête vers l'origine jugée (le chemin ne peut pas en sortir) : jamais de redirection suivie, délai
 * borné, corps lu en entier. Toute erreur réseau ou tout dépassement de délai se propage : `runCheck`
 * en fait un `fail`.
 */
export function probe(ctx: Context, path: string, init: RequestInit = {}): Promise<Probe> {
  return probeUrl(ctx, new URL(path, ctx.base), init);
}

/** Comme `probe`, vers une URL absolue : réservé aux contrôles qui sortent de l'origine https (C10). */
export async function probeUrl(ctx: Context, url: URL, init: RequestInit = {}): Promise<Probe> {
  const response = await ctx.deps.fetch(url.href, {
    redirect: 'manual',
    signal: AbortSignal.timeout(ctx.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    ...init,
  });
  return {
    status: response.status,
    headers: response.headers,
    setCookies: response.headers.getSetCookie(),
    text: await response.text(),
  };
}

/** Corps JSON validé par `schema` ; `undefined` si le corps n'est pas du JSON ou n'a pas la forme attendue. */
export function parseJson<T>(body: Probe, schema: z.ZodType<T>): T | undefined {
  try {
    const raw: unknown = JSON.parse(body.text);
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'erreur inconnue';
  }
  const { cause } = error;
  return cause instanceof Error ? `${error.message} (${cause.message})` : error.message;
}

/** Aucune sortie ne doit contenir le jeton, même par l'intermédiaire d'un message d'erreur. */
function scrub(text: string, token: string | undefined): string {
  return token === undefined || token === '' ? text : text.replaceAll(token, '[jeton]');
}

/**
 * Exécute un contrôle en le chronométrant avec l'horloge injectée. Échec fermé : toute exception
 * (réseau, délai, réponse illisible) devient un `fail`, jamais un `pass` ni un `skip`.
 */
export async function runCheck(spec: CheckSpec, ctx: Context): Promise<Verdict> {
  const startedAt = ctx.deps.clock.now().epochMilliseconds;
  const outcome = await spec.run(ctx).catch((error: unknown) => fail(describeError(error)));
  const durationMs = ctx.deps.clock.now().epochMilliseconds - startedAt;
  return {
    id: spec.id,
    title: spec.title,
    status: outcome.status,
    detail: scrub(outcome.detail, ctx.options.token),
    durationMs,
  };
}
