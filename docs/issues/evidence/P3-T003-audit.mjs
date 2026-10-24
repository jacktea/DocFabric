// Fixed P3-T003 execution baseline; prior task audits are historical and unchanged.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "6b1427361658d414bbe33a849ee3dee1d915411b",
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
  "STATUS.md",
  "api/PROTOCOL.md",
  "api/events/change.schema.json",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/openapi.yaml",
  "apps/admin-web/src/components/sites/SiteManagementView.tsx",
  "apps/admin-web/src/components/sites/SiteNavigationTab.tsx",
  "apps/admin-web/src/components/sites/siteNavigation.ts",
  "apps/admin-web/src/services/siteService.ts",
  "apps/admin-web/src/tests/site-navigation.test.ts",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/core/core.go",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/core/site_navigation.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/server/site_navigation_integration_test.go",
  "backend/migrations/0018_site_navigation.sql",
  "backend/migrations/manifest.json",
  "docs/issues/evidence/P3-T003-audit.mjs",
  "docs/issues/evidence/P3-T003-commands.json",
  "docs/issues/evidence/P3-T003.md",
  "docs/issues/evidence/screenshots/P3-T003-nav-1024.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-1440.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-768.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-configured.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-conflict-draft.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-conflict.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-converted.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-dynamic.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-empty.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-forbidden.png",
  "docs/issues/evidence/screenshots/P3-T003-nav-lost-source.png",
  "docs/issues/handoffs/P3-T004-next-session.md",
  "docs/issues/phase-3/P3-T003.md",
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
for (const issue of before.issues.filter((i) => i.id !== "P3-T003"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P3-T003");
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (GLM-5.3)");
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
assert.equal(after.gates.find((g) => g.id === "P3-EXIT").status, "Planned");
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
assert.deepEqual(currentMigrations, [
  ...priorMigrations,
  "0018_site_navigation.sql",
]);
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3t3-audit-"));
try {
  const source = path.join(temp, "baseline.yaml");
  fs.writeFileSync(source, old("api/openapi.yaml"));
  const a = await SwaggerParser.parse(source),
    b = await SwaggerParser.parse(path.join(cwd, "api/openapi.yaml"));
  assert.equal(b.info.version, "0.14.0");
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
  assert.equal(ops.length, 62);
  const events = JSON.parse(read("api/events/change.schema.json")),
    priorEvents = JSON.parse(old("api/events/change.schema.json"));
  assert.equal(
    events.properties.operation.enum.includes("site-navigation-replace"),
    true,
  );
  assert.equal(
    events.properties.target.properties.kind.enum.includes("site_navigation"),
    true,
  );
  for (const kind of priorEvents.properties.operation.enum)
    assert(events.properties.operation.enum.includes(kind));
  for (const kind of priorEvents.properties.target.properties.kind.enum)
    assert(events.properties.target.properties.kind.enum.includes(kind));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
const ledger = JSON.parse(read("docs/issues/evidence/P3-T003-commands.json"));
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
      ledger.commands.some((c) => c.command.startsWith(command) && c.exitCode === 0),
      "Missing passed command: " + command,
    );
  }
  assert.match(read("docs/issues/evidence/P3-T003.md"), /自审，非独立审查/);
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
    operations: 62,
  }),
);
