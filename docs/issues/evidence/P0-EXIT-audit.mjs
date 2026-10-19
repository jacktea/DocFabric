// Fixed actual Gate review baseline. This audit never grants Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "07b11042175e6f78a7d9ffbeb36fd43562926a51";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.join(cwd, file), "utf8");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
assert.deepEqual(
  registry.issues,
  before.issues,
  "All 94 Issues stay unchanged",
);
assert.deepEqual(registry.epics, before.epics);
assert.deepEqual(registry.statuses, before.statuses);
assert.equal(registry.schema_version, before.schema_version);
assert.equal(registry.state_source, before.state_source);
assert.equal(registry.updated_at, before.updated_at);
assert.equal(registry.gates.length, before.gates.length);
const gate = registry.gates.find((item) => item.id === "P0-EXIT");
const original = before.gates.find((item) => item.id === gate.id);
for (const key of Object.keys(original)) {
  if (!["owner", "status", "review"].includes(key))
    assert.deepEqual(gate[key], original[key]);
}
assert.deepEqual(Object.keys(gate), Object.keys(original));
for (const item of registry.gates.filter((item) => item.id !== gate.id))
  assert.deepEqual(
    item,
    before.gates.find((old) => old.id === item.id),
  );
assert.equal(gate.owner, "Codex (GPT-6)");
assert(["Review", "Blocked"].includes(gate.status));
assert.equal(
  gate.review,
  gate.status === "Review" ? "self_review_pending" : "self_review_passed",
);
assert.equal(gate.depends_on.length, 21);
for (const id of gate.depends_on) {
  const issue = registry.issues.find((item) => item.id === id);
  assert.equal(issue.status, "Done", id);
  assert.equal(issue.review, "self_review_passed", id);
  const source = read(`docs/issues/${issue.path}`);
  assert(!source.includes("- [ ]"), `Unchecked dependency acceptance: ${id}`);
  assert(source.includes("## Execution Record"), id);
  for (const match of source.matchAll(
    /\]\((\.\.\/evidence\/[^)#]+)(?:#[^)]*)?\)/g,
  ))
    assert(
      fs.existsSync(
        path.resolve(cwd, "docs/issues", path.dirname(issue.path), match[1]),
      ),
      `Missing dependency evidence: ${id} ${match[1]}`,
    );
}
const allowed = new Set([
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/GATES.md",
  "docs/issues/evidence/P0-EXIT.md",
  "docs/issues/evidence/P0-EXIT-commands.json",
  "docs/issues/evidence/P0-EXIT-audit.mjs",
  "docs/issues/handoffs/P0-EXIT-continue-next-session.md",
]);
const changed = new Set(
  [
    ...git("diff", "--name-only", baselineCommit).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), `Out of scope: ${file}`);
for (const file of allowed) assert(fs.existsSync(path.join(cwd, file)), file);
let protectedFiles = 0;
for (const line of git("ls-tree", "-r", baselineCommit).split("\n")) {
  const [metadata, file] = line.split("\t");
  if (allowed.has(file)) continue;
  const bytes = fs.readFileSync(path.join(cwd, file));
  const hash = createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  assert.equal(
    hash,
    metadata.split(" ")[2],
    `Historical delivery changed: ${file}`,
  );
  protectedFiles++;
}
const oldGates = execFileSync(
  "git",
  ["show", `${baselineCommit}:docs/issues/GATES.md`],
  { cwd, encoding: "utf8" },
);
const gates = read("docs/issues/GATES.md");
assert.equal(
  gates.slice(gates.indexOf("## P1-EXIT")),
  oldGates.slice(oldGates.indexOf("## P1-EXIT")),
);
const p0Gate = gates.slice(
  gates.indexOf("## P0-EXIT"),
  gates.indexOf("## P1-EXIT"),
);
assert(p0Gate.includes("PostgreSQL/RustFS（S3 兼容）/Meilisearch"));
assert(p0Gate.includes("- [ ] CI 实际执行结果齐备"));
assert(p0Gate.includes("未放行"));
const commands = JSON.parse(read("docs/issues/evidence/P0-EXIT-commands.json"));
assert.equal(commands.baselineCommit, baselineCommit);
assert.equal(commands.cwd, cwd);
assert.equal(commands.remoteCiExecuted, false);
assert.equal(commands.persistentStackRestarted, false);
for (const command of [
  "node docs/issues/evidence/P0-T021-audit.mjs",
  "pnpm install --frozen-lockfile",
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "pnpm db:smoke",
  "pnpm db:constraints",
  "pnpm server:smoke",
  "pnpm worker:smoke",
])
  assert.equal(
    commands.runs.find((run) => run.command === command)?.rootExitCode,
    0,
    command,
  );
assert.equal(
  commands.runs.find((run) => run.command === "pnpm db:smoke").environment
    .PGDATABASE,
  "docfabric_migration_smoke",
);
const evidence = read("docs/issues/evidence/P0-EXIT.md");
assert(evidence.includes("非独立审查"));
assert(evidence.includes("恢复条件"));
if (gate.status === "Blocked") {
  assert(evidence.includes("Blocked / self_review_passed"));
  assert(read("STATUS.md").includes("P0-EXIT Blocked"));
  for (const command of ["pnpm lint", "git diff --check"])
    assert.equal(
      commands.finalReview.find((run) => run.command === command)?.rootExitCode,
      0,
      command,
    );
}
assert(
  read("docs/issues/handoffs/P0-EXIT-continue-next-session.md").includes(
    "只准备，不执行",
  ),
);
console.log(
  JSON.stringify(
    {
      cwd,
      baselineCommit,
      status: gate.status,
      review: gate.review,
      changedFiles: changed.size,
      predecessorFilesUnchanged: protectedFiles,
      dependenciesDone: gate.depends_on.length,
      issuesUnchanged: registry.issues.length,
      otherGatesUnchanged: registry.gates.length - 1,
      epicsUnchanged: registry.epics.length,
      remoteCiExecuted: false,
      gateApproved: false,
    },
    null,
    2,
  ),
);
