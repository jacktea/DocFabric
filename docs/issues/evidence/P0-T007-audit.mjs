// Scope/inventory/document audit only; root contract and runtime checks are separate.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// Fixed predecessor permits rerunning after the delivery commit.
const baselineCommit = "4ed9d78859737fd427b6505909869730db2b5562";
const baseline = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((issue) => issue.id === "P0-T007");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (GPT-6)");
assert.deepEqual(target.depends_on, ["P0-T004"]);
assert.equal(
  registry.issues.find((issue) => issue.id === "P0-T004").status,
  "Done",
);
assert.deepEqual(
  registry.issues.filter((i) => i.id !== target.id),
  baseline.issues.filter((i) => i.id !== target.id),
);
assert.deepEqual(registry.gates, baseline.gates);
assert.deepEqual(registry.epics, baseline.epics);
if (target.status === "Review")
  assert.equal(target.review, "self_review_pending");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");

const allowed = new Set([
  "README.md",
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T007.md",
  "docs/adr/ADR-003-publication-manifest.md",
  "docs/adr/README.md",
  "docs/development/toolchain.md",
  "packages/publication-schema/README.md",
  "packages/publication-schema/schema.json",
  "packages/publication-schema/examples/valid.json",
  "packages/publication-schema/examples/fallback.json",
  "packages/publication-schema/examples/invalid.json",
  "packages/publication-schema/examples/invalid-reference.json",
  "scripts/publication-contract.mjs",
  "scripts/publication-contract.test.mjs",
  "scripts/toolchain.mjs",
  "scripts/toolchain.test.mjs",
  "docs/issues/evidence/P0-T007.md",
  "docs/issues/evidence/P0-T007-commands.json",
  "docs/issues/evidence/P0-T007-audit.mjs",
  "docs/issues/handoffs/P0-T008-next-session.md"
]);
const changed = new Set(
  [
    ...git("diff", "--name-only", baselineCommit).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), `Out of scope: ${file}`);
for (const file of allowed)
  assert(fs.existsSync(path.resolve(cwd, file)), `Missing delivery: ${file}`);

// Protect the complete KDoc/T006 delivery and old evidence byte for byte.
const protectedFiles = git(
  "ls-tree", "-r", "--name-only", baselineCommit,
  "packages/kdoc-schema", "backend",
  "scripts/kdoc-contract.mjs", "scripts/kdoc-contract.test.mjs",
  "scripts/kdoc-validator.mjs", "scripts/kdoc-validator.test.mjs",
  "scripts/kdoc-migration.mjs", "scripts/kdoc-migration.test.mjs",
  "docs/issues/evidence/P0-T004.md", "docs/issues/evidence/P0-T004-commands.json", "docs/issues/evidence/P0-T004-audit.mjs",
  "docs/issues/evidence/P0-T005.md", "docs/issues/evidence/P0-T005-commands.json", "docs/issues/evidence/P0-T005-audit.mjs",
  "docs/issues/evidence/P0-T005-review-fixes.md", "docs/issues/evidence/P0-T005-review-fixes-commands.json",
  "docs/issues/evidence/P0-T006.md", "docs/issues/evidence/P0-T006-commands.json", "docs/issues/evidence/P0-T006-audit.mjs",
  "docs/issues/handoffs/P0-T007-next-session.md",
).split("\n");
for (const file of protectedFiles)
  assert.deepEqual(
    fs.readFileSync(path.resolve(cwd, file)),
    execFileSync("git", ["show", `${baselineCommit}:${file}`], { cwd }),
    `Predecessor changed: ${file}`,
  );
const fixtures = JSON.parse(read("packages/kdoc-schema/fixtures/cases.json"));
assert.equal(fixtures.entries.length, 49);
const migration = JSON.parse(read("packages/kdoc-schema/migration/cases.json"));
assert.equal(migration.entries.length, 23);
assert.equal(new Set(migration.entries.map((e) => e.name)).size, 23);

function anchors(file) {
  const seen = new Map();
  return new Set(
    [...read(file).matchAll(/^#{1,6}\s+(.+)$/gm)].map((match) => {
      const slug = match[1]
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, "")
        .replace(/\s/g, "-");
      const count = seen.get(slug) ?? 0;
      seen.set(slug, count + 1);
      return count ? `${slug}-${count}` : slug;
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
    (i) => i.status === "Planned" && i.depends_on.every((id) => id === target.id || done.has(id)),
  )
  .map((i) => i.id);
assert(candidates.includes("P0-T008"));
assert.equal(registry.issues.find((i) => i.id === "P0-T008").owner, null);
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
      localLinks: links,
      markdownFragments: fragments,
      nextDependencyCandidates: candidates,
      limits:
        "Scope/inventory/documents only; no runtime, business or P0-EXIT approval.",
    },
    null,
    2,
  ),
);
