// Fixed P2-T019 execution baseline (post-gate remediation batch P2-E05).
// Everything outside this task's owned files stays byte-identical to the
// baseline commit, including all fixtures, contracts, migrations, generated
// code, the kdoc-tiptap persistence semantics, the untouched DocumentEditor
// and every historical evidence file (all P2-T016/P2-T017/P2-T018
// deliverables included).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "7dc3dae199d1bdf570179638b29216faf0476e3f";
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
  "apps/admin-web/src/editor/taskItem.ts",
  "apps/admin-web/src/editor/extensions.ts",
  "apps/admin-web/src/components/editor/editor.css",
  "apps/admin-web/src/tests/task-list.test.ts",
  "docs/issues/evidence/P2-T019-audit.mjs",
  "docs/issues/evidence/P2-T019-commands.json",
  "docs/issues/evidence/P2-T019.md",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-checkbox-vs-bullet.png",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-persist-reopen.png",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-toggle-undo-nesting.png",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/phase-2/P2-T019.md",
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
  "apps/admin-web/src/editor/taskItem.ts",
  "apps/admin-web/src/editor/extensions.ts",
  "apps/admin-web/src/components/editor/editor.css",
  "apps/admin-web/src/tests/task-list.test.ts",
  "docs/issues/evidence/P2-T019.md",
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
// persistence semantics, the untouched P2-T018 editor deliverables and every
// P2-T016/P2-T017/P2-T018 evidence file are untouched.
for (const file of [
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/coreapi/api.gen.go",
  "backend/migrations/manifest.json",
  "packages/kdoc-schema/schema.json",
  "packages/kdoc-schema/fixtures/rich-document.json",
  "packages/kdoc-tiptap/src/index.ts",
  "packages/kdoc-tiptap/src/generated/nodes.ts",
  "packages/kdoc-tiptap/src/generated/validator.js",
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  "apps/admin-web/src/editor/imageDisplay.ts",
  "apps/admin-web/src/editor/imageNodeView.ts",
  "apps/admin-web/src/editor/previewMode.ts",
  "apps/admin-web/src/components/spaces/SpaceContentStructureTab.tsx",
  "apps/admin-web/src/components/spaces/structureActions.ts",
  "apps/admin-web/src/tests/structure-quick-actions.test.ts",
  "apps/admin-web/src/tests/image-display.test.ts",
  "apps/admin-web/src/fixtures/mockData.ts",
  "apps/admin-web/src/fixtures/editorFixture.ts",
  "docs/issues/evidence/P2-T016.md",
  "docs/issues/evidence/P2-T016-commands.json",
  "docs/issues/evidence/P2-T016-audit.mjs",
  "docs/issues/evidence/P2-T017.md",
  "docs/issues/evidence/P2-T017-commands.json",
  "docs/issues/evidence/P2-T017-audit.mjs",
  "docs/issues/evidence/P2-T018.md",
  "docs/issues/evidence/P2-T018-commands.json",
  "docs/issues/evidence/P2-T018-audit.mjs",
  "docs/issues/evidence/screenshots/P2-T018-structure-quick-actions-preview-core.png",
  "docs/issues/evidence/screenshots/P2-T018-structure-quick-actions-preview-fixture.png",
  "docs/issues/phase-2/P2-T017.md",
  "docs/issues/phase-2/P2-T018.md",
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
const taskItemModule = read("apps/admin-web/src/editor/taskItem.ts");
assert.match(taskItemModule, /export const toggleTaskItem/);
assert.match(taskItemModule, /setNodeMarkup/);
assert.match(taskItemModule, /checked: !/);
assert.match(
  taskItemModule,
  /!this\.editor\.isEditable/,
  "the read-only preview must be rejected by the editable guard",
);
assert.match(taskItemModule, /stopEvent/);
assert.match(taskItemModule, /ignoreMutation/);
assert.match(
  taskItemModule,
  /contentDOM/,
  "the task item keeps a ProseMirror-coordinated content DOM",
);

const extensions = read("apps/admin-web/src/editor/extensions.ts");
assert.match(extensions, /new TaskItemNodeView/);
assert.match(
  extensions,
  /sinkListItem\(this\.editor\.schema\.nodes\.taskItem\)/,
  "Tab must sink task items like list items",
);
assert.match(
  extensions,
  /liftListItem\(this\.editor\.schema\.nodes\.taskItem\)/,
  "Shift-Tab must lift task items like list items",
);

const css = read("apps/admin-web/src/components/editor/editor.css");
assert.match(css, /\.tiptap ul\[data-node="taskList"\]/);
assert.match(css, /list-style: none/);
assert.match(css, /input\[type="checkbox"\]/);
assert.match(
  css,
  /pointer-events: none/,
  "the checkbox must be inert in read-only views",
);

const tests = read("apps/admin-web/src/tests/task-list.test.ts");
assert.match(tests, /joins the undo\/redo history/);
assert.match(tests, /KDoc round trip keeps checked/);
assert.match(tests, /sinks a task item and Shift-Tab lifts it back/);
assert.match(tests, /without checked is still rejected/);

const journey = read("scripts/admin-editor-browser.mjs");
assert.match(
  journey,
  /prefix !== "P2-T019-"/,
  "the always-capture prefix moved to this task",
);
assert.match(journey, /PASS: P2-T019 task list checkboxes/);
assert.match(journey, /tasklist-checkbox-vs-bullet/);
assert.match(journey, /tasklist-persist-reopen/);
assert.match(
  journey,
  /schema: "kdoc"/,
  "the route-served wire draft must carry the KDoc envelope",
);

// ---------------------------------------------------------------------------
// registry.json: only the P2-T019 entry's status/owner fields move; every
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
for (const issue of before.issues.filter((i) => i.id !== "P2-T019"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P2-T019");
const oldTarget = before.issues.find((i) => i.id === "P2-T019");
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
// after the cross-context self review; mirrors the P2-T016..T018 pattern).
if (target.status === "Done") {
  assert.equal(target.review, "self_review_passed");
  for (const key of Object.keys(oldTarget)) {
    if (!["status", "review", "owner"].includes(key))
      assert.deepEqual(target[key], oldTarget[key], "field " + key);
  }
}

// ---------------------------------------------------------------------------
// Issue document: Execution Record filled, the verified acceptance criteria
// checked with the real-server combination honestly left unchecked.
// ---------------------------------------------------------------------------
const issueDoc = read("docs/issues/phase-2/P2-T019.md");
assert.match(issueDoc, /Owner \/ model: ZCode \(GLM-5\.3-Flash\)/);
assert.match(issueDoc, new RegExp(baseline.slice(0, 12)));
assert.doesNotMatch(issueDoc, /- Owner \/ model: 未认领/);
assert.match(issueDoc, /自审/);
assert.match(issueDoc, /未验证/);
assert.match(
  issueDoc,
  /- \[x\] 任务列表显示复选框/,
  "the checkbox acceptance must be checked",
);
assert.match(
  issueDoc,
  /- \[x\] Tab\/Shift-Tab/,
  "the indent acceptance must be checked",
);
assert.match(
  issueDoc,
  /- \[ \] 保存→重开/,
  "the real-server save/reopen combination stays honestly unchecked",
);

// ---------------------------------------------------------------------------
// Evidence ledger: real failures recorded and every required verification
// command has a passing entry at this baseline.
// ---------------------------------------------------------------------------
const ledger = JSON.parse(read("docs/issues/evidence/P2-T019-commands.json"));
assert.equal(ledger.baseline, baseline);
assert.equal(ledger.cwd, cwd);
assert.equal(ledger.owner, "ZCode (GLM-5.3-Flash)");
assert(ledger.commands.length > 0);
assert(
  ledger.commands.some(
    (c) => c.command.includes("P2-T018-audit.mjs") && c.exitCode === 0,
  ),
  "the rerun of the prior audit must be recorded as passing",
);
for (const command of [
  "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm lint",
  "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm --dir apps/admin-web exec tsc --noEmit",
  "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm --dir apps/admin-web test",
  "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm --dir apps/admin-web run build",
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
  "the real lint formatting/type failures must be recorded",
);
assert(
  ledger.commands.filter(
    (c) => c.command.includes("tsc --noEmit") && c.exitCode !== 0,
  ).length >= 1,
  "the first tsc failure must be recorded",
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
// Screenshot report: the three P2-T019 scenarios exist and every baseline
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
  "P2-T019-tasklist-checkbox-vs-bullet",
  "P2-T019-tasklist-toggle-undo-nesting",
  "P2-T019-tasklist-persist-reopen",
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
    newScreenshots: 3,
    historicalReportEntries: oldReport.filter(Boolean).length,
  }),
);
