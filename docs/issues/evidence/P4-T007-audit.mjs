// Fixed admitted P4-T007 baseline. Historical inputs cannot be silently
// weakened. Run from the repository root.
//
// The audit freezes the start state (P4-T007 Ready) and, once the Issue is
// Review/Done, also asserts the delivered matrix surface: the ADR-030
// addendum, the rebuild/duplicate-delivery/retry-dead-letter assertions in
// the two projection scripts, the permission-change matrix in the admin
// query script, unchanged OpenAPI/projection contracts, no new migration and
// the real-stack evidence ledger.
//
// P4-T004, P4-T005 and P4-T006 were delivered but left uncommitted by user
// instruction; their working-tree bytes are pinned (not their baseline bytes),
// and this Issue never resets or cleans them. P4-T004's registry row is
// corrected to Done at claim time by the dispatcher's dependency decision;
// that single correction is admitted and recorded, no other issue row drifts.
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

// P4-T007's own surface. It extends the two real-stack projection scripts
// with the systematic matrix and the admin query script with the
// permission-change matrix; the shared ADR gains one addendum, and the
// issue/status records advance. No Go production code changes are expected.
const added = new Set([
  "docs/issues/evidence/P4-T007.md",
  "docs/issues/evidence/P4-T007-audit.mjs",
  "docs/issues/evidence/P4-T007-commands.json",
  "docs/issues/evidence/P4-T007-review.md",
  "docs/issues/handoffs/P4-T008-next-session.md",
]);
const modified = new Set([
  "STATUS.md",
  "docs/adr/ADR-030-search-projection-isolation.md",
  "docs/issues/registry.json",
  "docs/issues/phase-4/P4-T007.md",
  "docs/issues/phase-4/README.md",
  // Deliberate additive matrix assertions on the existing real-stack runs.
  "scripts/admin-search-core.mjs",
  "scripts/admin-search-query-core.mjs",
  "scripts/reader-search-core.mjs",
]);
const owned = (f) =>
  added.has(f) ||
  modified.has(f) ||
  /^docs\/issues\/evidence\/logs\/P4-T007\/[0-9a-z-]+\.log$/.test(f) ||
  /^docs\/issues\/evidence\/screenshots\/P4-T007-[0-9a-z-]+\.png$/.test(f);

