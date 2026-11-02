// Fixed admitted P4-T002 baseline. Historical inputs cannot be silently
// weakened. Run from the repository root after delivery (工作区含未提交交付物).
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "f095d7b0331b0d2d4941e3faf6ed72455d8d56a6",
  cwd = process.cwd();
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
// P4-T002 delivers the admin projection writer, its consumer, the rebuild
// command, one migration, the Go dual-end tests and the real integration
// script, plus the additive engine-key extension and the docs that record it.
const added = new Set([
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
]);
const modified = new Set([
  "STATUS.md",
  "backend/cmd/worker/main.go",
  "backend/internal/worker/config.go",
  "backend/internal/worker/config_test.go",
  "backend/migrations/manifest.json",
  "docs/adr/ADR-030-search-projection-isolation.md",
  "docs/issues/phase-4/P4-T002.md",
  "docs/issues/phase-4/README.md",
  "docs/issues/registry.json",
  "packages/search-projection-schema/README.md",
  "packages/search-projection-schema/admin-document.schema.json",
  "packages/search-projection-schema/fixtures/cases.json",
  "packages/search-projection-schema/manifest.json",
  "scripts/db-constraints.mjs",
  "scripts/db-migrate.test.mjs",
  "scripts/db-smoke.mjs",
  "scripts/search-projection-contract.mjs",
  "scripts/search-projection-contract.test.mjs",
  "scripts/worker-smoke.mjs",
]);
const owned = (f) =>
  added.has(f) ||
  modified.has(f) ||
  /^docs\/issues\/evidence\/logs\/P4-T002\/[0-9a-z-]+\.log$/.test(f);
assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-4-search");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
// Registry: only the target issue and its metadata may drift.
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at", "scope"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter((i) => i.id !== "P4-T002"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P4-T002"),
  prior = before.issues.find((i) => i.id === "P4-T002");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.deepEqual(target.depends_on, ["P1-EXIT", "P4-T001"]);
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
// Every gate keeps its frozen prerequisites and status.
for (const gate of before.gates)
  assert.deepEqual(
    after.gates.find((g) => g.id === gate.id),
    gate,
    gate.id,
  );
// The frozen contract surface is byte-identical; only the additive engine-key
// extension may touch the search projection contract.
for (const f of [
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/events/change.schema.json",
  "api/events/audit.schema.json",
  "api/events/fixtures.json",
  "packages/kdoc-schema/schema.json",
  "packages/publication-schema/schema.json",
])
  assert.deepEqual(fs.readFileSync(f), old(f), f + " must stay unchanged");
// Historical fixtures stay byte-identical; the two engine-key cases are new.
for (const f of [
  "packages/search-projection-schema/fixtures/admin-draft.json",
  "packages/search-projection-schema/fixtures/admin-in-review.json",
  "packages/search-projection-schema/fixtures/admin-approved.json",
  "packages/search-projection-schema/fixtures/admin-archived.json",
  "packages/search-projection-schema/fixtures/admin-key-mismatch.json",
  "packages/search-projection-schema/fixtures/admin-in-review-missing-target.json",
  "packages/search-projection-schema/fixtures/reader-published.json",
  "packages/search-projection-schema/fixtures/reader-fallback.json",
  "packages/search-projection-schema/fixtures/reader-key-mismatch.json",
  "packages/search-projection-schema/fixtures/reader-locale-fallback-mismatch.json",
  "packages/search-projection-schema/fixtures/reader-with-editorial-state.json",
])
  assert.deepEqual(fs.readFileSync(f), old(f), f + " must stay unchanged");
// The 26 frozen migrations stay byte-identical; exactly one migration is added.
const migrationManifest = json("backend/migrations/manifest.json");
assert.equal(migrationManifest.files.length, 27, "P4-T002 adds migration 0027");
assert.equal(
  migrationManifest.files.at(-1),
  "0027_admin_search_projection.sql",
);
const frozenMigrations = JSON.parse(
  old("backend/migrations/manifest.json"),
).files;
for (const f of frozenMigrations)
  assert.deepEqual(
    fs.readFileSync("backend/migrations/" + f),
    old("backend/migrations/" + f),
    f + " must stay unchanged",
  );
