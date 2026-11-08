# ADR-035 — Project API Definitions, immutable Definition Revisions and API versions

Status: Accepted for P6-T001 implementation, 2026-11-07 (self-review, not independent review).
Extends ADR-003/008/022/028/030/034.

An API Definition is a Project-owned developer-portal identity. It is not a
Document, does not belong to a Space or Collection, carries no Collection
membership, no ACL and no editorial review state machine. Publication may
later pin an exact Definition Revision (ADR-003 `apis[]` /
`definitionRevision` / `apiVersion`), but P6-T001 does not publish anything.

## Identity and lifecycle

`api_definitions` is scoped by `project_id` with a Project-unique `slug`
(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`). Identity fields (`id`, `project_id`,
`slug`) are immutable after creation. `lifecycle` is `active` or `archived`;
transition is `active → archived` and terminal. There is no restore and no
`published` marker; physical deletion is allowed only under the zero-Revision
rule added by the 2026-11-08 amendment below. Archived Definitions keep
readable history while rejecting edits and new Revisions; an archived Project
provides the same write freeze.

## API version belongs to the Revision

There is no separate version registry. Every `api_definition_revisions` row
stores the immutable `api_version` taken from the imported document
(`info.version`, 1..128 characters) together with the original document
bytes, `byte_size`, `sha256`, parser `stats` and frozen `validation`.
`revision_no` is the only ordering: one monotonic integer per Definition,
allocated as `coalesce(max,0)+1` inside the creation transaction. Failed
revisions leave no gap and no partial row. Multiple Revisions may share
`api_version`; the "current" version is a derived display of the highest
`revision_no`, never a stored field.

Revisions are immutable: trusted direct SQL cannot UPDATE or DELETE history.
Validation is stored as received; P6-T002 owns parsing, statistics and
validation computation, and P6-T001 only freezes the storage/contract shape
(`valid|warning|invalid` plus diagnostics/counts).

## Applicable product versions are explicit

`applicable_product_version_ids` is a JSON array of ProductVersion ids in the
same Project. Omitting it means `[]`. It is never initialized from the Project
default product version: the frozen rule that defaults only seed new
Document/FAQ/Site values (rule 8) excludes API Definitions. References are
validated on write; removing a ProductVersion does not rewrite existing
Definition values in this Issue.

## Contract and storage

Additive OpenAPI 0.36.0 adds five paths and seven operations:
`listApiDefinitions`, `createApiDefinition`, `getApiDefinition`,
`updateApiDefinition`, `archiveApiDefinition`, `listApiDefinitionRevisions`,
`getApiDefinitionRevision`. Forward migration `0032_api_definitions.sql`
creates `api_definitions`, `api_definition_revisions`,
`api_definition_requests` (24h exact replay), and two permission-bound cursor
snapshot tables. `core_capture_change('api_definition')` writes
`core.change.v1` and the paired audit for `api-definition-create|update|archive`;
Revision-level events and import write operations arrive with P6-T002.

Search projections classify the new source kind `api_definition` as irrelevant
for both admin and reader indexes (ADR-030), so the isolated indexes keep
covering every Core event kind without acquiring API content.

## Deferred

Definition owner/team fields shown in the approved prototype depend on a formal
Team contract that does not exist yet; they are deliberately not invented here
and must be decided before P6-T003. Import, validation, UI and publication
remain in P6-T002/T003/T005.

## Amendment 2026-11-08 — deleting a zero-Revision Definition

Approved contract 0.40.0 adds `deleteApiDefinition`
(`DELETE /api-definitions/{apiDefinitionId}`, 204). The append-only Revision
guarantee is unchanged: a Definition may be physically deleted only while it
has zero `api_definition_revisions` rows. Any Revision returns 409
`API_DEFINITION_HAS_REVISIONS` and the operator must archive instead; there is
no cascade and no history rewrite.

Why this does not weaken immutability: Revisions are immutable while they
exist, but a Definition that never had a Revision has no history to preserve.
The missing recovery path for an accidentally created empty Definition was a
design defect, not a safety property. Because every Publication pins an exact
Definition Revision, a Definition referenced by an active or historical
Publication necessarily has a Revision and is therefore never deletable. A
Site source draft that referenced a zero-Revision Definition resolves as an
unknown Definition after deletion under the existing resolution rule, so no
built or published artifact changes.

Deletion follows the archive permission rule: Project editor and above,
viewer 403, unauthenticated 401, non-member or foreign Project 404. A
zero-Revision Definition remains deletable after it is archived (archive is a
write freeze, not a tombstone), while an archived Project still rejects every
write, so deletion there returns 409 `ARCHIVED`. DELETE carries no
`Idempotency-Key`: the first call is 204 and a repeat is 404, which is
naturally idempotent because the state change already happened. The
transaction locks the Definition row, deletes definition-scoped replay rows
and the two cursor-snapshot rows, then deletes the Definition, releasing the
Project-unique slug with no orphan rows. The delete emits
`api-definition-delete` (`core.change.v1` plus audit), and the admin search
projection removes the document because `ResolveApiTargets` reports the target
as gone.
