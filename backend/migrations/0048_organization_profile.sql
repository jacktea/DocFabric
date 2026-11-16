-- P7-T010: Organization settings and an Organization-scoped change outbox.
ALTER TABLE organizations
  ADD COLUMN description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  ADD COLUMN metadata_version core_token NOT NULL DEFAULT 'initial';

CREATE TABLE organization_change_outbox (
  id uuid PRIMARY KEY,
  organization_id core_id NOT NULL REFERENCES organizations(id),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at timestamptz NOT NULL
);

CREATE TABLE organization_change_audit (
  event_id uuid PRIMARY KEY REFERENCES organization_change_outbox(id),
  organization_id core_id NOT NULL REFERENCES organizations(id),
  actor_id core_id NOT NULL REFERENCES users(id),
  operation text NOT NULL CHECK (operation = 'organization-profile-update'),
  mutation_id core_token NOT NULL,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX organization_change_audit_scope_time
  ON organization_change_audit(organization_id, occurred_at, event_id);

CREATE FUNCTION core_guard_organization_profile() RETURNS trigger LANGUAGE plpgsql AS $$
/* PL/pgSQL block */ BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name OR NEW.description IS DISTINCT FROM OLD.description THEN
    -- Rotate even for trusted SQL edits. Permission-generation writes leave this token alone.
    NEW.metadata_version := gen_random_uuid()::text;
  ELSE
    NEW.metadata_version := OLD.metadata_version;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER organization_profile_version BEFORE UPDATE ON organizations
  FOR EACH ROW EXECUTE FUNCTION core_guard_organization_profile();

CREATE FUNCTION core_capture_organization_profile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id',true),'');
  operation_name text := nullif(current_setting('docfabric.operation',true),'');
  mutation text := nullif(current_setting('docfabric.mutation_id',true),'');
  event_key uuid := gen_random_uuid();
  happened timestamptz := clock_timestamp();
/* PL/pgSQL block */ BEGIN
  IF actor IS NULL AND operation_name IS NULL AND mutation IS NULL THEN RETURN NULL; END IF;
  IF actor IS NULL OR operation_name IS DISTINCT FROM 'organization-profile-update' OR mutation IS NULL THEN
    RAISE EXCEPTION 'invalid Organization profile change context';
  END IF;

  INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
    VALUES(event_key,NEW.id,jsonb_build_object(
      'id',event_key,'eventType','core.organization-profile.change.v1','schemaVersion',1,
      'organizationId',NEW.id,'actorId',actor,'mutationId',mutation,'operation',operation_name,
      'occurredAt',to_char(happened AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'change','updated','metadataVersion',NEW.metadata_version
    ),happened);
  INSERT INTO organization_change_audit(event_id,organization_id,actor_id,operation,mutation_id,occurred_at)
    VALUES(event_key,NEW.id,actor,operation_name,mutation,happened);
  RETURN NULL;
END $$;

CREATE TRIGGER organization_profile_change AFTER UPDATE ON organizations
  FOR EACH ROW WHEN (OLD.metadata_version IS DISTINCT FROM NEW.metadata_version)
  EXECUTE FUNCTION core_capture_organization_profile();

CREATE FUNCTION core_organization_change_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
/* PL/pgSQL block */ BEGIN
  RAISE EXCEPTION 'Organization change event and audit records are immutable';
END $$;

CREATE TRIGGER organization_change_outbox_immutable BEFORE UPDATE OR DELETE ON organization_change_outbox
  FOR EACH ROW EXECUTE FUNCTION core_organization_change_immutable();
CREATE TRIGGER organization_change_audit_immutable BEFORE UPDATE OR DELETE ON organization_change_audit
  FOR EACH ROW EXECUTE FUNCTION core_organization_change_immutable();
