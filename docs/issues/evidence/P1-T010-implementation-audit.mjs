// Fixed resumption baseline. Historical blocker/Phase 0/Phase 1 evidence is immutable.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const cwd = process.cwd();
const baseline = "7a3029f641ab2ecc38dec6288dccfc8f0f255079";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(file, "utf8");
const original = (file) => git("show", `${baseline}:${file}`);
const before = JSON.parse(original("docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
assert.equal(git("branch", "--show-current"), "codex/phase-1-knowledge-core");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
for (const ref of ["main", "origin/main", "codex/p0-t001-workspace"])
  assert.equal(
    git("rev-parse", ref),
    "ccd4c73cfead70bde532e6acd03796dc5267a6e3",
  );
for (const key of ["epics", "gates", "statuses"])
  assert.deepEqual(after[key], before[key]);
assert.equal(after.issues.length, before.issues.length);
const issue = after.issues.find((i) => i.id === "P1-T010");
assert(["Review", "Done"].includes(issue.status));
assert.equal(
  issue.review,
  issue.status === "Done" ? "self_review_passed" : "self_review_pending",
);
for (const old of before.issues)
  assert.deepEqual(
    after.issues.find((i) => i.id === old.id),
    old.id === issue.id
      ? { ...old, status: issue.status, review: issue.review }
      : old,
  );
assert.equal(after.gates.find((g) => g.id === "P0-EXIT").status, "Done");
assert.equal(after.issues.find((i) => i.id === "P1-T001").status, "Done");
const allowed = new Set([
  "README.md",
  "STATUS.md",
  "api/PROTOCOL.md",
  "api/README.md",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/openapi.yaml",
  "backend/README.md",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/core/core.go",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/core/permissions.go",
  "backend/internal/core/permissions_guard.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/server/projects_integration_test.go",
  "backend/internal/server/permissions_integration_test.go",
  "backend/migrations/README.md",
  "backend/migrations/manifest.json",
  "backend/migrations/0006_effective_permissions.sql",
  "docs/adr/README.md",
  "docs/adr/ADR-010-effective-permissions.md",
  "docs/issues/phase-1/P1-T010.md",
  "docs/issues/registry.json",
  "docs/issues/evidence/P1-T010-implementation.md",
  "docs/issues/evidence/P1-T010-implementation-commands.json",
  "docs/issues/evidence/P1-T010-implementation-audit.mjs",
  "docs/issues/handoffs/P1-T002-next-session.md",
  "packages/core-client/README.md",
  "packages/core-client/src/schema.gen.ts",
  "scripts/api-codegen.mjs",
  "scripts/api-protocol.mjs",
  "scripts/api-protocol.test.mjs",
  "scripts/core-integration.mjs",
  "scripts/db-migrate.test.mjs",
  "scripts/openapi-contract.mjs",
  "scripts/openapi-contract.test.mjs",
  "scripts/server-smoke.mjs",
  "tools/codegen/README.md",
  "tools/codegen/manifest.json",
]);
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), `Unowned file: ${file}`);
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
  const actual = createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  assert.equal(actual, hash, `Historical/unowned bytes changed: ${file}`);
  protectedFiles++;
}
for (const file of ["api/fixtures/cases.json", "api/fixtures/protocol.json"]) {
  const old = JSON.parse(original(file)),
    current = JSON.parse(read(file));
  for (const entry of old.entries)
    assert.deepEqual(
      current.entries.find((e) => e.id === entry.id),
      entry,
    );
  assert.equal(
    current.entries.length,
    old.entries.length + (file.includes("cases.json") ? 4 : 14),
  );
  if (old.sequences) assert.deepEqual(current.sequences, old.sequences);
}
assert.deepEqual(JSON.parse(read("backend/migrations/manifest.json")).files, [
  ...JSON.parse(original("backend/migrations/manifest.json")).files,
  "0006_effective_permissions.sql",
]);
const commands = JSON.parse(
  read("docs/issues/evidence/P1-T010-implementation-commands.json"),
);
assert.equal(commands.baseline, baseline);
for (const command of [
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "pnpm core:integration",
  "PGDATABASE=docfabric_migration_smoke pnpm db:smoke",
  "pnpm db:constraints",
  "pnpm server:smoke",
  "pnpm worker:smoke",
])
  assert(
    commands.commands.some((c) => c.command === command && c.exitCode === 0),
    command,
  );
git("diff", "--check", baseline);
console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: issue.status,
    review: issue.review,
    changedFiles: changed.size,
    protectedFiles,
    otherIssuesUnchanged: after.issues.length - 1,
    gatesUnchanged: after.gates.length,
    oldCasesPreserved: 56,
    oldProtocolEntriesPreserved: 143,
    historicalMigrationsPreserved: 5,
  }),
);
