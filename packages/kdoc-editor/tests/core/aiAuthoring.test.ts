import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { undo } from "@tiptap/pm/history";
import {
  aiAnchorHighlightDecorations,
  aiAnchorHighlightKey,
  aiLiveStreamDecorations,
  aiLiveStreamKey,
  applyAiPreviewToEditor,
  applyWholeDocumentKdocToEditor,
  captureAiAnchor,
  collapseAiSelection,
  createFaqEditorExtensions,
  editorExtensions,
  editorJSON,
  editorStatePlugins,
  FAQ_ANSWER_RESTRICTION,
  KDOC_AI_DEFAULT_LOCALES,
  planAiApplyTransaction,
  renderKdocPreviewHtml,
  renderStreamingMarkdownToHtml,
  resolveAiTargetLocaleOptions,
  resolveDefaultAiTargetLocale,
  setDocumentLiveStream,
} from "../../src/core/index.ts";

import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";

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

test("P9-T006 follow-up: AI apply collapses the captured range before history so undo restores a caret", () => {
  const base = makeDocState();
  const paraPos = base.doc.child(0).nodeSize;
  const from = paraPos + 1;
  const to = from + base.doc.child(1).content.size;
  const selectedState = base.apply(
    base.tr.setSelection(TextSelection.create(base.doc, from, to)),
  );
  const anchor = captureAiAnchor(selectedState, "selection");
  assert.equal(anchor.fullBlockSelected, true);
  assert.equal(selectedState.selection.empty, false);

  const collapse = collapseAiSelection(selectedState, anchor.to);
  assert.ok(collapse, "non-empty AI range must produce a collapse transaction");
  assert.equal(collapse.getMeta("addToHistory"), false);
  const collapsedState = selectedState.apply(collapse);
  assert.equal(collapsedState.selection.empty, true);

  const kdocPreview = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "ai_blk_1",
        content: [{ type: "text", text: "Replaced block" }],
      },
    ],
  };
  const tr = planAiApplyTransaction(
    collapsedState,
    anchor,
    kdocPreview,
    "replace",
  );
  assert.ok(tr);
  const appliedState = collapsedState.apply(tr);
  let undoneState = appliedState;
  undo(appliedState, (undoTr) => {
    undoneState = appliedState.apply(undoTr);
  });
  assert.equal(
    undoneState.selection.empty,
    true,
    "undo must restore the collapsed AI baseline, not the pre-AI range",
  );
  assert.equal(
    undoneState.doc.child(1).textContent,
    "Hello world from DocFabric.",
  );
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

test("resolveAiTargetLocaleOptions preserves current locale and defaults target locale to it", () => {
  const enOptions = resolveAiTargetLocaleOptions(
    KDOC_AI_DEFAULT_LOCALES,
    "en-US",
  );
  assert.equal(enOptions.length, KDOC_AI_DEFAULT_LOCALES.length);
  assert.ok(
    enOptions.some((item) => item.value === "en-US"),
    "current locale must remain selectable for translating copied source text into the active template locale",
  );
  assert.ok(enOptions.some((item) => item.value === "zh-CN"));
  assert.equal(resolveDefaultAiTargetLocale(enOptions, "en-us"), "en-US");

  const customOptions = resolveAiTargetLocaleOptions(
    KDOC_AI_DEFAULT_LOCALES,
    "zh-TW",
  );
  assert.equal(customOptions[0]?.value, "zh-TW");
  assert.equal(resolveDefaultAiTargetLocale(customOptions, "zh-TW"), "zh-TW");

  const fallbackOptions = resolveAiTargetLocaleOptions();
  assert.equal(
    resolveDefaultAiTargetLocale(fallbackOptions),
    KDOC_AI_DEFAULT_LOCALES[0].value,
  );
});

test("aiAnchorHighlightPlugin retains visual selection highlight across list items and clears cleanly", () => {
  const doc = docSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "bulletList",
        attrs: { id: "blk-list-1" },
        content: [
          {
            type: "listItem",
            attrs: { id: "li-1" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-1" },
                content: [{ type: "text", text: "第一条领域规则" }],
              },
            ],
          },
          {
            type: "listItem",
            attrs: { id: "li-2" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-2" },
                content: [{ type: "text", text: "第二条领域对象" }],
              },
            ],
          },
        ],
      },
    ],
  });
  const base = EditorState.create({ doc, plugins: editorStatePlugins() });
  const selected = base.apply(
    base.tr.setSelection(
      TextSelection.create(base.doc, 3, base.doc.content.size - 3),
    ),
  );
  const anchor = captureAiAnchor(selected, "selection");

  const highlighted = selected.apply(
    selected.tr
      .setMeta(aiAnchorHighlightKey, {
        mode: anchor.mode,
        from: anchor.from,
        to: anchor.to,
        blockPos: anchor.blockPos,
        blockEnd: anchor.blockEnd,
      })
      .setMeta("addToHistory", false),
  );
  const decos = aiAnchorHighlightDecorations(highlighted).find();
  assert.equal(
    decos.length,
    1,
    "expected selection inline decoration spanning the captured range",
  );
  assert.equal(decos[0]?.from, anchor.from);
  assert.equal(decos[0]?.to, anchor.to);
  assert.equal(highlighted.doc.eq(selected.doc), true);

  const cleared = highlighted.apply(
    highlighted.tr
      .setMeta(aiAnchorHighlightKey, null)
      .setMeta("addToHistory", false),
  );
  assert.equal(aiAnchorHighlightDecorations(cleared).find().length, 0);
});

