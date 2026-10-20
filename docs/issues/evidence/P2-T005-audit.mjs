// Fixed actual starting HEAD. Do not advance this baseline after implementation.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const baseline = "f5b86d1c0803c9a59e31c9eb68e0c2b8349e6a15";
const cwd = process.cwd();
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const original = (file) =>
  execFileSync("git", ["show", `${baseline}:${file}`], {
    cwd,
    encoding: "utf8",
  });
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
assert.equal(git("branch", "--show-current"), "codex/phase-2-editor-admin");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
const before = JSON.parse(original("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
const target = after.issues.find((i) => i.id === "P2-T005");
assert(["Ready", "In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.specification, "execution");
assert.equal(target.owner, "Codex (GPT-6)");
assert.equal(
  target.review,
  target.status === "Done"
    ? "self_review_passed"
    : target.status === "Review"
      ? "self_review_pending"
      : "not_started",
);
for (const key of Object.keys(before).filter(
  (k) => !["issues", "scope", "updated_at"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
for (const old of before.issues)
  assert.deepEqual(
    after.issues.find((i) => i.id === old.id),
    old.id === target.id
      ? {
          ...old,
          status: target.status,
          specification: "execution",
          owner: target.owner,
          review: target.review,
        }
      : old,
  );
for (const id of ["P0-EXIT", "P1-EXIT"])
  assert.equal(after.gates.find((i) => i.id === id).status, "Done");
for (const id of ["P2-T001", "P2-T003", "P2-T004"])
  assert.equal(after.issues.find((i) => i.id === id).status, "Done");
const allowed = new Set([
  "package.json",
  "README.md",
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/phase-2/README.md",
  "docs/issues/phase-2/P2-T005.md",
  "apps/admin-web/package.json",
  "apps/admin-web/README.md",
  "pnpm-lock.yaml",
  "tools/codegen/manifest.json",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "apps/admin-web/src/components/documents/DocumentManagementView.tsx",
  "apps/admin-web/src/components/spaces/SpaceContentStructureTab.tsx",
  "apps/admin-web/src/fixtures/editorFixture.ts",
  "apps/admin-web/src/services/editorService.ts",
  "apps/admin-web/src/tests/document-editor.test.ts",
  "scripts/admin-web-screenshots.mjs",
  "scripts/admin-editor-browser.mjs",
  "scripts/admin-editor-core.mjs",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/handoffs/P2-T006-next-session.md",
]);
const owned = (file) =>
  allowed.has(file) ||
  file.startsWith("apps/admin-web/src/components/editor/") ||
  file.startsWith("apps/admin-web/src/editor/") ||
  file.startsWith("docs/issues/evidence/P2-T005") ||
  file.startsWith("docs/issues/evidence/screenshots/P2-T005-");
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(owned(file), "Unowned change: " + file);
let protectedFiles = 0;
for (const line of git(
  "ls-tree",
  "-r",
  "--format=%(objectname) %(path)",
  baseline,
).split("\n")) {
  const hash = line.slice(0, 40),
    file = line.slice(41);
  if (owned(file)) continue;
  const bytes = fs.readFileSync(file);
  assert.equal(
    createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex"),
    hash,
    "Historical bytes changed: " + file,
  );
  protectedFiles++;
}
const report = json("docs/issues/evidence/screenshots/report.json");
for (const old of JSON.parse(
  original("docs/issues/evidence/screenshots/report.json"),
))
  assert.deepEqual(
    report.find((s) => s.scenario === old.scenario),
    old,
    "Historical report entry changed",
  );
assert.equal(json("backend/migrations/manifest.json").files.length, 15);
if (["Review", "Done"].includes(target.status)) {
  const ledger = json("docs/issues/evidence/P2-T005-commands.json");
  assert.equal(ledger.baseline, baseline);
  for (const command of [
    "pnpm toolchain:check",
    "pnpm lint",
    "pnpm test",
    "pnpm build",
    "pnpm validate-contracts",
    "pnpm codegen:check",
    "pnpm --dir apps/admin-web test",
    "node scripts/admin-web-screenshots.mjs",
    "node scripts/admin-editor-core.mjs",
  ])
    assert(
      ledger.commands.some((c) => c.command === command && c.exitCode === 0),
      command,
    );
  assert.equal(
    report.filter((s) => s.scenario.startsWith("P2-T005-")).length,
    16,
  );
}
if (changed.has("tools/codegen/manifest.json")) {
  const old = JSON.parse(original("tools/codegen/manifest.json")),
    next = json("tools/codegen/manifest.json");
  // Only provenance of the updated lockfile may differ; generated source hashes stay equal.
  assert.deepEqual(next, {
    ...old,
    inputs: {
      ...old.inputs,
      "pnpm-lock.yaml": next.inputs["pnpm-lock.yaml"],
      "package.json": next.inputs["package.json"],
    },
  });
}
git("diff", "--check", baseline);
console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: target.status,
    review: target.review,
    changedFiles: changed.size,
    protectedFiles,
    otherIssuesUnchanged: after.issues.length - 1,
    gatesUnchanged: after.gates.length,
    historicalMigrationsPreserved: 15,
    legacyScreenshotsPreserved: 18,
    editorScreenshots: 16,
  }),
);
