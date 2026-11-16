# KDoc migration boundary — P0-T006

Current KDoc version is **1**, matching `schema.json#/properties/version/const`.
This interface operates on decoded JSON values, without persistence or an editor
representation. TS uses the repository's existing checkJs/noEmit convention;
Go uses `encoding/json.Unmarshal` into `any` (numbers are `float64`). Parsing
invalid JSON is the caller's responsibility. Arbitrary JS objects, Go structs,
cyclic values and application metadata are outside this input contract.

## Interfaces

- TS: [CURRENT_VERSION / createKDocMigrator](../../scripts/kdoc-migration.mjs).
  `createKDocMigrator()` returns `{currentVersion, migrate(input)}`. The default
  loads the formal schema; an explicit schema argument is available for checks.
- Go: [CurrentVersion / NewMigrator](../../backend/internal/kdoc/migration.go).
  `NewMigrator(schema)` returns `(*Migrator, error)`; `Migrate(input)` returns
  `MigrationResult`. A mismatch between the schema version and the constant
  fails construction in both implementations.

Both return `{status, document, issues}`; every issue has `{path, code, message}`.
`document` is `null` on every failure and an independent JSON tree on success.
Callers must branch on `status` before using the output. Calling migration never
changes its input, writes a WorkingCopy, creates a Revision or publishes anything.

## Ordered dispatch

The first applicable row wins. Later checks do not run after a failure.

| Input condition                                                                   | Status                | Issue path / code / message                                                           |
| --------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------- |
| Root is not a JSON object                                                         | `invalid`             | `""` / `invalid_kdoc` / `expected KDoc document object`                               |
| Root `schema` is missing or not `kdoc`                                            | `invalid`             | `/schema` / `invalid_kdoc` / `expected KDoc schema 'kdoc'`                            |
| `version` is missing, not numeric, not an integer, or outside 1..9007199254740991 | `invalid`             | `/version` / `invalid_version` / `version must be a positive safe integer`            |
| Positive safe integer version other than 1                                        | `unsupported_version` | `/version` / `unsupported_version` / `unsupported KDoc version; current version is 1` |
| V1 fails the existing structural or duplicate block ID validator                  | `invalid`             | Exact existing validator issues, including its layer ordering                         |
| V1 passes both validator layers                                                   | `current`             | `issues=[]`, complete JSON value preserved                                            |

In particular, version strings are not coerced, absent versions are not assumed,
and future version bodies are not interpreted using V1. A future body may contain
unknown data; it receives no partial output, and the original input remains intact.
An unknown node/property under V1 is rejected rather than dropped. Tiptap JSON
has no KDoc envelope and fails; this interface does not implement an Adapter.

Current-version processing preserves stable IDs, content order, text/Marks,
reference IDs, exact Snippet revisions, and the distinction between absent,
empty and nonempty `altText`. It adds no defaults and filters no nodes. Output
containers do not alias input containers; a caller can edit output without
changing the source. Re-entry on valid current output is semantically idempotent.
Preservation means JSON value equality, not original whitespace or object key order.

## Additive V1 extensions (P2-T029, P2-T030, P2-T031, P2-T033)

KDoc V1 was extended additively in Phase 2 without a version bump:

- **P2-T048** adds the closed `documentLink` text mark. The formal V1 validator
  checks contiguous occurrences after structural validation. Existing V1
  content is copied without rewriting it. Core write admission stays closed
  for this syntax until consumers are ready (ADR-048).
  `paragraph`/`heading` gained optional `align`/`indent` attributes, the
  `textStyle` mark (`color`, `fontSize`) was added to the closed mark set
  (P2-T029), `image` attrs gained optional presentation-only display
  attributes — `width`/`height` (integer px 1..2000) and `align`
  (left/center/right) (P2-T030) — and `tableCell`/`tableHeader` gained
  optional display attributes: `colspan`/`rowspan` (integer 1..1000),
  `colwidth` (non-empty array of resolved integer px 1..2000, one entry per
  spanned column, no null entries) and `backgroundColor` (6-digit hex)
  (P2-T031). P2-T033 extends the same presentation surface: `highlight` gained
  an optional `attrs` object (`color` 6-digit hex, `opacity` integer 1..100);
  `tableCell`/`tableHeader` gained optional `backgroundOpacity` (1..100) and a
  flat four-field border set (`borderStyle` none/solid/dashed/dotted,
  `borderWidth` integer 1..8 px, `borderColor` 6-digit hex, `borderOpacity`
  1..100); `table` gained an optional `attrs` object with the same four border
  fields for its outer frame. This is still **version 1**: the envelope, every
  pre-existing node/attr/mark and every dispatch rule above are unchanged, so no
  source schema or transformation step exists and `migrate(v1 → current)` keeps
  copying the document as-is.

