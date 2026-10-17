// Scope/document audit only. Runtime contract checks are separate root commands.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// Fixed predecessor, so this audit remains reproducible after the delivery commit.
const baselineCommit = "287b8f1571b005aec8d229eb095e5d4d5e5b555e";
const baseline = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((issue) => issue.id === "P0-T005");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (GPT-6)");
assert.deepEqual(target.depends_on, ["P0-T004"]);
assert.equal(
  registry.issues.find((issue) => issue.id === "P0-T004").status,
  "Done",
);
assert.deepEqual(registry.gates, baseline.gates);
assert.deepEqual(registry.epics, baseline.epics);
assert.deepEqual(
  registry.issues.filter((i) => i.id !== target.id),
  baseline.issues.filter((i) => i.id !== target.id),
);
if (target.status === "Review")
  assert.equal(target.review, "self_review_pending");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");

const changed = new Set(
  [
    ...git("diff", "--name-only", baselineCommit).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
const allowed = new Set([
  "README.md",
  "STATUS.md",
  "docs/development/toolchain.md",
  "docs/adr/README.md",
  "docs/adr/ADR-001-kdoc-stable-contract.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T005.md",
  "docs/issues/evidence/P0-T005.md",
  "docs/issues/evidence/P0-T005-commands.json",
  "docs/issues/evidence/P0-T005-audit.mjs",
  "docs/issues/evidence/P0-T005-review-fixes.md",
  "docs/issues/evidence/P0-T005-review-fixes-commands.json",
  "docs/issues/handoffs/P0-T005-next-session.md",
  "docs/issues/handoffs/P0-T006-next-session.md",
  "scripts/toolchain.mjs",
  "scripts/toolchain.test.mjs",
  "scripts/kdoc-validator.mjs",
  "scripts/kdoc-validator.test.mjs",
  "packages/kdoc-schema/README.md",
  "packages/kdoc-schema/schema.json",
  "packages/kdoc-schema/fixtures/cases.json",
  "packages/kdoc-schema/fixtures/minimal-document.json",
  "packages/kdoc-schema/fixtures/help-guide.json",
  "packages/kdoc-schema/fixtures/rich-document.json",
  "packages/kdoc-schema/fixtures/invalid-document.json",
  "backend/cmd/kdocvalidate/main.go",
  "backend/internal/kdoc/kdoc.go",
  "backend/internal/kdoc/kdoc_test.go",
]);
for (const file of changed)
  assert(
    allowed.has(file) ||
      /^packages\/kdoc-schema\/fixtures\/cases\/.+\.json$/.test(file),
    `Out of scope: ${file}`,
  );
const schema = JSON.parse(read("packages/kdoc-schema/schema.json"));
assert.equal(schema.properties.schema.const, "kdoc");
assert.equal(schema.properties.version.const, 1);
assert.equal(schema.properties.type.const, "document");
assert.equal(schema.$defs.mark.oneOf.length, 7);
// Cross-engine alignment: the href class spells ECMA-262 whitespace out
// literally (NBSP included) and no longer relies on \s or \u escapes.
const hrefPattern = schema.$defs.link.properties.attrs.properties.href.pattern;
assert.ok(hrefPattern.includes(" "), "href pattern must contain literal NBSP");
assert.ok(!hrefPattern.includes("\\s"), "href pattern must not use \\s");
assert.ok(
  !hrefPattern.includes("\\u"),
  "href pattern must not use \\u escapes",
);

const fixturesDir = "packages/kdoc-schema/fixtures";
const manifest = JSON.parse(read(`${fixturesDir}/cases.json`));
for (const name of [
  "minimal-document.json",
  "help-guide.json",
  "rich-document.json",
  "invalid-document.json",
]) {
  assert.ok(
    manifest.entries.some((entry) => entry.file === name),
    `baseline fixture not registered: ${name}`,
  );
  assert.ok(fs.existsSync(path.resolve(cwd, fixturesDir, name)));
}
const caseFiles = fs
  .readdirSync(path.resolve(cwd, fixturesDir, "cases"))
  .filter((name) => name.endsWith(".json"));
const referenced = new Set(manifest.entries.map((entry) => entry.file));
for (const name of caseFiles)
  assert(
    referenced.has(`cases/${name}`),
    `case file not registered: cases/${name}`,
  );
assert.ok(manifest.entries.length >= 49, "matrix lost entries");
for (const name of [
  "invalid-extra-property-pointer.json",
  "invalid-extra-property-unicode-order.json",
  "invalid-extra-property-numeric-order.json",
])
  assert.ok(
    referenced.has(`cases/${name}`),
    `review regression not registered: ${name}`,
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
const candidates = registry.issues.filter(
  (i) =>
    i.status === "Planned" &&
    i.depends_on.every((id) => id === target.id || done.has(id)),
);
console.log(
  JSON.stringify(
    {
      cwd,
      baselineCommit,
      status: target.status,
      review: target.review,
      changedFiles: changed.size,
      caseFiles: caseFiles.length,
      matrixEntries: manifest.entries.length,
      goFiles: [...changed].filter((f) => f.endsWith(".go")).length,
      localLinks: links,
      markdownFragments: fragments,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      nextDependencyCandidates: candidates.map((i) => i.id),
      limits:
        "Scope, inventory and documentation only; no business, authorization, approval, publication or P0-EXIT approval.",
    },
    null,
    2,
  ),
);
