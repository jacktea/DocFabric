// Fixed admitted P3-T012 baseline. Historical inputs cannot be silently weakened.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import SwaggerParser from "@apidevtools/swagger-parser";
const baseline = "6ef4b61a7a3a73cd221ab5316f4d231f15369391",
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
  "api/PROTOCOL.md",
  "api/events/README.md",
  "api/events/change.schema.json",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/openapi.yaml",
  "apps/admin-web/src/components/sites/SiteManagementView.tsx",
  "apps/admin-web/src/components/sites/siteDeactivation.ts",
  "apps/admin-web/src/services/siteService.ts",
  "apps/admin-web/src/tests/site-deactivation.test.ts",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/core/projects.go",
  "backend/internal/core/projects_http.go",
  "backend/internal/core/publication_public.go",
  "backend/internal/core/site_deactivation.go",
  "backend/internal/core/sites.go",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/server/zzzzz_site_deactivation_integration_test.go",
  "backend/migrations/0026_site_deactivation.sql",
  "backend/migrations/README.md",
  "backend/migrations/manifest.json",
  "docs/adr/ADR-028-public-reader-serving.md",
  "docs/adr/ADR-029-site-deactivation-archive-reader.md",
  "docs/adr/README.md",
  "docs/issues/DEPENDENCIES.md",
  "docs/issues/evidence/P3-T012-audit.mjs",
  "docs/issues/evidence/P3-T012-commands.json",
  "docs/issues/evidence/P3-T012-review.md",
  "docs/issues/evidence/P3-T012.md",
  "docs/issues/handoffs/P3-T013-next-session.md",
  "docs/issues/phase-3/P3-T012.md",
  "docs/issues/phase-3/README.md",
  "docs/issues/registry.json",
  "packages/core-client/src/schema.gen.ts",
  "scripts/admin-sites-core.mjs",
  "scripts/api-protocol.mjs",
  "scripts/api-protocol.test.mjs",
  "scripts/core-integration.mjs",
  "scripts/db-constraints.mjs",
  "scripts/db-migrate.test.mjs",
  "scripts/db-smoke.mjs",
  "scripts/openapi-contract.mjs",
  "scripts/openapi-contract.test.mjs",
  "scripts/site-reader-core.mjs",
  "tools/codegen/manifest.json",
]);
const owned = (f) =>
  allowed.has(f) ||
  /^docs\/issues\/evidence\/screenshots\/P3-T012-[a-z0-9-]+\.png$/.test(f);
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
for (const issue of before.issues.filter((i) => i.id !== "P3-T012"))
  assert.deepEqual(
    after.issues.find((i) => i.id === issue.id),
    issue,
    issue.id,
  );
const target = after.issues.find((i) => i.id === "P3-T012"),
  prior = before.issues.find((i) => i.id === "P3-T012");
for (const k of Object.keys(prior).filter(
  (k) => !["status", "specification", "owner", "review"].includes(k),
))
  assert.deepEqual(target[k], prior[k], k);
