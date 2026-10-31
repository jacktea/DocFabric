// Fixed admitted P4-T001 baseline. Historical inputs cannot be silently weakened.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "ff591806e7ed591fdd18cbffa46fac6c01b1c77f",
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
// P4-T001 is contract-only: it may add the isolation contract and docs, and
// touch the toolchain that must dispatch the real validator. Nothing else.
const added = new Set([
  "docs/adr/ADR-030-search-projection-isolation.md",
  "packages/search-projection-schema/README.md",
  "packages/search-projection-schema/manifest.json",
  "packages/search-projection-schema/admin-document.schema.json",
  "packages/search-projection-schema/reader-document.schema.json",
  "packages/search-projection-schema/fixtures/cases.json",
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
  "scripts/search-projection-contract.mjs",
  "scripts/search-projection-contract.test.mjs",
  "docs/issues/evidence/P4-T001.md",
  "docs/issues/evidence/P4-T001-audit.mjs",
  "docs/issues/evidence/P4-T001-commands.json",
  "docs/issues/evidence/P4-T001-review.md",
  "docs/issues/handoffs/P4-T002-next-session.md",
]);
const modified = new Set([
  "STATUS.md",
  "docs/adr/README.md",
  "docs/issues/DEPENDENCIES.md",
  "docs/issues/phase-4/P4-T001.md",
  "docs/issues/phase-4/README.md",
  "docs/issues/registry.json",
  "scripts/toolchain.mjs",
  "scripts/toolchain.test.mjs",
]);
const owned = (f) =>
  added.has(f) ||
  modified.has(f) ||
  /^docs\/issues\/evidence\/logs\/P4-T001\/[0-9a-z-]+\.log$/.test(f);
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
for (const issue of before.issues.filter((i) => i.id !== "P4-T001"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P4-T001"),
  prior = before.issues.find((i) => i.id === "P4-T001");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "depends_on", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.deepEqual(target.depends_on, ["P1-EXIT", "P3-EXIT"]);
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
// Every gate keeps its frozen prerequisites and status.
for (const gate of before.gates)
  assert.deepEqual(
    after.gates.find((g) => g.id === gate.id),
    gate,
    gate.id,
  );
// Contract-first means the frozen contract surface is byte-identical.
for (const f of [
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/events/change.schema.json",
  "api/events/audit.schema.json",
  "api/events/fixtures.json",
  "backend/migrations/manifest.json",
  "packages/kdoc-schema/schema.json",
  "packages/publication-schema/schema.json",
])
  assert.deepEqual(fs.readFileSync(f), old(f), f + " must stay unchanged");
const api = await SwaggerParser.parse("api/openapi.yaml");
const ops = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
    .map(([, v]) => v.operationId),
);
assert.equal(ops.length, 89, "P4-T001 adds no HTTP operation");
assert.equal(Object.keys(api.paths).length, 57);
assert.equal(api.info.version, "0.24.0");
const migrations = json("backend/migrations/manifest.json").files.length;
assert.equal(migrations, 26, "P4-T001 adds no migration");
// The isolation contract itself must stay internally consistent.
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
const admin = json("packages/search-projection-schema/admin-document.schema.json");
const reader = json("packages/search-projection-schema/reader-document.schema.json");
assert.deepEqual(admin.properties.editorialState.enum, [
  "draft",
  "in_review",
  "approved",
  "archived",
]);
assert.equal(admin.additionalProperties, false);
assert.equal(reader.additionalProperties, false);
for (const forbidden of ["editorialState", "workingCopyVersion", "spaceId"])
  assert.equal(
    reader.properties[forbidden],
    undefined,
    "reader must not carry " + forbidden,
  );
// No index client may exist yet: this Issue is contract-only.
for (const file of [...added])
  if (file.startsWith("packages/search-projection-schema/"))
    assert(!/meilisearch\.json|index-client/.test(file), file);
const contractScript = fs.readFileSync(
  "scripts/search-projection-contract.mjs",
  "utf8",
);
assert.match(contractScript, /browserAccess/);
assert.match(contractScript, /validateManifest/);
// The root toolchain must dispatch the real validator, not a directory skip.
const toolchain = fs.readFileSync("scripts/toolchain.mjs", "utf8");
assert.match(toolchain, /searchProjectionFiles/);
assert.match(toolchain, /search-projection-contract\.mjs/);
assert.match(
  toolchain,
  /"packages\/search-projection-schema"/,
  "new package must join the formal contract scan",
);
const toolchainTest = fs.readFileSync("scripts/toolchain.test.mjs", "utf8");
assert.match(toolchainTest, /searchProjectionFiles/);
assert.match(toolchainTest, /Missing search projection validation input/);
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
const ledger = json("docs/issues/evidence/P4-T001-commands.json");
assert(Array.isArray(ledger) && ledger.length > 0);
for (const entry of ledger) {
  assert.equal(entry.cwd, cwd, "ledger cwd " + entry.command);
  assert(entry.command.length > 0);
  assert.equal(typeof entry.exitCode, "number");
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
]) {
  const e = ledger
    .filter((entry) => entry.command.split("&&").map((c) => c.trim()).includes(cmd))
    .at(-1);
  assert.equal(e?.exitCode, 0, "latest check " + cmd);
  assert(e.log, "log path recorded for " + cmd);
}
// The new contract is really executed by the root command, and it passes.
const contractEntry = ledger
  .filter((entry) => entry.command.includes("search-projection-contract.mjs"))
  .at(-1);
assert.equal(contractEntry?.exitCode, 0, "search projection contract run");
const log = fs.readFileSync(contractEntry.log, "utf8");
assert.match(log, /Search projection isolation: /);
assert.match(log, /"coreKinds":31/);
assert.match(log, /"coreOperations":40/);
assert.match(log, /"violations":0/);
// The evidence record states the delivered boundary honestly.
const evidence = fs.readFileSync("docs/issues/evidence/P4-T001.md", "utf8");
for (const term of [
  "0.24.0",
  "89 操作",
  "26 份",
  "31 来源",
  "未交付",
  "自审",
])
  assert(evidence.includes(term), "evidence must state " + term);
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
    totalMigrations: migrations,
    operations: ops.length,
    paths: Object.keys(api.paths).length,
    ledgerEntries: ledger.length,
  }),
);
