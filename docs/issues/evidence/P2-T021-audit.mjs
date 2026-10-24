// Fixed P2-T021 execution baseline (post-gate remediation batch P2-E05, final
// item). Everything outside this task's owned files stays byte-identical to
// the baseline commit 32812ec (the P2-T020 closure), including all fixtures,
// contracts, migrations, generated code, the kdoc-tiptap persistence
// semantics, every P2-T016..P2-T020 deliverable and every historical evidence
// file. This audit starts from an INTERRUPTED-PREDECESSOR workspace: the
// previous executor left uncommitted P2-T021 work on files that the P2-T020
// audit protects, so the recorded P2-T020-audit rerun fails by design and its
// leftovers are attributed and absorbed into this task's ownership.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "32812ecf2359fec1241c1617bee346b9f3edd152";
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
  "apps/admin-web/src/components/editor/editor.css",
  "apps/admin-web/src/editor/extensions.ts",
  "apps/admin-web/src/editor/blockTransform.ts",
  "apps/admin-web/src/editor/blockLink.ts",
  "apps/admin-web/src/editor/blockHighlight.ts",
  "apps/admin-web/src/tests/block-transform.test.ts",
  "scripts/admin-editor-browser.mjs",
  "docs/issues/evidence/P2-T021.md",
  "docs/issues/evidence/P2-T021-commands.json",
  "docs/issues/evidence/P2-T021-walkthrough.md",
  "docs/issues/evidence/P2-T021-audit.mjs",
  "docs/issues/evidence/screenshots/P2-T021-block-convert-submenu.png",
  "docs/issues/evidence/screenshots/P2-T021-block-link-copied-toast.png",
  "docs/issues/evidence/screenshots/P2-T021-block-link-highlight.png",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/phase-2/P2-T021.md",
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
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  "apps/admin-web/src/editor/extensions.ts",
  "apps/admin-web/src/editor/blockTransform.ts",
  "apps/admin-web/src/editor/blockLink.ts",
  "apps/admin-web/src/editor/blockHighlight.ts",
  "apps/admin-web/src/tests/block-transform.test.ts",
  "apps/admin-web/src/components/editor/editor.css",
  "scripts/admin-editor-browser.mjs",
  "docs/issues/evidence/P2-T021.md",
  "docs/issues/evidence/P2-T021-commands.json",
  "docs/issues/evidence/P2-T021-walkthrough.md",
  "docs/issues/evidence/P2-T021-audit.mjs",
  "docs/issues/phase-2/P2-T021.md",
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
// persistence semantics and every P2-T016..P2-T020 deliverable are untouched.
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
  "docs/issues/evidence/screenshots/P2-T019-tasklist-checkbox-vs-bullet.png",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-toggle-undo-nesting.png",
  "docs/issues/evidence/screenshots/P2-T019-tasklist-persist-reopen.png",
  "docs/issues/evidence/screenshots/P2-T020-callout-kinds-vs-quote.png",
  "docs/issues/evidence/screenshots/P2-T020-callout-preview-readonly.png",
  "docs/issues/evidence/screenshots/P2-T020-callout-snippet-preview-warning.png",
  "docs/issues/phase-2/P2-T016.md",
  "docs/issues/phase-2/P2-T017.md",
  "docs/issues/phase-2/P2-T018.md",
  "docs/issues/phase-2/P2-T019.md",
  "docs/issues/phase-2/P2-T020.md",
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
const blockTransform = read("apps/admin-web/src/editor/blockTransform.ts");
for (const target of [
  "paragraph",
  "heading-1",
  "heading-2",
  "heading-3",
  "orderedList",
  "bulletList",
  "taskList",
  "codeBlock",
  "blockquote",
  "callout",
])
  assert.match(
    blockTransform,
    new RegExp(`"${target}"`),
    `the convert domain covers ${target}`,
  );
assert.match(blockTransform, /id: itemId/, "item ids survive list retypes");
assert.match(
  blockTransform,
  /out\.push\(part\)/,
  "unmeltable inner blocks survive as siblings",
);

