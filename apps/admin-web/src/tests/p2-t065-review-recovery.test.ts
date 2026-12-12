import { test } from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import { resolve } from "node:path";

const adminRoot = resolve(import.meta.dirname, "../..");

function readAdmin(relPath: string): string {
  return documentEditorSource(resolve(adminRoot, relPath));
}

test("P2-T065: RevisionReview, DraftComparison, and shared workbench/conflict dialogs migrate off legacy shims and preserve KdocDiffView boundary", () => {
  const reviewSrc = readAdmin("src/components/editor/RevisionReview.tsx");
  const workbenchSrc = readAdmin(
    "src/components/editor/ContentReviewWorkbench.tsx",
  );
  assert.doesNotMatch(reviewSrc, /from\s+["']\.\.\/common\/Icon/);
  assert.doesNotMatch(reviewSrc, /from\s+["']\.\.\/common\/OverlayDialog/);
  assert.match(workbenchSrc, /from\s+["']@docfabric\/ui["']/);
  assert.match(reviewSrc, /from\s+["']\.\.\/patterns\/index\.ts["']/);
  assert.match(
    reviewSrc,
    /targetRev\?\.revision === editorial\?\.reviewRevision/,
  );

  const draftCmpSrc = readAdmin("src/components/editor/DraftComparison.tsx");
  const conflictSrc = readAdmin(
    "src/components/editor/ContentConflictDialog.tsx",
  );
  assert.doesNotMatch(draftCmpSrc, /\bEditorDialog\b/);
  assert.match(draftCmpSrc, /ContentConflictDialog/);
  assert.match(conflictSrc, /KdocDiffView/);
  assert.match(conflictSrc, /ModalDialog/);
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
  assert.match(faqSrc, /ContentConflictDialog/);
  assert.match(faqSrc, /discardConfirmMode/);

  const snippetSrc = readAdmin("src/components/snippets/SnippetEditorView.tsx");
  assert.match(snippetSrc, /sameBasis/);
  assert.match(snippetSrc, /ContentConflictDialog/);
  assert.match(snippetSrc, /discardConfirmOpen/);
});

test("DocumentEditor secondary modals use ModalDialog panel body/footer instead of flushBody EditorModalFrame", () => {
  const docEditorSrc = readAdmin("src/components/editor/DocumentEditor.tsx");
  assert.doesNotMatch(docEditorSrc, /\bEditorModalFrame\b/);

  const flushMatches = docEditorSrc.match(/\bflushBody\b/g) ?? [];
  assert.equal(
    flushMatches.length,
    1,
    "flushBody may only be used for EditReferenceForm which supplies its own DialogBody and DialogFooter",
  );
  assert.match(
    docEditorSrc,
    /modal === "edit_reference"[\s\S]*?<ModalDialog[\s\S]*?\bflushBody\b[\s\S]*?<EditReferenceForm/,
  );

  for (const title of [
    "提交精确修订审核",
    "归档当前语言文档",
    "选择目标文档语言",
  ]) {
    const titleNeedle = `title="${title}"`;
    const titleIdx = docEditorSrc.indexOf(titleNeedle);
    assert.notEqual(titleIdx, -1, `Modal "${title}" not found`);
    const openIdx = docEditorSrc.lastIndexOf("<ModalDialog", titleIdx);
    assert.notEqual(openIdx, -1, `Modal "${title}" must use <ModalDialog>`);
    const nextModalIdx = docEditorSrc.indexOf("<ModalDialog", titleIdx);
    const footerIdx = docEditorSrc.indexOf("footer={", titleIdx);
    assert.ok(
      footerIdx !== -1 && (nextModalIdx === -1 || footerIdx < nextModalIdx),
      `Modal "${title}" must render with <ModalDialog ... footer={...}>`,
    );
    const propsBeforeFooter = docEditorSrc.slice(openIdx, footerIdx);
    assert.match(
      propsBeforeFooter,
      /layout="panel"/,
      `Modal "${title}" must use layout="panel"`,
    );
    assert.doesNotMatch(
      propsBeforeFooter,
      /\bflushBody\b/,
      `Modal "${title}" must not set flushBody`,
    );
  }

  for (const modalPath of [
    "src/components/editor/AddLocaleVariantModal.tsx",
    "src/components/editor/DuplicateDocumentModal.tsx",
  ]) {
    const modalSrc = readAdmin(modalPath);
    assert.match(modalSrc, /layout="panel"/);
    assert.doesNotMatch(modalSrc, /\bEditorModalFrame\b/);
  }
});

test("Admin layout polish: padded RevisionReview Sections, auto-height multi-line Buttons, no nested FilterToolbar Cards, and no collection-picker prose", () => {
  const reviewSrc = readAdmin("src/components/editor/RevisionReview.tsx");
  assert.doesNotMatch(reviewSrc, /variant="flush"/);
  assert.doesNotMatch(reviewSrc, /✓ 已批准|↩ 已退回/);

  const docEditorSrc = readAdmin("src/components/editor/DocumentEditor.tsx");
  assert.doesNotMatch(docEditorSrc, /collection_picker|add_locale_gap/);
  assert.match(docEditorSrc, /editor-properties-location/);

  for (const pickerPath of [
    "src/components/editor/DocumentReferencePicker.tsx",
  ]) {
    const pickerSrc = readAdmin(pickerPath);
    const btnLine = pickerSrc
      .split("\n")
      .find(
        (line) =>
          line.includes("flex-col items-start") &&
          line.includes("hover:bg-secondary"),
      );
    assert.ok(btnLine, `${pickerPath} must contain candidate list button`);
    assert.match(btnLine, /\bh-auto\b/);
    assert.match(btnLine, /\bwhitespace-normal\b/);
  }

  for (const listPath of [
    "src/components/api/ApiDefinitionManagementView.tsx",
    "src/components/sites/SiteManagementView.tsx",
  ]) {
    const listSrc = readAdmin(listPath);
    assert.doesNotMatch(
      listSrc,
      /<section\s+className="space-y-3 rounded-xl border[\s\S]*?<FilterToolbar/,
      `${listPath} must not wrap FilterToolbar inside another bordered card section`,
    );
  }

  const spaceListSrc = readAdmin("src/components/spaces/SpaceListView.tsx");
  assert.doesNotMatch(
    spaceListSrc,
    /listSpaces\/listCollections\/listProjectDocuments/,
  );
});
