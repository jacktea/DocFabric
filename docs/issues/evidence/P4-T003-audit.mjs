// Fixed admitted P4-T003 baseline audit. Historical inputs cannot be silently
// weakened. Run from the repository root after delivery (工作区含未提交交付物).
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";

const baseline = "f095d7b0331b0d2d4941e3faf6ed72455d8d56a6";
const cwd = process.cwd();

const git = (...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 128 << 20,
  }).trim();

const old = (f) =>
  execFileSync("git", ["show", baseline + ":" + f], {
    cwd,
    encoding: "buffer",
    maxBuffer: 128 << 20,
  });

const json = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

// P4-T002 + P4-T003 delivered untracked files
const added = new Set([
  // P4-T002
  "backend/migrations/0027_admin_search_projection.sql",
  "backend/internal/search/classification.go",
  "backend/internal/search/document.go",
  "backend/internal/search/meili.go",
  "backend/internal/search/project.go",
  "backend/internal/search/search_test.go",
  "backend/internal/search/text.go",
  "backend/internal/search/validate.go",
  "backend/internal/worker/search_projection.go",
  "backend/cmd/admin-search-rebuild/main.go",
  "packages/search-projection-schema/fixtures/admin-with-engine-key.json",
  "packages/search-projection-schema/fixtures/admin-engine-key-mismatch.json",
  "scripts/admin-search-core.mjs",
  "docs/issues/evidence/P4-T002.md",
  "docs/issues/evidence/P4-T002-audit.mjs",
  "docs/issues/evidence/P4-T002-commands.json",
  "docs/issues/evidence/P4-T002-review.md",
  "docs/issues/handoffs/P4-T003-next-session.md",
  // P4-T003
  "backend/internal/core/search.go",
  "apps/admin-web/src/components/search/ProjectSearchView.tsx",
  "apps/admin-web/src/services/searchService.ts",
  "apps/admin-web/src/tests/project-search.test.ts",
  "scripts/admin-search-query-core.mjs",
  "scripts/admin-search-browser.mjs",
  "docs/issues/evidence/P4-T003.md",
  "docs/issues/evidence/P4-T003-audit.mjs",
  "docs/issues/evidence/P4-T003-commands.json",
  "docs/issues/evidence/P4-T003-review.md",
  "docs/issues/handoffs/P4-T004-next-session.md",
  "docs/issues/evidence/screenshots/P4-T003-report.json",
  "docs/issues/evidence/screenshots/P4-T003-search-desktop-initial.png",
  "docs/issues/evidence/screenshots/P4-T003-search-desktop-results.png",
  "docs/issues/evidence/screenshots/P4-T003-search-desktop-filter-chip.png",
  "docs/issues/evidence/screenshots/P4-T003-search-desktop-empty.png",
  "docs/issues/evidence/screenshots/P4-T003-search-desktop-error-retry.png",
  "docs/issues/evidence/screenshots/P4-T003-search-desktop-loading.png",
  "docs/issues/evidence/screenshots/P4-T003-search-tablet-1024.png",
  "docs/issues/evidence/screenshots/P4-T003-search-mobile-768.png",
]);

const modified = new Set([
  "STATUS.md",
  "api/PROTOCOL.md",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/openapi.yaml",
  "apps/admin-web/src/components/layout/TopBar.tsx",
  "apps/admin-web/src/components/shell/ProjectAppShell.tsx",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "backend/cmd/worker/main.go",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/core/core.go",
  "backend/internal/core/core_test.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/server/config.go",
  "backend/internal/server/projects_integration_test.go",
  "backend/internal/server/server.go",
  "backend/internal/worker/config.go",
  "backend/internal/worker/config_test.go",
  "backend/migrations/manifest.json",
  "docs/adr/ADR-030-search-projection-isolation.md",
  "docs/issues/phase-4/P4-T002.md",
  "docs/issues/phase-4/P4-T003.md",
  "docs/issues/phase-4/README.md",
  "docs/issues/registry.json",
  "packages/core-client/src/schema.gen.ts",
  "packages/search-projection-schema/README.md",
  "packages/search-projection-schema/admin-document.schema.json",
  "packages/search-projection-schema/fixtures/cases.json",
  "packages/search-projection-schema/manifest.json",
  "scripts/api-protocol.mjs",
  "scripts/api-protocol.test.mjs",
  "scripts/db-constraints.mjs",
  "scripts/db-migrate.test.mjs",
  "scripts/db-smoke.mjs",
  "scripts/openapi-contract.mjs",
  "scripts/openapi-contract.test.mjs",
  "scripts/search-projection-contract.mjs",
  "scripts/search-projection-contract.test.mjs",
  "scripts/worker-smoke.mjs",
  "tools/codegen/manifest.json",
]);

