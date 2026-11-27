-- 0007_reattachment : liens de rattachement à usage unique (phase 2, CONN-06, CONN-07, D-08, D-12).
-- Migration forward-only, sans `down`. Aucun `now()` SQL : les instants viennent du `Clock` de
-- l'application, fournis en ISO. Les droits du rôle `prosperity_app` viennent des privilèges par
-- défaut posés par 0001. Aucune colonne `owner_member_id` : cette table porte l'administration.

-- Lien qui ajoute une passkey à un membre existant (nouvel appareil, passkey perdue) ou qui remet un
-- membre révoqué en activité (réactivation). Seul le condensat SHA-256 du code est stocké : le code
-- n'est rendu qu'une fois, à l'émission. Émis par un admin (`admin_page`) ou par la commande de
-- secours (`cli`, sans membre émetteur).
CREATE TABLE prosperity.reattachment_links (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  code_hash bytea NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),
  member_id uuid NOT NULL REFERENCES prosperity.members (id),
  issued_by uuid REFERENCES prosperity.members (id),
  issued_via text NOT NULL CHECK (issued_via IN ('admin_page', 'cli')),
  purpose text NOT NULL CHECK (purpose IN ('new_device', 'reactivation')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  consumed_at timestamptz,
  CONSTRAINT reattachment_links_expires_after_creation CHECK (expires_at > created_at),
  CONSTRAINT reattachment_links_not_revoked_and_consumed CHECK (revoked_at IS NULL OR consumed_at IS NULL),
  CONSTRAINT reattachment_links_issuer_matches_origin CHECK ((issued_via = 'cli') = (issued_by IS NULL))
);

CREATE INDEX reattachment_links_member_id_idx ON prosperity.reattachment_links (member_id);
