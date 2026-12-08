import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Window } from "happy-dom";
import { getSchema } from "@tiptap/core";
import { undo, undoDepth } from "@tiptap/pm/history";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { EditorView, type DecorationSet } from "@tiptap/pm/view";
import {
  annotationHighlightDecorations,
  annotationHighlightKey,
  annotationHighlightPlugin,
  extractAnnotationHitsFromElement,
  findAnnotationHitsAtPos,
  type AnnotationClickHit,
  type AnnotationHighlightMeta,
} from "../../src/core/annotationHighlight.ts";
import { bubbleView } from "../../src/core/bubbleContext.ts";
import {
  editorExtensions,
  editorStatePlugins,
} from "../../src/core/extensions.ts";
import type { AnnotationThreadInput } from "../../src/core/annotationAnchor.ts";

const schema = getSchema(editorExtensions);

function withDom(run: () => void | Promise<void>) {
  const win = new Window({ url: "https://example.test/" });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    MouseEvent: globalThis.MouseEvent,
  };
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    HTMLElement: win.HTMLElement,
    MouseEvent: win.MouseEvent,
  });
  return Promise.resolve(run()).finally(() => {
    Object.assign(globalThis, prev);
    win.close();
  });
}

function buildState() {
  return EditorState.create({
    doc: schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p-1" },
          content: [{ type: "text", text: "ABCDEFGHIJKL" }],
        },
        {
          type: "image",
          attrs: { id: "img-1", assetId: "as_1", altText: "架构图" },
        },
        {
          type: "table",
          attrs: { id: "tbl-1" },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "cell-p-1" },
                      content: [{ type: "text", text: "单元格" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }),
    schema,
    plugins: editorStatePlugins(),
  });
}

const sampleThreads: AnnotationThreadInput[] = [
  {
    threadId: "at_open_1",
    status: "open",
    anchor: {
      kind: "text_range",
      startBlockId: "p-1",
      endBlockId: "p-1",
      exactText: "ABCDEF",
      prefix: "",
      suffix: "GHIJKL",
      startOffset: 0,
      endOffset: 6,
    },
  },
  {
    threadId: "at_open_2",
    status: "open",
    anchor: {
      kind: "text_range",
      startBlockId: "p-1",
      endBlockId: "p-1",
      exactText: "DEFGHI",
      prefix: "ABC",
      suffix: "JKL",
      startOffset: 3,
      endOffset: 9,
    },
  },
  {
    threadId: "at_resolved_1",
    status: "resolved",
    anchor: {
      kind: "text_range",
      startBlockId: "p-1",
      endBlockId: "p-1",
      exactText: "JKL",
      prefix: "ABCDEFGHI",
      suffix: "",
      startOffset: 9,
      endOffset: 12,
    },
  },
  {
    threadId: "at_img_1",
    status: "open",
    anchor: {
      kind: "block",
      blockId: "img-1",
      blockType: "image",
      excerpt: "架构图",
    },
  },
];

function applyMeta(state: EditorState, meta: AnnotationHighlightMeta) {
  const tr = state.tr
    .setMeta(annotationHighlightKey, meta)
    .setMeta("addToHistory", false);
  return { tr, state: state.apply(tr) };
}

function summarizeDecos(decos: DecorationSet) {
  return decos
    .find()
    .map((d) => ({
      from: d.from,
      to: d.to,
      class: d.type.attrs.class,
      ids: d.type.attrs["data-annotation-thread-ids"],
      count: d.type.attrs["data-annotation-count"],
    }))
    .sort((a, b) => a.from - b.from);
}

