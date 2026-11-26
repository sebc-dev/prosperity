-- 0002_identity : identité du foyer (phase 2, D-16). Migration forward-only, sans `down`.
-- Le foyer est un singleton en EUR ; les membres sont N dès la première ligne. Aucune colonne
-- `owner_member_id` ici : ces tables portent l'identité, pas des données personnelles cloisonnées.
-- Aucun `now()` SQL : les instants viennent du `Clock` de l'application, fournis en ISO.
-- Les droits du rôle `prosperity_app` viennent des privilèges par défaut posés par 0001.

-- Foyer : une seule ligne, identifiée par une clé primaire fixe (CHECK d'égalité).
CREATE TABLE prosperity.household (
  id uuid PRIMARY KEY DEFAULT '00000000-0000-0000-0000-000000000001'
    CHECK (id = '00000000-0000-0000-0000-000000000001'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  currency char(3) NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  initialized_at timestamptz NOT NULL
);

-- Membre : `id` (UUIDv7) est le `sub` du jeton ; rôle, statut et préférences sont relus en base à
-- chaque appel, jamais lus dans le jeton. L'email est une étiquette non vérifiée.
CREATE TABLE prosperity.members (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 80),
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  locale text NOT NULL DEFAULT 'fr-FR',
  timezone text NOT NULL DEFAULT 'Europe/Paris',
  created_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT members_revoked_at_matches_status CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);

CREATE UNIQUE INDEX members_email_lower_key ON prosperity.members (lower(email));
