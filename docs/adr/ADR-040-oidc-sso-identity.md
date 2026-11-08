# ADR-040 — Organization OIDC identity, explicit account binding and browser sessions

- Status: Accepted
- Date: 2026-11-08
- Issue: P7-T003
- Contract: OpenAPI 0.42.0 (additive)
- Data: forward `0036_oidc_identity.sql` (4 tables, 95 → 99)

## Context

Before P7-T003 the Core had only two identity facts: `users` /
`organization_memberships` and hashed bearer credentials created by the
trusted `identity-bootstrap` CLI. Organizations could not connect an existing
corporate identity provider, browsers had no revocable session, and the admin
web had no login or logout entry. Phase 7 needs an identity entry point for
later private sites and joint acceptance, without inventing a second
authorization model.

P7-T001 already fixed the authorization sources: Organization roles, direct
Project/Space/Document grants, Team inheritance and the four default roles.
OIDC must authenticate a principal only; it must never become an ACL, create
Project grants, or make Organization membership equivalent to Project access.

## Decision

### 1. One OIDC provider per Organization, configured by Organization administrators

`organization_identity_providers` stores `issuer`, `client_id`,
`client_secret_encrypted`, `callback_url`, `allowed_return_urls`, `enabled`
and a `metadata_version` used for the ETag. The Organization is the boundary:
the provider row is unique per Organization and every management operation
checks `organization_memberships` (non-members are masked as 404, members
without the administrator role get 403).

`callback_url` is the exact `redirect_uri` sent to the provider. It is
configuration, not derived from the request `Host` header, so a spoofed Host
cannot redirect the authorization code elsewhere. `allowed_return_urls` is a
separate, explicit list of browser destinations; `returnTo` is accepted only
when it is byte-for-byte equal to one entry. No prefix, case-insensitive or
normalization comparison is used.

### 2. Client secret is write-only and encrypted at rest

`client_secret_encrypted` is AES-256-GCM with a key from
`DOCFABRIC_OIDC_SECRET_KEY` (32 bytes, base64url or hex). The envelope is
`v1.<nonce>.<ciphertext>`; the plaintext exists only inside one request or one
token exchange. No response schema contains the secret; reads expose
`hasClientSecret` only. Creating and updating accept the secret, updates may
omit it to keep the stored value. The server refuses to start without the key
so a deployment cannot silently fall back to plaintext or an ephemeral key.

### 3. Login is state + nonce + PKCE, and the state row is single-use

`startOidcLogin` (public) loads the enabled provider, validates `returnTo`
against the exact allowlist, generates `state`, `nonce` and a PKCE verifier
(S256), and persists only their hashes plus the encrypted verifier in
`oidc_login_states` (short TTL). It returns a 303 to the provider's
`authorization_endpoint` discovered from the configured `issuer`.

`completeOidcLogin` atomically consumes the state row
(`consumed_at IS NULL`), exchanges the code at the discovered token endpoint
with `client_secret_basic` and the PKCE verifier, then verifies the ID Token:
RS256 only (rejecting `none`, `HS*` and algorithm confusion), `iss`, `aud`,
`exp`/`iat` with a small clock skew, and the `nonce` hash. JWKS is fetched
from the discovered `jwks_uri` with a bounded timeout and response size.

### 4. Explicit binding, no JIT

`identity_provider_accounts` maps `(provider, subject)` to an existing
`user_id`. Binding is an explicit administrator action; the target user must
already be a member of the same Organization (422 otherwise) and a subject may
map to only one user per provider (409 `SUBJECT_ALREADY_LINKED`). A successful
login requires both a binding and current Organization membership:

- no binding → 403 `ACCOUNT_NOT_LINKED`
- binding but no current membership → 403 `ORGANIZATION_ACCESS_DENIED`

No user, membership, Team, Project, Space or Document grant is created by any
login path. Removing the Organization membership revokes the sessions through
the composite foreign key but keeps the explicit binding; the next login then
fails as `ORGANIZATION_ACCESS_DENIED`, so re-adding the membership restores
access without re-binding. Removing the binding makes the next login fail as
`ACCOUNT_NOT_LINKED`.

### 5. Browser sessions are revocable and do not replace bearer credentials

`auth_sessions` stores `sha256(token)` only, scoped to Organization and user,
with absolute expiry (`DOCFABRIC_SESSION_TTL`, default 8h). The cookie
`docfabric_session` is `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure`
unless explicitly disabled for loopback development.

The Project transport accepts either a single well-formed bearer credential
or this cookie. If an `Authorization` header is present but malformed, the
request fails closed (401) and never falls back to the cookie. Every existing
permission query still runs against `user_id`; the cookie is authentication,
not authorization. Logout revokes the session row and clears the cookie.
Removing the Organization membership invalidates sessions through the
composite foreign key.

### 6. Errors are explicit but do not leak identity data

Login failures have stable problem codes (`OIDC_STATE_INVALID`,
`OIDC_TOKEN_INVALID`, `ACCOUNT_NOT_LINKED`, `ORGANIZATION_ACCESS_DENIED`,
`REDIRECT_URI_NOT_ALLOWED`, `IDENTITY_PROVIDER_DISABLED`). They never echo the
subject, token, secret, state or provider response body. Configuration
conflicts use `IDENTITY_PROVIDER_EXISTS`, `IDENTITY_PROVIDER_HAS_ACCOUNTS`,
`SUBJECT_ALREADY_LINKED`. Errors carry the existing `traceId` and
`Cache-Control: no-store`.

## Consequences

- Organizations can authenticate existing members through their IdP while the
  P7-T001 role/inheritance model remains the only authorization source.
- Operators must configure the encryption key and register the exact callback
  URL and return URLs with the IdP. Misconfiguration fails closed.
- Deleting a provider with linked accounts is refused; operators unbind first.
  This avoids silently discarding identity mappings and sessions.
- No SCIM, JIT provisioning, group-to-role mapping, billing, email invitation
  or automatic Project access exists in this scope.
- Admin web shows provider configuration, account binding, session status,
  login and logout. It never renders the secret after submission.
- Future provider metadata refresh, multiple providers per Organization,
  group mapping or SAML would need a new ADR and must not weaken the explicit
  binding and exact-return-URL rules.

## Alternatives Considered

- **JIT user/creation on first login**: rejected; it would bypass explicit
  Organization membership and the trust boundary of `identity-bootstrap`.
- **Store the client secret in plaintext or return it on read**: rejected;
  a read API would expose the secret to every administrator session and logs.
- **Derive `redirect_uri`/`returnTo` from the request Host**: rejected; open
  redirect and Host-header spoofing.
- **Issue a bearer credential instead of a cookie session**: rejected for the
  browser; cookies are revocable, HttpOnly and naturally cleared on logout.
- **Reuse `identity_credentials` for sessions**: rejected; mixing long-lived
  operator credentials with browser sessions hides expiry and revocation.
- **Ephemeral encryption key when the environment variable is missing**:
  rejected; provider configuration would silently become undecryptable after
  a restart.

## Follow-ups

- P7-T004/P7-T006 consume the session only as authentication for private
  runtime and joint acceptance; no new ACL is introduced here.
- Multi-provider, group-to-role mapping, SCIM and JIT remain out of scope and
  require separate decisions.
- IdP metadata and signing-key rotation are handled by fetching discovery/JWKS
  per flow; caching can be added later without changing the contract.
