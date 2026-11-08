-- P7-T003: Organization-scoped OIDC identity provider configuration, explicit
-- account binding to existing Organization members, single-use login states
-- and revocable browser sessions (ADR-040). Login never creates users,
-- memberships or Project grants; Teams and effective permissions stay the only
-- authorization sources.

-- Absolute browser URL accepted by the contract and the database. HTTPS is
-- required outside loopback development, matching the Core transport.
CREATE FUNCTION core_absolute_http_url(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT value ~ '^https://[^[:space:]]+$'
      OR value ~ '^http://(127\.0\.0\.1|localhost)(:[0-9]+)?(/|$)'
$$;

CREATE FUNCTION core_identity_allowed_urls_valid(urls text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT cardinality(urls) BETWEEN 1 AND 20
     AND bool_and(core_absolute_http_url(url))
  FROM unnest(urls) AS url
$$;

CREATE TABLE organization_identity_providers (
  id core_id PRIMARY KEY,
  organization_id core_id NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  issuer text NOT NULL CHECK (length(issuer) BETWEEN 8 AND 2048),
  client_id text NOT NULL CHECK (length(btrim(client_id)) BETWEEN 1 AND 255),
  -- AES-256-GCM envelope: v1.<nonce b64url>.<ciphertext b64url>. Plaintext
  -- never enters the database and is never returned by the API.
  client_secret_encrypted text NOT NULL
    CHECK (client_secret_encrypted ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  callback_url text NOT NULL CHECK (length(callback_url) BETWEEN 8 AND 2048),
  -- Exact browser destinations; the API accepts returnTo only when it equals
  -- one entry byte-for-byte.
  allowed_return_urls text[] NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (core_absolute_http_url(issuer)),
  CHECK (core_absolute_http_url(callback_url)),
  CHECK (core_identity_allowed_urls_valid(allowed_return_urls)),
  -- Composite target for Organization-bound child rows.
  UNIQUE (id, organization_id)
);
CREATE INDEX organization_identity_providers_org
  ON organization_identity_providers(organization_id);

-- Explicit binding only: a provider subject maps to an existing member.
-- Removing that Organization membership removes the binding and its sessions.
CREATE TABLE identity_provider_accounts (
  provider_id core_id NOT NULL,
  organization_id core_id NOT NULL,
  user_id core_id NOT NULL,
  subject text NOT NULL CHECK (length(btrim(subject)) BETWEEN 1 AND 255),
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, user_id),
  UNIQUE (provider_id, subject),
  -- The binding survives membership removal so re-adding the member restores
  -- access without re-binding; login then reports ORGANIZATION_ACCESS_DENIED.
  -- Only the referenced user row must exist (bind is membership-validated by
  -- the API before insert).
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (provider_id, organization_id)
    REFERENCES organization_identity_providers(id, organization_id) ON DELETE CASCADE
);
CREATE INDEX identity_provider_accounts_user
  ON identity_provider_accounts(user_id, organization_id);

-- Short-lived authorization-code state. Only hashes are stored; the PKCE
-- verifier is encrypted with the same server key as the client secret.
CREATE TABLE oidc_login_states (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  organization_id core_id NOT NULL,
  provider_id core_id NOT NULL,
  nonce_hash text NOT NULL CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  pkce_verifier_encrypted text NOT NULL
    CHECK (pkce_verifier_encrypted ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  return_to text NOT NULL CHECK (core_absolute_http_url(return_to)),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at),
  FOREIGN KEY (provider_id, organization_id)
    REFERENCES organization_identity_providers(id, organization_id) ON DELETE CASCADE
);
CREATE INDEX oidc_login_states_expiry ON oidc_login_states(expires_at);

-- Browser sessions store only sha256(token). Absolute expiry plus explicit
-- revocation; membership removal and provider deletion cascade.
CREATE TABLE auth_sessions (
  id core_id PRIMARY KEY,
  organization_id core_id NOT NULL,
  user_id core_id NOT NULL,
  provider_id core_id NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > created_at),
  FOREIGN KEY (organization_id, user_id)
    REFERENCES organization_memberships(organization_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (provider_id, organization_id)
    REFERENCES organization_identity_providers(id, organization_id) ON DELETE CASCADE
);
CREATE INDEX auth_sessions_user ON auth_sessions(user_id, organization_id);
CREATE INDEX auth_sessions_expiry ON auth_sessions(expires_at);