const blockLink = read("apps/admin-web/src/editor/blockLink.ts");
assert.match(
  blockLink,
  /#\/project\/\$\{encodeURIComponent\(input\.projectId\)\}\/documents/,
  "the deep-link shape anchors the project route",
);
assert.match(
  blockLink,
  /if \(input\.demo\) query\.set\("demo", "editor"\)/,
  "demo=editor is appended only for fixture sessions",
);
assert.match(blockLink, /return value \? value : null;/);

const blockHighlight = read("apps/admin-web/src/editor/blockHighlight.ts");
assert.match(blockHighlight, /Decoration\.node/);
assert.match(blockHighlight, /class: "block-highlight"/);
assert.match(blockHighlight, /blockHighlightKey/);

const extensions = read("apps/admin-web/src/editor/extensions.ts");
assert.match(
  extensions,
  /export const editorStatePlugins/,
  "state plugins are exported for DOM-less unit tests",
);
assert.match(extensions, /blockHighlightPlugin\(\)/);
for (const shortcut of ["Mod-b", "Mod-i", "Mod-u"])
  assert.match(extensions, new RegExp(`"${shortcut}"`));
for (const level of ["heading-1", "heading-2", "heading-3"])
  assert.match(extensions, new RegExp(`"${level}"`));

const documentEditor = read(
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
);
assert.match(documentEditor, /"block-convert"/);
assert.match(documentEditor, /转换为…/);
assert.match(documentEditor, /复制块链接/);
assert.match(documentEditor, /data-testid="block-link-copied"/);
assert.match(documentEditor, /button:not\(\[disabled\]\)/);
assert.match(documentEditor, /bubbleFocused/);
assert.match(documentEditor, /blockHighlightKey/);
assert.match(documentEditor, /editor\.view\.focus\(\)/);
// The atom-block anchoring fix: the old `: 0` fallback must be gone.
assert.doesNotMatch(
  documentEditor,
  /\$from\.depth > 0 \? \$from\.before\(1\) : 0/,
  "the `: 0` first-block fallback is fixed",
);
assert.equal(
  (documentEditor.match(/selectionBlockPos\(editor\)/g) ?? []).length >= 5,
  true,
  "insert/delete paths anchor via selectionBlockPos",
);
assert.doesNotMatch(documentEditor, /console\.log/, "no debug leftovers");

