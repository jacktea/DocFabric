// Fixed actual T012 baseline. Scope/integrity audit, never a business/Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "e41e5b7f803834efde7c4ed6a243e891f772e378";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T012");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (GPT-6)");
assert.deepEqual(target.depends_on, ["P0-T010"]);
assert.equal(registry.issues.find((i) => i.id === "P0-T010").status, "Done");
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
  "package.json",
  "packages/publication-schema/examples/fallback.json",
  "scripts/toolchain.mjs",
  "scripts/publication-contract.mjs",
  "scripts/publication-contract.test.mjs",
  "scripts/api-protocol.mjs",
  "scripts/api-protocol.test.mjs",
  "scripts/db-migrate.mjs",
  "scripts/db-migrate.test.mjs",
  "scripts/db-smoke.mjs",
  "backend/migrations/0001_core.sql",
  "backend/migrations/0002_role_relations.sql",
  "backend/migrations/manifest.json",
  "backend/migrations/README.md",
  "tools/codegen/manifest.json",
  "docs/development/toolchain.md",
  "docs/adr/README.md",
  "docs/adr/ADR-002-modular-monolith.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T006.md",
  "docs/issues/phase-0/P0-T007.md",
  "docs/issues/phase-0/P0-T008.md",
  "docs/issues/phase-0/P0-T009.md",
  "docs/issues/phase-0/P0-T010.md",
  "docs/issues/phase-0/P0-T011.md",
  "docs/issues/phase-0/P0-T012.md",
  "docs/issues/evidence/P0-T006.md",
  "docs/issues/evidence/P0-T007.md",
  "docs/issues/evidence/P0-T008.md",
  "docs/issues/evidence/P0-T009.md",
  "docs/issues/evidence/P0-T010.md",
  "docs/issues/evidence/P0-T011.md",
  "docs/issues/evidence/P0-T012.md",
  "docs/issues/evidence/P0-T012-commands.json",
  "docs/issues/evidence/P0-T012-audit.mjs",
  "docs/issues/handoffs/P0-T013-next-session.md",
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
// Includes every historical Issue/evidence/commands/audit, all original KDoc,
// Publication/AirPLM resources, API 0.2.0 and the two original API matrices.
for (const [file, count] of [
  ["packages/kdoc-schema/fixtures/cases.json", 49],
  ["packages/kdoc-schema/migration/cases.json", 23],
  ["api/fixtures/cases.json", 56],
])
  assert.equal(JSON.parse(read(file)).entries.length, count);
const protocol = JSON.parse(read("api/fixtures/protocol.json"));
assert.equal(protocol.entries.length, 140);
assert.equal(protocol.sequences.length, 22);
assert.equal(
  JSON.parse(read("tools/codegen/manifest.json")).inputVersion,
  "0.2.0",
);
assert.match(read("tsconfig.json"), /"checkJs": true/);
assert.match(read("tsconfig.json"), /"noEmit": true/);
const commands = JSON.parse(read("docs/issues/evidence/P0-T012-commands.json"));
assert.equal(commands.baselineCommit, baselineCommit);
if (["Review", "Done"].includes(target.status))
  for (const command of [
    "pnpm db:smoke",
    "pnpm toolchain:check",
    "pnpm lint",
    "pnpm test",
    "pnpm build",
    "pnpm validate-contracts",
    "pnpm codegen:check",
  ])
    assert(
      commands.runs.some(
        (run) =>
          run.command === command && run.cwd === cwd && run.rootExitCode === 0,
      ),
      "Missing current root evidence: " + command,
    );

const priorManifest = JSON.parse(
  git("show", baselineCommit + ":tools/codegen/manifest.json"),
);
const currentManifest = JSON.parse(read("tools/codegen/manifest.json"));
assert.equal(
  currentManifest.inputs["package.json"],
  execFileSync("shasum", ["-a", "256", "package.json"], {
    encoding: "utf8",
  }).split(" ")[0],
);
currentManifest.inputs["package.json"] = priorManifest.inputs["package.json"];
assert.deepEqual(
  currentManifest,
  priorManifest,
  "Codegen change beyond root package digest",
);
assert.equal(
  JSON.parse(read("backend/migrations/manifest.json")).files.length,
  2,
);
let links = 0,
  fragments = 0;
const anchors = (text) =>
  new Set(
    [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) =>
      m[1]
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_\-\s]/gu, "")
        .replace(/\s/g, "-"),
    ),
  );
for (const file of [...changed].filter((f) => f.endsWith(".md")))
  for (const match of read(file).matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const href = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue;
    const [name, fragment] = href.split("#");
    const targetPath = name
      ? path.resolve(
          path.dirname(path.resolve(cwd, file)),
          decodeURIComponent(name),
        )
      : path.resolve(cwd, file);
    assert(fs.existsSync(targetPath), `${file}: broken link ${href}`);
    links++;
    if (fragment && targetPath.endsWith(".md")) {
      assert(
        anchors(fs.readFileSync(targetPath, "utf8")).has(
          decodeURIComponent(fragment),
        ),
        `${file}: missing fragment ${href}`,
      );
      fragments++;
    }
  }
const states = new Map(
  [...registry.issues, ...registry.gates].map((i) => [i.id, i.status]),
);
states.set("P0-T012", "Done");
const candidates = registry.issues
  .filter(
    (i) =>
      i.phase === 0 &&
      i.status === "Planned" &&
      i.depends_on.every((id) => states.get(id) === "Done"),
  )
  .map((i) => i.id);
assert.deepEqual(candidates, ["P0-T013", "P0-T016", "P0-T017", "P0-T018"]);
for (const id of candidates) {
  const issue = registry.issues.find((i) => i.id === id);
  assert.equal(issue.owner, null);
  assert.equal(issue.review, "not_started");
}
assert.match(
  read("docs/issues/handoffs/P0-T013-next-session.md"),
  /只准备，不执行/,
);
if (target.status === "Done") {
  assert.match(read("STATUS.md"), /P0-T012 Done/);
  assert(!/\[ \]/.test(read("docs/issues/phase-0/P0-T012.md")));
}
console.log(
  JSON.stringify(
    {
      cwd,
      baselineCommit,
      status: target.status,
      review: target.review,
      changedFiles: changed.size,
      predecessorFilesUnchanged: protectedFiles.length,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      epicsUnchanged: registry.epics.length,
      validatorCases: 49,
      migrationCases: 23,
      apiOperations: 15,
      apiCases: 56,
      protocolCases: 140,
      protocolSequences: 22,
      transportExchanges: 158,
      localLinks: links,
      markdownFragments: fragments,
      nextDependencyCandidates: candidates,
      recommendedNext: "P0-T013",
      limits:
        "Real PostgreSQL storage/migration only; T013 immutability/monotonic guards, service ACL/archive/concurrency/idempotency/publication and Gate approval remain outstanding.",
    },
    null,
    2,
  ),
);
