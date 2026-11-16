-- P2-T050: settings only. No content or Publication backfill.
ALTER TABLE spaces
  ADD COLUMN slug text,
  ADD COLUMN description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  ADD COLUMN default_audience core_audience NOT NULL DEFAULT 'Customer',
  ADD COLUMN default_locale core_locale,
  ADD COLUMN owner_team_id core_id,
  ADD COLUMN owner_user_id core_id,
  ADD CONSTRAINT spaces_project_slug_key UNIQUE (project_id, slug),
  ADD CONSTRAINT spaces_slug_shape CHECK (
    char_length(slug) BETWEEN 3 AND 64 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  );

CREATE FUNCTION core_allocate_space_slug(project_key core_id, space_key core_id)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  hash text := encode(sha256(convert_to(space_key, 'UTF8')), 'hex');
  candidate text;
/* PL/pgSQL block */ BEGIN
  FOR prefix_length IN 12..58 LOOP
    candidate := 'space-' || left(hash, prefix_length);
    IF NOT EXISTS (SELECT 1 FROM spaces WHERE project_id=project_key AND slug=candidate) THEN
      RETURN candidate;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'Space slug digest exhausted' USING ERRCODE='23505', CONSTRAINT='spaces_project_slug_key';
END $$;

DO $$
DECLARE
  space_row record;
/* PL/pgSQL block */ BEGIN
  FOR space_row IN SELECT id,project_id FROM spaces ORDER BY project_id COLLATE "C",id COLLATE "C" LOOP
    UPDATE spaces SET slug=core_allocate_space_slug(space_row.project_id,space_row.id) WHERE id=space_row.id;
  END LOOP;
END $$;
ALTER TABLE spaces ALTER COLUMN slug SET NOT NULL;

CREATE FUNCTION core_space_owner_user_eligible(
  organization_key core_id, project_key core_id, space_key core_id, user_key core_id
) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM organization_memberships m JOIN users u ON u.id=m.user_id
    WHERE m.organization_id=organization_key AND u.id=user_key AND u.status='active'
      AND core_project_role(project_key,user_key) IS NOT NULL
      AND (space_key IS NULL OR core_space_role(space_key,user_key) IS NOT NULL)
  )
$$;

-- Historical IDs survive membership/Team removal. Check only when assigning,
-- so other writes (including archive) can retain an unavailable maintainer.
CREATE FUNCTION core_guard_space_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  organization_key core_id;
  space_key core_id;
/* PL/pgSQL block */ BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Explicit and generated slugs share the same serialization/unique key.
    SELECT organization_id INTO organization_key FROM projects WHERE id=NEW.project_id FOR UPDATE;
    IF NEW.slug IS NULL OR NEW.slug = '' THEN
      NEW.slug := core_allocate_space_slug(NEW.project_id,NEW.id);
    END IF;
  ELSE
    IF NEW.slug IS DISTINCT FROM OLD.slug THEN
      RAISE EXCEPTION 'Space slug is immutable' USING ERRCODE='23514', CONSTRAINT='spaces_slug_immutable';
    END IF;
    IF NEW.owner_user_id IS NOT DISTINCT FROM OLD.owner_user_id
      AND NEW.owner_team_id IS NOT DISTINCT FROM OLD.owner_team_id THEN
      RETURN NEW;
    END IF;
    space_key := NEW.id;
    SELECT organization_id INTO organization_key FROM projects WHERE id=NEW.project_id;
  END IF;

  IF NEW.owner_user_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id) THEN
    PERFORM 1 FROM users WHERE id=NEW.owner_user_id FOR SHARE;
    IF NOT core_space_owner_user_eligible(organization_key,NEW.project_id,space_key,NEW.owner_user_id) THEN
      RAISE EXCEPTION 'Invalid Space owner user' USING ERRCODE='23514', CONSTRAINT='spaces_owner_user_eligible';
    END IF;
  END IF;
  IF NEW.owner_team_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.owner_team_id IS DISTINCT FROM OLD.owner_team_id) THEN
    PERFORM 1 FROM teams WHERE id=NEW.owner_team_id AND organization_id=organization_key FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invalid Space owner Team' USING ERRCODE='23514', CONSTRAINT='spaces_owner_team_eligible';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER space_metadata_guard
  BEFORE INSERT OR UPDATE OF slug,owner_user_id,owner_team_id ON spaces
  FOR EACH ROW EXECUTE FUNCTION core_guard_space_metadata();

-- Keep existing 24-hour replay fingerprints and 15-minute list cursors.
-- The new representation has new versioned tags. NULL identifies pre-upgrade
-- replays whose original metadata version cannot be recovered after edits.
ALTER TABLE space_create_requests ADD COLUMN response_metadata_version core_token;
DELETE FROM space_list_snapshots WHERE expires_at<=clock_timestamp();
UPDATE space_list_snapshots snapshot SET items=COALESCE((
  SELECT jsonb_agg(entry.item || jsonb_build_object(
    'slug',COALESCE(s.slug,'space-' || left(encode(sha256(convert_to(entry.item->>'spaceId','UTF8')),'hex'),12)),
    'description','','defaultAudience','Customer','defaultLocale',NULL,
    'ownerTeamId',NULL,'ownerUserId',NULL
  ) ORDER BY entry.position)
  FROM jsonb_array_elements(snapshot.items) WITH ORDINALITY AS entry(item,position)
  LEFT JOIN spaces s ON s.id=entry.item->>'spaceId' AND s.project_id=snapshot.project_id
), '[]'::jsonb);

-- Candidate snapshots hold ordered IDs only. Every requested page resolves
-- names under current eligibility, so disabled/revoked subjects cannot leak.
CREATE TABLE space_owner_candidate_snapshots (
  handle core_token PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  permission_generation bigint NOT NULL,
  space_id core_id,
  kind text NOT NULL CHECK (kind IN ('user','team')),
  candidate_id core_id,
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  ids text[] NOT NULL,
  page_offset integer NOT NULL CHECK (page_offset > 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX space_owner_candidate_snapshots_expiry ON space_owner_candidate_snapshots(expires_at);


-- Team-derived admission changes must invalidate candidate cursors and
-- serialize with assignment. On DELETE the scope lives on OLD, including
-- cascades where the parent Team is already absent.
CREATE OR REPLACE FUNCTION core_scope_permissions_generation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  scope_id text;
  org_id text;
/* PL/pgSQL block */ BEGIN
  IF TG_TABLE_NAME IN ('project_team_role_grants','space_team_role_grants','team_memberships') THEN
    org_id := CASE WHEN TG_OP='DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
  ELSIF TG_TABLE_NAME = 'space_role_grants' THEN
    scope_id := CASE WHEN TG_OP='DELETE' THEN OLD.space_id ELSE NEW.space_id END;
    SELECT p.organization_id INTO org_id FROM spaces s JOIN projects p ON p.id=s.project_id WHERE s.id=scope_id;
  ELSIF TG_TABLE_NAME = 'document_role_grants' THEN
    scope_id := CASE WHEN TG_OP='DELETE' THEN OLD.document_id ELSE NEW.document_id END;
    SELECT p.organization_id INTO org_id FROM documents d JOIN projects p ON p.id=d.project_id WHERE d.id=scope_id;
  ELSE
    SELECT organization_id INTO org_id FROM projects WHERE id=NEW.project_id;
  END IF;
  UPDATE organizations SET permission_generation=permission_generation+1 WHERE id=org_id;
  RETURN NULL;
END $$;
