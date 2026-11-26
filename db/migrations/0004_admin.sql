-- 0004_admin : audit en ajout seul, sessions d'administration et défi de bootstrap (phase 2, FOY-01).
-- Migration forward-only, sans `down`. Aucun `now()` SQL : les instants viennent du `Clock` de
-- l'application, fournis en ISO. Les droits du rôle `prosperity_app` viennent des privilèges par
-- défaut posés par 0001 (SELECT, INSERT, UPDATE, DELETE) : ce fichier retire UPDATE et DELETE sur
-- l'audit. Aucune colonne `owner_member_id` : ces tables portent l'administration du foyer.

-- Le bootstrap du premier admin émet un défi d'enrôlement qui ne doit servir ni à une connexion ni
-- à un enrôlement ordinaire : usage visé dédié. 0003 est déjà appliquée (forward-only) : on remplace
-- la contrainte par une version élargie.
ALTER TABLE prosperity.webauthn_challenges DROP CONSTRAINT webauthn_challenges_purpose_check;
ALTER TABLE prosperity.webauthn_challenges
  ADD CONSTRAINT webauthn_challenges_purpose_check
  CHECK (purpose IN ('authentication', 'registration', 'bootstrap'));

-- Journal d'audit : une ligne par acte d'administration, écrite dans la transaction de son effet.
-- `actor_member_id` n'est renseigné que pour un acteur `member` ; `bootstrap` et `cli` n'ont pas de
-- membre acteur. Les identifiants de membre sont des clés étrangères : un membre n'est jamais
-- supprimé (révoqué seulement), l'audit ne peut donc pas pointer dans le vide.
CREATE TABLE prosperity.audit_log (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  occurred_at timestamptz NOT NULL,
  actor_member_id uuid REFERENCES prosperity.members (id),
  actor_kind text NOT NULL CHECK (actor_kind IN ('member', 'cli', 'bootstrap')),
  action text NOT NULL CHECK (char_length(action) BETWEEN 1 AND 100),
  target_member_id uuid REFERENCES prosperity.members (id),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT audit_log_actor_matches_kind CHECK ((actor_kind = 'member') = (actor_member_id IS NOT NULL))
);

CREATE INDEX audit_log_occurred_at_idx ON prosperity.audit_log (occurred_at);

-- Ajout seul, par deux barrières indépendantes : le rôle applicatif n'a ni UPDATE ni DELETE ni
-- TRUNCATE, et un déclencheur refuse toute modification, suppression ou troncature, y compris pour
-- le propriétaire de la table (le déclencheur ne se contourne qu'en le supprimant, acte de DDL).
REVOKE UPDATE, DELETE, TRUNCATE ON prosperity.audit_log FROM prosperity_app;

CREATE FUNCTION prosperity.audit_log_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'audit_log est en ajout seul' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON prosperity.audit_log
  FOR EACH ROW EXECUTE FUNCTION prosperity.audit_log_append_only();

CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON prosperity.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION prosperity.audit_log_append_only();

-- Session d'administration (lue au plan 02-16) : seul le condensat du jeton est stocké.
CREATE TABLE prosperity.admin_sessions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash bytea NOT NULL UNIQUE,
  member_id uuid NOT NULL REFERENCES prosperity.members (id),
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX admin_sessions_member_id_idx ON prosperity.admin_sessions (member_id);
