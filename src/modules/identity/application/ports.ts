import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { GovernedMember } from '../domain/governance.ts';
import type { MemberStatus, Role } from '../domain/member.ts';
import type { LinkOrigin, LinkPurpose } from '../domain/reattachment.ts';

/** Membre actif tel que relu en base. */
export interface MemberRecord {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly role: Role;
  readonly locale: string;
  readonly timezone: string;
}

/** Autre membre actif du foyer : ni email ni rôle (D-16). */
export interface OtherMemberRecord {
  readonly id: string;
  readonly displayName: string;
}

export interface HouseholdRecord {
  readonly name: string;
  readonly currency: 'EUR';
}

/** Lecture des membres et du foyer ; l'implémentation interroge la base à chaque appel. */
export interface MemberDirectory {
  /** `undefined` pour un membre révoqué, inconnu ou dont l'identifiant n'est pas un UUID. */
  findActiveMember(memberId: string): Promise<MemberRecord | undefined>;
  /** Membres actifs autres que `memberId`. */
  listOtherActiveMembers(memberId: string): Promise<readonly OtherMemberRecord[]>;
  /** `undefined` tant que le foyer n'est pas amorcé. */
  getHousehold(): Promise<HouseholdRecord | undefined>;
}

/** Identifiant et clé publique d'une passkey, au format de `@simplewebauthn/server`. */
interface PasskeyCredential {
  /** Identifiant WebAuthn en base64url. */
  readonly id: string;
  /** Clé publique COSE. */
  readonly publicKey: Uint8Array<ArrayBuffer>;
  readonly counter: number;
  readonly transports: readonly string[];
}

type PasskeyDeviceType = 'singleDevice' | 'multiDevice';

/** Passkey enregistrée, telle que relue en base. */
export interface PasskeyRecord extends PasskeyCredential {
  readonly memberId: string;
  /** `undefined` tant que la passkey est active. */
  readonly disabledAt: Temporal.Instant | undefined;
}

export interface PasskeyStore {
  /** `undefined` pour un identifiant inconnu. */
  findByCredentialId(credentialId: string): Promise<PasskeyRecord | undefined>;
  /** Écrit le compteur reçu et l'instant du dernier usage. */
  recordUse(credentialId: string, counter: number, usedAt: Temporal.Instant): Promise<void>;
}

/** Passkeys actives d'un membre, pour restreindre une demande d'assertion à ses appareils. */
export interface MemberPasskeys {
  /** Identifiants WebAuthn (base64url) des passkeys non désactivées du membre. */
  listActiveCredentialIds(memberId: string): Promise<readonly string[]>;
}

/** `bootstrap` : enrôlement du premier admin, jamais utilisable pour une connexion ou un autre enrôlement. */
export type ChallengePurpose = 'authentication' | 'registration' | 'bootstrap';

/** Contexte attaché à un défi à son émission (JSON), rendu à sa consommation. */
export type ChallengeContext = Readonly<Record<string, unknown>>;

export interface ChallengeStore {
  save(challenge: {
    readonly challenge: string;
    readonly purpose: ChallengePurpose;
    readonly context: ChallengeContext;
    readonly expiresAt: Temporal.Instant;
  }): Promise<void>;
  /**
   * Consomme le défi de façon atomique : un seul appelant le reçoit. `undefined` si le défi est
   * inconnu, déjà consommé, expiré à `now` ou émis pour un autre usage.
   */
  consume(
    challenge: string,
    purpose: ChallengePurpose,
    now: Temporal.Instant,
  ): Promise<ChallengeContext | undefined>;
}

export type VerifiedAuthentication =
  | { readonly verified: true; readonly newCounter: number }
  | { readonly verified: false };

export type VerifiedRegistration =
  | {
      readonly verified: true;
      readonly credential: PasskeyCredential;
      readonly backedUp: boolean;
      readonly deviceType: PasskeyDeviceType;
    }
  | { readonly verified: false };

/**
 * Cérémonies WebAuthn (RP ID et nom du site fixés à la construction). La vérification
 * d'utilisateur est exigée aux deux cérémonies (D-09) et ne se désactive pas ici. Les réponses
 * suivent le format JSON du W3C ; une réponse refusée rend `{ verified: false }` sans lever.
 */
