// Fixed admitted P2-T032 audit (P2-E08 batch, zero contract change).
// Run from the repository root after delivery. Verifies:
// (1) zero contract change across the issue range (this issue must NOT touch
//     api/ packages/ backend/ or dependency manifests — unlike T029/T030/T031,
//     whose audits assert the opposite direction),
// (2) every file changed in the range is a declared issue-owned path,
// (3) historical screenshot bytes are intact: the only screenshot changes are
//     the two new P2-T032 PNGs plus a purely additive report.json,
// (4) the registry closes P2-T032 as Done / self_review_passed,
// (5) openapi stays 0.25.0 / 90 operations with reproducible codegen.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const baseline = "68ee6de"; // P2-E08 registration commit (batch2 branch point)
const cwd = process.cwd();

const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 128 << 20 }).trim();

const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();

// Issue-owned paths (fix + tests + walkthrough + evidence + registration).
const owned = [
  "docs/issues/registry.json",
  "docs/issues/phase-2/P2-T032.md",
  "STATUS.md",
  "docs/issues/evidence/P2-T032.md",
  "docs/issues/evidence/P2-T032-commands.json",
  "docs/issues/evidence/P2-T032-review.md",
  "docs/issues/evidence/P2-T032-audit.mjs",
  "docs/issues/evidence/logs/P2-T032/",
  "apps/admin-web/src/editor/",
  "apps/admin-web/src/components/editor/",
  "apps/admin-web/src/tests/",
  "scripts/admin-editor-browser.mjs",
  "docs/issues/evidence/screenshots/P2-T032-",
  "docs/issues/evidence/screenshots/report.json",
];
const isOwned = (f) => owned.some((p) => f === p || f.startsWith(p));

// 1. Zero contract change (the P2-T032 fix is editor-interaction only).
const contractPaths = [
  "api/",
  "packages/",
  "backend/",
  "package.json",
  "pnpm-lock.yaml",
];
const changed = git("diff", "--name-only", `${baseline}..${head}`)
  .split("\n")
  .filter(Boolean);
const contractTouched = changed.filter((f) =>
  contractPaths.some((p) => f === p || f.startsWith(p)),
);
assert.deepEqual(
  contractTouched,
  [],
  `zero contract change violated: ${contractTouched.join(", ")}`,
);

// 2. All changes inside issue-owned paths.
const stray = changed.filter((f) => !isOwned(f));
assert.deepEqual(stray, [], `changes outside issue-owned paths: ${stray.join(", ")}`);

// 3. Historical screenshots: only the two new P2-T032 PNGs and the additive
//    report entry set may differ; every pre-existing PNG stays byte-identical.
const screenshots = changed.filter((f) =>
  f.startsWith("docs/issues/evidence/screenshots/"),
);
for (const f of screenshots) {
  if (f === "docs/issues/evidence/screenshots/report.json") continue;
  assert.ok(
    f.startsWith("docs/issues/evidence/screenshots/P2-T032-"),
    `historical screenshot rewritten: ${f}`,
  );
  const existsAtBaseline = (() => {
    try {
      execFileSync("git", ["cat-file", "-e", `${baseline}:${f}`], { cwd });
      return true;
    } catch {
      return false;
    }
  })();
  assert.equal(existsAtBaseline, false, `new screenshot must not exist at baseline: ${f}`);
}
const reportAt = (rev) =>
  JSON.parse(execFileSync("git", ["show", `${rev}:docs/issues/evidence/screenshots/report.json`], { cwd, encoding: "utf8" }));
const baseReport = reportAt(baseline);
const headReport = reportAt(head);
for (const entry of baseReport) {
  const match = headReport.find(
    (e) => e.scenario === entry.scenario && e.file === entry.file,
  );
  assert.ok(match, `historical report entry dropped: ${entry.scenario}`);
  assert.equal(
    match.sizeBytes,
    entry.sizeBytes,
    `historical report size drifted: ${entry.scenario}`,
  );
}
const newScenarios = headReport.filter(
  (e) => !baseReport.some((base) => base.scenario === e.scenario),
);
assert.deepEqual(
  newScenarios.map((e) => e.scenario),
  ["P2-T032-t032-table-inline-bubble", "P2-T032-t032-nested-slash"],
  "only the two P2-T032 walkthrough scenarios may be added",
);
for (const entry of newScenarios) {
  assert.ok(
    fs.existsSync(entry.file),
    `new screenshot missing on disk: ${entry.file}`,
  );
}

// 4. Registry closes P2-T032.
const registry = JSON.parse(git("show", `${head}:docs/issues/registry.json`));
const issue = registry.issues.find((i) => i.id === "P2-T032");
assert.ok(issue, "P2-T032 registered");
assert.equal(issue.status, "Done", "P2-T032 status");
assert.equal(issue.review, "self_review_passed", "P2-T032 review");

// 5. openapi unchanged and codegen reproducible.
const openapi = git("show", `${head}:api/openapi.yaml`);
assert.match(openapi, /version: 0\.25\.0/);
const codegen = execFileSync("node", ["scripts/api-codegen.mjs", "check"], {
  cwd,
  encoding: "utf8",
  maxBuffer: 128 << 20,
});
assert.match(codegen, /0\.25\.0, 90 operations/, "codegen check unchanged");

console.log(
  "P2-T032 audit: PASS (zero contract change, issue-owned paths only, historical screenshots intact, registry closed, openapi 0.25.0/90 ops)",
);
