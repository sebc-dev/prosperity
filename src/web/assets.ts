import { readFileSync } from 'node:fs';
import express from 'express';
import type { Request, Response, Router } from 'express';

/**
 * Routes `GET /assets/<nom>` d'une table FIXE de scripts navigateur : nom publié → chemin résolu au
 * démarrage. Le contenu est lu une fois ; aucun chemin ne vient de la requête (pas de
 * `express.static` sur un dossier : aucune traversée possible) et un fichier introuvable fait
 * refuser le démarrage (T-02-62). Les pages qui les chargent sont sous CSP `script-src 'self'`.
 */
export function createAssetRoutes(scripts: Readonly<Record<string, string>>): Router {
  const router = express.Router();
  for (const [name, path] of Object.entries(scripts)) {
    let content: Buffer;
    try {
      content = readFileSync(path);
    } catch (error) {
      throw new Error(`script navigateur « ${name} » introuvable au démarrage (${path})`, {
        cause: error,
      });
    }
    router.get(`/${name}`, (_req: Request, res: Response) => {
      res
        .type('text/javascript; charset=utf-8')
        .set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        .send(content);
    });
  }
  return router;
}