export interface WebAuthnCeremonies {
  /**
   * Options d'assertion. `allowCredentialIds` (identifiants WebAuthn en base64url) limite la
   * demande à ces passkeys ; absent, la demande est ouverte (identifiants découvrables).
   */
  authenticationOptions(
    allowCredentialIds?: readonly string[],
  ): Promise<PublicKeyCredentialRequestOptionsJSON>;
  verifyAuthentication(input: {
    readonly response: AuthenticationResponseJSON;
    readonly expectedChallenge: string;
    readonly expectedOrigin: string;
    readonly credential: PasskeyCredential;
  }): Promise<VerifiedAuthentication>;
  registrationOptions(input: {
    /** UUID du membre : ses 16 octets forment le `userID` stable de la passkey. */
    readonly memberId: string;
    readonly userName: string;
    readonly displayName: string;
    /** Passkeys déjà enregistrées, à exclure pour éviter un doublon sur le même appareil. */
    readonly existingCredentialIds: readonly string[];
  }): Promise<PublicKeyCredentialCreationOptionsJSON>;
  verifyRegistration(input: {
    readonly response: RegistrationResponseJSON;
    readonly expectedChallenge: string;
    readonly expectedOrigin: string;
  }): Promise<VerifiedRegistration>;
}

interface NewMember {
  /** Réservé d'avance par `reserveMemberId` : c'est le `userID` de la passkey enrôlée. */
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly role: Role;
  readonly createdAt: Temporal.Instant;
}

export interface NewPasskey {
  readonly memberId: string;
  /** Identifiant WebAuthn en base64url. */
  readonly credentialId: string;
  readonly publicKey: Uint8Array<ArrayBuffer>;
  readonly counter: number;
  readonly transports: readonly string[];
  readonly backedUp: boolean;
  readonly deviceType: PasskeyDeviceType;
  readonly createdAt: Temporal.Instant;
}

/** Qui a agi : un membre, l'outil d'exploitation en ligne de commande ou le bootstrap. */
type AuditActor =
  | { readonly kind: 'member'; readonly memberId: string }
  | { readonly kind: 'cli' | 'bootstrap' };

/** Acte d'administration à tracer. `details` ne contient jamais de secret. */
interface AuditEntry {
  readonly occurredAt: Temporal.Instant;
  readonly actor: AuditActor;
  /** Verbe pointé, par exemple `household.bootstrap`. */
  readonly action: string;
  readonly targetMemberId?: string;
  readonly details: Readonly<Record<string, unknown>>;
}

/** Journal d'audit en ajout seul : aucune lecture, modification ni suppression par l'application. */
export interface AuditStore {
  append(entry: AuditEntry): Promise<void>;
}

/** Écritures d'une transaction : tout ce qui est fait ici est validé ou annulé ensemble. */
export interface IdentityTransaction {
  /**
   * Crée le foyer singleton. `false` si un foyer existe déjà (y compris créé par une transaction
   * concurrente : l'insertion attend alors la fin de celle-ci), sans rien écrire.
   */
  createHousehold(input: {
    readonly name: string;
    readonly initializedAt: Temporal.Instant;
  }): Promise<boolean>;
  createMember(member: NewMember): Promise<void>;
  addPasskey(passkey: NewPasskey): Promise<void>;
  readonly audit: AuditStore;
  /** Invitations, dans la même transaction que le membre et l'audit qu'elles accompagnent. */
  readonly invitations: InvitationStore;
}

/** Unité de travail : les dépôts passés à `work` sont liés à une seule transaction. */
export interface UnitOfWork {
  /** Réserve l'identifiant (UUIDv7) d'un futur membre, avant sa création. */
  reserveMemberId(): Promise<string>;
  /** Exécute `work` en une transaction ; une exception de `work` l'annule. */
  transact<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T>;
}

/** Invitation telle que relue en base : jamais le code, jamais son condensat. */
export interface InvitationRecord {
  readonly id: string;
  readonly emailLabel: string;
  readonly displayName: string;
  readonly createdBy: string;
  readonly createdAt: Temporal.Instant;
  readonly expiresAt: Temporal.Instant;
  readonly revokedAt: Temporal.Instant | undefined;
  readonly consumedAt: Temporal.Instant | undefined;
}

/** SHA-256 du code canonique (32 octets) : seul ce condensat est stocké. */
export type CodeHash = Uint8Array<ArrayBuffer>;

