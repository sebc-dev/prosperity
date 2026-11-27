import type { Express } from 'express';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Config } from '../config/index.ts';
import {
  createAdminSessionStore,
  createChallengeStore,
  createGovernanceUnitOfWork,
  createIdentityUnitOfWork,
  createInvitationStore,
  createMemberDirectory,
  createMemberPasskeys,
  createMemberRoster,
  createPasskeyStore,
  createReattachmentStore,
  createReattachmentUnitOfWork,
  createSimpleWebAuthnCeremonies,
  createStepUpStore,
} from '../modules/identity/public.ts';
import type { Clock } from '../shared/clock.ts';
import { createAdminApp } from '../web/admin/admin-app.ts';
import type { AdminAppDeps } from '../web/admin/admin-app.ts';

/** Nom du site affiché par les gestionnaires de passkeys (le même que sur l'écoute publique). */
const RP_NAME = 'Prosperity';

/**
 * Actes sur les membres (révocation, promotion, lien de rattachement, réactivation) : même garde et
 * même step-up, transaction de gouvernance dédiée et services de rattachement.
 */
function governanceDeps(base: {
  readonly sessions: AdminAppDeps['sessions'];
  readonly stepUp: AdminAppDeps['acts']['stepUp'];
  readonly ceremonies: AdminAppDeps['sessions']['ceremonies'];
  readonly challenges: AdminAppDeps['sessions']['challenges'];
  readonly db: Kysely<unknown>;
  readonly clock: Clock;
}): AdminAppDeps['governance'] {
  const { sessions, stepUp, ceremonies, challenges, db, clock } = base;
  return {
    sessions,
    stepUp,
    governance: { unitOfWork: createGovernanceUnitOfWork(db), clock },
    reattachments: {
      ceremonies,
      challenges,
      directory: sessions.directory,
      passkeys: createMemberPasskeys(db),
      reattachments: createReattachmentStore(db),
      unitOfWork: createReattachmentUnitOfWork(db),
      clock,
    },
  };
}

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
  const passkeys = createPasskeyStore(db);
  const sessions = {
    ceremonies,
    challenges,
    directory,
    passkeys,
    sessions: createAdminSessionStore(db),
    roster: createMemberRoster(db),
    clock,
    adminOrigin: config.adminOrigin,
  };
  const stepUp = {
    ceremonies,
    passkeys,
    memberPasskeys: createMemberPasskeys(db),
    directory,
    stepUps: createStepUpStore(db),
    clock,
    adminOrigin: config.adminOrigin,
  };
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
    sessions,
    acts: {
      sessions,
      stepUp,
      invitations: {
        ceremonies,
        challenges,
        directory,
        invitations: createInvitationStore(db),
        unitOfWork: createIdentityUnitOfWork(db),
        clock,
      },
    },
    governance: governanceDeps({ sessions, stepUp, ceremonies, challenges, db, clock }),
  });
}