const css = read("apps/admin-web/src/components/editor/editor.css");
assert.match(css, /\.block-highlight \{/);
assert.match(css, /@keyframes block-highlight-fade/);
assert.match(css, /\.block-link-toast \{/);
assert.match(css, /\.editor-bubble\.is-idle \{/);

const tests = read("apps/admin-web/src/tests/block-transform.test.ts");
assert.match(
  tests,
  /editorStatePlugins\(\)/,
  "id stability runs the real plugins",
);
assert.match(tests, /every source×target conversion path round-trips/);
assert.match(tests, /block-highlight/);
assert.match(
  tests,
  /fixture links carry the demo switch/,
  "the deep-link demo caliber is unit-pinned",
);
assert.match(
  tests,
  /demo=editor 仅 fixture 追加/,
  "the walkthrough-facing comment records the demo caliber",
);

const journey = read("scripts/admin-editor-browser.mjs");
assert.match(
  journey,
  /prefix !== "P2-T021-"/,
  "the always-capture prefix moved to this task",
);
assert.match(journey, /PASS: P2-T021 block menu alignment/);
assert.match(journey, /block-convert-submenu/);
assert.match(journey, /block-link-copied-toast/);
assert.match(journey, /block-link-highlight/);
assert.match(journey, /editor-description/);
assert.match(
  journey,
  /Meta\+b/,
  "the Mod-b keyboard mark path is journey-asserted",
);
assert.match(journey, /丢弃缓存并重新加载/);
for (const prior of ["P2-T019-", "P2-T020-"])
  assert.doesNotMatch(
    journey,
    new RegExp(`prefix !== "${prior}"`),
    `the ${prior} always-capture prefix is not restored`,
  );

// ---------------------------------------------------------------------------
// registry.json: only the P2-T021 entry's status/owner fields move; every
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
for (const issue of before.issues.filter((i) => i.id !== "P2-T021"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P2-T021");
const oldTarget = before.issues.find((i) => i.id === "P2-T021");
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (GLM-5.3-Flash)");
assert.equal(
  oldTarget.owner,
  null,
  "the interrupted predecessor's claim is preserved (owner set before this session)",
);
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Review") {
  assert.equal(target.review, "not_started", "Done stays with the scheduler");
  for (const key of Object.keys(oldTarget)) {
    if (!["status", "owner"].includes(key))
      assert.deepEqual(target[key], oldTarget[key], "field " + key);
  }
}
// Lifecycle: only the status/review/owner fields may move (claim + closure
// after the cross-context self review; mirrors the P2-T016..T020 pattern).
if (target.status === "Done") {
  assert.equal(target.review, "self_review_passed");
  for (const key of Object.keys(oldTarget)) {
    if (!["status", "review", "owner"].includes(key))
      assert.deepEqual(target[key], oldTarget[key], "field " + key);
  }
}

// ---------------------------------------------------------------------------
// Issue document: Execution Record filled, every acceptance criterion checked,
// the real-server save round trip honestly recorded as unverified.
// ---------------------------------------------------------------------------
const issueDoc = read("docs/issues/phase-2/P2-T021.md");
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
  /- \[x\] block handle 菜单含转换与复制块链接，全项可用；转换后块 ID 稳定、KDoc 校验通过/,
);
assert.match(issueDoc, /- \[x\] 块链接在新会话打开编辑器并定位高亮目标块/);
assert.match(issueDoc, /- \[x\] 走查清单完整覆盖上述路径，无“未验证”静默项/);
assert.match(issueDoc, /- \[x\] 评论等超基线项以偏差记录呈现，未被擅自实现/);

// ---------------------------------------------------------------------------
// Evidence ledger: real failures recorded and every required verification
// command has a passing entry at this baseline.
// ---------------------------------------------------------------------------
const ledger = JSON.parse(read("docs/issues/evidence/P2-T021-commands.json"));
assert.equal(ledger.baseline, baseline);
assert.equal(ledger.cwd, cwd);
assert.equal(ledger.owner, "ZCode (GLM-5.3-Flash)");
assert(ledger.commands.length > 0);
// The prior audit rerun failed by design (interrupted-predecessor leftovers)
// and its attribution is recorded.
assert(
  ledger.commands.some(
    (c) =>
      c.command.includes("P2-T020-audit.mjs") &&
      c.exitCode === 1 &&
      c.result.includes("遗留"),
  ),
  "the P2-T020 audit rerun failure must be recorded with the leftover attribution",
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
    (c) => c.command.includes("tsc --noEmit") && c.exitCode !== 0,
  ).length >= 2,
  "the real tsc failures (leftover compile errors + test typing) must be recorded",
);
assert(
  ledger.commands.filter(
    (c) => c.command.includes("admin-web test") && c.exitCode !== 0,
  ).length >= 2,
  "the real unit-test failures must be recorded",
);
assert(
  ledger.commands.filter(
    (c) =>
      c.command === "PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm lint" &&
      c.exitCode !== 0,
  ).length >= 1,
  "the real lint failure must be recorded",
);
assert(
  ledger.commands.filter(
    (c) =>
      c.command === "node scripts/admin-web-screenshots.mjs" &&
      c.exitCode !== 0,
  ).length >= 3,
  "the real journey failures (highlight wipe, bubble unmount, selection, Escape race) must be recorded",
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
// Screenshot report: the three P2-T021 scenarios exist and every baseline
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
  "P2-T021-block-convert-submenu",
  "P2-T021-block-link-copied-toast",
  "P2-T021-block-link-highlight",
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

// The walkthrough document covers the four-way conclusions and deviations.
const walkthrough = read("docs/issues/evidence/P2-T021-walkthrough.md");
for (const section of [
  "已验证通过",
  "已修复",
  "已登记建议",
  "超基线待决策",
  "评论",
  "AI 润色",
  "多维表格",
])
  assert.match(walkthrough, new RegExp(section));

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