test("renderStreamingMarkdownToHtml renders live Markdown/KDoc blocks safely with typewriter caret", () => {
  const waiting = renderStreamingMarkdownToHtml("", true);
  assert.match(waiting, /正在生成内容/);
  assert.match(waiting, /kdoc-ai-stream-caret/);

  const partial = [
    "# 快速部署",
    "",
    "支持 **加粗** 与 `pnpm build`，以及 [官网](https://example.com) 和 [恶意](javascript:alert(1))。",
    "",
    "> [!TIP]",
    "> 提前准备环境变量。",
    "",
    "```ts",
    "const ready = true;",
  ].join("\n");
  const html = renderStreamingMarkdownToHtml(partial, true);
  assert.match(html, /<h1[^>]*>快速部署<\/h1>/);
  assert.match(html, /<strong>加粗<\/strong>/);
  assert.match(html, /<code class="kdoc-inline-code">pnpm build<\/code>/);
  assert.match(html, /href="https:\/\/example\.com"/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /class="kdoc-callout" data-kind="tip"/);
  assert.match(html, /tok-kw.*const.*ready.*tok-kw.*true/);
  assert.match(html, /kdoc-ai-stream-caret/);

  const xssHtml = renderStreamingMarkdownToHtml(
    "安全文本 <script>alert(1)</script><img src=x onerror=alert(1)>",
    true,
  );
  assert.doesNotMatch(xssHtml, /<script|<img|onerror=/i);
  assert.match(xssHtml, /安全文本/);

  const containersHtml = renderStreamingMarkdownToHtml(
    [
      ":::steps",
      ":::step",
      "第一步：初始化",
      ":::",
      ":::step",
      "第二步：验证",
      ":::",
      ":::",
      "",
      ":::details[展开细节]",
      "详细说明文本",
      ":::",
    ].join("\n"),
    true,
  );
  assert.match(containersHtml, /class="kdoc-steps"/);
  assert.match(containersHtml, /第一步：初始化/);
  assert.match(containersHtml, /<details open class="kdoc-details"/);

  const implicitStepsHtml = renderStreamingMarkdownToHtml(
    [
      ":::steps",
      "1. 明确测试范围",
      "补充说明：关注边界条件",
      "2. 拆解测试点",
      ":::",
    ].join("\n"),
    false,
  );
  assert.equal((implicitStepsHtml.match(/class="kdoc-step"/g) ?? []).length, 2);
  assert.match(implicitStepsHtml, /补充说明：关注边界条件/);

  const bracketStepsHtml = renderStreamingMarkdownToHtml(
    [
      ":::steps",
      ":::step[1. 分析需求与拆解功能]",
      "目标是弄清楚要验证什么。",
      "- 逐条阅读需求",
      "- 识别输入输出",
      ":::",
      ":::step[2. 提取测试点]",
      "确定验证维度。",
      ":::",
      ":::",
    ].join("\n"),
    false,
  );
  assert.equal((bracketStepsHtml.match(/class="kdoc-step"/g) ?? []).length, 2);
  assert.doesNotMatch(bracketStepsHtml, /:::step/);
  assert.match(bracketStepsHtml, /分析需求与拆解功能/);
  assert.match(bracketStepsHtml, /提取测试点/);
});

