import express from 'express';
import type { Request, Response, Router } from 'express';
import { listMembersForAdmin } from '../../modules/identity/public.ts';
import type { AdminSessionDeps } from '../../modules/identity/public.ts';
import { nonceOf } from './admin-headers.ts';
import { renderMembersPage } from './pages/members-page.ts';
import { adminOf, requireAdminSession } from './session-routes.ts';

async function showMembers(deps: AdminSessionDeps, _req: Request, res: Response): Promise<void> {
  const listed = await listMembersForAdmin(deps, adminOf(res));
  if (!listed.ok) {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  res.type('html').send(renderMembersPage(nonceOf(res), listed.value).toString());
}

/** Accueil de l'admin (`GET /`), derrière une session d'admin : la liste des membres du foyer. */
export function createMembersRoutes(deps: AdminSessionDeps): Router {
  const router = express.Router();
  router.get('/', requireAdminSession(deps), (req, res) => showMembers(deps, req, res));
  return router;
}
