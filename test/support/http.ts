import { request } from 'node:http';

/** Requête HTTP de test : `Host` et `X-Forwarded-Proto: https` simulent le tunnel devant l'application. */
export interface TestRequest {
  readonly port: number;
  readonly method?: string;
  readonly path: string;
  readonly host: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** Réponse de test : en-têtes en minuscules, corps brut. */
export interface TestResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly text: string;
}

/** Envoie la requête à `127.0.0.1:<port>` en imposant l'en-tête `Host` demandé. */
export function send(req: TestRequest): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: '127.0.0.1',
        port: req.port,
        method: req.method ?? 'GET',
        path: req.path,
        headers: {
          host: req.host,
          'x-forwarded-proto': 'https',
          ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...req.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end(req.body);
  });
}

/** Signature de `fetch` attendue par le transport du client MCP. */
type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

function flatten(headers: TestResponse['headers']): [string, string][] {
  return Object.entries(headers).flatMap(([name, value]): [string, string][] =>
    value === undefined ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]],
  );
}

/**
 * `fetch` du client MCP branché sur `send` : l'URL est lue pour son seul chemin, la requête part vers
 * `127.0.0.1:<port>` avec l'en-tête `Host` demandé (le tunnel est simulé comme dans `send`).
 */
export function createTestFetch(target: {
  readonly port: number;
  readonly host: string;
}): FetchLike {
  return async (url, init) => {
    const { pathname, search } = new URL(url);
    const response = await send({
      port: target.port,
      method: init?.method ?? 'GET',
      path: `${pathname}${search}`,
      host: target.host,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      ...(typeof init?.body === 'string' ? { body: init.body } : {}),
    });
    return new Response(response.text === '' ? null : response.text, {
      status: response.status,
      headers: flatten(response.headers),
    });
  };
}
