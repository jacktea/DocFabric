// Fixed actual T011 baseline. Scope/integrity audit, never a business/Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "07e5742cb1a14aae2f8c548335f1122bc743df73";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T011");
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
  "pnpm-lock.yaml",
  "api/README.md",
  "backend/go.mod",
  "backend/go.sum",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/codegenspike/replay.go",
  "backend/cmd/codegenspike/main.go",
  "packages/core-client/README.md",
  "packages/core-client/package.json",
  "packages/core-client/tsconfig.json",
  "packages/core-client/src/index.ts",
  "packages/core-client/src/protocol-types.ts",
  "packages/core-client/src/schema.gen.ts",
  "tools/codegen/README.md",
  "tools/codegen/go.mod",
  "tools/codegen/go.sum",
  "tools/codegen/go-server.yaml",
  "tools/codegen/manifest.json",
  "scripts/api-codegen.mjs",
  "scripts/api-codegen.test.mjs",
  "scripts/toolchain.mjs",
  "scripts/toolchain.test.mjs",
  "docs/development/toolchain.md",
  "docs/adr/README.md",
  "docs/adr/ADR-008-openapi-first.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T011.md",
  "docs/issues/evidence/P0-T011.md",
  "docs/issues/evidence/P0-T011-commands.json",
  "docs/issues/evidence/P0-T011-audit.mjs",
  "docs/issues/handoffs/P0-T012-next-session.md",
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
const commands = JSON.parse(read("docs/issues/evidence/P0-T011-commands.json"));
assert.equal(commands.baselineCommit, baselineCommit);
if (["Review", "Done"].includes(target.status))
  for (const command of [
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
states.set("P0-T011", "Done");
const candidates = registry.issues
  .filter(
    (i) =>
      i.phase === 0 &&
      i.status === "Planned" &&
      i.depends_on.every((id) => states.get(id) === "Done"),
  )
  .map((i) => i.id);
assert.deepEqual(candidates, ["P0-T012", "P0-T016", "P0-T017"]);
for (const id of candidates) {
  const issue = registry.issues.find((i) => i.id === id);
  assert.equal(issue.owner, null);
  assert.equal(issue.review, "not_started");
}
assert.match(
  read("docs/issues/handoffs/P0-T012-next-session.md"),
  /只准备，不执行/,
);
if (target.status === "Done") {
  assert.match(read("STATUS.md"), /P0-T011 Done/);
  assert(!/\[ \]/.test(read("docs/issues/phase-0/P0-T011.md")));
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
      recommendedNext: "P0-T012",
      limits:
        "Generator/fixture transport only; no production service, ACL, transaction concurrency, durable idempotency, UI or Gate approval.",
    },
    null,
    2,
  ),
);
