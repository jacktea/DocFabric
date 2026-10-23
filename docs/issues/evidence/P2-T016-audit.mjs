// Fixed P2-T016 execution baseline (post-gate remediation batch P2-E05).
// Everything outside this task's owned files stays byte-identical to the
// baseline commit, including all fixtures, contracts, migrations, generated
// code and every historical evidence file.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "f78af67bb58f28aed63aad9f3467713bc22022b0";
const cwd = process.cwd();
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const original = (file) =>
  execFileSync("git", ["show", `${baseline}:${file}`], {
    cwd,
    encoding: "utf8",
  });
const read = (file) => fs.readFileSync(path.join(cwd, file), "utf8");

assert.equal(git("branch", "--show-current"), "codex/phase-3-publishing");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);

// ---------------------------------------------------------------------------
// Ownership: task source + tests + scripts + evidence + registry/issue state.
// ---------------------------------------------------------------------------
const allowed = new Set([
  "apps/admin-web/src/components/assets/AssetManagementView.tsx",
  "apps/admin-web/src/components/assets/AssetPickerModal.tsx",
  "apps/admin-web/src/components/assets/AssetPreview.tsx",
  "apps/admin-web/src/components/assets/assetPreview.ts",
  "apps/admin-web/src/tests/asset-preview.test.ts",
  "docs/issues/evidence/P2-T016-audit.mjs",
  "docs/issues/evidence/P2-T016-commands.json",
  "docs/issues/evidence/P2-T016.md",
  "docs/issues/evidence/screenshots/P2-T016-asset-core-states.png",
  "docs/issues/evidence/screenshots/P2-T016-asset-picker-core-preview.png",
  "docs/issues/evidence/screenshots/P2-T016-asset-picker-preview.png",
  "docs/issues/evidence/screenshots/P2-T016-asset-real-preview.png",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/phase-2/P2-T016.md",
  "docs/issues/registry.json",
  "scripts/admin-editor-browser.mjs",
]);

const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed)
  assert(allowed.has(file), "Unowned change: " + file);
for (const file of [
  "apps/admin-web/src/components/assets/AssetPreview.tsx",
  "apps/admin-web/src/components/assets/assetPreview.ts",
  "apps/admin-web/src/tests/asset-preview.test.ts",
  "docs/issues/evidence/P2-T016.md",
])
  assert(changed.has(file), "Missing owned change: " + file);

// ---------------------------------------------------------------------------
// Historical bytes: every baseline file outside the owned set is untouched.
// ---------------------------------------------------------------------------
let protectedFiles = 0;
for (const line of git(
  "ls-tree",
  "-r",
  "--format=%(objectname) %(path)",
  baseline,
).split("\n")) {
  const hash = line.slice(0, 40),
    file = line.slice(41);
  if (allowed.has(file)) continue;
  const bytes = fs.readFileSync(file);
  assert.equal(
    createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex"),
    hash,
    "Historical bytes changed: " + file,
  );
  protectedFiles += 1;
}

// Contracts, migrations, generated clients and fixture seeds are untouched.
for (const file of [
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/coreapi/api.gen.go",
  "backend/migrations/manifest.json",
  "apps/admin-web/src/services/assetService.ts",
]) {
  assert(!changed.has(file), "Protected file must not change: " + file);
}
assert.equal(
  JSON.parse(read("backend/migrations/manifest.json")).files.length,
  JSON.parse(original("backend/migrations/manifest.json")).files.length,
);

