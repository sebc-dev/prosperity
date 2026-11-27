import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Une route publique : méthodes HTTP admises et chemin complet. `pattern` est une expression ancrée
 * (`^…$`) restreinte au sous-ensemble commun à JavaScript et RE2 (classes, alternances, groupes,
 * quantificateurs ; ni lookaround ni référence arrière), pour que la même chaîne serve de garde
 * applicatif et de règle `path` d'ingress `cloudflared` (D-03, OPS-01).
 */
export interface PublicRoute {
  readonly methods: readonly string[];
  readonly pattern: string;
}

/** Identifiant d'interaction ou de reprise d'autorisation (alphabet des `uid` d'oidc-provider). */
const UID = '[A-Za-z0-9_-]+';

/**
 * Source unique de l'allowlist publique (D-03) : MCP, découverte, serveur d'autorisation, pages
 * d'interaction et leurs deux scripts. Tout le reste (admin, bootstrap, santé, métriques…) n'est pas
 * joignable par le tunnel. Ordre = ordre des règles d'ingress générées.
 */
export const PUBLIC_ROUTES: readonly PublicRoute[] = [
  { methods: ['POST', 'GET', 'DELETE'], pattern: '^/mcp$' },
  {
    methods: ['GET'],
    pattern:
      '^/\\.well-known/(oauth-protected-resource(/mcp)?|oauth-authorization-server|openid-configuration)$',
  },
  { methods: ['GET'], pattern: `^/authorize(/${UID})?$` },
  { methods: ['POST'], pattern: '^/token(/revocation)?$' },
  { methods: ['GET'], pattern: '^/jwks$' },
  { methods: ['GET'], pattern: `^/interaction/${UID}$` },
  {
    methods: ['POST'],
    pattern: `^/interaction/${UID}/(passkey/options|passkey/verify|code/check|code/register|consent|abort)$`,
  },
  { methods: ['GET'], pattern: '^/assets/(webauthn-browser|interaction)\\.js$' },
];

type Matcher = (method: string, path: string) => boolean;

/** Compile une fois les motifs ; la méthode doit être exacte (en majuscules), le chemin entier. */
function matcherOf(routes: readonly PublicRoute[]): Matcher {
  const compiled = routes.map(({ methods, pattern }) => ({
    methods: new Set(methods),
    regex: new RegExp(pattern),
  }));
  return (method, path) =>
    compiled.some((route) => route.methods.has(method) && route.regex.test(path));
}

const matchesPublicRoutes = matcherOf(PUBLIC_ROUTES);

/** Vrai si la paire méthode/chemin brut (sans query, sans décodage) figure dans `PUBLIC_ROUTES`. */
export function isPublicRoute(method: string, path: string): boolean {
  return matchesPublicRoutes(method, path);
}

/**
 * Garde applicatif (couche 2 de D-03) : à monter AVANT tout autre middleware. Toute paire
 * méthode/chemin hors de `routes` reçoit un 404 JSON, sans rien révéler de ce qui existe.
 */
export function publicRouteGuard(routes: readonly PublicRoute[]): RequestHandler {
  const allowed = matcherOf(routes);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (allowed(req.method, req.path)) {
      next();
      return;
    }
    res.status(404).json({ error: 'not_found' });
  };
}
