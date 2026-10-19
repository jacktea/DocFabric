// Fixed actual T018 baseline. Scope/integrity audit, never a business/Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "2ce5f3f1c3f263d74fd3a5ad47e63ea0316680d4";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T018");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "ZCode (GLM-5.3)");
assert.deepEqual(target.depends_on, ["P0-T012"]);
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
  "PLAN.md",
  "docs/adr/ADR-002-modular-monolith.md",
  "docs/plans/PHASE-0.md",
  "deploy/README.md",
  "deploy/compose.yaml",
  "deploy/.env.example",
  "deploy/postgres/init/01-app-role.sh",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T018.md",
  "docs/issues/evidence/P0-T018.md",
  "docs/issues/evidence/P0-T018-commands.json",
  "docs/issues/evidence/P0-T018-audit.mjs",
  "docs/issues/handoffs/P0-T019-next-session.md",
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

// Delivered migrations protection
const deliveredMigrations = [
  "backend/migrations/0001_core.sql",
  "backend/migrations/0002_role_relations.sql",
  "backend/migrations/0003_data_constraints.sql",
  "backend/migrations/0004_outbox_worker.sql",
];
for (const migration of deliveredMigrations) {
  assert.equal(
    git("hash-object", "--no-filters", "--", migration),
    git("rev-parse", `${baselineCommit}:${migration}`),
    "Delivered migration changed: " + migration,
  );
}

// Generated bindings protection
const generatedBindings = [
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/codegenspike/replay.gen.go",
];
for (const file of generatedBindings) {
  assert.equal(
    git("hash-object", "--no-filters", "--", file),
    git("rev-parse", `${baselineCommit}:${file}`),
    "Generated binding changed: " + file,
  );
}

// Server and worker Go code protection
const serverAndWorkerFiles = [
  "backend/cmd/server/main.go",
  "backend/internal/server/config.go",
  "backend/internal/server/health.go",
  "backend/internal/server/logger.go",
  "backend/internal/server/server.go",
  "backend/internal/core/core.go",
  "backend/cmd/worker/main.go",
  "backend/internal/worker/config.go",
  "backend/internal/worker/logger.go",
  "backend/internal/worker/outbox.go",
  "backend/internal/worker/worker.go",
];
for (const file of serverAndWorkerFiles) {
  assert.equal(
    git("hash-object", "--no-filters", "--", file),
    git("rev-parse", `${baselineCommit}:${file}`),
    "Server/worker source changed: " + file,
  );
}

// Formal contracts protection
const formalContracts = [
  "packages/kdoc-schema/schema.json",
  "packages/publication-schema/schema.json",
  "packages/publication-schema/fixtures/airplm/normal.json",
  "packages/publication-schema/fixtures/airplm/hide.json",
  "packages/publication-schema/fixtures/airplm/fallback.json",
  "api/openapi.yaml",
  "api/PROTOCOL.md",
];
for (const contract of formalContracts) {
  assert.equal(
    git("hash-object", "--no-filters", "--", contract),
    git("rev-parse", `${baselineCommit}:${contract}`),
    "Formal contract changed: " + contract,
  );
}

// Dependency and next-candidate consistency: P0-T019 becomes dependency-ready.
const nextCandidate = registry.issues.find((i) => i.id === "P0-T019");
assert.deepEqual(nextCandidate.depends_on, [
  "P0-T014",
  "P0-T015",
  "P0-T016",
  "P0-T017",
  "P0-T018",
]);
if (target.status === "Done")
  for (const id of nextCandidate.depends_on)
    assert.equal(
      registry.issues.find((i) => i.id === id).status,
      "Done",
      "Next candidate dependency not Done: " + id,
    );

// Compose delivery content invariants.
const compose = read("deploy/compose.yaml");
const manifest = JSON.parse(read("backend/migrations/manifest.json"));
const digests = {
  postgres: "sha256:3267c505060a0052e5aa6e5175a7b41ab6b04da2f8c4540fc6e98a37210aa2d3",
  rustfs: "sha256:9ca9559533b537d10482fe923288b676ad08f92a7069d9a17327fbae3cab688b",
  meilisearch:
    "sha256:ff546679970126f8822e15d1b6a06bfbff1f2ce2e43f810cfb5258012f92de5c",
};
assert.ok(compose.includes(`image: postgres@${digests.postgres}`));
assert.ok(compose.includes(`image: rustfs/rustfs@${digests.rustfs}`));
assert.ok(compose.includes(`image: getmeili/meilisearch@${digests.meilisearch}`));
assert.ok(
  compose.includes(`image: ${manifest.image}`),
  "Compose PostgreSQL image must match backend/migrations/manifest.json",
);
assert.equal(
  `postgres@${digests.postgres}`,
  manifest.image,
  "Audit digest bookkeeping must match backend/migrations/manifest.json",
);
assert.equal(manifest.postgresVersion, "17.2");
assert.ok(compose.includes("name: docfabric-dev"));
assert.ok(!/container_name:/.test(compose), "No fixed container names");
assert.ok(!compose.includes("down -v"), "No destructive volume flag in compose");
for (const override of [
  "${POSTGRES_HOST_PORT:-5432}",
  "${RUSTFS_HOST_PORT:-9000}",
  "${MEILISEARCH_HOST_PORT:-7700}",
])
  assert.ok(
    compose.includes('"127.0.0.1:' + override + ':'),
    "Ports must bind 127.0.0.1 with documented default: " + override,
  );
