// Fixed actual starting HEAD; historical evidence and contracts stay byte-identical.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const baseline = "9b509bfaa99cdbf4fe6cecdfb9508c1046d0b27e";
const cwd = process.cwd();
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(file, "utf8");
const original = (file) => execFileSync("git", ["show", baseline + ":" + file], { cwd, encoding: "utf8" });
assert.equal(git("branch", "--show-current"), "codex/phase-2-editor-admin");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
assert.equal(git("rev-parse", "main"), baseline);
assert.equal(git("rev-parse", "origin/main"), baseline);
assert.equal(git("rev-parse", "origin/codex/phase-1-knowledge-core"), baseline);
const before = JSON.parse(original("docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
for (const key of Object.keys(before).filter((k) => !["issues", "scope", "updated_at"].includes(k))) assert.deepEqual(after[key], before[key], key);
const target = after.issues.find((i) => i.id === "P2-T001");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.specification, "execution");
assert.equal(target.owner, "Codex (GPT-6)");
assert.equal(target.review, target.status === "Done" ? "self_review_passed" : target.status === "Review" ? "self_review_pending" : "not_started");
assert.equal(after.issues.length, before.issues.length);
for (const old of before.issues) assert.deepEqual(after.issues.find((i) => i.id === old.id), old.id === target.id ? { ...old, status: target.status, specification: "execution", owner: "Codex (GPT-6)", review: target.review } : old);
for (const id of ["P0-EXIT", "P1-EXIT"]) assert.equal(after.gates.find((g) => g.id === id).status, "Done");
const allowed = new Set([
  "README.md", "STATUS.md", "docs/issues/registry.json",
  "docs/issues/phase-2/README.md", "docs/issues/phase-2/P2-T001.md",
  "pnpm-lock.yaml", "scripts/toolchain.mjs", "scripts/kdoc-tiptap-codegen.mjs", "tools/codegen/manifest.json",
  "docs/issues/evidence/P2-T001-audit.mjs", "docs/issues/evidence/P2-T001.md",
  "docs/issues/evidence/P2-T001-review.md", "docs/issues/evidence/P2-T001-commands.json",
  "docs/issues/handoffs/P2-T002-next-session.md",
]);
const owned = (file) => allowed.has(file) || file.startsWith("packages/kdoc-tiptap/");
const changed = new Set([...git("diff", "--name-only", baseline).split("\n"), ...git("ls-files", "--others", "--exclude-standard").split("\n")].filter(Boolean));
for (const file of changed) assert(owned(file), "Unowned change: " + file);
let protectedFiles = 0;
for (const line of git("ls-tree", "-r", "--format=%(objectname) %(path)", baseline).split("\n")) {
  const hash = line.slice(0, 40), file = line.slice(41);
  if (owned(file)) continue;
  const bytes = fs.readFileSync(file);
  assert.equal(createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex"), hash, "Historical bytes changed: " + file);
  protectedFiles++;
}
// Workspace registration must not change dependencies or lockfile resolutions.
assert.equal(read("pnpm-lock.yaml"), original("pnpm-lock.yaml").replace("\npackages:\n", "\n  packages/kdoc-tiptap: {}\n\npackages:\n"));
const provenance = JSON.parse(original("tools/codegen/manifest.json"));
provenance.inputs["pnpm-lock.yaml"] = createHash("sha256").update(read("pnpm-lock.yaml")).digest("hex");
assert.deepEqual(JSON.parse(read("tools/codegen/manifest.json")), provenance);
// Root dispatch changes only by adding adapter generated-output verification.
assert.equal(read("scripts/toolchain.mjs"), original("scripts/toolchain.mjs").replace('      add("node", [join(root, "scripts/kdoc-migration.mjs")]);', '      add("node", [join(root, "scripts/kdoc-migration.mjs")]);\n      if (existsSync(join(root, "packages/kdoc-tiptap/package.json")))\n        add("node", [join(root, "scripts/kdoc-tiptap-codegen.mjs"), "check"]);'));
assert.equal(JSON.parse(read("backend/migrations/manifest.json")).files.length, 15);
if (target.status !== "In Progress") {
  const ledger = JSON.parse(read("docs/issues/evidence/P2-T001-commands.json"));
  assert.equal(ledger.baseline, baseline);
  for (const command of ["pnpm toolchain:check", "pnpm lint", "pnpm test", "pnpm build", "pnpm validate-contracts", "pnpm codegen:check", "pnpm --dir packages/kdoc-tiptap test"]) assert(ledger.commands.some((c) => c.command === command && c.exitCode === 0), command);
}
git("diff", "--check", baseline);
console.log(JSON.stringify({ cwd, baseline, status: target.status, review: target.review, changedFiles: changed.size, protectedFiles, otherIssuesUnchanged: after.issues.length - 1, gatesUnchanged: after.gates.length, historicalMigrationsPreserved: 15 }));
