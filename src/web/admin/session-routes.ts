import express from 'express';
import type { CookieOptions, NextFunction, Request, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  endAdminSession,
  finishAdminLogin,
  resolveAdminSession,
  startAdminLogin,
} from '../../modules/identity/public.ts';
import type { AdminSessionDeps } from '../../modules/identity/public.ts';
import { parseAssertion } from '../assertion-body.ts';
import { nonceOf } from './admin-headers.ts';
import { renderAdminLoginPage } from './pages/admin-login-page.ts';

/** Nom du cookie de session d'admin : le préfixe `__Host-` impose `Secure`, `Path=/` et aucun `Domain`. */
const ADMIN_COOKIE = '__Host-prosperity_admin';

/** Jeton de 32 octets en base64url sans remplissage : 43 caractères, rien d'autre n'est lu. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

const MAX_BODY = '32kb';
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_LIMIT = 30;

/** Attributs du cookie : jamais lisible par un script, jamais envoyé hors de l'origine d'admin. */
const COOKIE_OPTIONS: CookieOptions = {
  secure: true,
  httpOnly: true,
  sameSite: 'strict',
  path: '/',
};

const AdminPrincipal = z.object({ memberId: z.string(), role: z.literal('admin') });

/** Jeton du cookie de session, ou `undefined` s'il est absent ou mal formé. */
function tokenOf(req: Request): string | undefined {
  const prefix = `${ADMIN_COOKIE}=`;
  const part = (req.get('cookie') ?? '')
    .split(';')
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.startsWith(prefix));
  const value = part?.slice(prefix.length);
  return value !== undefined && TOKEN_FORMAT.test(value) ? value : undefined;
}

/**
 * Garde des pages d'admin : sans session valide d'un admin actif, redirection vers `/login` sur la
 * même origine (chemin relatif). Pose l'admin résolu pour `adminOf`.
 */
export function requireAdminSession(
  deps: Pick<AdminSessionDeps, 'sessions' | 'directory' | 'clock'>,
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const token = tokenOf(req);
    const principal = token === undefined ? undefined : await resolveAdminSession(deps, token);
    if (principal === undefined) {
      res.redirect(303, '/login');
      return;
    }
    res.locals['admin'] = principal;
    next();
  };
}

/** Admin résolu par `requireAdminSession` ; lève si la garde n'est pas montée (bogue de composition). */
export function adminOf(res: Response) {
  const parsed = AdminPrincipal.safeParse(res.locals['admin']);
  if (!parsed.success) {
    throw new Error('admin absent : requireAdminSession n est pas monté');
  }
  return parsed.data;
}

function showLogin(_req: Request, res: Response): void {
  res.type('html').send(renderAdminLoginPage(nonceOf(res)).toString());
}

/** Vérifie l'assertion ; le cookie n'est posé que pour un admin actif (un autre membre reçoit 403, sans cookie). */
async function verify(deps: AdminSessionDeps, req: Request, res: Response): Promise<void> {
  const assertion = parseAssertion(req.body);
  if (assertion === undefined) {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  const finished = await finishAdminLogin(deps, assertion);
  if (finished.ok) {
    res.cookie(ADMIN_COOKIE, finished.value.token, COOKIE_OPTIONS);
    res.json({ ok: true });
  } else if (finished.error === 'not-admin') {
    res.status(403).json({ error: 'not_admin' });
  } else {
    res.status(401).json({ error: 'login_failed' });
  }
}

async function logout(deps: AdminSessionDeps, req: Request, res: Response): Promise<void> {
  const token = tokenOf(req);
  if (token !== undefined) {
    await endAdminSession(deps, token);
  }
  res.clearCookie(ADMIN_COOKIE, COOKIE_OPTIONS);
  res.json({ ok: true });
}

/**
 * Routes de session d'admin (à monter à la racine de l'application d'admin) : la page de connexion,
 * les options d'assertion, la vérification et la fin de session. Le débit des deux routes de
 * connexion est limité par IP (elles écrivent un défi ou brûlent une assertion).
 */
export function createSessionRoutes(deps: AdminSessionDeps): Router {
  const router = express.Router();
  const post = express.json({ limit: MAX_BODY });
  const attempts = rateLimit({
    windowMs: LOGIN_WINDOW_MS,
    limit: LOGIN_LIMIT,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  });
  router.get('/login', showLogin);
  router.post('/login/options', attempts, post, async (_req, res) => {
    res.json(await startAdminLogin(deps));
  });
  router.post('/login/verify', attempts, post, (req, res) => verify(deps, req, res));
  router.post('/logout', post, (req, res) => logout(deps, req, res));
  return router;
}
