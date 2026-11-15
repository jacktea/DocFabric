# P8-T001 — Self-review record

- Date: 2026-11-15
- Reviewer: ZCode (deepseek-v4.1-flash), same executor
- Nature: **自审（self-review），非独立审查**
- Scope: P8-T001 working-tree diff against `92eb8b4`; contract/migration/server/admin/evidence/docs
- Verdict: **self_review_passed** with no unresolved blocking finding

## Reviewed

1. **Contract and migration**: OpenAPI path/schema/version, operation ids, request/response required fields, `BusinessDate` format, additive fixture cases and protocol exchanges, migration 0042 and manifest; `pnpm validate-contracts` 0, `pnpm codegen:check` 0, `pnpm db:smoke` 0 (42/113), `pnpm db:constraints` 0.
2. **Server semantics**: read/edit separation, masked 404, archived 409, 412/422/428 paths, owner membership validation, real-date validation, UTC boundary rules, no-op behavior, ETag exclusion of derived annotations, `metadata_version` rotation, event/audit operation, no search reindex admission. Covered by `TestDocumentGovernanceIntegration` in `pnpm core:integration` (0).
3. **Independence**: governance update does not alter editorial state, approved Revision bytes, Site Draft, Publication snapshot bytes/head/build counts, or public reader bytes; verified with an official Site → Publication → real Worker build → official activation path.
4. **Admin**: HTTP/fixture service parity, session guards (viewer/frozen/conflict/422), owner fallback for a stale roster entry, loading/empty/error feedback, keyboard focus, 390px drawer. `pnpm --dir apps/admin-web test` 447 pass; `pnpm --dir apps/admin-web lint` 0; `P8-T001-ui-check.mjs` 0 with 6 screenshots.
5. **Docs/status**: Issue execution record, registry state/evidence, STATUS/README/Phase 8 README/DEPENDENCIES, ADR-044 and ADR index; evidence ledger and logs.

## Findings fixed during review

- Core Events V1 operation enum did not admit `document-governance-update`; added it and updated the search-projection operation count (59 → 60).
- Protocol fixtures for governance PUT lacked `If-Match`/body where the strict generated binding requires them; corrected and revalidated.
- `scripts/core-integration.mjs` test whitelist did not include `DocumentGovernance`; added.
- Migration version expectation in `scripts/db-migrate.test.mjs` still ended at 41; added 42.
- Governed test ordering: the governance suite was moved to a `zzz...` file so its official publication creation does not perturb predecessor global publication counts.
- Governance validation errors (400/422) were initially treated like fatal session failures; the session now keeps the panel editable for correctable input while still blocking 401/403/404/409/412.

## Known limitations (not defects against the frozen scope)

- Root `pnpm lint` exits 1 only because `pnpm-lock.yaml` is flagged by Prettier; the lockfile is unchanged from HEAD (`git diff` empty) and is pre-existing baseline drift. This is recorded as unverified, not passed.
- No independent review; self-review only.
- UI browser evidence is Chromium fixture mode; real-Core API/permission/publication evidence is the Go integration suite. Screenshots do not prove permission or publication atomicity.
- 180-day automatic review cycles, governance lists/filters/发起复核, broken links and analytics remain out of scope (P8-T002/P8-T003/P8-T004/P8-T005).
