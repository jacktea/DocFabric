-- P1-T010: preserve all previous migrations and existing identities/grants.
ALTER TABLE spaces ADD COLUMN permission_mode text NOT NULL DEFAULT 'inherit'
  CHECK (permission_mode IN ('inherit','restricted'));
ALTER TABLE documents ADD COLUMN permission_mode text NOT NULL DEFAULT 'inherit'
  CHECK (permission_mode IN ('inherit','custom'));

CREATE FUNCTION core_scope_permissions_generation() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE
  scope_id text;
  org_id text;
/* PL/pgSQL function body; transaction control belongs to the runner. */ BEGIN
  IF TG_TABLE_NAME = 'space_role_grants' THEN
    IF TG_OP = 'DELETE' THEN scope_id := OLD.space_id; ELSE scope_id := NEW.space_id; END IF;
    SELECT p.organization_id INTO org_id FROM spaces s JOIN projects p ON p.id=s.project_id WHERE s.id=scope_id;
  ELSIF TG_TABLE_NAME = 'document_role_grants' THEN
    IF TG_OP = 'DELETE' THEN scope_id := OLD.document_id; ELSE scope_id := NEW.document_id; END IF;
    SELECT p.organization_id INTO org_id FROM documents d JOIN projects p ON p.id=d.project_id WHERE d.id=scope_id;
  ELSE
    SELECT organization_id INTO org_id FROM projects WHERE id=NEW.project_id;
  END IF;
  UPDATE organizations SET permission_generation=permission_generation+1 WHERE id=org_id;
  RETURN NULL;
END $$;
CREATE TRIGGER space_grants_generation AFTER INSERT OR UPDATE OR DELETE ON space_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_scope_permissions_generation();
CREATE TRIGGER document_grants_generation AFTER INSERT OR UPDATE OR DELETE ON document_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_scope_permissions_generation();
CREATE TRIGGER space_mode_generation AFTER UPDATE OF permission_mode ON spaces
  FOR EACH ROW EXECUTE FUNCTION core_scope_permissions_generation();
CREATE TRIGGER document_mode_generation AFTER UPDATE OF permission_mode ON documents
  FOR EACH ROW EXECUTE FUNCTION core_scope_permissions_generation();

-- Moving an ACL input to another scope bypasses the old generation and is forbidden.
CREATE FUNCTION core_permission_scope_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF to_jsonb(NEW)->'id' IS DISTINCT FROM to_jsonb(OLD)->'id'
    OR to_jsonb(NEW)->'project_id' IS DISTINCT FROM to_jsonb(OLD)->'project_id'
    OR to_jsonb(NEW)->'space_id' IS DISTINCT FROM to_jsonb(OLD)->'space_id'
    OR to_jsonb(NEW)->'document_id' IS DISTINCT FROM to_jsonb(OLD)->'document_id'
    OR to_jsonb(NEW)->'user_id' IS DISTINCT FROM to_jsonb(OLD)->'user_id' THEN
    RAISE EXCEPTION 'Permission scope immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER space_grants_scope BEFORE UPDATE ON space_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_permission_scope_immutable();
CREATE TRIGGER document_grants_scope BEFORE UPDATE ON document_role_grants
  FOR EACH ROW EXECUTE FUNCTION core_permission_scope_immutable();
CREATE TRIGGER space_scope BEFORE UPDATE ON spaces
  FOR EACH ROW EXECUTE FUNCTION core_permission_scope_immutable();
CREATE TRIGGER document_scope BEFORE UPDATE ON documents
  FOR EACH ROW EXECUTE FUNCTION core_permission_scope_immutable();

CREATE FUNCTION core_last_project_administrator() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE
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
      AND NOT EXISTS(SELECT 1 FROM project_memberships m JOIN organization_memberships o
        ON o.user_id=m.user_id AND o.organization_id=organization_key
        WHERE m.project_id=OLD.project_id AND m.role='administrator' AND m.user_id<>OLD.user_id) THEN
      RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
    END IF;
  ELSE
    IF TG_OP='UPDATE' THEN
      IF NEW.organization_id<>OLD.organization_id OR NEW.user_id<>OLD.user_id THEN
        RAISE EXCEPTION 'Permission scope immutable' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    FOR project_key IN SELECT p.id FROM projects p JOIN project_memberships m ON m.project_id=p.id
      WHERE p.organization_id=OLD.organization_id AND m.user_id=OLD.user_id AND m.role='administrator' ORDER BY p.id LOOP
      PERFORM 1 FROM projects WHERE id=project_key FOR UPDATE;
      IF NOT EXISTS(SELECT 1 FROM project_memberships m JOIN organization_memberships o
        ON o.user_id=m.user_id AND o.organization_id=OLD.organization_id
        WHERE m.project_id=project_key AND m.role='administrator' AND m.user_id<>OLD.user_id) THEN
        RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER project_administrator_guard BEFORE UPDATE OR DELETE ON project_memberships
  FOR EACH ROW EXECUTE FUNCTION core_last_project_administrator();
CREATE TRIGGER organization_administrator_guard BEFORE UPDATE OR DELETE ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION core_last_project_administrator();
