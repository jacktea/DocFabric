// Fixed actual T009 baseline. Offline scope/integrity evidence, never business/Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "26a3368b1429db87e1227c3e5c69f50728eab23f";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const baseline = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T009");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (GPT-6)");
assert.deepEqual(target.depends_on, ["P0-T003", "P0-T004"]);
for (const id of target.depends_on)
  assert.equal(registry.issues.find((i) => i.id === id).status, "Done");
assert.deepEqual(
  registry.issues.filter((i) => i.id !== target.id),
  baseline.issues.filter((i) => i.id !== target.id),
);
assert.deepEqual(registry.gates, baseline.gates);
assert.deepEqual(registry.epics, baseline.epics);
if (target.status === "Review")
  assert.equal(target.review, "self_review_pending");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
assert.notEqual(registry.gates.find((i) => i.id === "P0-EXIT").status, "Done");

const allowed = new Set([
  "README.md",
  "STATUS.md",
  "api/README.md",
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "package.json",
  "pnpm-lock.yaml",
  "scripts/toolchain.mjs",
  "scripts/toolchain.test.mjs",
  "scripts/openapi-contract.mjs",
  "scripts/openapi-contract.test.mjs",
  "docs/development/toolchain.md",
  "docs/adr/README.md",
  "docs/adr/ADR-008-openapi-first.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T009.md",
  "docs/issues/evidence/P0-T009.md",
  "docs/issues/evidence/P0-T009-commands.json",
  "docs/issues/evidence/P0-T009-audit.mjs",
  "docs/issues/handoffs/P0-T010-next-session.md",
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

// Protect every previous KDoc/migration/Publication byte, real asset, validator,
// matrix CLI and historical evidence/handoff; only current toolchain/ADR docs vary.
const protectedFiles = git(
  "ls-tree",
  "-r",
  "--name-only",
  baselineCommit,
  "packages/kdoc-schema",
  "packages/publication-schema",
  "backend",
  "scripts",
  "docs/adr",
  "docs/issues/evidence",
  "docs/issues/handoffs",
  "tsconfig.json",
  ".node-version",
  ".go-version",
  "go.work",
  "go.work.sum",
  "pnpm-workspace.yaml",
)
  .split("\n")
  .filter((f) => f && !allowed.has(f));
for (const file of protectedFiles)
  assert.deepEqual(
    fs.readFileSync(path.resolve(cwd, file)),
    execFileSync("git", ["show", `${baselineCommit}:${file}`], { cwd }),
    "Predecessor bytes changed: " + file,
  );
const oldPackage = JSON.parse(git("show", `${baselineCommit}:package.json`));
const newPackage = JSON.parse(read("package.json"));
assert.deepEqual(newPackage, {
  ...oldPackage,
  devDependencies: {
    "@apidevtools/swagger-parser": "13.1.0",
    ...oldPackage.devDependencies,
  },
});
assert.equal(
  JSON.parse(read("packages/kdoc-schema/fixtures/cases.json")).entries.length,
  49,
);
assert.equal(
  JSON.parse(read("packages/kdoc-schema/migration/cases.json")).entries.length,
  23,
);
const fixtures = JSON.parse(read("api/fixtures/cases.json"));
assert.equal(fixtures.entries.length, 56);
assert.equal(fixtures.entries.filter((e) => e.expect === "invalid").length, 24);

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
for (const file of [...changed].filter((f) => f.endsWith(".md"))) {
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
}
const states = new Map(
  [...registry.issues, ...registry.gates].map((i) => [i.id, i.status]),
);
states.set("P0-T009", "Done"); // prospective until reviewed; never changes registry.
const candidates = registry.issues
  .filter(
    (i) =>
      i.phase === 0 &&
      i.status === "Planned" &&
      i.depends_on.every((id) => states.get(id) === "Done"),
  )
  .map((i) => i.id);
assert.deepEqual(candidates, ["P0-T010", "P0-T016", "P0-T017"]);
const next = registry.issues.find((i) => i.id === "P0-T010");
assert.equal(next.owner, null);
assert.equal(next.review, "not_started");
assert.match(
  read("docs/issues/handoffs/P0-T010-next-session.md"),
  /只准备，不执行/,
);
if (target.status === "Done") {
  assert.match(read("STATUS.md"), /P0-T009 Done/);
  assert(
    !/\[ \]/.test(read("docs/issues/phase-0/P0-T009.md")),
    "Unchecked T009 acceptance",
  );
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
      validatorCases: 49,
      migrationCases: 23,
      apiOperations: 15,
      apiCases: fixtures.entries.length,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      epicsUnchanged: registry.epics.length,
      localLinks: links,
      markdownFragments: fragments,
      nextDependencyCandidates: candidates,
      recommendedNext: "P0-T010",
      limits:
        "Scope/bytes/offline contract only; no runtime ACL, concurrency, approval, publication or P0-EXIT approval.",
    },
    null,
    2,
  ),
);
