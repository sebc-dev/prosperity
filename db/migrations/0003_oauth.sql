-- 0003_oauth : passkeys, défis WebAuthn et stockage du serveur d'autorisation (phase 2, CONN-06).
-- Migration forward-only, sans `down`. Aucun `now()` SQL : les instants viennent du `Clock` de
-- l'application, fournis en ISO. Les droits du rôle `prosperity_app` viennent des privilèges par
-- défaut posés par 0001. Aucune colonne `owner_member_id` : ces tables portent l'authentification.

-- Passkey d'un membre. `credential_id` est l'identifiant WebAuthn en base64url ; `public_key` est la
-- clé publique COSE telle que rendue par `@simplewebauthn/server`. Un compteur à 0 est légitime
-- (passkeys synchronisées) : la règle de comparaison vit dans le domaine, pas dans un CHECK.
CREATE TABLE prosperity.passkeys (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  credential_id text NOT NULL UNIQUE CHECK (char_length(credential_id) BETWEEN 1 AND 1024),
  member_id uuid NOT NULL REFERENCES prosperity.members (id),
  public_key bytea NOT NULL,
  counter bigint NOT NULL DEFAULT 0 CHECK (counter >= 0),
  transports text[] NOT NULL DEFAULT '{}',
  backed_up boolean NOT NULL DEFAULT false,
  device_type text NOT NULL CHECK (device_type IN ('singleDevice', 'multiDevice')),
  created_at timestamptz NOT NULL,
  last_used_at timestamptz,
  disabled_at timestamptz
);

CREATE INDEX passkeys_member_id_idx ON prosperity.passkeys (member_id);

-- Défi WebAuthn à usage unique : consommé atomiquement par un UPDATE conditionnel (jamais lu puis
-- écrit). `purpose` empêche qu'un défi d'enrôlement serve à une connexion, et inversement.
CREATE TABLE prosperity.webauthn_challenges (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  challenge text NOT NULL UNIQUE,
  purpose text NOT NULL CHECK (purpose IN ('authentication', 'registration')),
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

-- Stockage de l'adaptateur `oidc-provider` (plan 02-10) : une ligne par objet du serveur
-- d'autorisation (`model`, `id`). `account_id` porte le membre (sub) pour la révocation ; sans clé
-- étrangère : le serveur d'autorisation est propriétaire de ses payloads et la révocation les
-- supprime par `account_id`.
CREATE TABLE prosperity.oidc_payloads (
  model text NOT NULL,
  id text NOT NULL,
  payload jsonb NOT NULL,
  grant_id text,
  uid text,
  user_code text,
  account_id uuid,
  client_id text,
  expires_at timestamptz,
  consumed_at timestamptz,
  PRIMARY KEY (model, id)
);

CREATE INDEX oidc_payloads_grant_id_idx ON prosperity.oidc_payloads (grant_id);
CREATE INDEX oidc_payloads_uid_idx ON prosperity.oidc_payloads (uid);
CREATE INDEX oidc_payloads_account_id_idx ON prosperity.oidc_payloads (account_id);
