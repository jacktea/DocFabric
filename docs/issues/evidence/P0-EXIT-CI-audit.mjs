// Fixed actual baseline for the authorized remote-CI Gate continuation.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "3606314c4241cda5f7c63efb9b6b64da5389d593";
const candidateCommit = "7ba49cca99fe72c18474f2c7237c66809a0e1fb7";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.join(cwd, file), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert.equal(
  git("rev-parse", "main"),
  "6dbd7f14cbcce21b24313322013392ce800cb8ce",
);
assert.deepEqual(registry.issues, before.issues);
assert.deepEqual(registry.epics, before.epics);
assert.deepEqual(registry.statuses, before.statuses);
assert.equal(registry.schema_version, before.schema_version);
assert.equal(registry.state_source, before.state_source);
assert.equal(registry.updated_at, before.updated_at);
assert.equal(registry.gates.length, before.gates.length);
const gate = registry.gates.find((item) => item.id === "P0-EXIT");
const oldGate = before.gates.find((item) => item.id === gate.id);
for (const key of Object.keys(oldGate))
  if (!["status", "review"].includes(key))
    assert.deepEqual(gate[key], oldGate[key]);
assert.deepEqual(Object.keys(gate), Object.keys(oldGate));
for (const other of registry.gates.filter((item) => item.id !== gate.id))
  assert.deepEqual(
    other,
    before.gates.find((item) => item.id === other.id),
  );
assert(["In Progress", "Review", "Done", "Blocked"].includes(gate.status));
if (gate.status === "Review") assert.equal(gate.review, "self_review_pending");
if (gate.status === "Done") assert.equal(gate.review, "self_review_passed");
assert.equal(gate.depends_on.length, 21);
for (const id of gate.depends_on) {
  const issue = registry.issues.find((item) => item.id === id);
  assert.equal(issue.status, "Done");
  assert.equal(issue.review, "self_review_passed");
  const source = read(`docs/issues/${issue.path}`);
  assert(!source.includes("- [ ]"), id);
  assert(source.includes("## Execution Record"), id);
}
const testFile = "apps/site-renderer/src/tests/renderer-ssg.test.ts";
const allowed = new Set([
  "README.md",
  "STATUS.md",
  "docs/development/toolchain.md",
  "docs/issues/GATES.md",
  "docs/issues/registry.json",
  testFile,
  "docs/issues/evidence/P0-EXIT-CI.md",
  "docs/issues/evidence/P0-EXIT-CI-commands.json",
  "docs/issues/evidence/P0-EXIT-CI-run.json",
  "docs/issues/evidence/P0-EXIT-CI-audit.mjs",
  "docs/issues/handoffs/P1-T001-next-session.md",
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
assert.equal(
  git("hash-object", "--no-filters", "--", testFile),
  git("rev-parse", `${candidateCommit}:${testFile}`),
);
assert.deepEqual(
  git("diff", "--name-only", baselineCommit, candidateCommit).split("\n"),
  [testFile],
);
for (const file of git("diff", "--name-only", candidateCommit)
  .split("\n")
  .filter(Boolean))
  assert(
    allowed.has(file) && file !== testFile,
    `Change after verified candidate is not review documentation: ${file}`,
  );
const priorGates = execFileSync(
  "git",
  ["show", `${baselineCommit}:docs/issues/GATES.md`],
  { cwd, encoding: "utf8" },
);
const gates = read("docs/issues/GATES.md");
assert.equal(
  gates.slice(gates.indexOf("## P1-EXIT")),
  priorGates.slice(priorGates.indexOf("## P1-EXIT")),
);
const records = JSON.parse(read("docs/issues/evidence/P0-EXIT-CI-run.json"));
assert.equal(records.repository, "jacktea/DocFabric");
assert.equal(records.baselineCommit, baselineCommit);
const failed = records.runs.find((item) => item.run.id === 39216733177);
assert.equal(failed.run.head_sha, baselineCommit);
assert.equal(failed.run.conclusion, "failure");
const success = records.runs.find(
  (item) =>
    item.run.head_sha === candidateCommit && item.run.conclusion === "success",
);
if (["Review", "Done"].includes(gate.status)) {
  assert(success, "Exact candidate has no successful remote CI evidence");
  assert.equal(success.run.status, "completed");
  assert.equal(success.run.path, ".github/workflows/ci.yml");
  assert.equal(success.run.head_branch, "codex/p0-t001-workspace");
  assert.equal(success.jobs.length, 2);
  for (const name of [
    "toolchain / lint / test / build / contracts",
    "PostgreSQL migration smoke (disposable container)",
  ]) {
    const job = success.jobs.find((item) => item.name === name);
    assert.equal(job.status, "completed");
    assert.equal(job.conclusion, "success");
    assert(job.runner_name);
    assert(job.labels.includes("ubuntu-latest"));
    for (const step of job.steps)
      assert(
        step.conclusion === "success" ||
          (step.name === "Dump container diagnostics on failure" &&
            step.conclusion === "skipped"),
        step.name,
      );
  }
}
const commands = JSON.parse(
  read("docs/issues/evidence/P0-EXIT-CI-commands.json"),
);
assert.equal(commands.baselineCommit, baselineCommit);
assert.equal(commands.candidateCommit, candidateCommit);
assert.equal(commands.cwd, cwd);
for (const command of [
  "node docs/issues/evidence/P0-EXIT-audit.mjs",
  "pnpm --dir apps/site-renderer test",
  "pnpm lint",
  "pnpm test",
])
  assert.equal(
    commands.runs.find((item) => item.command === command)?.rootExitCode,
    0,
    command,
  );
const evidence = read("docs/issues/evidence/P0-EXIT-CI.md");
assert(evidence.includes("非独立审查"));
assert(evidence.includes(candidateCommit));
if (gate.status === "Done") {
  assert(
    !gates
      .slice(gates.indexOf("## P0-EXIT"), gates.indexOf("## P1-EXIT"))
      .includes("- [ ]"),
  );
  assert(read("STATUS.md").includes("P0-EXIT Done"));
  assert(evidence.includes("Done / self_review_passed"));
  for (const command of ["pnpm lint", "git diff --check"])
    assert.equal(
      commands.finalReview.find((item) => item.command === command)
        ?.rootExitCode,
      0,
      command,
    );
}
assert.equal(
  registry.issues.find((item) => item.id === "P1-T001").status,
  "Planned",
);
assert(
  read("docs/issues/handoffs/P1-T001-next-session.md").includes(
    "只准备，不执行",
  ),
);
console.log(
  JSON.stringify(
    {
      cwd,
      baselineCommit,
      candidateCommit,
      status: gate.status,
      review: gate.review,
      changedFiles: changed.size,
      predecessorFilesUnchanged: protectedFiles,
      issuesUnchanged: registry.issues.length,
      otherGatesUnchanged: registry.gates.length - 1,
      epicsUnchanged: registry.epics.length,
      remoteCiExecuted: true,
      remoteCiPassed: Boolean(success),
      phase1Started: false,
    },
    null,
    2,
  ),
);
