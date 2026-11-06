// Fixed admitted P4-T006 baseline. Historical inputs cannot be silently
// weakened. Run from the repository root.
//
// The audit freezes the start state (P4-T006 Ready/In Progress) and, once the
// Issue is Review/Done, also asserts the delivered metric surface: the
// additive 0028 migration, the shared-rule-10 ADR, the query-time recorders,
// the 90-day purge command, unchanged OpenAPI/events/projection contracts and
// the real-stack metric assertions. P4-T004 and P4-T005 were delivered but
// left uncommitted by user instruction; their working-tree bytes are pinned
// (not their baseline bytes), and this Issue never resets or cleans them.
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
const sha256 = (f) =>
  createHash("sha256").update(fs.readFileSync(f)).digest("hex");

// P4-T006's own surface. It legitimately extends P4-T005's real-stack scripts
// with metric assertions and wires a new core:integration suite, so those
// files are owned modifications rather than inherited frozen bytes.
const added = new Set([
  "docs/adr/ADR-031-search-metrics.md",
  "backend/migrations/0028_search_query_metrics.sql",
  "backend/internal/search/metrics.go",
  "backend/internal/search/metrics_test.go",
  "backend/internal/core/search_metrics.go",
  "backend/internal/core/search_metrics_test.go",
  "backend/cmd/search-metrics-purge/main.go",
  "backend/internal/server/zzzzzzz_search_metrics_integration_test.go",
  "docs/issues/evidence/P4-T006.md",
  "docs/issues/evidence/P4-T006-audit.mjs",
  "docs/issues/evidence/P4-T006-commands.json",
  "docs/issues/evidence/P4-T006-review.md",
  "docs/issues/handoffs/P4-T007-next-session.md",
]);
const modified = new Set([
  // Required by this Issue.
  "STATUS.md",
  "docs/adr/README.md",
  "backend/migrations/manifest.json",
  "backend/internal/core/core.go",
  "backend/internal/core/search.go",
  "backend/internal/core/reader_search.go",
  "scripts/core-integration.mjs",
  "scripts/db-smoke.mjs",
  "scripts/db-constraints.mjs",
  "scripts/db-migrate.test.mjs",
  // Deliberate additive metric assertions on the existing real-stack runs.
  "scripts/admin-search-query-core.mjs",
  "scripts/reader-search-query-core.mjs",
  // Issue and status records.
  "docs/issues/registry.json",
  "docs/issues/phase-4/P4-T006.md",
  "docs/issues/phase-4/README.md",
]);
const owned = (f) =>
  added.has(f) ||
  modified.has(f) ||
  /^docs\/issues\/evidence\/logs\/P4-T006\/[0-9a-z-]+\.log$/.test(f) ||
  /^docs\/issues\/evidence\/screenshots\/P4-T006-[0-9a-z-]+\.png$/.test(f);