// P4-T004/P4-T005/P4-T006 delivery inherited uncommitted. These bytes are
// pinned at claim time; P4-T007 reads them and must not rewrite them (the
// handoff forbids reset/overwrite/clean of the uncommitted delivery). The
// three scripts and the shared ADR in `modified` above are the only inherited
// files this Issue owns.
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
  "backend/cmd/search-metrics-purge/main.go":
    "1c13ae22c2d68eff00925059e8f263e6c76a97381b7f37fb9c7121dfe10806ce",
  "backend/cmd/worker/main.go":
    "8999f778f7dbb96893485931fb2744856d234156ef2d00cb4d187f857e7996a7",
  "backend/internal/codegenspike/replay.gen.go":
    "e693068510516ef2e62d5d517fd144d0e298bed70df5015157cf1c5005771fd5",
  "backend/internal/core/core.go":
    "d3f4c48ae14bad0ecae7edcc68b5dfc3a0eea7023c589d6f52c1cd6908f9cb90",
  "backend/internal/core/reader_search.go":
    "91ec9f7a7bfef37854effa11b7c7f5bce56e81e2b478a5aedf82368200db461d",
  "backend/internal/core/search.go":
    "de6e9d5341cac36bb77d76942df44dab0f71e64dc9442c6d93e9ad73f93a7ef6",
  "backend/internal/core/search_metrics.go":
    "17729fd59d0c15dc46441db83a593e64af31c6ecb1546d9ea90309ae44c874f7",
  "backend/internal/core/search_metrics_test.go":
    "acb1c492e1f9042289e1e41f99c823fa141dfa39d190b9fadf79789a72024f07",
  "backend/internal/coreapi/api.gen.go":
    "a6949d66b2bdc4d9eec15389a2f0dcb7df14fb7a59314689253ded8b869e5d2c",
  "backend/internal/search/meili.go":
    "335e0524e130ae43cc1ba2f82ba5d972e7960e57d04e607e35cdccc25a2a4295",
  "backend/internal/search/metrics.go":
    "4edf377c361558e82e6d915ff6fe13fdecc3a1f2b9435d5992b9d19fee3c2861",
  "backend/internal/search/metrics_test.go":
    "a932d8bd3956f24558aac96e8125f4484a40f5990d6f12bddf77759610dfa87c",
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
  "backend/internal/server/zzzzzzz_search_metrics_integration_test.go":
    "7f4f43bee754569cae7f97564769d6e693a8684501b472b1452e6282bb849c1b",
  "backend/internal/worker/reader_projection.go":
    "1222cd33589a394d1b6570cb1aff61240297b986a429cf426bbd0682bb68be9b",
  "backend/internal/worker/search_projection.go":
    "7af68c8d0d9a14c8b9d26ddcfe14920d8f14eca5569b4de7a9e45cf9bd57b369",
  "backend/migrations/0028_search_query_metrics.sql":
    "9b3ce2ff6d713153d6abbe5c5eb53a35d360388444e56e1e1bb8541f78091dc0",
  "backend/migrations/manifest.json":
    "b6ade1e75e36109a2615716d139ad67e937472e4bdbaaf40090cf996cdc50393",
  "docs/adr/ADR-031-search-metrics.md":
    "01696c7e6a65e6ce810829854cb446c8e13160113664511960f615cef5e211b3",
  "docs/adr/README.md":
    "4c0df1c2c344749699350d8a0d31640cf6ac8f03d70e2e1c05d9ed394b495961",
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
  "docs/issues/evidence/P4-T006-audit.mjs":
    "04cdd3eb58d0d77ec19c96a1b07924db05ef1880ac324105e9878975d80ab12a",
  "docs/issues/evidence/P4-T006-commands.json":
    "ffa1d792d6f187d23d88f50d35723fe6d5428fdfaca68b3698b225f56c488d11",
  "docs/issues/evidence/P4-T006-review.md":
    "027e577fe28112c8caa51e130b82e8140fc6358abcabae5476446f0c105f2b49",
  "docs/issues/evidence/P4-T006.md":
    "641f348f2b56e96cc27c6130c47864866fc7292b8049c2bc4420e90a485b7b30",
  "docs/issues/evidence/screenshots/P4-T005-search-empty.png":
    "88dd3ab5d0588ffcf9d005eb3e4a84344ab5432b7596290feb15977ae371ab9f",
  "docs/issues/evidence/screenshots/P4-T005-search-error.png":
    "f6616551d389e5c3f106b1d34a4771eacd857929a6bdc652862c3338b50b6f2c",
  "docs/issues/evidence/screenshots/P4-T005-search-locale-filter.png":
    "f5657836d35ddc824ff42e1f9b05a337f737cd0c3bf2a347ae89bc41f6e11d10",
  "docs/issues/evidence/screenshots/P4-T005-search-pagination.png":
    "2d4821fc66478126b9b774af62a403aae0d82982e6aeab7956f51056be235b02",
  "docs/issues/evidence/screenshots/P4-T005-search-responsive-768.png":
    "1d6ee11ed71c174fa5924e32eec472aec455fd66cb097ea195cb9308df133756",
  "docs/issues/evidence/screenshots/P4-T005-search-results.png":
    "3ef6bc550572dfa2511845e9d56189bb7203a6ae06ee0d2e3882666404d42fe1",
  "docs/issues/handoffs/P4-T005-next-session.md":
    "833f8a6a952d6362c708a33f2ca6f0d68134294e544f2e2d534cb84c03df01b3",
  "docs/issues/handoffs/P4-T006-next-session.md":
    "124ff33f00e68839e3ef0178996b83257f532ed478199961717f7c875a7422ff",
  "docs/issues/handoffs/P4-T007-next-session.md":
    "18f9bcb76b459a5bf1040e3dab93d7d701822a61b280013e23e9d1de9df5d267",
  "docs/issues/phase-4/P4-T004.md":
    "7233ff4dbac4648273db20cdd44506877e5ff39829f074a0f73072b2a724163f",
  "docs/issues/phase-4/P4-T005.md":
    "45e5e369643565422272ec0249a4cfca2cecdea4f7e8e78576f4db73ccb22560",
  "docs/issues/phase-4/P4-T006.md":
    "800ba9fe29e61bc9a37ab4c4e2bc68abef029c90a00f5dec1e7418be26d422e0",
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
  "scripts/core-integration.mjs":
    "76847e0dff77b3c7626ea70987d63e395d3c38d13374163d06b6cdd7eef4090e",
  "scripts/db-constraints.mjs":
    "02ccbcf6f7b42c9ab733badbc43a53547cd21944f1093575e23a81c1c2baf503",
  "scripts/db-migrate.test.mjs":
    "5817c6d48630fc1158a31f22813789648186e69ede85a8581b8afb495c3bccc2",
  "scripts/db-smoke.mjs":
    "5ad05863ac1eb94e20726100a210138e38e25cdd0e6c5ad77608e3407a08a844",
  "scripts/openapi-contract.mjs":
    "259f41f41e66f9fb0ff7a3d473c9ff18d0843d5433e886a821c30e4f9d92f4fb",
  "scripts/openapi-contract.test.mjs":
    "78ff892eca69f355f8ec4b6262059db59a213470b68bbe6f4104f6d47da5e663",
  "scripts/reader-search-query-core.mjs":
    "5619a9c3be895dff4c2157c29b56282d5e3cbddb3f768d9de072ddc6cd5ef256",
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