for (const service of ["postgres", "rustfs", "meilisearch"]) {
  const section = compose.split(`  ${service}:\n`)[1] ?? "";
  assert.ok(section.length > 0, "Missing service: " + service);
  assert.ok(
    /healthcheck:/.test(section),
    "Missing healthcheck: " + service,
  );
}
assert.ok(
  !/^\s*RUSTFS_CONSOLE_ENABLE\s*:/m.test(compose),
  "Ineffective console flag must not be set as service env",
);
assert.ok(compose.includes("redis") === false && compose.includes("kafka") === false,
  "Redis/Kafka stay out of Phase 0");

// Env sample invariants: documented keys, no real secrets pattern, no committed .env.
const envExample = read("deploy/.env.example");
for (const key of [
  "POSTGRES_HOST_PORT",
  "POSTGRES_SUPERUSER_PASSWORD",
  "POSTGRES_DB",
  "POSTGRES_APP_USER",
  "POSTGRES_APP_PASSWORD",
  "RUSTFS_HOST_PORT",
  "RUSTFS_ACCESS_KEY",
  "RUSTFS_SECRET_KEY",
  "MEILISEARCH_HOST_PORT",
  "MEILISEARCH_MASTER_KEY",
])
  assert.ok(envExample.includes(key), "Missing env key: " + key);
assert.ok(envExample.includes("must NEVER hold real secrets"));
assert.ok(
  !git("ls-files", "--", "deploy/.env").split("\n").filter(Boolean).length,
  "deploy/.env must never be committed",
);

// Init script invariants: least-privilege role, single-run convention.
const initScript = read("deploy/postgres/init/01-app-role.sh");
assert.ok(initScript.includes("docker-entrypoint-initdb.d"));
assert.ok(initScript.includes("CREATE ROLE"));
assert.ok(initScript.includes("ALTER DEFAULT PRIVILEGES"));
const readme = read("deploy/README.md");
assert.ok(readme.includes("down -v"), "README must document the destructive reset");
assert.ok(readme.includes("docfabric-dev-postgres-1"), "README must document migration container path");
assert.ok(readme.includes("RustFS"), "README must document the RustFS decision");

// Issue record invariants: acceptance boxes resolved once Done.
const issue = read("docs/issues/phase-0/P0-T018.md");
if (target.status === "Done") {
  assert.ok(!issue.includes("- [ ]"), "Unchecked acceptance boxes remain");
  assert.ok(issue.includes("2ce5f3f1c3f263d74fd3a5ad47e63ea0316680d4"));
}
if (target.status === "Done") {
  const status = read("STATUS.md");
  assert.ok(status.includes("P0-T018"), "STATUS must record the round");
  assert.ok(status.includes("RustFS"), "STATUS frozen direction must mention RustFS");
}

// Commands evidence invariants: honest intermediate failure kept + green acceptance.
const commands = JSON.parse(read("docs/issues/evidence/P0-T018-commands.json"));
assert.equal(commands.baselineCommit, baselineCommit);
assert.ok(
  commands.runs.some(
    (r) => r.rootExitCode === 1 && r.command.includes("up -d --wait"),
  ),
  "Intermediate port-conflict failure must stay recorded",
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
  "node docs/issues/evidence/P0-T018-audit.mjs",
])
  assert.equal(acceptance.get(command), 0, "Final acceptance not green: " + command);

// Handoff for the next session exists and is preparation-only.
const handoff = read("docs/issues/handoffs/P0-T019-next-session.md");
assert.ok(handoff.includes("只准备，不执行"));
assert.ok(handoff.includes("P0-T019"));

console.log(
  JSON.stringify(
    {
      cwd,
      baselineCommit,
      status: target.status,
      review: target.review,
      changedFiles: changed.size,
      predecessorFilesUnchanged: protectedFiles.length,
      deliveredMigrationsUnchanged: deliveredMigrations.length,
      generatedBindingsUnchanged: generatedBindings.length,
      serverAndWorkerUnchanged: true,
      formalContractsUnchanged: formalContracts.length,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      epicsUnchanged: registry.epics.length,
      composeServices: ["postgres", "rustfs", "meilisearch"],
      pinnedImages: digests,
      nextDependencyCandidate: "P0-T019",
      limits:
        "Local development infrastructure only: 3 services, no Redis/Kafka, no production deployment; Meilisearch/RustFS lack application consumers until Phase 1+; S3 SigV4 write and search write paths unverified; RustFS 1.0.3 console flags ineffective (no web console). P0-EXIT not approved.",
    },
    null,
    2,
  ),
);
