import type { Express } from 'express';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Config } from '../config/index.ts';
import {
  createAdminSessionStore,
  createChallengeStore,
  createIdentityUnitOfWork,
  createMemberDirectory,
  createMemberRoster,
  createPasskeyStore,
  createSimpleWebAuthnCeremonies,
} from '../modules/identity/public.ts';
import type { Clock } from '../shared/clock.ts';
import { createAdminApp } from '../web/admin/admin-app.ts';

/** Nom du site affiché par les gestionnaires de passkeys (le même que sur l'écoute publique). */
const RP_NAME = 'Prosperity';

/**
 * Composition de l'application d'admin : les services d'identité du bootstrap (cérémonies WebAuthn
 * sur le RP ID, défis et annuaire en base, unité de travail qui écrit aussi l'audit) et des sessions
 * d'admin (passkeys, sessions, liste des membres), puis l'application. Elle ne partage avec l'application publique que la base, l'horloge et le journal.
 */
export function composeAdminApp(deps: {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly clock: Clock;
  readonly logger: Logger;
}): Express {
  const { config, db, clock, logger } = deps;
  const ceremonies = createSimpleWebAuthnCeremonies({ rpId: config.rpId, rpName: RP_NAME });
  const challenges = createChallengeStore(db);
  const directory = createMemberDirectory(db);
  return createAdminApp({
    config,
    logger,
    bootstrap: {
      ceremonies,
      challenges,
      directory,
      unitOfWork: createIdentityUnitOfWork(db),
      clock,
      bootstrapSecret: config.bootstrapSecret,
      adminOrigin: config.adminOrigin,
    },
    sessions: {
      ceremonies,
      challenges,
      directory,
      passkeys: createPasskeyStore(db),
      sessions: createAdminSessionStore(db),
      roster: createMemberRoster(db),
      clock,
      adminOrigin: config.adminOrigin,
    },
  });
}
