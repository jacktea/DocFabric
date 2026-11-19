# ADR-043 — Local accounts, console sessions and organization API tokens

- Status: Accepted
- Date: 2026-11-09
- Issues: P7-T008, P7-T009
- Contract: OpenAPI 0.47.0 (additive)
- Data: forward `0037_local_accounts.sql` (99 → 101 tables)

## Context

ADR-009 introduced trusted operator bearer credentials as the only initial identity. ADR-040 added
Organization-scoped OIDC login, explicit account binding and a revocable browser session cookie, and
the Core transport already accepts that cookie alongside bearer credentials for ordinary project
operations. The admin web nevertheless never adopted the session: every view still asks an operator
to type the API base URL, a bearer token and an Organization ID, and keeps the credential in page
memory. Users can only be created by `identity-bootstrap`; `users` has no email or password, there is
no organization listing operation, and there is no HTTP way to create, disable, reset or enumerate
accounts or to issue tokens for third-party integrations.

The resulting console is not a normal web application: the token is long-lived, cannot be refreshed,
is lost on reload, is re-entered per feature, and gives third-party API access to the person operating
the console. The Core API bearer model itself is appropriate for third-party integrations; it is the
console that must use a browser session.

## Decision

### 1. Accounts are global; Organization admission stays explicit

`users` gains `email` (stored lowercase, unique when present), `password_hash`, `status`
(active/disabled), `must_change_password` and `updated_at`. A user is a global identity; Organization
membership remains the admission boundary and never becomes a Project role. Local passwords are
optional per user: OIDC-only users keep `password_hash = NULL` and continue to log in through their
Organization's provider.

Passwords are stored as Argon2id PHC strings (`$argon2id$v=19$m=...,t=...,p=...$salt$hash`) using a
pinned parameter set. Verification caps the stored `m`, `t` and `p` values so a tampered row cannot
turn login into an unbounded CPU/memory request. Password length is 12–256 characters; the password
must not equal the account email or display name. There are no composition rules. A valid but
unknown email, a user without a password and a wrong password all perform a dummy Argon2id verify and
return the same 401 body, so the endpoint does not enumerate accounts.

### 2. Password login selects an Organization, then issues an Organization-scoped session

`POST /auth/login` verifies global email/password credentials. If the user belongs to exactly one
Organization (or the request names a valid `organizationId`), the response creates an
`auth_sessions` row and sets `docfabric_session`. If the user belongs to several Organizations and
did not name one, the response returns a short-lived, single-use `selectionToken` plus the
Organizations the user may choose; no cookie is issued until `POST /auth/login/organization`
consumes that token. Selection tokens are stored only as SHA-256 hashes, expire after five minutes
and are consumed atomically.

`auth_sessions` stays Organization-scoped. `provider_id` becomes nullable; `auth_method` records
`oidc` or `password` and a CHECK keeps the two facts consistent. Switching Organization through
`POST /auth/session/organization` is a password-session operation: it verifies current membership,
revokes the old session and issues a fresh token for the target Organization. An OIDC session is
bound to the provider and Organization that authenticated it and must re-authenticate through the
target Organization's provider; it cannot be switched in place.

### 3. Every credential carries an Organization scope

The shared authentication resolver returns the user, display name, email, status,
`must_change_password`, the authentication method, the session id and an optional Organization scope:

- a browser session is scoped to its `auth_sessions.organization_id`;
- a console-issued API token is scoped to its `identity_credentials.organization_id`;
- a trusted `identity-bootstrap` bearer credential has no scope and retains the operator's global
  reach.

`organization()` and `loadProject()` enforce the scope, and the public reader and admin search paths
reuse the same resolver. A credential from Organization A that targets Organization B is answered
exactly like an absent or invisible target (404 for authenticated operations, generic 403/404 for
restricted readers) and never reveals the other Organization. `GET /auth/organizations` is the one
user-facing exception: it lists the user's own memberships and roles so the console can offer a
switcher, without granting access to any of them.

A password session with `must_change_password` is limited to session, logout, organization listing,
organization switching and password change. Every other operation returns 403
`PASSWORD_CHANGE_REQUIRED` until the password is changed. OIDC sessions are not gated: the IdP, not a
local temporary password, authenticated them.

