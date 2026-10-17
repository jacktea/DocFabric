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
const baselineCommit = "da62d8fe2d39cfdee70df3d94370d6ce5c9fc14b";
const baseline = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((issue) => issue.id === "P0-T004");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (GPT-6)");
assert.deepEqual(target.depends_on, ["P0-T003"]);
assert.equal(
  registry.issues.find((issue) => issue.id === "P0-T003").status,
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
  "package.json",
  "pnpm-lock.yaml",
  "scripts/toolchain.mjs",
  "scripts/toolchain.test.mjs",
  "scripts/kdoc-contract.mjs",
  "scripts/kdoc-contract.test.mjs",
  "packages/kdoc-schema/README.md",
  "packages/kdoc-schema/schema.json",
  "packages/kdoc-schema/examples/valid.json",
  "packages/kdoc-schema/examples/invalid.json",
  "docs/development/toolchain.md",
  "docs/adr/README.md",
  "docs/adr/ADR-001-kdoc-stable-contract.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T004.md",
  "docs/issues/evidence/P0-T004.md",
  "docs/issues/evidence/P0-T004-commands.json",
  "docs/issues/evidence/P0-T004-audit.mjs",
  "docs/issues/handoffs/P0-T005-next-session.md",
]);
for (const file of changed) assert(allowed.has(file), `Out of scope: ${file}`);
const schema = JSON.parse(read("packages/kdoc-schema/schema.json"));
const planned = read("docs/plans/PHASE-0.md")
  .split("### P0-T004 定义 KDoc V1 JSON Schema")[1]
  .split("```text\n")[1]
  .split("```")[0]
  .trim()
  .split(/\s+/);
const nodeTypes = new Set([schema.properties.type.const]);
for (const definition of Object.values(schema.$defs)) {
  const kind = definition.properties?.type?.const;
  if (
    kind &&
    ![
      "bold",
      "italic",
      "underline",
      "strike",
      "code",
      "highlight",
      "link",
    ].includes(kind)
  )
    nodeTypes.add(kind);
}
assert.deepEqual([...nodeTypes].sort(), planned.sort());
assert.equal(schema.$defs.mark.oneOf.length, 7);
assert.equal(schema.properties.schema.const, "kdoc");
assert.equal(schema.properties.version.const, 1);
assert.equal(schema.additionalProperties, false);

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
      nodes: nodeTypes.size,
      marks: 7,
      localLinks: links,
      markdownFragments: fragments,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      nextDependencyCandidates: candidates.map((i) => i.id),
      limits:
        "Scope, inventory and documentation only; no business, authorization, cross-language, UI or P0-EXIT approval.",
    },
    null,
    2,
  ),
);
