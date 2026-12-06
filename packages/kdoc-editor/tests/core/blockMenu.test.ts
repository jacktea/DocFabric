import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { undo } from "@tiptap/pm/history";
import {
  blockContent,
  blockTypeIcon,
  blockTypeTone,
  CONVERT_GRID_ENTRIES,
  convertBlock,
  deleteBlockTransaction,
  editorExtensions,
  editorStatePlugins,
  groupInsertItems,
  insertKinds,
  insertRangeAt,
  isBasicEditableBlockType,
  isEmptyParagraphBlock,
  planBlockConvert,
  planBlockInsert,
} from "../../src/core/index.ts";

const schema = getSchema(editorExtensions);

test("isEmptyParagraphBlock only treats empty paragraphs as empty mode", () => {
  const emptyPara = schema.nodeFromJSON({
    type: "paragraph",
    attrs: { id: "b-1" },
  });
  const textPara = schema.nodeFromJSON({
    type: "paragraph",
    attrs: { id: "b-2" },
    content: [{ type: "text", text: "hello" }],
  });
  const emptyHeading = schema.nodeFromJSON({
    type: "heading",
    attrs: { id: "b-3", level: 2 },
  });
  assert.equal(isEmptyParagraphBlock(emptyPara), true);
  assert.equal(isEmptyParagraphBlock(textPara), false);
  assert.equal(isEmptyParagraphBlock(emptyHeading), false);
  assert.equal(isEmptyParagraphBlock(null), false);
});

test("isBasicEditableBlockType identifies basic editable blocks and excludes containers and media blocks", () => {
  for (const kind of ["paragraph", "heading", "codeBlock"]) {
    assert.equal(
      isBasicEditableBlockType(kind),
      true,
      `expected ${kind} to be basic editable`,
    );
  }
  for (const kind of [
    "orderedList",
    "bulletList",
    "taskList",
    "blockquote",
    "callout",
    "table",
    "image",
    "attachment",
    "details",
    "tabs",
    "steps",
    "horizontalRule",
    "mathBlock",
    "mermaidBlock",
    "drawingBlock",
  ]) {
    assert.equal(
      isBasicEditableBlockType(kind),
      false,
      `expected ${kind} not to be suppressed`,
    );
  }
});

test("blockTypeIcon maps each KDoc block type and heading level 1-4", () => {
  assert.equal(
    blockTypeIcon(
      schema.nodeFromJSON({ type: "paragraph", attrs: { id: "1" } }),
    ),
    "text-type",
  );
  for (const level of [1, 2, 3, 4] as const) {
    assert.equal(
      blockTypeIcon(
        schema.nodeFromJSON({
          type: "heading",
          attrs: { id: `h${level}`, level },
        }),
      ),
      `heading-${level}`,
    );
  }
  assert.equal(
    blockTypeIcon(
      schema.nodeFromJSON({
        type: "codeBlock",
        attrs: { id: "c1" },
        content: [{ type: "text", text: "x" }],
      }),
    ),
    "code-block",
  );
  assert.equal(
    blockTypeIcon(
      schema.nodeFromJSON({
        type: "callout",
        attrs: { id: "k1", kind: "info" },
        content: [{ type: "paragraph", attrs: { id: "p1" } }],
      }),
    ),
    "callout",
  );
  assert.equal(
    blockTypeIcon(
      schema.nodeFromJSON({ type: "horizontalRule", attrs: { id: "hr1" } }),
    ),
    "divider",
  );
  assert.equal(
    blockTypeIcon(
      schema.nodeFromJSON({
        type: "image",
        attrs: { id: "img1", assetId: "a1" },
      }),
    ),
    "image",
  );
});

test("groupInsertItems splits insertKinds into basic grid and common list without dropping or duplicating entries", () => {
  const { basic, common } = groupInsertItems(insertKinds);
  const basicKinds = basic.map((item) => item.kind);
  const commonKinds = common.map((item) => item.kind);

  assert.deepEqual(basicKinds, [
    "paragraph",
    "heading-1",
    "heading-2",
    "heading-3",
    "heading-4",
    "orderedList",
    "bulletList",
    "taskList",
    "codeBlock",
    "blockquote",
    "callout",
    "horizontalRule",
  ]);
  assert.ok(commonKinds.includes("image"));
  assert.ok(commonKinds.includes("image-upload"));
  assert.ok(commonKinds.includes("attachment"));
  assert.ok(commonKinds.includes("table"));
  assert.ok(commonKinds.includes("steps"));
  assert.ok(commonKinds.includes("tabs"));
  assert.ok(commonKinds.includes("details"));
  assert.ok(commonKinds.includes("snippetRef"));

  const detailsEntry = common.find((item) => item.kind === "details");
  assert.equal(detailsEntry?.icon, "details");
  assert.equal(detailsEntry?.tone, "indigo");

  const tableEntry = common.find((item) => item.kind === "table");
  assert.equal(tableEntry?.hasSubmenu, true);

  // Total items match insertKinds with zero duplicates
  assert.equal(basic.length + common.length, insertKinds.length);

  // Restricted FAQ subset still groups cleanly
  const faq = groupInsertItems([
    ["paragraph", "正文文本"],
    ["bulletList", "无序列表"],
    ["image", "图片引用 (Asset)"],
  ]);
  assert.deepEqual(
    faq.basic.map((item) => item.kind),
    ["paragraph", "bulletList"],
  );
  assert.deepEqual(
    faq.common.map((item) => item.kind),
    ["image"],
  );
});

