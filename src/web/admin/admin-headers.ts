import { randomBytes } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/**
 * Directives de la CSP des pages d'admin : mêmes garanties que les pages publiques (scripts et style
 * de l'origine ou liés au nonce, aucun cadrage, aucun formulaire qui sortirait de l'origine).
 */
function contentSecurityPolicy(nonce: string): string {
  const directives = new Map<string, string>([
    ['default-src', "'none'"],
    ['script-src', `'self' 'nonce-${nonce}'`],
    ['style-src', `'self' 'nonce-${nonce}'`],
    ['connect-src', "'self'"],
    ['img-src', "'self'"],
    ['form-action', "'self'"],
    ['frame-ancestors', "'none'"],
    ['base-uri', "'none'"],
  ]);
  return [...directives].map(([name, value]) => `${name} ${value}`).join('; ');
}

/** CSP à nonce par réponse, jamais de cache, pas de `Referer`. */
export function pageHeaders(_req: Request, res: Response, next: NextFunction): void {
  const nonce = randomBytes(16).toString('base64');
  res.locals['cspNonce'] = nonce;
  res.setHeader('Content-Security-Policy', contentSecurityPolicy(nonce));
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

/** Nonce de la réponse en cours ; lève si `pageHeaders` n'est pas monté (bogue de composition). */
export function nonceOf(res: Response): string {
  const nonce: unknown = res.locals['cspNonce'];
  if (typeof nonce !== 'string') {
    throw new Error('nonce CSP absent : pageHeaders n est pas monté');
  }
  return nonce;
}

/**
 * Tout acte qui modifie l'état vient d'une page servie par cette origine : `Origin` égal à l'origine
 * d'admin et `Sec-Fetch-Site: same-origin`, les deux exigés pour toute méthode autre que GET et HEAD
 * (T-02-29).
 */
export function sameOriginWrites(adminOrigin: string): RequestHandler {
  return (req, res, next) => {
    const fromAdminPage =
      req.get('origin') === adminOrigin && req.get('sec-fetch-site') === 'same-origin';
    if (SAFE_METHODS.has(req.method) || fromAdminPage) {
      next();
      return;
    }
    res.status(403).json({ error: 'forbidden_origin' });
  };
}
