# ADR-015 — WorkingCopy read, replace and comparison context

- Status: Accepted
- Date: 2026-10-20
- Scope: P1-T005; runtime evidence belongs to its Issue.

## Context

OpenAPI 0.8.0 already specifies GET/PUT draft and the 412/409 conflict payload.
ADR-004/006 separate mutable saves from exact immutable review snapshots. T004
created initial Locale drafts and Document metadata/list views; it did not save
existing drafts. No new DTO, endpoint or OpenAPI revision is needed here.

## Decision

1. GET/PUT resolve the single Document Project, require explicit Organization
   and Project admission and apply the complete ADR-010 Document exception chain.
   Read visibility covers both its draft and its exact approved Revision.
   A visible caller without edit receives 403 before conflict information;
   invisible/absent Documents and absent Locale variants receive masked 404.
   Project/Space archive blocks writes while reads remain available.
2. The transaction holds the existing Organization permission-generation lock,
   Project/Document locks and exact Locale Variant/WorkingCopy locks until commit.
   This serializes authorization/archive changes and competing saves. It checks
   every field and both concurrency conditions before writing. Failure rolls
   back, including an error after the WorkingCopy UPDATE or at commit.
3. PUT requires full title, five-value Audience, explicit complete applicability,
   formal KDoc and required nullable expectedApprovedRevision. Applicability
   validation shares T004's unique/existing/same-Project rule for every registry
   status. Missing collections never inherit the current Project default.
   Formal KDoc validation includes duplicate block IDs. There is no POST replay
   key, automatic retry, new Revision, editorial transition, approval or publish.
4. The storage version is a random nonce; the exposed workingCopyVersion hashes
   it with the complete WorkingCopy representation, principal and effective role.
   This refines the original migration documentation's raw-token mapping so
   different principals cannot reuse each other's condition. It stays opaque,
   restart-stable and independent of approval numbers and Document metadata.
   ETag is exactly the quoted exposed token. Future T006 must compare through the
   same representation helper and persist that exposed token as
   source_working_copy_version, never substitute the raw storage nonce.
5. Every successful save rotates the nonce, even if content is identical.
   Forward 0011 rotates it whenever approved_revision actually changes; a no-op
   pointer update leaves it unchanged. Thus A→B→A never restores a stale draft
   condition. That trigger also rotates Document metadata_version. No old
   migration or immutable snapshot is modified; no new tables are added.
6. Missing If-Match is 428; weak/wildcard/list/multiple/invalid tags are 400.
   A false If-Match is 412 DOCUMENT_CONFLICT, taking precedence over an approval
   mismatch. A matching tag with mismatched approval basis is 409.
   Context echoes the submitted basis and includes the complete current draft,
   exact quoted token and exact current approved Revision (or null).
   comparable means equality of approval bases, including null=null. There is
   no same-basis comparison when false, no cross-Document/Locale snapshot lookup
   and no conflict data on permission failures.
7. A successful save rotates documents.metadata_version in the same transaction
   because title/Audience/applicability appear in the Document response. Old
   metadata If-Match values therefore fail. T004's existing list snapshots keep
   their original complete representations; new traversals see saved metadata.

## Validation and limits

Real PostgreSQL/HTTP tests exercise initial drafts, full replacement, restart,
same-tag competing saves, deliberate retry, complete 412/409 contexts for null/
same/changed approval bases, exact immutable snapshots, approval A→B→A, actor/
Document/Locale/metadata token isolation, KDoc/reference validation, permission
revocation/direct exceptions, archive freeze, list snapshots and late rollback.

Approval fixtures and the additional Locale are explicit SQL seeds. Review
actions, translation creation, Owner updates, recovery UI, Asset/Snippet business
validation and publication remain outside this task. GET/POST revisions retain
their authorized 501. Organization serialization is a correctness choice, not a
throughput claim; concurrency recovery UI remains Phase 2.
