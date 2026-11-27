import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SPACE_TREE_WIDTH,
  MAX_SPACE_TREE_WIDTH,
  MIN_SPACE_TREE_WIDTH,
  SPACE_TREE_KEYBOARD_STEP,
  computeDraggedSpaceTreeWidth,
  computeSteppedSpaceTreeWidth,
} from "../components/layout/layoutPreferenceModel.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(srcRoot, relPath), "utf8");
}

test("space tree resize model: clamps pointer drags to [200, 380] and steps keyboard adjustments by 16px", () => {
  assert.equal(MIN_SPACE_TREE_WIDTH, 200);
  assert.equal(MAX_SPACE_TREE_WIDTH, 380);
  assert.equal(DEFAULT_SPACE_TREE_WIDTH, 256);
  assert.equal(SPACE_TREE_KEYBOARD_STEP, 16);

  // Pointer drag real-time clamping
  assert.equal(computeDraggedSpaceTreeWidth(256, 44), 300);
  assert.equal(computeDraggedSpaceTreeWidth(256, 300), 380);
  assert.equal(computeDraggedSpaceTreeWidth(256, -200), 200);
  assert.equal(computeDraggedSpaceTreeWidth(256, 12.6), 269);
  assert.equal(computeDraggedSpaceTreeWidth(256, Number.NaN), 256);

  // Keyboard stepping (ArrowLeft / ArrowRight by 16px, Home / End bounds)
  assert.equal(computeSteppedSpaceTreeWidth(256, "ArrowLeft"), 240);
  assert.equal(computeSteppedSpaceTreeWidth(256, "ArrowRight"), 272);
  assert.equal(computeSteppedSpaceTreeWidth(204, "ArrowLeft"), 200);
  assert.equal(computeSteppedSpaceTreeWidth(372, "ArrowRight"), 380);
  assert.equal(computeSteppedSpaceTreeWidth(256, "Home"), 200);
  assert.equal(computeSteppedSpaceTreeWidth(256, "End"), 380);
  assert.equal(computeSteppedSpaceTreeWidth(256, "Enter"), null);
  assert.equal(computeSteppedSpaceTreeWidth(256, "Tab"), null);
});

test("SpaceWorkspaceView: renders dual-mode header (44px compact workspace bar vs full DetailHeader+DetailTabs) without bypassing Dirty Guard", () => {
  const workspaceSrc = readSrc("components/spaces/SpaceWorkspaceView.tsx");

  // Dual-mode branch anchored on activeTab === "workspace"
  assert.match(workspaceSrc, /activeTab === "workspace" \?/);
  assert.match(workspaceSrc, /data-testid="space-compact-header"/);
  assert.match(workspaceSrc, /\bh-11\b/);
  assert.match(workspaceSrc, /data-testid="workspace-back-btn"/);
  assert.match(workspaceSrc, /\bsize-6\b/);
  assert.match(workspaceSrc, /ref=\{headingRef\}/);
  assert.match(workspaceSrc, /data-testid="space-compact-tabs"/);
  assert.match(workspaceSrc, /aria-label="知识空间工作区切换"/);

  // Compact header must not include duplicate breadcrumb, large description, or CopyableId
  const compactSliceMatch = workspaceSrc.match(
    /data-testid="space-compact-header"[\s\S]*?<\/header>/,
  );
  assert.ok(compactSliceMatch, "compact header block must exist");
  const compactSlice = compactSliceMatch[0];
  assert.doesNotMatch(compactSlice, /CopyableId/);
  assert.doesNotMatch(compactSlice, /DetailHeader/);
  assert.doesNotMatch(compactSlice, /面包屑导航/);
  assert.doesNotMatch(compactSlice, /space\.description/);
  assert.match(compactSlice, /handleBackToListWithGuard/);
  assert.match(compactSlice, /handleTabChangeWithGuard/);

  // Non-workspace tabs preserve full DetailHeader + DetailTabs
  assert.match(workspaceSrc, /<DetailHeader[\s\S]*?<DetailTabs/);
  assert.match(workspaceSrc, /<CopyableId value=\{space\.id\}/);

  // Shared guard functions enforce both requestWithDirtyGuard and settingsLeaveCheck
  assert.match(
    workspaceSrc,
    /const handleBackToListWithGuard[\s\S]*?requestWithDirtyGuard\([\s\S]*?settingsLeaveCheck\.current\?\.\(\) !== false/,
  );
  assert.match(
    workspaceSrc,
    /const handleTabChangeWithGuard[\s\S]*?requestWithDirtyGuard\([\s\S]*?settingsLeaveCheck\.current\?\.\(\) !== false/,
  );

  // Workspace top-left tree toggle stays anchored in leftToolbarSlot and uses persisted collapse state
  assert.match(workspaceSrc, /useLayoutPreferencesOptional/);
  assert.match(workspaceSrc, /spaceTreeCollapsed/);
  assert.match(workspaceSrc, /setSpaceTreeCollapsed/);
  assert.match(workspaceSrc, /spaceTreeWidth/);
  assert.match(workspaceSrc, /setSpaceTreeWidth/);
  assert.match(workspaceSrc, /leftToolbarSlot=\{treeToggleControl\}/);
  assert.match(workspaceSrc, /data-testid="workspace-toggle-tree-btn"/);

  // Mobile Sheet drawer stays full width and disables desktop resize handle
  assert.match(
    workspaceSrc,
    /renderTreePanel\(\{\s*fullWidth:\s*true,\s*resizable:\s*false,\s*className:\s*"w-full border-r-0"/,
  );
});

test("SpaceTreePanel: wires controlled persisted width, w-full mobile drawer mode, and accessible vertical resize separator", () => {
  const treePanelSrc = readSrc("components/spaces/SpaceTreePanel.tsx");

  assert.doesNotMatch(treePanelSrc, /\blg:w-72\b/);
  assert.match(
    treePanelSrc,
    /style=\{fullWidth \? undefined : \{ width: `\$\{effectiveWidth\}px` \}\}/,
  );
  assert.match(treePanelSrc, /fullWidth && "w-full"/);

  // Accessible separator semantics
  assert.match(treePanelSrc, /role="separator"/);
  assert.match(treePanelSrc, /aria-orientation="vertical"/);
  assert.match(treePanelSrc, /aria-label="调整空间目录树宽度"/);
  assert.match(treePanelSrc, /aria-valuemin=\{MIN_SPACE_TREE_WIDTH\}/);
  assert.match(treePanelSrc, /aria-valuemax=\{MAX_SPACE_TREE_WIDTH\}/);
  assert.match(treePanelSrc, /aria-valuenow=\{effectiveWidth\}/);
  assert.match(treePanelSrc, /tabIndex=\{0\}/);
  assert.match(treePanelSrc, /data-testid="space-tree-resize-handle"/);

  // Pointer drag text-selection lock, double-click reset, and keyboard 16px stepping
  assert.match(treePanelSrc, /document\.body\.style\.userSelect = "none"/);
  assert.match(
    treePanelSrc,
    /onDoubleClick=\{handleResizeDoubleClick\}[\s\S]*?onKeyDown=\{handleResizeKeyDown\}/,
  );
  assert.match(
    treePanelSrc,
    /handleResizeDoubleClick[\s\S]*?commitWidth\(DEFAULT_SPACE_TREE_WIDTH\)/,
  );
  assert.match(treePanelSrc, /computeDraggedSpaceTreeWidth/);
  assert.match(treePanelSrc, /computeSteppedSpaceTreeWidth/);
});