test("convertBlock and CONVERT_GRID_ENTRIES include heading-4", () => {
  assert.ok(CONVERT_GRID_ENTRIES.some((entry) => entry.target === "heading-4"));
  const [converted] = convertBlock(
    {
      type: "paragraph",
      attrs: { id: "b-para" },
      content: [{ type: "text", text: "小节标题" }],
    },
    "heading-4",
  );
  assert.equal(converted.type, "heading");
  assert.equal(converted.attrs?.level, 4);
  assert.equal(converted.attrs?.id, "b-para");
});

test("insertRangeAt and planBlockInsert respect forceAfter for insert-below", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      { type: "paragraph", attrs: { id: "b-empty" } },
      {
        type: "paragraph",
        attrs: { id: "b-second" },
        content: [{ type: "text", text: "after" }],
      },
    ],
  });
  const state = EditorState.create({ doc, schema });

  const replaceRange = insertRangeAt(state.doc, 0, false);
  assert.equal(replaceRange.from, 0);
  assert.equal(replaceRange.to, 2);

  const afterRange = insertRangeAt(state.doc, 0, true);
  assert.equal(afterRange.from, 2);
  assert.equal(afterRange.to, 2);

  const tr = planBlockInsert(
    state,
    0,
    { type: "heading", attrs: { id: "b-h4", level: 4 } },
    () => "b-gen",
    true,
  );
  assert.ok(tr);
  assert.equal(tr.doc.childCount, 3);
  assert.equal(tr.doc.child(0).attrs.id, "b-empty");
  assert.equal(tr.doc.child(1).type.name, "heading");
  assert.equal(tr.doc.child(1).attrs.level, 4);
  assert.equal(tr.doc.child(2).attrs.id, "b-second");
});

test("deleteBlockTransaction keeps an empty paragraph when deleting the last block", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "b-only", level: 1 },
        content: [{ type: "text", text: "Only" }],
      },
    ],
  });
  const state = EditorState.create({ doc, schema });
  const tr = deleteBlockTransaction(state, 0, () => "b-fallback");
  assert.ok(tr);
  assert.equal(tr.doc.childCount, 1);
  assert.equal(tr.doc.child(0).type.name, "paragraph");
  assert.equal(tr.doc.child(0).attrs.id, "b-fallback");
  assert.equal(tr.doc.child(0).content.size, 0);
});

test("planBlockConvert keeps selection inside the converted block instead of jumping to the next block", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "b-first" },
        content: [{ type: "text", text: "第一段正文" }],
      },
      {
        type: "paragraph",
        attrs: { id: "b-next" },
        content: [{ type: "text", text: "下一段正文" }],
      },
    ],
  });
  // 光标停留在第一段 "第一|段正文"（pos = 3）
  const base = EditorState.create({
    doc,
    selection: TextSelection.create(doc, 3),
    plugins: editorStatePlugins({ ensureTrailingBlock: true }),
  });

  // 文本 -> 标题 1
  const tr1 = planBlockConvert(base, 0, "heading-1");
  assert.ok(tr1);
  const next1 = base.apply(tr1);
  assert.equal(next1.doc.child(0).type.name, "heading");
  assert.equal(next1.doc.child(0).attrs.id, "b-first");
  assert.equal(next1.selection.$from.before(1), 0);
  assert.equal(next1.selection.$from.parent.attrs.id, "b-first");

  // 标题 1 -> 无序列表
  const tr2 = planBlockConvert(next1, 0, "bulletList");
  assert.ok(tr2);
  const next2 = next1.apply(tr2);
  assert.equal(next2.doc.child(0).type.name, "bulletList");
  assert.equal(next2.selection.$from.before(1), 0);
  assert.equal(
    next2.doc.child(next2.selection.$from.index(0)).attrs.id,
    "b-first",
  );
});

