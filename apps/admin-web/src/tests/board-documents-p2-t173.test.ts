import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  BOARD_MAX_NOTE_LENGTH,
  boardSaveStatusLabel,
  buildStandaloneBoardDesignerConfig,
  clampBoardZoom,
  safeBoardExportFilename,
  shouldLoadBoardDesigner,
} from "../components/spaces/boardDocumentModel.ts";
import { adaptCoreSpaceTreeNode } from "../services/coreAdapters.ts";
import { isLeafDocumentNode } from "../components/spaces/spaceTreeModel.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = join(testDir, "..");

test("shouldLoadBoardDesigner restricts designer runtime strictly to editable, unarchived, non-review mode", () => {
  assert.equal(
    shouldLoadBoardDesigner({
      canEdit: true,
      isArchived: false,
      reviewMode: false,
    }),
    true,
  );
  assert.equal(
    shouldLoadBoardDesigner({
      canEdit: false,
      isArchived: false,
      reviewMode: false,
    }),
    false,
  );
  assert.equal(
    shouldLoadBoardDesigner({
      canEdit: true,
      isArchived: true,
      reviewMode: false,
    }),
    false,
  );
  assert.equal(
    shouldLoadBoardDesigner({
      canEdit: true,
      isArchived: false,
      reviewMode: true,
    }),
    false,
  );
});

test("standalone board designer config disables built-in save/export and tracks theme mode", () => {
  const light = buildStandaloneBoardDesignerConfig("light");
  assert.equal(light.theme.mode, "light");
  assert.equal(light.commandBar.density, "compact");
  assert.equal(light.features.saveCommand, false);
  assert.equal(light.features.svgExport, false);
  assert.equal(light.features.pngExport, false);
  assert.equal(light.features.undoRedo, true);
  assert.equal(light.features.minimap, true);

  const dark = buildStandaloneBoardDesignerConfig("dark");
  assert.equal(dark.theme.mode, "dark");
});

test("board zoom clamping, export filenames, note limit, and save status labels behave deterministically", () => {
  assert.equal(clampBoardZoom(0.01), 0.25);
  assert.equal(clampBoardZoom(10), 4);
  assert.equal(clampBoardZoom(Number.NaN), 1);
  assert.equal(clampBoardZoom(1.5), 1.5);
  assert.equal(BOARD_MAX_NOTE_LENGTH, 500);

  assert.equal(
    safeBoardExportFilename("核心网关 / 架构:图", 3, "svg"),
    "核心网关-_-架构_图-v3.svg",
  );
  assert.equal(safeBoardExportFilename("   ", null, "png"), "board-draft.png");
  assert.equal(boardSaveStatusLabel("conflict"), "存在并发修改冲突");
  assert.equal(boardSaveStatusLabel("saved"), "草稿已保存");
});

test("adaptCoreSpaceTreeNode preserves board summary metadata and leaf node guard", () => {
  const boardSummary = {
    title: "System Map",
    draftVersion: "dv_1",
    draftWidthPx: 800,
    draftHeightPx: 600,
    draftUpdatedAt: "2026-12-23T02:00:00Z",
    draftUpdatedByUserId: "u_1",
    hasUnapprovedChanges: true,
    currentVersion: 2,
    editorialState: "in_review" as const,
    reviewVersion: 2,
    approvedVersion: 1,
    editorialVersion: "ev_1",
    assignedReviewerUserId: "u_2",
    assignedReviewerDisplayName: "Reviewer",
    assignedAt: "2026-12-23T02:05:00Z",
  };
  const node = adaptCoreSpaceTreeNode({
    nodeId: "bd_1",
    kind: "document",
    documentKind: "board",
    description: "Top level map",
    board: boardSummary,
    parentNodeId: null,
    position: 1,
    etag: '"e1"',
    name: null,
    documentId: "bd_1",
    ownerUserId: null,
    displayTitle: "System Map",
    missingRequestedLocale: false,
    editorialState: "in_review",
    variants: [],
  });
  assert.equal(node.documentKind, "board");
  assert.deepEqual(node.board, boardSummary);
  assert.equal(isLeafDocumentNode(node), true);
});

test("standalone board UI copy exposes zero forbidden internal engineering jargon", () => {
  const files = [
    join(adminSrcRoot, "components/spaces/BoardDocumentView.tsx"),
    join(adminSrcRoot, "components/spaces/CreateBoardDialog.tsx"),
    join(adminSrcRoot, "components/spaces/boardDocumentModel.ts"),
  ];
  const forbidden = /\b(AST|S3|WorkingCopy|Presigned)\b/;
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    const stringsOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    const chineseText = stringsOnly.match(/[\u4e00-\u9fff][^\n"'`<>]*/g) ?? [];
    for (const snippet of chineseText) {
      assert.equal(
        forbidden.test(snippet),
        false,
        `Forbidden internal term leaked in ${file}: ${snippet}`,
      );
      assert.equal(
        /\bSchema\b/i.test(snippet),
        false,
        `Forbidden term Schema leaked in ${file}: ${snippet}`,
      );
    }
  }
});

test("BoardDocumentView consumes schema-change detail.schema and flushes via dirtyBridgeRef before navigation", () => {
  const src = readFileSync(
    join(adminSrcRoot, "components/spaces/BoardDocumentView.tsx"),
    "utf8",
  );
  assert.match(
    src,
    /el\.addEventListener\("schema-change",\s*onSchemaChange\)/,
  );
  assert.match(src, /el\.addEventListener\("dirty-change",\s*onDirtyChange\)/);
  assert.match(src, /detail\?\.schema/);
  assert.doesNotMatch(src, /detail\?\.viewSchema/);
  assert.match(src, /dirtyBridgeRef\.current\s*=\s*bridge/);
  assert.match(
    src,
    /silentSaveNow:\s*\(\)\s*=>\s*flushDraftSaveRef\.current\(\)/,
  );
  assert.match(src, /viewSchemaToSvg/);

  const workspaceSrc = readFileSync(
    join(adminSrcRoot, "components/spaces/SpaceWorkspaceView.tsx"),
    "utf8",
  );
  assert.match(
    workspaceSrc,
    /<BoardDocumentView[\s\S]*?dirtyBridgeRef=\{dirtyBridgeRef\}/,
  );
});