- Documents authored before the extensions (no `align`/`indent`, no
  `textStyle`, no image display attrs, no table cell/table attrs, no
  highlight attrs) remain valid and byte-equal through migration and
  re-entry.
- The extensions add no defaults: a missing `align`/`indent` is not rewritten
  to `left`/`0`, a missing image `width`/`height`/`align` is not rewritten to
  any default size or placement, and a table cell without attrs is never
  augmented with `colspan`/`rowspan`/`colwidth`/`backgroundColor`, a
  highlight without `attrs` keeps its consumer-controlled default style, and
  a table/table cell without border attrs is not given a default border
  record. The `attrs` key stays optional on table cells and becomes an
  optional key on `table`; pre-extension documents have no such key at all.
- New attributes/marks are preserved as ordinary JSON value equality; they are
  not normalized, merged or reordered by the migration interface. Image display
  attrs change nothing about asset resolution: `assetId` stays the only byte
  reference and the absent/empty/nonempty `altText` distinction is untouched.
  Table display attrs change nothing about document structure: the schema
  constrains the value domain only and does not check merged-cell map
  consistency; that is an editor-command guarantee, not a migration property.
  Border/background-opacity attrs are presentation-only and do not participate
  in any resolution step.
- Consumers that only understand the pre-extension subset may still reject the
  new data explicitly; they must not strip it silently. A future incompatible
  change still requires a new version, an explicit source schema and shared
  compatibility fixtures as described below.

Current-schema errors retain P0-T005's JSON Pointer escaping (`~0`, `~1`) and
deterministic total order: numeric tokens first by arbitrary-precision integer
value; equal numbers by original token UTF-8 bytes; remaining tokens by UTF-8
bytes; shorter prefix first. No migration-specific alternative sorting exists.

## Verification and future evolution

[23 shared cases](migration/cases.json) pin dispatch, exact status/messages/paths,
current output equality and input purity on both ends. They cover rich current
content, invalid envelopes/versions, future bodies and current unknown/duplicate
structures. TS and Go additionally run migration over all 102 shared validator
fixtures, including the three diagnostic compatibility regressions and the
P2-T029 formatting, P2-T030 image display and P2-T031 table display cases.
Valid current
fixtures retain their full value; invalid current fixtures retain exact issues.
The existing future-version validator fixture deliberately receives the migration
interface's explicit `unsupported_version` error instead of a V1 const error.

`pnpm test` discovers both test suites, tests alias isolation and version drift,
and compares TS/Go migration reports in full. `pnpm validate-contracts` checks the
Schema, original matrix and migration matrix, running both migration implementations
and comparing status, output and issues. The root toolchain requires the fixture,
TS checker, Go implementation and Go matrix command; extra migration JSON files
are unowned and fail until explicitly wired. Empty/missing/duplicate fixture
entries and wrong expectations fail rather than producing green evidence.
`pnpm lint` checks the TS-checked scripts and formats/vets Go; `pnpm build` really
compiles the backend including `cmd/kdocmigrate`. No placeholder package is needed
for this pure JSON contract directory.

There is no historical conversion registered in Phase 0 and no invented V2 schema.
A future version change must deliver an explicit source schema, supported source
version dispatch, transformation and shared compatibility fixtures. It must validate
before/after each supported step, preserve IDs and all understood semantics, reject
unrepresentable data explicitly, and return no partial document on failure. Merely
bumping the constant cannot establish a migration from any older version.

This boundary proves JSON contract behavior, not entity existence, approval,
permissions, cross-save ID stability, Adapter round trips, production data migration
or publication validity. The [P0-T006 evidence](../../docs/issues/evidence/P0-T006.md)
records actual execution; P0-EXIT remains closed.
