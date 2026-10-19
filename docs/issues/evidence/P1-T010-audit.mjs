// P1-T010 preflight blocker audit. Does not certify an implementation.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const cwd = process.cwd();
const baseline = "9403c3f79495d4b69306623bdab5d5722e710d7e";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(file, "utf8");
const before = JSON.parse(git("show", `${baseline}:docs/issues/registry.json`));
const after = JSON.parse(read("docs/issues/registry.json"));
assert.equal(git("branch", "--show-current"), "codex/phase-1-knowledge-core");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
for (const ref of ["main", "origin/main", "codex/p0-t001-workspace"])
  assert.equal(
    git("rev-parse", ref),
    "ccd4c73cfead70bde532e6acd03796dc5267a6e3",
  );
assert.deepEqual(after.epics, before.epics);
assert.deepEqual(after.gates, before.gates);
assert.deepEqual(after.statuses, before.statuses);
assert.equal(after.issues.length, before.issues.length);
for (const old of before.issues) {
  const current = after.issues.find((issue) => issue.id === old.id);
  if (old.id !== "P1-T010") {
    assert.deepEqual(current, old);
    continue;
  }
  assert.deepEqual(current, {
    ...old,
    status: "Blocked",
    owner: "Codex (GPT-6)",
  });
}
for (const id of ["P0-EXIT", "P1-T001"])
  assert.equal(
    [...after.issues, ...after.gates].find((item) => item.id === id).status,
    "Done",
  );
const allowed = new Set([
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/phase-1/P1-T010.md",
  "docs/issues/evidence/P1-T010-permission-decision.md",
  "docs/issues/evidence/P1-T010-commands.json",
  "docs/issues/evidence/P1-T010-audit.mjs",
]);
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), `Unowned file: ${file}`);
let protectedFiles = 0;
for (const file of git("ls-tree", "-r", "--name-only", baseline).split("\n")) {
  if (allowed.has(file)) continue;
  const bytes = fs.readFileSync(file);
  const actual = createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  assert.equal(actual, git("rev-parse", `${baseline}:${file}`), file);
  protectedFiles++;
}
git("diff", "--check", baseline);
console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: "Blocked",
    implementationVerified: false,
    changedFiles: changed.size,
    protectedFiles,
    otherIssuesUnchanged: after.issues.length - 1,
    gatesUnchanged: after.gates.length,
  }),
);
