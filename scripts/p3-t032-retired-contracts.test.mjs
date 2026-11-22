// P3-T032 structural retirement assertions (ADR-055).
//
// The cross-site author model is gone without a compatibility layer. This test
// fails if a retired type, operation, switch, table or generated artifact
// reappears in code/contracts/scripts. Historical migrations 0045/0046 and the
// dropping migration 0056 necessarily name the three removed tables, and this
// test file names the patterns it searches for.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const codeRoots = ["api", "backend", "packages", "apps", "scripts"];
const ignored = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".astro",
]);
const allowlist = new Set([
  "backend/migrations/0045_cross_site_navigation.sql",
  "backend/migrations/0046_cross_site_authoring.sql",
  "backend/migrations/0056_retire_cross_site.sql",
  "scripts/p3-t032-retired-contracts.test.mjs",
  // P3-T036 cleanup drill must name the retired syntax and the three removed
  // tables to prove the maintenance rewrite and the drop migration.
  "scripts/p3-t036-cleanup-drill.mjs",
]);
const retiredPatterns = [
  "DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS",
  "VITE_DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS",
  "crossSiteDocumentRef",
  "crossSiteDocumentLink",
  "listCrossSiteDocumentTargets",
  "cross-site-document-targets",
  "KDocV2",
  "followCrossSiteDocumentLink",
  "redeemCrossSiteDocumentHandoff",
  "publication_cross_site_candidates",
  "cross_site_handoffs",
  "cross_site_target_snapshots",
];
const retiredFiles = [
  "packages/kdoc-schema/schema-v2.json",
  "packages/publication-schema/reader-v2.schema.json",
  "packages/publication-schema/faq-payload-v2.schema.json",
  "packages/publication-schema/candidate-v2.schema.json",
  "packages/publication-schema/handoff-v1.schema.json",
  "packages/kdoc-tiptap/src/cross-site-links.mjs",
  "scripts/cross-site-kdoc.mjs",
  "scripts/cross-site-publication.mjs",
  "scripts/cross-site-reader-core.mjs",
  "scripts/cross-site-author-core.mjs",
  "apps/admin-web/src/components/editor/CrossSiteDocumentTargetPicker.tsx",
  "apps/admin-web/src/components/editor/useCrossSiteDocumentLinks.tsx",
];

/** @param {string} directory @returns {string[]} */
function files(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
    .flatMap((entry) => {
      if (ignored.has(entry.name)) return [];
      const path = join(directory, entry.name);
      return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
    });
}

test("retired cross-site files and switches stay deleted from code and contracts", () => {
  for (const path of retiredFiles)
    assert.equal(
      existsSync(join(repoRoot, path)),
      false,
      `Retired cross-site file reappeared: ${path}`,
    );
  const offenders = [];
  for (const root of codeRoots) {
    for (const file of files(join(repoRoot, root))) {
      const rel = relative(repoRoot, file);
      if (rel.endsWith(".md") || allowlist.has(rel)) continue;
      const text = readFileSync(file, "utf8");
      for (const pattern of retiredPatterns)
        if (text.includes(pattern)) offenders.push(`${rel}: ${pattern}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("KDoc and OpenAPI keep only the V1 author model", () => {
  const kdoc = JSON.parse(
    readFileSync(join(repoRoot, "packages/kdoc-schema/schema.json"), "utf8"),
  );
  assert.equal(kdoc.properties.version.const, 1);
  const defs = Object.keys(kdoc.$defs);
  assert.equal(defs.includes("crossSiteDocumentRef"), false);
  assert.equal(defs.includes("crossSiteDocumentLink"), false);
  const publicationV2 = JSON.parse(
    readFileSync(
      join(repoRoot, "packages/publication-schema/schema-v2.json"),
      "utf8",
    ),
  );
  assert.equal(publicationV2.properties.version.const, 2);
  assert(publicationV2.required.includes("excerpts"));
  const openapi = readFileSync(join(repoRoot, "api/openapi.yaml"), "utf8");
  assert.equal(openapi.includes("cross-site-document-targets"), false);
  assert.equal(openapi.includes("listCrossSiteDocumentTargets"), false);
  const manifest = JSON.parse(
    readFileSync(join(repoRoot, "tools/codegen/manifest.json"), "utf8"),
  );
  assert.equal(
    Object.keys(manifest.inputs).includes(
      "packages/kdoc-schema/schema-v2.json",
    ),
    false,
  );
});
