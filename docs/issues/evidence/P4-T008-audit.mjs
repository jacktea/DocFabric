// Fixed admitted P4-T008 baseline. Historical inputs cannot be silently
// weakened. Run from the repository root.
//
// The audit freezes the start state (P4-T008 Ready) and, once the Issue is
// Review/Done, also asserts the delivered joint-acceptance surface: the new
// real-engine Go joint suite, the real-stack closed-loop script, the
// core-integration Meilisearch wiring, the evidence ledger and the unchanged
// search/publishing contracts.
//
// P4-T004..P4-T007 are committed deliveries on this baseline; every file
// outside P4-T008's own surface stays byte-identical to the baseline commit.
// No production code, OpenAPI, migration, event or projection-schema change
// belongs to this Issue.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";

const baseline = "285fd790defe37ddb11d5f54782dffab3e2fe167",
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

// P4-T008 owns exactly this surface: one Go integration test, one real-stack
// script, the root-integration wiring, the Issue/evidence records and the
// P4-EXIT handoff. No production code or contract file is admitted.
const added = new Set([
  "backend/internal/server/zzzzzzzz_search_joint_integration_test.go",
  "scripts/search-joint-core.mjs",
  "docs/issues/evidence/P4-T008.md",
  "docs/issues/evidence/P4-T008-audit.mjs",
  "docs/issues/evidence/P4-T008-commands.json",
  "docs/issues/evidence/P4-T008-review.md",
  "docs/issues/handoffs/P4-EXIT-next-session.md",
]);
const modified = new Set([
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/phase-4/P4-T008.md",
  "docs/issues/phase-4/README.md",
  "scripts/core-integration.mjs",
  // Required P4-T005 regression rerun regenerated four screenshot files; the
  // state captured is the same search page, the bytes are a legitimate replay
  // product. The refresh is recorded in the evidence, never hidden.
  "docs/issues/evidence/screenshots/P4-T005-search-locale-filter.png",
  "docs/issues/evidence/screenshots/P4-T005-search-pagination.png",
  "docs/issues/evidence/screenshots/P4-T005-search-responsive-768.png",
  "docs/issues/evidence/screenshots/P4-T005-search-results.png",
]);
const owned = (f) =>
  added.has(f) ||
  modified.has(f) ||
  /^docs\/issues\/evidence\/logs\/P4-T008\/[0-9a-z-]+\.log$/.test(f) ||
  /^docs\/issues\/evidence\/screenshots\/P4-T008-[0-9a-z-]+\.png$/.test(f);

assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-4-search");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);

// Registry: only the P4-T008 row may drift. Every other issue and every gate
// keeps its committed value.
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at", "scope"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter((i) => i.id !== "P4-T008"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P4-T008"),
  prior = before.issues.find((i) => i.id === "P4-T008");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.deepEqual(target.depends_on, [
  "P3-EXIT",
  "P4-T003",
  "P4-T005",
  "P4-T006",
  "P4-T007",
]);
assert(
  ["Ready", "In Progress", "Review", "Done"].includes(target.status),
  "unexpected P4-T008 status " + target.status,
);
if (target.status === "Ready") assert.equal(target.owner, null);
if (["In Progress", "Review", "Done"].includes(target.status))
  assert(target.owner, "claimed issue needs an owner");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");

// Every gate keeps its frozen prerequisites and status.
for (const gate of before.gates)
  assert.deepEqual(
    after.gates.find((g) => g.id === gate.id),
    gate,
    gate.id,
  );

// Frozen contracts this Issue must not touch stay byte-identical: events,
// KDoc/Publication/search-projection schemas and the earlier Issue evidence.
for (const f of [
  "api/events/change.schema.json",
  "api/events/audit.schema.json",
  "api/events/fixtures.json",
  "packages/kdoc-schema/schema.json",
  "packages/publication-schema/schema.json",
  "packages/search-projection-schema/admin-document.schema.json",
  "packages/search-projection-schema/reader-document.schema.json",
  "packages/search-projection-schema/manifest.json",
  "packages/search-projection-schema/fixtures/cases.json",
  "docs/adr/ADR-030-search-projection-isolation.md",
  "docs/adr/ADR-031-search-metrics.md",
  "docs/issues/evidence/P4-T002.md",
  "docs/issues/evidence/P4-T002-audit.mjs",
  "docs/issues/evidence/P4-T002-commands.json",
  "docs/issues/evidence/P4-T003.md",
  "docs/issues/evidence/P4-T003-audit.mjs",
  "docs/issues/evidence/P4-T003-commands.json",
  "docs/issues/evidence/P4-T004.md",
  "docs/issues/evidence/P4-T004-audit.mjs",
  "docs/issues/evidence/P4-T004-commands.json",
  "docs/issues/evidence/P4-T005.md",
  "docs/issues/evidence/P4-T005-audit.mjs",
  "docs/issues/evidence/P4-T005-commands.json",
  "docs/issues/evidence/P4-T006.md",
  "docs/issues/evidence/P4-T006-audit.mjs",
  "docs/issues/evidence/P4-T006-commands.json",
  "docs/issues/evidence/P4-T007.md",
  "docs/issues/evidence/P4-T007-audit.mjs",
  "docs/issues/evidence/P4-T007-commands.json",
])
  assert.deepEqual(fs.readFileSync(f), old(f), f + " must stay unchanged");

