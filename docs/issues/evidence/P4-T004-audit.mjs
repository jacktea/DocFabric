// Fixed admitted P4-T004 baseline. Historical inputs cannot be silently
// weakened. Run from the repository root. This audit freezes the start state
// (P4-T004 Ready/In Progress) and, once the Issue is Review/Done, also asserts
// the delivered reader projection surface. It never relaxes a prior audit.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";

const baseline = "659710369bfb10aa81099d29fb0bca2e045f8ef3",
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

// P4-T004 delivers the reader projection writer, its consumer, the reader
// rebuild command, the addendum for the engine key and serving_state, the Go
// dual-end tests, the real integration script and the evidence ledger.
const added = new Set([
  "backend/internal/search/reader_document.go",
  "backend/internal/search/reader_validate.go",
  "backend/internal/search/reader_classification.go",
  "backend/internal/search/reader_project.go",
  "backend/internal/search/reader_test.go",
  "backend/internal/worker/reader_projection.go",
  "backend/cmd/reader-search-rebuild/main.go",
  "packages/search-projection-schema/fixtures/reader-with-engine-key.json",
  "packages/search-projection-schema/fixtures/reader-engine-key-mismatch.json",
  "scripts/reader-search-core.mjs",
  "docs/issues/evidence/P4-T004.md",
  "docs/issues/evidence/P4-T004-audit.mjs",
  "docs/issues/evidence/P4-T004-commands.json",
  "docs/issues/evidence/P4-T004-review.md",
  "docs/issues/handoffs/P4-T005-next-session.md",
]);
const modified = new Set([
  "STATUS.md",
  "backend/cmd/worker/main.go",
  "backend/internal/search/meili.go",
  "backend/internal/search/search_test.go",
  "backend/internal/worker/search_projection.go",
  "docs/adr/ADR-030-search-projection-isolation.md",
  "docs/issues/phase-4/P4-T004.md",
  "docs/issues/phase-4/README.md",
  "docs/issues/registry.json",
  "packages/search-projection-schema/README.md",
  "packages/search-projection-schema/manifest.json",
  "packages/search-projection-schema/reader-document.schema.json",
  "packages/search-projection-schema/fixtures/cases.json",
  "scripts/search-projection-contract.mjs",
  "scripts/search-projection-contract.test.mjs",
]);
const owned = (f) =>
  added.has(f) ||
  modified.has(f) ||
  /^docs\/issues\/evidence\/logs\/P4-T004\/[0-9a-z-]+\.log$/.test(f);

assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-4-search");
// The baseline is an ancestor: later local commits are admissible, rebases or
// history rewrites are not.
assert.equal(git("merge-base", baseline, "HEAD"), baseline);

// Registry: only the target issue and its metadata may drift.
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at", "scope"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter((i) => i.id !== "P4-T004"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P4-T004"),
  prior = before.issues.find((i) => i.id === "P4-T004");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.deepEqual(target.depends_on, ["P3-EXIT", "P4-T001"]);
assert(
  ["Ready", "In Progress", "Review", "Done"].includes(target.status),
  "unexpected P4-T004 status " + target.status,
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

// The frozen product contract surface is byte-identical.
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

// Historical fixtures and historical evidence stay byte-identical.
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
  "packages/search-projection-schema/fixtures/admin-with-engine-key.json",
  "packages/search-projection-schema/fixtures/admin-engine-key-mismatch.json",
  "docs/issues/evidence/P4-T002.md",
  "docs/issues/evidence/P4-T002-audit.mjs",
  "docs/issues/evidence/P4-T002-commands.json",
  "docs/issues/evidence/P4-T003.md",
  "docs/issues/evidence/P4-T003-audit.mjs",
  "docs/issues/evidence/P4-T003-commands.json",
])
  assert.deepEqual(fs.readFileSync(f), old(f), f + " must stay unchanged");

