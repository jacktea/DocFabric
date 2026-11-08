-- P7-T001: Organization teams, Team-derived Project/Space authorization, and
-- API Definition owner metadata. Teams grant only the existing four roles.
-- Collections never appear here.

CREATE TABLE teams (
  id core_id PRIMARY KEY,
  organization_id core_id NOT NULL REFERENCES organizations(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4096),
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);
CREATE INDEX teams_organization_name ON teams(organization_id, name, id);
-- Composite keys keep every Team grant inside one Organization.
ALTER TABLE teams ADD CONSTRAINT teams_id_organization UNIQUE (id, organization_id);
ALTER TABLE projects ADD CONSTRAINT projects_id_organization UNIQUE (id, organization_id);
CREATE UNIQUE INDEX spaces_id_project_unique ON spaces(id, project_id);

-- A Team member must be an Organization member. The composite foreign key
-- removes the Team membership when that Organization membership is deleted.
CREATE TABLE team_memberships (
  team_id core_id NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  organization_id core_id NOT NULL,
  user_id core_id NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id),
  FOREIGN KEY (organization_id, user_id)
    REFERENCES organization_memberships(organization_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (team_id, organization_id) REFERENCES teams(id, organization_id) ON DELETE CASCADE
);
CREATE INDEX team_memberships_user ON team_memberships(user_id, organization_id);

