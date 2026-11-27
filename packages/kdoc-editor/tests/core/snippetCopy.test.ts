import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { redo, undo } from "@tiptap/pm/history";
import type { EditorView } from "@tiptap/pm/view";
import { tiptapToKdoc, type KDocDocument } from "@docfabric/kdoc-tiptap";
import {
  analyzeSnippetSchemaCompatibility,
  collectUsedBlockIds,
  createFaqEditorExtensions,
  editorExtensions,
  editorStatePlugins,
  FAQ_ANSWER_RESTRICTION,
  groupInsertItems,
  insertKinds,
  prepareSnippetCopyNodes,
  planSnippetCopyInsertTransaction,
  planSnippetDetachTransaction,
  SnippetRefNodeView,
  toKdocInput,
  type KdocPreviewHostRef,
} from "../../src/core/index.ts";

let domWindow: Window;

before(() => {
  domWindow = new Window({ url: "http://editor.example.test/" });
  globalThis.window = domWindow as unknown as typeof globalThis.window;
  globalThis.document =
    domWindow.document as unknown as typeof globalThis.document;
  globalThis.HTMLElement =
    domWindow.HTMLElement as unknown as typeof HTMLElement;
});

const docSchema = getSchema(editorExtensions);
const faqSchema = getSchema(createFaqEditorExtensions());

function collectAllIdsFromNodes(
  nodes: readonly {
    attrs?: Record<string, unknown>;
    descendants: (
      cb: (n: { attrs?: Record<string, unknown> }) => boolean,
    ) => void;
  }[],
): string[] {
  const ids: string[] = [];
  for (const root of nodes) {
    if (typeof root.attrs?.id === "string") ids.push(root.attrs.id);
    root.descendants((child) => {
      if (typeof child.attrs?.id === "string") ids.push(child.attrs.id);
      return true;
    });
  }
  return ids;
}

function collectDocIds(doc: EditorState["doc"]): string[] {
  const ids: string[] = [];
  doc.descendants((node) => {
    if (typeof node.attrs?.id === "string") ids.push(node.attrs.id);
    return true;
  });
  return ids;
}

