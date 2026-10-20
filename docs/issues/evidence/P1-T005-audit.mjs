// Fixed actual P1-T005 starting HEAD; predecessor audits remain byte-protected.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const baseline = "7f021e78a1f24aab126a1192c3b27de67c2b211e";
const cwd = process.cwd();
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(file, "utf8");
const original = (file) => git("show", baseline + ":" + file);
assert.equal(git("branch", "--show-current"), "codex/phase-1-knowledge-core");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
for (const ref of ["main", "origin/main", "codex/p0-t001-workspace"])
  assert.equal(
    git("rev-parse", ref),
    "ccd4c73cfead70bde532e6acd03796dc5267a6e3",
  );
const before = JSON.parse(original("docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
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
const issue = after.issues.find((i) => i.id === "P1-T005");
assert(["In Progress", "Review", "Done"].includes(issue.status));
assert.equal(
  issue.review,
  issue.status === "Done"
    ? "self_review_passed"
    : issue.status === "Review"
      ? "self_review_pending"
      : "not_started",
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
for (const id of ["P1-T004", "P1-T010"])
  assert.equal(after.issues.find((i) => i.id === id).status, "Done");
const allowed = new Set([
  "README.md",
  "STATUS.md",
  "api/README.md",
  "api/PROTOCOL.md",
  "backend/internal/core/core.go",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/core/documents.go",
  "backend/internal/core/permissions_guard.go",
  "backend/internal/core/working_copies.go",
  "backend/internal/server/working_copies_integration_test.go",
  "backend/internal/server/permissions_integration_test.go",
  "backend/migrations/0011_working_copy_context.sql",
  "backend/migrations/manifest.json",
  "backend/migrations/README.md",
  "docs/adr/README.md",
  "docs/adr/ADR-015-working-copy-save.md",
  "docs/issues/phase-1/P1-T005.md",
  "docs/issues/phase-1/README.md",
  "docs/issues/registry.json",
  "docs/issues/evidence/P1-T005.md",
  "docs/issues/evidence/P1-T005-commands.json",
  "docs/issues/evidence/P1-T005-audit.mjs",
  "docs/issues/handoffs/P1-T006-next-session.md",
  "scripts/core-integration.mjs",
  "scripts/db-migrate.test.mjs",
  "scripts/db-constraints.mjs",
]);
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), "Unowned file: " + file);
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
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
  assert.equal(actual, hash, "Historical/unowned bytes changed: " + file);
  protectedFiles++;
}
const migrationsBefore = JSON.parse(
  original("backend/migrations/manifest.json"),
);
const migrationsAfter = JSON.parse(read("backend/migrations/manifest.json"));
assert.deepEqual(migrationsAfter, {
  ...migrationsBefore,
  files: [...migrationsBefore.files, "0011_working_copy_context.sql"],
});
const cases = JSON.parse(read("api/fixtures/cases.json")).entries;
const protocol = JSON.parse(read("api/fixtures/protocol.json"));
assert.equal(cases.length, 102);
assert.equal(protocol.entries.length, 249);
assert.equal(protocol.sequences.length, 28);
// No historical assertion changed except the obsolete allowed draft 501:
// the permission-only seed intentionally has no Locale and now returns masked 404.
const permissionsBefore = original(
  "backend/internal/server/permissions_integration_test.go",
);
assert.equal(
  read("backend/internal/server/permissions_integration_test.go").trim(),
  permissionsBefore.replace(
    '\twant(request("PUT", "/documents/pd/draft?locale=en", "pe", `{}`, `"old"`, 0), 501, "")',
    '\t// T005 owns draft now; this permission-only identity has no Locale seed.\n\t\twant(request("PUT", "/documents/pd/draft?locale=en", "pe", `{}`, `"old"`, 0), 404, "NOT_FOUND")',
  ),
);
if (issue.status !== "In Progress") {
  const commands = JSON.parse(
    read("docs/issues/evidence/P1-T005-commands.json"),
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
}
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
    oldCasesPreserved: cases.length,
    oldProtocolEntriesPreserved: protocol.entries.length,
    oldSequencesPreserved: protocol.sequences.length,
    historicalMigrationsPreserved: migrationsBefore.files.length,
  }),
);
