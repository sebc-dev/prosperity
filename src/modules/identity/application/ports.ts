import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Role } from '../domain/member.ts';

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

type VerifiedRegistration =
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
  authenticationOptions(): Promise<PublicKeyCredentialRequestOptionsJSON>;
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

interface NewPasskey {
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
}

/** Unité de travail : les dépôts passés à `work` sont liés à une seule transaction. */
export interface UnitOfWork {
  /** Réserve l'identifiant (UUIDv7) d'un futur membre, avant sa création. */
  reserveMemberId(): Promise<string>;
  /** Exécute `work` en une transaction ; une exception de `work` l'annule. */
  transact<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T>;
}