const owned = (f) =>
  added.has(f) ||
  modified.has(f) ||
  /^docs\/issues\/evidence\/logs\/P4-T002\/[0-9a-z-]+\.log$/.test(f) ||
  /^docs\/issues\/evidence\/logs\/P4-T003\/[0-9a-z-]+\.log$/.test(f);

assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-4-search");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);

// Registry verification: only P4-T002 (from predecessor) and P4-T003 drift.
const before = JSON.parse(old("docs/issues/registry.json"));
const after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at", "scope"].includes(k),
)) {
  assert.deepEqual(after[key], before[key], key);
}
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter(
  (i) => !["P4-T002", "P4-T003"].includes(i.id),
)) {
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
}

const target = after.issues.find((i) => i.id === "P4-T003");
const prior = before.issues.find((i) => i.id === "P4-T003");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
)) {
  assert.deepEqual(target[k], prior[k], k);
}
assert.equal(target.specification, "execution");
assert.deepEqual(target.depends_on, ["P1-EXIT", "P4-T002"]);
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") {
  assert.equal(target.review, "self_review_passed");
}

// Every gate keeps its frozen prerequisites and status.
for (const gate of before.gates) {
  assert.deepEqual(
    after.gates.find((g) => g.id === gate.id),
    gate,
    gate.id,
  );
}

// Frozen migrations: exactly 27 ordered migrations, byte-identical to predecessor
const migrationManifest = json("backend/migrations/manifest.json");
assert.equal(migrationManifest.files.length, 27, "P4-T003 introduces no new migrations");
assert.equal(migrationManifest.files.at(-1), "0027_admin_search_projection.sql");

// OpenAPI surface: additive 0.25.0, 90 operations (+1 searchProject), 58 paths (+1 /projects/{projectId}/search)
const api = await SwaggerParser.parse("api/openapi.yaml");
const ops = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
    .map(([, v]) => v.operationId),
);
assert.equal(ops.length, 90, "P4-T003 adds exactly searchProject operation");
assert(ops.includes("searchProject"), "searchProject operation must be present");
assert.equal(Object.keys(api.paths).length, 58, "P4-T003 adds /projects/{projectId}/search path");
assert(
  api.paths["/projects/{projectId}/search"]?.get?.operationId === "searchProject",
  "searchProject path binding",
);
assert.equal(api.info.version, "0.25.0");

// Search projection isolation:
const manifest = json("packages/search-projection-schema/manifest.json");
assert.equal(manifest.isolation.sharedIndex, false);
assert.equal(manifest.isolation.sharedDocumentSchema, false);
assert.equal(manifest.isolation.sharedQueryEntry, false);
assert.equal(manifest.isolation.crossIndexWrites, "forbidden");
assert.equal(manifest.browserAccess.direct, false);

const adminProj = manifest.projections.find((p) => p.projection === "admin");
const readerProj = manifest.projections.find((p) => p.projection === "reader");
assert.equal(adminProj.queryEntry.httpContract, "searchProject");
assert.equal(readerProj.queryEntry.httpContract, "not-delivered-in-p4-t001");
assert.deepEqual(manifest.delivery.queryHandler, { admin: true, reader: false });
assert.deepEqual(manifest.delivery.deferredTo, {
  admin: [],
  reader: ["P4-T004", "P4-T005"],
});

// UI screenshots verification
const screenshots = [
  "P4-T003-search-desktop-initial.png",
  "P4-T003-search-desktop-results.png",
  "P4-T003-search-desktop-filter-chip.png",
  "P4-T003-search-desktop-empty.png",
  "P4-T003-search-desktop-error-retry.png",
  "P4-T003-search-desktop-loading.png",
  "P4-T003-search-tablet-1024.png",
  "P4-T003-search-mobile-768.png",
];
for (const s of screenshots) {
  const p = `docs/issues/evidence/screenshots/${s}`;
  assert(fs.existsSync(p), `missing screenshot ${s}`);
  assert(fs.statSync(p).size > 0, `empty screenshot ${s}`);
}
const report = json("docs/issues/evidence/screenshots/P4-T003-report.json");
assert(Array.isArray(report));
assert.equal(report.length, 8);
for (const item of report) {
  assert(item.file && fs.existsSync(item.file), `missing file ${item.file}`);
  assert(item.sizeBytes > 0, `empty file ${item.file}`);
}