// P4-T004/P4-T005 delivery inherited uncommitted. These bytes are pinned at
// claim time; P4-T006 reads them and must not rewrite them. The two
// real-stack query scripts and the integration whitelist are the only
// inherited files this Issue owns (see `modified` above).
const inheritedPins = {
  "api/fixtures/cases.json":
    "31f38d1de7281295b235012683e6cb2c7027a0a0485c2265f8cfa8d0ff2aa115",
  "api/fixtures/protocol.json":
    "5b2d8ce61e0c64d6d2d20c5300daee28607124e9cd447312793814c81221933d",
  "api/openapi.yaml":
    "7f3350fcdcd4046e95cd710ad42cfd51a6fbfe6f3d1dc2df09b896bed23610f2",
  "apps/site-renderer/src/components/Header.astro":
    "b38724d2f2a12ab312aee18940a0ffa5f672c7680e606f1504a167c2d6e7ae83",
  "apps/site-renderer/src/layouts/ReaderLayout.astro":
    "24541a864e3710db5183c542955884999413d8efeca5b49f7b8f2067f5070519",
  "apps/site-renderer/src/lib/search.ts":
    "8941a34a5f5aea3b72f8acc77bd4f5b05f2cfe40872ffbdc6d134a1e71d794fb",
  "apps/site-renderer/src/pages/index.astro":
    "bdbe710b815ad70ce984b6d1d9e35086c4bb39303a95f75d71ddd3c5a4d2d5c7",
  "apps/site-renderer/src/pages/search.astro":
    "b8f46173405a38d6682c30912cb05c7be019fa5764fc91a06466058a54bcacfb",
  "apps/site-renderer/src/styles/reader.css":
    "677b5fdee5ee55f53ed88b18e363a8ac10f8acbccbb12d30a49cf9c2e6b9da88",
  "apps/site-renderer/src/tests/renderer-ssg.test.ts":
    "582bf93205839e752605873b1c4fa5ce8a58e5ccaf1da79141662d36b982f175",
  "apps/site-renderer/src/tests/search-page.test.ts":
    "efb1ee36361ab7957e3ecfb68ec6cf8841902b7f416d46e91167d89775810e74",
  "backend/cmd/reader-search-rebuild/main.go":
    "4f1e865e3c27dbcdc1fab6280365c4a755d4f109a029d29f1e5067825c7d6c5e",
  "backend/cmd/worker/main.go":
    "8999f778f7dbb96893485931fb2744856d234156ef2d00cb4d187f857e7996a7",
  "backend/internal/codegenspike/replay.gen.go":
    "e693068510516ef2e62d5d517fd144d0e298bed70df5015157cf1c5005771fd5",
  "backend/internal/coreapi/api.gen.go":
    "a6949d66b2bdc4d9eec15389a2f0dcb7df14fb7a59314689253ded8b869e5d2c",
  "backend/internal/search/meili.go":
    "335e0524e130ae43cc1ba2f82ba5d972e7960e57d04e607e35cdccc25a2a4295",
  "backend/internal/search/reader_classification.go":
    "03228075251c5a0164d66289e19b8212fc05bb461aabc0ad29f697e10a6ba946",
  "backend/internal/search/reader_document.go":
    "066c0599900f06613a41fcede3fb878cab68ae6c7a8f54a49973355801dc2601",
  "backend/internal/search/reader_project.go":
    "0b46e8e762d6c0436e23ebc082145ac632989e09a12e287fa72158212ce1b7f2",
  "backend/internal/search/reader_test.go":
    "2bc35fee28bcfe0dad200f76d3dc78af0c9bf882ea7a9a9d95dddf9f9d21c166",
  "backend/internal/search/reader_validate.go":
    "6d737afb8349632a0b917e6363850be70f89fbabb1bc51574346032637b76a1c",
  "backend/internal/search/search_test.go":
    "5068590583dcdf3ec898be09aede2a9beb5ad4b33af5fd607fe2d8be3b8198bd",
  "backend/internal/server/server.go":
    "b25c640e0eaee4aeb1231b6c1028e36966b019c0f8eed4a9edfd7ed6708356a2",
  "backend/internal/server/zzzzzzz_reader_search_integration_test.go":
    "3592ec8935178b5c0712e59f08b5ef8b7f27313e4cb6de3c7f5d4c699ae6f4af",
  "backend/internal/worker/reader_projection.go":
    "1222cd33589a394d1b6570cb1aff61240297b986a429cf426bbd0682bb68be9b",
  "backend/internal/worker/search_projection.go":
    "7af68c8d0d9a14c8b9d26ddcfe14920d8f14eca5569b4de7a9e45cf9bd57b369",
  "docs/adr/ADR-030-search-projection-isolation.md":
    "76e598c4d82ae0518b4d846437ac3963449c6eac97852dcb653b2197917aebfd",
  "docs/issues/evidence/P4-T004-audit.mjs":
    "66f61b13eb22395bec70a6f9a4cfa73f47dfd56fb731be0a51b9dc70801250a1",
  "docs/issues/evidence/P4-T004-commands.json":
    "63a46f1dd415539eb0d77fbe4d3888a8325bb13277c73d4c44f6476db43e3d78",
  "docs/issues/evidence/P4-T004-review.md":
    "38a7e919c62229577e8bf2246e9cd8c5c2f402bbc02976a6724eb223cfebce09",
  "docs/issues/evidence/P4-T004.md":
    "66319cc66d7645d6220873e69f49050da74c9df178304377ee45734063c2c271",
  "docs/issues/evidence/P4-T005-audit.mjs":
    "75d0c4a0bf6d15deae6d843526c9543e8c8d5cf8d4fb6d11b129f1b17fcafca7",
  "docs/issues/evidence/P4-T005-commands.json":
    "d119ae5a02b2005011d73148b1ce796371a10fee311955ad85a729f97963435a",
  "docs/issues/evidence/P4-T005-review.md":
    "a9ec0cc6465763792e9eae34cb8cd3f7153261a95fe752cd9065bf6a26a66dff",
  "docs/issues/evidence/P4-T005.md":
    "ee06a1cbc8652daa1fec5e9ae36be0b02343d9a4bd9383b84f70be81cf9c7438",
  "docs/issues/evidence/screenshots/P4-T005-search-empty.png":
    "317967298ad5f5d04761a6c6eed5c365048beba4b8dcedff41947e3608f26e6b",
  "docs/issues/evidence/screenshots/P4-T005-search-error.png":
    "f6616551d389e5c3f106b1d34a4771eacd857929a6bdc652862c3338b50b6f2c",
  "docs/issues/evidence/screenshots/P4-T005-search-locale-filter.png":
    "f5657836d35ddc824ff42e1f9b05a337f737cd0c3bf2a347ae89bc41f6e11d10",
  "docs/issues/evidence/screenshots/P4-T005-search-pagination.png":
    "a6388749a0bf62c53d2eb1ad6037919732a4d995623fb1fcf2b77115985f4664",
  "docs/issues/evidence/screenshots/P4-T005-search-responsive-768.png":
    "c2feecfd2332a6c803d3dda745b568de4e47be06592a5144686a6a95773d61ce",
  "docs/issues/evidence/screenshots/P4-T005-search-results.png":
    "51c784ff51a2aed6f77e46d5fc00ba614e4ee59fdb02c68ffce72d20fc76e9e2",
  "docs/issues/handoffs/P4-T005-next-session.md":
    "833f8a6a952d6362c708a33f2ca6f0d68134294e544f2e2d534cb84c03df01b3",
  "docs/issues/handoffs/P4-T006-next-session.md":
    "124ff33f00e68839e3ef0178996b83257f532ed478199961717f7c875a7422ff",
  "docs/issues/phase-4/P4-T004.md":
    "7233ff4dbac4648273db20cdd44506877e5ff39829f074a0f73072b2a724163f",
  "docs/issues/phase-4/P4-T005.md":
    "45e5e369643565422272ec0249a4cfca2cecdea4f7e8e78576f4db73ccb22560",
  "packages/core-client/src/schema.gen.ts":
    "e9834831f0d755226788072229dc50aa20911917422e2be85e48a7b95833f6cd",
  "packages/search-projection-schema/README.md":
    "8853cc499ebf3372ba148efa00dd3ce25de789c13352af1b4b77be3d23ac0a68",
  "packages/search-projection-schema/fixtures/cases.json":
    "9aa96a7f8a5325f4009918dbe761827d6ed1bcc7323f5ef2d7e7fbf86c1ad3a5",
  "packages/search-projection-schema/fixtures/reader-engine-key-mismatch.json":
    "ac6ab0b652c744bba202a9ca3fc468e7a6be8d69585f91d43e6f1ae3b5f76e0a",
  "packages/search-projection-schema/fixtures/reader-with-engine-key.json":
    "54a31edaa551ddd53bfaa057f087bdfb40f62d3b7891205a2cba9fd9bd5e7a71",
  "packages/search-projection-schema/manifest.json":
    "449edab298e1fb80d8539e4a12f3b34379b60c52d6a956cbde951fcf5002aaca",
  "packages/search-projection-schema/reader-document.schema.json":
    "3ba0928fbdc8c122f67f22fb87e47fac5a5fdf54779545175a9b0146892bbbb6",
  "scripts/api-protocol.mjs":
    "af08a854dc0470007ca9f080bb54f6ca39b2b9cce1040998cb6ab3a32b7c05b1",
  "scripts/api-protocol.test.mjs":
    "271f3a22761a4bc1aae0d53357699d8c643e1658abe8cb91349375dbc1a95444",
  "scripts/openapi-contract.mjs":
    "259f41f41e66f9fb0ff7a3d473c9ff18d0843d5433e886a821c30e4f9d92f4fb",
  "scripts/openapi-contract.test.mjs":
    "78ff892eca69f355f8ec4b6262059db59a213470b68bbe6f4104f6d47da5e663",
  "scripts/reader-search-core.mjs":
    "2e545f996bf782e61cb7aebc915438195e1fe00805e695ff336ac165f40c486d",
  "scripts/search-projection-contract.mjs":
    "339d5a6990fd4a61ce82f4304cdafdb7b7f40116e771236dcb507b838a953553",
  "scripts/search-projection-contract.test.mjs":
    "ff52f4c8a59754982cc8fa3de2382907757041d57cf210543a8442a03daa4167",
  "tools/codegen/manifest.json":
    "391fad647b07c5494e57bcccacdb3df8025f9ab997dc80355de9c39e030adb24",
};
const pinned = (f) => Object.hasOwn(inheritedPins, f);

assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-4-search");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);

// Registry: only the target issue and its metadata may drift. P4-T004 stays
// at the inherited registry state (its evidence is Done but its registry row
// predates this Issue); P4-T006 must not rewrite another issue.
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at", "scope"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
// P4-T005 was delivered but left uncommitted; its registry row advanced from
// the baseline. Pin the inherited delivered fields instead of pretending the
// baseline row is current, and never allow any other issue to drift.
const inheritedDeliveredIssues = {
  "P4-T005": {
    status: "Done",
    specification: "execution",
    owner: "ZCode (GLM-5.3-Flash)",
    review: "self_review_passed",
  },
};
for (const issue of before.issues.filter((i) => i.id !== "P4-T006")) {
  const current = after.issues.find((i) => i.id === issue.id);
  const delivered = inheritedDeliveredIssues[issue.id];
  if (delivered) {
    for (const k of Object.keys(issue).filter(
      (k) => !Object.hasOwn(delivered, k),
    ))
      assert.deepEqual(current[k], issue[k], issue.id + " " + k);
    for (const [k, v] of Object.entries(delivered))
      assert.equal(current[k], v, issue.id + " inherited " + k);
  } else {
    assert.deepEqual(current, issue, issue.id);
  }
}
const target = after.issues.find((i) => i.id === "P4-T006"),
  prior = before.issues.find((i) => i.id === "P4-T006");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.deepEqual(target.depends_on, ["P3-EXIT", "P4-T003", "P4-T005"]);
