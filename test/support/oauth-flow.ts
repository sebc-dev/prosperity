import { createHash, randomBytes } from 'node:crypto';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';
import { send } from './http.ts';
import type { TestResponse } from './http.ts';

const MAX_REDIRECTS = 10;

/** Client statique et URI de redirection que claude.ai utilise. */
export const CLAUDE_CLIENT_ID = 'claude-web';
export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/** Paire PKCE S256 (RFC 7636). */
export interface Pkce {
  readonly verifier: string;
  readonly challenge: string;
}

export function createPkce(): Pkce {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** Réponse observée, avec l'URL demandée. */
export interface Observed extends TestResponse {
  readonly url: string;
}

interface StoredCookie {
  readonly value: string;
  readonly path: string;
}

/**
 * « Navigateur » de test : un pot à cookies (valeur et chemin), l'origine publique réécrite vers
 * l'écoute locale (`Host` d'origine conservé, `X-Forwarded-Proto: https` comme derrière le tunnel),
 * et un journal de tout ce qui a été reçu. Il ne suit que les redirections internes à l'origine.
 */
export interface Browser {
  readonly log: readonly Observed[];
  /** Tous les en-têtes `Set-Cookie` reçus, dans l'ordre. */
  setCookies(): readonly string[];
  request(
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ): Promise<Observed>;
  /** GET puis suit les redirections internes ; rend la dernière réponse et l'URL externe éventuelle. */
  navigate(url: string): Promise<{ readonly page: Observed; readonly external: URL | undefined }>;
  /** POST JSON tel que le ferait la page : `Origin` et `Sec-Fetch-Site` de l'origine publique. */
  postJson(url: string, body: unknown): Promise<Observed>;
}

function parseSetCookie(header: string): { name: string; cookie: StoredCookie; expired: boolean } {
  const [pair = '', ...attributes] = header.split(';').map((part) => part.trim());
  const separator = pair.indexOf('=');
  const path = attributes.find((part) => part.toLowerCase().startsWith('path='))?.slice(5);
  return {
    name: pair.slice(0, separator),
    cookie: { value: pair.slice(separator + 1), path: path ?? '/' },
    expired: /expires=Thu, 01 Jan 1970/i.test(header) || /max-age=0/i.test(header),
  };
}

/** Pot à cookies : stocke les `Set-Cookie` reçus (en gardant la trace brute) et rend l'en-tête `Cookie` d'un chemin. */
function createJar() {
  const cookies = new Map<string, StoredCookie>();
  const received: string[] = [];
  return {
    received,
    header: (path: string): string =>
      [...cookies.entries()]
        .filter(([, { path: scope }]) => path.startsWith(scope))
        .map(([name, { value }]) => `${name}=${value}`)
        .join('; '),
    store(headers: readonly string[]): void {
      for (const header of headers) {
        received.push(header);
        const { name, cookie, expired } = parseSetCookie(header);
        if (expired) {
          cookies.delete(name);
        } else {
          cookies.set(name, cookie);
        }
      }
    },
  };
}

export function createBrowser(target: { readonly port: number; readonly origin: string }): Browser {
  const jar = createJar();
  const log: Observed[] = [];

  const request: Browser['request'] = async (url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.origin !== target.origin) {
      throw new Error(`le navigateur de test ne sort pas de l origine publique : ${parsed.origin}`);
    }
    const cookie = jar.header(parsed.pathname);
    const response = await send({
      port: target.port,
      host: parsed.host,
      path: `${parsed.pathname}${parsed.search}`,
      ...(init.method === undefined ? {} : { method: init.method }),
      ...(init.body === undefined ? {} : { body: init.body }),
      headers: { ...(cookie === '' ? {} : { cookie }), ...init.headers },
    });
    jar.store([response.headers['set-cookie'] ?? []].flat());
    const observed = { ...response, url };
    log.push(observed);
    return observed;
  };

  const navigate: Browser['navigate'] = async (start) => {
    let url = start;
    for (let hop = 0; hop < MAX_REDIRECTS; hop += 1) {
      const page = await request(url);
      const location = page.headers['location'];
      if (page.status < 300 || page.status >= 400 || typeof location !== 'string') {
        return { page, external: undefined };
      }
      const next = new URL(location, url);
      if (next.origin !== target.origin) {
        return { page, external: next };
      }
      url = next.href;
    }
    throw new Error('trop de redirections');
  };

  return {
    log,
    setCookies: () => jar.received,
    request,
    navigate,
    postJson: (url, body) =>
      request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: target.origin,
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify(body),
      }),
  };
}

