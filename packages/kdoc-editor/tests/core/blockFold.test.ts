import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { DecorationSet, EditorView } from "@tiptap/pm/view";
import { Window } from "happy-dom";
import {
  FOLD_COLLAPSED_CLASS,
  FOLDED_HIDDEN_CLASS,
  blockFoldKey,
  canFoldNodeAt,
  editorExtensions,
  editorStatePlugins,
  foldableRangeAt,
  isNodeFolded,
  toggleFoldAt,
} from "../../src/core/index.ts";

const schema = getSchema(editorExtensions);

function findNodePos(
  doc: ReturnType<typeof schema.nodeFromJSON>,
  predicate: (node: ReturnType<typeof schema.nodeFromJSON>) => boolean,
): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found !== -1) return false;
    if (predicate(node)) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}

describe("blockFold core logic & plugin", () => {
  test("foldableRangeAt respects heading hierarchy and list sub-list presence", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { id: "h1-a", level: 1 },
          content: [{ type: "text", text: "标题 1" }],
        },
        {
          type: "heading",
          attrs: { id: "h2-a", level: 2 },
          content: [{ type: "text", text: "标题 1.1" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p-sub" },
          content: [{ type: "text", text: "小节正文" }],
        },
        {
          type: "heading",
          attrs: { id: "h2-b", level: 2 },
          content: [{ type: "text", text: "标题 1.2（无下级）" }],
        },
        {
          type: "heading",
          attrs: { id: "h1-b", level: 1 },
          content: [{ type: "text", text: "标题 2（无下级）" }],
        },
        {
          type: "orderedList",
          attrs: { id: "ol-root", start: 1 },
          content: [
            {
              type: "listItem",
              attrs: { id: "li-plain" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-li-1" },
                  content: [{ type: "text", text: "无下级列表项" }],
                },
              ],
            },
            {
              type: "listItem",
              attrs: { id: "li-parent" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-li-2" },
                  content: [{ type: "text", text: "有下级列表项" }],
                },
                {
                  type: "orderedList",
                  attrs: { id: "ol-child", start: 1 },
                  content: [
                    {
                      type: "listItem",
                      attrs: { id: "li-child" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p-li-child" },
                          content: [{ type: "text", text: "二级项" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "taskList",
          attrs: { id: "tl-root" },
          content: [
            {
              type: "taskItem",
              attrs: { id: "ti-plain", checked: false },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-ti-1" },
                  content: [{ type: "text", text: "无下级任务" }],
                },
              ],
            },
            {
              type: "taskItem",
              attrs: { id: "ti-parent", checked: false },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-ti-2" },
                  content: [{ type: "text", text: "有下级任务" }],
                },
                {
                  type: "bulletList",
                  attrs: { id: "bl-in-task" },
                  content: [
                    {
                      type: "listItem",
                      attrs: { id: "li-in-task" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p-in-task" },
                          content: [{ type: "text", text: "任务子项" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    const h1APos = findNodePos(doc, (n) => n.attrs?.id === "h1-a");
    const h2APos = findNodePos(doc, (n) => n.attrs?.id === "h2-a");
    const h2BPos = findNodePos(doc, (n) => n.attrs?.id === "h2-b");
    const h1BPos = findNodePos(doc, (n) => n.attrs?.id === "h1-b");
    const liPlainPos = findNodePos(doc, (n) => n.attrs?.id === "li-plain");
    const liParentPos = findNodePos(doc, (n) => n.attrs?.id === "li-parent");
    const tiPlainPos = findNodePos(doc, (n) => n.attrs?.id === "ti-plain");
    const tiParentPos = findNodePos(doc, (n) => n.attrs?.id === "ti-parent");

    const h1Range = foldableRangeAt(doc, h1APos);
    assert.ok(h1Range, "H1 with following H2/paragraphs should be foldable");
    assert.equal(h1Range.hiddenRanges.length, 3); // h2-a, p-sub, h2-b (stops at h1-b)

    const h2ARange = foldableRangeAt(doc, h2APos);
    assert.ok(h2ARange, "H2 followed by paragraph should be foldable");
    assert.equal(h2ARange.hiddenRanges.length, 1);

    assert.equal(
      canFoldNodeAt(doc, h2BPos),
      false,
      "H2 immediately followed by H1 has no sub-elements",
    );
    assert.equal(
      canFoldNodeAt(doc, h1BPos),
      true,
      "H1 followed by lists has sub-elements",
    );
    assert.equal(
      canFoldNodeAt(doc, liPlainPos),
      false,
      "listItem without sub-list must not be foldable",
    );
    assert.equal(
      canFoldNodeAt(doc, liParentPos),
      true,
      "listItem with nested orderedList must be foldable",
    );
    assert.equal(
      canFoldNodeAt(doc, tiPlainPos),
      false,
      "taskItem without sub-list must not be foldable",
    );
    assert.equal(
      canFoldNodeAt(doc, tiParentPos),
      true,
      "taskItem with nested bulletList must be foldable",
    );
  });

  test("toggleFoldAt decorates hidden ranges without changing doc and auto-unfolds on inner selection", () => {
    const win = new Window({ url: "http://localhost/" });
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: win.document,
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: win,
    });

    try {
      const doc = schema.nodeFromJSON({
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { id: "h-top", level: 1 },
            content: [{ type: "text", text: "总标题" }],
          },
          {
            type: "paragraph",
            attrs: { id: "p-inner" },
            content: [{ type: "text", text: "下级正文" }],
          },
          {
            type: "heading",
            attrs: { id: "h-next", level: 1 },
            content: [{ type: "text", text: "下一同级" }],
          },
        ],
      });

      const host = win.document.createElement("div");
      win.document.body.appendChild(host);
      const state = EditorState.create({
        doc,
        plugins: editorStatePlugins(),
      });
      const view = new EditorView(host, { state });

      const hTopPos = findNodePos(
        view.state.doc,
        (n) => n.attrs?.id === "h-top",
      );
      const pInnerPos = findNodePos(
        view.state.doc,
        (n) => n.attrs?.id === "p-inner",
      );

      // 将光标放入下级正文，再折叠总标题：光标必须安全回退到总标题且文档内容不变
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, pInnerPos + 2),
        ),
      );
      const docBefore = view.state.doc.toJSON();
      assert.equal(toggleFoldAt(view, hTopPos), true);
      assert.equal(isNodeFolded(view.state, hTopPos), true);
      assert.deepEqual(view.state.doc.toJSON(), docBefore);
      assert.ok(
        view.state.selection.from <=
          hTopPos + view.state.doc.nodeAt(hTopPos)!.nodeSize,
        "selection must move out of folded range",
      );

      const decos: DecorationSet =
        blockFoldKey.getState(view.state)?.decorations ?? DecorationSet.empty;
      const foundCollapsed = decos.find(hTopPos, hTopPos + 1);
      assert.ok(
        foundCollapsed.some((d) =>
          String(
            (d as { type?: { attrs?: { class?: string } } }).type?.attrs
              ?.class ?? "",
          ).includes(FOLD_COLLAPSED_CLASS),
        ),
      );
      const foundHidden = decos.find(pInnerPos, pInnerPos + 2);
      assert.ok(
        foundHidden.some((d) =>
          String(
            (d as { type?: { attrs?: { class?: string } } }).type?.attrs
              ?.class ?? "",
          ).includes(FOLDED_HIDDEN_CLASS),
        ),
      );

      // 若选区再次定位到已隐藏正文内（例如 TOC 跳转），插件应自动展开
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, pInnerPos + 2),
        ),
      );
      assert.equal(isNodeFolded(view.state, hTopPos), false);

      view.destroy();
    } finally {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        writable: true,
        value: prevDoc,
      });
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: prevWin,
      });
      win.close();
    }
  });

  test("treats section transparently for heading fold regardless of heading index or top-level origin", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { id: "h2-top", level: 2 },
          content: [{ type: "text", text: "顶层 H2" }],
        },
        {
          type: "section",
          attrs: { id: "sec-a" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p-in-a-before-stop" },
              content: [{ type: "text", text: "仍在顶层 H2 作用域内" }],
            },
            {
              type: "heading",
              attrs: { id: "h2-in-a", level: 2 },
              content: [{ type: "text", text: "section 内非首块 H2" }],
            },
            {
              type: "paragraph",
              attrs: { id: "p-in-a-after" },
              content: [{ type: "text", text: "section 内正文" }],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "p-outside" },
          content: [{ type: "text", text: "section 外正文" }],
        },
        {
          type: "section",
          attrs: { id: "sec-b" },
          content: [
            {
              type: "heading",
              attrs: { id: "h3-in-b", level: 3 },
              content: [{ type: "text", text: "子节 H3" }],
            },
            {
              type: "paragraph",
              attrs: { id: "p-in-b" },
              content: [{ type: "text", text: "子节正文" }],
            },
          ],
        },
        {
          type: "section",
          attrs: { id: "sec-c" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p-in-c-before" },
              content: [{ type: "text", text: "停止标题前" }],
            },
            {
              type: "heading",
              attrs: { id: "h2-in-c", level: 2 },
              content: [{ type: "text", text: "下一同级 H2" }],
            },
          ],
        },
      ],
    });

    const posOf = (id: string) => findNodePos(doc, (n) => n.attrs?.id === id);

    // 1. 顶层 H2 穿透进入后续 section A，只折叠停止标题前的段落，不误藏整个 section A
    const topH2Range = foldableRangeAt(doc, posOf("h2-top"));
    assert.ok(topH2Range);
    assert.deepEqual(
      topH2Range.hiddenRanges.map((r) => r.from),
      [posOf("p-in-a-before-stop")],
    );

    // 2. section 内非首块 H2 同样穿透到 section 外正文、整个子 section B 以及 section C 的前导段落，停在 h2-in-c 前
    const midH2Range = foldableRangeAt(doc, posOf("h2-in-a"));
    assert.ok(midH2Range);
    assert.deepEqual(
      midH2Range.hiddenRanges.map((r) => r.from),
      [
        posOf("p-in-a-after"),
        posOf("p-outside"),
        posOf("sec-b"),
        posOf("p-in-c-before"),
      ],
    );
  });
});