// Registry: only the target issue and the admitted P4-T004 dependency
// correction may drift. P4-T005/P4-T006 were delivered but left uncommitted;
// their rows advanced from the baseline and are pinned as inherited values.
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at", "scope"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
const inheritedDeliveredIssues = {
  "P4-T004": {
    status: "Done",
    specification: "execution",
    owner: "ZCode (deepseek-v4.1-flash)",
    review: "self_review_passed",
  },
  "P4-T005": {
    status: "Done",
    specification: "execution",
    owner: "ZCode (GLM-5.3-Flash)",
    review: "self_review_passed",
  },
  "P4-T006": {
    status: "Done",
    specification: "execution",
    owner: "ZCode (deepseek-v4.1-flash-eco)",
    review: "self_review_passed",
  },
};
for (const issue of before.issues.filter((i) => i.id !== "P4-T007")) {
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
const target = after.issues.find((i) => i.id === "P4-T007"),
  prior = before.issues.find((i) => i.id === "P4-T007");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.deepEqual(target.depends_on, ["P3-EXIT", "P4-T002", "P4-T004"]);
assert(
  ["Ready", "In Progress", "Review", "Done"].includes(target.status),
  "unexpected P4-T007 status " + target.status,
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

// Inherited delivery: pinned to the exact working-tree bytes observed at
// claim time.
for (const [f, pin] of Object.entries(inheritedPins))
  assert.equal(sha256(f), pin, "inherited delivery drifted: " + f);

// The 27 frozen migrations stay byte-identical; P4-T006's additive 0028 is
// inherited as delivered and P4-T007 adds no migration at all.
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
assert.equal(
  migrationManifest.files.length,
  28,
  "P4-T007 adds no migration beyond inherited 0028",
);
assert.equal(
  migrationManifest.files[27],
  "0028_search_query_metrics.sql",
  "the inherited additive migration name is fixed",
);
for (const f of frozenMigrations)
  assert.deepEqual(
    fs.readFileSync("backend/migrations/" + f),
    old("backend/migrations/" + f),
    f + " must stay unchanged",
  );
// Inherited 0028 is covered by the working-tree pin above (it is not part of
// the baseline commit).

// The prior deliveries stay in place: the matrix exercises their rebuild
// commands and query surfaces; it does not reimplement them.
for (const f of [
  "backend/cmd/admin-search-rebuild/main.go",
  "backend/cmd/reader-search-rebuild/main.go",
  "backend/internal/search/project.go",
  "backend/internal/search/reader_project.go",
  "backend/internal/worker/search_projection.go",
  "backend/internal/worker/reader_projection.go",
  "backend/internal/core/search.go",
  "backend/internal/core/reader_search.go",
  "backend/internal/search/metrics.go",
  "scripts/admin-search-core.mjs",
  "scripts/reader-search-core.mjs",
  "scripts/admin-search-query-core.mjs",
  "scripts/reader-search-query-core.mjs",
])
  assert(fs.existsSync(f), "missing prior delivery " + f);

// Isolation is never weakened by the matrix: separate indexes, schemas and
// query entries; rebuild units and permission resolution stay frozen.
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
    "docs/adr/ADR-030-search-projection-isolation.md",
    "docs/issues/phase-4/P4-T007.md",
    "docs/issues/evidence/P4-T007.md",
    "docs/issues/evidence/P4-T007-commands.json",
    "docs/issues/evidence/P4-T007-review.md",
    "docs/issues/handoffs/P4-T008-next-session.md",
  ];
  for (const f of deliveryFiles) assert(fs.existsSync(f), "missing " + f);

  // The ADR addendum freezes the matrix semantics: rebuild unit/convergence,
  // idempotency, no deletion on failure, duplicate delivery, retry/dead
  // letter, and authorization changes that only ever resolve at query time.
  const adr = fs.readFileSync(
    "docs/adr/ADR-030-search-projection-isolation.md",
    "utf8",
  );
  for (const term of [
    "Addendum 2026-11-06 — 重建、重试与授权变更矩阵（P4-T007）",
    "重建单元",
    "幂等",
    "重复投递",
    "死信",
    "授权",
    "查询期",
    "陈旧索引",
    "矩阵",
  ])
    assert(adr.includes(term), "ADR-030 addendum must state " + term);

  // The admin projection script proves rebuild convergence/idempotency, the
  // honest rebuild failure and duplicate-delivery inbox semantics.
  const adminCore = fs.readFileSync("scripts/admin-search-core.mjs", "utf8");
  for (const line of [
    "PASS: admin rebuild is idempotent — second run wrote the same keys and deleted nothing",
    "PASS: admin rebuild failed honestly with the engine down and left the index intact",
    "PASS: duplicate admin delivery was acknowledged by the inbox without any index write",
    "PASS: crash-window redelivery converged the admin index without duplicate documents",
  ])
    assert(adminCore.includes(line), "admin script must state " + line);
  assert.match(adminCore, /search_projection_inbox/);
  assert.match(adminCore, /processed_at\s*=\s*NULL/i);
  assert.match(adminCore, /maxAttempts|attempts/);

  // The reader projection script proves the same for the reader family, that
  // rebuild never admits an unactivated candidate, and that deactivation is
  // effective at query time while the stale family is still indexed.
  const readerCore = fs.readFileSync("scripts/reader-search-core.mjs", "utf8");
  for (const line of [
    "PASS: reader rebuild is idempotent — second run wrote the same keys and deleted no stale key",
    "PASS: reader rebuild removed an injected stale family key and never admitted the unactivated candidate",
    "PASS: reader rebuild left the admin projection index untouched",
    "PASS: reader rebuild failed honestly with the engine down and left the serving family intact",
    "PASS: duplicate reader delivery was acknowledged by the inbox without any index write",
    "PASS: crash-window redelivery converged the reader index without duplicate documents",
    "PASS: deactivation took effect at query time while the stale reader family was still indexed, and rebuild removed it",
  ])
    assert(readerCore.includes(line), "reader script must state " + line);
  assert.match(readerCore, /search_projection_inbox/);
  assert.match(readerCore, /searchSite|search\?q=/);

  // The admin query script proves permission revocation with the worker
  // stopped: immediate denial, no index write, no facet leak, no metric row.
  const adminQuery = fs.readFileSync(
    "scripts/admin-search-query-core.mjs",
    "utf8",
  );
  for (const line of [
    "PASS: permission revocation with the worker stopped denied instantly with zero index writes, facet leaks and denied-path metric rows",
  ])
    assert(adminQuery.includes(line), "admin query script must state " + line);
  assert.match(adminQuery, /search_query_metrics/);

  // The rebuild commands still reconcile by unit and delete truthless keys.
  const adminRebuild = fs.readFileSync(
    "backend/cmd/admin-search-rebuild/main.go",
    "utf8",
  );
  assert.match(adminRebuild, /ReconcileProject/);
  const readerRebuild = fs.readFileSync(
    "backend/cmd/reader-search-rebuild/main.go",
    "utf8",
  );
  assert.match(readerRebuild, /ReconcileSite/);
  const project = fs.readFileSync("backend/internal/search/project.go", "utf8");
  assert.match(project, /LoadProjectDocuments/);
  const readerProject = fs.readFileSync(
    "backend/internal/search/reader_project.go",
    "utf8",
  );
  assert.match(readerProject, /LoadServingPublication/);
  assert.match(readerProject, /ReconcileSite/);

  // The worker consumers keep the inbox dedupe and the trigger allowlists.
  const adminWorker = fs.readFileSync(
    "backend/internal/worker/search_projection.go",
    "utf8",
  );
  assert.match(adminWorker, /search_projection_inbox/);
  assert.match(adminWorker, /AdminSearchConsumer/);
  const readerWorker = fs.readFileSync(
    "backend/internal/worker/reader_projection.go",
    "utf8",
  );
  assert.match(readerWorker, /search_projection_inbox/);
  assert.match(readerWorker, /ReaderSearchConsumer/);

  // OpenAPI, fixtures, events and projection contracts stay exactly at the
  // P4-T005/P4-T006 delivery; the matrix is not a new HTTP surface.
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
  const ledger = json("docs/issues/evidence/P4-T007-commands.json");
  assert(Array.isArray(ledger) && ledger.length > 0);
  for (const entry of ledger) {
    assert.equal(entry.cwd, cwd, "ledger cwd " + entry.command);
    assert(entry.command.length > 0);
    assert.equal(typeof entry.exitCode, "number");
    if (entry.log) assert(fs.existsSync(entry.log), "missing log " + entry.log);
  }
  const required = [
    "node docs/issues/evidence/P4-T007-audit.mjs",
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
  // they fail by design because the shared scripts/ADR advanced. The drift is
  // recorded, never relaxed or hidden.
  for (const cmd of [
    "node docs/issues/evidence/P4-T004-audit.mjs",
    "node docs/issues/evidence/P4-T005-audit.mjs",
    "node docs/issues/evidence/P4-T006-audit.mjs",
  ]) {
    const inherited = ledger.filter((entry) => matches(entry, cmd)).at(-1);
    assert(inherited, "ledger is missing " + cmd);
    assert.equal(
      inherited.exitCode,
      1,
      "historical audit drift must be recorded",
    );
  }

  // The real-stack logs state their positive evidence lines.
  const logOf = (cmd) =>
    fs.readFileSync(
      ledger.filter((entry) => matches(entry, cmd)).at(-1).log,
      "utf8",
    );
  const adminLog = logOf("node scripts/admin-search-core.mjs");
  for (const line of [
    "PASS: admin rebuild is idempotent — second run wrote the same keys and deleted nothing",
    "PASS: admin rebuild failed honestly with the engine down and left the index intact",
    "PASS: duplicate admin delivery was acknowledged by the inbox without any index write",
    "PASS: crash-window redelivery converged the admin index without duplicate documents",
  ])
    assert(adminLog.includes(line), "admin log must state " + line);
  const readerLog = logOf("node scripts/reader-search-core.mjs");
  for (const line of [
    "PASS: reader rebuild is idempotent — second run wrote the same keys and deleted no stale key",
    "PASS: reader rebuild removed an injected stale family key and never admitted the unactivated candidate",
    "PASS: reader rebuild left the admin projection index untouched",
    "PASS: reader rebuild failed honestly with the engine down and left the serving family intact",
    "PASS: duplicate reader delivery was acknowledged by the inbox without any index write",
    "PASS: crash-window redelivery converged the reader index without duplicate documents",
    "PASS: deactivation took effect at query time while the stale reader family was still indexed, and rebuild removed it",
  ])
    assert(readerLog.includes(line), "reader log must state " + line);
  const adminQueryLog = logOf("node scripts/admin-search-query-core.mjs");
  assert(
    adminQueryLog.includes(
      "PASS: permission revocation with the worker stopped denied instantly with zero index writes, facet leaks and denied-path metric rows",
    ),
    "admin query log must state the permission matrix",
  );

  // The evidence record states the delivered boundary and honest limits.
  const evidence = fs.readFileSync("docs/issues/evidence/P4-T007.md", "utf8");
  for (const term of [
    "重建",
    "幂等",
    "重复投递",
    "死信",
    "授权",
    "陈旧索引",
    "28 份",
    "0.30.0",
    "91",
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
    inheritedPins: Object.keys(inheritedPins).length,
    delivery,
  }),
);
