// Fixed P3-T006 baseline audit. Previous audits/evidence are historical inputs.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "515de225cfc96c6e26bd3cbbba18fa56bc86718b";
const cwd = process.cwd();
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const old = (file) =>
  execFileSync("git", ["show", baseline + ":" + file], {
    cwd,
    maxBuffer: 128 << 20,
  });
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const allowed = new Set([
  ".env.example",
  "README.md",
  "STATUS.md",
  "backend/README.md",
  "backend/migrations/README.md",
  "deploy/README.md",
  "api/PROTOCOL.md",
  "api/events/README.md",
  "api/events/change.schema.json",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/openapi.yaml",
  "apps/admin-web/src/components/sites/PublicationBuildPanel.tsx",
  "apps/admin-web/src/components/sites/SitePublicationTab.tsx",
  "apps/admin-web/src/services/siteService.ts",
  "backend/cmd/worker/main.go",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/core/publication_builds.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/server/z_publication_builds_integration_test.go",
  "backend/internal/worker/publication_builds.go",
  "backend/internal/worker/worker.go",
  "backend/internal/worker/outbox.go",
  "backend/migrations/0021_publication_builds.sql",
  "backend/migrations/manifest.json",
  "docs/adr/ADR-023-publication-build-candidates.md",
  "docs/adr/README.md",
  "docs/issues/evidence/P3-T006-audit.mjs",
  "docs/issues/evidence/P3-T006-commands.json",
  "docs/issues/evidence/P3-T006.md",
  "docs/issues/handoffs/P3-T007-next-session.md",
  "docs/issues/phase-3/P3-T006.md",
  "docs/issues/phase-3/README.md",
  "docs/issues/registry.json",
  "docs/issues/DEPENDENCIES.md",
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
  "scripts/worker-smoke.mjs",
  "tools/codegen/README.md",
  "tools/codegen/manifest.json",
]);
for (const name of [
  "empty",
  "queued",
  "success",
  "failed",
  "retried",
  "1440",
  "1024",
  "768",
  "forbidden",
  "mobile-artifact",
  "loading",
  "network-error",
])
  allowed.add(`docs/issues/evidence/screenshots/P3-T006-build-${name}.png`);
const owned = (f) =>
  allowed.has(f) ||
  /^docs\/issues\/evidence\/logs\/P3-T006\/\d{3}\.log$/.test(f);
assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-3-publishing");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const field of [
  "schema_version",
  "scope",
  "state_source",
  "statuses",
  "epics",
  "gates",
])
  assert.deepEqual(after[field], before[field], field);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter((i) => i.id !== "P3-T006"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P3-T006");
assert.equal(target.specification, "execution");
assert.equal(target.owner, "Codex (GPT-6)");
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
// Parse the old YAML in a temporary directory so frozen paths/schemas are
// compared structurally, allowing only the four new operations and schemas.
import os from "node:os";
import path from "node:path";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-t006-audit-"));
let oldApi;
try {
  fs.writeFileSync(path.join(temp, "openapi.yaml"), old("api/openapi.yaml"));
  oldApi = await SwaggerParser.parse(path.join(temp, "openapi.yaml"));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
const api = await SwaggerParser.parse("api/openapi.yaml");
assert.equal(api.info.version, "0.17.0");
for (const [p, item] of Object.entries(oldApi.paths))
  assert.deepEqual(api.paths[p], item, p);
for (const [k, v] of Object.entries(oldApi.components.schemas))
  assert.deepEqual(api.components.schemas[k], v, k);
for (const k of Object.keys(oldApi.components).filter((k) => k !== "schemas"))
  assert.deepEqual(api.components[k], oldApi.components[k], k);
const operations = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([key]) => ["get", "post", "put", "patch", "delete"].includes(key))
    .map(([, op]) => op.operationId),
);
assert.equal(operations.length, 72);
for (const f of ["api/fixtures/cases.json", "api/fixtures/protocol.json"]) {
  const a = JSON.parse(old(f)),
    b = json(f);
  assert.deepEqual(
    b.entries.slice(0, a.entries.length),
    a.entries,
    f + " historical prefix",
  );
  assert(b.entries.length > a.entries.length);
}
const oldEvent = JSON.parse(old("api/events/change.schema.json")),
  newEvent = json("api/events/change.schema.json");
const expected = structuredClone(oldEvent);
expected.properties.operation.enum.push("publication-build-create");
expected.properties.target.properties.kind.enum.push("publication_build");
assert.deepEqual(newEvent, expected);
const migrations = json("backend/migrations/manifest.json"),
  oldMigrations = JSON.parse(old("backend/migrations/manifest.json"));
assert.deepEqual(migrations.files.slice(0, 20), oldMigrations.files);
assert.equal(migrations.files.length, 21);
const files = git("ls-tree", "-r", "--name-only", baseline).split("\n");
let protectedFiles = 0;
const tree = git("ls-tree", "-r", baseline).split("\n");
const blobs = new Map(
  tree.map((line) => {
    const [meta, file] = line.split("\t");
    return [file, meta.split(" ")[2]];
  }),
);
for (const file of files) {
  if (owned(file)) continue;
  assert(fs.existsSync(file), `deleted protected ${file}`);
  const bytes = fs.readFileSync(file);
  const blob = createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  assert.equal(blob, blobs.get(file), `modified protected ${file}`);
  protectedFiles++;
}
const changed = git("diff", "--name-only", baseline)
  .split("\n")
  .filter(Boolean);
const untracked = git("ls-files", "--others", "--exclude-standard")
  .split("\n")
  .filter(Boolean);
for (const f of new Set([...changed, ...untracked]))
  assert(owned(f), `unowned ${f}`);
const ledger = json("docs/issues/evidence/P3-T006-commands.json");
assert(ledger.every((e) => e.cwd === cwd));
if (target.status === "Done") {
  for (const command of [
    "pnpm toolchain:check",
    "pnpm lint",
    "pnpm test",
    "pnpm build",
    "pnpm validate-contracts",
    "pnpm codegen:check",
    "pnpm --dir apps/admin-web test",
    "pnpm core:integration",
  ])
    assert.equal(
      ledger
        .filter((e) =>
          e.command
            .split("&&")
            .map((part) => part.trim())
            .includes(command),
        )
        .at(-1)?.exitCode,
      0,
      `latest check did not pass: ${command}`,
    );
}
console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: target.status,
    review: target.review,
    changedFiles: new Set([...changed, ...untracked]).size,
    protectedFiles,
    otherIssuesPreserved: before.issues.length - 1,
    gatesPreserved: before.gates.length,
    historicalMigrationsPreserved: 20,
    totalMigrations: 21,
    operations: operations.length,
  }),
);
