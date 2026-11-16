# ADR-024 — Authenticated Site draft previews and expiry

- Status: Accepted for P3-T007 implementation; amended 2026-10-30 for the P3-T013 additive summary list
- Date: 2026-10-27
- Basis: ADR-003/007/019/020/021/022/023, frozen preview design and state matrix

A preview is an authenticated, immutable context around one newly generated
Publication snapshot. It is neither a successful build nor an Active Publication.
`createSitePreview` accepts `{}` and a 24-hour principal/Site scoped idempotency
key. Core generates a snapshot via the existing ADR-022 generator and stores its
preview context in the same transaction. Internal generation uses a separate,
random snapshot request key, so the public snapshot and preview key namespaces
cannot collide. The two metadata-only events retain their actual operations:
publication-snapshot-create and site-preview-create. Rejection rolls back both.
Migration 0022 adds immutable `site_previews` and `site_preview_requests`; the
snapshot/Site/Project association is checked even for trusted direct SQL.

`getSitePreview` rechecks current Project membership and administrator/current
Site-owner admission before returning any manifest/title/count. Unknown or foreign
Site/preview identities are masked. No bearer link, anonymous preview route or
stored authorization grant exists. Every response is no-store. GET can read
historical snapshots after archive, with stale reasons; reparse/build are frozen.

The context stores a digest of the Site metadata token plus sources/navigation/
theme metadata tokens, the Project and Site lifecycle, Organization permission
generation and an immutable Core-audit content count. Content includes Space,
Collection/membership, Document/WorkingCopy/Revision/editorial, Snippet and Asset
changes across the Project. This deliberately conservative project-wide invalidation
also notices newly eligible identities, missing translations and draft edits;
it does not claim a minimal dependency graph. Organization/Project locking shared
with all Core mutations keeps capture, reads and guarded queueing consistent.
Audit counters count committed immutable records, not timestamp maxima, Outbox
attempts or delivery order. Publication/build/preview creation does not invalidate
previews. Project default Locale/product-version edits do not change an existing
Site or invalidate it. Permission changes invalidate the context and each read also
rechecks actual current admission; stale is never a substitute for authorization.
Trusted bootstrap SQL without Core change context is outside the product mutation
boundary, as in ADR-019; such SQL is not a supported editor API.

Expiry is computed on each authenticated read, not written back. An old context
never adopts a new snapshot or changes any draft. Refresh creates a new context
and new snapshot. Idempotent replay preserves the exact identity and recomputes
current expiry (it may now be stale); a fresh key is required to reparse. UI polls
while visible and rechecks on focus/visibility; a stale result retains the old
read-only content with a warning. A failed reparse preserves the old context as
unverified and cannot leave its build action enabled.

`createSitePreviewBuild` accepts `{}` and an idempotency key and, under the same
locks, rejects stale contexts with 409 PREVIEW_STALE before delegating to the
existing exact-snapshot queue. The event is publication-build-create. Success
returns a queued build for this exact snapshot; it never activates or updates
activeTokens. The existing explicit snapshot-build API intentionally still builds
historical immutable input, without asserting current draft/preview qualification.
Future activation must implement its own exact-candidate admission in T008.

`getSitePreviewAssetContent` permits only an Asset pinned in this context and
reads its exact stored version from RustFS. Size, media type and digest must match
the frozen Manifest and immutable version metadata; missing/corrupt bytes are 503.
The preview UI consumes only that Manifest, fixed Snippets and these authenticated
resource bytes. React escapes text; links use the approved safe URL schemes;
no arbitrary HTML, latest lookup, external script, public route, storage key or
credential is embedded in preview content. The UI follows the approved split
reader/Inspector layout, including Locale, exact revision, warnings and expiry.
It is a restricted draft reader, not the static public Reader delivered in T010.
FAQ/API sources, activation, auto-activation, rollback, search and retention tooling
remain their owning Issues. Self-review is explicitly not independent review.

## Amendment (2026-10-30, P3-T013)

`getSitePreviews` (OpenAPI 0.24.0) adds one read-only `GET` on the existing
`/sites/{siteId}/previews` path, admitted exactly like every other preview
read (current Project administrator or current Site owner, rechecked per
request). It returns identity summaries (`SitePreviewSummary`: ids, creator,
`createdAt`, `stale`, `staleReasons`) in ascending identity order, with
staleness derived per read from the same stored digests as the single read;
the frozen snapshot bodies stay exclusive to `getSitePreview`. The list is a
plain full read without cursor: preview records are immutable, never deleted
by this read, and per-Site volumes are bounded by explicit user action. The
motivation is derivation, not a second write path: the first-use onboarding
must decide "has this Site ever previewed" from real Core state instead of
inventing a parallel progress store, and no historical operation enumerated
preview records. No new events, migrations or writes; the summaries cannot
activate a Site or replace the exact single-preview semantics above.

## Amendment (2026-11-16, P3-T015)

OpenAPI 0.59.0 extends the 422 response of `createSitePreview` and
`createSitePublication` with `PublicationReferenceProblem`. Both operations
check block `documentRef` occurrences against the same Site source, product
version and Locale funnel used to pin candidate bodies. A visible source gets
its exact revision, actual/target Locale, block ID and KDoc pointer. An absent,
out-of-Project or unreadable target has a single masked reason. Unreadable
sources contribute no rows or truncation signal. The response exposes at most
100 authorized occurrences. Content-health reports remain independently scoped
under ADR-045.

The preview build endpoint still rejects a stale context before queueing. The
Worker validates the actual stored manifest and digest-checked FAQ payloads
for one binding per document reference and for presence of the pinned target
and anchor. The exact-snapshot build endpoint continues to accept historical
immutable input under its existing admission rules. A reference failure in the
Worker records `SNAPSHOT_INVALID` before creating a build artifact.

A preview document link retains the authenticated Site and Preview identities
in the console route, plus the selected document route and anchor. The reader
link uses the current artifact's route and anchor. The console and reader open
enclosing details and focus the rendered anchor. A subsequent reader request
follows the current serving boundary. After activation an old route may return
404, and rollback can restore a retained route.
