// P2-T101：全站 6 大对比入口全面接入 KdocDiffView 与 RevisionReview 真·专注全屏对比回归测试。
import { test } from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import {
  buildKdocDocumentDiff,
  inlineTextDiff,
} from "@docfabric/kdoc-diff/core";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return documentEditorSource(path.join(adminSrcRoot, relPath));
}

test("P2-T101 entry 1 (RevisionReview + ContentReviewWorkbench): unified KdocDiffView, title/audience diff, zenMode Sheet drawer, and read-only invariants", () => {
  const src = readAdminSrc("components/editor/RevisionReview.tsx");
  const workbench = readAdminSrc(
    "components/editor/ContentReviewWorkbench.tsx",
  );

  // 1) Legacy fragmented card diff helpers are completely retired
  assert.doesNotMatch(src, /\brenderDiffBlockContent\b/);
  assert.doesNotMatch(src, /\brenderLineDiffSnippet\b/);
  assert.doesNotMatch(src, /\bunchangedBlocks\b/);
  assert.doesNotMatch(src, /\bcompareRevisions\b/);

  // 2) RevisionReview delegates to ContentReviewWorkbench with previewHost & exact review target checks
  assert.match(src, /<ContentReviewWorkbench\b/);
  assert.match(src, /previewHost=\{previewHost\}/);
  assert.match(src, /createPreviewHost\(/);
  assert.match(src, /highlightInlineTarget/);
  assert.match(src, /targetRev\?\.revision === editorial\?\.reviewRevision/);
  assert.match(workbench, /只读对比审校/);
  assert.match(src, /隔离保护提示/);
  assert.doesNotMatch(src, /<KdocEditor\b/);
  assert.doesNotMatch(workbench, /<KdocEditor\b/);

  // 3) Unified KdocDiffView integration in ContentReviewWorkbench (via @docfabric/kdoc-diff)
  assert.match(
    workbench,
    /import \{[^}]*\bKdocDiffView\b[^}]*\} from "@docfabric\/kdoc-diff"/,
  );
  assert.match(workbench, /import "@docfabric\/kdoc-diff\/styles\.css";/);
  assert.match(workbench, /defaultViewMode="unified"/);
  assert.match(workbench, /viewMode=\{diffViewMode\}/);
  assert.match(workbench, /onViewModeChange=\{setDiffViewMode\}/);
  assert.match(workbench, /parseReviewViewParam\(initialView\)/);
  assert.match(
    workbench,
    /headerExtraViews=\{\[\s*\{\s*id:\s*"full",\s*label:\s*"只读全文"/,
  );
  assert.match(workbench, /highlightedBlockId=\{highlightBlockId\}/);
  assert.match(
    workbench,
    /highlightInlineTarget\?\.referenceType === "block_link"/,
  );
  assert.match(workbench, /block-inline-highlight/);
  assert.match(workbench, /previewHost=\{previewHost\}/);

  // 4) H1 inline title diff and audience change pill
  assert.match(workbench, /inlineTextDiff\(baseTitle, targetTitle\)/);
  assert.match(workbench, /className="kdoc-diff-del"/);
  assert.match(workbench, /className="kdoc-diff-ins"/);
  assert.match(workbench, /data-testid="revision-audience-diff"/);

  // 5) LayoutPreferenceProvider.zenMode controlled fullscreen + Sheet review drawer
  assert.match(workbench, /useLayoutPreferencesOptional/);
  assert.match(workbench, /isZenModeShortcut/);
  assert.match(workbench, /fullscreenMode="controlled"/);
  assert.match(workbench, /isFullscreen=\{zenMode\}/);
  assert.match(workbench, /onFullscreenChange=\{setZenMode\}/);
  assert.match(workbench, /data-testid="revision-zen-bar"/);
  assert.match(workbench, /data-testid="revision-review-drawer-toggle"/);
  assert.match(workbench, /data-testid="revision-review-drawer"/);
  assert.match(workbench, /<Sheet\s+open=\{reviewDrawerOpen\}/);
  assert.match(workbench, /setZenModeRef\.current\(false\)/);
});

test("P2-T101 entries 2-6: all five remaining diff entry points use unified ContentConflictDialog/ContentReviewWorkbench/KdocDiffView and frozen business rules", () => {
  const conflictDialog = readAdminSrc(
    "components/editor/ContentConflictDialog.tsx",
  );
  assert.match(
    conflictDialog,
    /import \{[^}]*\bKdocDiffView\b[^}]*\} from "@docfabric\/kdoc-diff"/,
  );
  assert.match(conflictDialog, /import "@docfabric\/kdoc-diff\/styles\.css";/);
  assert.match(conflictDialog, /<KdocDiffView[\s\S]*?defaultViewMode="split"/);
  assert.match(
    conflictDialog,
    /<KdocDiffView[\s\S]*?previewHost=\{previewHost\}/,
  );
  assert.match(conflictDialog, /手动复制完整本地草稿/);

  // Entry 2: DraftComparison
  const draftCmp = readAdminSrc("components/editor/DraftComparison.tsx");
  assert.match(draftCmp, /<ContentConflictDialog\b/);
  assert.match(draftCmp, /previewHost=\{previewHost\}/);
  assert.match(draftCmp, /s\.comparable/);
  assert.match(draftCmp, /重新加载前需确认丢弃本地输入/);

  const docEditor = readAdminSrc("components/editor/DocumentEditor.tsx");
  assert.match(
    docEditor,
    /<DraftComparison[\s\S]*?previewHost=\{previewHost\}/,
  );

  // Entry 3: DocumentAiModal
  const docAi = readAdminSrc("components/editor/DocumentAiModal.tsx");
  assert.match(
    docAi,
    /import \{[^}]*\bKdocDiffView\b[^}]*\} from "@docfabric\/kdoc-diff"/,
  );
  assert.match(docAi, /import "@docfabric\/kdoc-diff\/styles\.css";/);
  assert.match(docAi, /<KdocDiffView[\s\S]*?defaultViewMode="unified"/);
  assert.match(docAi, /<KdocDiffView[\s\S]*?enableSimilarityMatch/);
  assert.match(
    docAi,
    /<KdocDiffView[\s\S]*?previewHost=\{fallbackPreviewHost\}/,
  );
  assert.match(docAi, /<TabsTrigger value="read">效果预览<\/TabsTrigger>/);
  assert.match(docAi, /<TabsTrigger value="diff">修改对比<\/TabsTrigger>/);
  assert.match(docAi, /Ctrl\/Cmd \+ Z/);

  // Entry 4: VariantTranslationModal
  const translation = readAdminSrc(
    "components/editor/VariantTranslationModal.tsx",
  );
  assert.match(
    translation,
    /import \{[^}]*\bKdocDiffView\b[^}]*\} from "@docfabric\/kdoc-diff"/,
  );
  assert.match(translation, /import "@docfabric\/kdoc-diff\/styles\.css";/);
  assert.match(translation, /<KdocDiffView[\s\S]*?defaultViewMode="split"/);
  assert.match(
    translation,
    /<KdocDiffView[\s\S]*?previewHost=\{fallbackPreviewHost\}/,
  );
  assert.match(translation, /expectedApprovedRevision/);
  assert.match(translation, /basisEtag/);

  // Entry 5: FaqEditorView (unified ContentReviewWorkbench + ContentConflictDialog)
  const faq = readAdminSrc("components/faqs/FaqEditorView.tsx");
  assert.match(faq, /<ContentReviewWorkbench[\s\S]*?entityKind="faq"/);
  assert.match(
    faq,
    /<ContentReviewWorkbench[\s\S]*?previewHost=\{previewHost\}/,
  );
  assert.match(
    faq,
    /<ContentConflictDialog[\s\S]*?previewHost=\{previewHost\}/,
  );
  assert.match(faq, /FAQ_ANSWER_RESTRICTION/);

  // Entry 6: SnippetEditorView (unified ContentReviewWorkbench + ContentConflictDialog + SnippetEditorSession)
  const snippetSrc = readAdminSrc("components/snippets/SnippetEditorView.tsx");
  const snippetSessionSrc = readAdminSrc("editor/snippetEditorSession.ts");
  assert.match(
    snippetSrc,
    /<ContentReviewWorkbench[\s\S]*?entityKind="snippet"/,
  );
  assert.match(
    snippetSrc,
    /<ContentReviewWorkbench[\s\S]*?mode:\s*"approve_only"/,
  );
  assert.match(
    snippetSrc,
    /<ContentReviewWorkbench[\s\S]*?previewHost=\{previewHost\}/,
  );
  assert.match(
    snippetSrc,
    /<ContentConflictDialog[\s\S]*?previewHost=\{previewHost\}/,
  );
  assert.match(snippetSrc, /session\.approveReview\(/);
  assert.match(snippetSessionSrc, /approveSnippetRevision/);
  assert.match(snippetSrc, /sameBasis/);
});

