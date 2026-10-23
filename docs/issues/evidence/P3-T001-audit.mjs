// Fixed P3-T001 execution baseline; old Gate audits are historical and unchanged.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "f38fa437e92bf12bde30180accd355ad0681c6c8",
  cwd = process.cwd();
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const old = (file) =>
  execFileSync("git", ["show", baseline + ":" + file], {
    cwd,
    encoding: "utf8",
  });
const read = (file) => fs.readFileSync(path.join(cwd, file), "utf8");
const allowed = new Set([
  "README.md",
  "STATUS.md",
  "api/PROTOCOL.md",
  "api/README.md",
  "api/events/change.schema.json",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/openapi.yaml",
  "apps/admin-web/README.md",
  "apps/admin-web/src/components/layout/ProjectSidebar.tsx",
  "apps/admin-web/src/components/overview/ProjectOverviewView.tsx",
  "apps/admin-web/src/components/shell/ProjectAppShell.tsx",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "apps/admin-web/src/components/sites/SiteManagementView.tsx",
  "apps/admin-web/src/services/overviewService.ts",
  "apps/admin-web/src/services/siteService.ts",
  "apps/admin-web/src/tests/project-overview.test.ts",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/core/core.go",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/core/sites.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/server/sites_integration_test.go",
  "backend/migrations/0016_sites.sql",
  "backend/migrations/README.md",
  "backend/migrations/manifest.json",
  "docs/adr/ADR-020-site-draft-governance.md",
  "docs/adr/README.md",
  "docs/issues/evidence/P3-T001-audit.mjs",
  "docs/issues/evidence/P3-T001-commands.json",
  "docs/issues/evidence/P3-T001.md",
  "docs/issues/evidence/screenshots/P3-T001-archived.png",
  "docs/issues/evidence/screenshots/P3-T001-auth-required.png",
  "docs/issues/evidence/screenshots/P3-T001-conflict-retained.png",
  "docs/issues/evidence/screenshots/P3-T001-create-dialog.png",
  "docs/issues/evidence/screenshots/P3-T001-empty.png",
  "docs/issues/evidence/screenshots/P3-T001-forbidden.png",
  "docs/issues/evidence/screenshots/P3-T001-list-1024.png",
  "docs/issues/evidence/screenshots/P3-T001-list-1440.png",
  "docs/issues/evidence/screenshots/P3-T001-list-768.png",
  "docs/issues/evidence/screenshots/P3-T001-loading.png",
  "docs/issues/evidence/screenshots/P3-T001-masked-404.png",
  "docs/issues/evidence/screenshots/P3-T001-network-error.png",
  "docs/issues/evidence/screenshots/P3-T001-no-results.png",
  "docs/issues/evidence/screenshots/P3-T001-overview.png",
  "docs/issues/evidence/screenshots/P3-T001-project-overview-three-sites.png",
  "docs/issues/evidence/screenshots/P3-T001-settings-1024.png",
  "docs/issues/evidence/screenshots/P3-T001-settings-1440.png",
  "docs/issues/evidence/screenshots/P3-T001-settings-768.png",
  "docs/issues/evidence/screenshots/P3-T001-viewer-readonly.png",
  "docs/issues/handoffs/P3-T002-next-session.md",
  "docs/issues/phase-3/P3-T001.md",
  "docs/issues/phase-3/README.md",
  "docs/issues/registry.json",
  "packages/core-client/src/schema.gen.ts",
  "scripts/admin-sites-core.mjs",
  "scripts/api-protocol.mjs",
  "scripts/api-protocol.test.mjs",
  "scripts/core-integration.mjs",
  "scripts/db-constraints.mjs",
  "scripts/db-migrate.test.mjs",
  "scripts/db-smoke.mjs",
  "scripts/openapi-contract.mjs",
  "scripts/openapi-contract.test.mjs",
  "tools/codegen/README.md",
  "tools/codegen/manifest.json",
]);
assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-3-publishing");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
const before = JSON.parse(old("docs/issues/registry.json")),
  after = JSON.parse(read("docs/issues/registry.json"));
for (const field of [
  "schema_version",
  "state_source",
  "statuses",
  "epics",
  "gates",
])
  assert.deepEqual(after[field], before[field], field);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter((i) => i.id !== "P3-T001"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P3-T001");
assert.equal(target.specification, "execution");
assert.equal(target.owner, "Codex");
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
assert.equal(after.gates.find((g) => g.id === "P2-EXIT").status, "Done");
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed)
  assert(allowed.has(file), "Unowned change: " + file);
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
  protectedFiles++;
}
const priorMigrations = JSON.parse(
    old("backend/migrations/manifest.json"),
  ).files,
  currentMigrations = JSON.parse(
    read("backend/migrations/manifest.json"),
  ).files;
assert.deepEqual(currentMigrations, [...priorMigrations, "0016_sites.sql"]);
for (const file of priorMigrations)
  assert.equal(
    read("backend/migrations/" + file),
    old("backend/migrations/" + file),
  );
for (const file of ["api/fixtures/cases.json", "api/fixtures/protocol.json"]) {
  const a = JSON.parse(old(file)),
    b = JSON.parse(read(file));
  assert.equal(a.version, b.version);
  for (const entry of a.entries)
    assert.deepEqual(
      b.entries.find((e) => e.id === entry.id),
      entry,
      "Predecessor fixture: " + entry.id,
    );
  if (a.sequences) assert.deepEqual(a.sequences, b.sequences);
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3-audit-"));
try {
  const source = path.join(temp, "baseline.yaml");
  fs.writeFileSync(source, old("api/openapi.yaml"));
  const a = await SwaggerParser.parse(source),
    b = await SwaggerParser.parse(path.join(cwd, "api/openapi.yaml"));
  assert.equal(b.info.version, "0.12.0");
  for (const [name, value] of Object.entries(a.paths))
    assert.deepEqual(b.paths[name], value, "Predecessor API path " + name);
  for (const [name, value] of Object.entries(a.components.schemas))
    assert.deepEqual(
      b.components.schemas[name],
      value,
      "Predecessor schema " + name,
    );
  const ops = Object.values(b.paths).flatMap((item) =>
    Object.values(item).filter((op) => op?.operationId),
  );
  assert.equal(ops.length, 56);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
const ledger = JSON.parse(read("docs/issues/evidence/P3-T001-commands.json"));
assert.equal(ledger.baseline, baseline);
assert.equal(ledger.cwd, cwd);
if (target.status !== "In Progress") {
  for (const command of [
    "pnpm toolchain:check",
    "pnpm lint",
    "pnpm test",
    "pnpm build",
    "pnpm validate-contracts",
    "pnpm codegen:check",
    "pnpm --dir apps/admin-web test",
    "pnpm core:integration",
    "PGDATABASE=docfabric_migration_smoke pnpm db:smoke",
    "pnpm db:constraints",
    "pnpm server:smoke",
    "pnpm worker:smoke",
    "node scripts/admin-sites-core.mjs",
    "node scripts/admin-web-screenshots.mjs",
  ]) {
    assert(
      ledger.commands.some((c) => c.command === command && c.exitCode === 0),
      "Missing passed command: " + command,
    );
  }
  assert.match(read("docs/issues/evidence/P3-T001.md"), /自审，非独立审查/);
}
console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: target.status,
    review: target.review,
    changedFiles: changed.size,
    protectedFiles,
    otherIssuesPreserved: before.issues.length - 1,
    gatesPreserved: before.gates.length,
    historicalMigrationsPreserved: priorMigrations.length,
    totalMigrations: currentMigrations.length,
    operations: 56,
  }),
);
