// P1-T004 fixed actual starting HEAD. Do not adapt predecessor audits to new state.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const cwd = process.cwd();
const baseline = "7d9e9bbd7c57daa26f5a4e846377329e2c37ca8a";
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
for (const key of [
  "epics",
  "gates",
  "statuses",
  "scope",
  "state_source",
  "schema_version",
])
  assert.deepEqual(after[key], before[key]);
assert.equal(after.issues.length, before.issues.length);
const issue = after.issues.find((i) => i.id === "P1-T004");
assert(["Review", "Done"].includes(issue.status));
assert.equal(
  issue.review,
  issue.status === "Done" ? "self_review_passed" : "self_review_pending",
);
for (const old of before.issues)
  assert.deepEqual(
    after.issues.find((i) => i.id === old.id),
    old.id === issue.id
      ? {
          ...old,
          owner: "Codex (GPT-6)",
          status: issue.status,
          review: issue.review,
        }
      : old,
  );
assert.equal(after.gates.find((g) => g.id === "P0-EXIT").status, "Done");
for (const id of ["P1-T003", "P1-T009"])
  assert.equal(after.issues.find((i) => i.id === id).status, "Done");
const allowed = new Set([
  "README.md",
  "STATUS.md",
  "api/PROTOCOL.md",
  "api/README.md",
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "backend/internal/core/collections.go",
  "backend/internal/core/core.go",
  "backend/internal/core/documents.go",
  "backend/internal/core/permissions_guard.go",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/kdoc/kdoc_test.go",
  "backend/internal/kdoc/schema.gen.go",
  "backend/internal/server/documents_integration_test.go",
  "backend/migrations/0010_document_protocol.sql",
  "backend/migrations/manifest.json",
  "backend/migrations/README.md",
  "docs/adr/README.md",
  "docs/adr/ADR-014-document-creation-management.md",
  "docs/issues/phase-1/P1-T004.md",
  "docs/issues/phase-1/README.md",
  "docs/issues/registry.json",
  "docs/issues/evidence/P1-T004.md",
  "docs/issues/evidence/P1-T004-commands.json",
  "docs/issues/evidence/P1-T004-audit.mjs",
  "docs/issues/handoffs/P1-T005-next-session.md",
  "packages/core-client/README.md",
  "packages/core-client/src/schema.gen.ts",
  "scripts/api-codegen.mjs",
  "scripts/api-protocol.mjs",
  "scripts/api-protocol.test.mjs",
  "scripts/core-integration.mjs",
  "scripts/db-constraints.mjs",
  "scripts/db-migrate.test.mjs",
  "scripts/db-smoke.mjs",
  "scripts/openapi-contract.test.mjs",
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
const oldCases = JSON.parse(original("api/fixtures/cases.json")).entries;
const newCases = JSON.parse(read("api/fixtures/cases.json")).entries;
for (const e of oldCases)
  assert.deepEqual(
    newCases.find((n) => n.id === e.id),
    e,
  );
assert.equal(newCases.length, oldCases.length + 6);
const oldProtocol = JSON.parse(original("api/fixtures/protocol.json"));
const newProtocol = JSON.parse(read("api/fixtures/protocol.json"));
for (const e of oldProtocol.entries)
  assert.deepEqual(
    newProtocol.entries.find((n) => n.id === e.id),
    e,
  );
assert.deepEqual(newProtocol.sequences, oldProtocol.sequences);
assert.equal(newProtocol.entries.length, oldProtocol.entries.length + 2);
assert.deepEqual(JSON.parse(read("backend/migrations/manifest.json")).files, [
  ...JSON.parse(original("backend/migrations/manifest.json")).files,
  "0010_document_protocol.sql",
]);
const commands = JSON.parse(read("docs/issues/evidence/P1-T004-commands.json"));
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
    oldCasesPreserved: oldCases.length,
    oldProtocolEntriesPreserved: oldProtocol.entries.length,
    historicalMigrationsPreserved: 9,
  }),
);
