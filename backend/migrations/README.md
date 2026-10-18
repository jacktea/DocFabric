# First PostgreSQL migrations — P0-T012

This is the Core storage foundation, with two ordered migrations and a checksummed
`public.schema_migrations` ledger. It is not a service or a Phase 0 exit approval.

## Run and reproduce

From the repository root, `pnpm db:smoke` starts the exact PostgreSQL 17.2 image
digest in [manifest.json](manifest.json), without network, host ports or host data
mounts. It waits for PostgreSQL, verifies an empty database, applies both migrations,
checks replay/drift/rollback and storage round trips, and removes its container and
anonymous volume in `finally`. Docker is required. No production database is used.
The existing local image was inspected before selection; its digest fixes both
server and bundled psql. This is a reproducibility baseline, not a deployment image
recommendation. No new npm or Go dependency was needed; package lockfiles are unchanged.

For a separately prepared PostgreSQL database, use `PGDATABASE=your_database
PGHOST=your_host PGUSER=your_user pnpm db:migrate` with psql available. Alternatively
set `DOCFABRIC_DB_CONTAINER` to an existing PostgreSQL container (psql as postgres);
set `PGDATABASE` for its database name. Credentials stay in standard libpq environment
or `.pgpass`, never command arguments or repository files. `db:migrate` defaults to
the deliberately named `docfabric_migration_smoke` database; it never creates a DB.

The runner uses [psql ON_ERROR_STOP](https://www.postgresql.org/docs/17/app-psql.html),
one transaction and a transaction advisory lock. SQL and history commit together.
An unchanged applied prefix is skipped; checksum/name drift, unknown history and
gaps fail before DDL. Missing/unowned/unordered/empty input fails before connection.
There is no automatic down/reset: add a reviewed forward migration. Repository SQL
is trusted reviewed code; manifest names and transaction/psql controls are checked.

## Parent-plan coverage

| Parent table            | Stored identity / relationships                                                                           |
| ----------------------- | --------------------------------------------------------------------------------------------------------- |
| organizations           | Organization identity; Project is a separate child scope                                                  |
| users                   | Principal identity; no guessed authentication provider                                                    |
| projects                | Organization FK, lifecycle, default Locale, nullable same-Project default product version, metadata token |
| project_versions        | Product versions, distinct from content and API revisions                                                 |
| spaces                  | Exactly one Project, independent of Sites, lifecycle                                                      |
| collections             | Same-Space organization only; no ACL or publication navigation                                            |
| collection_documents    | Existing identity membership, same Space composite FKs, optional single Primary                           |
| documents               | One non-null Space, same Project composite FK, optional owner, metadata token                             |
| document_variants       | Document/Locale key, editorial state, nullable exact approved/review Revision FKs                         |
| document_working_copies | Mutable KDoc JSONB, title, Audience, explicit applicable-version snapshot, opaque version token           |
| document_revisions      | Exact Document/Locale/revision_no key, saved-source token, complete content/metadata snapshot             |
| assets                  | Project-owned asset identity and library default AltText                                                  |
| asset_versions          | Exact Asset/version key, unique object key, MIME/size/digest; older versions retained                     |
| snippets                | Project-owned reuse identity                                                                              |
| snippet_revisions       | Exact Snippet/revision/Locale key and KDoc; nullable paired approval actor/time                           |
| outbox_events           | Project/aggregate/event type/payload, retry and processing fields; no Worker implementation               |

Only three additional domain tables are necessary: `project_memberships`,
`space_role_grants`, `document_role_grants`. Each stores a direct user/role input.
The enum contains only administrator/editor/reviewer/viewer. No role implies an
action grant; a site responsible person is a future Site relation, not a fifth role.
Organization roles are not silently Project memberships. Effective permissions,
inheritance/removal behavior, last-admin protection, deny exceptions and action
evaluation remain Phase 1 design/implementation. These tables do not freeze a
complete permission policy; Document direct grants represent explicit exceptions
as inputs, not a denial or effective-access cache. Collections carry no grants.

`schema_migrations` is migration infrastructure, giving 20 public tables in total.

## Contract mapping and deferred enforcement

IDs and Locale/token/revision ranges match OpenAPI 0.2.0; IDs are text, not forced
UUIDs. Locale casing normalization is a producer responsibility, as in the formal
contract. `version` is exactly the opaque `workingCopyVersion`, not an integer
counter or Revision. Services must rotate it for every returned representation or
approval-context change; ETag is its quoted form. `source_working_copy_version`
records the same unquoted saved token. Metadata tokens are separate representations.
`expectedApprovedRevision` is comparison input, not a replacement lock or new column.
Current approved/review targets are exact same-Document/Locale FKs, never “latest”.

Applicable product versions are explicit JSONB arrays in both draft and Revision,
matching the wire snapshot. The service must validate unique IDs and same-Project
version existence in a transaction; these arrays have no SQL default derived from
the Project. JSONB body shape checks are not KDoc validation: use the existing
formal validator. Embedded Snippet/Asset reference existence, approval, scope and
cycle checks remain business validation. Snippet revision rows are keyed by
`(snippet_id, revision_no, locale)`, matching Publication `(snippetId, revision, locale)`
bindings so a given Snippet revision can hold localized snapshots across locales. No
mutable “current body” replaces historic Snippet/Asset rows. Asset object keys must
remain version-specific; default AltText is copied/overridden into future resolved
snapshots, and cannot change an existing Publication.

No trigger creates a Revision on draft save, approves on submission, or publishes
on approval. No Site/Publication/Active pointer/auto-activation column, FAQ fake
Space or API document-review state is introduced. FAQ and API remain independent
Project sources; DefinitionRevision tables belong to their later tasks. Renderer
receives Publication packages and does not connect to this database.

T013 owns systematic negative data-constraint tests, monotonic revision allocation,
ordinary UPDATE protection for immutable Revision/Snippet content, and any minimum
data access guard needed for those invariants. T012 includes necessary PK/FK/basic
shape relations but does not claim SQL currently prevents every historic UPDATE or
DELETE. No cascading deletion is enabled. Phase 1/3 must enforce archive write
rejection, authorization masking before conflicts, atomic draft/version comparisons,
exact review/approval decisions, and future-only defaults through real service
transactions. Review decision audit history is a later workflow concern; the nullable
variant pointers are not that history. Cursor snapshots and 24-hour POST idempotency
storage are likewise unimplemented service obligations. No probe here proves ACL,
archive enforcement, concurrent requests, durable replay or publication atomicity.

Architecture: [ADR index](../../docs/adr/README.md),
[OpenAPI protocol](../../api/PROTOCOL.md),
[parent plan](../../docs/plans/PHASE-0.md#p0-t012-第一批-postgresql-migration).
