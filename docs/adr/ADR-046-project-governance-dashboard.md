# ADR-046 — Project governance dashboard, filtered list and review entry

- Status: Accepted
- Date: 2026-11-15
- Task: P8-T003
- Contract: OpenAPI 0.55.0 additive; forward migration 0043; no Core event change
- Related: [ADR-010](ADR-010-effective-permissions.md), [ADR-016](ADR-016-exact-revision-review.md), [ADR-030](ADR-030-search-projection-isolation.md), [ADR-044](ADR-044-document-governance-metadata.md), [ADR-045](ADR-045-dependency-health.md)

## Context

P8-T001 added Document-level owner, review date and expiration date, with read-time `needsReview`/`expired` markers. P8-T002 added current-content dependency health and a frozen-Publication closure audit. Neither task provided a project-level view: users could not see which Documents were due for review, expired, reference-broken or unassigned across the Project, could not filter that set, and had no direct entry to start a review from the governance context.

The approved content-governance prototype (`eaa393f4f38e4888bb7c00324eda484a`) and Project Overview correction (`48767a8c08654052b7a7f1d3e6bee3e4`) freeze the visible concerns: 到期复审, 过期, 坏链, 无负责人, a compact list with detail, and a 发起复核 action. The human review explicitly rejected a ticket entity, version engine, export CTA, vertical action stacks and treating current reference drift as a broken active Publication. The governance list must therefore remain a read-only derived view over existing metadata and health; it must not become a workflow or publication system.

## Decision

1. **One project-level read-only dashboard.** `listProjectGovernance` (`GET /projects/{projectId}/governance`) returns a complete visible summary, a filtered page of governance rows and an opaque cursor. It requires Project admission and per-Document read; invisible Documents and Spaces never enter items, summary or total. It is not a second document repository and does not replace `listProjectDocuments`.
2. **Document-level rows, current health contexts.** One row is one Document identity. Governance metadata and the four markers are Document-level. `brokenReferences` and `unverifiedReferences` aggregate the P8-T002 current-content contexts: each Locale WorkingCopy plus the current `reviewRevision`/`approvedRevision` once. Historical Revisions that are no longer current are not scanned, and an active Publication is never inspected or judged by this endpoint. External links remain `unverified` and are excluded from the broken count.
3. **Complete summary is filter-independent.** `summary.documents` is every visible Document. `affectedDocuments` counts Documents with at least one marker once. `issues` is the sum of the four marker counts, so one Document may contribute more than once (matching the approved "共 N 项隐患，涉及 M 篇知识资产" copy). `brokenReferences`/`unverifiedReferences` are reference counts, never mixed into Document counts. Filters and pagination never change the summary. `total` is the complete filtered count; items are one page.
4. **Deterministic ordering.** `urgency` (default) ranks expired, broken, needs-review and unassigned in that order, then the relevant date (expiration for expired, review for needs-review) with unset dates last, then `documentId` byte order. `review_date` and `expiration_date` sort by that date with unset values last and `documentId` as the tie-breaker. Repeating a call on the same UTC day with the same data and filters returns identical bytes.
5. **Short-lived cursor snapshot only.** The dashboard is derived per request. Only the opaque continuation handle is stored in `project_governance_snapshots` (migration 0043) for 15 minutes, bound to principal, Project, normalized filter/sort scope, limit and `permission_generation`. A changed filter, another principal, a permission-generation change or an expired handle returns `INVALID_CURSOR`. No governance result, health row or editorial state is persisted; the cursor is never an authorization source.
6. **No editorial or publication side effects.** The read writes no Core change event, rotates no `metadata_version`, and never creates a Revision, changes a Site Draft, builds, activates, unpublishes or repairs a Publication. Archived Projects/Spaces/Documents remain readable; existing archive rules still reject editor writes and submissions.
7. **Review entry uses the existing editorial path.** The list's 发起复核 action deep-links to the Document editor with an explicit intent. The editor opens the existing exact-Revision submit confirmation; on confirmation, the existing `EditorSession.submit()` saves the WorkingCopy, freezes an immutable Revision and performs the editorial `submit`. It does not submit before confirmation, create a ticket, add an approval workflow, auto-unpublish or publish. The editor states the blocked reason when the context cannot submit (read-only, archived, offline or no `submit_review`).
8. **UI placement and honest time semantics.** The entry lives in the Project Overview "审核与治理" summary bar and opens a `governance` route; no new sidebar item is added, matching the approved "项目态势仪表盘 → 内容治理" information architecture. The page shows the server's UTC `evaluatedOn` and states that the view is derived per request; it does not fabricate a "last full inspection time". The detail panel reports issue pointers/block IDs and offers editor localization with the existing `documentId/locale/blockId` link.

## Alternatives considered

- **Extend `listProjectDocuments` with governance filters and counts.** Rejected: the endpoint is the aggregate editorial list, its cursor snapshot stores Document representations, and adding health computation plus four cross-cutting filters would change its established semantics. A separate read-only dashboard keeps the boundaries explicit.
- **Client-side join of listProjectDocuments + per-Document governance/health reads.** Rejected: it multiplies requests, cannot produce a complete permission-filtered summary without leaking counts, and would duplicate the filter/sort semantics in the client.
- **Store governance results or a materialized dashboard.** Rejected: results depend on current content, target permissions and the UTC date; stored rows would drift and could leak across principals.
- **Make the default list include every visible Document.** Rejected for the dashboard: the approved page is a governance issue list. Healthy Documents remain in the complete `summary.documents` denominator, not in the issue items.
- **Quick-submit directly from the list.** Rejected: it would submit an unseen WorkingCopy without an explicit exact-Revision confirmation. The action must enter the existing editor confirmation path.
- **A ticket entity or approval workflow for review campaigns.** Rejected: the frozen design only requires the existing WorkingCopy/Revision/editorial submit path; a workflow would add unrequested product state and permissions.
- **Treat current broken references as a broken active Publication.** Rejected by the human review and ADR-045: the Publication is a frozen snapshot with its own health read.
- **Add a sidebar item.** Rejected: the selected prototype exposes governance from the overview/dashboard context, not as a separate top-level module.

## Consequences

- The dashboard is auditable but intentionally ephemeral: one additive migration for cursor handles, no result table, no scheduler and no event.
- A Document can appear under several markers; counts overlap by design and must not be summed as distinct assets.
- Operators can start a due-review cycle from the list, but approval and publication remain separate, exact-Revision decisions.
- P8-T004/P8-T005 can build Analytics on separate event/aggregate contracts; this dashboard does not imply PV/UV or feedback metrics.
- The fixture console mirrors the same summary/filter/sort vocabulary for UI evidence; it is not business integration proof.