const migrationSQL = fs.readFileSync(
  "backend/migrations/0027_admin_search_projection.sql",
  "utf8",
);
assert.match(migrationSQL, /CREATE TABLE search_projection_inbox/);
// The inbox must not carry the cross-connection foreign key that deadlocks
// the worker against its own claim transaction.
assert.doesNotMatch(
  migrationSQL,
  /references outbox_events/i,
  "search_projection_inbox.event_id must not carry an outbox FK",
);
// OpenAPI surface unchanged: no query placeholder was smuggled in.
const api = await SwaggerParser.parse("api/openapi.yaml");
const ops = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
    .map(([, v]) => v.operationId),
);
assert.equal(ops.length, 89, "P4-T002 adds no HTTP operation");
assert.equal(Object.keys(api.paths).length, 57);
assert.equal(api.info.version, "0.24.0");
// The isolation manifest may not be weakened: full classification, no
// publication kind among admin triggers, permission kinds unindexed, and the
// delivery facts pinned.
const manifest = json("packages/search-projection-schema/manifest.json");
assert.equal(manifest.isolation.sharedIndex, false);
assert.equal(manifest.isolation.sharedDocumentSchema, false);
assert.equal(manifest.isolation.sharedQueryEntry, false);
assert.equal(manifest.isolation.crossIndexWrites, "forbidden");
assert.equal(manifest.browserAccess.direct, false);
assert.notEqual(
  manifest.projections[0].index.uid,
  manifest.projections[1].index.uid,
);
const adminProjection = manifest.projections.find(
  (p) => p.projection === "admin",
);
const readerProjection = manifest.projections.find(
  (p) => p.projection === "reader",
);
const changeSchema = json("api/events/change.schema.json");
const kinds = changeSchema.properties.target.properties.kind.enum;
assert.equal(adminProjection.eventClassification.length, 31);
assert.deepEqual(
  adminProjection.eventClassification.map((e) => e.kind).sort(),
  [...kinds].sort(),
);
const adminTriggers = adminProjection.eventClassification
  .filter((e) => e.role === "trigger")
  .map((e) => e.kind)
  .sort();
assert.deepEqual(adminTriggers, [
  "collection",
  "collection_membership",
  "document",
  "document_revision",
  "document_variant",
  "document_working_copy",
  "editorial_decision",
  "project_version",
  "space",
]);
for (const e of adminProjection.eventClassification)
  if (e.kind.startsWith("publication_") || e.kind.startsWith("site_"))
    assert.notEqual(e.role, "trigger", "admin must not follow " + e.kind);
for (const kind of ["project_membership", "space_grant", "document_grant"])
  assert.equal(
    adminProjection.eventClassification.find((e) => e.kind === kind).role,
    "permission",
  );
assert.equal(adminProjection.permissionReindex, false);
assert.equal(adminProjection.accessContext.resolvedAt, "query-time");
assert.equal(adminProjection.accessContext.staleIndexNeverAuthorizes, true);
assert.deepEqual(manifest.delivery.indexWrite, { admin: true, reader: false });
assert.equal(manifest.delivery.queryHandler, false);
assert.deepEqual(manifest.delivery.consumers, ["admin-search-projection-v1"]);
assert.deepEqual(manifest.delivery.deferredTo, {
  admin: ["P4-T003"],
  reader: ["P4-T004", "P4-T005"],
});
for (const projection of [adminProjection, readerProjection])
  assert.equal(projection.queryEntry.httpContract, "not-delivered-in-p4-t001");
