// Fixed actual starting HEAD for P2-T004; historical evidence and contracts stay byte-identical.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const baseline = "f64b164e93bb09ca6e583fd6f9b13911a5f587bb";
const cwd = process.cwd();
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(file, "utf8");
const original = (file) => execFileSync("git", ["show", baseline + ":" + file], { cwd, encoding: "utf8" });

assert.equal(git("branch", "--show-current"), "codex/phase-2-editor-admin");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);

const before = JSON.parse(original("docs/issues/registry.json"));
const after = JSON.parse(read("docs/issues/registry.json"));
for (const key of Object.keys(before).filter((k) => !["issues", "scope", "updated_at"].includes(k))) {
  assert.deepEqual(after[key], before[key], key);
}

const target = after.issues.find((i) => i.id === "P2-T004");
assert(["Ready", "In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.specification, "execution");
assert.equal(target.owner, "Gemini 3.8 Flash");
assert.equal(
  target.review,
  target.status === "Done"
    ? "self_review_passed"
    : target.status === "Review"
      ? "self_review_pending"
      : "not_started"
);
assert.equal(after.issues.length, before.issues.length);
for (const old of before.issues) {
  assert.deepEqual(
    after.issues.find((i) => i.id === old.id),
    old.id === target.id
      ? {
          ...old,
          status: target.status,
          specification: "execution",
          owner: "Gemini 3.8 Flash",
          review: target.review,
        }
      : old
  );
}
for (const id of ["P0-EXIT", "P1-EXIT"]) {
  assert.equal(after.gates.find((g) => g.id === id).status, "Done");
}

const allowed = new Set([
  "README.md",
  "STATUS.md",
  "docs/issues/registry.json",
  "docs/issues/phase-2/README.md",
  "docs/issues/phase-2/P2-T004.md",
  "scripts/admin-web-screenshots.mjs",
  "docs/issues/evidence/P2-T004-audit.mjs",
  "docs/issues/evidence/P2-T004.md",
  "docs/issues/evidence/P2-T004-review.md",
  "docs/issues/evidence/P2-T004-commands.json",
  "docs/issues/handoffs/P2-T005-next-session.md",
]);

const owned = (file) =>
  allowed.has(file) ||
  file.startsWith("apps/admin-web/") ||
  file.startsWith("docs/issues/evidence/screenshots/");

const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean)
);

for (const file of changed) {
  assert(owned(file), "Unowned change: " + file);
}

let protectedFiles = 0;
for (const line of git("ls-tree", "-r", "--format=%(objectname) %(path)", baseline).split("\n")) {
  const hash = line.slice(0, 40),
    file = line.slice(41);
  if (owned(file)) continue;
  const bytes = fs.readFileSync(file);
  assert.equal(
    createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex"),
    hash,
    "Historical bytes changed: " + file
  );
  protectedFiles++;
}

assert.equal(JSON.parse(read("backend/migrations/manifest.json")).files.length, 15);

if (target.status !== "In Progress" && target.status !== "Ready") {
  const ledger = JSON.parse(read("docs/issues/evidence/P2-T004-commands.json"));
  assert.equal(ledger.baseline, baseline);
  for (const command of [
    "pnpm toolchain:check",
    "pnpm lint",
    "pnpm test",
    "pnpm build",
    "pnpm validate-contracts",
    "pnpm codegen:check",
    "pnpm --dir apps/admin-web test",
  ]) {
    assert(
      ledger.commands.some((c) => c.command === command && c.exitCode === 0),
      command
    );
  }
}

git("diff", "--check", baseline);

console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: target.status,
    review: target.review,
    changedFiles: changed.size,
    protectedFiles,
    otherIssuesUnchanged: after.issues.length - 1,
    gatesUnchanged: after.gates.length,
    historicalMigrationsPreserved: 15,
  })
);
