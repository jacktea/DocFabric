// Fixed implementation baseline for P1-T003. Historical evidence and migrations are immutable.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const cwd = process.cwd();
const baseline = "451606bdab5b5cbe20b2b8e3139f914d39340eb8";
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
const issue = after.issues.find((i) => i.id === "P1-T003");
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
          status: issue.status,
          review: issue.review,
          owner: "ZCode (GLM-5.3)",
        }
      : old,
  );
assert.equal(after.gates.find((g) => g.id === "P0-EXIT").status, "Done");
for (const id of ["P1-T001", "P1-T010", "P1-T002"])
  assert.equal(after.issues.find((i) => i.id === id).status, "Done");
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
  "backend/internal/core/collections.go",
  "backend/internal/core/core.go",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/core/permissions_guard.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/server/collections_integration_test.go",
  "backend/migrations/README.md",
  "backend/migrations/manifest.json",
  "backend/migrations/0008_collection_structure.sql",
  "docs/adr/README.md",
  "docs/adr/ADR-012-collection-structure-membership.md",
  "docs/issues/phase-1/P1-T003.md",
  "docs/issues/phase-1/README.md",
  "docs/issues/registry.json",
  "docs/issues/evidence/P1-T003.md",
  "docs/issues/evidence/P1-T003-commands.json",
  "docs/issues/evidence/P1-T003-audit.mjs",
  "docs/issues/handoffs/P1-T009-next-session.md",
  "packages/core-client/README.md",
  "packages/core-client/src/schema.gen.ts",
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
// Fixture deltas are limited to brand-new P1-T003 entries/sequences; every
// historical case, protocol entry and sequence stays byte-identical.
const oldCases = JSON.parse(original("api/fixtures/cases.json")).entries;
const newCases = JSON.parse(read("api/fixtures/cases.json")).entries;
for (const entry of oldCases)
  assert.deepEqual(
    newCases.find((e) => e.id === entry.id),
    entry,
  );
assert.equal(newCases.length, oldCases.length + 14);
const oldProtocol = JSON.parse(original("api/fixtures/protocol.json"));
const newProtocol = JSON.parse(read("api/fixtures/protocol.json"));
for (const entry of oldProtocol.entries)
  assert.deepEqual(
    newProtocol.entries.find((e) => e.id === entry.id),
    entry,
  );
assert.equal(newProtocol.entries.length, oldProtocol.entries.length + 31);
assert.equal(newProtocol.sequences.length, oldProtocol.sequences.length + 2);
for (const sequence of oldProtocol.sequences)
  assert.deepEqual(
    newProtocol.sequences.find((s) => s.id === sequence.id),
    sequence,
  );
assert.deepEqual(JSON.parse(read("backend/migrations/manifest.json")).files, [
  ...JSON.parse(original("backend/migrations/manifest.json")).files,
  "0008_collection_structure.sql",
]);
const commands = JSON.parse(read("docs/issues/evidence/P1-T003-commands.json"));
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
    historicalMigrationsPreserved: 7,
  }),
);
