// Fixed P2-T018 execution baseline (post-gate remediation batch P2-E05).
// Everything outside this task's owned files stays byte-identical to the
// baseline commit, including all fixtures, contracts, migrations, generated
// code, the kdoc-tiptap persistence semantics and every historical evidence
// file (all P2-T016/P2-T017 deliverables included).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "0dc7628dad9766f485a0dd26a9f9f022bfc14d12";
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
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  "apps/admin-web/src/components/spaces/SpaceContentStructureTab.tsx",
  "apps/admin-web/src/components/spaces/structureActions.ts",
  "apps/admin-web/src/editor/previewMode.ts",
  "apps/admin-web/src/tests/structure-quick-actions.test.ts",
  "docs/issues/evidence/P2-T018-audit.mjs",
  "docs/issues/evidence/P2-T018-commands.json",
  "docs/issues/evidence/P2-T018.md",
  "docs/issues/evidence/screenshots/P2-T018-structure-quick-actions-preview-core.png",
  "docs/issues/evidence/screenshots/P2-T018-structure-quick-actions-preview-fixture.png",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/phase-2/P2-T018.md",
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
  "apps/admin-web/src/components/spaces/SpaceContentStructureTab.tsx",
  "apps/admin-web/src/components/spaces/structureActions.ts",
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  "apps/admin-web/src/editor/previewMode.ts",
  "apps/admin-web/src/tests/structure-quick-actions.test.ts",
  "docs/issues/evidence/P2-T018.md",
  "scripts/admin-editor-browser.mjs",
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

// Contracts, migrations, generated clients, fixture seeds, the kdoc-tiptap
// persistence semantics and every P2-T016/P2-T017 deliverable are untouched.
for (const file of [
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/coreapi/api.gen.go",
  "backend/migrations/manifest.json",
  "apps/admin-web/src/editor/extensions.ts",
  "apps/admin-web/src/editor/imageDisplay.ts",
  "apps/admin-web/src/editor/imageNodeView.ts",
  "apps/admin-web/src/components/editor/editor.css",
  "apps/admin-web/src/services/assetService.ts",
  "apps/admin-web/src/services/spaceService.ts",
  "apps/admin-web/src/services/documentService.ts",
  "apps/admin-web/src/components/common/CoreConnection.tsx",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "apps/admin-web/src/components/documents/DocumentManagementView.tsx",
  "apps/admin-web/src/fixtures/mockData.ts",
  "apps/admin-web/src/fixtures/editorFixture.ts",
  "apps/admin-web/src/tests/image-display.test.ts",
  "apps/admin-web/src/tests/asset-preview.test.ts",
  "packages/kdoc-tiptap/src/index.ts",
  "packages/kdoc-tiptap/src/generated/nodes.ts",
  "packages/kdoc-tiptap/src/generated/validator.js",
  "docs/issues/evidence/P2-T016.md",
  "docs/issues/evidence/P2-T016-commands.json",
  "docs/issues/evidence/P2-T016-audit.mjs",
  "docs/issues/evidence/P2-T017.md",
  "docs/issues/evidence/P2-T017-commands.json",
  "docs/issues/evidence/P2-T017-audit.mjs",
  "docs/issues/phase-2/P2-T017.md",
]) {
  assert(!changed.has(file), "Protected file must not change: " + file);
}
assert.equal(
  JSON.parse(read("backend/migrations/manifest.json")).files.length,
  JSON.parse(original("backend/migrations/manifest.json")).files.length,
);

// ---------------------------------------------------------------------------
// Task semantics spot checks (the built-in verification commands live in the
// ledger; these pin the delivered caliber inside the owned sources).
// ---------------------------------------------------------------------------
const structureTab = read(
  "apps/admin-web/src/components/spaces/SpaceContentStructureTab.tsx",
);
assert.match(structureTab, /buildEditorHash/);
assert.match(structureTab, /demo: !contractMode/);
assert.match(structureTab, /editorEntryState\(space, selectedDoc\)/);
assert.match(structureTab, /navigateToEditor\(selectedDoc, true\)/);
assert.doesNotMatch(
  structureTab,
  /demo: "editor"/,
  "the unconditional demo=editor caliber must be gone",
);

const actions = read(
  "apps/admin-web/src/components/spaces/structureActions.ts",
);
assert.match(actions, /options\.demo \? "&demo=editor" : ""/);
assert.match(actions, /options\.preview \? "&mode=preview" : ""/);
assert.match(actions, /已归档 · 文档、空间或项目已冻结，只读查看/);

