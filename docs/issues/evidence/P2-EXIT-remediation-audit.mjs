// Fixed actual starting HEAD for the P2-EXIT remediation (S1–S4). Never
// advance it to accommodate later work; historical P2-T001..T015 evidence is
// protected byte-for-byte and the gate deliberately stays Blocked.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "245209ed117229dcd607b47a59cf198bb1a20b6c";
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

// ---------------------------------------------------------------------------
// Registry: the gate must remain Blocked / not_passed; the 15 issues stay Done.
// ---------------------------------------------------------------------------
const registry = json("docs/issues/registry.json");
const gate = registry.gates.find((g) => g.id === "P2-EXIT");
assert.equal(gate.status, "Blocked");
assert.equal(gate.review, "not_passed");
assert.match(registry.scope, /P2-EXIT remediation \(S1–S4\) is implemented/);
assert.match(registry.scope, /remains Blocked \/ not_passed pending a fresh gate judgment/);
for (let i = 1; i <= 15; i += 1) {
  const id = `P2-T${String(i).padStart(3, "0")}`;
  const issue = registry.issues.find((x) => x.id === id);
  assert(issue, id);
  assert.equal(issue.status, "Done", id);
  assert.equal(issue.review, "self_review_passed", id);
}

// ---------------------------------------------------------------------------
// Ownership: only the remediation's own files may differ from the baseline.
// ---------------------------------------------------------------------------
const allowed = new Set([
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/evidence/screenshots/report.json",
  "apps/admin-web/src/App.tsx",
  "apps/admin-web/src/types.ts",
  "apps/admin-web/src/services/assetService.ts",
  "apps/admin-web/src/services/coreApiTypes.ts",
  "apps/admin-web/src/services/projectService.ts",
  "apps/admin-web/src/services/snippetService.ts",
  "apps/admin-web/src/services/spaceService.ts",
  "apps/admin-web/src/components/common/CoreConnectDialog.tsx",
  "apps/admin-web/src/components/assets/AssetManagementView.tsx",
  "apps/admin-web/src/components/assets/AssetPickerModal.tsx",
  "apps/admin-web/src/components/documents/CreateDocumentModal.tsx",
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  "apps/admin-web/src/components/hub/CreateProjectModal.tsx",
  "apps/admin-web/src/components/hub/ProjectCard.tsx",
  "apps/admin-web/src/components/hub/ProjectFilterToolbar.tsx",
  "apps/admin-web/src/components/hub/ProjectHub.tsx",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "apps/admin-web/src/components/snippets/SnippetEditorView.tsx",
  "apps/admin-web/src/components/snippets/SnippetManagementView.tsx",
  "apps/admin-web/src/components/spaces/ArchiveSpaceModal.tsx",
  "apps/admin-web/src/components/spaces/CreateSpaceModal.tsx",
  "apps/admin-web/src/components/spaces/SpaceContentStructureTab.tsx",
  "apps/admin-web/src/components/spaces/SpaceDetailView.tsx",
  "apps/admin-web/src/components/spaces/SpaceListView.tsx",
  "apps/admin-web/src/components/spaces/SpaceOverviewTab.tsx",
  "apps/admin-web/src/components/spaces/SpacePermissionsTab.tsx",
  "apps/admin-web/src/components/spaces/SpaceSettingsTab.tsx",
  "apps/admin-web/src/tests/remediation-http-services.test.ts",
  "scripts/admin-editor-browser.mjs",
  "scripts/admin-editor-core.mjs",
  "scripts/admin-web-screenshots.mjs",
]);
const owned = (file) =>
  allowed.has(file) ||
  file === "docs/issues/evidence/P2-EXIT-remediation.md" ||
  file === "docs/issues/evidence/P2-EXIT-remediation-commands.json" ||
  file === "docs/issues/evidence/P2-EXIT-remediation-audit.mjs" ||
  file.startsWith("docs/issues/evidence/screenshots/P2-EXIT-");

const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(owned(file), "Unowned change: " + file);
assert(changed.has("apps/admin-web/src/components/common/CoreConnectDialog.tsx"));
assert(changed.has("apps/admin-web/src/tests/remediation-http-services.test.ts"));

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
  protectedFiles += 1;
}

// ---------------------------------------------------------------------------
// The formal contract and generated clients are untouched.
// ---------------------------------------------------------------------------
for (const file of [
  "api/openapi.yaml",
  "api/PROTOCOL.md",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "packages/core-client/src/schema.gen.ts",
  "backend/migrations/manifest.json",
])
  assert(!changed.has(file), "Contract/migration must not change: " + file);
assert.equal(json("backend/migrations/manifest.json").files.length, 15);