test("prepareSnippetCopyNodes remaps all block IDs, internal #blockId anchors, preserves external/documentLink marks, and stays unique across repeated inserts", () => {
  const snippetBody: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "src_intro",
        content: [
          { type: "text", text: "跳转到 " },
          {
            type: "text",
            text: "目标小节",
            marks: [{ type: "link", attrs: { href: "#src_heading" } }],
          },
          { type: "text", text: "、外部 " },
          {
            type: "text",
            text: "官网",
            marks: [
              {
                type: "link",
                attrs: { href: "https://example.com#src_heading" },
              },
            ],
          },
          { type: "text", text: "、未命中 " },
          {
            type: "text",
            text: "其他锚点",
            marks: [{ type: "link", attrs: { href: "#unrelated_anchor" } }],
          },
          { type: "text", text: " 和 " },
          {
            type: "text",
            text: "跨文档引用",
            marks: [
              {
                type: "documentLink",
                attrs: {
                  occurrenceId: "occ-1",
                  documentId: "doc-target",
                  blockId: "blk-target",
                },
              },
            ],
          },
        ],
      },
      {
        type: "callout",
        id: "src_callout",
        attrs: { kind: "tip" },
        content: [
          {
            type: "bulletList",
            id: "src_list",
            content: [
              {
                type: "listItem",
                id: "src_li",
                content: [
                  {
                    type: "paragraph",
                    id: "src_li_p",
                    content: [{ type: "text", text: "列表项" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "heading",
        id: "src_heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "配置步骤" }],
      },
    ],
  };

  // 目标文档故意先占用一些 ID，并连续展开同一片段两次
  const used = new Set<string>(["src_intro", "existing_doc_blk"]);
  const first = prepareSnippetCopyNodes(docSchema, snippetBody, used);
  assert.equal(first.ok, true);
  if (!first.ok) return;

  assert.deepEqual(first.degradedKinds, []);
  const firstIds = collectAllIdsFromNodes(first.nodes);
  assert.equal(firstIds.length, 6);
  for (const oldId of [
    "src_intro",
    "src_callout",
    "src_list",
    "src_li",
    "src_li_p",
    "src_heading",
  ]) {
    const newId = first.idMap.get(oldId);
    assert.ok(newId, `expected mapping for ${oldId}`);
    assert.notEqual(newId, oldId, "must never reuse source blockId");
    assert.ok(newId.startsWith("b_"), "must allocate fresh b_ ID");
    assert.equal(used.has(newId), false, "caller usedIds set remains pure");
  }

  // 验证内部锚点被精确重写，外部链接、未命中锚点与 documentLink 均原样保留
  const firstPara = first.nodes[0].toJSON() as JSONContent;
  const links = (firstPara.content ?? []).flatMap((item) => item.marks ?? []);
  assert.equal(
    links.find((m) => m.type === "link" && m.attrs?.href?.startsWith("#b_"))
      ?.attrs?.href,
    `#${first.idMap.get("src_heading")}`,
  );
  assert.ok(
    links.some(
      (m) =>
        m.type === "link" &&
        m.attrs?.href === "https://example.com#src_heading",
    ),
  );
  assert.ok(
    links.some(
      (m) => m.type === "link" && m.attrs?.href === "#unrelated_anchor",
    ),
  );
  assert.ok(
    links.some(
      (m) =>
        m.type === "documentLink" &&
        m.attrs?.documentId === "doc-target" &&
        m.attrs?.blockId === "blk-target",
    ),
  );

  // 通过 tiptapToKdoc 严格往返校验
  const roundTrip = tiptapToKdoc(
    toKdocInput({
      type: "doc",
      content: first.nodes.map((n) => n.toJSON() as JSONContent),
    }),
  );
  assert.equal(roundTrip.ok, true);

  // 第二次插入同一片段（带上第一次产生的 ID），两次 ID 集合零重叠
  const secondUsed = new Set<string>([...used, ...firstIds]);
  const second = prepareSnippetCopyNodes(docSchema, snippetBody, secondUsed);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  const secondIds = collectAllIdsFromNodes(second.nodes);
  const combined = [...firstIds, ...secondIds];
  assert.equal(new Set(combined).size, combined.length);
});

test("prepareSnippetCopyNodes preserves single-layer nested snippetRef in full schema (only remapping blockId)", () => {
  const snippetWithNestedRef: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "outer_p",
        content: [{ type: "text", text: "外层说明" }],
      },
      {
        type: "snippetRef",
        id: "nested_sr_1",
        attrs: { snippetId: "snp_child", revision: 4 },
      },
    ],
  };

  const result = prepareSnippetCopyNodes(
    docSchema,
    snippetWithNestedRef,
    new Set(["nested_sr_1"]),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.degradedKinds, []);
  assert.equal(result.nodes.length, 2);
  const refNode = result.nodes[1];
  assert.equal(refNode.type.name, "snippetRef");
  assert.notEqual(refNode.attrs.id, "nested_sr_1");
  assert.equal(refNode.attrs.id, result.idMap.get("nested_sr_1"));
  assert.equal(refNode.attrs.snippetId, "snp_child");
  assert.equal(refNode.attrs.revision, 4);
});

test("FAQ_ANSWER_RESTRICTION degrades unsupported blocks safely, reports degradedKinds, and never allows snippetRef nodes", () => {
  assert.equal(faqSchema.nodes.snippetRef, undefined);
  assert.equal(faqSchema.nodes.details, undefined);
  assert.equal(FAQ_ANSWER_RESTRICTION.leaves?.includes("snippetRef"), false);

  const complexSnippet: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "p_link_to_details",
        content: [
          {
            type: "text",
            text: "查看详情",
            marks: [{ type: "link", attrs: { href: "#det_1" } }],
          },
          { type: "text", text: " 联系 " },
          { type: "mention", attrs: { userId: "usr_alice" } },
        ],
      },
      {
        type: "details",
        id: "det_1",
        attrs: { summary: "展开注意事项" },
        content: [
          {
            type: "paragraph",
            id: "det_p",
            content: [{ type: "text", text: "请先备份配置。" }],
          },
        ],
      },
      {
        type: "snippetRef",
        id: "nested_sr",
        attrs: { snippetId: "snp_nested", revision: 2 },
      },
      {
        type: "apiRef",
        id: "api_1",
        attrs: { apiDefinitionId: "api_auth", operationId: "login" },
      },
      {
        type: "embed",
        id: "emb_1",
        attrs: { provider: "youtube", resourceId: "dQw4w9WgXcQ" },
      },
    ],
  };

  const compat = analyzeSnippetSchemaCompatibility(faqSchema, complexSnippet);
  assert.equal(compat.valid, true);
  assert.equal(compat.compatible, false);
  assert.deepEqual(
    new Set(compat.degradedKinds),
    new Set(["mention", "details", "snippetRef", "apiRef", "embed"]),
  );

  const prepared = prepareSnippetCopyNodes(
    faqSchema,
    complexSnippet,
    new Set(),
  );
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;

  // 所有产出节点均属于 faqSchema 合法块，且绝不包含 snippetRef/details/apiRef/embed/mention
  const types = prepared.nodes.map((n) => n.type.name);
  assert.ok(types.every((t) => t === "paragraph"));
  assert.equal(types.includes("snippetRef"), false);
  assert.equal(types.includes("details"), false);
  const fullText = prepared.nodes.map((n) => n.textContent).join("\n");
  assert.match(fullText, /@usr_alice/);
  assert.match(fullText, /展开注意事项/);
  assert.match(fullText, /请先备份配置/);
  assert.match(fullText, /snp_nested #2/);
  assert.match(fullText, /api_auth/);
  assert.match(fullText, /youtube/);

  // 指向原 details 块的内部锚点也成功重映射到降级后的首块 ID
  const firstPara = prepared.nodes[0].toJSON() as JSONContent;
  const linkMark = firstPara.content?.[0]?.marks?.[0];
  assert.equal(linkMark?.attrs?.href, `#${prepared.nodes[1].attrs.id}`);

  const roundTrip = tiptapToKdoc(
    toKdocInput({
      type: "doc",
      content: prepared.nodes.map((n) => n.toJSON() as JSONContent),
    }),
  );
  assert.equal(roundTrip.ok, true);
});