// The 27 frozen migrations stay byte-identical; P4-T004 adds none.
const migrationManifest = json("backend/migrations/manifest.json");
assert.equal(migrationManifest.files.length, 27, "no new migration in P4-T004");
const frozenMigrations = JSON.parse(
  old("backend/migrations/manifest.json"),
).files;
for (const f of frozenMigrations)
  assert.deepEqual(
    fs.readFileSync("backend/migrations/" + f),
    old("backend/migrations/" + f),
    f + " must stay unchanged",
  );

// OpenAPI surface unchanged: the reader query belongs to P4-T005.
const api = await SwaggerParser.parse("api/openapi.yaml");
const ops = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
    .map(([, v]) => v.operationId),
);
assert.equal(ops.length, 90, "P4-T004 adds no HTTP operation");
assert.equal(Object.keys(api.paths).length, 58);
assert.equal(api.info.version, "0.29.0");

// P2-T034's shared renderer and its four surfaces stay in place: P4-T005 and
// P4-T008 reuse them, and this Issue must not regress the Phase 4 line.
for (const f of [
  "packages/kdoc-renderer/src/render.ts",
  "packages/kdoc-renderer/src/contract.ts",
  "packages/kdoc-renderer/src/index.ts",
  "apps/site-renderer/src/components/KDocRenderer.astro",
  "apps/admin-web/src/editor/kdocPreview.ts",
  "apps/admin-web/src/tests/kdoc-render-parity.test.ts",
])
  assert(fs.existsSync(f), "missing P2-T034 delivery " + f);

// Isolation is never weakened, at either the start state or delivery.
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
assert(adminProjection && readerProjection, "both projections must exist");
assert.notEqual(adminProjection.index.uid, readerProjection.index.uid);
assert.equal(adminProjection.index.uid, "docfabric_admin_v1");
assert.equal(readerProjection.index.uid, "docfabric_reader_v1");
assert.equal(
  readerProjection.queryEntry.httpContract,
  "not-delivered-in-p4-t001",
);
assert.deepEqual(readerProjection.queryEntry.deferredTo, ["P4-T005"]);
assert.equal(readerProjection.permissionReindex, false);
assert.equal(readerProjection.accessContext.resolvedAt, "query-time");
assert.equal(readerProjection.accessContext.staleIndexNeverAuthorizes, true);
assert.equal(readerProjection.accessContext.audienceAuthorizes, false);
for (const kind of [
  "publication_activation",
  "publication_rollback",
  "site_deactivation",
])
  assert.equal(
    readerProjection.eventClassification.find((e) => e.kind === kind)?.role,
    "trigger",
    "reader trigger expected: " + kind,
  );
for (const kind of [
  "publication_snapshot",
  "publication_build",
  "publication_build_intent",
  "site_preview",
  "site_audience_confirmation",
])
  assert.equal(
    readerProjection.eventClassification.find((e) => e.kind === kind)?.role,
    "candidate",
    "candidate must never be searchable: " + kind,
  );