// The engine key is additive: documentKey keeps its colon namespace, indexId is
// optional and the primary key moved to it.
assert.equal(adminProjection.index.primaryKey, "indexId");
assert.equal(adminProjection.index.logicalKey, "documentKey");
const adminSchema = json(
  "packages/search-projection-schema/admin-document.schema.json",
);
assert.equal(adminSchema.additionalProperties, false);
assert.match(adminSchema.properties.documentKey.pattern, /^\^adm:/);
assert.match(adminSchema.properties.indexId.pattern, /\^adm-/);
assert(!adminSchema.required.includes("indexId"), "indexId must stay optional");
assert.equal(
  json("packages/search-projection-schema/fixtures/cases.json").entries.length,
  15,
);
// The writer exists and is wired: consumer + rebuild + worker registration.
const consumer = fs.readFileSync(
  "backend/internal/worker/search_projection.go",
  "utf8",
);
assert.match(consumer, /AdminSearchProjectionHandler/);
assert.match(consumer, /RouteCoreChange/);
assert.match(consumer, /search_projection_inbox/);
const workerMain = fs.readFileSync("backend/cmd/worker/main.go", "utf8");
assert.match(workerMain, /RouteCoreChange\(/);
assert.match(workerMain, /AdminSearchProjectionHandler\(/);
assert.match(workerMain, /search\.NewMeili\(/);
const config = fs.readFileSync("backend/internal/worker/config.go", "utf8");
assert.match(config, /DOCFABRIC_MEILISEARCH_URL/);
assert.match(config, /DOCFABRIC_MEILISEARCH_API_KEY/);
const rebuild = fs.readFileSync(
  "backend/cmd/admin-search-rebuild/main.go",
  "utf8",
);
assert.match(rebuild, /ReconcileProject/);
const classification = fs.readFileSync(
  "backend/internal/search/classification.go",
  "utf8",
);
assert.match(classification, /admin-search-projection-v1/);
assert.match(classification, /docfabric_admin_v1/);
const dualEnd = fs.readFileSync(
  "backend/internal/search/search_test.go",
  "utf8",
);
assert.match(dualEnd, /cases\.json/);
assert.match(dualEnd, /manifest\.json/);
// The smoke harnesses were synced: new table + required search configuration.
assert.match(
  fs.readFileSync("scripts/db-smoke.mjs", "utf8"),
  /search_projection_inbox/,
);
assert.match(fs.readFileSync("scripts/db-smoke.mjs", "utf8"), /\\b72\\b/);
assert.match(
  fs.readFileSync("scripts/worker-smoke.mjs", "utf8"),
  /DOCFABRIC_MEILISEARCH_URL/,
);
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
for (const f of changed) assert(owned(f), "unowned " + f);
// Evidence ledger: every required root command ran from the repo root with 0.
const ledger = json("docs/issues/evidence/P4-T002-commands.json");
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
  "node scripts/admin-search-core.mjs",
]) {
  const e = ledger
    .filter((entry) =>
      entry.command
        .split("&&")
        .map((c) => c.trim())
        .includes(cmd),
    )
    .at(-1);
  assert.equal(e?.exitCode, 0, "latest check " + cmd);
  assert(e.log, "log path recorded for " + cmd);
}
// The baseline audit was recorded twice, before and after the claim.
const preClaim = ledger
  .filter((entry) => entry.command.includes("P4-T001-audit.mjs"))
  .map((entry) => entry.exitCode);
assert(
  preClaim.includes(0),
  "pre-claim baseline audit must be recorded exit 0",
);
assert(
  preClaim.includes(1),
  "post-claim baseline audit failure must be recorded honestly",
);
// The real integration run really passed, with its positive evidence lines.
const integrationEntry = ledger
  .filter((entry) => entry.command.includes("admin-search-core.mjs"))
  .at(-1);
const integrationLog = fs.readFileSync(integrationEntry.log, "utf8");
for (const line of [
  "PASS: all four editorial states projected from WorkingCopy truth",
  "validate as admin and are rejected by the reader schema",
  "permission events processed with zero projection writes",
  "archived Space documents remain projected",
  "engine-down events retried then dead-lettered in place",
  "rebuild removed an injected stale key",
  "rebuild and event-driven increments converge",
])
  assert(integrationLog.includes(line), "integration log must state " + line);
// The contract validator really executes and stays green.
const contractEntry = ledger
  .filter((entry) => entry.command.includes("search-projection-contract.mjs"))
  .at(-1);
assert.equal(contractEntry?.exitCode, 0, "search projection contract run");
const contractLog = fs.readFileSync(contractEntry.log, "utf8");
assert.match(contractLog, /"coreKinds":31/);
assert.match(contractLog, /"coreOperations":40/);
assert.match(contractLog, /"matrix":\{"entries":15,"admin":9,"reader":6\}/);
// The evidence record states the delivered boundary and the additive decision.
const evidence = fs.readFileSync("docs/issues/evidence/P4-T002.md", "utf8");
for (const term of [
  "0.24.0",
  "89 操作",
  "27 份",
  "indexId",
  "invalid_document_id",
  "search_projection_inbox",
  "自审",
  "未交付",
])
  assert(evidence.includes(term), "evidence must state " + term);
// The evidence must not claim query-time behaviour that P4-T003 owns.
assert(
  !/查询期裁剪已验证/.test(evidence),
  "evidence must not claim query-time filtering verification",
);
console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: target.status,
    review: target.review,
    changedFiles: changed.size,
    protectedFiles,
    otherIssuesPreserved: before.issues.length - 1,
    otherGatesPreserved: before.gates.length,
    totalMigrations: migrationManifest.files.length,
    operations: ops.length,
    paths: Object.keys(api.paths).length,
    ledgerEntries: ledger.length,
  }),
);
