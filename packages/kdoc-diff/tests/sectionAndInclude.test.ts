import assert from "node:assert/strict";
import test from "node:test";
import {
  buildKdocDocumentDiff,
  diffKdocBlocks,
  kdocToMarkdown,
  mergeKdocDiff,
  renderBlockDiffHtml,
  type JSONContent,
} from "../src/core/index.ts";
import { validateKdocDocument } from "@docfabric/kdoc-tiptap";

function toTiptapBlocks(nodes: JSONContent[]): JSONContent[] {
  return nodes;
}

test("diffs section as alignable structural container with nested changes and moves, and documentInclude with semantic badges", () => {
  const leftNodes = toTiptapBlocks([
    {
      type: "section",
      attrs: { id: "sec-1" },
      content: [
        {
          type: "heading",
          attrs: { id: "h-1", level: 2 },
          content: [{ type: "text", text: "Requirement 1" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p-1" },
          content: [{ type: "text", text: "Old text" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p-2" },
          content: [{ type: "text", text: "Moved text" }],
        },
      ],
    },
    {
      type: "section",
      attrs: { id: "sec-2" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "p-3" },
          content: [{ type: "text", text: "Section two" }],
        },
      ],
    },
    {
      type: "documentInclude",
      attrs: {
        id: "inc-1",
        documentId: "mod-a",
        revision: 2,
        headingOffset: 1,
      },
    },
  ]);

  const rightNodes = toTiptapBlocks([
    {
      type: "section",
      attrs: { id: "sec-2" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "p-3" },
          content: [{ type: "text", text: "Section two" }],
        },
      ],
    },
    {
      type: "section",
      attrs: { id: "sec-1" },
      content: [
        {
          type: "heading",
          attrs: { id: "h-1", level: 2 },
          content: [{ type: "text", text: "Requirement 1" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p-2" },
          content: [{ type: "text", text: "Moved text" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p-1" },
          content: [{ type: "text", text: "New text" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p-4" },
          content: [{ type: "text", text: "Added line" }],
        },
      ],
    },
    {
      type: "documentInclude",
      attrs: {
        id: "inc-1",
        documentId: "mod-b",
        blockId: "sec-x",
        headingOffset: 2,
      },
    },
  ]);

  // diffKdocBlocks detects section reorder/change and documentInclude change.
  const simpleChanges = diffKdocBlocks(leftNodes, rightNodes);
  assert.equal(
    simpleChanges.some((c) => c.id === "sec-1" && c.kind === "changed"),
    true,
  );
  assert.equal(
    simpleChanges.some((c) => c.id === "sec-2" && c.kind === "moved"),
    true,
  );
  assert.equal(
    simpleChanges.some((c) => c.id === "inc-1" && c.kind === "changed"),
    true,
  );

  // buildKdocDocumentDiff aligns section as container with child add/mod/move and documentInclude badges.
  const docDiff = buildKdocDocumentDiff(leftNodes, rightNodes);
  const sec1 = docDiff.blocks.find((b) => b.blockId === "sec-1");
  const sec2 = docDiff.blocks.find((b) => b.blockId === "sec-2");
  assert.ok(sec1);
  assert.ok(sec2);
  assert.equal(sec1.detail.kind, "container");
  assert.equal(sec1.detail.containerType, "section");
  assert.equal(sec1.status, "modified");
  assert.equal(sec2.status, "moved");
  assert.equal(
    sec1.detail.children.some(
      (c) => c.blockId === "p-1" && c.status === "modified",
    ),
    true,
  );
  assert.equal(
    sec1.detail.children.some(
      (c) => c.blockId === "p-4" && c.status === "added",
    ),
    true,
  );
  assert.equal(
    sec1.detail.children.some(
      (c) => c.blockId === "p-2" && c.status === "moved",
    ),
    true,
  );

  const inc = docDiff.blocks.find((b) => b.blockId === "inc-1");
  assert.ok(inc);
  assert.equal(inc.detail.kind, "documentInclude");
  assert.equal(inc.status, "modified");
  assert.ok(inc.badges.some((b) => b.label.includes("目标文档")));
  assert.ok(inc.badges.some((b) => b.label.includes("锚点")));
  assert.ok(inc.badges.some((b) => b.label.includes("修订")));
  assert.ok(inc.badges.some((b) => b.label.includes("标题偏移")));

  // Rendered HTML includes section wrapper and unified documentInclude comparison card.
  const secHtml = renderBlockDiffHtml(sec1, "unified");
  assert.match(secHtml, /<section class="kdoc-section kdoc-diff-container">/);
  const incHtml = renderBlockDiffHtml(inc, "unified");
  assert.match(incHtml, /kdoc-diff-resource-pair/);
  assert.match(incHtml, /mod-a/);
  assert.match(incHtml, /mod-b/);

  // Markdown serialization expands section transparently and emits include placeholder.
  const md = kdocToMarkdown({ type: "doc", content: leftNodes });
  assert.match(md, /^## Requirement 1/m);
  assert.match(md, /> \[文档展开: mod-a@2\]/);

  // mergeKdocDiff keeps right sec-1 and right inc-1 and produces valid KDoc V1.
  const merged = mergeKdocDiff(leftNodes, rightNodes, docDiff, {
    [sec1.anchorId]: "right",
    [inc.anchorId]: "right",
  });
  const validated = validateKdocDocument(merged);
  assert.equal(validated.ok, true);
  assert.equal(
    merged.content.some(
      (n) => n.type === "documentInclude" && n.attrs?.documentId === "mod-b",
    ),
    true,
  );
});
