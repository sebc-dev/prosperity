/**
 * Documents de métadonnées de client (CIMD) de test. Le serveur d'autorisation expose une option
 * `fetch` pour ses requêtes sortantes : on y injecte un serveur de documents en mémoire, qui compte
 * chaque requête reçue. L'URL du document de claude.ai ne vit que dans `test/` : le code de production
 * ne connaît que les hôtes (Anthropic ne documente pas cette URL).
 */

/** `client_id` d'un client CIMD de claude.ai : l'URL du document, lue par la recherche de la phase. */
export const CLAUDE_CIMD_CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata';

/** Copie du document publié par claude.ai (champs utiles au flux, dont le grant `jwt-bearer`). */
export function claudeCimdDocument(
  clientId: string = CLAUDE_CIMD_CLIENT_ID,
  redirectUris: readonly string[] = ['https://claude.ai/api/mcp/auth_callback'],
): Record<string, unknown> {
  return {
    client_id: clientId,
    client_name: 'Claude',
    redirect_uris: redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: [
      'authorization_code',
      'refresh_token',
      'urn:ietf:params:oauth:grant-type:jwt-bearer',
    ],
    response_types: ['code'],
  };
}

/** Serveur de documents en mémoire : sert les documents enregistrés et journalise chaque requête. */
export interface CimdDocuments {
  /** `fetch` à injecter dans le serveur d'autorisation. */
  readonly fetch: (input: string | URL | Request) => Promise<Response>;
  /** URL reçues, dans l'ordre. */
  readonly requests: readonly string[];
  serve(url: string, document: Record<string, unknown>): void;
}

export function createCimdDocuments(): CimdDocuments {
  const documents = new Map<string, Record<string, unknown>>();
  const requests: string[] = [];
  return {
    requests,
    serve: (url, document) => {
      documents.set(url, document);
    },
    fetch: (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      requests.push(url);
      const document = documents.get(url);
      return Promise.resolve(
        document === undefined
          ? new Response('not found', { status: 404 })
          : Response.json(document),
      );
    },
  };
}
