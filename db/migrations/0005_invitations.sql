-- 0005_invitations : invitations à usage unique et confirmations d'admin (phase 2, FOY-02, FOY-03).
-- Migration forward-only, sans `down`. Aucun `now()` SQL : les instants viennent du `Clock` de
-- l'application, fournis en ISO. Les droits du rôle `prosperity_app` viennent des privilèges par
-- défaut posés par 0001. Aucune colonne `owner_member_id` : ces tables portent l'administration.

-- Invitation pré-attribuée à une étiquette d'email et à un nom affiché (D-06). Seul le condensat
-- SHA-256 du code est stocké : le code lui-même n'est rendu qu'une fois, à sa création. Le rôle est
-- toujours `member` : aucun chemin ne crée un admin par invitation.
CREATE TABLE prosperity.invitations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  code_hash bytea NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),
  email_label text NOT NULL CHECK (char_length(email_label) BETWEEN 3 AND 254),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 80),
  role text NOT NULL DEFAULT 'member' CHECK (role = 'member'),
  created_by uuid NOT NULL REFERENCES prosperity.members (id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES prosperity.members (id),
  consumed_at timestamptz,
  -- Différée : la consommation et la création du membre qui consomme ont lieu dans la même
  -- transaction, l'invitation est mise à jour (verrou, atomicité) avant que le membre existe.
  consumed_by uuid REFERENCES prosperity.members (id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT invitations_expires_after_creation CHECK (expires_at > created_at),
  CONSTRAINT invitations_not_revoked_and_consumed CHECK (revoked_at IS NULL OR consumed_at IS NULL),
  CONSTRAINT invitations_revoked_by_matches CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  CONSTRAINT invitations_consumed_by_matches CHECK ((consumed_at IS NULL) = (consumed_by IS NULL))
);

-- Confirmation d'un acte d'administration sensible : nonce à usage unique lié à l'acte et à ses
-- paramètres par un condensat (lue au plan 02-17).
CREATE TABLE prosperity.admin_stepups (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  nonce text NOT NULL UNIQUE,
  member_id uuid NOT NULL REFERENCES prosperity.members (id),
  action text NOT NULL CHECK (char_length(action) BETWEEN 1 AND 100),
  params_hash bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE INDEX admin_stepups_member_id_idx ON prosperity.admin_stepups (member_id);
