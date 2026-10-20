// Fixed actual Gate starting HEAD for P1-EXIT. Historical audits remain byte-identical.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "f15025588eab1224cb23ad8a0cd7125bbabaab95";
const cwd = process.cwd();
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const original = (file) =>
  execFileSync("git", ["show", `${baseline}:${file}`], {
    cwd,
    encoding: "utf8",
  });
const read = (file) => fs.readFileSync(path.join(cwd, file), "utf8");

assert.equal(git("branch", "--show-current"), "codex/phase-1-knowledge-core");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
for (const ref of ["main", "origin/main", "codex/p0-t001-workspace"]) {
  assert.equal(
    git("rev-parse", ref),
    "ccd4c73cfead70bde532e6acd03796dc5267a6e3",
    ref,
  );
}

const before = JSON.parse(original("docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
assert.equal(after.schema_version, before.schema_version);
assert.equal(after.state_source, before.state_source);
assert.deepEqual(after.statuses, before.statuses);
assert.deepEqual(after.epics, before.epics);
assert.deepEqual(
  after.issues,
  before.issues,
  "All 94 Issues in registry.json stay unchanged",
);
assert.equal(after.gates.length, before.gates.length);

const gate = after.gates.find((g) => g.id === "P1-EXIT");
const oldGate = before.gates.find((g) => g.id === "P1-EXIT");
assert.equal(gate.owner, "Gemini 4 Argon (High)");
assert(["In Progress", "Review", "Done"].includes(gate.status));
assert.equal(
  gate.review,
  gate.status === "Done"
    ? "self_review_passed"
    : gate.status === "Review"
      ? "self_review_pending"
      : "not_started",
);
for (const key of Object.keys(oldGate)) {
  if (!["owner", "status", "review"].includes(key)) {
    assert.deepEqual(gate[key], oldGate[key], key);
  }
}
for (const g of after.gates.filter((item) => item.id !== "P1-EXIT")) {
  assert.deepEqual(
    g,
    before.gates.find((old) => old.id === g.id),
    g.id,
  );
}

assert.equal(gate.depends_on.length, 12);
for (const id of gate.depends_on) {
  const issue = after.issues.find((i) => i.id === id);
  assert.equal(issue.status, "Done", id);
  assert.equal(issue.review, "self_review_passed", id);
  const issueFile = `docs/issues/${issue.path}`;
  const source = read(issueFile);
  assert(!source.includes("- [ ]"), `Unchecked acceptance box in ${id}`);
  assert(source.includes("## Execution Record"), id);
  for (const match of source.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    const target = match[1];
    if (/^(https?|mailto|file|conversation):/.test(target)) continue;
    const resolved = path.resolve(cwd, path.dirname(issueFile), target);
    assert(
      fs.existsSync(resolved),
      `Missing markdown link target in ${id}: ${target}`,
    );
  }
}

const repairedIssueFiles = new Set([
  "docs/issues/phase-1/P1-T002.md",
  "docs/issues/phase-1/P1-T003.md",
  "docs/issues/phase-1/P1-T007.md",
  "docs/issues/phase-1/P1-T009.md",
]);
for (const file of repairedIssueFiles) {
  let expected = original(file).replaceAll("\n- [ ] ", "\n- [x] ");
  if (file.endsWith("P1-T003.md")) {
    expected = expected.replace(
      "(../adr/ADR-012-collection-structure-membership.md)",
      "(../../adr/ADR-012-collection-structure-membership.md)",
    );
  }
  assert.equal(read(file), expected, `Unexpected edit in ${file}`);
}

const allowed = new Set([
  "README.md",
  "STATUS.md",
  "docs/issues/GATES.md",
  "docs/issues/registry.json",
  "docs/issues/phase-1/README.md",
  ...repairedIssueFiles,
  "docs/issues/evidence/P1-EXIT.md",
  "docs/issues/evidence/P1-EXIT-commands.json",
  "docs/issues/evidence/P1-EXIT-review.md",
  "docs/issues/evidence/P1-EXIT-audit.mjs",
  "docs/issues/handoffs/P2-T001-next-session.md",
]);

const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) {
  assert(allowed.has(file), `Unowned file: ${file}`);
}

let protectedFiles = 0;
for (const line of git(
  "ls-tree",
  "-r",
  "--format=%(objectname) %(path)",
  baseline,
).split("\n")) {
  const hash = line.slice(0, 40);
  const file = line.slice(41);
  if (allowed.has(file)) continue;
  const bytes = fs.readFileSync(path.join(cwd, file));
  const actualHash = createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  assert.equal(actualHash, hash, `Historical bytes changed: ${file}`);
  protectedFiles++;
}

const oldGatesDoc = original("docs/issues/GATES.md");
const newGatesDoc = read("docs/issues/GATES.md");
assert.equal(
  newGatesDoc.slice(0, newGatesDoc.indexOf("## P1-EXIT")),
  oldGatesDoc.slice(0, oldGatesDoc.indexOf("## P1-EXIT")),
  "GATES.md before P1-EXIT must stay byte-identical",
);
assert.equal(
  newGatesDoc.slice(newGatesDoc.indexOf("## P2-EXIT")),
  oldGatesDoc.slice(oldGatesDoc.indexOf("## P2-EXIT")),
  "GATES.md from P2-EXIT onward must stay byte-identical",
);
const p1GateSection = newGatesDoc.slice(
  newGatesDoc.indexOf("## P1-EXIT"),
  newGatesDoc.indexOf("## P2-EXIT"),
);
assert(!p1GateSection.includes("- [ ]"), "P1-EXIT criteria must be checked");

assert.equal(
  JSON.parse(read("backend/migrations/manifest.json")).files.length,
  15,
);
assert.equal(JSON.parse(read("api/fixtures/cases.json")).entries.length, 158);
const protocol = JSON.parse(read("api/fixtures/protocol.json"));
assert.equal(protocol.entries.length, 406);
assert.equal(protocol.sequences.length, 39);

const commands = JSON.parse(read("docs/issues/evidence/P1-EXIT-commands.json"));
assert.equal(commands.baseline, baseline);
assert.equal(commands.cwd, cwd);
for (const command of [
  "node docs/issues/evidence/P1-T012-audit.mjs",
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "pnpm core:integration",
  "PGDATABASE=docfabric_migration_smoke pnpm db:smoke",
  "pnpm db:constraints",
  "pnpm server:smoke",
  "pnpm worker:smoke",
]) {
  assert(
    commands.commands.some((c) => c.command === command && c.exitCode === 0),
    `Missing passing command: ${command}`,
  );
}

for (const file of [...changed].filter((f) => f.endsWith(".md"))) {
  const text = read(file);
  for (const match of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    const target = match[1];
    if (/^(https?|mailto|file|conversation):/.test(target)) continue;
    const resolved = path.resolve(cwd, path.dirname(file), target);
    assert(
      fs.existsSync(resolved),
      `Missing local markdown target in ${file}: ${target}`,
    );
  }
}

if (gate.status === "Done") {
  assert(
    fs.existsSync(path.join(cwd, "docs/issues/evidence/P1-EXIT-review.md")),
  );
}

git("diff", "--check", baseline);
console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: gate.status,
    review: gate.review,
    changedFiles: changed.size,
    protectedFiles,
    repairedIssueFiles: repairedIssueFiles.size,
    issuesUnchanged: after.issues.length,
    otherGatesUnchanged: after.gates.length - 1,
    historicalMigrationsPreserved: 15,
  }),
);