### 4. Organization administrators manage accounts within a safe boundary

Organization administrators may create a local account while admitting it: `POST
/organizations/{organizationId}/members` accepts either an existing `userId` or a new
`email`/`displayName`/`initialPassword` triple, creating the user and membership atomically. The
initial password is supplied or generated by the administrator and shown once; the server does not
return it. There is no email invitation, no email verification and no JIT provisioning.

Profile edits (email/display name), account disable and password reset are allowed only when the
target user's only Organization membership is the requesting Organization. If the user belongs to
another Organization, the operation returns 409 `USER_HAS_OTHER_ORGANIZATIONS`; an Organization
administrator must not be able to take over an account that also reaches another Organization.
Multi-Organization users change their own password through `POST /auth/password` (current password
required) or a trusted operator recovery command. Administrators cannot disable themselves and cannot
use the reset endpoint on themselves; self-service password change is the supported path.

A reset sets `must_change_password`, revokes every session of the target user and returns the
generated temporary password once. Disabling a user revokes sessions and credentials and blocks
future login with the same generic 401. Re-enabling does not restore revoked sessions or tokens.

### 5. API tokens are Organization-scoped user tokens

`identity_credentials` gains a stable `id`, optional `organization_id`, `name`, `token_prefix` and
`created_by`. A token created through `POST /organizations/{organizationId}/api-tokens` must name a
current member of that Organization, a label and an expiry (1–365 days). The raw token is returned
once; only its SHA-256 hash and a short prefix are stored. Listing and revocation require the
Organization administrator role, and revocation only affects tokens issued by that Organization.

The token inherits the member's current roles inside the issuing Organization and no access outside
it. Revoking the member's admission or disabling the account invalidates the token. Tokens are not
independent service accounts and carry no scopes; least-privilege issuance is the administrator's
responsibility until a service-account model is decided.

### 6. Cookie authentication has explicit CSRF and brute-force defenses

The session cookie keeps ADR-040's flags (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` outside
loopback). Cookie-authenticated unsafe requests and the anonymous login endpoints additionally
reject `Sec-Fetch-Site: cross-site` and, when configured, require `Origin` to match
`DOCFABRIC_CONSOLE_ORIGINS`; loopback origins are allowed for local development. This covers login
CSRF and same-site-subdomain scenarios that `SameSite=Lax` alone does not.

Failed password logins are throttled per normalized email hash: five failures in fifteen minutes
lock the account's login for fifteen minutes and return 429 with `Retry-After`. Successful login
clears the counter. The throttle rows are stored in `auth_login_throttles` and committed through the
same identity transaction that records the failure. Network-level limits for unknown emails remain
the reverse proxy's responsibility; the dummy Argon2id verify still equalizes account-existence
timing.

### 7. The console uses the session; the Core API keeps bearer credentials for integrations

The admin web bootstraps `GET /auth/session`, shows a login page when anonymous, selects an
Organization from `GET /auth/organizations`, and sends every request with `credentials: "include"`
to the same-origin `/api/v1`. It no longer accepts an API base URL, a bearer token or an
Organization ID. Logout revokes the session and clears the cookie. A global 401 returns the console
to the login page. The OIDC provider configuration page remains the administrator surface for
enabling SSO; the login page owns the actual "enterprise SSO" entry.

Third-party integrations continue to use `Authorization: Bearer <token>`. Bearer and cookie are
alternatives; a present but malformed `Authorization` header fails closed and never falls back to the
cookie (ADR-040, unchanged).

## Consequences

- Operators bootstrap the first Organization administrator with `identity-bootstrap --email ...`; the
  CLI prints a generated initial password once and the first browser login forces a change. The CLI
  keeps printing a bearer credential for trusted automation and break-glass use.
- Existing users without email/password cannot log in with a password until an administrator adds an
  email and resets the password (single-Organization users), or a trusted operator sets them.
- The contract now truthfully declares `cookieAuth` as an alternative on authenticated operations;
  generated clients are unchanged but the security relationship is visible.
- Organization-scoped sessions and tokens close a latent cross-Organization reach that existed when
  the resolver used only `user_id`. Existing OIDC sessions remain valid for their own Organization.