// The 28 committed migrations stay byte-identical (P4-T008 adds none).
const migrationManifest = json("backend/migrations/manifest.json");
const frozenMigrations = JSON.parse(
  old("backend/migrations/manifest.json"),
).files;
assert.equal(frozenMigrations.length, 28);
assert.deepEqual(
  migrationManifest.files,
  frozenMigrations,
  "P4-T008 adds no migration",
);
for (const f of frozenMigrations)
  assert.deepEqual(
    fs.readFileSync("backend/migrations/" + f),
    old("backend/migrations/" + f),
    f + " must stay unchanged",
  );

// Prior deliveries stay in place; the joint acceptance exercises them and
// never reimplements them.
for (const f of [
  "backend/cmd/admin-search-rebuild/main.go",
  "backend/cmd/reader-search-rebuild/main.go",
  "backend/internal/search/project.go",
  "backend/internal/search/reader_project.go",
  "backend/internal/search/meili.go",
  "backend/internal/worker/search_projection.go",
  "backend/internal/worker/reader_projection.go",
  "backend/internal/core/search.go",
  "backend/internal/core/reader_search.go",
  "backend/internal/core/search_metrics.go",
  "scripts/admin-search-core.mjs",
  "scripts/reader-search-core.mjs",
  "scripts/admin-search-query-core.mjs",
  "scripts/reader-search-query-core.mjs",
  "backend/internal/server/zzzzzz_publishing_joint_integration_test.go",
  "backend/internal/server/zzzzzzz_reader_search_integration_test.go",
])
  assert(fs.existsSync(f), "missing prior delivery " + f);

// Isolation is never weakened by the joint acceptance.
const manifest = json("packages/search-projection-schema/manifest.json");
assert.equal(manifest.isolation.sharedIndex, false);
assert.equal(manifest.isolation.sharedDocumentSchema, false);
assert.equal(manifest.isolation.sharedQueryEntry, false);
assert.equal(manifest.isolation.crossIndexWrites, "forbidden");
assert.equal(manifest.browserAccess.direct, false);
const adminProjection = manifest.projections.find(
  (p) => p.projection === "admin",
);
const readerProjection = manifest.projections.find(
  (p) => p.projection === "reader",
);
assert(adminProjection && readerProjection);
assert.notEqual(adminProjection.index.uid, readerProjection.index.uid);
assert.equal(adminProjection.queryEntry.httpContract, "searchProject");
assert.equal(readerProjection.queryEntry.httpContract, "searchSite");
assert.equal(adminProjection.rebuild.unit, "project");
assert.equal(adminProjection.rebuild.locator, "projectId");
assert.equal(readerProjection.rebuild.unit, "site-publication");
assert.equal(readerProjection.rebuild.locator, "siteId+publicationId");
assert.equal(readerProjection.permissionReindex, false);
assert.equal(readerProjection.accessContext.resolvedAt, "query-time");
assert.equal(readerProjection.accessContext.staleIndexNeverAuthorizes, true);
assert.equal(readerProjection.accessContext.audienceAuthorizes, false);
assert.equal(readerProjection.eventClassification.length, 31);
for (const kind of [
  "publication_activation",
  "publication_rollback",
  "site_deactivation",
]) {
  assert.equal(
    readerProjection.eventClassification.find((e) => e.kind === kind)?.role,
    "trigger",
    "reader trigger expected: " + kind,
  );
}
assert.equal(
  json("packages/search-projection-schema/fixtures/cases.json").entries.length,
  17,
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
// Every changed file belongs to this Issue's admitted surface.
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const f of changed) assert(owned(f), "unowned " + f);
// The acceptance introduces no production code: only the new test file under
// backend/ may appear, and no contract/config file changes.
for (const f of changed) {
  if (f.startsWith("backend/"))
    assert.equal(
      f,
      "backend/internal/server/zzzzzzzz_search_joint_integration_test.go",
      "unexpected backend change " + f,
    );
}
for (const f of changed) {
  if (f.startsWith("api/") || f.startsWith("packages/"))
    assert(false, "contract surface changed: " + f);
}

