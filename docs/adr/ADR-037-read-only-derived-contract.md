# ADR-037 — 只读派生契约阅读端点

Status: Accepted for P6-T004 implementation, 2026-11-08 (self-review, not independent review).
Extends ADR-003 / ADR-035 / ADR-036.

P6-T002 made an immutable Definition Revision the frozen source of truth and
explicitly deferred the normalized reading contract. P6-T004 adds the read-only
operation and the three reading tabs. This ADR records that contract and its
boundaries so later publication work (P6-T005) cannot accidentally treat the
derived model as a stored artifact.

## Decision

A single additive read-only operation exposes the normalized model of one exact
immutable Revision:

```text
GET /api-definitions/{apiDefinitionId}/revisions/{revision}/contract
operationId: getApiDefinitionContract
```

The handler reads the stored revision row for the requested number, parses the
original text again and returns `ApiDefinitionContract`. The model is a
deterministic function of the stored document and request-scoped only. It is
never persisted, added to a table, cached as a resource, written to Publication
tables or exposed through search. `Cache-Control: no-store` is always returned.

Reading requires project `read` access: viewers can read, anonymous callers
receive 401, definitions outside the caller's Project receive 404 without
existence leakage, an archived Definition remains readable, `revision` 0 is
422 and a missing Revision is 404. No event, audit entry beyond normal request
handling, Publication row or index row is written.

## Normalization semantics

The response keeps original contract semantics rather than inventing a
DocFabric-specific model:

- **OpenAPI version**: `openapiVersion`, `apiVersion` and `servers` come from
  the document; the stored `apiVersion` is used only when the text cannot
  supply one.
- **Nullability**: a 3.1 `type` array containing `"null"` becomes
  `type=<other> + nullable=true`; `"null"` is never emitted as a type name.
  3.0 `nullable: true` produces the same shape. A null-only schema is reported
  as `unknown + nullable`.
- **Operations**: `paths` and `webhooks` are both walked. Path-level parameters
  are merged into operation parameters (operation wins on duplicate
  `in`+`name`). Responses, request bodies and parameters expose type refs with
  array items; deprecated operations are marked, not hidden.
- **Tags**: operation tags are preserved and the tag list counts operations,
  with declared root tags first. The reader derives its own "未分类" grouping
  for untagged operations; the contract never synthesizes a tag.
- **Security**: the root `security` array is preserved. An operation that
  omits `security` reports `security=null` plus `securityExplicit=false`, so the
  reader can show inheritance. An explicit empty array reports `[]` plus
  `securityExplicit=true` and means authentication is closed at that operation.
  Multiple requirements are OR groups; multiple schemes inside one requirement
  are AND. An empty requirement object means anonymous. Scheme types that
  cannot be recognized are reported as `unknown` instead of being coerced.
- **Schemas**: properties carry required/readOnly/deprecated/description/enum/
  constraints and `$ref` names. Composition (`allOf`/`oneOf`/`anyOf`) is
  reported as names. Truly cyclic schemas and cyclic properties are flagged
  with `cycle=true` (Tarjan SCC), and references are folded by the UI instead of
  expanded recursively.
- **Unresolved references**: refs that the importer would have rejected are
  reported in `unresolvedReferences` (JSON pointer path + ref) for retained
  invalid Revisions. They never enter the valid model silently and never block
  reading other Revisions.

## Reading UI boundary

The three tabs read one selected Revision and refetch on every revision change;
there is no cross-revision cache and no merge with stored stats. The overview
keeps the frozen stored stats and does not recount from the document. The
reader is explicitly read-only:

- no Try It, request proxy, credential input or runtime authentication
  guarantee;
- no Publication pinning, activation or reader-site page (P6-T005 / P6-T006);
- no search indexing of API content (P6-T007).

## Consequences

- Storage stays minimal: no `api_definition_contracts` table and no migration.
- Any improvement to normalization changes all Revisions consistently because
  it is recomputed from the same immutable text.
- The endpoint is additive OpenAPI 0.38.0 and joins the generated Go/TS clients
  and fixture matrix.
- Retained invalid Revisions remain inspectable while P6-T005 must still
  exclude them from publication.
- Cost is a parse per read; documents are bounded at 8 MiB and reads are
  administrative, so this is acceptable for V1. A cache would need its own
  invalidation and is deliberately deferred.

## Alternatives considered

- Persist a normalized model alongside each Revision: rejected because it
  duplicates the source of truth, adds a migration and risks drift with parser
  fixes.
- Store the model in object storage or the search projection: rejected because
  it would create a second publication/index surface that P6-T005/P6-T007 own.
- Return the raw document to the browser and normalize in TypeScript: rejected
  because the Go importer already owns validation and normalization, and two
  implementations would disagree.
- Offer Try It / a proxy: rejected as a runtime capability outside the frozen
  developer-portal scope.

## Follow-ups

P6-T005 pins exact Revisions for publications and must ignore `invalid`
Revisions. P6-T006 builds the public reader pages from pinned Revisions.
P6-T007 owns any search projection over API definitions.
