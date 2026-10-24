// Fixed P2-T022 execution baseline (post-gate remediation batch P2-E06,
// third item). Everything outside this task's owned files stays
// byte-identical to the baseline commit c3ba295 (the P2-T023 closure
// commit), including all fixtures, contracts, migrations, generated code,
// the kdoc-tiptap persistence semantics, every P2-E05/P2-E06 deliverable so
// far (P2-T016..P2-T023 — the demo fixture, the WorkspaceSlot remount chain
// and the T023 back-button fix included) and every historical evidence file.
// This audit starts from the delivered working tree of a single local
// commit; the same script keeps passing after that commit lands.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "c3ba295155fe29cd910d91641f9fbbc14838d0c6";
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
// Ownership: the full-text read-only view + deep link + history entry +
// journey regression + unit tests + evidence trio + registry/issue state.
// revisionFullText.ts is a task-necessary new pure module: the admin-web
// node test runner cannot import JSX, so the render-pipeline functions the
// unit tests pin must live outside the .tsx component.
// ---------------------------------------------------------------------------
const allowed = new Set([
  "apps/admin-web/src/components/editor/RevisionReview.tsx",
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  "apps/admin-web/src/components/editor/revisionFullText.ts",
  "apps/admin-web/src/tests/revision-fulltext.test.ts",
  "scripts/admin-editor-browser.mjs",
  "docs/issues/evidence/P2-T022.md",
  "docs/issues/evidence/P2-T022-commands.json",
  "docs/issues/evidence/P2-T022-audit.mjs",
  "docs/issues/evidence/screenshots/P2-T022-review-full-text.png",
  "docs/issues/evidence/screenshots/P2-T022-review-full-text-no-base.png",
  "docs/issues/evidence/screenshots/P2-T022-review-full-text-from-history.png",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/phase-2/P2-T022.md",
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
for (const file of allowed)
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

// Contracts, migrations, generated clients, the demo fixture seed (the deep
// links run against it frozen), the workspace remount chain that was only
// instrumented during diagnosis, the diff engine the review canvas reuses,
// every prior P2-E05/P2-E06 deliverable (P2-T016..P2-T023, including the
// T023 back-button bytes) and all historical evidence are untouched.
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
  "apps/admin-web/src/fixtures/editorFixture.ts",
  "apps/admin-web/src/fixtures/mockData.ts",
  "apps/admin-web/src/editor/draftRecovery.ts",
  "apps/admin-web/src/editor/taskItem.ts",
  "apps/admin-web/src/editor/imageDisplay.ts",
  "apps/admin-web/src/editor/imageNodeView.ts",
  "apps/admin-web/src/editor/previewMode.ts",
  "apps/admin-web/src/editor/extensions.ts",
  "apps/admin-web/src/editor/blockTransform.ts",
  "apps/admin-web/src/editor/blockLink.ts",
  "apps/admin-web/src/editor/blockHighlight.ts",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "apps/admin-web/src/components/editor/editor.css",
  "apps/admin-web/src/components/snippets/SnippetBodyPreview.tsx",
  "apps/admin-web/src/services/snippetService.ts",
  "apps/admin-web/src/services/editorService.ts",
  "apps/admin-web/src/tests/revision-review.test.ts",
  "apps/admin-web/src/tests/block-transform.test.ts",
  "scripts/admin-editor-core.mjs",
  "scripts/admin-web-screenshots.mjs",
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
  "docs/issues/evidence/P2-T023.md",
  "docs/issues/evidence/P2-T023-commands.json",
  "docs/issues/evidence/P2-T023-audit.mjs",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-checkbox-vs-bullet.png",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-toggle-undo-nesting.png",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-persist-reopen.png",
  "docs/issues/evidence/screenshots/P2-T020-callout-kinds-vs-quote.png",
  "docs/issues/evidence/screenshots/P2-T020-callout-preview-readonly.png",
  "docs/issues/evidence/screenshots/P2-T020-callout-snippet-preview-warning.png",
  "docs/issues/evidence/screenshots/P2-T021-block-convert-submenu.png",
  "docs/issues/evidence/screenshots/P2-T021-block-link-copied-toast.png",
  "docs/issues/evidence/screenshots/P2-T021-block-link-highlight.png",
  "docs/issues/evidence/screenshots/P2-T023-review-back-button.png",
  "docs/issues/evidence/screenshots/P2-T023-review-back-to-editor.png",
  "docs/issues/phase-2/P2-T016.md",
  "docs/issues/phase-2/P2-T017.md",
  "docs/issues/phase-2/P2-T018.md",
  "docs/issues/phase-2/P2-T019.md",
  "docs/issues/phase-2/P2-T020.md",
  "docs/issues/phase-2/P2-T021.md",
  "docs/issues/phase-2/P2-T023.md",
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
// The P2-T023 fix survives byte-for-byte: plain header label, arrow_back
// icon kept, no double-arrow literal, error-state button intact.
assert.match(revisionReview, /<span>返回文档<\/span>/);
assert.match(revisionReview, /arrow_back/);
assert.doesNotMatch(revisionReview, /<span>← 返回文档<\/span>/);
assert.match(revisionReview, /← 返回文档\s*<\/button>/);
assert.equal(
  (revisionReview.match(/← 返回文档/g) ?? []).length,
  1,
  "exactly one ← 返回文档 literal remains (the error-state one)",
);
// P2-T022: the accessible 全文/差异 toggle (aria-pressed buttons), seeded
// once from the deep link; toggling is component-local state.
assert.match(revisionReview, /parseReviewViewParam\(initialView\)/);
assert.match(revisionReview, /aria-pressed=\{viewMode === "full"\}/);
assert.match(revisionReview, /aria-pressed=\{viewMode === "diff"\}/);
assert.match(revisionReview, />\n\s*全文\s*<\/button>/s);
assert.match(revisionReview, />\n\s*差异\s*<\/button>/s);
// The full-text canvas renders exactly the immutable revision's own body
// blocks through the shared pipeline; the collapsed unchanged-content
// summary and the diff cards stay diff-only.
assert.match(revisionReview, /fullTextBlockVMs\(targetRev\)/);
assert.match(revisionReview, /data-testid=\{`full-block-\$\{vm\.key\}`\}/);
assert.match(revisionReview, /function renderFullBlockContent/);
assert.match(revisionReview, /viewMode === "diff" \?/);
// Strictly read-only: the component imports and mounts no Tiptap editor and
// holds no save path of its own (the only approve/return decisions go through
// service.decide, the pre-existing editorial actions).
assert.doesNotMatch(revisionReview, /useEditor|EditorContent|@tiptap/);
assert.doesNotMatch(revisionReview, /service\.save\(|saveDraft\(/);

const documentEditor = read(
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
);
// The history dialog gains the 查看全文 entry; the deep-link initial view is
// parsed once from the hash and passed down; the back cleanup covers view=.
assert.match(documentEditor, /查看全文/);
assert.match(documentEditor, /reviewViewFromHash\(window\.location\.hash\)/);
assert.match(documentEditor, /initialView=\{selectedReviewView\}/);
assert.ok(
  documentEditor.includes("(&view=(full|diff))?"),
  "the back-hash cleanup regex must cover the view param",
);
assert.match(documentEditor, /setSelectedReviewView\("full"\)/);

const helper = read("apps/admin-web/src/components/editor/revisionFullText.ts");
for (const name of [
  "parseReviewViewParam",
  "reviewViewFromHash",
  "revisionFullTextBlocks",
  "fullTextBlockVMs",
  "fullBlockTypeLabel",
])
  assert.match(
    helper,
    new RegExp(`export function ${name}`),
    "helper export " + name,
  );

const unitTest = read("apps/admin-web/src/tests/revision-fulltext.test.ts");
assert.match(unitTest, /FixtureEditorService/);
assert.match(unitTest, /assert\.equal\(rev24\.body\.content\.length, 7\)/);
assert.match(unitTest, /fullTextBlockVMs\(rev23\)\.length, 5/);
assert.match(unitTest, /revision=1&view=full/);
assert.match(unitTest, /parseReviewViewParam/);

const journey = read("scripts/admin-editor-browser.mjs");
assert.match(
  journey,
  /prefix !== "P2-T022-"/,
  "the always-capture prefix moved to this task",
);
for (const prior of ["P2-T019-", "P2-T020-", "P2-T021-", "P2-T023-"])
  assert.doesNotMatch(
    journey,
    new RegExp(`prefix !== "${prior}"`),
    `the ${prior} always-capture prefix is not restored`,
  );
assert.match(journey, /PASS: P2-T022/);
assert.match(journey, /PASS: P2-T023/, "the T023 segment stays intact");
assert.match(journey, /the single arrow icon is the arrow_back glyph/);
assert.match(journey, /review-back-button/);
assert.match(journey, /review-back-to-editor/);
// The T022 segment: block-count parity with the frozen fixture, no collapsed
// summary, the masked missing revision, the genuine no-base deep link, the
// history dialog dual entries and the residue-free back cleanup.
assert.match(journey, /openReviewFresh/);
assert.match(journey, /revision=1&view=full/);
assert.match(journey, /revision=23&view=full/);
assert.match(journey, /name: "查看全文"/);
assert.match(journey, /full-block-/);
assert.match(
  journey,
  /mode=review\|revision=\|view=/,
  "the back-hash residue assertion exists",
);
assert.match(
  journey,
  /the collapsed unchanged-content summary never appears in the full-text view/,
);
assert.match(
  journey,
  /a missing exact revision never falls back to another revision's content/,
);

// ---------------------------------------------------------------------------
// registry.json: only the P2-T022 entry's status/owner fields move; every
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
for (const issue of before.issues.filter((i) => i.id !== "P2-T022"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P2-T022");
const oldTarget = before.issues.find((i) => i.id === "P2-T022");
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
// Lifecycle: only the status/review/owner fields may move (claim now;
// closure after review mirrors the P2-T016..T023 pattern).
if (target.status === "Done") {
  assert.equal(target.review, "self_review_passed");
  for (const key of Object.keys(oldTarget)) {
    if (!["status", "review", "owner"].includes(key))
      assert.deepEqual(target[key], oldTarget[key], "field " + key);
  }
}

// ---------------------------------------------------------------------------
// Issue document: Execution Record filled, every acceptance criterion
// checked, the revision=1 fixture deviation, the journey remount deviation,
// the known admin-editor-core conflict honestly recorded; self-review
// declared.
// ---------------------------------------------------------------------------
const issueDoc = read("docs/issues/phase-2/P2-T022.md");
assert.match(issueDoc, /Owner \/ model: ZCode \(GLM-5\.3-Flash\)/);
assert.match(issueDoc, new RegExp(baseline));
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
  /revision=1/,
  "the fixture revision=1 deviation is recorded",
);
assert.match(
  issueDoc,
  /goto\+reload/,
  "the journey remount deviation is recorded",
);
assert.match(issueDoc, /- \[x\] 任一既有修订/);
assert.match(issueDoc, /- \[x\] 全文 \/ 差异切换即时生效/);
assert.match(issueDoc, /- \[x\] 修订历史弹窗提供/);
assert.match(issueDoc, /- \[x\] 全文视图严格只读/);
assert.match(
  issueDoc,
  /- \[x\] `pnpm lint`、admin-web 单测、浏览器旅程脚本通过/,
);

// ---------------------------------------------------------------------------
// Evidence ledger: real failures recorded and every required verification
// command has a passing entry at this baseline.
// ---------------------------------------------------------------------------
const ledger = JSON.parse(read("docs/issues/evidence/P2-T022-commands.json"));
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
  ledger.commands.filter(
    (c) => c.command === "node scripts/admin-web-screenshots.mjs",
  ).length >= 3 &&
    ledger.commands.filter(
      (c) =>
        c.command === "node scripts/admin-web-screenshots.mjs" &&
        c.exitCode !== 0,
    ).length >= 3,
  "the real journey failures (the stale workspace remount, five failing runs) must be recorded",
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
  ledger.commands.some((c) => c.command.includes("kill -TERM 56489")),
  "the user-authorized temporary backend stop must be recorded",
);
assert(
  ledger.commands.some(
    (c) =>
      c.command.includes("./bin/docfabric-server") &&
      c.exitCode === 0 &&
      c.result.includes("76133"),
  ),
  "the successful backend restore must be recorded",
);
assert(
  ledger.commands.some(
    (c) =>
      c.command.includes("WorkspaceSlot.tsx") && c.result.includes("零差异"),
  ),
  "the byte-identical revert of the diagnosis instrumentation must be recorded",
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
// Screenshot report: the three P2-T022 scenarios exist and every baseline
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
  "P2-T022-review-full-text",
  "P2-T022-review-full-text-no-base",
  "P2-T022-review-full-text-from-history",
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
