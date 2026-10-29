// Fixed admitted P3-T010 baseline. Historical inputs cannot be silently weakened.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "50beb73754799be7f13f663fd695d0329bd05dc1",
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
    maxBuffer: 128 << 20,
  });
const json = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const allowed = new Set([
  "README.md",
  "STATUS.md",
  "api/PROTOCOL.md",
  "api/README.md",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/openapi.yaml",
  "apps/site-renderer/README.md",
  "apps/site-renderer/astro.config.mjs",
  "apps/site-renderer/src/components/Footer.astro",
  "apps/site-renderer/src/components/Header.astro",
  "apps/site-renderer/src/components/KDocRenderer.astro",
  "apps/site-renderer/src/components/NavTree.astro",
  "apps/site-renderer/src/components/TOC.astro",
  "apps/site-renderer/src/layouts/ReaderLayout.astro",
  "apps/site-renderer/src/lib/loader.ts",
  "apps/site-renderer/src/lib/site.ts",
  "apps/site-renderer/src/pages/404.astro",
  "apps/site-renderer/src/pages/[...slug].astro",
  "apps/site-renderer/src/pages/index.astro",
  "apps/site-renderer/src/styles/reader.css",
  "apps/site-renderer/src/tests/reader-loader.test.ts",
  "apps/site-renderer/src/tests/renderer-ssg.test.ts",
  "apps/site-renderer/src/tests/site.test.ts",
  "apps/site-renderer/src/types.ts",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/core/publication_public.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/server/zzzz_public_reader_integration_test.go",
  "docs/adr/ADR-028-public-reader-serving.md",
  "docs/adr/README.md",
  "docs/issues/DEPENDENCIES.md",
  "docs/issues/evidence/P3-T010-audit.mjs",
  "docs/issues/evidence/P3-T010-commands.json",
  "docs/issues/evidence/P3-T010-run.py",
  "docs/issues/evidence/P3-T010.md",
  "docs/issues/evidence/P3-T010-review.md",
  "docs/issues/handoffs/P3-T012-next-session.md",
  "docs/issues/phase-3/P3-T010.md",
  "docs/issues/phase-3/README.md",
  "docs/issues/registry.json",
  "packages/core-client/src/schema.gen.ts",
  "scripts/api-protocol.mjs",
  "scripts/api-protocol.test.mjs",
  "scripts/core-integration.mjs",
  "scripts/openapi-contract.mjs",
  "scripts/openapi-contract.test.mjs",
  "scripts/site-reader-core.mjs",
  "scripts/t010-fixture-splice.mjs",
  "tools/codegen/README.md",
  "tools/codegen/manifest.json",
]);
const owned = (f) =>
  allowed.has(f) ||
  /^docs\/issues\/evidence\/logs\/P3-T010\/\d{3}\.log$/.test(f) ||
  /^docs\/issues\/evidence\/screenshots\/P3-T010-reader-[a-z0-9-]+\.png$/.test(
    f,
  );
assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-3-publishing");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter((i) => i.id !== "P3-T010"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P3-T010"),
  prior = before.issues.find((i) => i.id === "P3-T010");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (GLM-5.3)");
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-t010-audit-"));
let oldApi;
try {
  fs.writeFileSync(path.join(temp, "openapi.yaml"), old("api/openapi.yaml"));
  oldApi = await SwaggerParser.parse(path.join(temp, "openapi.yaml"));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
const api = await SwaggerParser.parse("api/openapi.yaml");
assert.equal(api.info.version, "0.22.0");
// Purely additive contract: every historical path/schema/component survives.
for (const [p, item] of Object.entries(oldApi.paths))
  assert.deepEqual(api.paths[p], item, p);
for (const [k, v] of Object.entries(oldApi.components.schemas))
  assert.deepEqual(api.components.schemas[k], v, k);
for (const k of Object.keys(oldApi.components).filter((k) => k !== "schemas"))
  assert.deepEqual(api.components[k], oldApi.components[k], k);
const ops = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
    .map(([, v]) => v.operationId),
);
assert.equal(ops.length, 87);
assert.equal(Object.keys(api.paths).length, 56);
const security = Object.values(api.paths).flatMap((item) =>
  Object.entries(item).flatMap(([, op]) =>
    op && op.operationId && op.security !== undefined
      ? [[op.operationId, op.security]]
      : [],
  ),
);
assert.deepEqual(security, [
  ["getPublicSitePublication", []],
  ["getPublicSitePublicationResource", []],
]);
for (const f of ["api/fixtures/cases.json", "api/fixtures/protocol.json"]) {
  const a = JSON.parse(old(f)),
    b = json(f);
  assert.deepEqual(b.entries.slice(0, a.entries.length), a.entries, f);
  assert(b.entries.length > a.entries.length);
  if (a.sequences) {
    assert.deepEqual(b.sequences.slice(0, a.sequences.length), a.sequences, f);
    assert.equal(b.sequences.length, a.sequences.length);
  }
}
// No migration and no event-contract change in this delivery.
const oldM = JSON.parse(old("backend/migrations/manifest.json")),
  newM = json("backend/migrations/manifest.json");
assert.deepEqual(newM, oldM);
assert.deepEqual(
  fs.readFileSync("api/events/change.schema.json"),
  old("api/events/change.schema.json"),
);
const deps = (s) =>
  s.split("\n").filter((l) => l.startsWith("| [") && !l.includes("[P3-T010]"));
assert.deepEqual(
  deps(fs.readFileSync("docs/issues/DEPENDENCIES.md", "utf8")),
  deps(old("docs/issues/DEPENDENCIES.md").toString("utf8")),
);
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
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const f of changed) assert(owned(f), "unowned " + f);
const ledger = json("docs/issues/evidence/P3-T010-commands.json");
assert(ledger.every((e) => e.cwd === cwd));
if (target.status === "Done")
  for (const cmd of [
    "pnpm toolchain:check",
    "pnpm lint",
    "pnpm test",
    "pnpm build",
    "pnpm validate-contracts",
    "pnpm codegen:check",
    "pnpm core:integration",
    "pnpm db:smoke",
    "pnpm db:constraints",
    "pnpm server:smoke",
    "pnpm worker:smoke",
    "node scripts/site-reader-core.mjs",
  ]) {
    const e = ledger
      .filter((e) =>
        e.command
          .split("&&")
          .map((c) => c.trim())
          .includes(cmd),
      )
      .at(-1);
    assert.equal(e?.exitCode, 0, "latest check " + cmd);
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
    gatesPreserved: before.gates.length,
    totalMigrations: newM.files.length,
    operations: 87,
    paths: 56,
    anonymousOperations: security.length,
  }),
);