/** Invitations en base. Le rôle est toujours `member` : aucun paramètre de rôle n'existe. */
export interface InvitationStore {
  create(invitation: {
    readonly codeHash: CodeHash;
    readonly emailLabel: string;
    readonly displayName: string;
    readonly createdBy: string;
    readonly createdAt: Temporal.Instant;
    readonly expiresAt: Temporal.Instant;
  }): Promise<{ readonly id: string }>;
  /** Plus récentes d'abord. */
  list(): Promise<readonly InvitationRecord[]>;
  findById(id: string): Promise<InvitationRecord | undefined>;
  findByCodeHash(codeHash: CodeHash): Promise<InvitationRecord | undefined>;
  /** `false` si l'invitation est inconnue, déjà révoquée ou déjà consommée (atomique). */
  revoke(id: string, revokedBy: string, now: Temporal.Instant): Promise<boolean>;
  /**
   * Consomme l'invitation de façon atomique : un seul appelant la reçoit. `undefined` si le code est
   * inconnu, expiré à `now`, révoqué ou déjà consommé, sans distinguer ces causes.
   */
  consume(
    codeHash: CodeHash,
    consumedBy: string,
    now: Temporal.Instant,
  ): Promise<
    { readonly id: string; readonly emailLabel: string; readonly displayName: string } | undefined
  >;
  /** `true` si un membre (actif ou révoqué) porte déjà cette étiquette d'email, casse ignorée. */
  isEmailTaken(email: string): Promise<boolean>;
}

/** SHA-256 (32 octets) du jeton de session d'admin : seul ce condensat est stocké. */
export type SessionTokenHash = Uint8Array<ArrayBuffer>;

/** Session d'admin telle que relue en base : jamais le jeton, seulement son cycle de vie. */
interface AdminSessionRecord {
  readonly id: string;
  readonly memberId: string;
  readonly createdAt: Temporal.Instant;
  readonly lastSeenAt: Temporal.Instant;
  /** `undefined` tant que la session n'est pas révoquée. */
  readonly revokedAt: Temporal.Instant | undefined;
}

export interface AdminSessionStore {
  create(session: {
    readonly tokenHash: SessionTokenHash;
    readonly memberId: string;
    readonly now: Temporal.Instant;
  }): Promise<void>;
  /** `undefined` pour un condensat inconnu. */
  findByTokenHash(tokenHash: SessionTokenHash): Promise<AdminSessionRecord | undefined>;
  /** Écrit l'instant de dernière activité d'une session non révoquée. */
  touch(id: string, now: Temporal.Instant): Promise<void>;
  /** Révoque la session désignée ; sans effet si elle est inconnue ou déjà révoquée. */
  revoke(tokenHash: SessionTokenHash, now: Temporal.Instant): Promise<void>;
}

/** Membre du foyer vu par un admin : tous les statuts, avec l'étiquette d'email et le rôle. */
export interface RosterEntry {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly role: Role;
  readonly status: MemberStatus;
}

/**
 * Liste complète des membres pour l'écran d'admin (actifs et révoqués). Port distinct de
 * `MemberDirectory`, qui ne rend jamais d'email ni de rôle d'un autre membre (D-16).
 */
export interface MemberRoster {
  /** Triés par nom affiché, puis par identifiant. */
  listMembers(): Promise<readonly RosterEntry[]>;
}

/** Nonce de step-up tel que relu à sa consommation : à qui il a été émis, pour quoi. */
interface StepUpGrant {
  readonly memberId: string;
  readonly action: string;
  /** SHA-256 du JSON canonique des paramètres de l'acte. */
  readonly paramsHash: Uint8Array<ArrayBuffer>;
}

/** Nonces de step-up : usage unique, courte durée de vie (table `admin_stepups`). */
export interface StepUpStore {
  save(
    grant: StepUpGrant & { readonly nonce: string; readonly expiresAt: Temporal.Instant },
  ): Promise<void>;
  /**
   * Consomme le nonce de façon atomique : un seul appelant le reçoit. `undefined` si le nonce est
   * inconnu, déjà consommé ou expiré à `now`.
   */
  consume(nonce: string, now: Temporal.Instant): Promise<StepUpGrant | undefined>;
}

/** Membres verrouillés par une transaction de gouvernance, avec les admins actifs du foyer. */
export interface LockedMembers {
  /** Parmi les identifiants demandés, ceux qui existent (absents : inconnus ou non UUID). */
  readonly requested: readonly GovernedMember[];
  /** Identifiants de tous les membres `admin` au statut `active`. */
  readonly activeAdminIds: readonly string[];
}

/**
 * Écritures de gouvernance d'une transaction (révocation, promotion, D-12). Chaque méthode vise un
 * membre par son identifiant ; aucune ne supprime de ligne de `members` (la révocation est une
 * suspension réversible).
 */
