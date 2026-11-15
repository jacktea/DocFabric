# ADR-044 — Document-level governance metadata and derived health markers

- Status: Accepted
- Date: 2026-11-15
- Task: P8-T001
- Contract: OpenAPI 0.53.0 additive; forward migration 0042; Core Events V1 operation `document-governance-update`
- Related: [ADR-004](ADR-004-working-copy-revision.md), [ADR-016](ADR-016-exact-revision-review.md), [ADR-027](ADR-027-publication-history-rollback.md), [ADR-030](ADR-030-search-projection-isolation.md)

## Context

Phase 8 needs a content-governance model before broken-link detection, the governance list or analytics can be built. The approved design freezes four visible concerns: 到期复审, 过期, 坏链 and 无负责人; the health marker must not change editorial state or the active Publication. The governance prototype also mentions a 180-day review cycle in candidate copy, but neither the frozen decisions nor the state matrix defines a period constant or a last-reviewed field.

The existing Document identity already carries `owner_user_id`. It is metadata only and grants no permission. WorkingCopy saves, exact Revisions, Site Drafts and Publication snapshots are separate, immutable or publish-specific structures; none of them may become the home of mutable governance dates.

## Decision

1. **Document-level metadata.** Governance belongs to one Document identity and is shared by all Locale variants and Collections. Owner remains `documents.owner_user_id`; migration 0042 adds nullable `review_date` and `expiration_date` (`date`). Review date is the next review due date. Expiration date is the last valid day of the content. Both are explicit and independent; no ordering constraint, no implicit 180-day cycle and no last-reviewed derivation are introduced in V1.
2. **Derived markers, never stored.** The server evaluates `needsReview` when `reviewDate` is set and the server's UTC calendar date is on or after it. It evaluates `expired` when `expirationDate` is set and the UTC date is strictly after it. The expiration date itself remains valid. `ownerUserId == null` is the unassigned marker. Markers are returned per response with `evaluatedOn`; no background job writes them and no automatic unpublish, editorial transition, Revision or build may be triggered by them.
3. **Separate read/write subresource.** `GET /documents/{documentId}/governance` requires Document read; `PUT /documents/{documentId}/governance` requires edit and an unarchived Project/Space. The PUT replaces all three stable fields, requires a strong `If-Match`, and rejects omitted or extra fields. A non-null owner must be a Project and Organization member. Repeating identical values is a no-op.
4. **ETag covers stable metadata only.** The governance ETag hashes the Document identity, `metadata_version`, owner and the two dates. `needsReview`, `expired` and `evaluatedOn` are annotations and deliberately excluded, so crossing midnight never invalidates a client's write precondition. A real change rotates `metadata_version`; the same-value no-op does not.
5. **Audit and projection boundaries.** A real change reuses the existing `documents` capture trigger, writes the paired transaction audit and emits kind `document`, operation `document-governance-update`. That operation is not admitted by the admin search trigger allowlist, so no search reindex runs; the metadata is not a search field in this task. No Revision, Site Draft, Publication snapshot, build, activation or reader content is touched.
6. **Historical context.** Revisions and Publication snapshots do not copy governance metadata. Editing or expiring today's Document therefore cannot rewrite an old Revision or an already-active Publication; the reader keeps serving the pinned snapshot.
7. **UI scope.** P8-T001 edits and explains the metadata in the Document editor properties. The governance list, dashboard, filters and "发起复核" route are P8-T003; broken-link/dependency detection is P8-T002. No ticket entity or workflow engine is introduced.

## Alternatives considered

- **Store `needsReview`/`expired` columns.** Rejected: markers change with time, not with content, and stored values would drift or require a scheduler.
- **Use WorkingCopy or Revision timestamps as the review basis.** Rejected: saves happen for many reasons and do not mean a human verified the content; approval is a separate exact-Revision decision.
- **Add a 180-day automatic cycle from a last-reviewed field.** Deferred: the frozen design does not define the period or the reset action. Explicit dates satisfy the approved markers without inventing policy.
- **Put governance into Publication or Site.** Rejected: governance is pre-publication content metadata and must not alter an active snapshot.
- **Include derived annotations in the ETag.** Rejected: a normal midnight would force every open editor to reload before saving.

## Consequences

- Governance is auditable but intentionally cheap: one Document row update, one Core event and one audit row per real change.
- A Document can be expired while its review date is in the future, or due for review while its expiration date is open; the two markers are independent by design.
- The UI must keep the owner picker resilient to a stale owner (an owner removed from the current roster remains visible as a raw ID until reassigned).
- P8-T003 can build filters and counts over the two date columns and the nullable owner without changing this contract; P8-T002 can add broken-link markers as a separate derived dimension.