/** Paramètres de `/authorize` d'un client MCP : PKCE S256, `resource` = URL MCP, `state`. */
export function authorizeUrl(
  origin: string,
  input: {
    readonly pkce: Pkce;
    readonly state: string;
    readonly resource?: string;
    readonly clientId?: string;
    readonly redirectUri?: string;
    readonly withPkce?: boolean;
  },
): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: input.clientId ?? CLAUDE_CLIENT_ID,
    redirect_uri: input.redirectUri ?? CLAUDE_CALLBACK,
    scope: 'household:read household:write',
    state: input.state,
    resource: input.resource ?? `${origin}/mcp`,
  });
  if (input.withPkce !== false) {
    params.set('code_challenge', input.pkce.challenge);
    params.set('code_challenge_method', 'S256');
  }
  return `${origin}/authorize?${params.toString()}`;
}

const Redirect = z.object({ redirectTo: z.url() });
const Options = z.object({ challenge: z.string() });

/** Authentificateur qui répond à des options d'assertion (`createVirtualAuthenticator`). */
interface Authenticator {
  authenticate(options: { readonly challenge: string }): AuthenticationResponseJSON;
}

/** Résultat d'un login de page : les options reçues, puis la page ou le callback atteint. */
interface LoginOutcome {
  readonly options: Observed;
  readonly page: Observed;
  readonly external: URL | undefined;
}

/** Joue le login de la page : options, assertion de l'authentificateur, vérification, redirection suivie. */
export async function loginWithPasskey(
  browser: Browser,
  interactionUrl: string,
  authenticator: Authenticator,
): Promise<LoginOutcome> {
  const options = await browser.postJson(`${interactionUrl}/passkey/options`, {});
  const verify = await browser.postJson(
    `${interactionUrl}/passkey/verify`,
    authenticator.authenticate(Options.parse(JSON.parse(options.text))),
  );
  if (verify.status !== 200) {
    return { options, page: verify, external: undefined };
  }
  const redirect = Redirect.parse(JSON.parse(verify.text));
  return { options, ...(await browser.navigate(redirect.redirectTo)) };
}

/** Authentificateur qui répond à des options d'enrôlement (`createVirtualAuthenticator`). */
interface Registrar {
  register(options: { readonly challenge: string }): RegistrationResponseJSON;
}

/**
 * Entrée par invitation, telle que la page la joue : contrôle du code (`code/check`), enrôlement de
 * la passkey par l'authentificateur, `code/register`, puis redirection suivie. Si `code/check` ou
 * `code/register` refuse, rend la réponse refusée sans suite.
 */
export async function redeemWithInvitation(
  browser: Browser,
  interactionUrl: string,
  registrar: Registrar,
  code: string,
): Promise<LoginOutcome> {
  const options = await browser.postJson(`${interactionUrl}/code/check`, { code });
  if (options.status !== 200) {
    return { options, page: options, external: undefined };
  }
  const register = await browser.postJson(
    `${interactionUrl}/code/register`,
    registrar.register(Options.parse(JSON.parse(options.text))),
  );
  if (register.status !== 200) {
    return { options, page: register, external: undefined };
  }
  return {
    options,
    ...(await browser.navigate(Redirect.parse(JSON.parse(register.text)).redirectTo)),
  };
}

/** Accepte (ou refuse) le consentement de la page, puis suit la redirection jusqu'au callback. */
export async function answerConsent(
  browser: Browser,
  interactionUrl: string,
  decision: 'consent' | 'abort',
): Promise<{ readonly page: Observed; readonly external: URL | undefined }> {
  const response = await browser.postJson(`${interactionUrl}/${decision}`, {});
  const redirect = Redirect.parse(JSON.parse(response.text));
  return browser.navigate(redirect.redirectTo);
}

/** `POST /token` en `application/x-www-form-urlencoded`, comme claude.ai. */
export function postToken(
  browser: Browser,
  origin: string,
  form: Readonly<Record<string, string>>,
): Promise<Observed> {
  return browser.request(`${origin}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
}
