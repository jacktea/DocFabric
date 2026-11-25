import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { undo } from "@tiptap/pm/history";
import {
  applyAiPreviewToEditor,
  captureAiAnchor,
  createFaqEditorExtensions,
  editorExtensions,
  editorStatePlugins,
  FAQ_ANSWER_RESTRICTION,
  planAiApplyTransaction,
} from "../../src/core/index.ts";

const docSchema = getSchema(editorExtensions);
const faqSchema = getSchema(createFaqEditorExtensions());

function collectIds(doc: EditorState["doc"]): string[] {
  const ids: string[] = [];
  doc.descendants((node) => {
    if (typeof node.attrs?.id === "string") {
      ids.push(node.attrs.id);
    }
    return true;
  });
  return ids;
}

function makeDocState() {
  const doc = docSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "blk-head-1", level: 2 },
        content: [{ type: "text", text: "快速开始" }],
      },
      {
        type: "paragraph",
        attrs: { id: "blk-para-1" },
        content: [{ type: "text", text: "Hello world from DocFabric." }],
      },
      {
        type: "paragraph",
        attrs: { id: "blk-para-2" },
        content: [{ type: "text", text: "Trailing paragraph stays intact." }],
      },
      {
        type: "paragraph",
        attrs: { id: "blk-empty-1" },
      },
    ],
  });
  return EditorState.create({
    doc,
    plugins: editorStatePlugins(),
  });
}

test("captureAiAnchor and partial selection replace preserve blockId, surrounding blocks, and single-step undo", () => {
  const base = makeDocState();
  // Select "world" inside blk-para-1 (positions inside the second block)
  const paraPos = base.doc.child(0).nodeSize;
  const from = paraPos + 1 + "Hello ".length;
  const to = from + "world".length;
  const selectedState = base.apply(
    base.tr.setSelection(TextSelection.create(base.doc, from, to)),
  );

  const anchor = captureAiAnchor(selectedState, "selection");
  assert.equal(anchor.sourceBlockId, "blk-para-1");
  assert.equal(anchor.selectedText, "world");
  assert.equal(anchor.fullBlockSelected, false);
  assert.ok(anchor.selectedKdoc);
  assert.match(anchor.surroundingContext, /快速开始/);
  assert.match(anchor.surroundingContext, /Trailing paragraph/);

  const kdocPreview = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "ai_blk_1",
        content: [{ type: "text", text: "DocFabric AI" }],
      },
    ],
  };

  const tr = planAiApplyTransaction(
    selectedState,
    anchor,
    kdocPreview,
    "replace",
  );
  assert.ok(tr);
  const appliedState = selectedState.apply(tr);

  assert.equal(appliedState.doc.child(0).attrs.id, "blk-head-1");
  assert.equal(appliedState.doc.child(1).attrs.id, "blk-para-1");
  assert.equal(
    appliedState.doc.child(1).textContent,
    "Hello DocFabric AI from DocFabric.",
  );
  assert.equal(appliedState.doc.child(2).attrs.id, "blk-para-2");
  assert.equal(appliedState.doc.child(3).attrs.id, "blk-empty-1");

  // Single-step undo restores exact previous text and IDs
  let undoneState = appliedState;
  undo(appliedState, (undoTr) => {
    undoneState = appliedState.apply(undoTr);
  });
  assert.equal(
    undoneState.doc.child(1).textContent,
    "Hello world from DocFabric.",
  );
  assert.deepEqual(collectIds(undoneState.doc), collectIds(base.doc));
});

