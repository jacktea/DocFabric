// Fixed actual T020 baseline. Scope/integrity audit, never a business/Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as prettier from "prettier";

const cwd = process.cwd();
const baselineCommit = "11e63f021cc5050407e07809bf8a494037dabe03";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T020");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "ZCode (GLM-5.3)");
assert.deepEqual(target.depends_on, ["P0-T019"]);
for (const id of target.depends_on)
  assert.equal(registry.issues.find((i) => i.id === id).status, "Done");
assert.deepEqual(
  registry.issues.filter((i) => i.id !== target.id),
  before.issues.filter((i) => i.id !== target.id),
);
assert.deepEqual(registry.gates, before.gates);
assert.deepEqual(registry.epics, before.epics);
assert.notEqual(registry.gates.find((i) => i.id === "P0-EXIT").status, "Done");
if (target.status === "Review")
  assert.equal(target.review, "self_review_pending");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");

const allowed = new Set([
  ".github/workflows/ci.yml",
  "README.md",
  "STATUS.md",
  "scripts/toolchain.mjs",
  "scripts/toolchain.test.mjs",
  "docs/development/toolchain.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T020.md",
  "docs/issues/evidence/P0-T020.md",
  "docs/issues/evidence/P0-T020-commands.json",
  "docs/issues/evidence/P0-T020-audit.mjs",
  "docs/issues/handoffs/P0-T021-next-session.md",
]);

const changed = new Set(
  [
    ...git("diff", "--name-only", baselineCommit).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), "Out of scope: " + file);
for (const file of allowed)
  assert(fs.existsSync(path.resolve(cwd, file)), "Missing delivery: " + file);

const protectedFiles = git("ls-tree", "-r", "--name-only", baselineCommit)
  .split("\n")
  .filter((file) => !allowed.has(file));
for (const file of protectedFiles)
  assert.equal(
    git("hash-object", "--no-filters", "--", file),
    git("rev-parse", `${baselineCommit}:${file}`),
    "Predecessor bytes changed: " + file,
  );

// T018 delivery protection (compose stack and migrations stay byte-identical)
for (const file of [
  "deploy/compose.yaml",
  "deploy/.env.example",
  "deploy/postgres/init/01-app-role.sh",
  "deploy/README.md",
  "backend/migrations/manifest.json",
  "backend/migrations/0001_core.sql",
  "backend/migrations/0002_role_relations.sql",
  "backend/migrations/0003_data_constraints.sql",
  "backend/migrations/0004_outbox_worker.sql",
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/coreapi/api.gen.go",
  "packages/kdoc-schema/schema.json",
  "packages/publication-schema/schema.json",
  "api/openapi.yaml",
  "api/PROTOCOL.md",
])
  assert.equal(
    git("hash-object", "--no-filters", "--", file),
    git("rev-parse", `${baselineCommit}:${file}`),
    "T018/predecessor delivery changed: " + file,
  );

// Dependency and next-candidate consistency: P0-T021 becomes dependency-ready.
const nextCandidate = registry.issues.find((i) => i.id === "P0-T021");
assert.deepEqual(nextCandidate.depends_on, ["P0-T020"]);
if (target.status === "Done")
  for (const id of nextCandidate.depends_on)
    assert.equal(
      registry.issues.find((i) => i.id === id).status,
      "Done",
      "Next candidate dependency not Done: " + id,
    );

// CI workflow: real YAML parse via the pinned Prettier, then structure.
const workflowPath = ".github/workflows/ci.yml";
const workflowText = read(workflowPath);
const formatted = await prettier.format(workflowText, { parser: "yaml" });
assert.equal(
  formatted,
  workflowText,
  "CI workflow must be parseable, canonical Prettier YAML",
);
for (const fragment of [
  "name: CI",
  "on:\n  - push\n  - pull_request",
  "permissions:\n  contents: read",
  "go-version-file: .go-version",
  "node-version-file: .node-version",
  'require("./package.json").packageManager',
  "persist-credentials: false",
  "runs-on: ubuntu-latest",
  "if: failure()",
  "docker logs",
])
  assert.ok(
    workflowText.includes(fragment),
    "CI workflow missing: " + JSON.stringify(fragment),
  );
// The same pinned-toolchain bootstrap documented in docs/development/toolchain.md.
// Raw bytes hold the canonical Prettier-folded scalar; the one-off js-yaml probe
// recorded in P0-T020-commands.json proved the fold equals the intended one line.
assert.equal(
  workflowText.split('npm install --global "$(node -p').length - 1,
  2,
  "Both jobs must install pnpm from packageManager",
);
assert.equal(
  workflowText.split("'require(\"./package.json\").packageManager')\"").length - 1,
  2,
  "Both jobs must read the pinned pnpm from packageManager",
);
// Shared pinned-environment steps run in both jobs; the full root-command
// sequence lives in `checks`, and `migration-smoke` runs toolchain + db:smoke.
const sharedCommands = ["pnpm install --frozen-lockfile", "pnpm toolchain:check"];
const checksCommands = [
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
];
for (const command of sharedCommands)
  assert.equal(
    workflowText.split(command).length - 1,
    2,
    "Shared command must run in both jobs: " + command,
  );
