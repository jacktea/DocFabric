-- P3-T026 (ADR-053 addendum, 2026-11-20): Site entrypoint restore.
-- A revoked entrypoint may return to active for the SAME Site only; the 0045
-- identity trigger still forbids rebinding site_id/host/base_path. Non-managed
-- kinds must go back unverified so runtime serving (state='active' AND verified)
-- keeps requiring a fresh verification token; managed_default stays verified.
-- Table structure, state enum and (host, base_path) uniqueness are unchanged.

CREATE OR REPLACE FUNCTION core_site_entrypoint_scope_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  runtime_org core_id;
  site_org core_id;
/* Core trigger body */ BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = 'revoked' AND NEW.state = 'active'
     AND NEW.kind <> 'managed_default' AND NEW.verified IS TRUE THEN
    RAISE EXCEPTION 'Restored site entrypoint must be re-verified'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_restore_reverify';
  END IF;
  IF NEW.state <> 'active' THEN
    NEW.is_primary := false;
  END IF;

  IF NEW.runtime_id IS NOT NULL THEN
    SELECT organization_id INTO site_org FROM sites WHERE id = NEW.site_id;
    SELECT organization_id INTO runtime_org FROM site_runtimes WHERE id = NEW.runtime_id;
    IF site_org IS NULL OR runtime_org IS NULL OR runtime_org <> site_org THEN
      RAISE EXCEPTION 'Site entrypoint runtime must belong to the Site Organization'
        USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_runtime_org';
    END IF;
  END IF;
  RETURN NEW;
END $$;
