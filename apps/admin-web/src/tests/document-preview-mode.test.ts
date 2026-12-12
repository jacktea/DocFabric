import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exitPreviewHash, parsePreviewMode } from "../editor/previewMode.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return documentEditorSource(path.join(srcRoot, relPath));
}

test("DocumentEditor exposes interactive preview toggle, Esc exit, and full read-only guards", () => {
  const src = readSrc("components/editor/DocumentEditor.tsx");
  const actionBarSrc = readSrc("components/editor/ContentEditorActionBar.tsx");

  // Dual-source preview state (interactive toggle + URL mode=preview deep link)
  assert.match(src, /localPreviewMode/);
  assert.match(src, /hashPreviewMode/);
  assert.match(
    src,
    /const previewMode = localPreviewMode \|\| hashPreviewMode/,
  );
  assert.match(src, /<ContentEditorActionBar\b/);
  assert.match(src, /<ContentEditorPreviewBanner\b/);
  assert.match(actionBarSrc, /data-testid="editor-preview-toggle"/);
  assert.match(actionBarSrc, /aria-pressed=\{previewMode\}/);
  assert.match(actionBarSrc, /data-testid="preview-banner"/);

  // Properties panel & move/governance controls must stay read-only in previewMode
  assert.match(src, /onOpenMoveModal && s\.writable && !previewMode/);
  assert.match(src, /disabled=\{!s\.writable \|\| s\.busy \|\| previewMode\}/);
  assert.match(src, /disabled=\{!s\.writable \|\| govBusy \|\| previewMode\}/);
  assert.match(
    src,
    /disabled=\{\s*!s\.writable \|\| !governanceDirty \|\| govBusy \|\| previewMode\s*\}/,
  );
  assert.match(
    src,
    /s\.writable &&\s*!previewMode &&\s*ref\?\.kind === "image"/,
  );

  // External image import wired across all three editors
  for (const editorFile of [
    "components/editor/DocumentEditor.tsx",
    "components/faqs/FaqEditorView.tsx",
    "components/snippets/SnippetEditorView.tsx",
  ]) {
    const content = readSrc(editorFile);
    assert.match(
      content,
      /importExternalImage=\{/,
      `${editorFile} must wire importExternalImage to KdocEditor`,
    );
  }
});

test("previewMode hash helpers stay compatible with interactive preview exit", () => {
  const hash =
    "#/projects/p1/spaces/s1/docs/d1?locale=zh-CN&mode=preview&blockId=b_123";
  assert.equal(parsePreviewMode(hash), true);
  const exited = exitPreviewHash(hash);
  assert.equal(parsePreviewMode(exited), false);
  assert.equal(
    exited,
    "#/projects/p1/spaces/s1/docs/d1?locale=zh-CN&blockId=b_123",
  );
});
