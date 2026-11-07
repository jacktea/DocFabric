// Reproduce the scope check in the original repository at the P5-T005 closeout.
// The frozen source includes tracked files and nonignored untracked deliverables.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const baseline = {
  head: "e9c1193b608a81be54affeaeab491232c09249a9",
  protectedFiles: 2242,
  inventory: "4e60abec291fca16d4572418b4b4cb11f3bb62388ca77b98a055a398880f1594",
  otherRegistry:
    "33c1bf2a8502f05cc894c7818e670298f0302bd32aee4d4568d34c8fcdeb79d3",
  otherGates:
    "603b1146b66ecf6cd7aa8a79216b234cfd6edb8cfd78747dfb7888a7ae66b769",
  previousStatus:
    "f5d1674fe9d07f9cd0e048c96e8b570aeb8ee6a9257e50c802749b21d6b3d816",
};
const head = git("rev-parse", "HEAD").trim();
assert.equal(head, baseline.head);
assert.equal(git("branch", "--show-current").trim(), "codex/phase-5-faq");
assert.equal(git("diff", "--cached", "--name-only"), "");

const gateId = "P5-EXIT";
const registryPath = "docs/issues/registry.json";
const gatesPath = "docs/issues/GATES.md";
const owned = (file) =>
  [
    "STATUS.md",
    registryPath,
    gatesPath,
    "docs/issues/handoffs/P6-T001-next-session.md",
  ].includes(file) ||
  /^docs\/issues\/evidence\/(?:P5-EXIT(?:[-.]|$)|(?:logs|screenshots)\/P5-EXIT(?:[/.-]|$))/.test(
    file,
  );

const files = [
  ...new Set(
    git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
      .split("\0")
      .filter(Boolean),
  ),
]
  .filter((file) => !owned(file))
  .sort();
assert.equal(files.length, baseline.protectedFiles);
const inventory = files.map((file) => {
  const bytes = lstatSync(file).isSymbolicLink()
    ? readlinkSync(file)
    : readFileSync(file);
  return [file, sha(bytes)];
});
assert.equal(sha(JSON.stringify(inventory)), baseline.inventory);

const registry = JSON.parse(readFileSync(registryPath, "utf8"));
const gate = registry.gates.find(({ id }) => id === gateId);
registry.gates = registry.gates.filter(({ id }) => id !== gateId);
assert.equal(sha(JSON.stringify(registry)), baseline.otherRegistry);
assert.deepEqual(gate.depends_on, [
  "P5-T001",
  "P5-T002",
  "P5-T003",
  "P5-T004",
  "P5-T005",
]);
assert.equal(gate.owner, "Codex");
assert.equal(gate.phase, 5);
assert.equal(gate.title, "FAQ Exit");
assert.equal(gate.path, "GATES.md#p5-exit");
assert(["In Progress", "Review", "Done", "Blocked"].includes(gate.status));
assert.equal(
  gate.review,
  gate.status === "Done"
    ? "self_review_passed"
    : gate.status === "Blocked"
      ? "changes_requested"
      : "not_started",
);
assert(
  gate.depends_on.every(
    (id) => registry.issues.find((issue) => issue.id === id)?.status === "Done",
  ),
);

const gates = readFileSync(gatesPath, "utf8");
assert.equal(
  sha(gates.replace(/^## P5-EXIT\n[\s\S]*?(?=^## P6-EXIT\n)/m, "")),
  baseline.otherGates,
);
const status = readFileSync("STATUS.md", "utf8");
assert.equal(
  sha(status.replace(/^2026-11-07：\*\*P5-EXIT[^\n]*\n\n/, "")),
  baseline.previousStatus,
);
const migrations = files.filter((file) =>
  /^backend\/migrations\/\d+_.*\.sql$/.test(file),
);
assert.equal(migrations.length, 31);
console.log(
  `PASS: ${gate.status}; ${files.length} protected paths; 31 migration SQL files; other Issue/Gate rows and historical STATUS unchanged.`,
);