export interface MemberGovernanceStore {
  /**
   * Verrouille (`FOR UPDATE`, par identifiant croissant) les membres demandés et tous les admins
   * actifs, puis les rend tels que relus : la décision se prend sur ce que la transaction verrouille.
   */
  lockMembers(ids: readonly string[]): Promise<LockedMembers>;
  /** Passe le membre `revoked` à `now` ; il garde son identité et son historique. */
  markRevoked(memberId: string, now: Temporal.Instant): Promise<void>;
  /** Désactive toutes les passkeys encore actives du membre. */
  disablePasskeys(memberId: string, now: Temporal.Instant): Promise<void>;
  /** Supprime grants, refresh tokens, sessions et codes OAuth du membre (`oidc_payloads`). */
  deleteOAuthPayloads(memberId: string): Promise<void>;
  /** Révoque les sessions d'admin encore ouvertes du membre. */
  revokeAdminSessions(memberId: string, now: Temporal.Instant): Promise<void>;
  /** Change le rôle du membre. */
  setRole(memberId: string, role: Role): Promise<void>;
}

/** Transaction de gouvernance : le store et l'audit partagent la même transaction. */
export interface GovernanceTransaction {
  readonly members: MemberGovernanceStore;
  readonly audit: AuditStore;
}

/** Unité de travail de gouvernance : validée ou annulée d'un bloc, audit compris. */
export interface GovernanceUnitOfWork {
  transact<T>(work: (tx: GovernanceTransaction) => Promise<T>): Promise<T>;
}

/** Lien de rattachement tel que relu en base : jamais le code, jamais son condensat. */
export interface ReattachmentRecord {
  readonly id: string;
  readonly memberId: string;
  /** `undefined` pour un lien émis par la commande de secours. */
  readonly issuedBy: string | undefined;
  readonly issuedVia: LinkOrigin;
  readonly purpose: LinkPurpose;
  readonly createdAt: Temporal.Instant;
  readonly expiresAt: Temporal.Instant;
  readonly revokedAt: Temporal.Instant | undefined;
  readonly consumedAt: Temporal.Instant | undefined;
}

/** Membre visé par un lien, quel que soit son statut (un membre révoqué est réactivable). */
export interface ReattachmentMember {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly status: MemberStatus;
}

/** Liens de rattachement en base (D-08, D-12). */
export interface ReattachmentStore {
  /** `undefined` pour un membre inconnu ou dont l'identifiant n'est pas un UUID. */
  findMember(memberId: string): Promise<ReattachmentMember | undefined>;
  /** Comme `findMember`, avec un verrou de ligne tenu jusqu'à la fin de la transaction. */
  lockMember(memberId: string): Promise<ReattachmentMember | undefined>;
  create(link: {
    readonly codeHash: CodeHash;
    readonly memberId: string;
    readonly issuedBy: string | undefined;
    readonly issuedVia: LinkOrigin;
    readonly purpose: LinkPurpose;
    readonly createdAt: Temporal.Instant;
    readonly expiresAt: Temporal.Instant;
  }): Promise<{ readonly id: string }>;
  findById(id: string): Promise<ReattachmentRecord | undefined>;
  findByCodeHash(codeHash: CodeHash): Promise<ReattachmentRecord | undefined>;
  /** `false` si le lien est inconnu, déjà révoqué ou déjà consommé (atomique). */
  revoke(id: string, now: Temporal.Instant): Promise<boolean>;
  /**
   * Consomme le lien de ce membre de façon atomique : un seul appelant le reçoit. `undefined` si le
   * code est inconnu, pour un autre membre, expiré à `now`, révoqué ou déjà consommé, sans distinguer
   * ces causes.
   */
  consume(
    codeHash: CodeHash,
    memberId: string,
    now: Temporal.Instant,
  ): Promise<{ readonly id: string; readonly purpose: LinkPurpose } | undefined>;
  /** Remet un membre révoqué `active` (`revoked_at` effacé) ; ses passkeys ne sont pas touchées. */
  reactivate(memberId: string): Promise<void>;
}

/** Écritures d'une consommation de lien : le lien, la passkey et l'audit partagent la transaction. */
export interface ReattachmentTransaction {
  readonly reattachments: ReattachmentStore;
  addPasskey(passkey: NewPasskey): Promise<void>;
  readonly audit: AuditStore;
}

/** Unité de travail du rattachement : validée ou annulée d'un bloc, audit compris. */
export interface ReattachmentUnitOfWork {
  transact<T>(work: (tx: ReattachmentTransaction) => Promise<T>): Promise<T>;
}