const editor = read("apps/admin-web/src/components/editor/DocumentEditor.tsx");
assert.match(editor, /parsePreviewMode\(window\.location\.hash\)/);
assert.match(editor, /editable: s\.writable && !previewMode/);
assert.match(editor, /preview-banner/);
assert.match(editor, /非发布快照/);
assert.match(editor, /exitPreviewHash\(window\.location\.hash\)/);
assert.match(
  editor,
  /if \(!transaction\.docChanged \|\| !e\.isEditable\) return;/,
  "the setEditable empty-transaction emit must not mark the draft dirty",
);

const previewMode = read("apps/admin-web/src/editor/previewMode.ts");
assert.match(previewMode, /params\.delete\("mode"\)/);

// ---------------------------------------------------------------------------
// registry.json: only the P2-T018 entry's status/owner fields move; every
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
for (const issue of before.issues.filter((i) => i.id !== "P2-T018"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P2-T018");
const oldTarget = before.issues.find((i) => i.id === "P2-T018");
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
// after the cross-context self review; mirrors the P2-T016/P2-T017 pattern).
if (target.status === "Done") {
  assert.equal(target.review, "self_review_passed");
  for (const key of Object.keys(oldTarget)) {
    if (!["status", "review", "owner"].includes(key))
      assert.deepEqual(target[key], oldTarget[key], "field " + key);
  }
}

// ---------------------------------------------------------------------------
// Issue document: Execution Record filled, the verified acceptance criteria
// checked, honest limitation notes present.
// ---------------------------------------------------------------------------
const issueDoc = read("docs/issues/phase-2/P2-T018.md");
assert.match(issueDoc, /Owner \/ model: ZCode \(GLM-5\.3-Flash\)/);
assert.match(issueDoc, new RegExp(baseline.slice(0, 12)));
assert.doesNotMatch(issueDoc, /- Owner \/ model: 未认领/);
assert.match(issueDoc, /自审/);
assert.match(issueDoc, /未验证/);
assert.match(
  issueDoc,
  /- \[x\] (两按钮|只读模式|`demo=editor`)/,
  "verified acceptance criteria must be checked",
);

// ---------------------------------------------------------------------------
// Evidence ledger: real failures recorded and every required verification
// command has a passing entry at this baseline.
// ---------------------------------------------------------------------------
const ledger = JSON.parse(read("docs/issues/evidence/P2-T018-commands.json"));
assert.equal(ledger.baseline, baseline);
assert.equal(ledger.cwd, cwd);
assert.equal(ledger.owner, "ZCode (GLM-5.3-Flash)");
assert(ledger.commands.length > 0);
assert(
  ledger.commands.some(
    (c) => c.command.includes("P2-T017-audit.mjs") && c.exitCode === 0,
  ),
  "the rerun of the prior audit must be recorded as passing",
);
for (const command of [
  "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm lint",
  "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm --dir apps/admin-web exec tsc --noEmit",
  "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm --dir apps/admin-web test",
  "pnpm --dir apps/admin-web run build",
  "node scripts/admin-web-screenshots.mjs",
]) {
  assert(
    ledger.commands.some((c) => c.command === command && c.exitCode === 0),
    "Missing passing command: " + command,
  );
}
assert(
  ledger.commands.filter(
    (c) => c.command.includes("pnpm lint") && c.exitCode !== 0,
  ).length >= 2,
  "the real lint formatting failures must be recorded",
);
assert(
  ledger.commands.filter(
    (c) =>
      c.command === "node scripts/admin-web-screenshots.mjs" &&
      c.exitCode !== 0,
  ).length >= 2,
  "the intermediate failing journey runs must be recorded as real failures",
);
assert(
  ledger.commands.some(
    (c) =>
      c.command.includes("node scripts/admin-editor-browser.mjs") &&
      c.exitCode === 0 &&
      c.result.includes("no-op"),
  ),
  "the export-only no-op nature of the issue's expected command must be recorded",
);
assert(
  ledger.commands.some(
    (c) =>
      c.command ===
        "PATH=$HOME/.go/go1.25.5/bin:$PATH node scripts/admin-editor-core.mjs" &&
      c.exitCode !== 0,
  ),
  "the known admin-editor-core conflict must be recorded as a real failure",
);
assert(
  ledger.commands
    .filter((c) => c.command === "node scripts/admin-web-screenshots.mjs")
    .at(-1).exitCode === 0,
  "the final journey run must pass",
);

// ---------------------------------------------------------------------------
// Screenshot report: the two P2-T018 scenarios exist and every baseline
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
  "P2-T018-structure-quick-actions-preview-fixture",
  "P2-T018-structure-quick-actions-preview-core",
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
    newScreenshots: 2,
    historicalReportEntries: oldReport.filter(Boolean).length,
  }),
);
