import type {
  PublicKeyCredentialCreationOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Clock } from '../../../shared/clock.ts';
import type { Result } from '../../../shared/result.ts';
import { validateBootstrapInput } from '../domain/bootstrap.ts';
import type { BootstrapInput, BootstrapInputError } from '../domain/bootstrap.ts';
import { challengeExpiry, challengeFromClientData } from '../domain/passkey.ts';
import type {
  ChallengeContext,
  ChallengeStore,
  MemberDirectory,
  UnitOfWork,
  WebAuthnCeremonies,
} from './ports.ts';
import { constantTimeEqual } from './secrets.ts';

/** Dépendances du bootstrap ; l'origine attendue est celle de l'écoute d'admin, jamais la publique. */
export interface BootstrapDeps {
  readonly ceremonies: WebAuthnCeremonies;
  readonly challenges: ChallengeStore;
  readonly directory: MemberDirectory;
  readonly unitOfWork: UnitOfWork;
  readonly clock: Clock;
  /** Secret d'amorçage de l'environnement ; `undefined` : le bootstrap est indisponible. */
  readonly bootstrapSecret: string | undefined;
  /** Origine d'admin, seule attendue à l'enrôlement du premier admin. */
  readonly adminOrigin: string;
}

export type StartBootstrapError =
  | 'already-initialized'
  | 'bootstrap-disabled'
  | 'invalid-secret'
  | BootstrapInputError;

export type FinishBootstrapError =
  | 'challenge-invalid'
  | 'verification-failed'
  | 'already-initialized';

/** Saisie validée portée par le défi : réservée à l'émission, rejouée à la finalisation. */
interface BootstrapContext extends BootstrapInput {
  readonly memberId: string;
}

function contextOf(context: ChallengeContext): BootstrapContext | undefined {
  const { memberId, householdName, displayName, email } = context;
  if (
    typeof memberId !== 'string' ||
    typeof householdName !== 'string' ||
    typeof displayName !== 'string' ||
    typeof email !== 'string'
  ) {
    return undefined;
  }
  return { memberId, householdName, displayName, email };
}

/**
 * Premier acte du foyer. Refusé si un foyer existe, si aucun secret n'est configuré ou si le secret
 * fourni est faux (comparaison en temps constant) ; aucun refus n'écrit de défi et aucun message ne
 * contient le secret. Sinon : options d'enrôlement à relayer au navigateur, défi à usage unique
 * (`bootstrap`) qui porte la saisie validée et l'identifiant réservé du futur admin.
 */
export async function startBootstrap(
  deps: BootstrapDeps,
  request: { readonly secret: string; readonly input: BootstrapInput },
): Promise<Result<PublicKeyCredentialCreationOptionsJSON, StartBootstrapError>> {
  if ((await deps.directory.getHousehold()) !== undefined) {
    return { ok: false, error: 'already-initialized' };
  }
  if (deps.bootstrapSecret === undefined) {
    return { ok: false, error: 'bootstrap-disabled' };
  }
  if (!constantTimeEqual(request.secret, deps.bootstrapSecret)) {
    return { ok: false, error: 'invalid-secret' };
  }
  const input = validateBootstrapInput(request.input);
  if (!input.ok) {
    return input;
  }
  const memberId = await deps.unitOfWork.reserveMemberId();
  const options = await deps.ceremonies.registrationOptions({
    memberId,
    userName: input.value.email,
    displayName: input.value.displayName,
    existingCredentialIds: [],
  });
  await deps.challenges.save({
    challenge: options.challenge,
    purpose: 'bootstrap',
    context: { memberId, ...input.value },
    expiresAt: challengeExpiry(deps.clock.now()),
  });
  return { ok: true, value: options };
}

/**
 * Finalise le bootstrap : consomme le défi (avant toute autre vérification), vérifie l'enrôlement
 * contre l'origine d'admin, puis crée en **une** transaction le foyer, le premier membre `admin`,
 * sa passkey et la ligne d'audit `household.bootstrap` d'acteur `bootstrap`. Le foyer est un
 * singleton : un foyer déjà créé (y compris par une finalisation concurrente) rend
 * `already-initialized` sans rien écrire.
 */
export async function finishBootstrap(
  deps: BootstrapDeps,
  response: RegistrationResponseJSON,
): Promise<Result<{ readonly memberId: string }, FinishBootstrapError>> {
  const now = deps.clock.now();
  const challenge = challengeFromClientData(response.response.clientDataJSON);
  if (challenge === undefined) {
    return { ok: false, error: 'challenge-invalid' };
  }
  const issued = await deps.challenges.consume(challenge, 'bootstrap', now);
  const context = issued === undefined ? undefined : contextOf(issued);
  if (context === undefined) {
    return { ok: false, error: 'challenge-invalid' };
  }
  const verification = await deps.ceremonies.verifyRegistration({
    response,
    expectedChallenge: challenge,
    expectedOrigin: deps.adminOrigin,
  });
  if (!verification.verified) {
    return { ok: false, error: 'verification-failed' };
  }
  const { credential, backedUp, deviceType } = verification;
  const created = await deps.unitOfWork.transact(async (tx) => {
    if (!(await tx.createHousehold({ name: context.householdName, initializedAt: now }))) {
      return false;
    }
    await tx.createMember({
      id: context.memberId,
      displayName: context.displayName,
      email: context.email,
      role: 'admin',
      createdAt: now,
    });
    await tx.addPasskey({
      memberId: context.memberId,
      credentialId: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      transports: credential.transports,
      backedUp,
      deviceType,
      createdAt: now,
    });
    await tx.audit.append({
      occurredAt: now,
      actor: { kind: 'bootstrap' },
      action: 'household.bootstrap',
      targetMemberId: context.memberId,
      details: { householdName: context.householdName },
    });
    return true;
  });
  return created
    ? { ok: true, value: { memberId: context.memberId } }
    : { ok: false, error: 'already-initialized' };
}
