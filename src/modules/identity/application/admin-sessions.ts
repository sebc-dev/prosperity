import { createHash, randomBytes } from 'node:crypto';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { Result } from '../../../shared/result.ts';
import { isAdminSessionValid } from '../domain/admin-session.ts';
import type { Principal } from '../domain/member.ts';
import { finishPasskeyLogin, startPasskeyLogin } from './passkey-login.ts';
import type { PasskeyLoginDeps, PasskeyLoginError } from './passkey-login.ts';
import type { AdminSessionStore, MemberRoster, RosterEntry, SessionTokenHash } from './ports.ts';

/** Taille du jeton de session d'admin tiré de `randomBytes`, en octets (256 bits). */
const SESSION_TOKEN_BYTES = 32;

/**
 * Dépendances des sessions d'admin : la connexion par passkey (RP ID dans `ceremonies`), les sessions
 * en base, la liste des membres et l'origine d'admin, la seule contre laquelle une assertion est vérifiée.
 */
export interface AdminSessionDeps extends PasskeyLoginDeps {
  readonly sessions: AdminSessionStore;
  readonly roster: MemberRoster;
  readonly adminOrigin: string;
}

/** Refus d'une connexion d'admin : ceux de la passkey, plus un membre qui n'est pas admin actif. */
type AdminLoginError = PasskeyLoginError | 'not-admin';

/** SHA-256 du jeton tel que présenté dans le cookie (UTF-8) : c'est la seule forme stockée. */
function hashToken(token: string): SessionTokenHash {
  return new Uint8Array(createHash('sha256').update(token, 'utf8').digest());
}

/** Options d'assertion à relayer au navigateur de l'admin ; défi de 5 minutes à usage unique. */
export function startAdminLogin(deps: AdminSessionDeps) {
  return startPasskeyLogin(deps);
}

/**
 * Ouvre une session pour `memberId` : jeton de 32 octets aléatoires en base64url, **rendu une seule
 * fois** ; seul son condensat SHA-256 est écrit en base. L'appelant a déjà établi que le membre est
 * un admin actif.
 */
export async function openAdminSession(
  deps: Pick<AdminSessionDeps, 'sessions' | 'clock'>,
  memberId: string,
): Promise<{ readonly token: string }> {
  const token = randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
  await deps.sessions.create({
    tokenHash: hashToken(token),
    memberId,
    now: deps.clock.now(),
  });
  return { token };
}

/**
 * Termine une connexion d'admin : l'assertion est vérifiée contre l'origine d'admin (jamais la
 * publique, UV exigée par les cérémonies), puis le rôle est relu en base. Un membre qui n'est pas
 * `admin` actif n'obtient aucune session, même si sa passkey est valide.
 */
export async function finishAdminLogin(
  deps: AdminSessionDeps,
  response: AuthenticationResponseJSON,
): Promise<Result<{ readonly token: string }, AdminLoginError>> {
  const login = await finishPasskeyLogin(deps, response, deps.adminOrigin);
  if (!login.ok) {
    return login;
  }
  const member = await deps.directory.findActiveMember(login.value.memberId);
  if (member?.role !== 'admin') {
    return { ok: false, error: 'not-admin' };
  }
  return { ok: true, value: await openAdminSession(deps, member.id) };
}

/**
 * Résout le jeton d'un cookie en `Principal` d'admin, ou `undefined`. La session doit être valide à
 * l'instant courant (10 min d'inactivité, 30 min d'âge, non révoquée) et le membre doit être encore
 * un admin actif, relu en base. Une session résolue voit sa dernière activité mise à jour.
 */
export async function resolveAdminSession(
  deps: Pick<AdminSessionDeps, 'sessions' | 'directory' | 'clock'>,
  token: string,
): Promise<Principal | undefined> {
  const now = deps.clock.now();
  const session = await deps.sessions.findByTokenHash(hashToken(token));
  if (session === undefined || !isAdminSessionValid(session, now)) {
    return undefined;
  }
  const member = await deps.directory.findActiveMember(session.memberId);
  if (member?.role !== 'admin') {
    return undefined;
  }
  await deps.sessions.touch(session.id, now);
  return { memberId: member.id, role: member.role };
}

/** Révoque la session du jeton ; sans effet pour un jeton inconnu ou déjà révoqué. */
export async function endAdminSession(
  deps: Pick<AdminSessionDeps, 'sessions' | 'clock'>,
  token: string,
): Promise<void> {
  await deps.sessions.revoke(hashToken(token), deps.clock.now());
}

/**
 * Tous les membres du foyer, actifs et révoqués, pour l'écran d'admin. L'acteur doit être un admin
 * actif, relu en base : le rôle porté par le `Principal` n'est jamais cru.
 */
export async function listMembersForAdmin(
  deps: Pick<AdminSessionDeps, 'directory' | 'roster'>,
  actor: Principal,
): Promise<Result<readonly RosterEntry[], 'not-admin'>> {
  const member = await deps.directory.findActiveMember(actor.memberId);
  if (member?.role !== 'admin') {
    return { ok: false, error: 'not-admin' };
  }
  return { ok: true, value: await deps.roster.listMembers() };
}
