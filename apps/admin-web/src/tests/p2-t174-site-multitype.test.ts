import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { documentEditorSource } from "./documentEditorSource.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return documentEditorSource(path.join(adminSrcRoot, relPath));
}

const FORBIDDEN_INTERNAL_JARGON = /\b(?:AST|S3|WorkingCopy|Schema|Git|PR|CI)\b/;

test("P2-T174: Site settings expose includeNonKdocFiles toggle defaulting to true without internal jargon", () => {
  const management = readAdminSrc("components/sites/SiteManagementView.tsx");
  assert.match(management, /id="site-include-non-kdoc-files"/);
  assert.match(management, /包含非 KDoc 文件/);
  assert.match(management, /draft\.includeNonKdocFiles\s*\?\?\s*true/);
  assert.match(management, /patch\(\s*"includeNonKdocFiles"/);
  assert.match(
    management,
    /includeNonKdocFiles:\s*draft\.includeNonKdocFiles\s*\?\?\s*true/,
  );

  // Ensure the new toggle block copy stays free of internal technical jargon.
  const start = management.indexOf("site-include-non-kdoc-files");
  assert.ok(start > 0);
  const block = management.slice(Math.max(0, start - 200), start + 700);
  assert.doesNotMatch(block, FORBIDDEN_INTERNAL_JARGON);
});

test("P2-T174: Sources preview and snapshot confirmation surface non-KDoc build hints cleanly", () => {
  const sources = readAdminSrc("components/sites/SiteSourcesTab.tsx");
  assert.match(sources, /includeNonKdocFiles/);
  assert.match(sources, /100 MiB/);
  assert.match(sources, /已批准/);
  const srcStart = sources.indexOf('data-testid="site-non-kdoc-hint"');
  assert.ok(srcStart > 0);
  assert.doesNotMatch(
    sources.slice(Math.max(0, srcStart - 100), srcStart + 650),
    FORBIDDEN_INTERNAL_JARGON,
  );

  const publication = readAdminSrc("components/sites/SitePublicationTab.tsx");
  assert.match(publication, /includeNonKdocFiles/);
  assert.match(publication, /100 MiB/);
  const pubStart = publication.indexOf(
    'data-testid="pub-snapshot-non-kdoc-hint"',
  );
  assert.ok(pubStart > 0);
  assert.doesNotMatch(
    publication.slice(Math.max(0, pubStart - 100), pubStart + 500),
    FORBIDDEN_INTERNAL_JARGON,
  );
});

test("P2-T174: fixture site draft defaults includeNonKdocFiles to true", () => {
  const fixture = readAdminSrc("fixtures/services/siteServiceFixture.ts");
  assert.match(fixture, /includeNonKdocFiles:\s*true/);
});
