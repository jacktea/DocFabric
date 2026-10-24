// Fixed P2-T023 execution baseline (post-gate remediation batch P2-E06,
// second item). Everything outside this task's owned files stays
// byte-identical to the baseline commit 62092a5 (the P2-E06 kickoff-prompt
// preparation), including all fixtures, contracts, migrations, generated
// code, the kdoc-tiptap persistence semantics, every P2-E05 deliverable
// (P2-T016..P2-T021) and every historical evidence file. This audit starts
// from a CLEAN workspace: HEAD is the baseline itself, so no leftover
// attribution is needed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "62092a524f3d22027813cc894cfa4fa7f423d654";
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
// Ownership: the single-DOM fix + journey regression + evidence trio +
// registry/issue state.
// ---------------------------------------------------------------------------
const allowed = new Set([
  "apps/admin-web/src/components/editor/RevisionReview.tsx",
  "scripts/admin-editor-browser.mjs",
  "docs/issues/evidence/P2-T023.md",
  "docs/issues/evidence/P2-T023-commands.json",
  "docs/issues/evidence/P2-T023-audit.mjs",
  "docs/issues/evidence/screenshots/P2-T023-review-back-button.png",
  "docs/issues/evidence/screenshots/P2-T023-review-back-to-editor.png",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/phase-2/P2-T023.md",
  "docs/issues/registry.json",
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
  "apps/admin-web/src/components/editor/RevisionReview.tsx",
  "scripts/admin-editor-browser.mjs",
  "docs/issues/evidence/P2-T023.md",
  "docs/issues/evidence/P2-T023-commands.json",
  "docs/issues/evidence/P2-T023-audit.mjs",
  "docs/issues/evidence/screenshots/P2-T023-review-back-button.png",
  "docs/issues/evidence/screenshots/P2-T023-review-back-to-editor.png",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/phase-2/P2-T023.md",
  "docs/issues/registry.json",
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
// persistence semantics and every P2-T016..P2-T021 deliverable (including the
// P2-E05 batch's own sources, screenshots and evidence) are untouched.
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
  "apps/admin-web/src/editor/taskItem.ts",
  "apps/admin-web/src/editor/imageDisplay.ts",
  "apps/admin-web/src/editor/imageNodeView.ts",
  "apps/admin-web/src/editor/previewMode.ts",
  "apps/admin-web/src/components/snippets/SnippetBodyPreview.tsx",
  "apps/admin-web/src/services/snippetService.ts",
  "apps/admin-web/src/fixtures/mockData.ts",
  "apps/admin-web/src/fixtures/editorFixture.ts",
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  "apps/admin-web/src/components/editor/editor.css",
  "apps/admin-web/src/editor/extensions.ts",
  "apps/admin-web/src/editor/blockTransform.ts",
  "apps/admin-web/src/editor/blockLink.ts",
  "apps/admin-web/src/editor/blockHighlight.ts",
  "apps/admin-web/src/tests/block-transform.test.ts",
  "docs/issues/evidence/P2-T016.md",
  "docs/issues/evidence/P2-T016-commands.json",
  "docs/issues/evidence/P2-T016-audit.mjs",
  "docs/issues/evidence/P2-T017.md",
  "docs/issues/evidence/P2-T017-commands.json",
  "docs/issues/evidence/P2-T017-audit.mjs",
  "docs/issues/evidence/P2-T018.md",
  "docs/issues/evidence/P2-T018-commands.json",
  "docs/issues/evidence/P2-T018-audit.mjs",
  "docs/issues/evidence/P2-T019.md",
  "docs/issues/evidence/P2-T019-commands.json",
  "docs/issues/evidence/P2-T019-audit.mjs",
  "docs/issues/evidence/P2-T020.md",
  "docs/issues/evidence/P2-T020-commands.json",
  "docs/issues/evidence/P2-T020-audit.mjs",
  "docs/issues/evidence/P2-T021.md",
  "docs/issues/evidence/P2-T021-commands.json",
  "docs/issues/evidence/P2-T021-walkthrough.md",
  "docs/issues/evidence/P2-T021-audit.mjs",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-checkbox-vs-bullet.png",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-toggle-undo-nesting.png",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-persist-reopen.png",
  "docs/issues/evidence/screenshots/P2-T020-callout-kinds-vs-quote.png",
  "docs/issues/evidence/screenshots/P2-T020-callout-preview-readonly.png",
  "docs/issues/evidence/screenshots/P2-T020-callout-snippet-preview-warning.png",
  "docs/issues/evidence/screenshots/P2-T021-block-convert-submenu.png",
  "docs/issues/evidence/screenshots/P2-T021-block-link-copied-toast.png",
  "docs/issues/evidence/screenshots/P2-T021-block-link-highlight.png",
  "docs/issues/phase-2/P2-T016.md",
  "docs/issues/phase-2/P2-T017.md",
  "docs/issues/phase-2/P2-T018.md",
  "docs/issues/phase-2/P2-T019.md",
  "docs/issues/phase-2/P2-T020.md",
  "docs/issues/phase-2/P2-T021.md",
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
const revisionReview = read(
  "apps/admin-web/src/components/editor/RevisionReview.tsx",
);
// The fix: the header back button's label span carries no literal arrow;
// the arrow_back icon stays.
assert.match(
  revisionReview,
  /<span>返回文档<\/span>/,
  "the header label is the plain 返回文档 text",
);
assert.match(revisionReview, /arrow_back/, "the arrow_back icon is kept");
assert.doesNotMatch(
  revisionReview,
  /<span>← 返回文档<\/span>/,
  "the double-arrow literal is gone",
);
// The error-state button (pure-text single arrow) must survive untouched in
// its actual source shape (no span, literal on its own line before </button>).
assert.match(
  revisionReview,
  /← 返回文档\s*<\/button>/,
  "the error-state back button literal is intact",
);
assert.equal(
  (revisionReview.match(/← 返回文档/g) ?? []).length,
  1,
  "exactly one ← 返回文档 literal remains (the error-state one)",
);

const journey = read("scripts/admin-editor-browser.mjs");
assert.match(
  journey,
  /prefix !== "P2-T023-"/,
  "the always-capture prefix moved to this task",
);
assert.match(journey, /PASS: P2-T023/);
assert.match(
  journey,
  /includes\("←"\)/,
  "the no-literal-arrow negative assertion exists",
);
assert.match(
  journey,
  /material-symbols-outlined, svg/,
  "the exactly-one-arrow assertion matches the measured Icon fallback reality",
);
assert.match(
  journey,
  /the single arrow icon is the arrow_back glyph/,
  "the arrow indicator is pinned to arrow_back",
);
assert.match(journey, /review-back-button/);
assert.match(journey, /review-back-to-editor/);
assert.match(
  journey,
  /open\("review&mode=review"\)/,
  "the review route reuses the P2-T008 open path",
);
for (const prior of ["P2-T019-", "P2-T020-", "P2-T021-"])
  assert.doesNotMatch(
    journey,
    new RegExp(`prefix !== "${prior}"`),
    `the ${prior} always-capture prefix is not restored`,
  );

// ---------------------------------------------------------------------------
// registry.json: only the P2-T023 entry's status/owner fields move; every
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
for (const issue of before.issues.filter((i) => i.id !== "P2-T023"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P2-T023");
const oldTarget = before.issues.find((i) => i.id === "P2-T023");
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (GLM-5.3-Flash)");
assert.equal(oldTarget.owner, null, "the issue was unclaimed at the baseline");
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Review") {
  assert.equal(target.review, "not_started", "Done stays with the scheduler");
  for (const key of Object.keys(oldTarget)) {
    if (!["status", "owner"].includes(key))
      assert.deepEqual(target[key], oldTarget[key], "field " + key);
  }
}
// Lifecycle: only the status/review/owner fields may move (claim + closure
// after the cross-context self review; mirrors the P2-T016..T021 pattern).
if (target.status === "Done") {
  assert.equal(target.review, "self_review_passed");
  for (const key of Object.keys(oldTarget)) {
    if (!["status", "review", "owner"].includes(key))
      assert.deepEqual(target[key], oldTarget[key], "field " + key);
  }
}

// ---------------------------------------------------------------------------
// Issue document: Execution Record filled, every acceptance criterion checked,
// the assertion-spec deviation, the environmental 8080 incident and the
// known admin-editor-core conflict honestly recorded; self-review declared.
// ---------------------------------------------------------------------------
const issueDoc = read("docs/issues/phase-2/P2-T023.md");
assert.match(issueDoc, /Owner \/ model: ZCode \(GLM-5\.3-Flash\)/);
assert.match(issueDoc, new RegExp(baseline.slice(0, 12)));
assert.doesNotMatch(issueDoc, /- Owner \/ model: 未认领/);
assert.match(issueDoc, /自审/);
assert.match(issueDoc, /未验证/);
assert.match(
  issueDoc,
  /816/,
  "the known admin-editor-core conflict is recorded",
);
assert.match(
  issueDoc,
  /arrow_back/,
  "the icon-rendering deviation is recorded",
);
assert.match(
  issueDoc,
  /- \[x\] 审阅页头部"返回文档"按钮仅呈现一个箭头图标，文字为"返回文档"。/,
);
assert.match(issueDoc, /- \[x\] 按钮点击行为、键盘焦点与可访问名称不回归。/);
assert.match(
  issueDoc,
  /- \[x\] `pnpm lint`、admin-web 单测、浏览器旅程脚本通过。/,
);

// ---------------------------------------------------------------------------
// Evidence ledger: real failures recorded and every required verification
// command has a passing entry at this baseline.
// ---------------------------------------------------------------------------
const ledger = JSON.parse(read("docs/issues/evidence/P2-T023-commands.json"));
assert.equal(ledger.baseline, baseline);
assert.equal(ledger.cwd, cwd);
assert.equal(ledger.owner, "ZCode (GLM-5.3-Flash)");
assert(ledger.commands.length > 0);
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
  ledger.commands.some(
    (c) =>
      c.command === "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm lint" &&
      c.exitCode !== 0,
  ),
  "the real prettier lint failure must be recorded",
);
assert(
  ledger.commands.filter(
    (c) => c.command === "node scripts/admin-web-screenshots.mjs",
  ).length >= 3 &&
    ledger.commands.filter(
      (c) =>
        c.command === "node scripts/admin-web-screenshots.mjs" &&
        c.exitCode !== 0,
    ).length >= 3,
  "the three real journey failures (2x live-backend 401, 1x assertion-spec timeout) must be recorded",
);
assert(
  ledger.commands.some(
    (c) =>
      c.command ===
        "PATH=$HOME/.go/go1.25.5/bin:$PATH node scripts/admin-editor-core.mjs" &&
      c.exitCode !== 0 &&
      c.result.includes("816"),
  ),
  "the known admin-editor-core conflict must be recorded as a real failure",
);
assert(
  ledger.commands.some(
    (c) =>
      c.command === "node scripts/admin-editor-browser.mjs" &&
      c.exitCode === 0 &&
      c.result.includes("no-op"),
  ),
  "the export-only no-op nature of the issue's expected command must be recorded",
);
assert(
  ledger.commands.some((c) => c.command.includes("kill 12373")),
  "the user-authorized temporary backend stop must be recorded",
);
assert(
  ledger.commands.some(
    (c) =>
      c.command.includes("./bin/docfabric-server") &&
      c.exitCode === 1 &&
      c.result.includes("password authentication failed"),
  ),
  "the failed first restart attempt must be recorded",
);
assert(
  ledger.commands.some(
    (c) =>
      c.command.includes("./bin/docfabric-server") &&
      c.exitCode === 0 &&
      c.result.includes("48835"),
  ),
  "the successful backend restore must be recorded",
);
assert(
  ledger.commands
    .filter((c) => c.command === "node scripts/admin-web-screenshots.mjs")
    .at(-1).exitCode === 0,
  "the final journey run must pass",
);
assert(
  ledger.commands
    .filter(
      (c) =>
        c.command ===
        "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm --dir apps/admin-web test",
    )
    .at(-1).exitCode === 0,
  "the final unit-test run must pass",
);

// ---------------------------------------------------------------------------
// Screenshot report: the two P2-T023 scenarios exist and every baseline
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
  "P2-T023-review-back-button",
  "P2-T023-review-back-to-editor",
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
