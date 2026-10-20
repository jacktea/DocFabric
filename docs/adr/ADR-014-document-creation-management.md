# ADR-014 — Document creation and management lists

- Status: Accepted
- Date: 2026-10-20
- Scope: P1-T004; evidence remains in its Issue.

## Context

OpenAPI 0.7.0 already declares createDocument, listProjectDocuments and
listSpaceDocuments, but the service still returns 501. T003 delivered identity
reads and membership replacement using SQL-seeded Documents. The Issue also
requires Owner metadata and Space/Collection filtering, absent from that wire
contract. This additive 0.8.0 extension introduces no paths or operations.

## Decision

1. POST `/spaces/{spaceId}/documents` resolves its Project from the single owning
   Space, requires effective Space `edit` (ADR-010), and checks Project/Space
   archive state within the commit transaction. It creates one identity, one
   unique Locale draft Variant and one WorkingCopy, with independent opaque
   metadata and working-copy tokens. It creates no Revision or review target.
   Membership uses T003 same-Space, distinct-ID, nullable single Primary rules.
2. Creation accepts optional nullable `ownerUserId`, default null. A non-null
   value must identify a current member of the same Project and Organization;
   absent/foreign/nonmember inputs return the same 422 pointer. Owner remains
   a label and never adds an action or inheritance source. Owner changes and
   additional-Locale creation have no operation in this bounded task.
3. `applicableProductVersionIds` omission alone initializes from the Project
   default, with null → []; explicit [] is preserved. References must be unique
   existing versions of this Project (ADR-013). All registry states can label
   applicability; this does not grant publishing eligibility. Default changes
   never update existing WorkingCopies. Title, Audience and applicability belong
   to the Locale WorkingCopy. Document responses now include Owner and per-Variant
   Audience/applicability; these fields are optional in schema for historical
   fixture compatibility, but always emitted by this service.
4. Formal KDoc validation uses the existing Go validator, including duplicate
   block-ID diagnostics. `codegen` derives `backend/internal/kdoc/schema.gen.go`
   from the exact formal JSON Schema and `codegen:check` compares its bytes.
   A source-equality test covers the complete schema. No runtime path lookup or
   separately maintained schema is required; malformed KDoc gives 422 /body
   without disclosing its content.
5. Project list accepts optional `spaceId`; both lists accept `collectionId` only
   with a determined Space (path or query). Hidden/mismatched parents mask as 404;
   missing/foreign Collections give identical 422 /collectionId. Identity rows
   are filtered by the complete ADR-010 Document chain before assembling titles,
   variants or membership. Project aggregation therefore includes a directly
   granted Document even in a hidden Space, while the hidden Space's own list
   remains 404. No counts are exposed, Locales/memberships never duplicate rows.
6. Identity order uses PostgreSQL `COLLATE "C"` to match the protocol's ASCII ID
   order independently of the database locale. `document_list_snapshots` fixes
   full representations for 15 minutes, binding principal/route/Project/Space/
   Collection/limit/permission generation. Page reads reauthorize parents first;
   permission generation is protected through commit by the existing Organization
   row lock. Invalid/expired/altered bindings give identical INVALID_CURSOR.
7. `document_create_requests` records the 24h replay key under principal/path
   Space. The domain inserts and recorded response commit atomically; failed
   validation or persistence consumes no key. Concurrent identical requests
   settle to one identity and identical 201 responses. Replay checks current
   Space edit and created-Document edit permissions and archive state; it retains
   initial content/default choices and refreshes represented authorization when
   necessary, following existing creation semantics.

## Consequences and validation

Existing T003 membership PATCH is unchanged. `/draft` and `/revisions` retain
their authorized 501 boundary for T005/T006. No UI, translation creation,
Owner-update endpoint, approval, search index or publishing is delivered.
Organization serialization is conservative correctness, not a throughput claim;
snapshots store full authorized representations with expiry cleanup on list use.

Real PostgreSQL/HTTP tests cover initialization/default contrasts, KDoc and metadata
rejections, reference isolation, membership constraints, duplicate Locale, runtime
permissions, hidden title/identity filtering, direct Document exceptions, snapshot
binding/expiry/revoke-regrant, concurrent replay, archive and late-persistence
rollback. Existing five integration suites remain in the same run.
