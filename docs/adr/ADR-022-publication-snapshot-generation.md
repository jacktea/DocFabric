# ADR-022 — Immutable Publication snapshot generation

- Status: Accepted for P3-T005 implementation
- Date: 2026-10-25
- Basis: approved 2026-10-17 design decisions, ADR-003/016/019/020/021, Publication V1 schema and P3-T005 refinement

A Publication snapshot is one Site's complete immutable release input, not a
build, preview or activation. This task adds `createSitePublication`,
`listSitePublications` and `getSitePublication` on OpenAPI 0.16.0
(39 paths / 68 operations). Generation is a single transaction that locks the
Site row, rereads the draft (sources, navigation, theme, locale policy,
product-version context) and the exact approved state, materializes the
ADR-021 funnel into a Publication Manifest V1 and stores the result
write-once. Build tasks, artifacts, previews, activation and rollback stay
P3-T006..T009; the Site's current-Publication pointer is never touched here
and `activeTokens` stays null until activation exists.

Authorization is the frozen build admission: Project administrator or the
currently admitted Site owner. Creation requires an `Idempotency-Key` with
24-hour exact replay; a fresh key intentionally generates a new snapshot.
Archived Project/Site rejects creation with 409 while reads stay available.
Rejected generations leave no rows, audit or outbox records.

Contract-scope gates reject a generation before any work with 422 pointers in
the closed InputIssue vocabulary: a restricted draft access mode (the
restricted policy contract belongs to Phase 7 and cannot be invented), a
`fallback` policy whose fallback locale differs from the default (the
manifest vocabulary only carries `fallback-to-default`), a public site whose
pinned revisions include a non-Public Audience (administrator risk
confirmation arrives with P3-T011; before it exists, unconfirmed risk never
publishes), route collisions between pinned entries, an `apiRef` block (API
sources are Phase 6), a `snippetRef` whose exact revision is not approved in
the host's actual locale (including inside the transitive snippet closure),
and a `documentRef` to an identity invisible in the same target locale or to
a missing anchor block.

The funnel reuses the ADR-021 model with item-level materialization: source
identities deduplicate, archived Spaces are excluded entirely and recorded in
`resolution.archivedSpaces`, and per enabled target locale each identity pins
its exact `approved_revision` with that revision's frozen applicability —
native visibility, explicit fallback to the default locale whenever the
default publishes (actual=default, fallback=true, never masqueraded), or a
hidden record. The manifest's hidden vocabulary is the coarse
`missing_approved_translation`; the stored summary keeps the precise
hiddenMissingLocale / hiddenNoApprovedRevision / excludedVersionMismatch /
excludedArchivedVariant counts. Snapshot fallback fires whenever the default
locale publishes — wider than the preview's only-missing-approval trigger —
because the frozen manifest-integrity check forbids hiding a
fallback-to-default identity whose default snapshot exists; this deviation is
recorded rather than silently narrowing either rule.

Navigation lowers per target locale: manual groups stay authored intent,
manual pages survive only when their document is visible (unusable or
out-of-pool pages drop and count in `navDroppedPages`), and Collection
references become groups of generated read-only children whose routes claim
the reader paths. Document routes are basePath + locale segment + nav route
(or the document identity when not in navigation); product-version context
records in `productVersion` (null = no filter) instead of the route.

Theme freezes twice: the manifest carries the V1 four-token subset (name =
themePreset, colors from the effective set, the fixed sans baseline since the
product has no font configuration), while the row's `effective_theme` column
keeps the full eight-token set as the future `activeTokens` data source —
loading the extra tokens into the manifest requires explicit schema
versioning, not a silent field addition.

Every KDoc reference block is bound to an exact dependency inside the
snapshot: image/attachment fix the latest asset version at generation time
(replacements never rewrite history) with effective AltText preserving an
explicit override (including the empty string) over the version default;
snippet closures expand recursively with cycle rejection; documentRefs must
resolve inside the same target locale. FAQ and API arrays stay empty — their
sources are Phase 5/6 and are never mocked.

Storage is one `publications` row (migration 0020, 20 migrations / 53 tables)
with the manifest, full effective theme, summary counts and a frozen strong
ETag; BEFORE UPDATE/DELETE triggers make snapshots write-once against trusted
direct SQL too. One metadata-only `publication-snapshot-create` event (target
kind `publication_snapshot`, 24 source kinds / 32 mutation operations) and
its paired audit commit in the same transaction; the event never carries
manifest text. `publication_create_requests` and
`publication_list_snapshots` follow the established durable-replay and
permission-generation cursor patterns.

Validation: real PostgreSQL/HTTP covers authorization, gate rejections with
zero side effects, funnel materialization (native/fallback/hidden classes,
archived-Space exclusion), route claims, immutable bytes under later
approvals/asset replacements/theme edits and direct SQL UPDATE/DELETE,
pointer non-mutation, replay and fresh-key semantics, cursor paging, archive
409-with-reads, event/audit pairing and metadata-only payloads. The
integration harness additionally validates every generated manifest with the
frozen Ajv Publication V1 schema and snapshot-integrity checks, and the real
browser journey repeats generation and immutability assertions through the
UI. Self review is explicitly not independent review.

## Amendment 2026-11-09 (P7-T007) — restricted snapshots on the official path

Phase 7 has delivered the restricted Reader runtime (ADR-041), so the P3-era
"restricted policy contract belongs to Phase 7" scope gate is retired. The
snapshot admission now accepts both `public` and `restricted` draft access
modes; the manifest's `site.access.mode` always records the draft mode of the
generation instead of the former hardcoded `public`. The public-site Audience
risk gate is unchanged and remains scoped to `draft.AccessMode == "public"`:
a restricted publication does not require the administrator risk
confirmation and may carry non-Public classifications because every request is
authorized live against Organization membership and the inherited Project
role. The Preview generator reuses this same snapshot admission (ADR-024), so
a restricted draft preview is valid, freezes `mode=restricted` and remains an
authenticated candidate that never activates or serves anonymously.

Publication V1 is revised additively for this model: a restricted `access`
object requires only `mode: "restricted"`; `policy` is retained as optional
metadata with its frozen `{policyId, revision}` shape but is explicitly not an
authorization input and not a Site ACL. The official generation path writes no
invented policy identity; access decisions stay in ADR-041's runtime gate. A
manifest carrying a restricted mode is therefore valid without a policy
object, and the predecessor integration assertion that expected a 422
`/accessMode` rejection is updated to the official 201 plus a
`site.access.mode=restricted` assertion. `RollbackPolicy.access.mode` in
OpenAPI 0.46.0 likewise accepts `public | restricted` so the activation and
rollback comparison responses can be contract-validated for private Sites.
