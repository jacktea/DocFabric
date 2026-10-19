// Fixed actual T019 baseline. Scope/integrity audit, never a business/Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "e8e393f53191926951f8f0c58629f23a53f07c0a";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T019");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "ZCode (GLM-5.3)");
assert.deepEqual(target.depends_on, [
  "P0-T014",
  "P0-T015",
  "P0-T016",
  "P0-T017",
  "P0-T018",
]);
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
  "README.md",
  "STATUS.md",
  ".env.example",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T019.md",
  "docs/issues/evidence/P0-T019.md",
  "docs/issues/evidence/P0-T019-commands.json",
  "docs/issues/evidence/P0-T019-audit.mjs",
  "docs/issues/handoffs/P0-T020-next-session.md",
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

// T018 delivery protection (compose stack stays byte-identical)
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

// Dependency and next-candidate consistency: P0-T020 becomes dependency-ready.
const nextCandidate = registry.issues.find((i) => i.id === "P0-T020");
assert.deepEqual(nextCandidate.depends_on, ["P0-T019"]);
if (target.status === "Done")
  for (const id of nextCandidate.depends_on)
    assert.equal(
      registry.issues.find((i) => i.id === id).status,
      "Done",
      "Next candidate dependency not Done: " + id,
    );

// Root env sample invariants: application-process keys only, consistent with
// the deployed stack defaults, never a secret, and the file must be tracked.
const envExample = read(".env.example");
for (const key of [
  "PGHOST",
  "PGPORT",
  "PGUSER",
  "PGPASSWORD",
  "PGDATABASE",
  "DOCFABRIC_SERVER_ADDR",
  "DOCFABRIC_WORKER_MAX_ATTEMPTS",
])
  assert.ok(envExample.includes(key), "Missing env key: " + key);
assert.ok(envExample.includes("must NEVER hold real secrets"));
assert.ok(
  envExample.includes("POSTGRES_HOST_PORT"),
  "Root sample must document the PGPORT/POSTGRES_HOST_PORT consistency rule",
);
const deployEnv = read("deploy/.env.example");
for (const triple of [
  ["PGUSER=docfabric_app", "POSTGRES_APP_USER=docfabric_app"],
  ["PGPASSWORD=docfabric-dev-app", "POSTGRES_APP_PASSWORD=docfabric-dev-app"],
  ["PGDATABASE=docfabric", "POSTGRES_DB=docfabric"],
])
  assert.ok(
    envExample.includes(triple[0]) && deployEnv.includes(triple[1]),
    "Root/deploy env samples must stay consistent: " + triple[0],
  );
for (const consumer of ["MEILI_MASTER_KEY=", "RUSTFS_ACCESS_KEY="])
  assert.ok(
    !envExample.includes(consumer),
    "No invented application consumer env before Phase 1+: " + consumer,
  );
assert.ok(
  !git("ls-files", "--", ".env").split("\n").filter(Boolean).length,
  "root .env must never be committed",
);

// README workflow invariants: clone-to-exit coverage with honest caveats.
const readme = read("README.md");
for (const fragment of [
  "## 本地开发工作流",
  "pnpm install --frozen-lockfile",
  "pnpm toolchain:check",
  "docker compose -f deploy/compose.yaml up -d --wait",
  "DOCFABRIC_DB_CONTAINER=docfabric-dev-postgres-1 PGDATABASE=docfabric pnpm db:migrate",
  "cp .env.example .env",
  "set -a && . ./.env && set +a",
  "./bin/docfabric-server",
  "./bin/docfabric-worker",
  "pnpm --dir apps/admin-web dev",
  "pnpm --dir apps/site-renderer dev",
  "http://127.0.0.1:5173",
  "http://localhost:4321",
  "curl -fsS http://127.0.0.1:8080/readyz",
  "pnpm db:smoke",
  "pnpm server:smoke",
  "pnpm worker:smoke",
  "down -v",
  "go run` 不转发 SIGTERM",
  "[deploy/README.md](./deploy/README.md)",
  "[.env.example](./.env.example)",
])
  assert.ok(readme.includes(fragment), "README workflow missing: " + fragment);
assert.ok(readme.includes("143") && readme.includes("退出码 0"),
  "README must distinguish binary exit 0 from dev-server signal termination");

// Issue record invariants: acceptance boxes resolved once Done.
const issue = read("docs/issues/phase-0/P0-T019.md");
if (target.status === "Done") {
  assert.ok(!issue.includes("- [ ]"), "Unchecked acceptance boxes remain");
  assert.ok(issue.includes(baselineCommit));
}
if (target.status === "Done") {
  const status = read("STATUS.md");
  assert.ok(status.includes("P0-T019"), "STATUS must record the round");
}

// Commands evidence invariants: honest intermediate failures kept + green acceptance.
const commands = JSON.parse(read("docs/issues/evidence/P0-T019-commands.json"));
assert.equal(commands.baselineCommit, baselineCommit);
assert.ok(
  commands.runs.some((r) => r.rootExitCode === 1 && r.command.includes("go run")),
  "go-run SIGTERM orphan finding must stay recorded",
);
assert.ok(
  commands.runs.some(
    (r) => r.rootExitCode === 7 && r.command.includes("4321"),
  ),
  "Astro 127.0.0.1 bind finding must stay recorded",
);
for (const code of [0, 143])
  assert.ok(
    commands.runs.some((r) => r.rootExitCode === code),
    "Expected lifecycle codes missing: " + code,
  );
const acceptance = new Map(
  commands.finalAcceptance.map((r) => [r.command, r.rootExitCode]),
);
for (const command of [
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "node docs/issues/evidence/P0-T019-audit.mjs",
])
  assert.equal(acceptance.get(command), 0, "Final acceptance not green: " + command);

// Handoff for the next session exists and is preparation-only.
const handoff = read("docs/issues/handoffs/P0-T020-next-session.md");
assert.ok(handoff.includes("只准备，不执行"));
assert.ok(handoff.includes("P0-T020"));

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
      workflowEntries: [
        "backend/cmd/server",
        "backend/cmd/worker",
        "apps/admin-web",
        "apps/site-renderer",
      ],
      nextDependencyCandidate: "P0-T020",
      limits:
        "Workflow documentation only: validates startup/health/pages/exit of the four skeleton entries, not business authorization, concurrency, publication or analytics; Admin/Renderer remain offline fixtures; Meilisearch/RustFS have no application consumers until Phase 1+; no CI (T020) and no production deployment. P0-EXIT not approved.",
    },
    null,
    2,
  ),
);
