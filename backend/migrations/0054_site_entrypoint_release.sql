-- P3-T027 (ADR-053 addendum, 2026-11-20): Site entrypoint release.
-- A revoked entrypoint may be released into the terminal `released` state. The
-- row is never deleted (the 0045 identity trigger still rejects DELETE and
-- identity edits), but it stops occupying (host, base_path), so another Site may
-- register the same address later. Only `revoked -> released` is allowed;
-- released rows cannot transition anywhere, must stay unverified and are not
-- primary. The existing (state = 'revoked') = (revoked_at IS NOT NULL) check is
-- unchanged: release clears revoked_at, and the revoke timestamp remains in the
-- core.change.v1 audit trail.

ALTER TABLE site_entrypoints DROP CONSTRAINT site_entrypoints_state_check;
ALTER TABLE site_entrypoints ADD CONSTRAINT site_entrypoints_state_check
  CHECK (state IN ('active','revoked','released'));

ALTER TABLE site_entrypoints ADD COLUMN released_at timestamptz;
ALTER TABLE site_entrypoints ADD CONSTRAINT site_entrypoints_released_at
  CHECK ((state = 'released') = (released_at IS NOT NULL));

-- Table-level UNIQUE (host, base_path) becomes a partial unique index that
-- ignores released rows. Revoked rows keep the address reserved.
ALTER TABLE site_entrypoints DROP CONSTRAINT site_entrypoints_host_base_path_key;
CREATE UNIQUE INDEX site_entrypoints_host_base_path_unreleased
  ON site_entrypoints(host, base_path) WHERE state <> 'released';

CREATE OR REPLACE FUNCTION core_site_entrypoint_scope_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  runtime_org core_id;
  site_org core_id;
/* Core trigger body */ BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = 'released' THEN
    RAISE EXCEPTION 'Released site entrypoint is terminal'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_release_terminal';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.state = 'released' THEN
    RAISE EXCEPTION 'Site entrypoint can only be released from revoked'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_release_source';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.state = 'released' AND OLD.state <> 'revoked' THEN
    RAISE EXCEPTION 'Site entrypoint can only be released from revoked'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_release_source';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.state = 'released'
     AND (NEW.verified IS TRUE OR NEW.verification_token IS NOT NULL) THEN
    RAISE EXCEPTION 'Released site entrypoint must be unverified'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_release_unverified';
  END IF;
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
