// Fixed admitted P4-T005 baseline. Historical inputs cannot be silently
// weakened. Run from the repository root. This audit freezes the start state
// (P4-T005 Ready/In Progress) and, once the Issue is Review/Done, also asserts
// the delivered reader query surface. It never relaxes a prior audit; the
// P4-T004 delivery is inherited uncommitted and stays owned-but-frozen below.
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

// The P4-T004 delivery is uncommitted on this branch; this Issue inherits it
// verbatim (never reset, overwrite or clean it) and owns it in this audit so
// the working tree stays auditable as one surface.
const inheritedAdded = new Set([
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
  "docs/issues/evidence/P4-T004-audit.mjs",
  "docs/issues/evidence/P4-T004-commands.json",
  "docs/issues/evidence/P4-T004-review.md",
  "docs/issues/evidence/P4-T004.md",
  "docs/issues/handoffs/P4-T005-next-session.md",
]);
const inheritedModified = new Set([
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
// P4-T005's own surface: anonymous reader search API + reader search page.
const added = new Set([
  "backend/internal/core/reader_search.go",
  "backend/internal/server/zzzzzzz_reader_search_integration_test.go",
  "scripts/reader-search-query-core.mjs",
  "apps/site-renderer/src/pages/search.astro",
  "apps/site-renderer/src/lib/search.ts",
  "apps/site-renderer/src/tests/search-page.test.ts",
  "docs/issues/evidence/P4-T005.md",
  "docs/issues/evidence/P4-T005-audit.mjs",
  "docs/issues/evidence/P4-T005-commands.json",
  "docs/issues/evidence/P4-T005-review.md",
  "docs/issues/handoffs/P4-T006-next-session.md",
]);
const modified = new Set([
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  // Regenerated contract outputs of the additive version bump.
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/coreapi/api.gen.go",
  "packages/core-client/src/schema.gen.ts",
  "tools/codegen/manifest.json",
  "backend/internal/core/core.go",
  "backend/internal/search/reader_test.go",
  "backend/internal/server/server.go",
  "apps/site-renderer/src/components/Header.astro",
  "apps/site-renderer/src/layouts/ReaderLayout.astro",
  "apps/site-renderer/src/pages/index.astro",
  "apps/site-renderer/src/styles/reader.css",
  "apps/site-renderer/src/tests/renderer-ssg.test.ts",
  "docs/issues/phase-4/P4-T005.md",
  "packages/search-projection-schema/README.md",
  "scripts/core-integration.mjs",
  "scripts/openapi-contract.mjs",
  "scripts/openapi-contract.test.mjs",
  "scripts/api-protocol.mjs",
  "scripts/api-protocol.test.mjs",
  "scripts/search-projection-contract.mjs",
]);
const owned = (f) =>
  added.has(f) ||
  modified.has(f) ||
  inheritedAdded.has(f) ||
  inheritedModified.has(f) ||
  /^docs\/issues\/evidence\/logs\/P4-T005\/[0-9a-z-]+\.log$/.test(f) ||
  /^docs\/issues\/evidence\/screenshots\/P4-T005-[0-9a-z-]+\.png$/.test(f);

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
for (const issue of before.issues.filter((i) => i.id !== "P4-T005"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P4-T005"),
  prior = before.issues.find((i) => i.id === "P4-T005");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.deepEqual(target.depends_on, ["P3-EXIT", "P4-T004"]);
assert(
  ["Ready", "In Progress", "Review", "Done"].includes(target.status),
  "unexpected P4-T005 status " + target.status,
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

// The frozen contracts this Issue must not touch stay byte-identical to the
// baseline. The P4-T004-modified files are pinned by their inherited working
// tree digest below instead (they differ from the baseline on purpose).
for (const f of [
  "api/events/change.schema.json",
  "api/events/audit.schema.json",
  "api/events/fixtures.json",
  "packages/kdoc-schema/schema.json",
  "packages/publication-schema/schema.json",
  "packages/search-projection-schema/admin-document.schema.json",
  "docs/issues/evidence/P4-T002.md",
  "docs/issues/evidence/P4-T002-audit.mjs",
  "docs/issues/evidence/P4-T002-commands.json",
  "docs/issues/evidence/P4-T003.md",
  "docs/issues/evidence/P4-T003-audit.mjs",
  "docs/issues/evidence/P4-T003-commands.json",
])
  assert.deepEqual(fs.readFileSync(f), old(f), f + " must stay unchanged");

// Inherited P4-T004 delivery: pinned to the exact working-tree bytes observed
// at claim time. This Issue reads and reuses them; it never rewrites them
// (the handoff forbids reset/overwrite/clean of the uncommitted delivery).
const inheritedPins = {
  "backend/internal/search/reader_document.go":
    "066c0599900f06613a41fcede3fb878cab68ae6c7a8f54a49973355801dc2601",
  "backend/internal/search/reader_validate.go":
    "6d737afb8349632a0b917e6363850be70f89fbabb1bc51574346032637b76a1c",
  "backend/internal/search/reader_classification.go":
    "03228075251c5a0164d66289e19b8212fc05bb461aabc0ad29f697e10a6ba946",
  "backend/internal/search/reader_project.go":
    "0b46e8e762d6c0436e23ebc082145ac632989e09a12e287fa72158212ce1b7f2",
  "backend/internal/worker/reader_projection.go":
    "1222cd33589a394d1b6570cb1aff61240297b986a429cf426bbd0682bb68be9b",
  "backend/internal/worker/search_projection.go":
    "7af68c8d0d9a14c8b9d26ddcfe14920d8f14eca5569b4de7a9e45cf9bd57b369",
  "backend/cmd/worker/main.go":
    "8999f778f7dbb96893485931fb2744856d234156ef2d00cb4d187f857e7996a7",
  "backend/cmd/reader-search-rebuild/main.go":
    "4f1e865e3c27dbcdc1fab6280365c4a755d4f109a029d29f1e5067825c7d6c5e",
  "scripts/reader-search-core.mjs":
    "2e545f996bf782e61cb7aebc915438195e1fe00805e695ff336ac165f40c486d",
  "packages/search-projection-schema/reader-document.schema.json":
    "3ba0928fbdc8c122f67f22fb87e47fac5a5fdf54779545175a9b0146892bbbb6",
  "packages/search-projection-schema/fixtures/cases.json":
    "9aa96a7f8a5325f4009918dbe761827d6ed1bcc7323f5ef2d7e7fbf86c1ad3a5",
  "packages/search-projection-schema/fixtures/reader-with-engine-key.json":
    "54a31edaa551ddd53bfaa057f087bdfb40f62d3b7891205a2cba9fd9bd5e7a71",
  "packages/search-projection-schema/fixtures/reader-engine-key-mismatch.json":
    "ac6ab0b652c744bba202a9ca3fc468e7a6be8d69585f91d43e6f1ae3b5f76e0a",
  "docs/issues/evidence/P4-T004.md":
    "66319cc66d7645d6220873e69f49050da74c9df178304377ee45734063c2c271",
  "docs/issues/evidence/P4-T004-audit.mjs":
    "66f61b13eb22395bec70a6f9a4cfa73f47dfd56fb731be0a51b9dc70801250a1",
  "docs/issues/evidence/P4-T004-commands.json":
    "63a46f1dd415539eb0d77fbe4d3888a8325bb13277c73d4c44f6476db43e3d78",
  "docs/issues/evidence/P4-T004-review.md":
    "38a7e919c62229577e8bf2246e9cd8c5c2f402bbc02976a6724eb223cfebce09",
  "docs/issues/handoffs/P4-T005-next-session.md":
    "833f8a6a952d6362c708a33f2ca6f0d68134294e544f2e2d534cb84c03df01b3",
  "docs/issues/phase-4/P4-T004.md":
    "7233ff4dbac4648273db20cdd44506877e5ff39829f074a0f73072b2a724163f",
};
const sha256 = (f) =>
  createHash("sha256").update(fs.readFileSync(f)).digest("hex");
for (const [f, pin] of Object.entries(inheritedPins))
  assert.equal(sha256(f), pin, "inherited P4-T004 delivery drifted: " + f);

// The 27 frozen migrations stay byte-identical; P4-T005 adds none (the query
// is read-only over the index and the existing gate tables).
const migrationManifest = json("backend/migrations/manifest.json");
assert.equal(migrationManifest.files.length, 27, "no new migration in P4-T005");
const frozenMigrations = JSON.parse(
  old("backend/migrations/manifest.json"),
).files;
for (const f of frozenMigrations)
  assert.deepEqual(
    fs.readFileSync("backend/migrations/" + f),
    old("backend/migrations/" + f),
    f + " must stay unchanged",
  );

// P4-T004's delivered reader projection stays in place: P4-T005 queries it.
for (const f of [
  "backend/internal/search/reader_document.go",
  "backend/internal/search/reader_project.go",
  "backend/internal/worker/reader_projection.go",
  "backend/cmd/reader-search-rebuild/main.go",
  "scripts/reader-search-core.mjs",
  "packages/kdoc-renderer/src/render.ts",
  "apps/site-renderer/src/components/KDocRenderer.astro",
])
  assert(fs.existsSync(f), "missing P4-T004/P2-T034 delivery " + f);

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
assert.equal(adminProjection.queryEntry.httpContract, "searchProject");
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
    "backend/internal/core/reader_search.go",
    "backend/internal/server/zzzzzzz_reader_search_integration_test.go",
    "scripts/reader-search-query-core.mjs",
    "apps/site-renderer/src/pages/search.astro",
    "apps/site-renderer/src/lib/search.ts",
    "apps/site-renderer/src/tests/search-page.test.ts",
    "docs/issues/evidence/P4-T005.md",
    "docs/issues/evidence/P4-T005-commands.json",
    "docs/issues/evidence/P4-T005-review.md",
    "docs/issues/handoffs/P4-T006-next-session.md",
  ];
  for (const f of deliveryFiles) assert(fs.existsSync(f), "missing " + f);

  // Delivery facts: the reader query handler now exists; nothing is deferred.
  assert.deepEqual(manifest.delivery.indexWrite, {
    admin: true,
    reader: true,
  });
  assert.deepEqual(manifest.delivery.queryHandler, {
    admin: true,
    reader: true,
  });
  assert.deepEqual(manifest.delivery.consumers, [
    "admin-search-projection-v1",
    "reader-search-projection-v1",
  ]);
  assert.equal(manifest.delivery.adminQueryHandlerDeliveredIn, "P4-T003");
  assert.equal(manifest.delivery.readerIndexWriteDeliveredIn, "P4-T004");
  assert.equal(manifest.delivery.readerQueryHandlerDeliveredIn, "P4-T005");
  assert.deepEqual(manifest.delivery.deferredTo, {
    admin: [],
    reader: [],
  });
  assert.equal(readerProjection.queryEntry.httpContract, "searchSite");
  assert.deepEqual(readerProjection.queryEntry.deferredTo, []);
  assert.equal(readerProjection.queryEntry.entryPoint, "core-server");
  assert.equal(readerProjection.queryEntry.browserDirect, false);
  for (const gate of [
    readerProjection.sourceOfTruth.activationGate,
    readerProjection.accessContext.activationGate,
    readerProjection.accessContext.servingStateGate,
  ]) {
    assert.match(gate, /serving_state='serving'/, "actual serving_state value");
    assert.doesNotMatch(gate, /serving_state='active'/);
  }

  // The anonymous reader search operation exists with explicit anonymity and
  // the honest failure family; everything else stays additive.
  const api = await SwaggerParser.parse("api/openapi.yaml");
  assert.equal(api.info.version, "0.30.0");
  const ops = Object.values(api.paths).flatMap((item) =>
    Object.entries(item)
      .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
      .map(([, v]) => v.operationId),
  );
  assert.equal(ops.length, 91, "exactly one new HTTP operation");
  assert.equal(Object.keys(api.paths).length, 59);
  const searchItem = api.paths["/public/sites/{siteId}/search"];
  assert(searchItem, "reader search path missing");
  const searchOp = searchItem.get;
  assert.equal(searchOp.operationId, "searchSite");
  assert.deepEqual(searchOp.security, []);
  const searchParams = [
    ...(searchItem.parameters ?? []),
    ...(searchOp.parameters ?? []),
  ];
  const qParam = searchParams.find((p) => p.name === "q" && p.in === "query");
  assert(qParam && qParam.required, "q must be a required query parameter");
  assert(
    searchOp.responses["404"] && searchOp.responses["503"] && searchOp.responses["400"],
    "reader search declares 400/404/503",
  );
  assert(!searchOp.responses["401"] && !searchOp.responses["403"],
    "anonymous operation never answers 401/403");

  // The handler binds the DB head at query time and never trusts the index.
  const handler = fs.readFileSync("backend/internal/core/reader_search.go", "utf8");
  assert.match(handler, /LoadServingPublication/);
  assert.match(handler, /publicationId/);
  assert.match(handler, /SearchReader/);
  assert.match(handler, /SEARCH_UNAVAILABLE/);
  assert.match(handler, /"public"/, "access mode gate must be enforced");
  const meili = fs.readFileSync("backend/internal/search/meili.go", "utf8");
  assert.match(meili, /func \(m \*Meili\) SearchReader/);
  assert.match(meili, /ReaderIndexUID.*\/search/, "reader search uses its own index");
  const integration = fs.readFileSync(
    "backend/internal/server/zzzzzzz_reader_search_integration_test.go",
    "utf8",
  );
  assert.match(integration, /TestReaderSearchIntegration/);
  assert.match(integration, /LIVE_CONTRACT/);
  const runner = fs.readFileSync("scripts/core-integration.mjs", "utf8");
  assert.match(runner, /ReaderSearch/);
  const searchPage = fs.readFileSync(
    "apps/site-renderer/src/pages/search.astro",
    "utf8",
  );
  assert.match(searchPage, /searchSite|\/search/);
  assert.match(searchPage, /localeFallback/);
  assert.doesNotMatch(searchPage, /meili|:7700/, "browser never reaches the engine");
  const contractRunner = fs.readFileSync("scripts/openapi-contract.mjs", "utf8");
  assert.match(contractRunner, /searchSite/);

  // The api fixtures carry the paired reader search examples, added without
  // touching historical bytes.
  const cases = json("api/fixtures/cases.json");
  for (const id of ["searchSite-request", "searchSite-response"])
    assert(
      cases.entries.find((e) => e.id === id),
      "missing api fixture " + id,
    );

  // Evidence ledger: every required command ran from the repo root.
  const ledger = json("docs/issues/evidence/P4-T005-commands.json");
  assert(Array.isArray(ledger) && ledger.length > 0);
  for (const entry of ledger) {
    assert.equal(entry.cwd, cwd, "ledger cwd " + entry.command);
    assert(entry.command.length > 0);
    assert.equal(typeof entry.exitCode, "number");
    if (entry.log) assert(fs.existsSync(entry.log), "missing log " + entry.log);
  }
  for (const cmd of [
    "node docs/issues/evidence/P4-T004-audit.mjs",
    "node docs/issues/evidence/P4-T005-audit.mjs",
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
    "node scripts/reader-search-query-core.mjs",
    "node scripts/admin-search-core.mjs",
    "node scripts/admin-search-query-core.mjs",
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
    "node docs/issues/evidence/P4-T005-audit.mjs",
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
    "node scripts/reader-search-query-core.mjs",
    "node scripts/admin-search-core.mjs",
    "node scripts/admin-search-query-core.mjs",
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
  // The P4-T004 audit freezes its own delivered state and therefore fails at
  // this baseline by design; the drift is recorded, never relaxed or hidden.
  const inherited = ledger
    .filter((entry) => entry.command.includes("P4-T004-audit.mjs"))
    .at(-1);
  assert.equal(
    inherited.exitCode,
    1,
    "inherited audit drift must be recorded",
  );

  // The contract validator really executes and stays green.
  const contractEntry = ledger
    .filter((entry) => entry.command.includes("search-projection-contract.mjs"))
    .at(-1);
  assert.equal(contractEntry?.exitCode, 0, "search projection contract run");
  const contractLog = fs.readFileSync(contractEntry.log, "utf8");
  assert.match(contractLog, /"coreKinds":31/);
  assert.match(contractLog, /"coreOperations":40/);

  // The real integration run states its positive evidence lines.
  const integrationEntry = ledger
    .filter((entry) => entry.command.includes("reader-search-query-core.mjs"))
    .at(-1);
  const integrationLog = fs.readFileSync(integrationEntry.log, "utf8");
  for (const line of [
    "PASS: reader search hit the exact manifest content with highlights",
    "PASS: locale filter and facets matched the indexed truth",
    "PASS: no-match query returned zero leaks",
    "PASS: query stayed bound to the database head while the index lagged",
    "PASS: WorkingCopy edits after activation never changed results",
    "PASS: unknown, deactivated and restricted sites shared one 404 body",
    "PASS: denial bodies carried no content fields",
    "PASS: engine outage answered an honest 503 and recovered",
    "PASS: reader search browser journey passed",
  ])
    assert(integrationLog.includes(line), "integration log must state " + line);

  // The evidence record states the delivered boundary and honest limitations.
  const evidence = fs.readFileSync("docs/issues/evidence/P4-T005.md", "utf8");
  for (const term of [
    "0.30.0",
    "91",
    "27 份",
    "LoadServingPublication",
    "publicationId",
    "SEARCH_UNAVAILABLE",
    "localeFallback",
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
    delivery,
  }),
);