test("aiLiveStreamPlugin renders in-editor live widget on empty paragraph without mutating doc and clears atomically on apply", () => {
  const base = makeDocState();
  // Position inside trailing empty paragraph blk-empty-1 (child index 3)
  let emptyPos = 0;
  for (let i = 0; i < 3; i += 1) {
    emptyPos += base.doc.child(i).nodeSize;
  }
  const focused = base.apply(
    base.tr.setSelection(TextSelection.near(base.doc.resolve(emptyPos + 1))),
  );
  const anchor = captureAiAnchor(focused, "insert", emptyPos);

  const streaming = focused.apply(
    focused.tr
      .setMeta(aiLiveStreamKey, {
        anchor,
        text: "## 实时起草\n\n正在逐字输出…",
        streaming: true,
      })
      .setMeta("addToHistory", false),
  );
  assert.equal(
    streaming.doc.eq(focused.doc),
    true,
    "live stream must not mutate doc",
  );
  const decos = aiLiveStreamDecorations(streaming).find();
  assert.equal(
    decos.length,
    2,
    "expected widget decoration + empty-paragraph placeholder decoration",
  );
  assert.equal(decos[0]?.from, emptyPos);

  const commitTr = planAiApplyTransaction(
    streaming,
    anchor,
    {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "heading",
          id: "ai-h-1",
          attrs: { level: 2 },
          content: [{ type: "text", text: "实时起草" }],
        },
        {
          type: "paragraph",
          id: "ai-p-1",
          content: [{ type: "text", text: "正在逐字输出…" }],
        },
      ],
    },
    "insert_below",
  );
  assert.ok(commitTr);
  const committed = streaming.apply(commitTr);
  assert.equal(
    aiLiveStreamDecorations(committed).find().length,
    0,
    "committing final KDoc must atomically clear live stream decoration",
  );
  assert.equal(committed.doc.child(3).type.name, "heading");
  assert.equal(committed.doc.child(4).textContent, "正在逐字输出…");

  // Single Ctrl+Z reverts the entire committed AI output cleanly
  let undone = committed;
  undo(committed, (undoTr) => {
    undone = committed.apply(undoTr);
  });
  assert.equal(undone.doc.childCount, 4);
  assert.equal(undone.doc.child(3).attrs.id, "blk-empty-1");
  assert.equal(undone.doc.child(3).textContent, "");

  // Non-empty block insert places live widget right after the block
  const headAnchor = captureAiAnchor(focused, "insert", 0);
  const afterBlock = focused.apply(
    focused.tr
      .setMeta(aiLiveStreamKey, {
        anchor: headAnchor,
        text: "- 第一项\n- 第二项",
        streaming: true,
      })
      .setMeta("addToHistory", false),
  );
  const afterDecos = aiLiveStreamDecorations(afterBlock).find();
  assert.equal(afterDecos.length, 1);
  assert.equal(afterDecos[0]?.from, base.doc.child(0).nodeSize);
});

test("renderKdocPreviewHtml renders validated KDoc preview safely without internal blockId labels", () => {
  const html = renderKdocPreviewHtml({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "ai_blk_1",
        attrs: { level: 3 },
        content: [{ type: "text", text: "领域对象" }],
      },
      {
        type: "callout",
        id: "ai_blk_2",
        attrs: { kind: "tip" },
        content: [
          {
            type: "paragraph",
            id: "ai_blk_3",
            content: [
              { type: "text", text: "核心特征：" },
              {
                type: "text",
                text: "内聚规则",
                marks: [{ type: "bold" }],
              },
            ],
          },
        ],
      },
    ],
  });
  assert.ok(html);
  assert.match(html, /<h3 class="kdoc-heading kdoc-h3">领域对象<\/h3>/);
  assert.match(html, /<strong>内聚规则<\/strong>/);
  assert.doesNotMatch(html, /ai_blk_1|ai_blk_2/);
  assert.equal(renderKdocPreviewHtml({ invalid: true }), null);

  const enHtml = renderKdocPreviewHtml(
    {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "callout",
          id: "ai_blk_en",
          attrs: { kind: "tip" },
          content: [
            {
              type: "paragraph",
              id: "ai_blk_en_p",
              content: [{ type: "text", text: "Use HTTPS." }],
            },
          ],
        },
      ],
    },
    { locale: "en-US" },
  );
  assert.ok(enHtml);
  assert.match(enHtml, /<div class="kdoc-callout-title">Tip<\/div>/);
});