test("full-block replace preserves single compatible blockId and insert_below allocates fresh unique blockIds", () => {
  const base = makeDocState();
  const paraPos = base.doc.child(0).nodeSize;
  const blockState = base.apply(
    base.tr.setSelection(TextSelection.near(base.doc.resolve(paraPos + 1))),
  );

  const blockAnchor = captureAiAnchor(blockState, "block", paraPos);
  assert.equal(blockAnchor.sourceBlockId, "blk-para-1");
  assert.equal(blockAnchor.fullBlockSelected, true);

  // Replace with heading -> compatible with paragraph, preserves blk-para-1
  const replacePreview = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "ai_ignored_id",
        attrs: { level: 3 },
        content: [{ type: "text", text: "概述小节" }],
      },
    ],
  };
  const replaceTr = planAiApplyTransaction(
    blockState,
    blockAnchor,
    replacePreview,
    "replace",
  );
  assert.ok(replaceTr);
  const replaced = blockState.apply(replaceTr);
  assert.equal(replaced.doc.child(1).type.name, "heading");
  assert.equal(replaced.doc.child(1).attrs.id, "blk-para-1");
  assert.equal(replaced.doc.child(0).attrs.id, "blk-head-1");
  assert.equal(replaced.doc.child(2).attrs.id, "blk-para-2");

  // Insert below even if kdocPreview carries colliding ID "blk-para-1" -> must allocate fresh ID
  const insertPreview = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "callout",
        id: "blk-para-1",
        attrs: { kind: "tip" },
        content: [
          {
            type: "paragraph",
            id: "blk-para-2",
            content: [{ type: "text", text: "补充提示" }],
          },
        ],
      },
    ],
  };
  const insertAnchor = captureAiAnchor(replaced, "block", paraPos);
  const insertTr = planAiApplyTransaction(
    replaced,
    insertAnchor,
    insertPreview,
    "insert_below",
  );
  assert.ok(insertTr);
  const inserted = replaced.apply(insertTr);

  assert.equal(inserted.doc.childCount, 5);
  assert.equal(inserted.doc.child(1).attrs.id, "blk-para-1");
  assert.equal(inserted.doc.child(2).type.name, "callout");
  assert.notEqual(inserted.doc.child(2).attrs.id, "blk-para-1");
  assert.equal(inserted.doc.child(3).attrs.id, "blk-para-2");

  const ids = collectIds(inserted.doc);
  assert.equal(new Set(ids).size, ids.length, "every block ID must be unique");

  // Single undo removes inserted callout cleanly
  let undone = inserted;
  undo(inserted, (undoTr) => {
    undone = inserted.apply(undoTr);
  });
  assert.equal(undone.doc.childCount, 4);
  assert.deepEqual(collectIds(undone.doc), collectIds(replaced.doc));
});

test("slash insert on empty paragraph replaces empty paragraph and FAQ schema degrades unsupported details block", () => {
  const faqDoc = faqSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "faq-p-1" },
        content: [{ type: "text", text: "前提条件" }],
      },
      {
        type: "paragraph",
        attrs: { id: "faq-empty-1" },
      },
    ],
  });
  const faqState = EditorState.create({
    doc: faqDoc,
    plugins: editorStatePlugins({}, FAQ_ANSWER_RESTRICTION),
  });
  const emptyPos = faqDoc.child(0).nodeSize;
  const focused = faqState.apply(
    faqState.tr.setSelection(TextSelection.near(faqDoc.resolve(emptyPos + 1))),
  );

  const anchor = captureAiAnchor(focused, "insert", emptyPos);
  const kdocWithDetails = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "steps",
        id: "ai-steps-1",
        content: [
          {
            type: "step",
            id: "ai-step-1",
            content: [
              {
                type: "paragraph",
                id: "ai-step-p-1",
                content: [{ type: "text", text: "第一步：配置密钥" }],
              },
            ],
          },
        ],
      },
      {
        type: "details",
        id: "ai-det-1",
        attrs: { summary: "更多说明" },
        content: [
          {
            type: "paragraph",
            id: "ai-det-p-1",
            content: [{ type: "text", text: "FAQ 降级文本" }],
          },
        ],
      },
    ],
  };

  const tr = planAiApplyTransaction(
    focused,
    anchor,
    kdocWithDetails,
    "insert_below",
  );
  assert.ok(tr);
  const next = focused.apply(tr);
  assert.equal(next.doc.childCount, 3);
  assert.equal(next.doc.child(0).attrs.id, "faq-p-1");
  assert.equal(next.doc.child(1).type.name, "steps");
  // details is not in FAQ_ANSWER_RESTRICTION, so it degrades safely to paragraph
  assert.equal(next.doc.child(2).type.name, "paragraph");
  assert.match(next.doc.child(2).textContent, /FAQ 降级文本/);
});

test("invalid kdocPreview fails closed without mutating editor state", () => {
  const base = makeDocState();
  const anchor = captureAiAnchor(base, "selection");
  assert.equal(
    planAiApplyTransaction(base, anchor, { type: "invalid" }, "replace"),
    null,
  );
  assert.equal(
    planAiApplyTransaction(
      base,
      anchor,
      { schema: "kdoc", version: 1, type: "document", content: [] },
      "insert_below",
    ),
    null,
  );
});

test("P9-T006: applyAiPreviewToEditor never writes or focuses a destroyed editor", () => {
  // 回归背景：locale 切换/保存回填会在采纳瞬间销毁旧 Editor 实例；对已销毁
  // 实例调用 `commands.focus()` 会抛出 tiptap "editor view is not available"
  // 未捕获异常（真实栈 pageerror）。销毁态必须安全返回 false、零写入零 focus。
  const state = makeDocState();
  let focusCalls = 0;
  const destroyedEditor = {
    isDestroyed: true,
    view: null,
    state,
    commands: {
      focus() {
        focusCalls += 1;
        throw new Error("destroyed editor must not be focused");
      },
    },
  };
  const applied = applyAiPreviewToEditor(
    destroyedEditor as never,
    { mode: "insert" } as never,
    { schema: "kdoc", version: 1, type: "document", content: [] },
    "insert_below",
  );
  assert.equal(applied, false);
  assert.equal(focusCalls, 0);
});
