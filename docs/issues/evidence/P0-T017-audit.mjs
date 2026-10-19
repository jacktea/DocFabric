// Fixed actual T017 baseline. Scope/integrity audit, never a business/Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "0f7c3d4f0c1743c8a2c99c409aca83ca8dfb2d89";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T017");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert(["In Progress", "Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (Gemini 3.8 Flash)");
assert.deepEqual(target.depends_on, ["P0-T008"]);
for (const id of target.depends_on)
  assert.equal(registry.issues.find((i) => i.id === id).status, "Done");
assert.deepEqual(
  registry.issues.filter((i) => i.id !== target.id),
  before.issues.filter((i) => i.id !== target.id),
);
assert.deepEqual(registry.gates, before.gates);
assert.deepEqual(registry.epics, before.epics);
assert.notEqual(registry.gates.find((i) => i.id === "P0-EXIT").status, "Done");
if (target.status === "Review")
  assert.equal(target.review, "self_review_pending");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");

const allowed = new Set([
  ".gitignore",
  "STATUS.md",
  "package.json",
  "pnpm-lock.yaml",
  "tools/codegen/manifest.json",
  "docs/development/toolchain.md",
  "scripts/site-renderer-screenshots.mjs",
  "apps/site-renderer/package.json",
  "apps/site-renderer/tsconfig.json",
  "apps/site-renderer/astro.config.mjs",
  "apps/site-renderer/README.md",
  "apps/site-renderer/src/env.d.ts",
  "apps/site-renderer/src/types.ts",
  "apps/site-renderer/src/lib/loader.ts",
  "apps/site-renderer/src/styles/reader.css",
  "apps/site-renderer/src/components/Header.astro",
  "apps/site-renderer/src/components/NavTree.astro",
  "apps/site-renderer/src/components/TOC.astro",
  "apps/site-renderer/src/components/KDocRenderer.astro",
  "apps/site-renderer/src/components/Footer.astro",
  "apps/site-renderer/src/layouts/ReaderLayout.astro",
  "apps/site-renderer/src/pages/index.astro",
  "apps/site-renderer/src/pages/[...slug].astro",
  "apps/site-renderer/src/tests/manifest-loader.test.ts",
  "apps/site-renderer/src/tests/renderer-ssg.test.ts",
  "docs/issues/evidence/screenshots/P0-T017-report.json",
  "docs/issues/evidence/screenshots/P0-T017-reader-getting-started-desktop.png",
  "docs/issues/evidence/screenshots/P0-T017-reader-user-guide-desktop.png",
  "docs/issues/evidence/screenshots/P0-T017-reader-create-user-zh.png",
  "docs/issues/evidence/screenshots/P0-T017-reader-api-users.png",
  "docs/issues/evidence/screenshots/P0-T017-reader-tablet-1024.png",
  "docs/issues/evidence/screenshots/P0-T017-reader-mobile-390.png",
  "docs/issues/evidence/screenshots/P0-T017-reader-fallback-warning.png",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T017.md",
  "docs/issues/evidence/P0-T017.md",
  "docs/issues/evidence/P0-T017-commands.json",
  "docs/issues/evidence/P0-T017-audit.mjs",
  "docs/issues/handoffs/P0-T018-next-session.md",
]);

const changed = new Set(
  [
    ...git("diff", "--name-only", baselineCommit).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), "Out of scope: " + file);
for (const file of allowed)
  assert(fs.existsSync(path.resolve(cwd, file)), "Missing delivery: " + file);

const protectedFiles = git("ls-tree", "-r", "--name-only", baselineCommit)
  .split("\n")
  .filter((file) => !allowed.has(file));
for (const file of protectedFiles)
  assert.equal(
    git("hash-object", "--no-filters", "--", file),
    git("rev-parse", `${baselineCommit}:${file}`),
    "Predecessor bytes changed: " + file,
  );

// Delivered migrations protection
const deliveredMigrations = [
  "backend/migrations/0001_core.sql",
  "backend/migrations/0002_role_relations.sql",
  "backend/migrations/0003_data_constraints.sql",
  "backend/migrations/0004_outbox_worker.sql",
];
for (const migration of deliveredMigrations) {
  assert.equal(
    git("hash-object", "--no-filters", "--", migration),
    git("rev-parse", `${baselineCommit}:${migration}`),
    "Delivered migration changed: " + migration,
  );
}