test("applyWholeDocumentKdocToEditor replaces or appends whole document in one undoable transaction and setDocumentLiveStream anchors cleanly", () => {
  const doc = docSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "orig_1" },
        content: [{ type: "text", text: "原始内容" }],
      },
    ],
  });
  let state = EditorState.create({
    doc,
    schema: docSchema,
    plugins: editorStatePlugins(),
  });
  let focusCalled = false;
  const fakeEditor = {
    isDestroyed: false,
    get state() {
      return state;
    },
    view: {
      dispatch(tr: Parameters<EditorState["apply"]>[0]) {
        state = state.apply(tr);
      },
    },
    commands: {
      focus() {
        focusCalled = true;
      },
    },
  } as unknown as Parameters<typeof applyWholeDocumentKdocToEditor>[0];

  setDocumentLiveStream(fakeEditor, { text: "实时翻译段落", streaming: true });
  assert.ok(aiLiveStreamKey.getState(state));
  assert.equal(aiLiveStreamKey.getState(state)?.text, "实时翻译段落");

  const nextKdoc = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "new_h1",
        attrs: { level: 2 },
        content: [{ type: "text", text: "新标题" }],
      },
      {
        type: "paragraph",
        id: "new_p1",
        content: [{ type: "text", text: "新正文" }],
      },
    ],
  };

  assert.equal(
    applyWholeDocumentKdocToEditor(fakeEditor, nextKdoc, "replace"),
    true,
  );
  assert.equal(focusCalled, true);
  assert.equal(aiLiveStreamKey.getState(state), null);
  assert.equal(state.doc.childCount, 2);
  assert.equal(state.doc.child(0).textContent, "新标题");
  assert.equal(state.doc.child(1).textContent, "新正文");

  // Single Ctrl+Z reverts the entire whole-document replacement.
  assert.equal(
    undo(state, (tr) => {
      state = state.apply(tr);
    }),
    true,
  );
  assert.equal(state.doc.childCount, 1);
  assert.equal(state.doc.child(0).textContent, "原始内容");

  // Append mode adds blocks after existing content with unique block IDs.
  assert.equal(
    applyWholeDocumentKdocToEditor(
      fakeEditor,
      {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "orig_1",
            content: [{ type: "text", text: "追加段落" }],
          },
        ],
      },
      "append",
    ),
    true,
  );
  assert.equal(state.doc.childCount, 2);
  assert.equal(state.doc.child(0).textContent, "原始内容");
  assert.equal(state.doc.child(1).textContent, "追加段落");
  assert.notEqual(state.doc.child(1).attrs.id, "orig_1");
});

test("applyWholeDocumentKdocToEditor with image omitting altText round-trips cleanly through editorJSON and tiptapToKdoc", () => {
  const initialDoc = docSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "orig_1" },
        content: [{ type: "text", text: "原文" }],
      },
    ],
  });
  let state = EditorState.create({
    doc: initialDoc,
    schema: docSchema,
    plugins: editorStatePlugins(),
  });
  const fakeEditor = {
    isDestroyed: false,
    get state() {
      return state;
    },
    getJSON() {
      return state.doc.toJSON();
    },
    view: {
      dispatch(tr: Parameters<EditorState["apply"]>[0]) {
        state = state.apply(tr);
      },
    },
    commands: {
      focus() {},
    },
  } as unknown as Parameters<typeof applyWholeDocumentKdocToEditor>[0] &
    Parameters<typeof editorJSON>[0];

  const translatedKdoc = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "tr_p1",
        content: [{ type: "text", text: "Translated" }],
      },
      {
        type: "image",
        id: "tr_img1",
        attrs: { assetId: "ast_default_alt" },
      },
    ],
  };

  assert.equal(
    applyWholeDocumentKdocToEditor(fakeEditor, translatedKdoc, "replace"),
    true,
  );
  const normalized = editorJSON(fakeEditor);
  const roundTrip = tiptapToKdoc(normalized);
  assert.equal(roundTrip.ok, true);
  if (roundTrip.ok) {
    assert.deepEqual(roundTrip.value, translatedKdoc);
  }
});

test("renderStreamingMarkdownToHtml renders streaming tables, 4-backtick code fences, tabs, and divider caret cleanly", () => {
  const tableAndCode = [
    "| 参数 | 说明 |",
    "| --- | --- |",
    "| token | 正在输",
  ].join("\n");
  const tableHtml = renderStreamingMarkdownToHtml(tableAndCode, true);
  assert.match(tableHtml, /<table class="kdoc-table">/);
  assert.match(tableHtml, /<th[^>]*><p class="kdoc-p">参数<\/p><\/th>/);
  assert.match(
    tableHtml,
    /<td[^>]*><p class="kdoc-p">正在输<span class="kdoc-ai-stream-caret"/,
  );

  const fourTick = [
    "````markdown",
    "```ts",
    "const x = 1;",
    "```",
    "````",
  ].join("\n");
  const codeHtml = renderStreamingMarkdownToHtml(fourTick, true);
  assert.match(codeHtml, /<figure class="kdoc-code" data-language="markdown">/);
  assert.match(codeHtml, /const x = 1;/);

  const tabsHtml = renderStreamingMarkdownToHtml(
    [
      ":::tabs",
      ":::tab[cURL]",
      "请求头",
      ":::",
      ":::tab[SDK]",
      "客户端",
      ":::",
      ":::",
    ].join("\n"),
    true,
  );
  assert.match(tabsHtml, /class="kdoc-tabs"/);
  assert.match(tabsHtml, />cURL<\/button>/);
  assert.match(tabsHtml, />SDK<\/button>/);

  const dividerHtml = renderStreamingMarkdownToHtml("上文\n\n---", true);
  assert.match(
    dividerHtml,
    /<hr class="kdoc-divider" \/><span class="kdoc-ai-stream-caret"/,
  );
});
