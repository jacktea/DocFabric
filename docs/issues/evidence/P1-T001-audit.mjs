// P1-T001 fixed actual baseline. Historical Gate audits remain byte-identical.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const cwd = process.cwd();
const baseline = "ccd4c73cfead70bde532e6acd03796dc5267a6e3";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.join(cwd, file), "utf8");
const before = JSON.parse(git("show", baseline + ":docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
assert.equal(git("branch", "--show-current"), "codex/phase-1-knowledge-core");
assert.equal(git("rev-parse", "main"), baseline);
assert.equal(git("rev-parse", "origin/main"), baseline);
assert.equal(git("rev-parse", "codex/p0-t001-workspace"), baseline);
assert.deepEqual(after.epics, before.epics);
assert.deepEqual(after.gates, before.gates);
assert.deepEqual(after.statuses, before.statuses);
assert.equal(after.issues.length, before.issues.length);
for (const old of before.issues) {
  const current = after.issues.find((i) => i.id === old.id);
  if (old.id !== "P1-T001") {
    assert.deepEqual(current, old);
    continue;
  }
  for (const k of Object.keys(old).filter(
    (k) => !["status", "owner", "review"].includes(k),
  ))
    assert.deepEqual(current[k], old[k]);
  assert.equal(current.owner, "Codex (GPT-6)");
  assert(["Review", "Done"].includes(current.status));
  assert.equal(
    current.review,
    current.status === "Done" ? "self_review_passed" : "self_review_pending",
  );
}
assert.equal(after.gates.find((g) => g.id === "P0-EXIT").status, "Done");
const allowed = new Set([
  ".github/workflows/ci.yml",
  "README.md",
  "STATUS.md",
  "api/PROTOCOL.md",
  "api/README.md",
  "api/fixtures/protocol.json",
  "api/openapi.yaml",
  "backend/README.md",
  "backend/cmd/identity-bootstrap/main.go",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/core/core.go",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/server/server.go",
  "backend/internal/server/projects_integration_test.go",
  "backend/migrations/README.md",
  "backend/migrations/manifest.json",
  "backend/migrations/0005_identity_projects.sql",
  "docs/adr/README.md",
  "docs/adr/ADR-009-initial-identity.md",
  "docs/issues/phase-1/README.md",
  "docs/issues/phase-1/P1-T001.md",
  "docs/issues/registry.json",
  "docs/issues/evidence/P1-T001.md",
  "docs/issues/evidence/P1-T001-commands.json",
  "docs/issues/evidence/P1-T001-audit.mjs",
  "docs/issues/handoffs/P1-T010-next-session.md",
  "package.json",
  "packages/core-client/src/schema.gen.ts",
  "scripts/api-protocol.test.mjs",
  "scripts/db-constraints.mjs",
  "scripts/db-migrate.test.mjs",
  "scripts/db-smoke.mjs",
  "scripts/openapi-contract.mjs",
  "scripts/server-smoke.mjs",
  "scripts/core-integration.mjs",
  "tools/codegen/manifest.json",
]);
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), "Unowned file: " + file);
const files = git("ls-tree", "-r", "--name-only", baseline).split("\n");
let protectedFiles = 0;
for (const file of files) {
  if (allowed.has(file)) continue;
  const original = git("rev-parse", baseline + ":" + file);
  const bytes = fs.readFileSync(path.join(cwd, file));
  const actual = createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
  assert.equal(actual, original, "Historical/unowned file changed: " + file);
  protectedFiles++;
}
const oldMatrix = JSON.parse(
  git("show", baseline + ":api/fixtures/protocol.json"),
);
const matrix = JSON.parse(read("api/fixtures/protocol.json"));
assert.equal(matrix.entries.length, oldMatrix.entries.length + 3);
for (const entry of oldMatrix.entries)
  assert.deepEqual(
    matrix.entries.find((e) => e.id === entry.id),
    entry,
  );
assert.deepEqual(matrix.sequences, oldMatrix.sequences);
assert.deepEqual(JSON.parse(read("backend/migrations/manifest.json")).files, [
  "0001_core.sql",
  "0002_role_relations.sql",
  "0003_data_constraints.sql",
  "0004_outbox_worker.sql",
  "0005_identity_projects.sql",
]);
const commands = JSON.parse(read("docs/issues/evidence/P1-T001-commands.json"));
assert.equal(commands.baseline, baseline);
for (const command of [
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "PGDATABASE=docfabric_migration_smoke pnpm db:smoke",
  "pnpm db:constraints",
  "pnpm server:smoke",
  "pnpm worker:smoke",
  "pnpm core:integration",
]) {
  assert(
    commands.commands.some((c) => c.command === command && c.exitCode === 0),
    "Missing successful execution: " + command,
  );
}
git("diff", "--check", baseline);
console.log(
  JSON.stringify(
    {
      cwd,
      baseline,
      branch: git("branch", "--show-current"),
      status: after.issues.find((i) => i.id === "P1-T001").status,
      review: after.issues.find((i) => i.id === "P1-T001").review,
      changedFiles: changed.size,
      protectedFiles,
      otherIssuesUnchanged: after.issues.length - 1,
      gatesUnchanged: after.gates.length,
      oldProtocolCasesPreserved: oldMatrix.entries.length,
      phase1Pushed: false,
    },
    null,
    2,
  ),
);