// Server and worker Go code protection
const serverAndWorkerFiles = [
  "backend/cmd/server/main.go",
  "backend/internal/server/config.go",
  "backend/internal/server/health.go",
  "backend/internal/server/logger.go",
  "backend/internal/server/server.go",
  "backend/internal/core/core.go",
  "backend/cmd/worker/main.go",
  "backend/internal/worker/config.go",
  "backend/internal/worker/logger.go",
  "backend/internal/worker/outbox.go",
  "backend/internal/worker/worker.go",
];
for (const file of serverAndWorkerFiles) {
  assert.equal(
    git("hash-object", "--no-filters", "--", file),
    git("rev-parse", `${baselineCommit}:${file}`),
    "Server/worker source changed: " + file,
  );
}

// Generated bindings protection
const generatedBindings = [
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/codegenspike/replay.gen.go",
];
for (const file of generatedBindings) {
  assert.equal(
    git("hash-object", "--no-filters", "--", file),
    git("rev-parse", `${baselineCommit}:${file}`),
    "Generated binding changed: " + file,
  );
}

// Contracts protection
const formalContracts = [
  "packages/kdoc-schema/schema.json",
  "packages/publication-schema/schema.json",
  "packages/publication-schema/fixtures/airplm/normal.json",
  "packages/publication-schema/fixtures/airplm/hide.json",
  "packages/publication-schema/fixtures/airplm/fallback.json",
  "api/openapi.yaml",
  "api/PROTOCOL.md",
];
for (const contract of formalContracts) {
  assert.equal(
    git("hash-object", "--no-filters", "--", contract),
    git("rev-parse", `${baselineCommit}:${contract}`),
    "Formal contract changed: " + contract,
  );
}

// Static site generation output verification
const distDir = path.resolve(cwd, "apps/site-renderer/dist");
assert(fs.existsSync(distDir), "apps/site-renderer/dist must exist");
const expectedStaticPages = [
  "index.html",
  "en/v1/getting-started/index.html",
  "en/v1/user-guide/index.html",
  "en/v1/create-user/index.html",
  "zh-CN/v1/getting-started/index.html",
  "zh-CN/v1/user-guide/index.html",
  "zh-CN/v1/create-user/index.html",
  "en/v1/api-users/index.html",
  "assets/airplm-users-v2.svg",
  "api/airplm-users-r9.txt",
];
for (const page of expectedStaticPages) {
  assert(
    fs.existsSync(path.join(distDir, page)),
    "Missing static output in dist: " + page,
  );
}

// Verify asset bitwise digest in dist matches manifest
const svgBuffer = fs.readFileSync(path.join(distDir, "assets/airplm-users-v2.svg"));
const svgHash = crypto.createHash("sha256").update(svgBuffer).digest("hex");
assert.equal(
  svgHash,
  "1aab78e1ead122b128b251be41384420fb772c833c97c72e354bcd1e2710b6e5",
  "SVG asset digest mismatch in dist",
);

// Report summary
const screenshots = JSON.parse(
  read("docs/issues/evidence/screenshots/P0-T017-report.json"),
);
assert.equal(screenshots.length, 7);

console.log(
  JSON.stringify(
    {
      cwd,
      baselineCommit,
      status: target.status,
      review: target.review,
      changedFiles: changed.size,
      predecessorFilesUnchanged: protectedFiles.length,
      deliveredMigrationsUnchanged: deliveredMigrations.length,
      generatedBindingsUnchanged: generatedBindings.length,
      serverAndWorkerUnchanged: true,
      formalContractsUnchanged: formalContracts.length,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      epicsUnchanged: registry.epics.length,
      screenshotsCaptured: screenshots.length,
      staticPagesBuilt: expectedStaticPages.length,
      nextDependencyCandidate: "P0-T018",
      limits:
        "Astro Renderer skeleton with offline Publication fixtures only; pure static SSG; no database connection or network calls; no live builder or preview runtime; Phase 0 scope locked.",
    },
    null,
    2,
  ),
);