assert.equal(target.specification, "execution");
assert.equal(target.owner, "ZCode (GLM-5.3)");
assert(["In Progress", "Review", "Done"].includes(target.status));
if (target.status === "Done") assert.equal(target.review, "self_review_passed");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-t012-audit-"));
let oldApi;
try {
  fs.writeFileSync(path.join(temp, "openapi.yaml"), old("api/openapi.yaml"));
  oldApi = await SwaggerParser.parse(path.join(temp, "openapi.yaml"));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
const api = await SwaggerParser.parse("api/openapi.yaml");
assert.equal(api.info.version, "0.23.0");
// Purely additive contract: every historical path/schema/component survives.
// The one admitted exception is Site gaining exactly the required servingState.
for (const [p, item] of Object.entries(oldApi.paths))
  assert.deepEqual(api.paths[p], item, p);
for (const [k, v] of Object.entries(oldApi.components.schemas)) {
  if (k === "Site") {
    const grown = structuredClone(v);
    grown.properties.servingState = {
      $ref: "#/components/schemas/ServingState",
    };
    grown.required = [
      ...v.required.slice(0, 4),
      "servingState",
      ...v.required.slice(4),
    ];
    assert.deepEqual(api.components.schemas[k], grown, k);
    continue;
  }
  assert.deepEqual(api.components.schemas[k], v, k);
}
for (const k of Object.keys(oldApi.components).filter((k) => k !== "schemas"))
  assert.deepEqual(api.components[k], oldApi.components[k], k);
const ops = Object.values(api.paths).flatMap((item) =>
  Object.entries(item)
    .filter(([k]) => ["get", "post", "put", "patch", "delete"].includes(k))
    .map(([, v]) => v.operationId),
);
assert.equal(ops.length, 88);
assert.equal(Object.keys(api.paths).length, 57);
assert.ok(ops.includes("deactivateSite"));
const security = Object.values(api.paths).flatMap((item) =>
  Object.entries(item).flatMap(([, op]) =>
    op && op.operationId && op.security !== undefined
      ? [[op.operationId, op.security]]
      : [],
  ),
);
assert.deepEqual(security, [
  ["getPublicSitePublication", []],
  ["getPublicSitePublicationResource", []],
]);
// The additive Site.servingState reaches historical fixture Site bodies; the
// prefix comparison strips that one admitted field on both sides.
const withoutServingState = (value) => {
  if (Array.isArray(value)) return value.map(withoutServingState);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value))
    if (!(k === "servingState" && v === "serving")) out[k] = withoutServingState(v);
  return out;
};
for (const f of ["api/fixtures/cases.json", "api/fixtures/protocol.json"]) {
  const a = JSON.parse(old(f)),
    b = json(f);
  assert.deepEqual(
    withoutServingState(b.entries.slice(0, a.entries.length)),
    withoutServingState(a.entries),
    f,
  );
  assert(b.entries.length > a.entries.length);
  if (a.sequences) {
    assert.deepEqual(
      withoutServingState(b.sequences.slice(0, a.sequences.length)),
      withoutServingState(a.sequences),
      f,
    );
    assert.equal(b.sequences.length, a.sequences.length + 1);
  }
}
// Exactly one forward migration, appended after every delivered version.
const oldM = JSON.parse(old("backend/migrations/manifest.json")),
  newM = json("backend/migrations/manifest.json");
assert.deepEqual(
  newM.files.slice(0, oldM.files.length),
  oldM.files,
  "historical migrations reordered",
);
assert.deepEqual(newM.files.slice(oldM.files.length), [
  "0026_site_deactivation.sql",
]);
// The event contract grows each enum by exactly one admitted member.
const oldEvents = JSON.parse(old("api/events/change.schema.json")),
  newEvents = json("api/events/change.schema.json");
const kinds = newEvents.properties.target.properties.kind.enum,
  operations = newEvents.properties.operation.enum;
assert.deepEqual(
  kinds.slice(0, kinds.length - 1),
  oldEvents.properties.target.properties.kind.enum,
);
assert.equal(kinds.at(-1), "site_deactivation");
assert.equal(kinds.length, 31);
assert.deepEqual(
  operations.slice(0, operations.length - 1),
  oldEvents.properties.operation.enum,
);
assert.equal(operations.at(-1), "site-deactivate");
assert.equal(operations.length, 40);
const deps = (s) =>
  s.split("\n").filter((l) => l.startsWith("| [") && !l.includes("[P3-T012]"));
assert.deepEqual(
  deps(fs.readFileSync("docs/issues/DEPENDENCIES.md", "utf8")),
  deps(old("docs/issues/DEPENDENCIES.md").toString("utf8")),
);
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
const ledger = json("docs/issues/evidence/P3-T012-commands.json");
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
    "pnpm db:smoke",
    "pnpm db:constraints",
    "pnpm server:smoke",
    "pnpm worker:smoke",
    "node scripts/site-reader-core.mjs",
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
    eventKinds: kinds.length,
    eventOperations: operations.length,
  }),
);
