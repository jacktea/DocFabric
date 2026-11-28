// P2-T101：全站 6 大对比入口全面接入 KdocDiffView 与 RevisionReview 真·专注全屏对比回归测试。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import {
  buildKdocDocumentDiff,
  inlineTextDiff,
} from "@docfabric/kdoc-editor/core";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("P2-T101 entry 1 (RevisionReview): unified KdocDiffView, title/audience diff, zenMode Sheet drawer, and read-only invariants", () => {
  const src = readAdminSrc("components/editor/RevisionReview.tsx");

  // 1) Legacy fragmented card diff helpers are completely retired
  assert.doesNotMatch(src, /\brenderDiffBlockContent\b/);
  assert.doesNotMatch(src, /\brenderLineDiffSnippet\b/);
  assert.doesNotMatch(src, /\bunchangedBlocks\b/);
  assert.doesNotMatch(src, /\bcompareRevisions\b/);

  // 2) Unified KdocDiffView integration with four-state view switching & deep-link support
  assert.match(
    src,
    /import \{ KdocDiffView \} from "@docfabric\/kdoc-editor\/react"/,
  );
  assert.match(src, /defaultViewMode="unified"/);
  assert.match(src, /viewMode=\{diffViewMode\}/);
  assert.match(src, /onViewModeChange=\{setDiffViewMode\}/);
  assert.match(src, /parseReviewViewParam\(initialView\)/);
  assert.match(
    src,
    /headerExtraViews=\{\[\s*\{\s*id:\s*"full",\s*label:\s*"只读全文"/,
  );
  assert.match(src, /highlightedBlockId=\{highlightBlockId\}/);
  assert.match(src, /highlightInlineTarget\?\.referenceType === "block_link"/);
  assert.match(src, /block-inline-highlight/);
  assert.match(src, /previewHost=\{previewHost\}/);
  assert.match(src, /createPreviewHost\(/);

  // 3) H1 inline title diff and audience change pill
  assert.match(src, /inlineTextDiff\(baseTitle, targetTitle\)/);
  assert.match(src, /className="kdoc-diff-del"/);
  assert.match(src, /className="kdoc-diff-ins"/);
  assert.match(src, /data-testid="revision-audience-diff"/);

  // 4) LayoutPreferenceProvider.zenMode controlled fullscreen + Sheet review drawer
  assert.match(src, /useLayoutPreferencesOptional/);
  assert.match(src, /isZenModeShortcut/);
  assert.match(src, /fullscreenMode="controlled"/);
  assert.match(src, /isFullscreen=\{zenMode\}/);
  assert.match(src, /onFullscreenChange=\{setZenMode\}/);
  assert.match(src, /data-testid="revision-zen-bar"/);
  assert.match(src, /data-testid="revision-review-drawer-toggle"/);
  assert.match(src, /data-testid="revision-review-drawer"/);
  assert.match(src, /<Sheet\s+open=\{reviewDrawerOpen\}/);
  assert.match(src, /setZenModeRef\.current\(false\)/);

  // 5) Preserves frozen read-only & isolation boundaries
  assert.match(src, /只读对比审校/);
  assert.match(src, /隔离保护提示/);
  assert.match(src, /targetRev\?\.revision === editorial\?\.reviewRevision/);
  assert.doesNotMatch(src, /<KdocEditor\b/);
});

test("P2-T101 entries 2-6: all five remaining diff entry points configure defaultViewMode, previewHost, and frozen business rules", () => {
  // Entry 2: DraftComparison
  const draftCmp = readAdminSrc("components/editor/DraftComparison.tsx");
  assert.match(draftCmp, /<KdocDiffView[\s\S]*?defaultViewMode="split"/);
  assert.match(draftCmp, /<KdocDiffView[\s\S]*?previewHost=\{previewHost\}/);
  assert.match(draftCmp, /s\.comparable/);
  assert.match(draftCmp, /保存不会生成 Revision/);
  assert.match(draftCmp, /手动复制完整本地草稿/);

  const docEditor = readAdminSrc("components/editor/DocumentEditor.tsx");
  assert.match(
    docEditor,
    /<DraftComparison[\s\S]*?previewHost=\{previewHost\}/,
  );

  // Entry 3: DocumentAiModal
  const docAi = readAdminSrc("components/editor/DocumentAiModal.tsx");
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
  assert.match(translation, /<KdocDiffView[\s\S]*?defaultViewMode="split"/);
  assert.match(
    translation,
    /<KdocDiffView[\s\S]*?previewHost=\{fallbackPreviewHost\}/,
  );
  assert.match(translation, /expectedApprovedRevision/);
  assert.match(translation, /basisEtag/);

  // Entry 5: FaqEditorView (all 3 KdocDiffView usages)
  const faq = readAdminSrc("components/faqs/FaqEditorView.tsx");
  const faqDiffMatches = faq.match(/<KdocDiffView\b[\s\S]*?\/>/g) ?? [];
  assert.equal(
    faqDiffMatches.length,
    3,
    "FaqEditorView must have exactly 3 KdocDiffView usages",
  );
  for (const snippet of faqDiffMatches) {
    assert.match(snippet, /defaultViewMode="unified"/);
    assert.match(snippet, /previewHost=\{previewHost\}/);
  }
  assert.match(faq, /FAQ_ANSWER_RESTRICTION/);

  // Entry 6: SnippetEditorView (both 2 KdocDiffView usages)
  const snippetSrc = readAdminSrc("components/snippets/SnippetEditorView.tsx");
  const snippetDiffMatches =
    snippetSrc.match(/<KdocDiffView\b[\s\S]*?\/>/g) ?? [];
  assert.equal(
    snippetDiffMatches.length,
    2,
    "SnippetEditorView must have exactly 2 KdocDiffView usages",
  );
  for (const block of snippetDiffMatches) {
    assert.match(block, /defaultViewMode="unified"/);
    assert.match(block, /previewHost=\{previewHost\}/);
  }
  assert.match(snippetSrc, /approveSnippetRevision/);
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
