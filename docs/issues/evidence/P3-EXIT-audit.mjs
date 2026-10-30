// Fixed admitted P3-EXIT gate-judgment baseline (zero business-code change).
// Historical inputs cannot be silently weakened. Earlier P3 per-issue audits
// legitimately drift once later admitted deliveries land; this audit freezes
// the gate state itself.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "28d59fb35e7de31575b971977a9379043172f8c0",
  cwd = process.cwd();
const git = (...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 128 << 20,
  }).trim();
const old = (f) =>
  execFileSync("git", ["show", baseline + ":" + f], {
    cwd,
    encoding: "buffer",
    maxBuffer: 128 << 20,
  });
const json = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const allowed = new Set([
  "STATUS.md",
  "docs/issues/GATES.md",
  "docs/issues/registry.json",
  "docs/issues/phase-3/README.md",
  "docs/issues/evidence/P3-EXIT-audit.mjs",
  "docs/issues/evidence/P3-EXIT-commands.json",
  "docs/issues/evidence/P3-EXIT.md",
  "docs/issues/handoffs/P4-T001-next-session.md",
]);
const owned = (f) =>
  allowed.has(f) ||
  /^docs\/issues\/evidence\/logs\/P3-EXIT\/[0-9a-z.:-]+\.log$/.test(f);
assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.match(git("branch", "--show-current"), /^codex\//);
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "gates", "updated_at", "scope"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues)
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
assert.equal(after.gates.length, before.gates.length);
for (const gate of before.gates.filter((g) => g.id !== "P3-EXIT"))
  assert.deepEqual(
    after.gates.find((g) => g.id === gate.id),
    gate,
    gate.id,
  );
const target = after.gates.find((g) => g.id === "P3-EXIT"),
  prior = before.gates.find((g) => g.id === "P3-EXIT");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.status, "Done");
assert.equal(target.owner, "ZCode (GLM-5.3)");
assert.equal(target.review, "self_review_passed");
// The gate judgment is read-only on the product: contract, fixtures, events
// and migrations stay byte-identical to the admitted baseline.
for (const f of [
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/events/change.schema.json",
  "backend/migrations/manifest.json",
])
  assert.deepEqual(fs.readFileSync(f), old(f), f + " must stay unchanged");
const api = await SwaggerParser.parse("api/openapi.yaml");
const ops = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
    .map(([, v]) => v.operationId),
);
assert.equal(ops.length, 89);
assert.equal(Object.keys(api.paths).length, 57);
assert.equal(api.info.version, "0.24.0");
const migrations = json("backend/migrations/manifest.json").files.length;
assert.equal(migrations, 26);
// The three exit criteria are checked off with live-run Pass verdicts.
const gates = fs.readFileSync("docs/issues/GATES.md", "utf8");
const section = gates.slice(
  gates.indexOf("## P3-EXIT"),
  gates.indexOf("## P4-EXIT"),
);
for (const line of [
  "- [x] 真实公开 Help Center 从精确已批准内容构建、预览、激活与历史制品回滚。",
  "- [x] 来源去重、Locale 缺失/回退、Audience 风险确认、站点负责人授权、归档/停用均验证。",
  "- [x] 固定依赖与原子激活在失败/重试/并发下保持，旧 Publication 不被编辑/批准/替换素材追写。",
])
  assert(section.includes(line), "criterion not checked: " + line);
assert(section.includes("Done / self_review_passed"));
// The command ledger carries every re-run with cwd pinned; the latest round
// of each required command exited 0 (the retained environment failure for
// toolchain:check must be superseded by a passing re-run).
const ledger = json("docs/issues/evidence/P3-EXIT-commands.json");
assert(ledger.every((e) => e.cwd === cwd));
for (const cmd of [
  "node docs/issues/evidence/P3-T014-audit.mjs",
  "pnpm toolchain:check",
  "pnpm lint",
  "pnpm test",
  "pnpm build",
  "pnpm validate-contracts",
  "pnpm codegen:check",
  "pnpm core:integration",
  "pnpm db:smoke",
  "pnpm db:constraints",
  "pnpm server:smoke",
  "pnpm worker:smoke",
  "pnpm --dir apps/admin-web test",
  "pnpm --dir apps/admin-web build",
  "node scripts/site-reader-core.mjs",
  "node scripts/admin-sites-core.mjs",
]) {
  const e = ledger
    .filter((e) => e.command.split("&&").map((c) => c.trim()).includes(cmd))
    .at(-1);
  assert.equal(e?.exitCode, 0, "latest check " + cmd);
  assert(e.log, "log path recorded for " + cmd);
}
// Historical files outside the admitted set stay byte-identical.
let protectedFiles = 0;
for (const line of git("ls-tree", "-r", baseline).split("\n")) {
  const [m, f] = line.split("\t");
  if (owned(f)) continue;
  assert(fs.existsSync(f), "deleted protected " + f);
  const b = fs.readFileSync(f);
  assert.equal(
    createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex"),
    m.split(" ")[2],
    "modified protected " + f,
  );
  protectedFiles++;
}
const changed = new Set(
  [
    ...git("diff", "--name-only", baseline).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const f of changed) assert(owned(f), "unowned " + f);
console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: target.status,
    review: target.review,
    changedFiles: changed.size,
    protectedFiles,
    otherIssuesPreserved: before.issues.length,
    otherGatesPreserved: before.gates.length - 1,
    totalMigrations: migrations,
    operations: ops.length,
    paths: Object.keys(api.paths).length,
    ledgerEntries: ledger.length,
  }),
);