describe("annotationHighlight: decorations, overlap, zero history & click hits", () => {
  test("renders segmented overlap decorations for open threads, hides resolved unless focused, and marks active", () => {
    const base = buildState();
    const { tr, state } = applyMeta(base, {
      threads: sampleThreads,
      activeThreadId: "at_open_1",
    });
    assert.equal(tr.docChanged, false);
    assert.deepEqual(state.doc.toJSON(), base.doc.toJSON());

    const decos = annotationHighlightDecorations(state);
    const summary = summarizeDecos(decos);
    // "ABC" (1..4) -> at_open_1 (active)
    // "DEF" (4..7) -> at_open_1,at_open_2 (overlap + active)
    // "GHI" (7..10) -> at_open_2
    // img-1 (14..15) -> at_img_1 (block)
    // "JKL" (resolved) 默认隐藏
    assert.equal(summary.length, 4);
    assert.equal(summary[0].ids, "at_open_1");
    assert.match(summary[0].class, /kdoc-annotation-active/);
    assert.equal(summary[1].ids, "at_open_1,at_open_2");
    assert.equal(summary[1].count, "2");
    assert.match(summary[1].class, /kdoc-annotation-overlap/);
    assert.equal(summary[2].ids, "at_open_2");
    assert.equal(summary[3].ids, "at_img_1");
    assert.match(summary[3].class, /kdoc-annotation-block/);

    // 临时聚焦已解决线程时，渲染 kdoc-annotation-resolved
    const { state: focusedState } = applyMeta(state, {
      focusedResolvedThreadId: "at_resolved_1",
    });
    const focusedSummary = summarizeDecos(
      annotationHighlightDecorations(focusedState),
    );
    const resolvedSeg = focusedSummary.find((s) => s.ids === "at_resolved_1");
    assert.ok(resolvedSeg);
    assert.match(resolvedSeg.class, /kdoc-annotation-resolved/);
  });

  test("renders a temporary draft annotation highlight and clears it on null", () => {
    const base = buildState();
    const draftAnchor = {
      kind: "text_range" as const,
      startBlockId: "p-1",
      endBlockId: "p-1",
      exactText: "CDEF",
      prefix: "AB",
      suffix: "GHIJKL",
      startOffset: 2,
      endOffset: 6,
    };

    // 起草态：即使原生选区已因侧栏输入框聚焦而消失，正文仍保留高亮。
    const { tr, state } = applyMeta(base, { draftAnchor });
    assert.equal(tr.docChanged, false);
    assert.equal(undoDepth(state), 0);
    assert.deepEqual(state.doc.toJSON(), base.doc.toJSON());
    const draftSummary = summarizeDecos(annotationHighlightDecorations(state));
    assert.equal(draftSummary.length, 1);
    assert.equal(
      draftSummary[0].class,
      "kdoc-annotation-range kdoc-annotation-draft",
    );
    assert.equal(draftSummary[0].ids, undefined);
    assert.equal(draftSummary[0].count, undefined);

    // 整块批注起草态复用块高亮样式。
    const { state: blockState } = applyMeta(state, {
      draftAnchor: {
        kind: "block",
        blockId: "img-1",
        blockType: "image",
        excerpt: "架构图",
      },
    });
    const blockSummary = summarizeDecos(
      annotationHighlightDecorations(blockState),
    );
    assert.equal(blockSummary.length, 1);
    assert.match(blockSummary[0].class ?? "", /kdoc-annotation-block/);
    assert.match(blockSummary[0].class ?? "", /kdoc-annotation-draft/);

    // 取消/提交后清空草稿锚点，临时高亮随之移除。
    const { state: clearedState } = applyMeta(blockState, {
      draftAnchor: null,
    });
    assert.deepEqual(annotationHighlightDecorations(clearedState).find(), []);
    assert.equal(undoDepth(clearedState), 0);
  });

  test("never pollutes ProseMirror undo history or triggers docChanged", () => {
    let state = buildState();
    assert.equal(undoDepth(state), 0);

    // 1. 先做批注高亮刷新（addToHistory: false）
    state = applyMeta(state, {
      threads: sampleThreads,
      activeThreadId: "at_open_1",
    }).state;
    assert.equal(undoDepth(state), 0, "highlight meta must not enter history");
    assert.equal(undo(state), false);

    // 2. 作者编辑一次正文，再切换 3 次批注高亮激活态
    state = state.apply(state.tr.insertText("新前缀", 1));
    assert.equal(undoDepth(state), 1);
    const docAfterEdit = state.doc.toJSON();

    state = applyMeta(state, { activeThreadId: "at_open_2" }).state;
    state = applyMeta(state, { activeThreadId: "at_img_1" }).state;
    state = applyMeta(state, { activeThreadId: null }).state;
    assert.equal(
      undoDepth(state),
      1,
      "switching active annotation must not push history steps",
    );
    assert.deepEqual(state.doc.toJSON(), docAfterEdit);

    // 3. 一次 Ctrl/Cmd+Z 直接撤销作者的那次正文编辑，且批注仍按新文档重定位
    let undoneState: EditorState | null = null;
    const ok = undo(state, (tr) => {
      undoneState = state.apply(tr);
    });
    assert.equal(ok, true);
    assert.ok(undoneState);
    assert.equal(
      (undoneState as EditorState).doc.child(0).textContent,
      "ABCDEFGHIJKL",
    );
    assert.equal(undoDepth(undoneState), 0);
  });

  test("identifies single and overlapping thread hits from pos and DOM click", async () => {
    await withDom(() => {
      const clickedBatches: AnnotationClickHit[][] = [];
      const state0 = EditorState.create({
        doc: buildState().doc,
        schema,
        plugins: [
          annotationHighlightPlugin({
            onSelectThreads: (hits) => clickedBatches.push([...hits]),
          }),
        ],
      });

      const host = document.createElement("div");
      document.body.appendChild(host);
      const view = new EditorView(host, { state: state0 });

      view.dispatch(
        view.state.tr
          .setMeta(annotationHighlightKey, { threads: sampleThreads })
          .setMeta("addToHistory", false),
      );

      // 纯 pos 命中：pos=2 -> 仅 at_open_1；pos=5 -> 重叠 at_open_1 + at_open_2
      assert.deepEqual(
        findAnnotationHitsAtPos(view.state, 2).map((h) => h.threadId),
        ["at_open_1"],
      );
      assert.deepEqual(
        findAnnotationHitsAtPos(view.state, 5).map((h) => h.threadId),
        ["at_open_1", "at_open_2"],
      );

      const overlapSpan = host.querySelector<HTMLElement>(
        '[data-annotation-thread-ids="at_open_1,at_open_2"]',
      );
      assert.ok(overlapSpan);
      assert.deepEqual(
        extractAnnotationHitsFromElement(view.state, overlapSpan).map(
          (h) => h.threadId,
        ),
        ["at_open_1", "at_open_2"],
      );

      // 模拟真实 DOM 点击重叠高亮
      overlapSpan.dispatchEvent(
        new MouseEvent("click", { bubbles: true, clientX: 20, clientY: 10 }),
      );
      assert.equal(clickedBatches.length, 1);
      assert.deepEqual(
        clickedBatches[0].map((h) => h.threadId),
        ["at_open_1", "at_open_2"],
      );

      view.destroy();
    });
  });

  test("bubbleView renders annotation-only context when editable=false and canAnnotate=true", () => {
    const state = buildState();
    const textSel = TextSelection.create(state.doc, 1, 5);
    const roWithAnnotate = bubbleView(textSel, {
      editable: false,
      canAnnotate: true,
    });
    assert.deepEqual(roWithAnnotate, {
      context: "annotation",
      inlineMarks: false,
      canAnnotate: true,
      annotationOnly: true,
    });

    const roWithoutAnnotate = bubbleView(textSel, {
      editable: false,
      canAnnotate: false,
    });
    assert.equal(Boolean(roWithoutAnnotate.annotationOnly), false);
    assert.equal(roWithoutAnnotate.inlineMarks, false);

    // 编辑态保留原有格式上下文，无 options 时保持向后兼容键集合
    assert.deepEqual(bubbleView(textSel), {
      context: "text",
      inlineMarks: true,
    });
    const editText = bubbleView(textSel, {
      editable: true,
      canAnnotate: true,
    });
    assert.deepEqual(editText, {
      context: "text",
      inlineMarks: true,
      canAnnotate: true,
    });

    const imgSel = NodeSelection.create(state.doc, 14);
    assert.equal(
      bubbleView(imgSel, { editable: true, canAnnotate: true }).context,
      "image",
    );
    assert.equal(
      bubbleView(imgSel, { editable: false, canAnnotate: true }).context,
      "annotation",
    );
  });

  test("keeps open text_range highlight on partial edits/replacements, and reports deletedTextThreadIds only when all text is deleted", () => {
    let state = applyMeta(buildState(), {
      threads: sampleThreads,
    }).state;

    // 1. 修改划词内容（在 "ABCDEF" 内部插入、部分删除、整段替换成新词），高亮不能消失
    state = state.apply(state.tr.insertText("XYZ", 3)); // "ABXYZCDEFGHIJKL"
    let hl = annotationHighlightKey.getState(state)!;
    assert.deepEqual(hl.deletedTextThreadIds, []);
    let open1 = hl.resolved.find((r) => r.threadId === "at_open_1")!;
    assert.equal(open1.resolvedState, "anchored");
    assert.equal(
      state.doc.textBetween(open1.ranges[0].from, open1.ranges[0].to, ""),
      "ABXYZCDEF",
    );

    // 即使随后 React 触发只改 activeThreadId / threads 的非文档事务，实时映射范围仍保留
    state = applyMeta(state, {
      threads: sampleThreads,
      activeThreadId: "at_open_1",
    }).state;
    hl = annotationHighlightKey.getState(state)!;
    open1 = hl.resolved.find((r) => r.threadId === "at_open_1")!;
    assert.equal(open1.resolvedState, "anchored");
    assert.equal(
      state.doc.textBetween(open1.ranges[0].from, open1.ranges[0].to, ""),
      "ABXYZCDEF",
    );

    // 选中并替换为新内容：依然保留高亮
    state = state.apply(
      state.tr.insertText("新划词", open1.ranges[0].from, open1.ranges[0].to),
    );
    hl = annotationHighlightKey.getState(state)!;
    assert.deepEqual(hl.deletedTextThreadIds, []);
    open1 = hl.resolved.find((r) => r.threadId === "at_open_1")!;
    assert.equal(open1.resolvedState, "anchored");
    assert.equal(
      state.doc.textBetween(open1.ranges[0].from, open1.ranges[0].to, ""),
      "新划词",
    );

    // 2. 把该划词批注的所有文字全部删除：标记为待删除线程
    state = state.apply(
      state.tr.delete(open1.ranges[0].from, open1.ranges[0].to),
    );
    hl = annotationHighlightKey.getState(state)!;
    assert.deepEqual(hl.deletedTextThreadIds, ["at_open_1"]);
    assert.equal(
      hl.resolved.find((r) => r.threadId === "at_open_1")?.resolvedState,
      "detached",
    );

    // 非文档事务立即清空一次性 deletedTextThreadIds
    state = applyMeta(state, { activeThreadId: null }).state;
    assert.deepEqual(
      annotationHighlightKey.getState(state)!.deletedTextThreadIds,
      [],
    );
  });

  test("resolved annotation only highlights while focusedResolvedThreadId or pulseThreadId is set, never permanently via activeThreadId", () => {
    const base = buildState();
    const { state } = applyMeta(base, {
      threads: sampleThreads,
      activeThreadId: "at_resolved_1",
      focusedResolvedThreadId: null,
      pulseThreadId: null,
    });
    const summaryOnlyActive = summarizeDecos(
      annotationHighlightDecorations(state),
    );
    assert.equal(
      summaryOnlyActive.some((s) => (s.ids ?? "").includes("at_resolved_1")),
      false,
    );

    const { state: focusedState } = applyMeta(state, {
      focusedResolvedThreadId: "at_resolved_1",
    });
    const summaryFocused = summarizeDecos(
      annotationHighlightDecorations(focusedState),
    );
    assert.equal(
      summaryFocused.some((s) => (s.ids ?? "").includes("at_resolved_1")),
      true,
    );

    const { state: clearedState } = applyMeta(focusedState, {
      focusedResolvedThreadId: null,
      pulseThreadId: null,
    });
    const summaryCleared = summarizeDecos(
      annotationHighlightDecorations(clearedState),
    );
    assert.equal(
      summaryCleared.some((s) => (s.ids ?? "").includes("at_resolved_1")),
      false,
    );
  });
});
