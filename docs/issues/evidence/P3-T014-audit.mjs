// Fixed admitted P3-T014 baseline. Historical inputs cannot be silently weakened.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "1b9c9d35e2d663fdec579e9aa67047bfe5e181b1",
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
const allowed = new Set([
  "STATUS.md",
  "backend/internal/server/zzzzzz_publishing_joint_integration_test.go",
  "docs/issues/evidence/P3-T014-audit.mjs",
  "docs/issues/evidence/P3-T014-commands.json",
  "docs/issues/evidence/P3-T014-review.md",
  "docs/issues/evidence/P3-T014.md",
  "docs/issues/handoffs/P3-EXIT-next-session.md",
  "docs/issues/phase-3/P3-T014.md",
  "docs/issues/phase-3/README.md",
  "docs/issues/registry.json",
  "scripts/core-integration.mjs",
  "scripts/site-reader-core.mjs",
]);
const owned = (f) =>
  allowed.has(f) ||
  /^docs\/issues\/evidence\/screenshots\/P3-T014-[a-z0-9-]+\.png$/.test(f) ||
  /^docs\/issues\/evidence\/logs\/P3-T014\/[0-9a-z-]+\.log$/.test(f);
assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-3-publishing");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at", "scope"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter((i) => i.id !== "P3-T014"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P3-T014"),
  prior = before.issues.find((i) => i.id === "P3-T014");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (GLM-5.3)");
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
// P3-T014 is pure joint acceptance: the contract, fixtures, events and
// migrations stay byte-identical to the admitted baseline.
for (const f of [
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/events/change.schema.json",
  "backend/migrations/manifest.json",
])
  assert.deepEqual(fs.readFileSync(f), old(f), f + " must stay unchanged");
const api = await SwaggerParser.parse("api/openapi.yaml");
const ops = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
    .map(([, v]) => v.operationId),
);
assert.equal(ops.length, 89);
assert.equal(Object.keys(api.paths).length, 57);
assert.equal(api.info.version, "0.24.0");
const migrations = json("backend/migrations/manifest.json").files.length;
assert.equal(migrations, 26);
// The runner whitelist admits exactly one new suite and keeps the frozen
// predecessor assertions intact, appending after them.
const runner = fs.readFileSync("scripts/core-integration.mjs", "utf8");
assert.match(runner, /PublishingJoint/);
assert.match(runner, /publishing-joint/);
const predecessor = runner.indexOf(
  '"predecessor live response coverage lost"',
);
const appended = runner.indexOf(
  '"publishing joint acceptance journey was not executed"',
);
assert(predecessor >= 0 && appended > predecessor, "T014 assertion ordering");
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
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const f of changed) assert(owned(f), "unowned " + f);
const ledger = json("docs/issues/evidence/P3-T014-commands.json");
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
    "pnpm --dir apps/admin-web test",
    "pnpm --dir apps/admin-web build",
    "node scripts/site-reader-core.mjs",
    "node scripts/admin-sites-core.mjs",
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
    totalMigrations: migrations,
    operations: ops.length,
    paths: Object.keys(api.paths).length,
  }),
);
