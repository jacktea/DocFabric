# ADR-036 — OpenAPI 导入边界、阻塞语义与 Normalized API Model 落点

Status: Accepted for P6-T002 implementation, 2026-11-08 (self-review, not independent review).
Extends ADR-003/035.

P6-T001 froze Project-level API Definition identity and immutable Definition
Revisions but exposed no writer. P6-T002 adds the import writer and the
validation computation. This ADR records the decisions that constrain the
import contract, storage and later readers.

## Import boundary

Only a single OpenAPI 3.0.x or 3.1.x document is accepted. The transport is a
UTF-8 text field (`document`), 1..8,388,608 bytes. `sourceFormat` is detected
server-side: content whose first non-whitespace character is `{` or `[` must be
valid JSON; everything else is parsed as YAML. The client never asserts the
format. OpenAPI 2.0 (`swagger`), 4.x, AsyncAPI, RAML, multiple concatenated
documents and non-UTF-8 content are rejected.

References are resolved only inside the document (`#/...`). Remote or relative
references are a blocking error; the importer never fetches the network or the
filesystem. Full JSON Schema validation, remote bundling and multi-file import
are out of scope.

## Preflight and append

Two operations exist:

- `preflightApiDefinitionRevision` validates the text and returns the assessed
  OpenAPI/API version, detected format, byte size, sha256, stats, full
  validation result and the delta against the latest stored revision. It writes
  nothing, so cancel is simply "do not commit".
- `importApiDefinitionRevision` re-parses and re-validates the same text inside
  one transaction, then appends exactly one immutable Revision. It requires an
  `Idempotency-Key` and reuses `api_definition_requests` for 24h exact replay.

The importer never creates a Revision for a preflight, a cancel or a blocked
document. `revision_no` remains `coalesce(max,0)+1` under a per-definition row
lock; concurrent imports serialize instead of producing duplicate numbers.

## Blocking versus non-blocking invalidity

The approved prototype distinguishes "阻塞错误" from other findings and the
design correction requires that a failed import neither produces a usable
snapshot nor erases evidence ("保留失败记录/无效Revision"). P6-T002 therefore
splits invalidity:

- **Blocking** findings make a document impossible to normalize or store: parse
  failure, non-object root, missing/invalid `openapi`, missing `info.version`
  (or a value that cannot satisfy the 128-character storage bound), a path-less
  3.0 document, impossible root types, duplicate map keys, and unresolvable or
  non-local references. Commit returns 422 `API_DEFINITION_IMPORT_BLOCKED` with
  the full validation object and writes no Revision. No revision-number gap is
  left behind.
- **Non-blocking** errors are semantic violations of OpenAPI that still leave a
  normalizable document (for example a missing `responses`, a duplicate
  `operationId`, or an unsatisfied path parameter). Commit appends a Revision
  whose frozen `validation.state` is `invalid`. Such a Revision is retained in
  history but is never usable for publication; P6-T005 must exclude it.

This uses the "无效Revision" option of the correction rather than a separate
failed-import table. A fully unparseable document cannot produce a Revision
because `api_version` is unavailable; its diagnostics are returned in the 422
response with the request `traceId` and are not persisted as a separate
diagnostic table or log payload. No partial or synthetic row is written.

Warnings and suggestions never block. `state=valid` permits suggestions.

## Diagnostics and locations

Diagnostics extend the frozen P6-T001 shape additively with optional `line`,
`column` (1-based) and `blocking`. `path` is a JSON Pointer into the original
document; missing fields point at their parent object. The list is sorted
deterministically and capped at 200 items, while counts always describe all
findings. Storage keeps the full validation object produced by the parser.

## Stats and comparison

`stats.operations` counts operations under `paths` and `webhooks`;
`stats.tags` counts the deduplicated union of root `tags[].name` and operation
tags; `stats.schemas` counts `components.schemas` members. Preflight reports the
latest Revision as the base and integer deltas; when no Revision exists or the
candidate cannot be normalized, affected comparison fields are null.

## Normalized API Model landing

P6-T002 does not persist a normalized model. The immutable Revision (original
text + hash + stats + validation) is the frozen source of truth; normalization
is a deterministic function of that text. The parser package
`backend/internal/openapiimport` returns an in-memory normalized view used for
validation today. P6-T004 will read the exact Revision and extend/reuse that
package for Tag/Operation/Schema/Security rendering. This keeps the storage
contract minimal and prevents two independently drifting copies of the same
document.

## Permissions, lifecycle and publication isolation

Both operations require `edit` on the Definition's Project (editor,
administrator, project owner). Read-only viewers receive 403. Anonymous callers
receive 401; definitions in another Project and organization-only callers
receive 404 without existence leakage. An archived Definition or archived
Project receives 409 `ARCHIVED` before parsing. Import never reads or writes
Publication tables, activation pointers or previews.

## Contract, events and migration

Additive OpenAPI 0.37.0 adds two operations, the import/preflight request and
response schemas, the blocked-import problem and the optional diagnostic
location fields. Migration `0033_api_definition_revision_events.sql`
`CREATE OR REPLACE`s `core_capture_change` with an
`api_definition_revision` branch (project derived from the definition) and adds
the revision trigger. A successful import emits:

- `api_definition_revision` / `created` / operation
  `api-definition-revision-import` with `versions.revision`; and
- the existing `api_definition` touch event (metadata version rotation) with
  the same operation.

`api-definition-revision-import` joins the Core Events operation enum. Both
admin and reader search projection manifests classify `api_definition_revision`
as `irrelevant`, preserving the closed event-kind coverage without indexing
API content.

## Consequences

- Import is append-only and auditable; incompatible documents fail before
  touching history.
- Invalid-but-normalizable Revisions are visible, explicitly unusable and can
  never silently become publishable.
- P6-T003 owns the file picking, four-state UI, keyboard focus and permission
  presentation; P6-T004 owns the normalized reading contract; P6-T005 owns
  exact Revision pinning and publication eligibility.
