import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeDropMove,
  computeKeyboardMove,
  getValidMoveParents,
  isLeafDocumentNode,
} from "../components/spaces/spaceTreeModel.ts";
import {
  DEFAULT_MAX_FILE_BYTES,
  buildFileContentUrl,
  defaultTitleFromFilename,
  formatFileSize,
  isBlockedFileExtension,
  isFileConvertibleToKdoc,
  resolveFileIconName,
  resolveFileTypeLabel,
  resolveTreeNodeIconName,
  validateUploadCandidate,
} from "../components/spaces/fileDocumentModel.ts";
import type { SpaceTreeNodeItem } from "../types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function makeNode(
  overrides: Partial<SpaceTreeNodeItem> &
    Pick<SpaceTreeNodeItem, "nodeId" | "kind">,
): SpaceTreeNodeItem {
  return {
    parentNodeId: null,
    position: 1,
    etag: `"etag-${overrides.nodeId}"`,
    name: overrides.kind === "folder" ? overrides.nodeId : null,
    documentId: overrides.kind === "document" ? overrides.nodeId : null,
    ownerUserId: null,
    displayTitle: overrides.kind === "document" ? overrides.nodeId : null,
    missingRequestedLocale: false,
    editorialState: overrides.kind === "document" ? "draft" : null,
    variants: [],
    ...overrides,
  };
}

test("leaf document nodes (file & board) reject nesting across drop, indent, and parent picker", () => {
  const nodes: SpaceTreeNodeItem[] = [
    makeNode({ nodeId: "f1", kind: "folder", position: 1 }),
    makeNode({
      nodeId: "k1",
      kind: "document",
      documentKind: "kdoc",
      position: 2,
    }),
    makeNode({
      nodeId: "file1",
      kind: "document",
      documentKind: "file",
      position: 3,
    }),
    makeNode({
      nodeId: "board1",
      kind: "document",
      documentKind: "board",
      position: 4,
    }),
    makeNode({
      nodeId: "k2",
      kind: "document",
      documentKind: "kdoc",
      position: 5,
    }),
  ];

  assert.equal(isLeafDocumentNode(nodes[0]), false);
  assert.equal(isLeafDocumentNode(nodes[1]), false);
  assert.equal(isLeafDocumentNode(nodes[2]), true);
  assert.equal(isLeafDocumentNode(nodes[3]), true);

  // Drop into file or board is rejected for every node kind
  for (const dragId of ["f1", "k1", "k2"]) {
    for (const targetId of ["file1", "board1"]) {
      const plan = computeDropMove(nodes, dragId, targetId, "inside");
      assert.equal(
        plan.allowed,
        false,
        `${dragId} into ${targetId} must be rejected`,
      );
      assert.match(plan.reason ?? "", /文件|画板/);
    }
  }

  // Drop before/after file or board is allowed (sibling reordering)
  assert.equal(computeDropMove(nodes, "k2", "file1", "before").allowed, true);
  assert.equal(
    computeDropMove(nodes, "file1", "board1", "after").allowed,
    true,
  );

  // Keyboard indent under file or board is rejected
  assert.equal(computeKeyboardMove(nodes, "board1", "indent").allowed, false);
  assert.equal(computeKeyboardMove(nodes, "k2", "indent").allowed, false);
  // Keyboard indent under kdoc is allowed for file/board
  assert.equal(computeKeyboardMove(nodes, "file1", "indent").allowed, true);

  // Parent picker excludes file and board nodes
  const parents = getValidMoveParents(nodes, "k2").map((o) => o.nodeId);
  assert.ok(parents.includes(null));
  assert.ok(parents.includes("f1"));
  assert.ok(parents.includes("k1"));
  assert.ok(!parents.includes("file1"));
  assert.ok(!parents.includes("board1"));
});

test("fileDocumentModel maps distinct icons, labels, sizes, blocked extensions, and conversion rules", () => {
  assert.equal(resolveFileIconName(".pdf"), "picture_as_pdf");
  assert.equal(resolveFileIconName(".docx"), "description");
  assert.equal(resolveFileIconName(".xlsx"), "table_chart");
  assert.equal(resolveFileIconName(".pptx"), "slideshow");
  assert.equal(resolveFileIconName(".png"), "image");
  assert.equal(resolveFileIconName(".json"), "code");
  assert.equal(resolveFileIconName(".xmind"), "attach_file");

  assert.equal(
    resolveTreeNodeIconName(
      makeNode({ nodeId: "b", kind: "document", documentKind: "board" }),
      false,
    ),
    "drawing",
  );
  assert.equal(
    resolveTreeNodeIconName(
      makeNode({ nodeId: "k", kind: "document", documentKind: "kdoc" }),
      false,
    ),
    "article",
  );

  assert.equal(resolveFileTypeLabel(".pdf"), "PDF 文档");
  assert.equal(resolveFileTypeLabel(".docx"), "Word 文档");
  assert.equal(resolveFileTypeLabel(".xlsx"), "Excel 表格");
  assert.equal(resolveFileTypeLabel(".pptx"), "PowerPoint 演示文稿");
  assert.equal(formatFileSize(512), "512 B");
  assert.equal(formatFileSize(1024 * 1024 * 2.5), "2.5 MB");

  assert.equal(defaultTitleFromFilename("项目架构规范.pdf"), "项目架构规范");
  assert.equal(defaultTitleFromFilename("README"), "README");
  assert.equal(isFileConvertibleToKdoc(".docx"), true);
  assert.equal(isFileConvertibleToKdoc(".md"), true);
  assert.equal(isFileConvertibleToKdoc(".pdf"), false);

  assert.equal(isBlockedFileExtension("bad.EXE"), true);
  assert.equal(isBlockedFileExtension("doc.pdf.sh"), true);
  assert.equal(isBlockedFileExtension("spec.pdf"), false);
  assert.equal(DEFAULT_MAX_FILE_BYTES, 100 * 1024 * 1024);

  const oversize = validateUploadCandidate({
    name: "huge.pdf",
    size: DEFAULT_MAX_FILE_BYTES + 1,
  });
  assert.ok(oversize?.includes("100 MB"));
  const blocked = validateUploadCandidate({ name: "run.bat", size: 128 });
  assert.ok(blocked?.includes(".bat"));
  assert.equal(validateUploadCandidate({ name: "ok.docx", size: 1024 }), null);

  assert.equal(
    buildFileContentUrl("df_123", { download: true, version: 2 }),
    "/api/v1/documents/df_123/file/content?version=2&download=true",
  );
});

test("author-facing file components never expose internal engineering jargon", () => {
  for (const rel of [
    "components/spaces/FileDocumentView.tsx",
    "components/spaces/FileUploadDialog.tsx",
  ]) {
    const filePath = path.join(srcRoot, rel);
    const content = fs.readFileSync(filePath, "utf8");
    for (const forbidden of [
      /\bAST\b/,
      /\bS3\b/,
      /\bSchema\b/,
      /\bWorkingCopy\b/,
      /\bPresigned\b/,
    ]) {
      assert.doesNotMatch(
        content,
        forbidden,
        `${rel} leaked internal term ${forbidden}`,
      );
    }
  }
});
