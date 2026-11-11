-- P7-T008/P7-T009: local email/password accounts, Organization-scoped browser
-- sessions and Organization-scoped API tokens (ADR-043). Password hashes are
-- Argon2id PHC strings; the Core stores only the one-way hash. Browser and
-- API credentials remain separate rows and separate authentication paths.

-- ---------------------------------------------------------------------------
-- Global account identity. Existing operator/bootstrap users keep NULL email
-- and password and therefore cannot use password login until an administrator
-- supplies both (or the trusted CLI recovery path runs).
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN email text;
ALTER TABLE users ADD COLUMN password_hash text;
ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN status text NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE users ADD CONSTRAINT users_email_normalized_check CHECK (
  email IS NULL OR (
    email = lower(btrim(email))
    AND length(email) BETWEEN 3 AND 320
    AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  )
);
ALTER TABLE users ADD CONSTRAINT users_password_hash_format_check CHECK (
  password_hash IS NULL OR
  password_hash ~ '^\$argon2id\$v=19\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$'
);
ALTER TABLE users ADD CONSTRAINT users_status_check
  CHECK (status IN ('active', 'disabled'));
CREATE UNIQUE INDEX users_email_unique ON users (email) WHERE email IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Sessions become authentication-method aware. OIDC sessions keep the
-- provider composite FK; password sessions have no provider. The existing
-- composite FK is MATCH SIMPLE, so a NULL provider_id disables that check
-- while the Organization membership FK still cascades.
-- ---------------------------------------------------------------------------
ALTER TABLE auth_sessions ALTER COLUMN provider_id DROP NOT NULL;
ALTER TABLE auth_sessions ADD COLUMN auth_method text NOT NULL DEFAULT 'oidc';
ALTER TABLE auth_sessions ADD CONSTRAINT auth_sessions_method_check
  CHECK (auth_method IN ('oidc', 'password'));
ALTER TABLE auth_sessions ADD CONSTRAINT auth_sessions_provider_method_check CHECK (
  (auth_method = 'oidc' AND provider_id IS NOT NULL) OR
  (auth_method = 'password' AND provider_id IS NULL)
);

-- ---------------------------------------------------------------------------
-- Multi-Organization password login: a short-lived, single-use selection token
-- is issued after credentials are verified. Only its SHA-256 hash is stored.
-- No cookie is issued until the user selects an Organization and this row is
-- consumed atomically.
-- ---------------------------------------------------------------------------
CREATE TABLE auth_login_selections (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id core_id NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX auth_login_selections_expiry ON auth_login_selections(expires_at);

-- ---------------------------------------------------------------------------
-- Password-login throttle keyed by normalized-email hash. Five failures in
-- fifteen minutes lock the account login for fifteen minutes. Successful
-- login clears the row. The raw email is never stored here.
-- ---------------------------------------------------------------------------
CREATE TABLE auth_login_throttles (
  email_hash text PRIMARY KEY CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  failed_count integer NOT NULL CHECK (failed_count >= 0),
  window_started_at timestamptz NOT NULL,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_login_throttles_window ON auth_login_throttles(window_started_at);

-- ---------------------------------------------------------------------------
-- API tokens reuse the existing identity_credentials authentication path.
-- Trusted CLI/bootstrap rows keep organization_id/name/token_prefix/created_by
-- NULL (global operator credentials). Console-issued tokens always carry the
-- issuing Organization and are scope-checked by the Core.
-- ---------------------------------------------------------------------------
ALTER TABLE identity_credentials ADD COLUMN id core_id;
UPDATE identity_credentials
  SET id = 'tok_' || substr(token_hash, 1, 32)
  WHERE id IS NULL;
ALTER TABLE identity_credentials ALTER COLUMN id SET NOT NULL;
CREATE UNIQUE INDEX identity_credentials_id_unique ON identity_credentials (id);

ALTER TABLE identity_credentials ADD COLUMN organization_id core_id
  REFERENCES organizations(id);
ALTER TABLE identity_credentials ADD COLUMN name text;
ALTER TABLE identity_credentials ADD COLUMN token_prefix text;
ALTER TABLE identity_credentials ADD COLUMN created_by core_id
  REFERENCES users(id);

ALTER TABLE identity_credentials ADD CONSTRAINT identity_credentials_org_metadata_check CHECK (
  (organization_id IS NULL AND name IS NULL AND token_prefix IS NULL AND created_by IS NULL)
  OR
  (organization_id IS NOT NULL AND name IS NOT NULL AND token_prefix IS NOT NULL AND created_by IS NOT NULL)
);
ALTER TABLE identity_credentials ADD CONSTRAINT identity_credentials_name_check
  CHECK (name IS NULL OR length(btrim(name)) BETWEEN 1 AND 120);
ALTER TABLE identity_credentials ADD CONSTRAINT identity_credentials_prefix_check
  CHECK (token_prefix IS NULL OR token_prefix ~ '^[A-Za-z0-9_-]{6,16}$');
CREATE INDEX identity_credentials_org
  ON identity_credentials (organization_id, id)
  WHERE organization_id IS NOT NULL;

-- Keep trusted bootstrap/test inserts that predate P7-T009 compatible: the
-- stable token id is derived from the unique token hash when the caller does
-- not supply one. Console-issued tokens always supply an explicit id.
CREATE FUNCTION core_identity_credential_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.id IS NULL THEN
    NEW.id := 'tok_' || substr(NEW.token_hash, 1, 32);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER identity_credentials_id
  BEFORE INSERT ON identity_credentials
  FOR EACH ROW EXECUTE FUNCTION core_identity_credential_id();