const changeSchema = json("api/events/change.schema.json");
const kinds = changeSchema.properties.target.properties.kind.enum;
assert.equal(readerProjection.eventClassification.length, 31);
assert.deepEqual(
  readerProjection.eventClassification.map((e) => e.kind).sort(),
  [...kinds].sort(),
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

// Delivery-state assertions: they activate only when the Issue is Review/Done,
// so the same audit can be the pre-claim gate and the delivery gate.
let delivery = null;
if (["Review", "Done"].includes(target.status)) {
  const deliveryFiles = [
    "backend/internal/search/reader_document.go",
    "backend/internal/search/reader_validate.go",
    "backend/internal/search/reader_classification.go",
    "backend/internal/search/reader_project.go",
    "backend/internal/search/reader_test.go",
    "backend/internal/worker/reader_projection.go",
    "backend/cmd/reader-search-rebuild/main.go",
    "packages/search-projection-schema/fixtures/reader-with-engine-key.json",
    "packages/search-projection-schema/fixtures/reader-engine-key-mismatch.json",
    "scripts/reader-search-core.mjs",
    "docs/issues/evidence/P4-T004.md",
    "docs/issues/evidence/P4-T004-commands.json",
    "docs/issues/evidence/P4-T004-review.md",
    "docs/issues/handoffs/P4-T005-next-session.md",
  ];
  for (const f of deliveryFiles) assert(fs.existsSync(f), "missing " + f);

  // Reader delivery facts and the additive engine key.
  assert.deepEqual(manifest.delivery.indexWrite, {
    admin: true,
    reader: true,
  });
  assert.deepEqual(manifest.delivery.queryHandler, {
    admin: true,
    reader: false,
  });
  assert.deepEqual(manifest.delivery.consumers, [
    "admin-search-projection-v1",
    "reader-search-projection-v1",
  ]);
  assert.equal(manifest.delivery.readerIndexWriteDeliveredIn, "P4-T004");
  assert.deepEqual(manifest.delivery.deferredTo, {
    admin: [],
    reader: ["P4-T005"],
  });
  assert.equal(readerProjection.index.primaryKey, "indexId");
  assert.equal(readerProjection.index.logicalKey, "documentKey");
  assert.match(
    String(readerProjection.index.engineKeyDerivation),
    /len\(siteId\)/,
    "reader engine key derivation must stay documented",
  );
  for (const gate of [
    readerProjection.sourceOfTruth.activationGate,
    readerProjection.accessContext.activationGate,
    readerProjection.accessContext.servingStateGate,
  ]) {
    assert.match(gate, /serving_state='serving'/, "actual serving_state value");
    assert.doesNotMatch(gate, /serving_state='active'/);
  }
  const readerSchema = json(
    "packages/search-projection-schema/reader-document.schema.json",
  );
  assert.equal(readerSchema.additionalProperties, false);
  assert.match(readerSchema.properties.documentKey.pattern, /^\^rdr:/);
  assert.match(readerSchema.properties.indexId.pattern, /\^rdr-/);
  assert(
    !readerSchema.required.includes("indexId"),
    "indexId must stay optional",
  );
  const matrix = json("packages/search-projection-schema/fixtures/cases.json");
  assert.equal(matrix.entries.length, 17);
  assert.equal(
    matrix.entries.filter((entry) => entry.projection === "reader").length,
    8,
  );

  // The reader writer/consumer/rebuild are wired and keep the admin path.
  const consumer = fs.readFileSync(
    "backend/internal/worker/search_projection.go",
    "utf8",
  );
  assert.match(consumer, /RouteCoreChange/);
  assert.match(consumer, /search_projection_inbox/);
  const readerConsumer = fs.readFileSync(
    "backend/internal/worker/reader_projection.go",
    "utf8",
  );
  assert.match(readerConsumer, /ReaderSearchProjectionHandler/);
  assert.match(readerConsumer, /ReaderSearchConsumer/);
  const workerMain = fs.readFileSync("backend/cmd/worker/main.go", "utf8");
  assert.match(workerMain, /RouteCoreChange\(/);
  assert.match(workerMain, /AdminSearchProjectionHandler\(/);
  assert.match(workerMain, /ReaderSearchProjectionHandler\(/);
  const readerClassification = fs.readFileSync(
    "backend/internal/search/reader_classification.go",
    "utf8",
  );
  assert.match(readerClassification, /docfabric_reader_v1/);
  assert.match(readerClassification, /reader-search-projection-v1/);
  const rebuild = fs.readFileSync(
    "backend/cmd/reader-search-rebuild/main.go",
    "utf8",
  );
  assert.match(rebuild, /ReconcileSite/);
  const readerDocs = fs.readFileSync(
    "backend/internal/search/reader_document.go",
    "utf8",
  );
  assert.match(readerDocs, /rdr-/);
  assert.match(readerDocs, /PlainText/);
  const dualEnd = fs.readFileSync(
    "backend/internal/search/search_test.go",
    "utf8",
  );
  assert.match(dualEnd, /ValidateReader/);
  assert.match(dualEnd, /cases\.json/);

  // Evidence ledger: every required command ran from the repo root.
  const ledger = json("docs/issues/evidence/P4-T004-commands.json");
  assert(Array.isArray(ledger) && ledger.length > 0);
  for (const entry of ledger) {
    assert.equal(entry.cwd, cwd, "ledger cwd " + entry.command);
    assert(entry.command.length > 0);
    assert.equal(typeof entry.exitCode, "number");
    if (entry.log) assert(fs.existsSync(entry.log), "missing log " + entry.log);
  }
  for (const cmd of [
    "node docs/issues/evidence/P4-T003-audit.mjs",
    "node docs/issues/evidence/P4-T004-audit.mjs",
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
    "node scripts/reader-search-core.mjs",
  ]) {
    const matching = ledger.filter((entry) =>
      entry.command
        .split("&&")
        .map((c) => c.trim())
        .includes(cmd),
    );
    assert(matching.length > 0, "ledger is missing " + cmd);
  }
  for (const cmd of [
    "node docs/issues/evidence/P4-T004-audit.mjs",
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
    "node scripts/reader-search-core.mjs",
  ]) {
    const latest = ledger
      .filter((entry) =>
        entry.command
          .split("&&")
          .map((c) => c.trim())
          .includes(cmd),
      )
      .at(-1);
    assert.equal(latest.exitCode, 0, "latest check " + cmd);
    assert(latest.log, "log path recorded for " + cmd);
  }
  // The historical P4-T003 audit is expected to fail at this baseline; the
  // failure is recorded honestly instead of being hidden or relaxed.
  const historical = ledger
    .filter((entry) => entry.command.includes("P4-T003-audit.mjs"))
    .at(-1);
  assert.equal(
    historical.exitCode,
    1,
    "historical audit drift must be recorded",
  );

  // The contract validator really executes and stays green.
  const contractEntry = ledger
    .filter((entry) => entry.command.includes("search-projection-contract.mjs"))
    .at(-1);
  assert.equal(contractEntry?.exitCode, 0, "search projection contract run");
  const contractLog = fs.readFileSync(contractEntry.log, "utf8");
  assert.match(contractLog, /"coreKinds":31/);
  assert.match(contractLog, /"coreOperations":40/);
  assert.match(contractLog, /"matrix":\{"entries":17,"admin":9,"reader":8\}/);

  // The real integration run states its positive evidence lines.
  const integrationEntry = ledger
    .filter((entry) => entry.command.includes("reader-search-core.mjs"))
    .at(-1);
  const integrationLog = fs.readFileSync(integrationEntry.log, "utf8");
  for (const line of [
    "PASS: non-activated candidates produced zero reader documents",
    "PASS: activation projected the exact Manifest revision and text",
    "PASS: WorkingCopy edits after activation did not change reader documents",
    "PASS: activation switch left only the new publication family",
    "PASS: rollback restored the previous publication family",
    "PASS: deactivation removed the site family",
    "PASS: engine-down event retried and preserved the previous family",
    "PASS: reader-search-rebuild converged the site",
  ])
    assert(integrationLog.includes(line), "integration log must state " + line);

  // The evidence record states the delivered boundary and the additive decision.
  const evidence = fs.readFileSync("docs/issues/evidence/P4-T004.md", "utf8");
  for (const term of [
    "0.29.0",
    "90 操作",
    "27 份",
    "indexId",
    "serving_state",
    "search_projection_inbox",
    "自审",
    "未交付",
  ])
    assert(evidence.includes(term), "evidence must state " + term);
  delivery = {
    deliveryFiles: deliveryFiles.length,
    ledgerEntries: ledger.length,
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
    operations: ops.length,
    paths: Object.keys(api.paths).length,
    delivery,
  }),
);
