// Fixed actual Gate re-judgment HEAD for P2-EXIT (S1-S4 remediation applied).
// Historical evidence, the first-round P2-EXIT judgement and the remediation
// ledger stay byte-identical; only the Gate documents below may change.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "20a26320731267ca86ca78e02d0e8b6721133c71";
const cwd = process.cwd();
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const original = (file) =>
  execFileSync("git", ["show", `${baseline}:${file}`], {
    cwd,
    encoding: "utf8",
  });
const read = (file) => fs.readFileSync(path.join(cwd, file), "utf8");

assert.equal(git("branch", "--show-current"), "codex/phase-2-editor-admin");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);

// ---------------------------------------------------------------------------
// Registry: only the P2-EXIT Gate entry and scope change; all Issues, the
// other Gates and the schema stay exactly as at the remediation baseline.
// ---------------------------------------------------------------------------
const before = JSON.parse(original("docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
assert.equal(after.schema_version, before.schema_version);
assert.equal(after.state_source, before.state_source);
assert.deepEqual(after.statuses, before.statuses);
assert.deepEqual(after.epics, before.epics);
assert.deepEqual(after.issues, before.issues, "All 94 Issues stay unchanged");
assert.equal(after.gates.length, before.gates.length);

const gate = after.gates.find((g) => g.id === "P2-EXIT");
const oldGate = before.gates.find((g) => g.id === "P2-EXIT");
assert.equal(gate.status, "Done");
assert.equal(gate.review, "self_review_passed");
assert.equal(gate.owner, "ZCode (DeepSeek Flash)");
for (const key of Object.keys(oldGate)) {
  if (!["status", "review"].includes(key)) {
    assert.deepEqual(gate[key], oldGate[key], "P2-EXIT field changed: " + key);
  }
}
for (const g of after.gates.filter((item) => item.id !== "P2-EXIT")) {
  assert.deepEqual(
    g,
    before.gates.find((old) => old.id === g.id),
    g.id,
  );
}
assert.match(after.scope, /P2-EXIT.*re-judged|re-judged.*P2-EXIT/i);
assert.match(after.scope, /Done/i);
assert.match(after.scope, /Phase 3 (was not started|not started)/i);

// Dependencies really are Done / self_review_passed.
assert.equal(gate.depends_on.length, 15);
for (const id of gate.depends_on) {
  const issue = after.issues.find((i) => i.id === id);
  assert(issue, id);
  assert.equal(issue.status, "Done", id);
  assert.equal(issue.review, "self_review_passed", id);
}

// ---------------------------------------------------------------------------
// Ownership: only the Gate judgement documents may differ from the baseline.
// ---------------------------------------------------------------------------
const allowed = new Set([
  "STATUS.md",
  "docs/issues/GATES.md",
  "docs/issues/registry.json",
  "docs/issues/evidence/P2-EXIT-rejudgment.md",
  "docs/issues/evidence/P2-EXIT-rejudgment-commands.json",
  "docs/issues/evidence/P2-EXIT-rejudgment-audit.mjs",
  "docs/issues/handoffs/P3-T001-next-session.md",
]);

const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), "Unowned change: " + file);
assert(
  changed.has("docs/issues/evidence/P2-EXIT-rejudgment.md"),
  "Missing re-judgment evidence",
);

let protectedFiles = 0;
for (const line of git(
  "ls-tree",
  "-r",
  "--format=%(objectname) %(path)",
  baseline,
).split("\n")) {
  const hash = line.slice(0, 40),
    file = line.slice(41);
  if (allowed.has(file)) continue;
  const bytes = fs.readFileSync(file);
  assert.equal(
    createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex"),
    hash,
    "Historical bytes changed: " + file,
  );
  protectedFiles += 1;
}

// ---------------------------------------------------------------------------
// GATES.md: only the P2-EXIT section changes; its criteria are all checked.
// ---------------------------------------------------------------------------
const oldGates = original("docs/issues/GATES.md");
const newGates = read("docs/issues/GATES.md");
assert.equal(
  newGates.slice(0, newGates.indexOf("## P2-EXIT")),
  oldGates.slice(0, oldGates.indexOf("## P2-EXIT")),
  "GATES.md before P2-EXIT must stay byte-identical",
);
assert.equal(
  newGates.slice(newGates.indexOf("## P3-EXIT")),
  oldGates.slice(oldGates.indexOf("## P3-EXIT")),
  "GATES.md from P3-EXIT onward must stay byte-identical",
);
const p2 = newGates.slice(
  newGates.indexOf("## P2-EXIT"),
  newGates.indexOf("## P3-EXIT"),
);
assert(!p2.includes("- [ ]"), "P2-EXIT criteria must all be checked");
assert.match(p2, /Done \/ self_review_passed/);
assert(p2.includes("P2-EXIT-rejudgment.md"), "P2-EXIT links the re-judgment");
assert(p2.includes("P2-EXIT.md"), "P2-EXIT keeps the first-round record");

// ---------------------------------------------------------------------------
// Contracts, migrations and generated clients are untouched.
// ---------------------------------------------------------------------------
assert.equal(JSON.parse(read("backend/migrations/manifest.json")).files.length, 15);
assert.equal(
  JSON.parse(read("packages/core-client/package.json")).version,
  JSON.parse(original("packages/core-client/package.json")).version,
);
for (const file of [
  "api/openapi.yaml",
  "api/PROTOCOL.md",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/coreapi/api.gen.go",
]) {
  assert(!changed.has(file), "Contract/generated file must not change: " + file);
}

// ---------------------------------------------------------------------------
// Evidence ledger: every required command really exited 0 at this baseline;
// the two intermediate test-harness failures are honestly recorded.
// ---------------------------------------------------------------------------
const ledger = JSON.parse(
  read("docs/issues/evidence/P2-EXIT-rejudgment-commands.json"),
);
assert.equal(ledger.baseline, baseline);
assert.equal(ledger.cwd, cwd);
for (const command of [
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "pnpm --dir apps/admin-web test",
  "node scripts/admin-editor-core.mjs",
  "node scripts/admin-web-screenshots.mjs",
  "node docs/issues/evidence/P2-EXIT-remediation-audit.mjs",
]) {
  assert(
    ledger.commands.some((c) => c.command === command && c.exitCode === 0),
    "Missing passing command: " + command,
  );
}
assert(
  ledger.intermediateFailures.some((f) => /admin-editor-core/.test(f)) &&
    ledger.intermediateFailures.some((f) => /admin-web-screenshots/.test(f)),
  "Intermediate harness failures must be recorded",
);
assert.equal(ledger.verdict.criterion1, "Pass");
assert.equal(ledger.verdict.criterion2, "Pass");
assert.equal(ledger.verdict.criterion3, "Pass");
assert.equal(ledger.verdict.status, "Done");
assert.equal(ledger.verdict.review, "self_review_passed");

// ---------------------------------------------------------------------------
// Local markdown links in the judgement documents resolve.
// ---------------------------------------------------------------------------
for (const file of [...changed].filter((f) => f.endsWith(".md"))) {
  const text = read(file);
  for (const match of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    const target = match[1];
    if (/^(https?|mailto|file|conversation):/.test(target)) continue;
    const resolved = path.resolve(cwd, path.dirname(file), target);
    assert(fs.existsSync(resolved), `Missing link target in ${file}: ${target}`);
  }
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
    issuesUnchanged: after.issues.length,
    otherGatesUnchanged: after.gates.length - 1,
    historicalMigrationsPreserved: 15,
    firstRoundRecordPreserved: true,
  }),
);
