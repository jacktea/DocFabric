// Fixed actual baseline; do not revise historical audits for a later task.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const baseline = "ecacad5f47c1a0229827740e09e35238375ea4d7";
const cwd = process.cwd();
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (f) => fs.readFileSync(f, "utf8");
const original = (f) => git("show", baseline + ":" + f);
assert.equal(git("branch", "--show-current"), "codex/phase-1-knowledge-core");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
for (const ref of ["main", "origin/main", "codex/p0-t001-workspace"])
  assert.equal(git("rev-parse", ref), "ccd4c73cfead70bde532e6acd03796dc5267a6e3");
const before = JSON.parse(original("docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
for (const key of ["epics", "gates", "statuses", "scope", "state_source", "schema_version"])
  assert.deepEqual(after[key], before[key]);
const issue = after.issues.find((i) => i.id === "P1-T011");
assert(["In Progress", "Review", "Done"].includes(issue.status));
assert.equal(issue.review, issue.status === "Done" ? "self_review_passed" : issue.status === "Review" ? "self_review_pending" : "not_started");
assert.equal(after.issues.length, before.issues.length);
for (const old of before.issues)
  assert.deepEqual(after.issues.find((i) => i.id === old.id), old.id === issue.id ? { ...old, owner: "Codex (GPT-6)", status: issue.status, review: issue.review } : old);
for (const id of issue.depends_on)
  assert.equal((after.issues.find((i) => i.id === id) ?? after.gates.find((g) => g.id === id)).status, "Done");
const allowed = new Set([
  "README.md", "STATUS.md", "api/README.md", "api/events/README.md",
  "api/events/change.schema.json", "api/events/audit.schema.json", "api/events/fixtures.json",
  "backend/README.md", "backend/internal/core/projects.go",
  "backend/internal/server/events_integration_test.go", "backend/internal/server/assets_integration_test.go",
  "backend/internal/server/revisions_integration_test.go", "backend/internal/server/snippets_integration_test.go",
  "backend/internal/worker/outbox.go", "backend/internal/worker/worker.go",
  "backend/migrations/0015_core_change_audit.sql", "backend/migrations/README.md", "backend/migrations/manifest.json",
  "docs/adr/README.md", "docs/adr/ADR-019-core-change-events-audit.md",
  "docs/issues/phase-1/README.md", "docs/issues/phase-1/P1-T011.md", "docs/issues/registry.json",
  "docs/issues/evidence/P1-T011.md", "docs/issues/evidence/P1-T011-commands.json",
  "docs/issues/evidence/P1-T011-review.md", "docs/issues/evidence/P1-T011-audit.mjs",
  "docs/issues/handoffs/P1-T012-next-session.md",
  "scripts/core-integration.mjs", "scripts/core-events-contract.mjs", "scripts/core-events-contract.test.mjs",
  "scripts/db-constraints.mjs", "scripts/db-migrate.test.mjs", "scripts/db-smoke.mjs",
  "scripts/toolchain.mjs", "scripts/worker-smoke.mjs"
]);
const changed = new Set([...git("diff", "--name-only", baseline).split("\n"), ...git("ls-files", "--others", "--exclude-standard").split("\n")].filter(Boolean));
for (const file of changed) assert(allowed.has(file), "Unowned file: " + file);
let protectedFiles = 0;
for (const line of git("ls-tree", "-r", "--format=%(objectname) %(path)", baseline).split("\n")) {
  const hash = line.slice(0, 40), file = line.slice(41);
  if (allowed.has(file)) continue;
  const bytes = fs.readFileSync(file);
  assert.equal(createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex"), hash, "Historical bytes changed: " + file);
  protectedFiles++;
}
const oldManifest = JSON.parse(original("backend/migrations/manifest.json"));
assert.deepEqual(JSON.parse(read("backend/migrations/manifest.json")), { ...oldManifest, files: [...oldManifest.files, "0015_core_change_audit.sql"] });
const kinds = JSON.parse(read("api/events/change.schema.json")).properties.target.properties.kind.enum;
const migration = read("backend/migrations/0015_core_change_audit.sql");
assert.equal((migration.match(/CREATE TRIGGER z_core_change /g) ?? []).length, 18);
for (const kind of kinds) assert(migration.includes("core_capture_change('" + kind + "')"), "Missing producer: " + kind);
assert.equal(kinds.length, 18);
assert.equal(JSON.parse(read("api/events/change.schema.json")).properties.operation.enum.length, 24);
assert.equal(JSON.parse(read("api/fixtures/cases.json")).entries.length, 158);
const protocol = JSON.parse(read("api/fixtures/protocol.json"));
assert.equal(protocol.entries.length, 406);
assert.equal(protocol.sequences.length, 39);
// The binary registry is unchanged except for comments. No acknowledge-only
// business handler is silently installed to turn missing consumers into success.
assert.equal(read("backend/cmd/worker/main.go").trimEnd(), original("backend/cmd/worker/main.go"));
if (issue.status !== "In Progress") {
  const commands = JSON.parse(read("docs/issues/evidence/P1-T011-commands.json"));
  assert.equal(commands.baseline, baseline);
  for (const command of ["pnpm toolchain:check", "pnpm lint", "pnpm test", "pnpm build", "pnpm validate-contracts", "pnpm codegen:check", "pnpm core:integration", "PGDATABASE=docfabric_migration_smoke pnpm db:smoke", "pnpm db:constraints", "pnpm server:smoke", "pnpm worker:smoke"])
    assert(commands.commands.some((c) => c.command === command && c.exitCode === 0), command);
}
git("diff", "--check", baseline);
console.log(JSON.stringify({ cwd, baseline, status: issue.status, review: issue.review, changedFiles: changed.size, protectedFiles, otherIssuesUnchanged: after.issues.length - 1, gatesUnchanged: after.gates.length, historicalMigrationsPreserved: oldManifest.files.length, sourceKinds: kinds.length }));