test("prepareSnippetCopyNodes fails closed on invalid or empty KDoc without side effects", () => {
  assert.equal(
    prepareSnippetCopyNodes(docSchema, { type: "invalid" }, new Set()).ok,
    false,
  );
  assert.equal(
    prepareSnippetCopyNodes(
      docSchema,
      { schema: "kdoc", version: 1, type: "document", content: [] },
      new Set(),
    ).ok,
    false,
  );
  assert.equal(
    prepareSnippetCopyNodes(
      docSchema,
      {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [{ type: "paragraph", id: "only_empty" }],
      },
      new Set(),
    ).ok,
    false,
  );
  const compat = analyzeSnippetSchemaCompatibility(docSchema, null);
  assert.equal(compat.valid, false);
  assert.equal(compat.compatible, false);
  assert.ok(compat.error);
});

test("planSnippetCopyInsertTransaction and planSnippetDetachTransaction support single-step Undo/Redo", () => {
  const initialDoc = docSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "doc_p1" },
        content: [{ type: "text", text: "前置段落" }],
      },
      {
        type: "paragraph",
        attrs: { id: "doc_empty" },
      },
      {
        type: "snippetRef",
        attrs: { id: "doc_sr_1", snippetId: "snp_auth", revision: 5 },
      },
    ],
  });

  let state = EditorState.create({
    doc: initialDoc,
    selection: TextSelection.create(initialDoc, 3),
    plugins: editorStatePlugins(),
  });

  // 先做一次普通文字输入，验证 closeHistory 不会把后续插入合并到先前输入里
  state = state.apply(state.tr.insertText("补充"));
  const beforeInsertText = state.doc.child(0).textContent;

  const copyBody: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "cp_h1",
        attrs: { level: 3 },
        content: [{ type: "text", text: "复用标题" }],
      },
      {
        type: "paragraph",
        id: "cp_p1",
        content: [{ type: "text", text: "复用段落" }],
      },
    ],
  };

  // 在空段落 doc_empty 原地插入副本
  const emptyPos = state.doc.child(0).nodeSize;
  const insertPlanned = planSnippetCopyInsertTransaction(
    state,
    emptyPos,
    copyBody,
    false,
  );
  assert.ok(insertPlanned.tr);
  assert.equal(insertPlanned.result.inserted, true);
  state = state.apply(insertPlanned.tr);

  assert.equal(state.doc.childCount, 4);
  assert.equal(state.doc.child(1).type.name, "heading");
  assert.equal(state.doc.child(2).type.name, "paragraph");
  assert.equal(state.doc.child(2).textContent, "复用段落");
  assert.equal(state.doc.child(3).type.name, "snippetRef");

  // 单步 Undo 完整撤回副本插入，但不撤回先前输入
  let undoWorked = false;
  undo(state, (tr) => {
    state = state.apply(tr);
    undoWorked = true;
  });
  assert.equal(undoWorked, true);
  assert.equal(state.doc.childCount, 3);
  assert.equal(state.doc.child(0).textContent, beforeInsertText);
  assert.equal(state.doc.child(1).attrs.id, "doc_empty");

  // 单步 Redo 恢复插入
  redo(state, (tr) => {
    state = state.apply(tr);
  });
  assert.equal(state.doc.childCount, 4);

  // 原地解除关联 doc_sr_1
  const detachBody: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "src_detached_1",
        content: [{ type: "text", text: "解绑后的第一段" }],
      },
      {
        type: "paragraph",
        id: "src_detached_2",
        content: [{ type: "text", text: "解绑后的第二段" }],
      },
    ],
  };
  const detachPlanned = planSnippetDetachTransaction(
    state,
    "doc_sr_1",
    detachBody,
  );
  assert.ok(detachPlanned.tr);
  assert.equal(detachPlanned.result.inserted, true);
  state = state.apply(detachPlanned.tr);

  assert.equal(state.doc.childCount, 5);
  assert.equal(state.doc.child(3).textContent, "解绑后的第一段");
  assert.equal(state.doc.child(4).textContent, "解绑后的第二段");
  assert.equal(
    collectDocIds(state.doc).includes("doc_sr_1"),
    false,
    "原 snippetRef 已被替换",
  );
  const idsAfterDetach = collectDocIds(state.doc);
  assert.equal(new Set(idsAfterDetach).size, idsAfterDetach.length);

  // 单步 Undo 原子恢复原 snippetRef 节点（含原 blockId / snippetId / revision）
  undo(state, (tr) => {
    state = state.apply(tr);
  });
  assert.equal(state.doc.childCount, 4);
  const restoredRef = state.doc.child(3);
  assert.equal(restoredRef.type.name, "snippetRef");
  assert.equal(restoredRef.attrs.id, "doc_sr_1");
  assert.equal(restoredRef.attrs.snippetId, "snp_auth");
  assert.equal(restoredRef.attrs.revision, 5);

  // 单步 Redo 再次转为可编辑内容
  redo(state, (tr) => {
    state = state.apply(tr);
  });
  assert.equal(state.doc.childCount, 5);
  assert.equal(state.doc.child(3).textContent, "解绑后的第一段");

  // 找不到目标 blockId 时 fail-closed
  const missingPlan = planSnippetDetachTransaction(
    state,
    "not_found_id",
    detachBody,
  );
  assert.equal(missingPlan.tr, null);
  assert.equal(missingPlan.result.inserted, false);
  assert.ok(missingPlan.result.error);
});

