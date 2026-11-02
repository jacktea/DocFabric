// Fixed admitted P2-E07 batch baseline audit (batch-level, covers P2-T024..T028).
// Historical inputs cannot be silently weakened. Run from the repository root
// after delivery. Verifies: (1) zero contract change across the batch range,
// (2) every file changed in the range is a declared batch-owned path,
// (3) historical PNG bytes outside the batch's reshoot whitelist are intact,
// (4) registry contains P2-E07 with the five issues closed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const baseline = "9902d6c"; // codex/phase-4-search @ batch start
// head 取当前 HEAD：审计在自身关闭时点运行（批次内白名单冻结模式先例）。
const cwd = process.cwd();

const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 128 << 20 }).trim();

const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();

// 批次自有路径（登记 + 五项实现 + 走查 + 证据）。
const owned = [
  "docs/issues/registry.json",
  "docs/issues/phase-2/README.md",
  "docs/issues/phase-2/P2-T024.md",
  "docs/issues/phase-2/P2-T025.md",
  "docs/issues/phase-2/P2-T026.md",
  "docs/issues/phase-2/P2-T027.md",
  "docs/issues/phase-2/P2-T028.md",
  "STATUS.md",
  "apps/admin-web/src/editor/",
  "apps/admin-web/src/components/editor/",
  "apps/admin-web/src/tests/",
  "scripts/admin-editor-browser.mjs",
  "docs/issues/evidence/screenshots/",
  "docs/issues/evidence/P2-E07-audit.mjs",
];
const isOwned = (f) => owned.some((p) => f === p || f.startsWith(p));

// 1. 零契约变更（openapi / kdoc-schema / backend / core-client / 依赖清单）。
const contractPaths = [
  "api/",
  "packages/kdoc-schema/",
  "packages/kdoc-tiptap/",
  "packages/core-client/",
  "packages/publication-schema/",
  "packages/search-projection-schema/",
  "backend/",
  "package.json",
  "pnpm-lock.yaml",
];
const changed = git("diff", "--name-only", `${baseline}..${head}`).split("\n");
const contractTouched = changed.filter((f) =>
  contractPaths.some((p) => f === p || f.startsWith(p)),
);
assert.deepEqual(
  contractTouched,
  [],
  `zero contract change violated: ${contractTouched.join(", ")}`,
);

// 2. 全部变更都在批次自有路径内。
const stray = changed.filter((f) => !isOwned(f));
assert.deepEqual(stray, [], `changes outside batch-owned paths: ${stray.join(", ")}`);

// 3. 历史 PNG 逐字节保护：除本批新增/按设计重摄（P2-T022 三张 + report）外，
//    screenshots 目录其余文件相对基线字节不变。
const reshootWhitelist = new Set(
  [
    "docs/issues/evidence/screenshots/P2-T022-review-full-text.png",
    "docs/issues/evidence/screenshots/P2-T022-review-full-text-no-base.png",
    "docs/issues/evidence/screenshots/P2-T022-review-full-text-from-history.png",
    "docs/issues/evidence/screenshots/report.json",
  ],
);
for (const f of changed.filter((f) => f.startsWith("docs/issues/evidence/screenshots/"))) {
  if (reshootWhitelist.has(f)) continue;
  const existsAtBaseline = (() => {
    try {
      execFileSync("git", ["cat-file", "-e", `${baseline}:${f}`], { cwd });
      return true;
    } catch {
      return false; // 本批新增截图，无历史字节可保护。
    }
  })();
  if (!existsAtBaseline) continue;
  const oldBytes = execFileSync(
    "git",
    ["show", `${baseline}:${f}`],
    { cwd, encoding: "buffer", maxBuffer: 128 << 20 },
  );
  const newBytes = execFileSync("git", ["show", `${head}:${f}`], {
    cwd,
    encoding: "buffer",
    maxBuffer: 128 << 20,
  });
  assert(
    oldBytes.equals(newBytes),
    `historical PNG rewritten outside whitelist: ${f}`,
  );
}

// 4. registry：P2-E07 五项均 Done / self_review_passed。
const registry = JSON.parse(git("show", `${head}:docs/issues/registry.json`));
const epic = registry.epics.find((e) => e.id === "P2-E07");
assert.ok(epic, "P2-E07 epic registered");
assert.deepEqual(epic.issue_ids, [
  "P2-T024",
  "P2-T025",
  "P2-T026",
  "P2-T027",
  "P2-T028",
]);
for (const id of epic.issue_ids) {
  const issue = registry.issues.find((i) => i.id === id);
  assert.ok(issue, `${id} registered`);
  assert.equal(issue.status, "Done", `${id} status`);
  assert.equal(issue.review, "self_review_passed", `${id} review`);
}

// 5. openapi 版本仍为 0.25.0 且 codegen 复现（90 操作的权威口径）。
const openapi = git("show", `:api/openapi.yaml`);
assert.match(openapi, /version: 0\.25\.0/);
const codegen = execFileSync("node", ["scripts/api-codegen.mjs", "check"], {
  cwd,
  encoding: "utf8",
  maxBuffer: 128 << 20,
});
assert.match(codegen, /0\.25\.0, 90 operations/, "codegen check unchanged");

console.log("P2-E07 batch audit: PASS (zero contract change, owned paths only, historical PNG bytes intact, registry closed, openapi 0.25.0/90 ops)");
