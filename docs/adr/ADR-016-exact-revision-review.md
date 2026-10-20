# ADR-016 — Exact Revision and editorial decisions

Status: Accepted, 2026-10-20, P1-T006. Extends ADR-004/006/010/015.

## Decision

POST revisions freezes the complete saved draft, using the unquoted actor-bound
wire workingCopyVersion, never the database nonce. It does not submit or approve.
Allocation locks the Locale and increments its maximum by exactly one. GET history
orders by revision ascending, supports exact filtering, and uses 15-minute durable
snapshots bound to principal, scope, limit and Organization permission generation.

OpenAPI 0.9.0 adds GET/POST `/documents/{documentId}/editorial?locale=...`.
GET returns current editorial state, exact review/approved pointers and append-only
decision history (including actor, target, reason and time). Its strong ETag binds
that full representation, a stored generation nonce, principal and effective role.
POST requires that ETag, an idempotency key and an explicit nullable approval basis.
Actions and targets are explicit: submit requires a Revision number and
submit_review; approve/return require approve and the current pending Revision;
archive requires edit and a null target. Return requires a nonblank reason.
Optional reasons on other actions are retained. No caller-supplied actor or body.

Transitions: draft/approved → in_review (submit); in_review → approved (approve)
or draft (return); any nonarchived state → archived (archive). Other transitions
are rejected, with no implicit replacement of pending review or restoration.
Approval/return consume the pending target. Return and archive preserve the last
approved pointer; historical approvals and decisions stay immutable. Archiving is
explicit per Locale, matching the existing Variant editorial model, and freezes
that Locale's draft, Revision creation and further editorial actions. Reads remain
available. Project/Space archive freezes all these writes. Identity membership
and other Locales are separate operations. No restore API is introduced.

Draft edits after submission do not move or invalidate the exact review target.
Editorial ETags change on state/pointer changes, including ABA, and decisions;
stale ETags give 412 RESOURCE_CONFLICT, a changed explicit approval basis or
illegal transition gives 409 EDITORIAL_CONFLICT. Revision creation's saved-token
or approval mismatch gives the existing complete authorized 409 DOCUMENT_CONFLICT.
Submit may explicitly select any existing immutable Revision; it never selects
latest implicitly. Missing exact targets are masked 404.

Every POST reauthorizes and checks archive before durable 24-hour exact replay.
Keys bind principal, Document/Locale, operation and canonical JSON (editorial also
binds If-Match). Failures roll back without consuming keys. Replays return the
original success, even after later draft or editorial changes; current archive or
permission revocation still denies replay. Expired keys may be reused. All effects,
decision rows, pointer changes and protocol records commit in one transaction.
Forward 0012 adds protocol tables and immutable decision history. It rotates the
editorial nonce and Document metadata token on state/pointer changes; existing
0011 rotates draft tokens on approved-pointer changes. Saving preserves editorial
pointers and state; a subsequent explicit submission selects a new review target.

Approval only grants future publication resolution eligibility. No Site, build,
Publication, asset, Snippet, translation creation, UI or search behavior is added.
Organization serialization is a correctness choice, not a throughput claim.

## Validation

Actual PostgreSQL and HTTP evidence, failure repairs and self-review are recorded
in `docs/issues/evidence/P1-T006.md`; offline fixtures are contract evidence only.
