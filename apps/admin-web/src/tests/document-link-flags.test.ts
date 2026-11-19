import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDocumentLinkFlagEnabled } from "../editor/documentReference.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("isDocumentLinkFlagEnabled defaults to true and respects explicit false/0 opt-out", () => {
  for (const raw of [undefined, null, "", "   ", "true", "TRUE", "1"]) {
    assert.equal(
      isDocumentLinkFlagEnabled(raw),
      true,
      `expected ${JSON.stringify(raw)} to enable link entry`,
    );
  }
  for (const raw of ["false", "FALSE", " false ", "0", " 0 "]) {
    assert.equal(
      isDocumentLinkFlagEnabled(raw),
      false,
      `expected ${JSON.stringify(raw)} to disable link entry`,
    );
  }
});

test("inline and cross-site editor hooks use static import.meta.env flags with HttpEditorService guard", () => {
  const inlineSrc = readAdminSrc(
    "components/editor/useInlineDocumentLinks.tsx",
  );
  assert.match(
    inlineSrc,
    /isDocumentLinkFlagEnabled\(\s*import\.meta\.env\.VITE_DOCFABRIC_INLINE_DOCUMENT_LINKS,?\s*\)/,
  );
  assert.match(inlineSrc, /service instanceof HttpEditorService/);

  const crossSiteSrc = readAdminSrc(
    "components/editor/useCrossSiteDocumentLinks.tsx",
  );
  assert.match(
    crossSiteSrc,
    /isDocumentLinkFlagEnabled\(\s*import\.meta\.env\.VITE_DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS,?\s*\)/,
  );
  assert.match(crossSiteSrc, /service instanceof HttpEditorService/);
});