test("SnippetRefNodeView renders edit actions in editable mode, disables detach on load failure, and hides actions in read-only mode", async () => {
  const sampleBody: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "snp_p_1",
        content: [{ type: "text", text: "片段正文内容" }],
      },
    ],
  };

  let detachedArgs: unknown[] | null = null;
  let openedArgs: unknown[] | null = null;
  const hostRef: KdocPreviewHostRef = {
    current: {
      locale: "zh-CN",
      assetService: {
        getAsset: async () => {
          throw new Error("unused");
        },
        getAssetVersion: async () => {
          throw new Error("unused");
        },
        getAssetVersionContent: async () => {
          throw new Error("unused");
        },
      },
      documentTitles: {
        getDocumentTitle: async () => null,
      },
      snippets: {
        getSnippetRevision: async () => ({
          body: sampleBody,
          name: "身份认证前置条件",
        }),
      },
      onDetachSnippetRef: (blockId, snippetId, revision, body) => {
        detachedArgs = [blockId, snippetId, revision, body];
      },
      onOpenSnippet: (snippetId, locale) => {
        openedArgs = [snippetId, locale];
      },
    },
  };

  const node = docSchema.nodes.snippetRef.create({
    id: "blk_sr_1",
    snippetId: "snp_auth",
    revision: 3,
  });

  // 1) 编辑态：显示头部元信息与操作按钮，点击解绑/查看源触发回调并阻止冒泡
  const editView = new SnippetRefNodeView(
    { node, view: { editable: true } as unknown as EditorView },
    hostRef,
  );
  // 解析完成前解绑按钮应禁用
  const detachBtn = editView.dom.querySelector<HTMLButtonElement>(
    '[data-action="detach"]',
  );
  const openBtn = editView.dom.querySelector<HTMLButtonElement>(
    '[data-action="open-source"]',
  );
  assert.ok(detachBtn);
  assert.ok(openBtn);
  assert.equal(detachBtn.disabled, true);

  await new Promise((r) => setTimeout(r, 15));

  assert.equal(detachBtn.disabled, false);
  assert.equal(openBtn.hidden, false);
  assert.match(editView.dom.textContent ?? "", /关联引用/);
  assert.match(editView.dom.textContent ?? "", /身份认证前置条件/);
  assert.match(editView.dom.textContent ?? "", /修订 #3/);
  assert.equal(
    editView.stopEvent(
      new domWindow.MouseEvent("click", { bubbles: true }) as unknown as Event,
    ),
    false,
  );
  const btnClick = new domWindow.MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(btnClick, "target", { value: detachBtn });
  assert.equal(editView.stopEvent(btnClick as unknown as Event), true);

  detachBtn.click();
  assert.deepEqual(detachedArgs, ["blk_sr_1", "snp_auth", 3, sampleBody]);

  openBtn.click();
  assert.deepEqual(openedArgs, ["snp_auth", "zh-CN"]);
  editView.destroy();

  // 2) 只读态：严格隐藏所有写操作按钮，保持「引用内容」呈现
  const readOnlyView = new SnippetRefNodeView(
    { node, view: { editable: false } as unknown as EditorView },
    hostRef,
  );
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(readOnlyView.dom.querySelector('[data-action="detach"]'), null);
  assert.equal(
    readOnlyView.dom.querySelector('[data-action="open-source"]'),
    null,
  );
  assert.equal(
    readOnlyView.dom.querySelector(".kdoc-snippet-label")?.textContent,
    "引用内容",
  );
  readOnlyView.destroy();

  // 3) 宿主未提供 onOpenSnippet 且修订解析失败：隐藏查看源按钮、禁用解绑按钮
  const failHostRef: KdocPreviewHostRef = {
    current: {
      locale: "zh-CN",
      assetService: hostRef.current!.assetService,
      documentTitles: hostRef.current!.documentTitles,
      snippets: {
        getSnippetRevision: async () => null,
      },
    },
  };
  const failEditView = new SnippetRefNodeView(
    { node, view: { editable: true } as unknown as EditorView },
    failHostRef,
  );
  await new Promise((r) => setTimeout(r, 15));
  const failDetach = failEditView.dom.querySelector<HTMLButtonElement>(
    '[data-action="detach"]',
  );
  const failOpen = failEditView.dom.querySelector<HTMLButtonElement>(
    '[data-action="open-source"]',
  );
  assert.equal(failDetach?.disabled, true);
  assert.equal(failOpen?.hidden, true);
  failEditView.destroy();
});

