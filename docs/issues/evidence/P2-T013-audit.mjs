// Fixed actual starting HEAD; never advance it to accommodate implementation.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const baseline = "d43239379d9766c166a916d7aeafdc06c678aed0";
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
const target = after.issues.find((i) => i.id === "P2-T013");
assert(["Ready", "In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (GLM-5.3)");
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
for (const id of [
  "P2-T002",
  "P2-T003",
  "P2-T004",
  "P2-T005",
  "P2-T006",
  "P2-T007",
  "P2-T008",
  "P2-T009",
  "P2-T010",
  "P2-T011",
  "P2-T012",
])
  assert.equal(after.issues.find((i) => i.id === id).status, "Done");
// T013 is a horizontal integration pass: no new domain models, no contract
// operations, no migrations. The allowed set covers shared state/focus modules,
// the delivered pages they integrate, shell layout, tests and verification
// scripts only.
const allowed = new Set([
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/phase-2/README.md",
  "docs/issues/phase-2/P2-T013.md",
  "docs/issues/handoffs/P2-T014-next-session.md",
  "apps/admin-web/src/components/common/listStates.ts",
  "apps/admin-web/src/components/common/ListStates.tsx",
  "apps/admin-web/src/components/common/dialogA11y.ts",
  "apps/admin-web/src/components/common/OverlayDialog.tsx",
  "apps/admin-web/src/tests/list-states.test.ts",
  "apps/admin-web/src/components/assets/AssetManagementView.tsx",
  "apps/admin-web/src/components/assets/AssetPickerModal.tsx",
  "apps/admin-web/src/components/documents/CreateDocumentModal.tsx",
  "apps/admin-web/src/components/documents/DocumentEmptyState.tsx",
  "apps/admin-web/src/components/hub/CreateProjectModal.tsx",
  "apps/admin-web/src/components/hub/ProjectHub.tsx",
  "apps/admin-web/src/components/layout/ProjectSidebar.tsx",
  "apps/admin-web/src/components/layout/TopBar.tsx",
  "apps/admin-web/src/components/members/MembersPermissionsView.tsx",
  "apps/admin-web/src/components/settings/ProjectSettingsView.tsx",
  "apps/admin-web/src/components/shell/ProjectAppShell.tsx",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "apps/admin-web/src/components/snippets/CreateSnippetModal.tsx",
  "apps/admin-web/src/components/snippets/SnippetEditorView.tsx",
  "apps/admin-web/src/components/snippets/SnippetManagementView.tsx",
  "apps/admin-web/src/components/spaces/AddDocumentMembershipModal.tsx",
  "apps/admin-web/src/components/spaces/ArchiveSpaceModal.tsx",
  "apps/admin-web/src/components/spaces/CreateSpaceModal.tsx",
  "apps/admin-web/src/components/spaces/SpaceContentStructureTab.tsx",
  "apps/admin-web/src/components/spaces/SpaceDetailView.tsx",
  "apps/admin-web/src/components/spaces/SpaceListView.tsx",
  "apps/admin-web/src/components/spaces/SpacePermissionsTab.tsx",
  "apps/admin-web/src/components/versions/VersionManagementView.tsx",
  "scripts/admin-editor-browser.mjs",
  "scripts/admin-editor-core.mjs",
  "docs/issues/evidence/screenshots/report.json",
]);
const owned = (file) =>
  allowed.has(file) ||
  file.startsWith("docs/issues/evidence/P2-T013") ||
  file.startsWith("docs/issues/evidence/screenshots/P2-T013-");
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
const oldReport = JSON.parse(
  original("docs/issues/evidence/screenshots/report.json"),
);
const report = json("docs/issues/evidence/screenshots/report.json");
for (const old of oldReport)
  assert.deepEqual(
    report.find((s) => s.scenario === old.scenario),
    old,
    "Historical report entry changed",
  );
assert.equal(json("backend/migrations/manifest.json").files.length, 15);
// Formal contract and generated clients are untouched: P2-T013 consumes the
// existing pages and services only.
for (const file of [
  "api/openapi.yaml",
  "api/PROTOCOL.md",
  "packages/core-client/src/schema.gen.ts",
])
  assert(!changed.has(file), "Contract must not change: " + file);
assert.equal(
  (original("api/openapi.yaml").match(/^version:\s*(.+)$/m) ?? [])[1]?.trim(),
  (fs.readFileSync("api/openapi.yaml", "utf8").match(/^version:\s*(.+)$/m) ??
    [])[1]?.trim(),
  "OpenAPI version unchanged",
);
// Shared-state invariants the task was authorized to deliver.
assert(
  fs.existsSync("apps/admin-web/src/components/common/ListStates.tsx"),
  "shared state components must exist",
);
assert(
  fs.existsSync("apps/admin-web/src/components/common/dialogA11y.ts"),
  "dialog focus convergence must exist",
);
for (const dialog of [
  "apps/admin-web/src/components/snippets/CreateSnippetModal.tsx",
  "apps/admin-web/src/components/documents/CreateDocumentModal.tsx",
  "apps/admin-web/src/components/hub/CreateProjectModal.tsx",
  "apps/admin-web/src/components/spaces/CreateSpaceModal.tsx",
  "apps/admin-web/src/components/spaces/ArchiveSpaceModal.tsx",
  "apps/admin-web/src/components/spaces/AddDocumentMembershipModal.tsx",
  "apps/admin-web/src/components/assets/AssetPickerModal.tsx",
  "apps/admin-web/src/components/versions/VersionManagementView.tsx",
]) {
  const src = fs.readFileSync(dialog, "utf8");
  assert(
    src.includes("useDialogAccessibility") || src.includes("OverlayDialog"),
    `${dialog} must use the shared focus convergence`,
  );
}
if (["Review", "Done"].includes(target.status)) {
  const ledger = json("docs/issues/evidence/P2-T013-commands.json");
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
    "node scripts/admin-web-screenshots.mjs",
    "node scripts/admin-editor-core.mjs",
  ])
    assert(
      ledger.commands.some((c) => c.command === command && c.exitCode === 0),
      command,
    );
  assert(
    report.filter((s) => s.scenario.startsWith("P2-T013-")).length >= 5,
    "Expected P2-T013 screenshots",
  );
  for (const scenario of report.filter((s) =>
    s.scenario.startsWith("P2-T013-"),
  ))
    assert(fs.existsSync(scenario.file), "Missing screenshot " + scenario.file);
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
    legacyScreenshotsPreserved: oldReport.length,
  }),
);