for (const command of checksCommands)
  assert.equal(
    workflowText.split(command).length - 1,
    1,
    "checks-only command must run exactly once: " + command,
  );
assert.equal(
  workflowText.split("pnpm db:smoke").length - 1,
  1,
  "Migration smoke must run exactly once",
);
for (const banned of ["|| true", "continue-on-error", "--if-present"])
  assert.ok(
    !workflowText.includes(banned),
    "CI workflow must not swallow failures: " + banned,
  );
// checks job order: install -> toolchain -> lint -> test -> build -> contracts -> codegen.
const rootCommands = [...sharedCommands, ...checksCommands];
const order = rootCommands.map((command) => workflowText.indexOf(command));
assert.deepEqual(
  [...order].sort((a, b) => a - b),
  order,
  "checks steps must stay in the documented order",
);
assert.ok(
  workflowText.indexOf("pnpm toolchain:check") <
    workflowText.indexOf("pnpm db:smoke"),
  "migration-smoke must verify the pinned toolchain before the smoke",
);
assert.ok(
  workflowText.indexOf("if: failure()") > workflowText.indexOf("pnpm db:smoke"),
  "Failure diagnostics must follow the migration smoke step",
);

// Root command integration: lint/format scope owns the workflow bytes.
const { plan } = await import("../../../scripts/toolchain.mjs");
for (const action of ["lint", "format"]) {
  const step = plan(cwd, action).steps.find(
    (s) => s.cmd === "pnpm" && s.args[1] === "prettier",
  );
  assert.ok(step, "prettier step missing for " + action);
  assert.ok(
    step.args.includes(workflowPath),
    "Root " + action + " must cover CI workflow bytes",
  );
}

// Diagnostic documentation: toolchain.md owns the CI baseline section.
const toolchainDoc = read("docs/development/toolchain.md");
assert.ok(toolchainDoc.includes("## CI 基线（P0-T020）"));
assert.ok(!toolchainDoc.includes("仍没有 CI 实现"));
assert.ok(toolchainDoc.includes("远端 workflow 尚未运行"));
const readme = read("README.md");
assert.ok(readme.includes("CI 基线"));
assert.ok(readme.includes("远端运行待验证"));

// Issue record invariants: acceptance boxes resolved once Done.
const issue = read("docs/issues/phase-0/P0-T020.md");
if (target.status === "Done") {
  assert.ok(!issue.includes("- [ ]"), "Unchecked acceptance boxes remain");
  assert.ok(issue.includes(baselineCommit));
  const status = read("STATUS.md");
  assert.ok(status.includes("P0-T020"), "STATUS must record the round");
}

// Commands evidence invariants: honest remote-CI boundary + green acceptance.
const commands = JSON.parse(read("docs/issues/evidence/P0-T020-commands.json"));
assert.equal(commands.baselineCommit, baselineCommit);
assert.equal(
  commands.remoteCiExecuted,
  false,
  "Remote CI must stay marked not executed until real run evidence exists",
);
for (const command of [
  ...rootCommands,
  "pnpm db:smoke",
  "node docs/issues/evidence/P0-T020-audit.mjs",
])
  assert.equal(
    commands.finalAcceptance.find((r) => r.command === command)?.rootExitCode,
    0,
    "Final acceptance not green: " + command,
  );

// Handoff for the next session exists and is preparation-only.
const handoff = read("docs/issues/handoffs/P0-T021-next-session.md");
assert.ok(handoff.includes("只准备，不执行"));
assert.ok(handoff.includes("P0-T021"));

console.log(
  JSON.stringify(
    {
      cwd,
      baselineCommit,
      status: target.status,
      review: target.review,
      changedFiles: changed.size,
      predecessorFilesUnchanged: protectedFiles.length,
      t018DeliveriesUnchanged: 15,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      epicsUnchanged: registry.epics.length,
      ciJobs: ["checks", "migration-smoke"],
      ciRootCommands: [...rootCommands, "pnpm db:smoke"],      remoteCiExecuted: false,
      nextDependencyCandidate: "P0-T021",
      limits:
        "CI baseline only: workflow bytes + local reproduction of the same commands; remote run not executed (no GitHub remote authorization), so remote results stay pending verification; db:constraints/server:smoke/worker:smoke remain local Docker acceptance; no production deployment, no coverage gates, no business/authorization/publication proof. P0-EXIT not approved.",
    },
    null,
    2,
  ),
);
