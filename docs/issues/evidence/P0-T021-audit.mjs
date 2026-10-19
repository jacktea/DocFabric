// Fixed actual T021 baseline; integrity evidence, never Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { plan } from "../../../scripts/toolchain.mjs";

const cwd = process.cwd();
const baselineCommit = "e72f43fd728ba02f6e9e172bf841b5d4ce834cd4";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (p) => fs.readFileSync(path.join(cwd, p), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T021");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert.equal(target.owner, "Codex (GPT-6)");
assert.deepEqual(target.depends_on, ["P0-T020"]);
assert(["In Progress", "Review", "Done"].includes(target.status));
for (const id of target.depends_on)
  assert.equal(registry.issues.find((i) => i.id === id).status, "Done");
assert.deepEqual(
  registry.issues.filter((i) => i.id !== target.id),
  before.issues.filter((i) => i.id !== target.id),
);
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at", "scope"].includes(k),
))
  assert.deepEqual(registry[key], before[key], key);
assert(registry.scope.includes("P0-T021"));
assert(registry.scope.includes("P0-EXIT not approved"));
assert.equal(registry.gates.find((i) => i.id === "P0-EXIT").status, "Planned");
if (target.status === "Review")
  assert.equal(target.review, "self_review_pending");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");

const allowed = new Set([
  "scripts/contract-compatibility.test.mjs",
  "docs/development/toolchain.md",
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T021.md",
  "docs/issues/evidence/P0-T021.md",
  "docs/issues/evidence/P0-T021-commands.json",
  "docs/issues/evidence/P0-T021-audit.mjs",
  "docs/issues/handoffs/P0-EXIT-next-session.md",
]);
const changed = new Set(
  [
    ...git("diff", "--name-only", baselineCommit).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), "Out of scope: " + file);
for (const file of allowed)
  assert(fs.existsSync(path.join(cwd, file)), "Missing delivery: " + file);
let protectedFiles = 0;
for (const line of git("ls-tree", "-r", baselineCommit).split("\n")) {
  const [metadata, file] = line.split("\t");
  if (allowed.has(file)) continue;
  const bytes = fs.readFileSync(path.join(cwd, file));
  const hash = createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  assert.equal(
    hash,
    metadata.split(" ")[2],
    "Predecessor bytes changed: " + file,
  );
  protectedFiles++;
}
const testFile = "scripts/contract-compatibility.test.mjs";
assert(
  plan(cwd, "test").steps.some(
    (s) => s.cmd === "node" && s.args.includes(path.join(cwd, testFile)),
  ),
  "Root test must discover cross-contract tests",
);
assert(read(".github/workflows/ci.yml").includes("pnpm test"));
assert(
  read("docs/development/toolchain.md").includes("## 跨端兼容验证（P0-T021）"),
);
const commands = JSON.parse(read("docs/issues/evidence/P0-T021-commands.json"));
assert.equal(commands.baselineCommit, baselineCommit);
assert.equal(commands.remoteCiExecuted, false);
const required = [
  "pnpm install --frozen-lockfile",
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "pnpm db:smoke",
  "pnpm db:constraints",
  "pnpm server:smoke",
  "pnpm worker:smoke",
];
for (const command of required)
  assert.equal(
    commands.finalAcceptance.find((r) => r.command === command)?.rootExitCode,
    0,
    "Final acceptance missing/failed: " + command,
  );
assert(
  commands.runs.some(
    (r) =>
      r.command === "node docs/issues/evidence/P0-T020-audit.mjs" &&
      r.rootExitCode === 0,
  ),
);
if (target.status === "Done") {
  assert(!read("docs/issues/phase-0/P0-T021.md").includes("- [ ]"));
  assert(read("STATUS.md").includes("P0-T021"));
  assert(read("docs/issues/evidence/P0-T021.md").includes("自审"));
}
assert(
  read("docs/issues/handoffs/P0-EXIT-next-session.md").includes(
    "只准备，不执行",
  ),
);
console.log(
  JSON.stringify(
    {
      cwd,
      baselineCommit,
      status: target.status,
      review: target.review,
      changedFiles: changed.size,
      predecessorFilesUnchanged: protectedFiles,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      epicsUnchanged: registry.epics.length,
      remoteCiExecuted: false,
      gateApproved: false,
      limits:
        "Fixture compatibility and local runtime evidence only; no business authorization, save concurrency, approval, search isolation or publication atomicity proof.",
    },
    null,
    2,
  ),
);
