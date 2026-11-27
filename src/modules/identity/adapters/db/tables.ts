import type { ColumnType, Generated } from 'kysely';
import type { MemberStatus, Role } from '../../domain/member.ts';
import type { LinkOrigin, LinkPurpose } from '../../domain/reattachment.ts';

/** `timestamptz` : lu en `Date` par `pg`, écrit en ISO (les instants viennent du `Clock`). */
type Instant = ColumnType<Date, string, string>;
type NullableInstant = ColumnType<Date | null, string | null, string | null>;

interface HouseholdTable {
  id: Generated<string>;
  name: string;
  currency: Generated<'EUR'>;
  initialized_at: Instant;
}

interface MembersTable {
  id: Generated<string>;
  display_name: string;
  email: string;
  role: Role;
  status: Generated<MemberStatus>;
  locale: Generated<string>;
  timezone: Generated<string>;
  created_at: Instant;
  revoked_at: NullableInstant;
}

interface PasskeysTable {
  id: Generated<string>;
  credential_id: string;
  member_id: string;
  public_key: ColumnType<Uint8Array, Uint8Array, Uint8Array>;
  /** `bigint` : lu en chaîne par `pg`, écrit en nombre (un compteur WebAuthn tient sur 32 bits). */
  counter: ColumnType<string, number | undefined, number>;
  transports: Generated<string[]>;
  backed_up: Generated<boolean>;
  device_type: 'singleDevice' | 'multiDevice';
  created_at: Instant;
  last_used_at: NullableInstant;
  disabled_at: NullableInstant;
}

interface WebauthnChallengesTable {
  id: Generated<string>;
  challenge: string;
  purpose: 'authentication' | 'registration' | 'bootstrap';
  /** `jsonb` : lu déjà décodé par `pg`, écrit en texte JSON. */
  context: ColumnType<unknown, string | undefined, string>;
  expires_at: Instant;
  consumed_at: NullableInstant;
}

interface OidcPayloadsTable {
  model: string;
  id: string;
  payload: ColumnType<unknown, string, string>;
  grant_id: string | null;
  uid: string | null;
  user_code: string | null;
  account_id: string | null;
  client_id: string | null;
  expires_at: NullableInstant;
  consumed_at: NullableInstant;
}

interface AuditLogTable {
  id: Generated<string>;
  occurred_at: Instant;
  actor_member_id: string | null;
  actor_kind: 'member' | 'cli' | 'bootstrap';
  action: string;
  target_member_id: string | null;
  /** `jsonb` : écrit en texte JSON. */
  details: ColumnType<unknown, string, string>;
}

interface AdminSessionsTable {
  id: Generated<string>;
  token_hash: ColumnType<Uint8Array, Uint8Array, Uint8Array>;
  member_id: string;
  created_at: Instant;
  last_seen_at: Instant;
  revoked_at: NullableInstant;
}

interface InvitationsTable {
  id: Generated<string>;
  code_hash: ColumnType<Uint8Array, Uint8Array, Uint8Array>;
  email_label: string;
  display_name: string;
  /** Toujours `member` (CHECK SQL) : jamais écrit par l'application. */
  role: Generated<'member'>;
  created_by: string;
  created_at: Instant;
  expires_at: Instant;
  revoked_at: NullableInstant;
  revoked_by: string | null;
  consumed_at: NullableInstant;
  consumed_by: string | null;
}

interface AdminStepupsTable {
  id: Generated<string>;
  nonce: string;
  member_id: string;
  action: string;
  params_hash: ColumnType<Uint8Array, Uint8Array, Uint8Array>;
  expires_at: Instant;
  consumed_at: NullableInstant;
}

interface ReattachmentLinksTable {
  id: Generated<string>;
  code_hash: ColumnType<Uint8Array, Uint8Array, Uint8Array>;
  member_id: string;
  /** `null` pour la commande de secours (CHECK SQL : `issued_via = 'cli'` ssi pas d'émetteur). */
  issued_by: string | null;
  issued_via: LinkOrigin;
  purpose: LinkPurpose;
  created_at: Instant;
  expires_at: Instant;
  revoked_at: NullableInstant;
  consumed_at: NullableInstant;
}

interface IdentityTableMap {
  'prosperity.household': HouseholdTable;
  'prosperity.members': MembersTable;
  'prosperity.passkeys': PasskeysTable;
  'prosperity.webauthn_challenges': WebauthnChallengesTable;
  'prosperity.oidc_payloads': OidcPayloadsTable;
  'prosperity.audit_log': AuditLogTable;
  'prosperity.admin_sessions': AdminSessionsTable;
  'prosperity.invitations': InvitationsTable;
  'prosperity.admin_stepups': AdminStepupsTable;
  'prosperity.reattachment_links': ReattachmentLinksTable;
}

/**
 * Types écrits à la main : `test/identity-tables.int.test.ts` les compare au schéma réel.
 * Alias mappé (et non interface) : `$extendTables` exige une signature d'index implicite.
 */
export type IdentityTables = { [Name in keyof IdentityTableMap]: IdentityTableMap[Name] };

type IdentityTableName = keyof IdentityTables extends `prosperity.${infer Name}` ? Name : never;

/**
 * Colonnes attendues de chaque table d'identité, comparées à `information_schema.columns`.
 * Toute nouvelle table d'identité s'ajoute ici (et dans `IdentityTables`).
 */
export const IDENTITY_COLUMNS = {
  household: ['id', 'name', 'currency', 'initialized_at'],
  members: [
    'id',
    'display_name',
    'email',
    'role',
    'status',
    'locale',
    'timezone',
    'created_at',
    'revoked_at',
  ],
  passkeys: [
    'id',
    'credential_id',
    'member_id',
    'public_key',
    'counter',
    'transports',
    'backed_up',
    'device_type',
    'created_at',
    'last_used_at',
    'disabled_at',
  ],
  webauthn_challenges: ['id', 'challenge', 'purpose', 'context', 'expires_at', 'consumed_at'],
  oidc_payloads: [
    'model',
    'id',
    'payload',
    'grant_id',
    'uid',
    'user_code',
    'account_id',
    'client_id',
    'expires_at',
    'consumed_at',
  ],
  audit_log: [
    'id',
    'occurred_at',
    'actor_member_id',
    'actor_kind',
    'action',
    'target_member_id',
    'details',
  ],
  admin_sessions: ['id', 'token_hash', 'member_id', 'created_at', 'last_seen_at', 'revoked_at'],
  invitations: [
    'id',
    'code_hash',
    'email_label',
    'display_name',
    'role',
    'created_by',
    'created_at',
    'expires_at',
    'revoked_at',
    'revoked_by',
    'consumed_at',
    'consumed_by',
  ],
  admin_stepups: ['id', 'nonce', 'member_id', 'action', 'params_hash', 'expires_at', 'consumed_at'],
  reattachment_links: [
    'id',
    'code_hash',
    'member_id',
    'issued_by',
    'issued_via',
    'purpose',
    'created_at',
    'expires_at',
    'revoked_at',
    'consumed_at',
  ],
} as const satisfies {
  readonly [Name in IdentityTableName]: readonly (keyof IdentityTables[`prosperity.${Name}`])[];
};
