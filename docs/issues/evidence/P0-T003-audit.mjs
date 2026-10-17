// Documentation audit only; no assertion here proves runtime business behavior.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const baselineCommit = "74f7aeced2d85cfab6eaa5e71b1d54434b2ff355";
const baseline = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((issue) => issue.id === "P0-T003");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (GPT-6)");
assert.deepEqual(target.depends_on, ["P0-T002"]);
assert.match(registry.scope, /P0-T001, P0-T002, and P0-T003/);
for (const id of ["P0-T001", "P0-T002"]) {
  const issue = registry.issues.find((entry) => entry.id === id);
  assert.equal(issue.status, "Done");
  assert.equal(issue.review, "self_review_passed");
}
assert.deepEqual(registry.gates, baseline.gates);
assert.deepEqual(registry.epics, baseline.epics);
assert.deepEqual(
  registry.issues.filter((issue) => issue.id !== target.id),
  baseline.issues.filter((issue) => issue.id !== target.id),
);
if (target.status === "Review")
  assert.equal(target.review, "self_review_pending");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");

const adrFiles = fs
  .readdirSync("docs/adr")
  .filter((file) => /^ADR-\d{3}-.+\.md$/.test(file))
  .sort();
assert.equal(adrFiles.length, 8);
for (const [index, file] of adrFiles.entries()) {
  assert(file.startsWith(`ADR-${String(index + 1).padStart(3, "0")}-`));
  const content = read(`docs/adr/${file}`);
  assert.match(content, /- Status: Accepted/);
  for (const heading of [
    "Context",
    "Decision",
    "Consequences",
    "Alternatives",
    "Follow-ups",
  ]) {
    const section = content.split(`## ${heading}\n`)[1]?.split("\n## ")[0];
    assert(
      section && section.trim().length > 30,
      `${file}: missing/empty ${heading}`,
    );
  }
  assert(read("docs/adr/README.md").includes(`](${file})`));
}
const mapping = read("docs/adr/README.md")
  .split("## Ten Frozen Rules → ADR")[1]
  .split("## Contract Availability")[0];
assert.deepEqual(
  [...mapping.matchAll(/^\| (\d+) /gm)].map((match) => Number(match[1])),
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
);

const changed = new Set(
  [
    ...git("diff", "--name-only", baselineCommit).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
const allowed =
  /^(README\.md|STATUS\.md|docs\/adr\/[^/]+\.md|docs\/issues\/(registry\.json|phase-0\/P0-T003\.md|evidence\/P0-T003[^/]*|handoffs\/P0-T004-next-session\.md))$/;
for (const file of changed) assert(allowed.test(file), `Out of scope: ${file}`);

// Match GitHub-style heading slugs for this repository's Markdown headings.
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
let links = 0;
let fragments = 0;
for (const file of [...changed].filter((file) => file.endsWith(".md"))) {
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
git("diff", "--check");
const candidates = registry.issues.filter(
  (issue) =>
    issue.status === "Planned" &&
    issue.depends_on.every(
      (id) =>
        id === target.id ||
        registry.issues.some(
          (dependency) => dependency.id === id && dependency.status === "Done",
        ),
    ),
);
console.log(
  JSON.stringify(
    {
      cwd,
      status: target.status,
      review: target.review,
      adr: adrFiles.length,
      frozenRuleMappings: 10,
      changedFiles: changed.size,
      localLinks: links,
      markdownFragments: fragments,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      nextDependencyCandidates: candidates.map((issue) => issue.id),
      limits:
        "Structural documentation/scope/link audit only; semantic self-review and runtime verification are separate.",
    },
    null,
    2,
  ),
);
