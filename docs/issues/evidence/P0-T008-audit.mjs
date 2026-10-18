// Fixed T008 scope/contract/evidence audit; no business or Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "a6c51527484f1f561491376ffc97a6626db43f0f";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const baseline = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T008");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (GPT-6)");
assert.deepEqual(target.depends_on, ["P0-T005", "P0-T007"]);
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
  "docs/development/toolchain.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T008.md",
  "packages/publication-schema/README.md",
  "scripts/toolchain.mjs",
  "scripts/toolchain.test.mjs",
  "scripts/publication-fixture.mjs",
  "scripts/publication-fixture.test.mjs",
  "packages/publication-schema/fixtures/cases.json",
  "packages/publication-schema/fixtures/airplm/README.md",
  "packages/publication-schema/fixtures/airplm/normal.json",
  "packages/publication-schema/fixtures/airplm/hide.json",
  "packages/publication-schema/fixtures/airplm/fallback.json",
  "packages/publication-schema/fixtures/airplm/normal-expected.json",
  "packages/publication-schema/fixtures/airplm/hide-expected.json",
  "packages/publication-schema/fixtures/airplm/fallback-expected.json",
  "packages/publication-schema/fixtures/airplm/assets/airplm-users-v2.svg",
  "packages/publication-schema/fixtures/airplm/api/airplm-users-r9.txt",
  "docs/issues/evidence/P0-T008.md",
  "docs/issues/evidence/P0-T008-commands.json",
  "docs/issues/evidence/P0-T008-audit.mjs",
  "docs/issues/handoffs/P0-T009-next-session.md",
]);
const changed = new Set(
  [
    ...git("diff", "--name-only", baselineCommit).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const f of changed) assert(allowed.has(f), "Out of scope: " + f);
for (const f of allowed)
  assert(fs.existsSync(path.resolve(cwd, f)), "Missing delivery: " + f);

// Include T005 corrected evidence and T007 contract/code/examples, not just early conclusions.
const protectedFiles = git(
  "ls-tree",
  "-r",
  "--name-only",
  baselineCommit,
  "packages/kdoc-schema",
  "backend",
  "scripts",
  "docs/adr",
  "packages/publication-schema/schema.json",
  "packages/publication-schema/examples",
  "docs/issues/evidence",
  "docs/issues/handoffs",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  ".node-version",
  ".go-version",
  "go.work",
  "go.work.sum",
)
  .split("\n")
  .filter((f) => f && !allowed.has(f));
for (const file of protectedFiles)
  assert.deepEqual(
    fs.readFileSync(path.resolve(cwd, file)),
    execFileSync("git", ["show", `${baselineCommit}:${file}`], { cwd }),
    "Predecessor changed: " + file,
  );
assert.equal(
  JSON.parse(read("packages/kdoc-schema/fixtures/cases.json")).entries.length,
  49,
);
assert.equal(
  JSON.parse(read("packages/kdoc-schema/migration/cases.json")).entries.length,
  23,
);

function anchors(file) {
  const seen = new Map();
  return new Set(
    [...read(file).matchAll(/^#{1,6}\s+(.+)$/gm)].map((match) => {
      const slug = match[1]
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, "")
        .replace(/\s/g, "-");
      const n = seen.get(slug) ?? 0;
      seen.set(slug, n + 1);
      return n ? `${slug}-${n}` : slug;
    }),
  );
}
let links = 0,
  fragments = 0;
for (const file of [...changed].filter((f) => f.endsWith(".md"))) {
  for (const match of read(file).matchAll(/(?<!!)\[[^\]]+\]\(([^)]+)\)/g)) {
    const href = match[1];
    if (/^[a-z]+:/i.test(href)) continue;
    const [relative, fragment] = href.split("#");
    const resolved = path.resolve(
      path.dirname(path.resolve(cwd, file)),
      decodeURIComponent(relative || path.basename(file)),
    );
    assert(fs.existsSync(resolved), `${file}: missing ${href}`);
    links++;
    if (fragment && resolved.endsWith(".md")) {
      assert(
        anchors(resolved).has(decodeURIComponent(fragment)),
        `${file}: missing anchor ${href}`,
      );
      fragments++;
    }
  }
}
git("diff", "--check", baselineCommit);
const done = new Set(
  [...registry.issues, ...registry.gates]
    .filter((i) => i.status === "Done")
    .map((i) => i.id),
);
const candidates = registry.issues
  .filter(
    (i) =>
      i.status === "Planned" &&
      i.depends_on.every((id) => id === target.id || done.has(id)),
  )
  .map((i) => i.id);
assert.deepEqual(candidates, ["P0-T009", "P0-T016", "P0-T017"]);
for (const id of candidates)
  assert.equal(registry.issues.find((i) => i.id === id).owner, null);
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
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      epicsUnchanged: registry.epics.length,
      localLinks: links,
      markdownFragments: fragments,
      nextDependencyCandidates: candidates,
      recommendedNext: "P0-T009",
      limits:
        "Scope/inventory/documents only; no runtime, business or P0-EXIT approval.",
    },
    null,
    2,
  ),
);
