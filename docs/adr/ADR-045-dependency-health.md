# ADR-045 — Current-content dependency health and frozen Publication closure

- Status: Accepted
- Date: 2026-11-15
- Task: P8-T002
- Contract: OpenAPI 0.54.0 additive; no migration; no Core event change
- Related: [ADR-016](ADR-016-exact-revision-review.md), [ADR-021](ADR-021-content-source-resolution.md), [ADR-027](ADR-027-publication-history-rollback.md), [ADR-034](ADR-034-faq-publication-sources-and-reader.md), [ADR-038](ADR-038-api-publication-payload.md), [ADR-044](ADR-044-document-governance-metadata.md)

## Context

Phase 8 freezes four visible governance concerns: 到期复审, 过期, 坏链 and 无负责人. P8-T001 delivered the owner/review/expiration metadata as read-time annotations that never change editorial state or the active Publication. The human review had already corrected the governance prototype: a reference that drifts in current content must not be presented as a broken link in an already-active Publication; the detection context must be explicit and old snapshots protected.

KDoc V1 already defines the reference surface: `documentRef` (optional block anchor), `snippetRef` (exact revision), `image`/`attachment` (asset ID), `apiRef` (API definition and optional operation), and `link` marks (`#blockId`, `http(s)`, `mailto`). Publication generation already resolves every one of these into a frozen manifest closure, so reusing that closure is the only way to distinguish a current-content problem from a historical artifact problem.

## Decision

1. **Two read-only operations.** `getDocumentHealth` evaluates current content; `getPublicationHealth` audits one frozen Publication. Both are derived per request, store no result, write no Core event, rotate no version, and never trigger repair, rebuild, activation, unpublish or editorial transition. No migration is added.
2. **Current contexts are explicit and bounded.** One context per Locale WorkingCopy, plus each current `reviewRevision` and `approvedRevision` once (a Revision that is both appears once). Historical Revisions that are no longer current are not scanned. Issues carry an RFC 6901 KDoc pointer and the nearest block ID; contexts and issues are sorted deterministically. Each context returns at most 200 issues with `issuesTruncated`; the summary counts remain complete. Repeating a call on the same UTC day returns identical bytes.
3. **Target resolution follows the published meaning.** A `documentRef` resolves the target variant in the source context Locale and anchors against the target's approved Revision, not its WorkingCopy. Missing, cross-Project and caller-unreadable targets share `target_unavailable` and never expose a title or existence. Archived targets, missing Locale variants, unapproved variants and missing anchors have distinct reasons. `snippetRef` must name an existing approved exact Revision in the Project; an archived Snippet's existing exact Revision remains a valid pin. Assets must exist in the Project with at least one version. `apiRef` requires a non-archived definition, a usable newest Revision and, when supplied, an existing `operationId`; product-version/Site-source selection stays a Publication-context concern because health has no Site draft.
4. **External links are unverified, never broken.** `http(s)` and `mailto` links are not fetched: there is no frozen outbound-fetch policy, and network probing would introduce SSRF, latency and non-determinism. They are reported as `status=unverified`, `reason=external_not_checked`, and excluded from the broken count. Embed providers remain schema-validated and are not link-health items.
5. **Publication health reads only the artifact.** The validator parses the stored immutable manifest and the write-once FAQ payloads, then checks the same closure invariants publication generation enforced: manifest documents and anchors, exact Snippet revisions, pinned Asset versions, pinned API Definition revisions and FAQ payload presence. It never reads current Documents, Snippets, Assets or API Definitions. A later archive, replacement or permission change therefore cannot turn a frozen snapshot into a broken link, and the operation cannot rewrite, rebuild or reactivate the snapshot.
6. **Authorization and masking.** Document health requires Document read; an invisible Document is the same masked 404. Publication health uses the existing `getSitePublication` authorization (Project administrator or Site owner); cross-Site identities are masked 404.
7. **UI scope.** The Document editor shows a compact dependency-health panel with independent loading/error/retry states and an explicit note that the online Publication is a fixed snapshot and external links are not probed. The governance list, filters, dashboard, detail page and "发起复核" action remain P8-T003. No ticket, workflow engine or automatic fix is introduced.

## Alternatives considered

- **Store health results in a table or scheduler.** Rejected: the result depends on current target state and the caller's permissions, so a stored row would leak across principals and drift immediately. The report is cheap enough to derive.
- **Scan every historical Revision.** Rejected: unbounded work and it would present old content as a current problem. Only the current review/approved Revisions are current editorial context.
- **Check outbound links.** Rejected for V1: no frozen fetch policy, SSRF/rate-limit/timeout risk and non-reproducible evidence. The contract labels them unverified instead of silently claiming health.
- **Resolve Publication references against current tables.** Rejected: it would make a later archive or replacement look like a broken old link and invite repairs that rewrite frozen payloads.
- **Fail the whole editor load when health is unavailable.** Rejected: health is diagnostic; it must not block editing or saving. The panel owns its loading/error/retry state.
- **Add a project-level health list now.** Deferred to P8-T003, which owns filters, dashboard counts and "发起复核".

## Consequences

- The health report is auditable but intentionally ephemeral: no schema, event or background job is added.
- A Document can be expired while its references are healthy, or reference-broken while governance is clean; the dimensions stay independent.
- A target's WorkingCopy may contain an anchor that its approved Revision lacks; current health reports the anchor as missing because the Publication funnel pins approved content.
- P8-T003 can reuse `kdocHealthRefs`/the resolver internally or add a project-level aggregate, but must preserve the same masking and frozen-snapshot semantics.
- Callers must display `unverified` separately from `broken`; the summary and UI both exclude external links from the broken count.

## P2-T047 authoring integration

The [document reference picker](../design/document-links-spec.md#3-编辑器交互与权限) uses the Project Document list with a literal keyword filter bound to its permission-generation cursor. A scoped Document detail read masks wrong-Project, missing and unreadable targets. Its optional parent Space lifecycle lets the management editor freeze archived content for a Document-only grant without exposing the Space name or granting Space access. Chapter selection uses the current Locale's approved revision pointer and the existing exact Revision read. Selecting or opening a reference has no effect on dependency-health reports or Publication state.
