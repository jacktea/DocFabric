// Fixed admitted P3-T013 baseline. Historical inputs cannot be silently weakened.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "6794ffaef872727ef2df66a53d294f045d20c0dd",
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
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/openapi.yaml",
  "apps/admin-web/src/components/onboarding/OnboardingPanel.tsx",
  "apps/admin-web/src/components/overview/ProjectOverviewView.tsx",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "apps/admin-web/src/components/sites/SiteManagementView.tsx",
  "apps/admin-web/src/services/onboardingService.ts",
  "apps/admin-web/src/tests/onboarding-derivation.test.ts",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/core/site_previews.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/server/z_site_previews_integration_test.go",
  "docs/adr/ADR-024-site-draft-preview.md",
  "docs/issues/evidence/P3-T013-audit.mjs",
  "docs/issues/evidence/P3-T013-commands.json",
  "docs/issues/evidence/P3-T013-review.md",
  "docs/issues/evidence/P3-T013.md",
  "docs/issues/handoffs/P3-T014-next-session.md",
  "docs/issues/phase-3/P3-T013.md",
  "docs/issues/phase-3/README.md",
  "docs/issues/registry.json",
  "packages/core-client/src/schema.gen.ts",
  "scripts/admin-sites-core.mjs",
  "scripts/api-protocol.test.mjs",
  "scripts/openapi-contract.mjs",
  "scripts/openapi-contract.test.mjs",
  "tools/codegen/manifest.json",
]);
const owned = (f) =>
  allowed.has(f) ||
  /^docs\/issues\/evidence\/screenshots\/P3-T013-[a-z0-9-]+\.png$/.test(f) ||
  /^docs\/issues\/evidence\/logs\/P3-T013\/\d{3}\.log$/.test(f);
assert.equal(cwd, "/Users/xiaogang/github/jacktea/DocFabric");
assert.equal(git("branch", "--show-current"), "codex/phase-3-publishing");
assert.equal(git("merge-base", baseline, "HEAD"), baseline);
const before = JSON.parse(old("docs/issues/registry.json")),
  after = json("docs/issues/registry.json");
for (const key of Object.keys(before).filter(
  (k) => !["issues", "updated_at", "scope"].includes(k),
))
  assert.deepEqual(after[key], before[key], key);
assert.equal(after.issues.length, before.issues.length);
for (const issue of before.issues.filter((i) => i.id !== "P3-T013"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P3-T013"),
  prior = before.issues.find((i) => i.id === "P3-T013");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (GLM-5.3)");
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
// The contract grows by exactly one additive read: getSitePreviews on the
// existing /sites/{siteId}/previews path (summaries only, no snapshot body).
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-t013-audit-"));
let oldApi;
try {
  fs.writeFileSync(path.join(temp, "openapi.yaml"), old("api/openapi.yaml"));
  oldApi = await SwaggerParser.parse(path.join(temp, "openapi.yaml"));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
const api = await SwaggerParser.parse("api/openapi.yaml");
assert.equal(api.info.version, "0.24.0");
for (const [p, item] of Object.entries(oldApi.paths)) {
  if (p === "/sites/{siteId}/previews") {
    assert.deepEqual(Object.keys(item), ["parameters", "post"], "baseline shape");
    assert.deepEqual(Object.keys(api.paths[p]), ["parameters", "get", "post"], p);
    assert.equal(item.get, undefined, "baseline had no GET");
    assert.equal(api.paths[p].get.operationId, "getSitePreviews");
    assert.deepEqual(api.paths[p].post, item.post, "post unchanged");
    continue;
  }
  assert.deepEqual(api.paths[p], item, p);
}
assert.equal(Object.keys(api.paths).length - Object.keys(oldApi.paths).length, 0);
const oldSchemas = Object.keys(oldApi.components.schemas);
for (const k of oldSchemas)
  assert.deepEqual(api.components.schemas[k], oldApi.components.schemas[k], k);
assert.deepEqual(
  Object.keys(api.components.schemas).filter(
    (k) => !oldSchemas.includes(k),
  ),
  ["SitePreviewSummary", "SitePreviewSummaryList"],
  "exactly two additive schemas",
);
for (const k of Object.keys(oldApi.components).filter((k) => k !== "schemas"))
  assert.deepEqual(api.components[k], oldApi.components[k], k);
const ops = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
    .map(([, v]) => v.operationId),
);
assert.equal(ops.length, 89);
assert.equal(Object.keys(api.paths).length, 57);
assert.ok(ops.includes("getSitePreviews"));
// Purely additive fixtures: historical entries stay byte-identical prefixes.
for (const f of ["api/fixtures/cases.json", "api/fixtures/protocol.json"]) {
  const a = JSON.parse(old(f)),
    b = json(f);
  assert.deepEqual(
    b.entries.slice(0, a.entries.length),
    a.entries,
    f + " history",
  );
  assert(b.entries.length > a.entries.length);
  if (a.sequences) {
    assert.deepEqual(b.sequences, a.sequences, f + " sequences unchanged");
  }
}
const newCaseEntries = json("api/fixtures/cases.json").entries.slice(
  jsonLength(old("api/fixtures/cases.json")),
);
assert.deepEqual(
  newCaseEntries.map((e) => e.operationId),
  ["getSitePreviews", "getSitePreviews"],
);
const proto = json("api/fixtures/protocol.json");
const newProto = proto.entries.slice(jsonLength(old("api/fixtures/protocol.json")));
assert.deepEqual(newProto.map((e) => e.operationId), Array(6).fill("getSitePreviews"));
assert.deepEqual(
  newProto.map((e) => e.response.status),
  [200, 400, 401, 403, 404, 422],
);
function jsonLength(buffer) {
  return JSON.parse(buffer.toString("utf8")).entries.length;
}
// Events, migrations and the deactivation semantics stay exactly as delivered.
const oldEvents = JSON.parse(old("api/events/change.schema.json")),
  newEvents = json("api/events/change.schema.json");
assert.deepEqual(newEvents, oldEvents, "event contract unchanged");
const oldM = JSON.parse(old("backend/migrations/manifest.json")),
  newM = json("backend/migrations/manifest.json");
assert.deepEqual(newM, oldM, "migrations unchanged");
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
const ledger = json("docs/issues/evidence/P3-T013-commands.json");
assert(ledger.every((e) => e.cwd === cwd));
if (target.status === "Done")
  for (const cmd of [
    "pnpm toolchain:check",
    "pnpm lint",
    "pnpm test",
    "pnpm build",
    "pnpm validate-contracts",
    "pnpm codegen:check",
    "pnpm core:integration",
    "pnpm --dir apps/admin-web test",
    "pnpm --dir apps/admin-web build",
    "node scripts/admin-sites-core.mjs",
  ]) {
    const e = ledger
      .filter((e) =>
        e.command
          .split("&&")
          .map((c) => c.trim())
          .includes(cmd),
      )
      .at(-1);
    assert.equal(e?.exitCode, 0, "latest check " + cmd);
  }
console.log(
  JSON.stringify({
    cwd,
    baseline,
    status: target.status,
    review: target.review,
    changedFiles: changed.size,
    protectedFiles,
    otherIssuesPreserved: before.issues.length - 1,
    gatesPreserved: before.gates.length,
    totalMigrations: newM.files.length,
    operations: ops.length,
    paths: Object.keys(api.paths).length,
  }),
);
