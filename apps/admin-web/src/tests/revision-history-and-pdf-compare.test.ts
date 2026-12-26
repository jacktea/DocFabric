import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  computeBoardSubmitState,
  shouldCreateBoardSnapshotBeforeSubmit,
} from "../components/spaces/boardDocumentModel.ts";
import { buildPurePreviewPdfConfig } from "../components/spaces/pdfPreviewConfig.ts";

test("computeBoardSubmitState mirrors kdoc submitReady rules", () => {
  const firstDraft = computeBoardSubmitState({
    canEdit: true,
    isArchived: false,
    editorialState: "draft",
    approvedVersion: null,
    hasUnapprovedChanges: false,
    hasLocalDirty: false,
  });
  assert.equal(firstDraft.canSubmit, true);
  assert.equal(firstDraft.hasUnapprovedChanges, true);
  assert.equal(firstDraft.submitReady, true);

  const approvedClean = computeBoardSubmitState({
    canEdit: true,
    isArchived: false,
    editorialState: "approved",
    approvedVersion: 2,
    hasUnapprovedChanges: false,
    hasLocalDirty: false,
  });
  assert.equal(approvedClean.canSubmit, true);
  assert.equal(approvedClean.hasUnapprovedChanges, false);
  assert.equal(approvedClean.submitReady, false);
  assert.match(approvedClean.disabledReason, /#2/);

  const approvedWithSavedChanges = computeBoardSubmitState({
    canEdit: true,
    isArchived: false,
    editorialState: "approved",
    approvedVersion: 2,
    hasUnapprovedChanges: true,
    hasLocalDirty: false,
  });
  assert.equal(approvedWithSavedChanges.submitReady, true);

  const approvedWithUnsavedChanges = computeBoardSubmitState({
    canEdit: true,
    isArchived: false,
    editorialState: "approved",
    approvedVersion: 2,
    hasUnapprovedChanges: false,
    hasLocalDirty: true,
  });
  assert.equal(approvedWithUnsavedChanges.submitReady, true);

  const inReview = computeBoardSubmitState({
    canEdit: true,
    isArchived: false,
    editorialState: "in_review",
    approvedVersion: 1,
    hasUnapprovedChanges: true,
    hasLocalDirty: true,
  });
  assert.equal(inReview.canSubmit, false);
  assert.equal(inReview.submitReady, false);

  const archived = computeBoardSubmitState({
    canEdit: true,
    isArchived: true,
    editorialState: "approved",
    approvedVersion: 1,
    hasUnapprovedChanges: true,
    hasLocalDirty: true,
  });
  assert.equal(archived.canSubmit, false);
  assert.equal(archived.submitReady, false);
});

test("shouldCreateBoardSnapshotBeforeSubmit decides whether to auto-freeze a revision", () => {
  assert.equal(
    shouldCreateBoardSnapshotBeforeSubmit({
      latestVersion: null,
      latestSvgSha256: null,
      latestTitle: null,
      draftSvgSha256: "abc",
      draftTitle: "Board",
    }),
    true,
  );
  assert.equal(
    shouldCreateBoardSnapshotBeforeSubmit({
      latestVersion: 1,
      latestSvgSha256: "abc",
      latestTitle: "Board",
      draftSvgSha256: "abc",
      draftTitle: "Board",
    }),
    false,
  );
  assert.equal(
    shouldCreateBoardSnapshotBeforeSubmit({
      latestVersion: 1,
      latestSvgSha256: "abc",
      latestTitle: "Board",
      draftSvgSha256: "def",
      draftTitle: "Board",
    }),
    true,
  );
  assert.equal(
    shouldCreateBoardSnapshotBeforeSubmit({
      latestVersion: 1,
      latestSvgSha256: "abc",
      latestTitle: "Old",
      draftSvgSha256: "abc",
      draftTitle: "New",
    }),
    true,
  );
});

test("buildPurePreviewPdfConfig forwards rendering.pageBuffer when provided", () => {
  const defaultCfg = buildPurePreviewPdfConfig();
  assert.equal(defaultCfg.rendering, undefined);

  const compareCfg = buildPurePreviewPdfConfig({ pageBuffer: 1 });
  assert.equal(compareCfg.rendering?.pageBuffer, 1);
});

test("board, file, and PDF review views align with kdoc revision history and virtual split compare", () => {
  const spacesDir = path.resolve(import.meta.dirname, "../components/spaces");
  const boardSrc = fs.readFileSync(
    path.join(spacesDir, "BoardDocumentView.tsx"),
    "utf8",
  );
  const fileSrc = fs.readFileSync(
    path.join(spacesDir, "FileDocumentView.tsx"),
    "utf8",
  );
  const reviewSrc = fs.readFileSync(
    path.join(spacesDir, "FileReviewView.tsx"),
    "utf8",
  );
  const treeSrc = fs.readFileSync(
    path.join(spacesDir, "SpaceTreePanel.tsx"),
    "utf8",
  );

  // Unified RevisionHistoryModal usage and terminology.
  assert.match(boardSrc, /RevisionHistoryModal/);
  assert.doesNotMatch(boardSrc, /board-save-snapshot-btn/);
  assert.doesNotMatch(boardSrc, /board-history-sheet/);
  assert.match(boardSrc, /computeBoardSubmitState/);
  assert.match(boardSrc, /emitDocumentMutation/);
  assert.match(boardSrc, />修订历史</);

  // BoardDocumentView regressions: prefer live draft unapproved flag and keep designer strictly off during review.
  assert.match(
    boardSrc,
    /hasUnapprovedChanges:\s*draft\?\.hasUnapprovedChanges \?\? editorial\?\.hasUnapprovedChanges \?\? false/,
  );
  assert.match(
    boardSrc,
    /shouldLoadBoardDesigner\(\{\s*canEdit,\s*isArchived,\s*reviewMode: isReviewSurface,\s*\}\)/,
  );
  assert.match(boardSrc, /key="board-mode-review"/);
  assert.match(boardSrc, /key="board-mode-edit"/);
  assert.match(
    boardSrc,
    /container\.dataset\.testid !== "board-designer-host"/,
  );

  assert.match(fileSrc, /RevisionHistoryModal/);
  assert.doesNotMatch(fileSrc, /file-history-sheet/);
  assert.match(fileSrc, />修订历史</);

  // Tree status dots cover board and file unapproved changes alongside kdoc.
  assert.match(treeSrc, /node\.board\?\.hasUnapprovedChanges === true/);
  assert.match(
    treeSrc,
    /node\.file\.currentVersion !==\s*node\.file\.approvedVersion/,
  );

  // FileReviewView keeps fixed viewport height and split side-by-side compare.
  assert.match(reviewSrc, /flex h-full min-h-0 flex-col overflow-hidden/);
  assert.match(reviewSrc, /data-testid="file-review-split-view"/);
  assert.match(reviewSrc, /pageBuffer:\s*1/);
  assert.match(reviewSrc, /onScrollRatioChange/);
  assert.doesNotMatch(reviewSrc, /<select[\s>]/);
});
