import { test } from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return documentEditorSource(path.join(adminSrcRoot, relPath));
}

test("Document, FAQ, and Snippet share one unified authoring, preview, history, conflict, and review UI shell", () => {
  const docSrc = readAdminSrc("components/editor/DocumentEditor.tsx");
  const revisionReviewSrc = readAdminSrc(
    "components/editor/RevisionReview.tsx",
  );
  const draftCmpSrc = readAdminSrc("components/editor/DraftComparison.tsx");
  const faqSrc = readAdminSrc("components/faqs/FaqEditorView.tsx");
  const snippetSrc = readAdminSrc("components/snippets/SnippetEditorView.tsx");

  const actionBarSrc = readAdminSrc(
    "components/editor/ContentEditorActionBar.tsx",
  );
  const headerSrc = readAdminSrc("components/editor/ContentEditorHeader.tsx");
  const historySrc = readAdminSrc("components/editor/RevisionHistoryModal.tsx");
  const conflictSrc = readAdminSrc(
    "components/editor/ContentConflictDialog.tsx",
  );
  const workbenchSrc = readAdminSrc(
    "components/editor/ContentReviewWorkbench.tsx",
  );

  // All 3 editors mount the unified action bar, preview banner, canvas header, and revision history modal
  for (const [name, src] of [
    ["DocumentEditor", docSrc],
    ["FaqEditorView", faqSrc],
    ["SnippetEditorView", snippetSrc],
  ] as const) {
    assert.match(
      src,
      /<ContentEditorActionBar\b/,
      `${name} must use ContentEditorActionBar`,
    );
    assert.match(
      src,
      /<ContentEditorPreviewBanner\b/,
      `${name} must use ContentEditorPreviewBanner`,
    );
    assert.match(
      src,
      /<ContentEditorHeader\b/,
      `${name} must use ContentEditorHeader`,
    );
    assert.match(
      src,
      /<RevisionHistoryModal\b/,
      `${name} must use RevisionHistoryModal`,
    );
    assert.match(
      src,
      /compareDraftAction=\{/,
      `${name} must expose draft comparison entry in ContentEditorHeader`,
    );
    assert.match(
      src,
      /pendingReviewAction=\{/,
      `${name} must expose pending revision review entry in ContentEditorHeader`,
    );
    assert.match(
      src,
      /reviewAction=\{/,
      `${name} must expose reviewAction in ContentEditorActionBar`,
    );
    assert.match(
      src,
      /event\.key === "Escape"/,
      `${name} must support Esc exit in preview mode`,
    );
  }

  // Unified ActionBar & PreviewBanner invariants
  assert.match(actionBarSrc, /data-testid="editor-preview-toggle"/);
  assert.match(actionBarSrc, /<span>修订历史<\/span>/);
  assert.match(actionBarSrc, /<span>更多<\/span>/);
  assert.match(actionBarSrc, /保存草稿/);
  assert.match(actionBarSrc, /<span>提交审核<\/span>/);
  assert.match(actionBarSrc, /data-testid="preview-banner"/);
  assert.match(actionBarSrc, /退出预览 \(Esc\)/);

  // Unified Header invariants
  assert.match(headerSrc, /<StatusBadge\b/);
  assert.match(headerSrc, /compareDraftAction\.label \?\? "对比差异"/);

  // Unified HistoryModal routes to full-page review workbench (no cramped inline diff/preview boxes)
  assert.match(historySrc, /<span>审阅差异<\/span>/);
  assert.match(historySrc, /<span>查看全文<\/span>/);
  assert.doesNotMatch(historySrc, /<KdocDiffView\b/);
  assert.doesNotMatch(historySrc, /<KdocEditor\b/);

  // Unified ConflictDialog invariants
  assert.match(conflictSrc, /defaultViewMode="split"/);
  assert.match(conflictSrc, /重新加载服务器草稿/);
  assert.match(conflictSrc, /复制本地内容/);
  assert.match(conflictSrc, /返回编辑器（保留本地内容）/);
  assert.match(conflictSrc, /已核对，用本地内容替换服务器草稿/);
  assert.match(draftCmpSrc, /<ContentConflictDialog\b/);
  assert.match(faqSrc, /<ContentConflictDialog\b/);
  assert.match(snippetSrc, /<ContentConflictDialog\b/);

  // Unified full-page ReviewWorkbench invariants & domain-specific rules
  assert.match(revisionReviewSrc, /<ContentReviewWorkbench\b/);
  assert.match(faqSrc, /<ContentReviewWorkbench[\s\S]*?entityKind="faq"/);
  assert.match(
    faqSrc,
    /decisionPanel=\{\{[\s\S]*?mode:\s*"approve_and_return"/,
  );
  assert.match(
    snippetSrc,
    /<ContentReviewWorkbench[\s\S]*?entityKind="snippet"/,
  );
  assert.match(snippetSrc, /decisionPanel=\{\{[\s\S]*?mode:\s*"approve_only"/);
  assert.match(
    workbenchSrc,
    /decisionPanel\.mode === "approve_and_return" &&[\s\S]*?退回修改/,
  );

  // Domain boundaries stay intact
  assert.match(faqSrc, /FAQ_ANSWER_RESTRICTION/);
  assert.match(faqSrc, /allowLinkedRef=\{false\}/);
  assert.match(snippetSrc, /excludeSnippetId=\{snippetId\}/);
  assert.match(snippetSrc, /<SnippetBodyPreview\b/);
  assert.doesNotMatch(faqSrc, /QUESTION · 纯文本/);
  assert.doesNotMatch(faqSrc, /ANSWER · 结构化内容/);
});
