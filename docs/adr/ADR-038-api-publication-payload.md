Status: Accepted for P6-T005 implementation, 2026-11-08. Extends
ADR-003/021/028/035/036/037.

An API Definition is a Project-owned identity with immutable revisions
(ADR-035) and a normalized contract read model (ADR-036/037). P6-T005 starts
publishing it as an independent Site source without changing Document, Space,
FAQ, Navigation or existing Publication semantics.

## Source

A Site source of kind `api_definition` selects exactly one Project API
Definition by opaque `apiDefinitionId`. It carries no Space, Collection or FAQ
category, never enters the document pool, never creates a Document and never
becomes a Navigation Collection member. The source label stays authored
display text. Existence is checked against the Site's Project at write time;
archived definitions remain writable so the draft is never silently rewritten,
but the resolver excludes them and reports `archived_definition`.

## Resolution

Every selected definition contributes one identity. Candidates are definitions
that are active, applicable to the Site product version and whose **newest**
revision is publishable. Applicability uses
`api_definitions.applicable_product_version_ids`; the API `apiVersion` is
snapshot metadata and never replaces the product-version context.

The newest revision is decisive: `validation.state = "invalid"` excludes the
definition and does **not** fall back to an older valid revision. A definition
without revisions is `missing_revision`; a definition whose newest revision is
invalid is `invalid_revision`; an applicability miss is `version_mismatch`.
These exclusions are counted in the draft resolution, and archived definitions
or no-usable-revision definitions raise the existing `archived_sources` /
`hidden_content` build warnings. None of them enter the manifest.

## Manifest and payload

Each eligible definition contributes one `apis[]` entry per enabled target
Locale: `scope=project`, `projectId`, `apiDefinitionId`, exact
`definitionRevision`, `apiVersion`, `locale(target=actual, fallback=false)`,
`audience=Public`, `title`, and `route`. The route uses the Definition slug
under `<basePath>/<target>/api/`; the derived `.../api` index route is reserved
per target, and every API route participates in the same global uniqueness
check as documents, FAQ and navigation pages.

Every entry references an immutable resource in
`publication_api_payloads`. The payload is a closed `api-payload` V1 envelope
carrying the revision's raw `document` bytes verbatim, its
`documentSha256`/`documentByteSize`, the parsed normalized `contract`, and the
Locale result. Snapshot generation never re-resolves the live definition; a
later revision therefore never rewrites an existing Publication, its artifact
or its public reads. Payloads are write-once and survive activation, rollback
and deactivation.

## `apiRef` consumer bindings

Decision 2026-11-08 (supersedes the earlier draft statement that `apiRef`
bindings stay closed and `bindings.apis` stays empty; that restriction is no
longer a non-goal of this task):

An `apiRef` consumer binds the **exact** DefinitionRevision the current API
funnel fixed, not "latest". The reference must resolve inside the funnel's
fixed set keyed by `(apiDefinitionId, targetLocale)`; the bound Revision is the
one frozen for that locale, so a consumer can never follow a later revision.
The same fixed-set rule applies to every unresolved case — unknown Definition,
archived Definition, no usable Revision, or product-version mismatch — and each
of them remains `inconsistent`; there is no fallback to the newest revision.
`bindings.apis` emits `{blockId, apiDefinitionId, definitionRevision,
targetLocale}`. This matches the "reference pins an exact version" semantics
already used by Snippet (`{blockId, snippetId, revision, locale}`) and
documentRef (`{blockId, documentId, targetLocale}`), and keeps the reader page
and search bound to the same immutable payload the Publication froze.

## Contract gap

The Publication V1 `api` entry requires `audience`, but an API Definition has no
Audience field today. P6-T005 uses the minimal mapping `Public` and records this
gap rather than inventing a new product field. If a later task introduces API
Audience, it must extend the Definition contract and re-freeze these entries;
existing Publications keep their frozen `Public` value.

## Verification

OpenAPI changes are additive (0.38.0 → 0.39.0): `SiteSource` gains the kind and
`apiDefinitionId`, resolution gains an `apis` summary and per-entry API facts,
and `PublicationSnapshotSummary` gains an optional `apis` summary for new
snapshots while historical summaries stay readable. Migration 0034 forward-only
adds the immutable payload table and extends the Site-source trigger.
