// Fixed actual starting HEAD; never advance it to accommodate implementation.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const baseline = "150db03a0cb452d20a7d5f7171631fa161ede6e4";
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
const target = after.issues.find((i) => i.id === "P2-T015");
assert(["Ready", "In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (MiniMax M3.1)");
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
  "P2-T013",
  "P2-T014",
])
  assert.equal(after.issues.find((i) => i.id === id).status, "Done");
// T015 closes the T003 fixture gap with the real Core read/write path while
// consuming the existing OpenAPI 0.11.0 operations only: the allowed set covers
// the HTTP document service, the view wiring, tests, verification scripts and
// the issue bookkeeping.
const allowed = new Set([
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/phase-2/P2-T015.md",
  "docs/issues/handoffs/P2-EXIT-next-session.md",
  "apps/admin-web/src/services/documentService.ts",
  "apps/admin-web/src/services/coreApiTypes.ts",
  "apps/admin-web/src/components/documents/DocumentManagementView.tsx",
  "apps/admin-web/src/components/documents/DocumentSavedViews.tsx",
  "apps/admin-web/src/components/documents/DocumentToolbar.tsx",
  "apps/admin-web/src/components/documents/DocumentTable.tsx",
  "apps/admin-web/src/components/documents/CreateDocumentModal.tsx",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "apps/admin-web/src/tests/document-service-http.test.ts",
  "apps/admin-web/src/tests/document-management.test.ts",
  "scripts/admin-editor-browser.mjs",
  "scripts/admin-editor-core.mjs",
  "scripts/admin-web-screenshots.mjs",
  "docs/issues/evidence/screenshots/report.json",
]);
const owned = (file) =>
  allowed.has(file) ||
  file.startsWith("docs/issues/evidence/P2-T015") ||
  file.startsWith("docs/issues/evidence/screenshots/P2-T015-");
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
// Formal contract and generated clients are untouched: P2-T015 consumes the
// existing operations only.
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
// Document closed-loop invariants the task was authorized to deliver.
const serviceSrc = fs.readFileSync(
  "apps/admin-web/src/services/documentService.ts",
  "utf8",
);
assert(
  serviceSrc.includes("export class HttpDocumentService"),
  "the document list must have the real Core HTTP implementation",
);
assert(
  serviceSrc.includes("/projects/${id}/documents") &&
    serviceSrc.includes("/spaces/${encodeURIComponent(spaceId)}/collections") &&
    serviceSrc.includes("/projects/${id}/versions") &&
    serviceSrc.includes(
      "/spaces/${encodeURIComponent(input.spaceId)}/documents",
    ),
  "the HTTP service consumes the existing listProjectDocuments/listCollections/listProjectVersions/createDocument operations",
);
assert(
  serviceSrc.includes('"Idempotency-Key": crypto.randomUUID()'),
  "createDocument must carry the contract Idempotency-Key",
);
assert(
  serviceSrc.includes("timestamps: false") &&
    serviceSrc.includes("ownerDirectory: false"),
  "contract-absent calibers (timestamps, member roster) must be declared unavailable, not faked",
);
assert(
  serviceSrc.includes("UNAVAILABLE_VIEW"),
  "timestamp-dependent saved views must be refused before any read",
);
assert(
  serviceSrc.includes("适用产品版本：创建时省略即继承 Project 默认"),
  "createDocument must not hardcode fixture version keys (omission inherits the Project default)",
);
const tableSrc = fs.readFileSync(
  "apps/admin-web/src/components/documents/DocumentTable.tsx",
  "utf8",
);
assert(
  tableSrc.includes("正式契约未提供文档更新时间戳口径"),
  "the table must render the explicit unavailable state for the timestamp caliber",
);
const slotSrc = fs.readFileSync(
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "utf8",
);
assert(
  slotSrc.includes('editorParams.get("demo") === "fixture"'),
  "the documents route must keep the fixture demo switch while defaulting to the real service",
);
const coreSrc = fs.readFileSync("scripts/admin-editor-core.mjs", "utf8");
assert(
  coreSrc.includes("P2-T015 documents list") &&
    coreSrc.includes("P2-T015 aggregation linkage") &&
    coreSrc.includes("P2-T015 permissions"),
  "the real Core script must carry the T015 closed-loop segments",
);
const browserSrc = fs.readFileSync("scripts/admin-editor-browser.mjs", "utf8");
assert(
  browserSrc.includes('prefix !== "P2-T015-"'),
  "the always-capture prefix must be P2-T015-",
);
assert(
  browserSrc.includes('await page.getByText("用户与角色权限配置指南").count()'),
  "the real-mode list journey must assert fixture rows do not leak into it",
);
if (["Review", "Done"].includes(target.status)) {
  const ledger = json("docs/issues/evidence/P2-T015-commands.json");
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
    report.filter((s) => s.scenario.startsWith("P2-T015-")).length >= 4,
    "Expected P2-T015 screenshots",
  );
  for (const scenario of report.filter((s) =>
    s.scenario.startsWith("P2-T015-"),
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