test("P2-T101 dark theme KDoc token bridge covers diff body, editor workspace, and dialog content", () => {
  const css = readAdminSrc("index.css");
  const block = css.match(
    /\[data-console-appearance="dark"\]\s+\.document-editor\s+\.editor-page\s+\.kdoc-body[^{]*\{[\s\S]*?\n\}/,
  );
  assert.ok(block, "dark KDoc token bridge must exist");
  assert.match(
    block[0],
    /\[data-console-appearance="dark"\]\s+\.kdoc-diff-body\.kdoc-body/,
  );
  assert.match(
    block[0],
    /\[data-console-appearance="dark"\]\s+\.editor-workspace\s+\.kdoc-body/,
  );
  assert.match(
    block[0],
    /\[data-console-appearance="dark"\]\s+\[data-slot="dialog-content"\]\s+\.kdoc-body/,
  );
});

test("P2-T101 RevisionReview fixture data converts cleanly through kdocToTiptap + buildKdocDocumentDiff", async () => {
  const service = new FixtureEditorService("review");
  await service.load("doc-1", "zh-CN");
  const rev23 = await service.getRevision("doc-1", "zh-CN", 23);
  const rev24 = await service.getRevision("doc-1", "zh-CN", 24);
  assert(rev23 && rev24);

  const leftConverted = kdocToTiptap(rev23.body);
  const rightConverted = kdocToTiptap(rev24.body);
  assert.equal(leftConverted.ok, true);
  assert.equal(rightConverted.ok, true);

  const leftBlocks = (
    leftConverted.ok ? (leftConverted.value.content ?? []) : []
  ) as JSONContent[];
  const rightBlocks = (
    rightConverted.ok ? (rightConverted.value.content ?? []) : []
  ) as JSONContent[];

  const diff = buildKdocDocumentDiff(leftBlocks, rightBlocks, {
    enableSimilarityMatch: true,
    collapseUnchanged: true,
  });
  assert.ok(diff.stats.modified >= 1);
  assert.ok(diff.stats.added >= 1);
  assert.ok(diff.stats.removed >= 1);
  assert.ok(
    diff.blocks.some(
      (b) => b.blockId === "sso-del-1" && b.status === "removed",
    ),
  );
  assert.ok(
    diff.blocks.some(
      (b) => b.blockId === "sso-mod-1" && b.status === "modified",
    ),
  );
  assert.ok(
    diff.blocks.some(
      (b) => b.blockId === "sso-add-code" && b.status === "added",
    ),
  );
  const titleSpans = inlineTextDiff(rev23.title, rev24.title);
  assert.ok(titleSpans === null || Array.isArray(titleSpans));
});
