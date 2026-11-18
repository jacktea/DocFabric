import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const adminRoot = resolve(import.meta.dirname, "../..");

function readAdmin(relPath: string): string {
  return readFileSync(resolve(adminRoot, relPath), "utf8");
}

test("P2-T065: RevisionReview and DraftComparison migrate off legacy Icon/EditorDialog shims and preserve KdocDiffView boundary", () => {
  const reviewSrc = readAdmin("src/components/editor/RevisionReview.tsx");
  assert.doesNotMatch(reviewSrc, /from\s+["']\.\.\/common\/Icon/);
  assert.doesNotMatch(reviewSrc, /from\s+["']\.\.\/common\/OverlayDialog/);
  assert.match(reviewSrc, /from\s+["']@docfabric\/ui["']/);
  assert.match(reviewSrc, /from\s+["']\.\.\/patterns\/index\.ts["']/);
  assert.match(
    reviewSrc,
    /targetRev\?\.revision === editorial\?\.reviewRevision/,
  );

  const draftCmpSrc = readAdmin("src/components/editor/DraftComparison.tsx");
  assert.doesNotMatch(draftCmpSrc, /\bEditorDialog\b/);
  assert.match(draftCmpSrc, /KdocDiffView/);
  assert.match(draftCmpSrc, /ModalDialog/);
  assert.doesNotMatch(draftCmpSrc, /\bdiffKdocBlocks\b/);
});

test("P2-T065: all three editors replace native confirm/window.confirm with ConfirmAction AlertDialog and enforce same-basis conflict rules", () => {
  const editorFiles = [
    "src/components/editor/DocumentEditor.tsx",
    "src/components/faqs/FaqEditorView.tsx",
    "src/components/snippets/SnippetEditorView.tsx",
  ];
  for (const relPath of editorFiles) {
    const src = readAdmin(relPath);
    assert.doesNotMatch(
      src,
      /\bwindow\.confirm\s*\(|\bconfirm\s*\(/,
      `${relPath} must use ConfirmAction (AlertDialog) instead of native confirm()`,
    );
    assert.match(src, /ConfirmAction/);
  }

  const faqSrc = readAdmin("src/components/faqs/FaqEditorView.tsx");
  assert.match(faqSrc, /sameBasis/);
  assert.match(faqSrc, /KdocDiffView/);
  assert.match(faqSrc, /discardConfirmMode/);

  const snippetSrc = readAdmin("src/components/snippets/SnippetEditorView.tsx");
  assert.match(snippetSrc, /sameBasis/);
  assert.match(snippetSrc, /KdocDiffView/);
  assert.match(snippetSrc, /discardConfirmOpen/);
});
