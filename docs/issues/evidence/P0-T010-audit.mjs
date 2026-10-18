// Fixed actual T010 baseline; offline scope/integrity evidence, never a Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "99ce1c311888bae1c9da0497c192e62dbac9b2fb";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T010");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (GPT-6)");
assert.deepEqual(target.depends_on, ["P0-T009"]);
assert.equal(registry.issues.find((i) => i.id === "P0-T009").status, "Done");
assert.deepEqual(
  registry.issues.filter((i) => i.id !== target.id),
  before.issues.filter((i) => i.id !== target.id),
);
assert.deepEqual(registry.gates, before.gates);
assert.deepEqual(registry.epics, before.epics);
if (target.status === "Review")
  assert.equal(target.review, "self_review_pending");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
assert.notEqual(registry.gates.find((i) => i.id === "P0-EXIT").status, "Done");

const allowed = new Set([
  "README.md",
  "STATUS.md",
  "api/README.md",
  "api/PROTOCOL.md",
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "scripts/openapi-contract.mjs",
  "scripts/openapi-contract.test.mjs",
  "scripts/api-protocol.mjs",
  "scripts/api-protocol.test.mjs",
  "docs/development/toolchain.md",
  "docs/adr/README.md",
  "docs/adr/ADR-006-optimistic-editing.md",
  "docs/adr/ADR-008-openapi-first.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T010.md",
  "docs/issues/evidence/P0-T010.md",
  "docs/issues/evidence/P0-T010-commands.json",
  "docs/issues/evidence/P0-T010-audit.mjs",
  "docs/issues/handoffs/P0-T011-next-session.md",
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
// In particular package/lockfile, all KDoc/Go/migration/Publication/resource bytes,
// T003/004 independent-review evidence and every historical audit remain exact.
assert.equal(
  JSON.parse(read("packages/kdoc-schema/fixtures/cases.json")).entries.length,
  49,
);
assert.equal(
  JSON.parse(read("packages/kdoc-schema/migration/cases.json")).entries.length,
  23,
);
const originalCases = JSON.parse(
  git("show", `${baselineCommit}:api/fixtures/cases.json`),
);
const cases = JSON.parse(read("api/fixtures/cases.json"));
assert.deepEqual(
  cases.entries.map((e) => [
    e.id,
    e.operationId,
    e.direction,
    e.status,
    e.expect,
  ]),
  originalCases.entries.map((e) => [
    e.id,
    e.operationId,
    e.direction,
    e.status,
    e.expect,
  ]),
);
assert.equal(cases.entries.length, 56);
const protocol = JSON.parse(read("api/fixtures/protocol.json"));
assert.equal(protocol.entries.length, 140);
assert.equal(protocol.sequences.length, 22);
const commands = JSON.parse(read("docs/issues/evidence/P0-T010-commands.json"));
if (["Review", "Done"].includes(target.status))
  for (const cmd of [
    "pnpm toolchain:check",
    "pnpm lint",
    "pnpm test",
    "pnpm build",
    "pnpm validate-contracts",
  ])
    assert(
      commands.runs.some(
        (run) =>
          run.command === cmd && run.cwd === cwd && run.rootExitCode === 0,
      ),
      "Missing current root evidence: " + cmd,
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
states.set("P0-T010", "Done");
const candidates = registry.issues
  .filter(
    (i) =>
      i.phase === 0 &&
      i.status === "Planned" &&
      i.depends_on.every((id) => states.get(id) === "Done"),
  )
  .map((i) => i.id);
assert.deepEqual(candidates, ["P0-T011", "P0-T012", "P0-T016", "P0-T017"]);
for (const id of candidates) {
  const i = registry.issues.find((i) => i.id === id);
  assert.equal(i.owner, null);
  assert.equal(i.review, "not_started");
}
assert.match(
  read("docs/issues/handoffs/P0-T011-next-session.md"),
  /只准备，不执行/,
);
if (target.status === "Done") {
  assert.match(read("STATUS.md"), /P0-T010 Done/);
  assert(!/\[ \]/.test(read("docs/issues/phase-0/P0-T010.md")));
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
      protocolCases: protocol.entries.length,
      protocolSequences: protocol.sequences.length,
      localLinks: links,
      markdownFragments: fragments,
      nextDependencyCandidates: candidates,
      recommendedNext: "P0-T011",
      limits:
        "Offline scope/bytes/protocol only; no service, runtime ACL/transactions/durable replay/UI/codegen or Gate approval.",
    },
    null,
    2,
  ),
);