- No email infrastructure exists: there is no invitation mail, password reset mail, email
  verification or self-service account creation. Initial and temporary passwords must be delivered
  through a trusted channel.
- Multi-Organization users cannot have their profile, status or password administered by one
  Organization administrator; this is deliberate to prevent cross-Organization account takeover.
- API tokens are user-bound. A dedicated service-account, scope and rotation model remains future
  work; issuing a token for a highly privileged member grants that privilege to the integration.

## Alternatives Considered

- **Keep the manual bearer connection for the console**: rejected; long-lived operator credentials in
  browser memory are not a login, do not expire with the session, cannot be revoked per browser and
  repeatedly expose third-party API credentials to console users.
- **OIDC-only login**: rejected; it requires every Organization to configure an IdP before the console
  can be used and leaves no local bootstrap/recovery path.
- **Organization-ID login form instead of global account + selection**: rejected as the default; it
  forces users to remember an internal identifier and makes multi-Organization membership awkward.
- **JIT provisioning or email invitation**: rejected; it would bypass explicit Organization admission
  and the security boundary in ADR-040.
- **Store passwords with a reversible secret or reuse the OIDC secret key**: rejected; password
  storage needs a one-way memory-hard KDF, not AES-GCM.
- **Session without Organization scope**: rejected; it lets a session minted for one Organization read
  another Organization the user happens to belong to.
- **Global account disable by any Organization administrator**: rejected; cross-Organization
  interference. Single-Organization targets only, otherwise remove the membership.
- **Separate `api_tokens` table**: rejected for this increment; the existing credential table already
  stores only hashes and is the single authentication path. Metadata columns are additive and keep
  bootstrap credentials distinguishable.

## Follow-ups

- Email-domain discovery for the SSO entry (avoid typing an Organization ID) needs a public discovery
  contract and anti-enumeration review.
- Service accounts, scopes, token rotation and last-used reporting are out of scope.
- Email verification, invitation mail, self-service password reset and MFA require mail/identity
  infrastructure and a new ADR.
- Session idle timeout, device listing, remember-me and per-session revocation UI are future work.
- SCIM, group-to-role mapping, JIT and multiple providers per Organization remain out of scope per
  ADR-040.

## Amendment 2026-11-19 — globally unique usernames and eight-character passwords

Users asked for a shorter login identifier than an email address and for a lower password floor.
This amendment supersedes only the password-length sentence in section 1 and adds the username
identifier; the account, Organization-scope, session, throttle and administration boundaries above
remain unchanged.

`users.username` is an optional, globally unique, lowercase login identifier of 3–32 characters
(`[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]`). It is independent of the generated `users.id` and of the
optional email. Existing users with an email are backfilled from the email local part, with `-2`,
`-3`, … suffixes on collision; users without an email remain `NULL` until an administrator assigns
one. New local accounts accept an explicit username or derive one from the email local part.
Organization administrators may change it under the same "target belongs only to this Organization"
boundary as email, status and password. A duplicate explicit username returns 409
`USERNAME_EXISTS`; a derived name is suffixed automatically.

`POST /auth/login` accepts exactly one of `username` or `email` plus the password. Sending both or
neither is invalid. Login throttling is keyed by the resolved account identity rather than by the
submitted identifier, so alternating between username and email shares one lockout bucket; unknown
identifiers and password-less (OIDC-only) accounts still perform the dummy Argon2id verification and
return the uniform 401 without creating a throttle row.

The password policy is now 8–256 bytes, no NUL, and not equal (case-insensitively) to the account
email, display name or username. There are still no composition rules. The admin console shows a
non-blocking weak/medium/strong hint and recommends mixing letters, digits and symbols, but never
blocks submission on composition. Argon2id parameters, the generated temporary password, session
rotation and revocation semantics are unchanged.

Contract: OpenAPI 0.70.0 (additive request/response fields, `username` added and `email` no longer
required on `PasswordLoginRequest`, password `minLength` 8); data: forward
`0051_user_usernames.sql` (still 127 tables). The Organization member ETag now covers `username`, so
ETags minted before the upgrade no longer match and clients re-read the roster. No email
infrastructure, invitation, verification, self-service registration or OIDC username mapping is
introduced.