assert(
  ["Ready", "In Progress", "Review", "Done"].includes(target.status),
  "unexpected P4-T006 status " + target.status,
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

// Frozen contracts this Issue must not touch stay byte-identical to the
// baseline (events, KDoc/Publication schemas and the earlier Issue evidence).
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

// Inherited P4-T004/P4-T005 delivery: pinned to the exact working-tree bytes
// observed at claim time. P4-T006 reads and reuses them; it never rewrites
// them (the handoff forbids reset/overwrite/clean of the uncommitted
// delivery).
for (const [f, pin] of Object.entries(inheritedPins))
  assert.equal(sha256(f), pin, "inherited delivery drifted: " + f);

// The 27 frozen migrations stay byte-identical; P4-T006 adds exactly one
// additive migration for the raw search metric detail.
const migrationManifest = json("backend/migrations/manifest.json");
const frozenMigrations = JSON.parse(
  old("backend/migrations/manifest.json"),
).files;
assert.equal(frozenMigrations.length, 27);
assert.deepEqual(
  migrationManifest.files.slice(0, 27),
  frozenMigrations,
  "the frozen migration order must be preserved",
);
if (target.status === "Ready")
  assert.equal(migrationManifest.files.length, 27, "no migration before claim");
if (target.status === "In Progress")
  assert(
    [27, 28].includes(migrationManifest.files.length),
    "only one additive migration while in progress",
  );
if (migrationManifest.files.length === 28)
  assert.equal(
    migrationManifest.files[27],
    "0028_search_query_metrics.sql",
    "the additive migration name is fixed",
  );
if (["Review", "Done"].includes(target.status))
  assert.equal(migrationManifest.files.length, 28, "delivery adds 0028");
for (const f of frozenMigrations)
  assert.deepEqual(
    fs.readFileSync("backend/migrations/" + f),
    old("backend/migrations/" + f),
    f + " must stay unchanged",
  );

// The prior delivery stays in place: P4-T006 instruments its two query
// surfaces; it does not reimplement them.
for (const f of [
  "backend/internal/core/reader_search.go",
  "backend/internal/core/search.go",
  "backend/internal/search/reader_document.go",
  "backend/internal/search/reader_project.go",
  "backend/internal/worker/reader_projection.go",
  "backend/cmd/reader-search-rebuild/main.go",
  "apps/site-renderer/src/pages/search.astro",
  "scripts/reader-search-query-core.mjs",
  "scripts/admin-search-query-core.mjs",
])
  assert(fs.existsSync(f), "missing prior delivery " + f);

// Isolation is never weakened by metrics: the two projections still have
// separate indexes, document schemas and query entries, and permission is
// still resolved at query time only.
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
assert.equal(readerProjection.permissionReindex, false);
assert.equal(readerProjection.accessContext.resolvedAt, "query-time");
assert.equal(readerProjection.accessContext.staleIndexNeverAuthorizes, true);
assert.equal(readerProjection.accessContext.audienceAuthorizes, false);
assert.equal(readerProjection.eventClassification.length, 31);
const changeSchema = json("api/events/change.schema.json");
assert.deepEqual(
  readerProjection.eventClassification.map((e) => e.kind).sort(),
  [...changeSchema.properties.target.properties.kind.enum].sort(),
);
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

// Historical files outside the admitted set stay byte-identical.
let protectedFiles = 0;
for (const line of git("ls-tree", "-r", baseline).split("\n")) {
  const [m, f] = line.split("\t");
  if (owned(f) || pinned(f)) continue;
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
for (const f of changed) assert(owned(f) || pinned(f), "unowned " + f);

// Delivery-state assertions: they activate only when the Issue is Review/Done,
// so the same audit can be the pre-claim gate and the delivery gate.
let delivery = null;
if (["Review", "Done"].includes(target.status)) {
  const deliveryFiles = [
    "docs/adr/ADR-031-search-metrics.md",
    "backend/migrations/0028_search_query_metrics.sql",
    "backend/internal/search/metrics.go",
    "backend/internal/search/metrics_test.go",
    "backend/internal/core/search_metrics.go",
    "backend/internal/core/search_metrics_test.go",
    "backend/cmd/search-metrics-purge/main.go",
    "backend/internal/server/zzzzzzz_search_metrics_integration_test.go",
    "docs/issues/evidence/P4-T006.md",
    "docs/issues/evidence/P4-T006-commands.json",
    "docs/issues/evidence/P4-T006-review.md",
    "docs/issues/handoffs/P4-T007-next-session.md",
  ];
  for (const f of deliveryFiles) assert(fs.existsSync(f), "missing " + f);

  // The metric carrier is one additive table with surface-isolation CHECKs,
  // a generated zero_result flag and no cross-surface columns allowed.
  const migration = fs.readFileSync(
    "backend/migrations/0028_search_query_metrics.sql",
    "utf8",
  );
  for (const term of [
    "search_query_metrics",
    "surface text NOT NULL",
    "project_id core_id",
    "site_id core_id",
    "publication_id core_id",
    "GENERATED ALWAYS AS (result_total = 0) STORED",
    "CHECK",
  ])
    assert(migration.includes(term), "migration must state " + term);
  assert.match(migration, /surface\s*=\s*'admin'/, "admin surface CHECK");
  assert.match(migration, /surface\s*=\s*'reader'/, "reader surface CHECK");

  // Rule 10 is formally carried by a new ADR: ratio semantics, explicit
  // zero denominator, 90-day raw detail, long-term daily aggregation as a
  // Phase 8 boundary, PV/UV/helpfulness not implemented, denial paths
  // excluded, and no public metric API.
  const adr = fs.readFileSync("docs/adr/ADR-031-search-metrics.md", "utf8");
  for (const term of [
    "零结果检索次数",
    "总检索次数",
    "分母为 0",
    "不计算",
    "90 天",
    "日聚合",
    "P8-T004",
    "PV",
    "UV",
    "有帮助",
    "拒绝",
    "surface",
    "热门搜索",
  ])
    assert(adr.includes(term), "ADR-031 must state " + term);

  // The recorders sit on the honest 200 paths only; the failure path logs
  // without changing the response, and the reader row binds the DB head.
  const adminHandler = fs.readFileSync(
    "backend/internal/core/search.go",
    "utf8",
  );
  assert.match(adminHandler, /recordSearchMetric/);
  assert.match(adminHandler, /search\.MetricSurfaceAdmin/);
  const readerHandler = fs.readFileSync(
    "backend/internal/core/reader_search.go",
    "utf8",
  );
  assert.match(readerHandler, /recordSearchMetric/);
  assert.match(readerHandler, /search\.MetricSurfaceReader/);
  assert.match(readerHandler, /PublicationID:\s*serving\.PublicationID/);
  const coreFile = fs.readFileSync("backend/internal/core/core.go", "utf8");
  assert.match(coreFile, /metrics\s+search\.MetricWriter/);
  const metrics = fs.readFileSync("backend/internal/search/metrics.go", "utf8");
  for (const term of [
    "MetricRetentionDays",
    "PurgeSearchMetrics",
    "ZeroResultRate",
    "PostgresMetricWriter",
    "occurred_at",
  ])
    assert(metrics.includes(term), "metrics.go must state " + term);
  // A write failure is swallowed after a warning and never becomes a 5xx.
  const coreMetrics = fs.readFileSync(
    "backend/internal/core/search_metrics.go",
    "utf8",
  );
  assert.match(coreMetrics, /slog\.Default\(\)\.Warn/);
  assert.doesNotMatch(coreMetrics, /return problem\("SEARCH_UNAVAILABLE"\)/);

  // The 90-day purge is an executable command; scheduling stays Phase 8 and
  // is therefore not asserted as delivered.
  assert(
    fs.existsSync("backend/cmd/search-metrics-purge/main.go"),
    "purge command exists",
  );
  const purge = fs.readFileSync(
    "backend/cmd/search-metrics-purge/main.go",
    "utf8",
  );
  assert.match(purge, /PurgeSearchMetrics/);
  assert.match(purge, /dry-run|dryRun/i);

  // The new core:integration suite is actually admitted by the runner.
  const integration = fs.readFileSync(
    "backend/internal/server/zzzzzzz_search_metrics_integration_test.go",
    "utf8",
  );
  assert.match(integration, /TestSearchMetricsIntegration/);
  assert.match(integration, /search_query_metrics/);
  const runner = fs.readFileSync("scripts/core-integration.mjs", "utf8");
  assert.match(runner, /SearchMetrics/, "runner whitelist");
  assert(
    integration.includes("LIVE_CONTRACT") ||
      integration.includes("TestSearchMetricsIntegration"),
    "integration suite is executable",
  );

  // The database smoke and constraint suites know the new table and its
  // surface isolation.
  const smoke = fs.readFileSync("scripts/db-smoke.mjs", "utf8");
  assert.match(smoke, /search_query_metrics/);
  assert.ok(smoke.includes("73"), "73 tables expected");
  const constraints = fs.readFileSync("scripts/db-constraints.mjs", "utf8");
  assert.match(constraints, /search_query_metrics/);
  assert.match(constraints, /zero_result/);

  // The real-stack scripts assert the metric truth on the existing runs.
  const adminScript = fs.readFileSync(
    "scripts/admin-search-query-core.mjs",
    "utf8",
  );
  assert.match(adminScript, /search_query_metrics/);
  for (const line of [
    "PASS: admin search metrics recorded only executed queries with zero-result truth",
    "PASS: admin search metrics carried the project and requested filters",
    "PASS: admin search metrics stayed empty for denied, unavailable and filter-only requests",
  ])
    assert(adminScript.includes(line), "admin script must state " + line);
  const readerScript = fs.readFileSync(
    "scripts/reader-search-query-core.mjs",
    "utf8",
  );
  assert.match(readerScript, /search_query_metrics/);
  for (const line of [
    "PASS: reader search metrics recorded only served queries bound to the database head",
    "PASS: search metrics retained 90 days and purged older detail only",
    "PASS: search metric write failure left the search response intact",
  ])
    assert(readerScript.includes(line), "reader script must state " + line);

  // OpenAPI, fixtures, events and projection contracts stay exactly at the
  // P4-T005 delivery; metrics are not a new HTTP surface.
  const api = await SwaggerParser.parse("api/openapi.yaml");
  assert.equal(api.info.version, "0.30.0");
  const ops = Object.values(api.paths).flatMap((item) =>
    Object.entries(item)
      .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
      .map(([, v]) => v.operationId),
  );
  assert.equal(ops.length, 91);
  assert.equal(Object.keys(api.paths).length, 59);
  const cases = json("api/fixtures/cases.json");
  assert.equal(cases.entries.length, 289);
  const protocol = json("api/fixtures/protocol.json");
  assert.equal(protocol.entries.length, 694);
  assert.equal(manifest.delivery.queryHandler.admin, true);
  assert.equal(manifest.delivery.queryHandler.reader, true);
  assert.deepEqual(manifest.delivery.deferredTo, { admin: [], reader: [] });

  // Evidence ledger: every required command ran from the repo root.
  const ledger = json("docs/issues/evidence/P4-T006-commands.json");
  assert(Array.isArray(ledger) && ledger.length > 0);
  for (const entry of ledger) {
    assert.equal(entry.cwd, cwd, "ledger cwd " + entry.command);
    assert(entry.command.length > 0);
    assert.equal(typeof entry.exitCode, "number");
    if (entry.log) assert(fs.existsSync(entry.log), "missing log " + entry.log);
  }
  const required = [
    "node docs/issues/evidence/P4-T006-audit.mjs",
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
    "node scripts/admin-search-query-core.mjs",
    "node scripts/reader-search-query-core.mjs",
    "node scripts/admin-search-core.mjs",
    "node scripts/reader-search-core.mjs",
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
  ]) {
    const inherited = ledger.filter((entry) => matches(entry, cmd)).at(-1);
    assert(inherited, "ledger is missing " + cmd);
    assert.equal(
      inherited.exitCode,
      1,
      "historical audit drift must be recorded",
    );
  }

  // The real-stack metric logs state their positive evidence lines.
  const adminLog = fs.readFileSync(
    ledger
      .filter((entry) =>
        matches(entry, "node scripts/admin-search-query-core.mjs"),
      )
      .at(-1).log,
    "utf8",
  );
  for (const line of [
    "PASS: admin search metrics recorded only executed queries with zero-result truth",
    "PASS: admin search metrics carried the project and requested filters",
    "PASS: admin search metrics stayed empty for denied, unavailable and filter-only requests",
  ])
    assert(adminLog.includes(line), "admin log must state " + line);
  const readerLog = fs.readFileSync(
    ledger
      .filter((entry) =>
        matches(entry, "node scripts/reader-search-query-core.mjs"),
      )
      .at(-1).log,
    "utf8",
  );
  for (const line of [
    "PASS: reader search metrics recorded only served queries bound to the database head",
    "PASS: search metrics retained 90 days and purged older detail only",
    "PASS: search metric write failure left the search response intact",
  ])
    assert(readerLog.includes(line), "reader log must state " + line);
  const smokeLog = fs.readFileSync(
    ledger.filter((entry) => matches(entry, "pnpm db:smoke")).at(-1).log,
    "utf8",
  );
  assert.match(smokeLog, /73 tables|73 表|search_query_metrics/);

  // The evidence record states the delivered boundary and honest limits.
  const evidence = fs.readFileSync("docs/issues/evidence/P4-T006.md", "utf8");
  for (const term of [
    "零分母",
    "不计算",
    "90 天",
    "P8-T004",
    "28 份",
    "73",
    "0.30.0",
    "91",
    "未交付",
    "自审",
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
    inheritedPins: Object.keys(inheritedPins).length,
    delivery,
  }),
);