test("ensureTrailingBlock auto-appends an empty editable block after operating on the last block while keeping focus in place", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "b-last" },
        content: [{ type: "text", text: "最后一段" }],
      },
    ],
  });
  let state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, 3),
    plugins: editorStatePlugins({ ensureTrailingBlock: true }),
  });

  // 把最后一段转换为标题 2：末尾自动出现可操作空段，且焦点仍在 b-last
  const convTr = planBlockConvert(state, 0, "heading-2");
  assert.ok(convTr);
  state = state.apply(convTr);
  assert.equal(state.doc.childCount, 2);
  assert.equal(state.doc.child(0).type.name, "heading");
  assert.equal(state.doc.child(0).attrs.id, "b-last");
  assert.equal(isEmptyParagraphBlock(state.doc.lastChild), true);
  assert.equal(state.selection.$from.before(1), 0);
  assert.equal(state.selection.$from.parent.attrs.id, "b-last");

  // 在末尾新生成的空段插入表格：表格成为内容尾块，同时下方自动生成新的空段，焦点仍在表格内
  const tailPos = state.doc.child(0).nodeSize;
  const tableTr = planBlockInsert(state, tailPos, {
    type: "table",
    attrs: { id: "b-tbl" },
    content: [
      {
        type: "tableRow",
        attrs: { id: "tr-1" },
        content: [
          {
            type: "tableCell",
            attrs: { id: "tc-1" },
            content: [{ type: "paragraph", attrs: { id: "tp-1" } }],
          },
        ],
      },
    ],
  });
  assert.ok(tableTr);
  state = state.apply(tableTr);
  assert.equal(state.doc.childCount, 3);
  assert.equal(state.doc.child(1).type.name, "table");
  assert.equal(isEmptyParagraphBlock(state.doc.lastChild), true);
  assert.equal(state.selection.$from.before(1), tailPos);

  // undo 一步完整还原（history 合并同组编辑），不会因 trailingLine 死循环再生空段
  let undone = false;
  undo(state, (tr) => {
    state = state.apply(tr);
    undone = true;
  });
  assert.ok(undone);
  assert.equal(state.doc.childCount, 1);
  assert.equal(state.doc.child(0).type.name, "paragraph");
  assert.equal(state.doc.child(0).textContent, "最后一段");

  // 若末尾空段跟在非文本块（如 image）之后被显式删除，依然保障末尾留出可编辑空段；同时选中最后一张图片操作时保持 NodeSelection
  const imgDoc = schema.nodeFromJSON({
    type: "doc",
    content: [{ type: "image", attrs: { id: "b-img", assetId: "a-1" } }],
  });
  let imgState = EditorState.create({
    doc: imgDoc,
    plugins: editorStatePlugins({ ensureTrailingBlock: true }),
  });
  const imgTr = imgState.tr.setNodeMarkup(0, undefined, {
    id: "b-img",
    assetId: "a-1",
    altText: "updated",
  });
  imgTr.setSelection(NodeSelection.create(imgTr.doc, 0));
  imgState = imgState.apply(imgTr);
  assert.equal(imgState.doc.childCount, 2);
  assert.equal(isEmptyParagraphBlock(imgState.doc.lastChild), true);
  assert.ok(imgState.selection instanceof NodeSelection);
  assert.equal(imgState.selection.from, 0);
});

test("blockTypeTone matches insert popover tones across table, image, attachment, snippetRef and basic blocks", () => {
  const { basic, common } = groupInsertItems(insertKinds);
  const insertToneByKind = new Map(
    [...basic, ...common].map((entry) => [entry.kind, entry.tone]),
  );

  const tableNode = schema.nodes.table.create({ id: "t1" }, [
    schema.nodes.tableRow.create(null, [
      schema.nodes.tableCell.create(null, [schema.nodes.paragraph.create()]),
    ]),
  ]);
  const imageNode = schema.nodes.image.create({ id: "i1", assetId: "a1" });
  const attachmentNode = schema.nodes.attachment.create({
    id: "f1",
    assetId: "a2",
  });
  const snippetNode = schema.nodes.snippetRef.create({
    id: "s1",
    snippetId: "sn-1",
    revision: 1,
  });
  const paragraphNode = schema.nodes.paragraph.create({ id: "p1" });
  const headingNode = schema.nodes.heading.create({ id: "h1", level: 2 });

  assert.equal(blockTypeTone(tableNode), "emerald");
  assert.equal(blockTypeTone(tableNode), insertToneByKind.get("table"));
  assert.equal(blockTypeTone(imageNode), "amber");
  assert.equal(blockTypeTone(imageNode), insertToneByKind.get("image"));
  assert.equal(blockTypeTone(attachmentNode), "sky");
  assert.equal(
    blockTypeTone(attachmentNode),
    insertToneByKind.get("attachment"),
  );
  assert.equal(blockTypeTone(snippetNode), "indigo");
  assert.equal(blockTypeTone(snippetNode), insertToneByKind.get("snippetRef"));
  assert.equal(blockTypeTone(paragraphNode), "slate");
  assert.equal(blockTypeTone(paragraphNode), insertToneByKind.get("paragraph"));
  assert.equal(blockTypeTone(headingNode), "slate");
  assert.equal(blockTypeTone(headingNode), insertToneByKind.get("heading-2"));

  const detailsNode = schema.nodeFromJSON(blockContent("details"));
  assert.equal(detailsNode.type.name, "details");
  assert.equal(detailsNode.attrs.summary, "详情");
  assert.equal(blockTypeIcon(detailsNode), "details");
  assert.equal(blockTypeTone(detailsNode), "indigo");
  assert.equal(blockTypeTone(detailsNode), insertToneByKind.get("details"));

  for (const entry of CONVERT_GRID_ENTRIES) {
    assert.equal(entry.tone, insertToneByKind.get(entry.target));
  }
});