// Historical files outside the admitted set stay byte-identical.
let protectedFiles = 0;
for (const line of git("ls-tree", "-r", baseline).split("\n")) {
  const [m, f] = line.split("\t");
  if (owned(f)) continue;
  assert(fs.existsSync(f), "deleted protected " + f);
  const b = fs.readFileSync(f);
  assert.equal(
    createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex"),
    m.split(" ")[2],
    "modified protected " + f,
  );
  protectedFiles++;
}

// Other Phase 4 issues and the frozen gates are untouched.
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const f of changed) {
  assert(owned(f), "unowned " + f);
}

// Evidence ledger: every required command ran with exitCode 0
const ledger = json("docs/issues/evidence/P4-T003-commands.json");
assert(Array.isArray(ledger) && ledger.length > 0);
for (const entry of ledger) {
  assert.equal(entry.cwd, cwd, "ledger cwd " + entry.command);
  assert(entry.command.length > 0);
  assert.equal(typeof entry.exitCode, "number");
  if (entry.log) assert(fs.existsSync(entry.log), "missing log " + entry.log);
}

for (const cmd of [
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "pnpm db:smoke",
  "pnpm db:constraints",
  "pnpm server:smoke",
  "pnpm worker:smoke",
  "pnpm core:integration",
  "node scripts/admin-search-query-core.mjs",
  "node scripts/admin-search-browser.mjs",
]) {
  const e = ledger
    .filter((entry) =>
      entry.command
        .split("&&")
        .map((c) => c.trim())
        .some((c) => c.includes(cmd)),
    )
    .at(-1);
  assert(e, `missing command in ledger: ${cmd}`);
  assert.equal(e.exitCode, 0, `latest check ${cmd}`);
  assert(e.log, `log path recorded for ${cmd}`);
}

// Pre-claim & Post-claim baseline audit recorded honestly
const preClaim = ledger
  .filter((entry) => entry.command.includes("P4-T002-audit.mjs"))
  .map((entry) => entry.exitCode);
assert(preClaim.includes(0), "pre-claim baseline audit must be recorded exit 0");
assert(preClaim.includes(1), "post-claim baseline audit failure must be recorded honestly");

// Real Core integration log assertions
const queryCoreLog = fs.readFileSync(
  "docs/issues/evidence/logs/P4-T003/008-admin-search-query-core.log",
  "utf8",
);
for (const line of [
  "PASS: Chinese full-text query hit with <mark> highlights verified",
  "PASS: All four editorial states present in admin query results",
  "PASS: Filters and Facets match truth exactly",
  "PASS: Pagination offset and limit operate cleanly",
  "PASS: Member search accurately trims forbidden space and forbidden document; total & facets zero-leakage verified",
  "PASS: Space permission revocation takes effect instantly on query time with zero index modification",
  "PASS: Project access denial is isomorphic to non-existent project (404)",
  "PASS: Honest 503 SEARCH_UNAVAILABLE returned when search engine is unreachable",
  "=== ALL REAL SEARCH QUERY INTEGRATION SCENARIOS PASSED ===",
]) {
  assert(queryCoreLog.includes(line), "integration log missing line: " + line);
}

// Evidence documentation checks
const evidence = fs.readFileSync("docs/issues/evidence/P4-T003.md", "utf8");
for (const term of [
  "0.25.0",
  "90 操作",
  "searchProject",
  "自审",
  "503",
  "零泄露",
]) {
  assert(evidence.includes(term), "evidence must state " + term);
}

const review = fs.readFileSync("docs/issues/evidence/P4-T003-review.md", "utf8");
assert(review.includes("自审"), "review must state 自审");

const handoff = fs.readFileSync("docs/issues/handoffs/P4-T004-next-session.md", "utf8");
assert(handoff.includes("P4-T004"), "handoff must prepare P4-T004");

console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: target.status,
    review: target.review,
    changedFiles: changed.size,
    protectedFiles,
    otherIssuesPreserved: before.issues.length - 2,
    otherGatesPreserved: before.gates.length,
    totalMigrations: migrationManifest.files.length,
    operations: ops.length,
    paths: Object.keys(api.paths).length,
    ledgerEntries: ledger.length,
  }),
);
