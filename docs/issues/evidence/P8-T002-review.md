# P8-T002 — Self-review record

- Date: 2026-11-15
- Reviewer: ZCode (deepseek-v4.1-flash), same executor
- Nature: **自审（self-review），非独立审查**
- Scope: P8-T002 working-tree diff against `f663a26`; contract/fixtures/server/admin/evidence/docs
- Verdict: **self_review_passed** with no unresolved blocking finding

## Reviewed

1. **Contract**: OpenAPI 0.54.0 / 166 operations, two read-only paths, closed reason/type/status enums, required fields, nullable anchor/operationId, 200-item issue cap and complete summary; `pnpm validate-contracts` 0 (cases 509 / protocol 1177), `pnpm codegen:check` 0, generated Go/TS/replay/manifest reproducible.
2. **Server semantics**: Document read gate with masked 404; WorkingCopy + current review/approved Revision contexts with dedupe and deterministic order; KDoc pointer/block locator; target resolution for document/snippet/asset/api/block-link/external; `target_unavailable` masking; archive/locale/unapproved/anchor/revision/operation reasons; external `unverified` excluded from broken; same-day byte idempotency; no migration/event/storage; Publication health reads only the frozen manifest and write-once FAQ payloads. Covered by `TestDocumentHealthIntegration` four subtests plus two Go unit tests.
3. **Independence and historical protection**: official Site → Source → Publication → real Worker build → official activation, then official document-variant and API-definition archive. Current health changes; Publication health, manifest bytes, Active head, anonymous reader bytes, publication/build/intent/activation/payload counts and event set stay unchanged.
4. **Admin**: HTTP/fixture parity, `getHealth` isolated loading/error/retry state, context and reason labels, unverified-vs-broken separation, viewer/archived readability, keyboard retry focus, 390px drawer. `pnpm --dir apps/admin-web test` 451 pass; `pnpm --dir apps/admin-web lint` 0; `P8-T002-ui-check.mjs` 0 with 4 screenshots.
5. **Docs/status**: Issue execution record, registry state/evidence/owner/baseline, STATUS/README/Phase 8 README/DEPENDENCIES, ADR-045 and ADR index; evidence ledger and logs.

## Findings fixed during review

- `publication-health-get` was initially routed into the generated Core API fallback without a `projectWire` context; added it to the custom route recognition and operation dispatch, then re-ran the real-stack suite.
- `PublicationHealth.issues` and `DocumentHealth` arrays could marshal as `null` when empty; initialized slices so the formal array contract is always satisfied.
- Health resolver initially swallowed database errors as `target_unavailable`; refactored to return errors and fail the request instead of falsely marking a target broken.
- Publication manifest bodies could be nil in a corrupted artifact; `checkBindings` now normalizes nil bodies before anchor lookup instead of risking a panic.
- `scripts/core-integration.mjs` test whitelist and OpenAPI/protocol fixture count expectations needed the new operations (166/509/1177).
- Fixture health-error was masked by React StrictMode's double effect; the fixture now fails persistently so the UI error state is honest, and retry remains explicit.
- Test seed ordering had to create variants before revisions (FK) and apply approved/review pointers after revisions, then cast the `core_editorial_state` enum; the target Document also had to live in the pinned Publication source Space.

## Known limitations (not defects against the frozen scope)

- Root `pnpm lint` exits 1 only because `pnpm-lock.yaml` is flagged by Prettier; the lockfile is unchanged from HEAD (`git diff` empty) and is pre-existing baseline drift. This is recorded as unverified, not passed.
- No independent review; self-review only.
- External `http(s)`/`mailto` links are deliberately not fetched and remain `unverified`; this is a product boundary, not a skipped test.
- UI browser evidence is Chromium fixture mode; real-Core API/permission/publication evidence is the Go integration suite. Screenshots do not prove permission or publication atomicity.
- Project-level governance list/filters/dashboard/发起复核 (P8-T003) and analytics (P8-T004/P8-T005) remain out of scope.