CREATE TABLE project_team_role_grants (
  project_id core_id NOT NULL REFERENCES projects(id),
  organization_id core_id NOT NULL,
  team_id core_id NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  role core_role NOT NULL CHECK (role IN ('administrator','editor','reviewer','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, team_id),
  FOREIGN KEY (team_id, organization_id) REFERENCES teams(id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, organization_id) REFERENCES projects(id, organization_id)
);

CREATE TABLE space_team_role_grants (
  space_id core_id NOT NULL REFERENCES spaces(id),
  organization_id core_id NOT NULL,
  project_id core_id NOT NULL,
  team_id core_id NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  role core_role NOT NULL CHECK (role IN ('administrator','editor','reviewer','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, team_id),
  FOREIGN KEY (team_id, organization_id) REFERENCES teams(id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (space_id, project_id) REFERENCES spaces(id, project_id),
  FOREIGN KEY (project_id, organization_id) REFERENCES projects(id, organization_id)
);

ALTER TABLE api_definitions ADD COLUMN owner_user_id core_id REFERENCES users(id);
ALTER TABLE api_definitions ADD COLUMN owner_team_id core_id REFERENCES teams(id);
CREATE INDEX api_definitions_owner_user ON api_definitions(owner_user_id) WHERE owner_user_id IS NOT NULL;
CREATE INDEX api_definitions_owner_team ON api_definitions(owner_team_id) WHERE owner_team_id IS NOT NULL;

-- Existing spaces uniqueness for the composite grant reference.

-- Effective roles are computed from independent sources; no source is copied
-- into another row. role_rank follows the frozen four-role order.
CREATE FUNCTION core_role_rank(role_name text) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE role_name
    WHEN 'administrator' THEN 4
    WHEN 'reviewer' THEN 3
    WHEN 'editor' THEN 2
    WHEN 'viewer' THEN 1
  END
$$;

CREATE FUNCTION core_project_role(p_project core_id, p_user core_id) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE max(core_role_rank(role_name))
    WHEN 4 THEN 'administrator'
    WHEN 3 THEN 'reviewer'
    WHEN 2 THEN 'editor'
    WHEN 1 THEN 'viewer'
  END
  FROM (
    SELECT role::text AS role_name FROM project_memberships
      WHERE project_id = p_project AND user_id = p_user
    UNION ALL
    SELECT g.role::text FROM project_team_role_grants g
      JOIN team_memberships tm ON tm.team_id = g.team_id
      WHERE g.project_id = p_project AND tm.user_id = p_user
  ) sources
$$;

CREATE FUNCTION core_space_role(p_space core_id, p_user core_id) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE max(core_role_rank(role_name))
    WHEN 4 THEN 'administrator'
    WHEN 3 THEN 'reviewer'
    WHEN 2 THEN 'editor'
    WHEN 1 THEN 'viewer'
  END
  FROM (
    SELECT p.role_name FROM (
      SELECT project_id, permission_mode, core_project_role(project_id, p_user) AS role_name
      FROM spaces WHERE id = p_space
    ) p
    WHERE p.role_name IS NOT NULL
      AND (p.role_name = 'administrator' OR p.permission_mode = 'inherit')
    UNION ALL
    SELECT g.role::text FROM space_role_grants g
      WHERE g.space_id = p_space AND g.user_id = p_user
    UNION ALL
    SELECT g.role::text FROM space_team_role_grants g
      JOIN team_memberships tm ON tm.team_id = g.team_id
      WHERE g.space_id = p_space AND tm.user_id = p_user
        AND core_project_role(g.project_id, p_user) IS NOT NULL
  ) sources
$$;

-- True when at least one effective Project administrator remains after the
-- hypothetical exclusions: direct user, whole Team grant, or one Team member.
-- A NULL p_exclude_member_team excludes that user from every Team.
CREATE FUNCTION core_project_has_administrator(
  p_project core_id,
  p_exclude_direct_user core_id,
  p_exclude_team core_id,
  p_exclude_member_team core_id,
  p_exclude_member_user core_id
) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM project_memberships m
      JOIN projects p ON p.id = m.project_id
      JOIN organization_memberships o
        ON o.organization_id = p.organization_id AND o.user_id = m.user_id
      WHERE m.project_id = p_project AND m.role = 'administrator'
        AND m.user_id IS DISTINCT FROM p_exclude_direct_user
    UNION ALL
    SELECT 1 FROM project_team_role_grants g
      JOIN team_memberships tm ON tm.team_id = g.team_id
      JOIN organization_memberships o
        ON o.organization_id = tm.organization_id AND o.user_id = tm.user_id
      WHERE g.project_id = p_project AND g.role = 'administrator'
        AND g.team_id IS DISTINCT FROM p_exclude_team
        AND NOT (tm.user_id IS NOT DISTINCT FROM p_exclude_member_user
          AND (p_exclude_member_team IS NULL OR g.team_id = p_exclude_member_team))
  )
$$;

-- Permission generations include Team membership and Team grant inputs so
-- permission ETags and caches never serve a stale effective role.
CREATE OR REPLACE FUNCTION core_scope_permissions_generation()
RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE
  scope_id text;
  org_id text;
/* PL/pgSQL function body; transaction control belongs to the runner. */ BEGIN
  IF TG_TABLE_NAME = 'space_role_grants' OR TG_TABLE_NAME = 'space_team_role_grants' THEN
    IF TG_OP = 'DELETE' THEN scope_id := OLD.space_id; ELSE scope_id := NEW.space_id; END IF;
    SELECT p.organization_id INTO org_id FROM spaces s JOIN projects p ON p.id=s.project_id WHERE s.id=scope_id;
  ELSIF TG_TABLE_NAME = 'document_role_grants' THEN
    IF TG_OP = 'DELETE' THEN scope_id := OLD.document_id; ELSE scope_id := NEW.document_id; END IF;
    SELECT p.organization_id INTO org_id FROM documents d JOIN projects p ON p.id=d.project_id WHERE d.id=scope_id;
  ELSIF TG_TABLE_NAME = 'team_memberships' THEN
    IF TG_OP = 'DELETE' THEN scope_id := OLD.team_id; ELSE scope_id := NEW.team_id; END IF;
    SELECT organization_id INTO org_id FROM teams WHERE id=scope_id;
  ELSE
    SELECT organization_id INTO org_id FROM projects WHERE id=NEW.project_id;
  END IF;
  UPDATE organizations SET permission_generation=permission_generation+1 WHERE id=org_id;
  RETURN NULL;
END $$;
CREATE TRIGGER project_team_grants_generation
  AFTER INSERT OR UPDATE OR DELETE ON project_team_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_scope_permissions_generation();
CREATE TRIGGER space_team_grants_generation
  AFTER INSERT OR UPDATE OR DELETE ON space_team_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_scope_permissions_generation();
CREATE TRIGGER team_memberships_generation
  AFTER INSERT OR UPDATE OR DELETE ON team_memberships
  FOR EACH ROW EXECUTE FUNCTION core_scope_permissions_generation();

-- Team and grant rows cannot move across scopes without a generation bump.
CREATE FUNCTION core_team_grant_scope_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF to_jsonb(NEW)->'team_id' IS DISTINCT FROM to_jsonb(OLD)->'team_id'
    OR to_jsonb(NEW)->'project_id' IS DISTINCT FROM to_jsonb(OLD)->'project_id'
    OR to_jsonb(NEW)->'space_id' IS DISTINCT FROM to_jsonb(OLD)->'space_id'
    OR to_jsonb(NEW)->'organization_id' IS DISTINCT FROM to_jsonb(OLD)->'organization_id' THEN
    RAISE EXCEPTION 'Permission scope immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER project_team_grants_scope BEFORE UPDATE ON project_team_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_team_grant_scope_immutable();
CREATE TRIGGER space_team_grants_scope BEFORE UPDATE ON space_team_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_team_grant_scope_immutable();
CREATE TRIGGER team_memberships_scope BEFORE UPDATE ON team_memberships
  FOR EACH ROW EXECUTE FUNCTION core_team_grant_scope_immutable();

-- Last effective Project administrator guard, covering direct and Team sources.
CREATE OR REPLACE FUNCTION core_last_project_administrator()
RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE
  project_key text;
  organization_key text;
/* PL/pgSQL function body; transaction control belongs to the runner. */ BEGIN
  IF TG_TABLE_NAME = 'project_memberships' THEN
    IF TG_OP='UPDATE' AND (NEW.project_id<>OLD.project_id OR NEW.user_id<>OLD.user_id) THEN
      RAISE EXCEPTION 'Permission scope immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.role<>'administrator' THEN
      IF TG_OP='UPDATE' THEN RETURN NEW; END IF;
      RETURN OLD;
    END IF;
    IF TG_OP='UPDATE' AND NEW.role='administrator' THEN RETURN NEW; END IF;
    SELECT organization_id INTO organization_key FROM projects WHERE id=OLD.project_id FOR UPDATE;
    IF EXISTS(SELECT 1 FROM organization_memberships WHERE organization_id=organization_key AND user_id=OLD.user_id)
      AND NOT core_project_has_administrator(OLD.project_id, OLD.user_id, NULL, NULL, NULL) THEN
      RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'project_team_role_grants' THEN
    IF OLD.role<>'administrator' THEN
      IF TG_OP='UPDATE' THEN RETURN NEW; END IF;
      RETURN OLD;
    END IF;
    IF TG_OP='UPDATE' AND NEW.role='administrator' THEN RETURN NEW; END IF;
    PERFORM 1 FROM projects WHERE id=OLD.project_id FOR UPDATE;
    IF NOT core_project_has_administrator(OLD.project_id, NULL, OLD.team_id, NULL, NULL) THEN
      RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'team_memberships' THEN
    FOR project_key IN SELECT project_id FROM project_team_role_grants
      WHERE team_id=OLD.team_id AND role='administrator' ORDER BY project_id LOOP
      PERFORM 1 FROM projects WHERE id=project_key FOR UPDATE;
      IF NOT core_project_has_administrator(project_key, NULL, NULL, OLD.team_id, OLD.user_id) THEN
        RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
      END IF;
    END LOOP;
  ELSIF TG_TABLE_NAME = 'teams' THEN
    FOR project_key IN SELECT project_id FROM project_team_role_grants
      WHERE team_id=OLD.id AND role='administrator' ORDER BY project_id LOOP
      PERFORM 1 FROM projects WHERE id=project_key FOR UPDATE;
      IF NOT core_project_has_administrator(project_key, NULL, OLD.id, NULL, NULL) THEN
        RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
      END IF;
    END LOOP;
  ELSE
    IF TG_OP='UPDATE' THEN
      IF NEW.organization_id<>OLD.organization_id OR NEW.user_id<>OLD.user_id THEN
        RAISE EXCEPTION 'Permission scope immutable' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    FOR project_key IN SELECT p.id FROM projects p
      WHERE p.organization_id=OLD.organization_id
        AND core_project_role(p.id, OLD.user_id)='administrator' ORDER BY p.id LOOP
      PERFORM 1 FROM projects WHERE id=project_key FOR UPDATE;
      IF NOT core_project_has_administrator(project_key, OLD.user_id, NULL, NULL, OLD.user_id) THEN
        RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS project_administrator_guard ON project_memberships;
DROP TRIGGER IF EXISTS organization_administrator_guard ON organization_memberships;
CREATE TRIGGER project_administrator_guard BEFORE UPDATE OR DELETE ON project_memberships
  FOR EACH ROW EXECUTE FUNCTION core_last_project_administrator();
CREATE TRIGGER organization_administrator_guard BEFORE UPDATE OR DELETE ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION core_last_project_administrator();
CREATE TRIGGER project_team_administrator_guard BEFORE UPDATE OR DELETE ON project_team_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_last_project_administrator();
CREATE TRIGGER team_membership_administrator_guard BEFORE UPDATE OR DELETE ON team_memberships
  FOR EACH ROW EXECUTE FUNCTION core_last_project_administrator();
CREATE TRIGGER team_administrator_guard BEFORE UPDATE OR DELETE ON teams
  FOR EACH ROW EXECUTE FUNCTION core_last_project_administrator();

-- Owner metadata is mutable and must stay inside the Project organization.
CREATE FUNCTION core_api_definition_owner_guard() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE
  organization_key text;
/* PL/pgSQL function body; transaction control belongs to the runner. */ BEGIN
  IF NEW.owner_user_id IS NOT NULL
    AND core_project_role(NEW.project_id, NEW.owner_user_id) IS NULL THEN
    RAISE EXCEPTION 'API definition owner must have Project access' USING ERRCODE='23514';
  END IF;
  IF NEW.owner_team_id IS NOT NULL THEN
    SELECT organization_id INTO organization_key FROM projects WHERE id=NEW.project_id;
    IF NOT EXISTS(SELECT 1 FROM teams
      WHERE id=NEW.owner_team_id AND organization_id=organization_key) THEN
      RAISE EXCEPTION 'API definition owner Team must belong to the Project organization'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER api_definitions_owner_guard BEFORE INSERT OR UPDATE ON api_definitions
  FOR EACH ROW EXECUTE FUNCTION core_api_definition_owner_guard();

-- Team grants are permission events, not content events: reuse the existing
-- project_membership / space_grant source kinds and never re-index content.
CREATE OR REPLACE FUNCTION core_capture_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id',true),'');
  operation_name text := nullif(current_setting('docfabric.operation',true),'');
  mutation text := nullif(current_setting('docfabric.mutation_id',true),'');
  source jsonb;
  project_key text;
  target_key text;
  kind text := TG_ARGV[0];
  target jsonb;
  versions jsonb := '{}'::jsonb;
  envelope jsonb;
  event_key text := gen_random_uuid()::text;
  happened timestamptz := clock_timestamp();
  change_name text := CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
/* Core trigger body */ BEGIN
  IF actor IS NULL AND operation_name IS NULL AND mutation IS NULL THEN RETURN NULL; END IF;
  IF actor IS NULL OR operation_name IS NULL OR mutation IS NULL THEN
    RAISE EXCEPTION 'incomplete Core change context';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL; END IF;
  source := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  target_key := coalesce(source->>'id',source->>'document_id',source->>'snippet_id',source->>'asset_id',source->>'space_id',source->>'project_id',source->>'team_id');
  project_key := source->>'project_id';
  IF kind = 'project' THEN project_key := target_key;
  ELSIF kind IN ('space_grant','collection') THEN
    SELECT project_id INTO project_key FROM spaces WHERE id=source->>'space_id';
  ELSIF kind IN ('document_variant','document_working_copy','document_revision','editorial_decision','document_grant','collection_membership') THEN
    SELECT project_id INTO project_key FROM documents WHERE id=source->>'document_id';
    target_key := source->>'document_id';
  ELSIF kind IN ('snippet_working_copy','snippet_revision') THEN
    SELECT project_id INTO project_key FROM snippets WHERE id=source->>'snippet_id';
  ELSIF kind = 'asset_version' THEN
    SELECT project_id INTO project_key FROM assets WHERE id=source->>'asset_id';
  ELSIF kind = 'site_sources' THEN
    SELECT project_id INTO project_key FROM sites WHERE id=source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'site_navigation' THEN
    SELECT project_id INTO project_key FROM sites WHERE id=source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'site_theme' THEN
    SELECT project_id INTO project_key FROM sites WHERE id=source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'api_definition_revision' THEN
    SELECT project_id INTO project_key FROM api_definitions WHERE id=source->>'api_definition_id';
    target_key := source->>'api_definition_id';
  END IF;
  IF project_key IS NULL OR target_key IS NULL THEN RAISE EXCEPTION 'missing Core change identity'; END IF;
  target := jsonb_build_object('kind',kind,'id',target_key);
  IF source ? 'locale' THEN target := target || jsonb_build_object('locale',source->'locale'); END IF;
  IF source ? 'user_id' THEN target := target || jsonb_build_object('subjectId',source->'user_id'); END IF;
  IF source ? 'team_id' THEN target := target || jsonb_build_object('subjectId',source->'team_id'); END IF;
  IF kind = 'collection_membership' THEN target := target || jsonb_build_object('relatedId',source->'collection_id'); END IF;
  IF kind = 'editorial_decision' THEN target := target || jsonb_build_object('relatedId',source->'id'); END IF;
  IF source ? 'metadata_version' THEN versions := versions || jsonb_build_object('metadataVersion',source->'metadata_version'); END IF;
  IF source ? 'editorial_version' THEN versions := versions || jsonb_build_object('editorialVersion',source->'editorial_version'); END IF;
  IF source ? 'approved_revision' THEN versions := versions || jsonb_build_object('approvedRevision',source->'approved_revision'); END IF;
  IF source ? 'review_revision' THEN versions := versions || jsonb_build_object('reviewRevision',source->'review_revision'); END IF;
  IF source ? 'revision_no' THEN versions := versions || jsonb_build_object('revision',source->'revision_no'); END IF;
  IF source ? 'sequence_no' THEN versions := versions || jsonb_build_object('sequence',source->'sequence_no'); END IF;
  IF source ? 'source_working_copy_version' THEN versions := versions || jsonb_build_object('sourceWorkingCopyVersion',source->'source_working_copy_version'); END IF;
  IF kind IN ('document_working_copy','snippet_working_copy') THEN versions := versions || jsonb_build_object('workingCopyVersion',source->'version'); END IF;
  IF kind = 'asset_version' THEN versions := versions || jsonb_build_object('assetVersion',source->'version'); END IF;
  envelope := jsonb_build_object('id',event_key,'eventType','core.change.v1','schemaVersion',1,
    'projectId',project_key,'actorId',actor,'mutationId',mutation,'operation',operation_name,
    'occurredAt',to_char(happened AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'change',change_name,'target',target,'versions',versions);
  INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at)
    VALUES(event_key,project_key,'core.change.v1',target_key,envelope,happened);
  INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
    VALUES(event_key,project_key,actor,operation_name,mutation,happened);
  RETURN NULL;
END $$;
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON project_team_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('project_membership');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON space_team_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('space_grant');