// ---------------------------------------------------------------------------
// registry.json: only the P2-T016 entry's status/owner fields move; every
// other issue, epic, gate and the schema stay exactly as at the baseline.
// ---------------------------------------------------------------------------
const before = JSON.parse(original("docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
assert.equal(after.schema_version, before.schema_version);
assert.equal(after.state_source, before.state_source);
assert.deepEqual(after.statuses, before.statuses);
assert.deepEqual(after.epics, before.epics);
assert.deepEqual(after.gates, before.gates);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter((i) => i.id !== "P2-T016"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P2-T016");
const oldTarget = before.issues.find((i) => i.id === "P2-T016");
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (GLM-5.3-Flash)");
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Review") {
  assert.equal(target.review, "not_started", "Done stays with the scheduler");
  for (const key of Object.keys(oldTarget)) {
    if (!["status", "owner"].includes(key))
      assert.deepEqual(target[key], oldTarget[key], "field " + key);
  }
}
// Lifecycle: only the status/review/owner fields may move (claim + closure
// after the cross-context self review; mirrors the P3-T001 audit pattern).
if (target.status === "Done") {
  assert.equal(target.review, "self_review_passed");
  for (const key of Object.keys(oldTarget)) {
    if (!["status", "review", "owner"].includes(key))
      assert.deepEqual(target[key], oldTarget[key], "field " + key);
  }
}

// ---------------------------------------------------------------------------
// Issue document: Execution Record filled, at least the verified acceptance
// criteria checked, honest limitation notes present.
// ---------------------------------------------------------------------------
const issueDoc = read("docs/issues/phase-2/P2-T016.md");
assert.match(issueDoc, /Owner \/ model: ZCode \(GLM-5\.3-Flash\)/);
assert.match(issueDoc, new RegExp(baseline.slice(0, 12)));
assert.doesNotMatch(issueDoc, /- Owner \/ model: 未认领/);
assert.match(issueDoc, /自审/);
assert.match(issueDoc, /未验证/);
assert.match(
  issueDoc,
  /- \[x\] (fixture 与真实 Core|401\/403|非图片类型|objectURL)/,
  "verified acceptance criteria must be checked",
);

// ---------------------------------------------------------------------------
// Evidence ledger: real failures recorded and every required verification
// command has a passing entry at this baseline.
// ---------------------------------------------------------------------------
const ledger = JSON.parse(read("docs/issues/evidence/P2-T016-commands.json"));
assert.equal(ledger.baseline, baseline);
assert.equal(ledger.cwd, cwd);
assert.equal(ledger.owner, "ZCode (GLM-5.3-Flash)");
assert(ledger.commands.length > 0);
assert(
  ledger.commands.some(
    (c) => c.command.includes("P3-T001-audit.mjs") && c.exitCode !== 0,
  ),
  "the rerun of the prior audit and its known registration drift must be recorded",
);
for (const command of [
  "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm lint",
  "pnpm --dir apps/admin-web test",
  "pnpm --dir apps/admin-web exec tsc --noEmit",
  "pnpm --dir apps/admin-web run build",
  "node scripts/admin-web-screenshots.mjs",
]) {
  assert(
    ledger.commands.some((c) => c.command === command && c.exitCode === 0),
    "Missing passing command: " + command,
  );
}
assert(
  ledger.commands.some(
    (c) =>
      c.command ===
        "PATH=$HOME/.go/go1.25.5/bin:$PATH node scripts/admin-editor-core.mjs" &&
      c.exitCode !== 0,
  ),
  "the known admin-editor-core conflict must be recorded as a real failure",
);

// ---------------------------------------------------------------------------
// Screenshot report: the four P2-T016 scenarios exist and every baseline
// scenario entry is preserved unchanged (purely additive merge).
// ---------------------------------------------------------------------------
const oldReport = JSON.parse(
  original("docs/issues/evidence/screenshots/report.json"),
);
const newReport = JSON.parse(
  read("docs/issues/evidence/screenshots/report.json"),
);
const newScenarios = new Set(newReport.filter(Boolean).map((r) => r.scenario));
for (const name of [
  "P2-T016-asset-real-preview",
  "P2-T016-asset-picker-preview",
  "P2-T016-asset-core-states",
  "P2-T016-asset-picker-core-preview",
])
  assert(newScenarios.has(name), "Missing new screenshot entry: " + name);
for (const entry of oldReport.filter(Boolean)) {
  const fresh = newReport.find((r) => r.scenario === entry.scenario);
  assert.deepEqual(fresh, entry, "historical report entry " + entry.scenario);
  assert(
    fs.existsSync(path.join(cwd, entry.file)),
    "historical screenshot missing: " + entry.file,
  );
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
    newScreenshots: 4,
    historicalReportEntries: oldReport.filter(Boolean).length,
  }),
);
