// Fixed actual starting HEAD. Historical audits remain byte-identical.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const baseline = "a4b38f8c5e66b77979659e43474d374f421929db";
const cwd = process.cwd();
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const original = (file) => git("show", baseline + ":" + file);
const read = (file) => fs.readFileSync(file, "utf8");
assert.equal(git("branch", "--show-current"), "codex/phase-1-knowledge-core");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
for (const ref of ["main", "origin/main", "codex/p0-t001-workspace"])
  assert.equal(git("rev-parse", ref), "ccd4c73cfead70bde532e6acd03796dc5267a6e3");
const before = JSON.parse(original("docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
for (const key of Object.keys(before).filter((key) => !["issues", "updated_at"].includes(key)))
  assert.deepEqual(after[key], before[key], key);
const issue = after.issues.find((i) => i.id === "P1-T012");
assert(["In Progress", "Review", "Done"].includes(issue.status));
assert.equal(issue.review, issue.status === "Done" ? "self_review_passed" : issue.status === "Review" ? "self_review_pending" : "not_started");
assert.equal(after.issues.length, before.issues.length);
for (const old of before.issues)
  assert.deepEqual(after.issues.find((i) => i.id === old.id), old.id === issue.id ? { ...old, owner: "Codex (GPT-6)", status: issue.status, review: issue.review } : old);
for (const id of [...issue.depends_on, "P1-T001"])
  assert.equal((after.issues.find((i) => i.id === id) ?? after.gates.find((g) => g.id === id)).status, "Done", id);
const allowed = new Set([
  "README.md", "STATUS.md", "backend/README.md",
  "backend/internal/core/projects.go", "backend/internal/core/spaces.go",
  "backend/internal/core/collections.go", "backend/internal/core/versions.go",
  "backend/internal/server/knowledge_core_integration_test.go", "scripts/core-integration.mjs",
  "docs/issues/phase-1/README.md", "docs/issues/phase-1/P1-T012.md", "docs/issues/registry.json",
  "docs/issues/evidence/P1-T012.md", "docs/issues/evidence/P1-T012-commands.json",
  "docs/issues/evidence/P1-T012-review.md", "docs/issues/evidence/P1-T012-audit.mjs",
  "docs/issues/handoffs/P1-EXIT-next-session.md",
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
// The only production changes are the four observed ordering defects; no
// authorization, producer, storage, Worker registry or product rules change.
for (const [file, alias] of [["projects", "p"], ["spaces", "s"], ["collections", "c"], ["versions", "v"]]) {
  const path = `backend/internal/core/${file}.go`;
  const old = original(path);
  const needle = new RegExp('select' + ({ projects: 'Project', spaces: 'Space', collections: 'Collection', versions: 'Version' })[file] + '\\+"([^"\\n]*ORDER BY ' + alias + '\\.id)([^"\\n]*)"');
  assert(needle.test(old), path);
  const expected = old.replace(needle, (_, start, end) => `select${({ projects: 'Project', spaces: 'Space', collections: 'Collection', versions: 'Version' })[file]}+\`${start} COLLATE "C"${end}\``);
  assert.equal(read(path).trimEnd(), expected, "Production scope drift: " + path);
}
assert.equal(JSON.parse(read("backend/migrations/manifest.json")).files.length, 15);
assert.equal(JSON.parse(read("api/fixtures/cases.json")).entries.length, 158);
const protocol = JSON.parse(read("api/fixtures/protocol.json"));
assert.equal(protocol.entries.length, 406);
assert.equal(protocol.sequences.length, 39);
if (issue.status !== "In Progress") {
  const commands = JSON.parse(read("docs/issues/evidence/P1-T012-commands.json"));
  assert.equal(commands.baseline, baseline);
  for (const command of ["pnpm toolchain:check", "pnpm lint", "pnpm test", "pnpm build", "pnpm validate-contracts", "pnpm codegen:check", "pnpm core:integration", "PGDATABASE=docfabric_migration_smoke pnpm db:smoke", "pnpm db:constraints", "pnpm server:smoke", "pnpm worker:smoke"])
    assert(commands.commands.some((c) => c.command === command && c.exitCode === 0), command);
}
git("diff", "--check", baseline);
console.log(JSON.stringify({ cwd, baseline, status: issue.status, review: issue.review, changedFiles: changed.size, protectedFiles, otherIssuesUnchanged: after.issues.length - 1, gatesUnchanged: after.gates.length, historicalMigrationsPreserved: 15 }));