// ---------------------------------------------------------------------------
// Page defaults really are the HTTP services; fixture remains an explicit demo.
// ---------------------------------------------------------------------------
const read = (file) => fs.readFileSync(file, "utf8");
const app = read("apps/admin-web/src/App.tsx");
assert.match(app, /new HttpProjectService\(/);
assert.match(app, /demo=fixture/);
assert.match(app, /requireOrganization/);
assert.match(app, /decodeURIComponent\(parts\[1\]\)/);

const spaceList = read("apps/admin-web/src/components/spaces/SpaceListView.tsx");
const spaceDetail = read("apps/admin-web/src/components/spaces/SpaceDetailView.tsx");
assert.match(spaceList, /demo \? new DefaultSpaceService\(\) : new HttpSpaceService\(\)/);
assert.match(spaceDetail, /demo \? new DefaultSpaceService\(\) : new HttpSpaceService\(\)/);
assert.match(spaceList, /onServiceChange/);
assert.match(spaceDetail, /onServiceChange/);
const spaceService = read("apps/admin-web/src/services/spaceService.ts");
assert.match(spaceService, /export class HttpSpaceService/);
assert.match(spaceService, /documentExceptionsCount: null/);
assert.match(spaceService, /需要显式的目标 userId/);
assert.match(spaceService, /listSpaceDocuments|listAll<CoreDocument>/);

const assetView = read("apps/admin-web/src/components/assets/AssetManagementView.tsx");
const assetPicker = read("apps/admin-web/src/components/assets/AssetPickerModal.tsx");
assert.match(assetView, /demo \? new FixtureAssetService\(\) : new HttpAssetService\(\)/);
assert.match(assetPicker, /demo \? new FixtureAssetService\(\) : new HttpAssetService\(\)/);
const assetService = read("apps/admin-web/src/services/assetService.ts");
assert.match(assetService, /citations: false/);
assert.match(assetService, /totalCount: false/);
assert(!assetService.includes("正文引用文档"), "no fabricated citation rows");
assert.match(assetService, /Idempotency-Key": idempotencyKey \?\? crypto\.randomUUID\(\)/);

const snippetList = read("apps/admin-web/src/components/snippets/SnippetManagementView.tsx");
const snippetEditor = read("apps/admin-web/src/components/snippets/SnippetEditorView.tsx");
assert.match(snippetList, /demo \? new FixtureSnippetService\(\) : new HttpSnippetService\(\)/);
assert.match(snippetEditor, /demo \? new FixtureSnippetService\(\) : new HttpSnippetService\(\)/);
const snippetService = read("apps/admin-web/src/services/snippetService.ts");
assert.match(snippetService, /totalCount: false/);
assert.match(snippetService, /Idempotency-Key": idempotencyKey \?\? crypto.randomUUID\(\)/);

const editor = read("apps/admin-web/src/components/editor/DocumentEditor.tsx");
assert.match(editor, /new HttpAssetService\(/);
assert.match(editor, /new HttpSnippetService\(/);
assert.match(editor, /const assetService = useMemo<AssetService>/);
assert.match(editor, /const snippetService = useMemo<SnippetService>/);

const slot = read("apps/admin-web/src/components/shell/WorkspaceSlot.tsx");
assert.match(slot, /const spacesDemo = editorParams\.get\("demo"\) === "fixture"/);
assert.match(slot, /const assetsDemo = editorParams\.get\("demo"\) === "fixture"/);
assert.match(slot, /const snippetsDemo = editorParams\.get\("demo"\) === "fixture"/);
assert.match(slot, /spaceService=\{spaceService\}/);

// The React #310 regression must not return: the modal hook stays before the
// isOpen early return.
const archiveModal = read("apps/admin-web/src/components/spaces/ArchiveSpaceModal.tsx");
const hookIndex = archiveModal.indexOf("useDialogAccessibility({");
const earlyIndex = archiveModal.indexOf("if (!isOpen) return null;");
assert(hookIndex >= 0 && earlyIndex >= 0 && hookIndex < earlyIndex);

// ---------------------------------------------------------------------------
// Historical screenshot entries stay byte-identical; exactly five new demo
// scenarios exist and their files are present.
// ---------------------------------------------------------------------------
const oldReport = JSON.parse(original("docs/issues/evidence/screenshots/report.json"));
const report = json("docs/issues/evidence/screenshots/report.json");
assert.equal(report.filter(Boolean).length, report.length, "no null entries");
for (const entry of oldReport)
  assert.deepEqual(
    report.find((x) => x.scenario === entry.scenario),
    entry,
    "Historical report entry changed: " + entry.scenario,
  );
const added = report.filter((x) => x.scenario.startsWith("P2-EXIT-"));
assert.equal(added.length, 5, "Expected 5 new P2-EXIT demo screenshots");
for (const entry of added) assert(fs.existsSync(entry.file), entry.file);
for (const scenario of [
  "P2-EXIT-S1-hub-fixture",
  "P2-EXIT-S2-spaces-fixture",
  "P2-EXIT-S2-space-structure-fixture",
  "P2-EXIT-S3-assets-fixture",
  "P2-EXIT-S4-snippets-fixture",
])
  assert(added.some((x) => x.scenario === scenario), scenario);

// ---------------------------------------------------------------------------
// Evidence ledger: every required command really exited 0 at this baseline.
// ---------------------------------------------------------------------------
const ledger = json("docs/issues/evidence/P2-EXIT-remediation-commands.json");
assert.equal(ledger.baseline, baseline);
assert.equal(ledger.cwd, cwd);
for (const command of [
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "pnpm --dir apps/admin-web test",
  "node scripts/admin-editor-core.mjs",
  "node scripts/admin-web-screenshots.mjs",
])
  assert(
    ledger.commands.some((c) => c.command === command && c.exitCode === 0),
    command,
  );
const coreResult = ledger.commands.find(
  (c) => c.command === "node scripts/admin-editor-core.mjs",
);
assert.match(coreResult.result, /990|requests AND responses validated/);

// The Core script must carry the S1–S4 real browser segments.
const coreSrc = read("scripts/admin-editor-core.mjs");
for (const marker of [
  "PASS: S1 Hub",
  "PASS: S2 Space list",
  "PASS: S2 structure",
  "PASS: S2 settings",
  "PASS: S2 archive",
  "PASS: S3 assets",
  "PASS: S3 picker",
  "PASS: S4 library/editor",
  "PASS: S4 consumer",
  "PASS: S4 archive",
])
  assert(coreSrc.includes(marker), marker);

git("diff", "--check", baseline);
console.log(
  JSON.stringify({
    cwd,
    baseline,
    changedFiles: changed.size,
    protectedFiles,
    gate: `${gate.status}/${gate.review}`,
    historicalScreenshots: oldReport.length,
    newScreenshots: added.length,
    migrations: 15,
  }),
);
