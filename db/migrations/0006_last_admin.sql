-- 0006_last_admin : garde SQL « au moins un admin actif » (phase 2, FOY-04, D-12). Migration
-- forward-only, sans `down`. Filet de la décision du domaine (`decideRevocation`) et du verrou du
-- service : même si une voie applicative future se trompait, aucune transaction ne peut laisser le
-- foyer sans admin actif.

-- Déclenchée une fois par ligne modifiée, mais jugée au COMMIT (contrainte différée) : une même
-- transaction peut révoquer un admin et en promouvoir un autre, seul l'état final compte. Sans
-- foyer (base vide, avant l'amorçage), aucune garde. Le `RAISE` utilise le SQLSTATE par défaut
-- `P0001` (raise_exception), que les tests relèvent au COMMIT.
CREATE FUNCTION prosperity.ensure_active_admin() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM prosperity.household)
    AND NOT EXISTS (
      SELECT 1 FROM prosperity.members WHERE role = 'admin' AND status = 'active'
    )
  THEN
    RAISE EXCEPTION 'le foyer doit garder au moins un admin actif';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER members_keep_one_admin
  AFTER UPDATE OR DELETE ON prosperity.members
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION prosperity.ensure_active_admin();