// Delivery-state assertions: they activate only when the Issue is Review/Done,
// so the same audit can be the pre-claim gate and the delivery gate.
let delivery = null;
if (["Review", "Done"].includes(target.status)) {
  const deliveryFiles = [
    "backend/internal/server/zzzzzzzz_search_joint_integration_test.go",
    "scripts/search-joint-core.mjs",
    "scripts/core-integration.mjs",
    "docs/issues/evidence/P4-T008.md",
    "docs/issues/evidence/P4-T008-commands.json",
    "docs/issues/evidence/P4-T008-review.md",
    "docs/issues/handoffs/P4-EXIT-next-session.md",
  ];
  for (const f of deliveryFiles) assert(fs.existsSync(f), "missing " + f);

  // The Go joint suite walks the first-document loop over real PostgreSQL,
  // RustFS, the real Meilisearch client and the real Worker consumers, and
  // asserts both query surfaces plus denial/recovery behavior.
  const goJoint = fs.readFileSync(
    "backend/internal/server/zzzzzzzz_search_joint_integration_test.go",
    "utf8",
  );
  for (const term of [
    "func TestSearchJointIntegration",
    '"suite": "search-joint"',
    "search.NewMeili",
    "worker.RouteCoreChange",
    "/search",
    "ReconcileProject",
    "ReconcileSite",
    "closed-loop",
    "unpublished draft",
    "publicationId",
  ])
    assert(goJoint.includes(term), "joint Go suite must state " + term);

  // The real-stack script runs the actual Worker binary, both rebuild CLIs,
  // both query surfaces and the final reader page over a real Astro export.
  const script = fs.readFileSync("scripts/search-joint-core.mjs", "utf8");
  for (const line of [
    "PASS: joint closed loop created, saved, submitted, approved and snapshotted the exact first document",
    "PASS: joint closed loop built and activated the exact publication; unactivated candidates were never searchable",
    "PASS: admin search saw the WorkingCopy needle while reader search saw only the activated revision",
    "PASS: joint closed loop reader search returned the exact manifest title and body with highlights",
    "PASS: joint closed loop second approval and activation switched both surfaces without mixing revisions",
    "PASS: joint closed loop rollback restored the historical publication on both surfaces",
    "PASS: joint closed loop permission revocation and deactivation denied at query time with zero index writes and zero leaks",
    "PASS: joint closed loop engine outage answered honestly and rebuild preserved then converged the indexes",
    "PASS: joint closed loop rebuilds were idempotent, removed stale family keys and preserved the closed-loop content",
    "PASS: joint closed loop reader /search page served the first document to the final reader",
    "PASS: P4-T008 first-document closed loop and search joint acceptance delivered against real PostgreSQL + RustFS + Meilisearch + Core server + Worker + Astro export + Chrome.",
  ])
    assert(script.includes(line), "joint script must state " + line);
  for (const term of [
    "searchProject",
    "searchSite",
    "admin-search-rebuild",
    "reader-search-rebuild",
    "search_query_metrics",
    "workerIdle",
  ])
    assert(script.includes(term), "joint script must use " + term);

  // Root integration starts the pinned engine, passes server-only credentials
  // and actually runs the new suite.
  const integration = fs.readFileSync("scripts/core-integration.mjs", "utf8");
  for (const term of [
    "SearchJoint",
    "DOCFABRIC_MEILISEARCH_URL",
    "DOCFABRIC_MEILISEARCH_API_KEY",
    "searchJointCaptures",
    "getmeili\\/meilisearch@sha256",
  ])
    assert(integration.includes(term), "core-integration must state " + term);

  // OpenAPI, fixtures, events and projection contracts stay exactly at the
  // P4-T005/P4-T006/P4-T007 delivery; the joint acceptance is not a new
  // HTTP surface.
  const api = await SwaggerParser.parse("api/openapi.yaml");
  assert.equal(api.info.version, "0.30.0");
  const ops = Object.values(api.paths).flatMap((item) =>
    Object.entries(item)
      .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
      .map(([, v]) => v.operationId),
  );
  assert.equal(ops.length, 91);
  assert.equal(Object.keys(api.paths).length, 59);
  assert.equal(json("api/fixtures/cases.json").entries.length, 289);
  assert.equal(json("api/fixtures/protocol.json").entries.length, 694);
  assert.equal(manifest.delivery.queryHandler.admin, true);
  assert.equal(manifest.delivery.queryHandler.reader, true);
  assert.deepEqual(manifest.delivery.deferredTo, { admin: [], reader: [] });

  // Evidence ledger: every required command ran from the repo root.
  const ledger = json("docs/issues/evidence/P4-T008-commands.json");
  assert(Array.isArray(ledger) && ledger.length > 0);
  for (const entry of ledger) {
    assert.equal(entry.cwd, cwd, "ledger cwd " + entry.command);
    assert(entry.command.length > 0);
    assert.equal(typeof entry.exitCode, "number");
    if (entry.log) assert(fs.existsSync(entry.log), "missing log " + entry.log);
  }
  const required = [
    "node docs/issues/evidence/P4-T008-audit.mjs",
    "node scripts/search-projection-contract.mjs",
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
    "go test ./...",
    "node scripts/search-joint-core.mjs",
    "node scripts/admin-search-core.mjs",
    "node scripts/reader-search-core.mjs",
    "node scripts/admin-search-query-core.mjs",
    "node scripts/reader-search-query-core.mjs",
  ];
  const matches = (entry, cmd) =>
    entry.command
      .split("&&")
      .map((c) => c.trim())
      .includes(cmd);
  for (const cmd of required) {
    const latest = ledger.filter((entry) => matches(entry, cmd)).at(-1);
    assert(latest, "ledger is missing " + cmd);
    assert.equal(latest.exitCode, 0, "latest check " + cmd);
    assert(latest.log, "log path recorded for " + cmd);
  }
  // The historical audits freeze their own delivered state; at this baseline
  // they fail by design. The drift is recorded, never relaxed or hidden.
  for (const cmd of [
    "node docs/issues/evidence/P4-T004-audit.mjs",
    "node docs/issues/evidence/P4-T005-audit.mjs",
    "node docs/issues/evidence/P4-T006-audit.mjs",
    "node docs/issues/evidence/P4-T007-audit.mjs",
  ]) {
    const inherited = ledger.filter((entry) => matches(entry, cmd)).at(-1);
    assert(inherited, "ledger is missing " + cmd);
    assert.equal(
      inherited.exitCode,
      1,
      "historical audit drift must be recorded: " + cmd,
    );
  }

  // The joint real-stack log states its positive evidence lines and the
  // browser segment is a real final-reader check.
  const logOf = (cmd) =>
    fs.readFileSync(
      ledger.filter((entry) => matches(entry, cmd)).at(-1).log,
      "utf8",
    );
  const jointLog = logOf("node scripts/search-joint-core.mjs");
  for (const line of [
    "PASS: joint closed loop created, saved, submitted, approved and snapshotted the exact first document",
    "PASS: joint closed loop built and activated the exact publication; unactivated candidates were never searchable",
    "PASS: admin search saw the WorkingCopy needle while reader search saw only the activated revision",
    "PASS: joint closed loop reader search returned the exact manifest title and body with highlights",
    "PASS: joint closed loop second approval and activation switched both surfaces without mixing revisions",
    "PASS: joint closed loop rollback restored the historical publication on both surfaces",
    "PASS: joint closed loop permission revocation and deactivation denied at query time with zero index writes and zero leaks",
    "PASS: joint closed loop engine outage answered honestly and rebuild preserved then converged the indexes",
    "PASS: joint closed loop rebuilds were idempotent, removed stale family keys and preserved the closed-loop content",
    "PASS: joint closed loop reader /search page served the first document to the final reader",
  ])
    assert(jointLog.includes(line), "joint log must state " + line);
  const integrationLog = logOf("pnpm core:integration");
  assert(
    integrationLog.includes("search-joint") ||
      integrationLog.includes("search joint"),
    "core integration log must show the joint suite",
  );

  // The evidence record states the delivered boundary and honest limits.
  const evidence = fs.readFileSync("docs/issues/evidence/P4-T008.md", "utf8");
  for (const term of [
    "联合",
    "闭环",
    "WorkingCopy",
    "回滚",
    "权限",
    "重建",
    "隔离",
    "0.30.0",
    "91",
    "28 份",
    "自审",
    "未交付",
    "未验证",
  ])
    assert(evidence.includes(term), "evidence must state " + term);
  delivery = {
    deliveryFiles: deliveryFiles.length,
    ledgerEntries: ledger.length,
    changedFiles: changed.size,
  };
}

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
    delivery,
  }),
);
