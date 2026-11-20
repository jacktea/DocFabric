-- P3-T030 (ADR-053 addendum, 2026-11-20): platform default address derivation.
-- The managed_default entrypoint becomes a derived projection of
-- (SiteRuntime.routing_mode, SiteRuntime.public_base_url, sites.slug): at most
-- one row per Site, always active + verified, with no revoke/restore/release.
-- custom_domain / external keep the full three-state lifecycle and stay fully
-- immutable. Steps in this file are strictly ordered: relax the 0045 identity
-- trigger for managed rows, converge existing data, then install the one-per-
-- Site unique index and the managed state guard (the convergence writes below
-- would violate both).

-- 1. Identity relaxation: managed_default rows may move (host, base_path) and
-- runtime binding in place; id/site_id/created_at stay immutable for every
-- kind and tenant rows remain address-immutable. DELETE is still rejected.
CREATE OR REPLACE FUNCTION core_site_entrypoint_identity() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Site entrypoints are retained; revoke instead';
  END IF;
  IF ROW(NEW.id, NEW.site_id, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.site_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Site entrypoint identity is immutable';
  END IF;
  IF OLD.kind <> 'managed_default' OR NEW.kind <> 'managed_default' THEN
    IF ROW(NEW.host, NEW.base_path) IS DISTINCT FROM ROW(OLD.host, OLD.base_path) THEN
      RAISE EXCEPTION 'Site entrypoint identity is immutable';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 2. Deterministic convergence of existing managed rows. For every Site with
-- managed rows: the target runtime is the primary managed row's runtime, else
-- the most recent non-released managed row's; when no usable same-Organization
-- active managed_multi_site runtime remains the Site keeps zero managed rows.
-- The retained row is the one already matching the derived address, else the
-- primary managed row, else the most recent non-released managed row; it is
-- corrected in place to the derived address and every other managed row is
-- archived revoked -> released (audit kept, address freed). A derived address
-- held by any other non-released row (tenant entry or another Site) fails the
-- migration explicitly instead of silently skipping or partially migrating.
DO $$
DECLARE
  site_row record;
  target_runtime_id core_id;
  rt_mode text;
  rt_pub text;
  rt_scheme text;
  rt_host text;
  rt_base text;
  d_host text;
  d_base text;
  retained_id core_id;
  retained_was_primary boolean;
  archived_primary boolean;
  has_other_primary boolean;
  redundant record;
/* PL/pgSQL block */ BEGIN
  FOR site_row IN
    SELECT s.id AS site_id, s.organization_id, s.slug
    FROM sites s
    WHERE EXISTS (
      SELECT 1 FROM site_entrypoints e
      WHERE e.site_id = s.id AND e.kind = 'managed_default'
    )
    ORDER BY s.id COLLATE "C"
  LOOP
    SELECT e.runtime_id INTO target_runtime_id
    FROM site_entrypoints e
    WHERE e.site_id = site_row.site_id AND e.kind = 'managed_default'
      AND e.state = 'active' AND e.is_primary
    ORDER BY e.created_at ASC, e.id COLLATE "C" ASC
    LIMIT 1;

    IF target_runtime_id IS NULL THEN
      SELECT e.runtime_id INTO target_runtime_id
      FROM site_entrypoints e
      WHERE e.site_id = site_row.site_id AND e.kind = 'managed_default'
        AND e.state <> 'released'
      ORDER BY e.created_at DESC, e.id COLLATE "C" DESC
      LIMIT 1;
    END IF;

    IF target_runtime_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM site_runtimes r
      WHERE r.id = target_runtime_id
        AND r.organization_id = site_row.organization_id
        AND r.state = 'active'
        AND r.kind = 'managed_multi_site'
    ) THEN
      target_runtime_id := NULL;
    END IF;

    retained_id := NULL;
    IF target_runtime_id IS NOT NULL THEN
      SELECT routing_mode, public_base_url INTO rt_mode, rt_pub
      FROM site_runtimes WHERE id = target_runtime_id;
      rt_scheme := lower((regexp_match(rt_pub, '^(https?)://'))[1]);
      rt_host := lower((regexp_match(rt_pub, '^https?://([^/?#]+)'))[1]);
      rt_base := coalesce((regexp_match(rt_pub, '^https?://[^/?#]+(/[^?#]*)'))[1], '');
      rt_base := btrim(rt_base, '/');
      IF rt_mode = 'path' THEN
        d_host := rt_host;
        d_base := '/' || rt_base || '/s/' || site_row.slug;
        IF rt_base = '' THEN
          d_base := '/s/' || site_row.slug;
        END IF;
      ELSE
        d_host := site_row.slug || '.' || rt_host;
        d_base := '';
      END IF;

      SELECT id INTO retained_id
      FROM site_entrypoints e
      WHERE e.site_id = site_row.site_id AND e.kind = 'managed_default'
        AND e.state <> 'released'
        AND e.host = d_host AND e.base_path = d_base
      ORDER BY e.created_at ASC, e.id COLLATE "C" ASC
      LIMIT 1;

      IF retained_id IS NULL THEN
        SELECT id INTO retained_id
        FROM site_entrypoints e
        WHERE e.site_id = site_row.site_id AND e.kind = 'managed_default'
          AND e.state = 'active' AND e.is_primary
        ORDER BY e.created_at ASC, e.id COLLATE "C" ASC
        LIMIT 1;
      END IF;

      IF retained_id IS NULL THEN
        SELECT id INTO retained_id
        FROM site_entrypoints e
        WHERE e.site_id = site_row.site_id AND e.kind = 'managed_default'
          AND e.state <> 'released'
        ORDER BY e.created_at DESC, e.id COLLATE "C" DESC
        LIMIT 1;
      END IF;
    END IF;

    SELECT COALESCE(bool_or(is_primary), false) INTO archived_primary
    FROM site_entrypoints e
    WHERE e.site_id = site_row.site_id AND e.kind = 'managed_default'
      AND e.state <> 'released'
      AND (retained_id IS NULL OR e.id <> retained_id);

    FOR redundant IN
      SELECT id FROM site_entrypoints e
      WHERE e.site_id = site_row.site_id AND e.kind = 'managed_default'
        AND e.state <> 'released'
        AND (retained_id IS NULL OR e.id <> retained_id)
      ORDER BY e.created_at ASC, e.id COLLATE "C" ASC
    LOOP
      UPDATE site_entrypoints
      SET state = 'revoked', revoked_at = clock_timestamp(), is_primary = false
      WHERE id = redundant.id;
      UPDATE site_entrypoints
      SET state = 'released', released_at = clock_timestamp(), revoked_at = NULL,
          verified = false, verified_at = NULL, verification_token = NULL,
          is_primary = false
      WHERE id = redundant.id;
    END LOOP;

    IF retained_id IS NOT NULL THEN
      SELECT is_primary INTO retained_was_primary
      FROM site_entrypoints WHERE id = retained_id;

      IF EXISTS (
        SELECT 1 FROM site_entrypoints other
        WHERE other.state <> 'released' AND other.id <> retained_id
          AND other.host = d_host AND other.base_path = d_base
      ) THEN
        RAISE EXCEPTION
          'site % derived platform address "%"%" is occupied by another non-released entrypoint; resolve manually before migrating',
          site_row.site_id, d_host, d_base;
      END IF;

      SELECT EXISTS (
        SELECT 1 FROM site_entrypoints e
        WHERE e.site_id = site_row.site_id AND e.id <> retained_id
          AND e.state = 'active' AND e.is_primary
      ) INTO has_other_primary;

      UPDATE site_entrypoints
      SET runtime_id = target_runtime_id, scheme = rt_scheme,
          host = d_host, base_path = d_base,
          state = 'active', revoked_at = NULL,
          verified = true, verified_at = COALESCE(verified_at, clock_timestamp()),
          verification_token = NULL,
          is_primary = ((retained_was_primary OR archived_primary)
                       AND NOT has_other_primary)
      WHERE id = retained_id;
    END IF;
  END LOOP;
END $$;

-- 3. At most one non-released managed_default row per Site. Zero rows stay
-- legal (Site without a usable runtime keeps no platform address).
CREATE UNIQUE INDEX site_entrypoints_one_managed_default
  ON site_entrypoints(site_id)
  WHERE kind = 'managed_default' AND state <> 'released';

-- 4. Managed state guard on top of the existing 0053/0054 lifecycle rules:
-- managed rows are always inserted active + verified and can never leave
-- active or drop verification, which removes the revoke/restore/release and
-- verification paths for the platform address at the storage layer.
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
  IF NEW.kind = 'managed_default' THEN
    IF TG_OP = 'INSERT' AND (NEW.state <> 'active' OR NEW.verified IS NOT TRUE) THEN
      RAISE EXCEPTION 'Managed default entrypoint must be created active and verified'
        USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_managed_insert_active_verified';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.state <> 'active' OR NEW.verified IS NOT TRUE) THEN
      RAISE EXCEPTION 'Managed default entrypoint stays active and verified'
        USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_managed_active_verified';
    END IF;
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
