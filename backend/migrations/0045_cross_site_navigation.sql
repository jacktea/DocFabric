-- P3-T018: managed cross-site Reader navigation runtime.
--
-- A Site may be registered under one or more verified HTTPS entrypoints
-- (host + managed prefix). Only the registered entrypoint can establish the
-- source or target Site of a navigation request; canonicalUrl and any
-- client-supplied host/path are never routing authority. Old domains are
-- revoked in place: the unique (host, base_path) key keeps a revoked domain
-- from being reassigned to another Site.
CREATE TABLE site_entrypoints (
  id core_id PRIMARY KEY,
  site_id core_id NOT NULL REFERENCES sites(id),
  host text NOT NULL CHECK (
    host = lower(host)
    AND length(host) BETWEEN 1 AND 255
    AND host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$'
    AND host !~ '\.\.'
  ),
  base_path text NOT NULL DEFAULT '' CHECK (
    base_path = '' OR base_path ~ '^/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$'
  ),
  renderer_url text NOT NULL CHECK (
    renderer_url ~ '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$'
  ),
  priority integer NOT NULL DEFAULT 0,
  verified boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','revoked')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_at timestamptz,
  revoked_at timestamptz,
  metadata_version core_token NOT NULL,
  UNIQUE (host, base_path),
  CHECK (verified = (verified_at IS NOT NULL)),
  CHECK ((state = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX site_entrypoints_lookup ON site_entrypoints(host, priority DESC, id);
CREATE INDEX site_entrypoints_site ON site_entrypoints(site_id) WHERE state = 'active' AND verified;

-- Entry identity and Site ownership are immutable. Renaming a row would let a
-- previously revoked host be reused, so a domain change is a new row and the
-- old row is revoked only.
CREATE FUNCTION core_site_entrypoint_identity() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Site entrypoints are retained; revoke instead';
  END IF;
  IF ROW(NEW.id, NEW.site_id, NEW.host, NEW.base_path, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.site_id, OLD.host, OLD.base_path, OLD.created_at) THEN
    RAISE EXCEPTION 'Site entrypoint identity is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_entrypoints_identity BEFORE UPDATE OR DELETE ON site_entrypoints
  FOR EACH ROW EXECUTE FUNCTION core_site_entrypoint_identity();

-- The frozen cross-site decisions live beside the immutable Publication but
-- are server-private: candidate bytes never leave the platform, and only the
-- projected Reader bytes plus opaque handles are distributable. `reader` is the
-- exact artifact manifest.json payload (Reader V1 is never wrapped).
CREATE TABLE publication_cross_site_candidates (
  publication_id core_id PRIMARY KEY REFERENCES publications(id),
  site_id core_id NOT NULL REFERENCES sites(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  reader_sha256 text NOT NULL CHECK (reader_sha256 ~ '^[a-f0-9]{64}$'),
  candidate jsonb NOT NULL CHECK (jsonb_typeof(candidate) = 'object'),
  reader bytea NOT NULL CHECK (length(reader) > 0),
  text_only_count integer NOT NULL CHECK (text_only_count >= 0),
  handles jsonb NOT NULL CHECK (jsonb_typeof(handles) = 'array'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (publication_id, site_id, project_id)
);
CREATE TRIGGER publication_cross_site_candidates_immutable
  BEFORE UPDATE OR DELETE ON publication_cross_site_candidates
  FOR EACH ROW EXECUTE FUNCTION core_publication_snapshot_immutable();

-- A handoff is a short-lived, single-use record minted by the source entry and
-- redeemed at the target entry. The raw ticket is never stored: only its
-- SHA-256 digest. No credential, cookie, return URL, title or content route is
-- part of the record.
CREATE TABLE cross_site_handoffs (
  ticket_digest text PRIMARY KEY CHECK (ticket_digest ~ '^[a-f0-9]{64}$'),
  project_id core_id NOT NULL REFERENCES projects(id),
  source_site_id core_id NOT NULL REFERENCES sites(id),
  source_publication_id core_id NOT NULL REFERENCES publications(id),
  source_mode text NOT NULL CHECK (source_mode IN ('public','restricted')),
  source_handle text NOT NULL CHECK (source_handle ~ '^[a-f0-9]{64}$'),
  source_user_id core_id REFERENCES users(id),
  source_authorization_ref text CHECK (
    source_authorization_ref IS NULL OR source_authorization_ref ~ '^[a-f0-9]{64}$'
  ),
  source_authorization_method text CHECK (
    source_authorization_method IS NULL OR source_authorization_method IN ('bearer','session')
  ),
  target_site_id core_id NOT NULL REFERENCES sites(id),
  target_entrypoint_id core_id NOT NULL REFERENCES site_entrypoints(id),
  target_document_id core_id NOT NULL,
  target_block_id core_id,
  target_request_locale core_locale NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '60 seconds'),
  CHECK ((source_mode = 'restricted') = (source_user_id IS NOT NULL)),
  CHECK ((source_mode = 'restricted') = (source_authorization_ref IS NOT NULL)),
  CHECK ((source_mode = 'restricted') = (source_authorization_method IS NOT NULL))
);
CREATE INDEX cross_site_handoffs_expiry ON cross_site_handoffs(expires_at);
