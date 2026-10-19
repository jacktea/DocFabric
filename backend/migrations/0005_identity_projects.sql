-- P1-T001: additive identity, explicit organization membership and durable HTTP state.
ALTER TABLE organizations ADD COLUMN permission_generation bigint NOT NULL DEFAULT 1;
CREATE TABLE organization_memberships (
  organization_id core_id NOT NULL REFERENCES organizations(id),
  user_id core_id NOT NULL REFERENCES users(id),
  role core_role NOT NULL,
  PRIMARY KEY (organization_id, user_id)
);
CREATE TABLE identity_credentials (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id core_id NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE project_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  project_id core_id NOT NULL REFERENCES projects(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, request_key)
);
CREATE TABLE project_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  organization_id core_id NOT NULL REFERENCES organizations(id),
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX project_list_snapshots_expiry ON project_list_snapshots(expires_at);
CREATE INDEX project_create_requests_expiry ON project_create_requests(completed_at);

-- Every actual ACL input mutation advances generation, including revoke then regrant.
CREATE FUNCTION advance_organization_permissions() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_TABLE_NAME = 'organization_memberships' THEN
    IF TG_OP <> 'INSERT' THEN
      UPDATE organizations SET permission_generation=permission_generation+1 WHERE id=OLD.organization_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      UPDATE organizations SET permission_generation=permission_generation+1 WHERE id=NEW.organization_id;
    END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN
      UPDATE organizations SET permission_generation=permission_generation+1
        WHERE id=(SELECT organization_id FROM projects WHERE id=OLD.project_id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
      UPDATE organizations SET permission_generation=permission_generation+1
        WHERE id=(SELECT organization_id FROM projects WHERE id=NEW.project_id);
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER organization_memberships_generation AFTER INSERT OR UPDATE OR DELETE ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION advance_organization_permissions();
CREATE TRIGGER project_memberships_generation AFTER INSERT OR UPDATE OR DELETE ON project_memberships
  FOR EACH ROW EXECUTE FUNCTION advance_organization_permissions();
-- Reparenting would invalidate snapshots and project membership meaning; no such API exists.
CREATE FUNCTION protect_project_organization() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'Project organization is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER projects_organization_immutable BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION protect_project_organization();