test("insertKinds updates snippetRef label to 复用内容 (Snippet) while keeping key and FAQ schema isolation", () => {
  const entry = insertKinds.find(([kind]) => kind === "snippetRef");
  assert.deepEqual(entry, ["snippetRef", "复用内容 (Snippet)"]);
  const grouped = groupInsertItems([
    ["paragraph", "正文文本"],
    ["snippetRef", "复用内容 (Snippet)"],
  ]);
  assert.equal(
    grouped.common.some(
      (item) =>
        item.kind === "snippetRef" && item.label === "复用内容 (Snippet)",
    ),
    true,
  );
  assert.equal(faqSchema.nodes.snippetRef, undefined);
});

test("collectUsedBlockIds respects exclusion range", () => {
  const doc = docSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "keep_1" },
        content: [{ type: "text", text: "A" }],
      },
      {
        type: "snippetRef",
        attrs: { id: "replace_me", snippetId: "snp_1", revision: 1 },
      },
    ],
  });
  const excludeStart = doc.child(0).nodeSize;
  const excludeEnd = excludeStart + doc.child(1).nodeSize;
  const ids = collectUsedBlockIds(doc, excludeStart, excludeEnd);
  assert.equal(ids.has("keep_1"), true);
  assert.equal(ids.has("replace_me"), false);
});
