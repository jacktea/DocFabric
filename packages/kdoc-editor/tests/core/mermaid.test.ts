import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { Editor, getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  MERMAID_STARTER_TEMPLATES,
  MermaidBlockNodeView,
  blockContent,
  buildKdocDocumentDiff,
  buildKdocSourceDiff,
  convertBlock,
  createEditorExtensions,
  createFaqEditorExtensions,
  createMarkdownInputRules,
  editorStatePlugins,
  filterSlashItems,
  groupInsertItems,
  insertKdocBlock,
  insertKinds,
  kdocToMarkdown,
  markdownToHtml,
  newBlockId,
  pasteHtmlIntoView,
  planBlockConvert,
  planBlockInsert,
  prepareSnippetCopyNodes,
  renderBlockDiffHtml,
  renderSplitSideBlockHtml,
  toKdocInput,
} from "../../src/core/index.ts";

function withDom(run: () => void) {
  const win = new Window({ url: "https://example.test/" });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    HTMLInputElement: globalThis.HTMLInputElement,
    HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    DOMParser: globalThis.DOMParser,
    CustomEvent: globalThis.CustomEvent,
    Event: globalThis.Event,
    KeyboardEvent: globalThis.KeyboardEvent,
    PointerEvent: globalThis.PointerEvent,
  };
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLButtonElement: win.HTMLButtonElement,
    DOMParser: win.DOMParser,
    CustomEvent: win.CustomEvent,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
    PointerEvent: win.PointerEvent,
  });
  try {
    run();
  } finally {
    Object.assign(globalThis, prev);
    win.close();
  }
}

const fullSchema = getSchema(createEditorExtensions());
const faqSchema = getSchema(createFaqEditorExtensions());

const SAMPLE_FLOW = [
  "flowchart LR",
  "  A[草稿] --> B{审核}",
  "  B -->|通过| C[发布]",
].join("\n");

test("mermaidBlock round-trips through Tiptap <-> KDoc and strips default align", () => {
  const raw = {
    type: "doc",
    content: [
      {
        type: "mermaidBlock",
        attrs: { id: "mmd-1", code: SAMPLE_FLOW, align: null },
      },
      {
        type: "mermaidBlock",
        attrs: {
          id: "mmd-2",
          code: "sequenceDiagram\n  A->>B: Hello",
          align: "left",
        },
      },
    ],
  };

  const kdoc = tiptapToKdoc(toKdocInput(raw));
  assert.equal(kdoc.ok, true, JSON.stringify(kdoc));
  if (!kdoc.ok) return;
  assert.equal(kdoc.value.content.length, 2);
  assert.deepEqual(kdoc.value.content[0], {
    type: "mermaidBlock",
    id: "mmd-1",
    attrs: { code: SAMPLE_FLOW },
  });
  assert.deepEqual(kdoc.value.content[1], {
    type: "mermaidBlock",
    id: "mmd-2",
    attrs: { code: "sequenceDiagram\n  A->>B: Hello", align: "left" },
  });

  const back = kdocToTiptap(kdoc.value);
  assert.equal(back.ok, true, JSON.stringify(back));
  if (!back.ok) return;
  const round = tiptapToKdoc(toKdocInput(back.value));
  assert.deepEqual(round, kdoc);
});

test("markdown input rule creates mermaidBlock BEFORE codeBlock on ```mermaid / ~~~mermaid", () => {
  const rules = createMarkdownInputRules(fullSchema, newBlockId);
  const findRule = (text: string) =>
    rules.find((rule) =>
      rule.find instanceof RegExp
        ? rule.find.test(text)
        : rule.find(text) !== null,
    );

  const backtickRule = findRule("```mermaid ");
  const tildeRule = findRule("~~~mermaid ");
  const jsCodeRule = findRule("```js ");
  assert.ok(backtickRule, "expected ```mermaid input rule");
  assert.ok(tildeRule, "expected ~~~mermaid input rule");
  assert.ok(jsCodeRule, "expected ```js codeBlock input rule");
  assert.ok(
    rules.indexOf(backtickRule) < rules.indexOf(jsCodeRule),
    "mermaidBlock rule must come BEFORE generic codeBlock rule",
  );
});

test("markdown input rule priority puts mermaidBlock ahead of codeBlock and converts paragraph", () => {
  withDom(() => {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: createEditorExtensions(),
      content: {
        type: "doc",
        content: [{ type: "paragraph", attrs: { id: "p1" }, content: [] }],
      },
    });
    try {
      const pPos = editor.state.selection.$from.start();
      const endPos = editor.state.selection.$from.end();
      editor.view.dispatch(
        editor.state.tr.insertText("```mermaid", pPos, endPos),
      );
      const cursor = editor.state.selection.from;
      let handled = false;
      editor.view.someProp("handleTextInput", (fn) => {
        if (fn(editor.view, cursor, cursor, " ")) {
          handled = true;
          return true;
        }
        return false;
      });
      assert.equal(handled, true);
      assert.equal(editor.state.doc.firstChild?.type.name, "mermaidBlock");
      assert.equal(editor.state.doc.firstChild?.attrs.id, "p1");
      assert.equal(editor.state.doc.firstChild?.attrs.code, "");
    } finally {
      editor.destroy();
    }
  });
});

test("markdownPaste converts ```mermaid blocks into mermaidBlock and regular code remains codeBlock", () => {
  const md = [
    "# 架构说明",
    "",
    "```mermaid",
    SAMPLE_FLOW,
    "```",
    "",
    "```ts",
    "const x = 1;",
    "```",
  ].join("\n");
  const html = markdownToHtml(md);
  assert.ok(html, "markdownToHtml should return HTML");
  assert.match(html, /data-type="mermaidBlock"/);
  assert.match(html, /flowchart LR/);

  withDom(() => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({
        schema: fullSchema,
        doc: fullSchema.nodeFromJSON({
          type: "doc",
          content: [
            { type: "paragraph", attrs: { id: "p-paste" }, content: [] },
          ],
        }),
        plugins: editorStatePlugins(),
      }),
    });
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)),
    );
    const handled = pasteHtmlIntoView(view, html);
    assert.equal(handled, true);
    const json = view.state.doc.toJSON();
    const types = (json.content ?? []).map((n: any) => n.type);
    assert.ok(types.includes("mermaidBlock"));
    assert.ok(types.includes("codeBlock"));
    const mmdNode = (json.content ?? []).find(
      (n: any) => n.type === "mermaidBlock",
    );
    assert.ok(mmdNode);
    assert.equal(mmdNode.attrs.code, SAMPLE_FLOW);
    view.destroy();
  });
});

test("MermaidBlockNodeView supports synchronous SVG preview, templates, error banner, commit, and read-only guard", () => {
  withDom(() => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({
        doc: fullSchema.nodeFromJSON({
          type: "doc",
          content: [
            {
              type: "mermaidBlock",
              attrs: { id: "mmd-1", code: SAMPLE_FLOW, align: null },
            },
          ],
        }),
        schema: fullSchema,
      }),
      nodeViews: {
        mermaidBlock: (node, v, getPos) =>
          new MermaidBlockNodeView({ node, view: v, getPos }),
      },
    });

    const nodeDom = host.querySelector(".kdoc-mermaid-block-editor");
    assert.ok(nodeDom, "MermaidBlockNodeView rendered");
    const svg = nodeDom.querySelector("svg");
    assert.ok(svg, "core flowchart renders inline SVG synchronously");
    assert.equal(nodeDom.getAttribute("data-mermaid-align"), "center");

    const preview = nodeDom.querySelector(
      ".kdoc-mermaid-preview",
    ) as HTMLElement;
    const panel = nodeDom.querySelector(
      ".kdoc-mermaid-editor-panel",
    ) as HTMLElement;
    assert.equal(panel.hidden, true);
    preview.click();
    assert.equal(panel.hidden, false);

    // Apply a template chip (sequence diagram)
    const seqChip = Array.from(
      nodeDom.querySelectorAll<HTMLButtonElement>(".kdoc-mermaid-chip"),
    ).find((btn) => btn.textContent === "时序图");
    assert.ok(seqChip);
    seqChip.click();

    const textarea = nodeDom.querySelector(
      ".kdoc-mermaid-source-input",
    ) as HTMLTextAreaElement;
    assert.match(textarea.value, /^sequenceDiagram/);
    assert.ok(nodeDom.querySelector("svg"));

    // Invalid syntax shows error alert when core fails syntax parse
    textarea.value = "notadiagram";
    textarea.dispatchEvent(new Event("input"));
    const errorBanner = nodeDom.querySelector(
      ".kdoc-mermaid-error-banner",
    ) as HTMLElement;
    assert.equal(errorBanner.hidden, false);

    // Restore valid template and commit with Ctrl/Cmd+Enter
    textarea.value = MERMAID_STARTER_TEMPLATES[2].code;
    textarea.dispatchEvent(new Event("input"));
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", metaKey: true }),
    );
    assert.equal(panel.hidden, true);
    assert.equal(
      view.state.doc.firstChild?.attrs.code,
      MERMAID_STARTER_TEMPLATES[2].code,
    );

    // Read-only guard
    view.setProps({ editable: () => false });
    preview.click();
    assert.equal(panel.hidden, true);

    // Malicious SVG injected through applyRenderResult must be stripped via DOMParser mounting
    const mv = host.querySelector(".kdoc-mermaid-render") as HTMLElement | null;
    assert.ok(mv);
    (
      new MermaidBlockNodeView({
        node: view.state.doc.firstChild!,
        view,
        getPos: () => 0,
      }) as unknown as {
        applyRenderResult: (c: string, r: unknown) => void;
        previewHost: HTMLElement;
      }
    ).applyRenderResult("flowchart LR\nA-->B", {
      ok: true,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><foreignObject><div>xss</div></foreignObject><script>alert(1)</script><rect width="10" height="10" onclick="alert(1)"/></svg>`,
      diagramType: {
        kind: "flowchart",
        labelZh: "流程图",
        labelEn: "Flowchart",
        coreSupported: true,
      },
    });
    assert.equal(host.querySelector("foreignObject"), null);
    assert.equal(host.querySelector("script"), null);

    view.destroy();
  });
});

test("codeBlock <-> mermaidBlock blockTransform and planBlockConvert preserve block id and source", () => {
  const asMermaid = convertBlock(
    {
      type: "codeBlock",
      attrs: { id: "blk-1", language: "mermaid" },
      content: [{ type: "text", text: SAMPLE_FLOW }],
    },
    "mermaidBlock",
  );
  assert.deepEqual(asMermaid, [
    {
      type: "mermaidBlock",
      attrs: { id: "blk-1", code: SAMPLE_FLOW },
    },
  ]);

  const backToCode = convertBlock(asMermaid[0], "codeBlock");
  assert.deepEqual(backToCode, [
    {
      type: "codeBlock",
      attrs: { id: "blk-1", language: "mermaid" },
      content: [{ type: "text", text: SAMPLE_FLOW }],
    },
  ]);

  const doc = fullSchema.nodeFromJSON({
    type: "doc",
    content: [asMermaid[0]],
  });
  const state = EditorState.create({ doc, schema: fullSchema });
  const tr = planBlockConvert(state, 0, "paragraph");
  assert.ok(tr);
  const next = state.apply(tr);
  assert.equal(next.doc.firstChild?.type.name, "paragraph");
  assert.equal(next.doc.firstChild?.attrs.id, "blk-1");
  assert.equal(next.doc.firstChild?.textContent, SAMPLE_FLOW);
});

test("kdocToMarkdown, KDoc diff, diffRender, FAQ schema, slash filter, and snippet copy support mermaidBlock", () => {
  const left = {
    type: "doc",
    content: [
      {
        type: "mermaidBlock",
        attrs: { id: "mmd-diff", code: SAMPLE_FLOW },
      },
    ],
  };
  const right = {
    type: "doc",
    content: [
      {
        type: "mermaidBlock",
        attrs: {
          id: "mmd-diff",
          code: "flowchart LR\n  A[草稿] --> B{审核}\n  B -->|通过| C[全量上线]",
          align: "left",
        },
      },
    ],
  };

  assert.match(kdocToMarkdown(left), /```mermaid\nflowchart LR/);
  assert.match(kdocToMarkdown(right, { includeMeta: true }), /align=left/);

  const sourceDiff = buildKdocSourceDiff(left, right);
  assert.ok(sourceDiff.stats.added >= 1);
  assert.ok(sourceDiff.stats.removed >= 1);

  const diff = buildKdocDocumentDiff(left, right);
  const blockDiff = diff.blocks.find((b) => b.type === "mermaidBlock");
  assert.ok(blockDiff);
  assert.equal(blockDiff.status, "modified");
  assert.equal(blockDiff.detail.kind, "mermaidBlock");

  const unifiedHtml = renderBlockDiffHtml(blockDiff, "unified");
  assert.match(unifiedHtml, /kdoc-mermaid-block/);
  assert.match(unifiedHtml, /<svg/);
  assert.match(unifiedHtml, /kdoc-diff-mermaid-source/);

  const leftHtml = renderSplitSideBlockHtml(blockDiff, "left");
  assert.ok(leftHtml && leftHtml.includes("发布"));
  const rightHtml = renderSplitSideBlockHtml(blockDiff, "right");
  assert.ok(rightHtml && rightHtml.includes("全量上线"));

  // FAQ schema and insert catalog include mermaidBlock
  assert.ok(faqSchema.nodes.mermaidBlock);
  assert.ok(insertKinds.some(([kind]) => kind === "mermaidBlock"));
  assert.equal(blockContent("mermaidBlock").type, "mermaidBlock");

  const slashHits = filterSlashItems(
    [
      {
        kind: "mermaidBlock",
        label: "Mermaid 图表",
        keywords: "mermaid diagram flowchart",
      },
    ],
    "flow",
  );
  assert.equal(slashHits.length, 1);

  const { basic, common } = groupInsertItems(insertKinds);
  assert.equal(basic.length + common.length, insertKinds.length);
  assert.ok(common.some((entry) => entry.kind === "mermaidBlock"));

  // Snippet copy keeps mermaidBlock cleanly in FAQ schema
  const copied = prepareSnippetCopyNodes(
    faqSchema,
    {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        { type: "mermaidBlock", id: "src-mmd", attrs: { code: SAMPLE_FLOW } },
      ],
    },
    new Set(),
  );
  assert.equal(copied.ok, true);
  if (copied.ok) {
    assert.equal(copied.nodes[0].type.name, "mermaidBlock");
    assert.deepEqual(copied.degradedKinds, []);
  }

  // Empty mermaidBlock insert selects NodeSelection cleanly
  const editor = new Editor({
    extensions: createEditorExtensions(),
    content: {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p-0" } }],
    },
  });
  try {
    const planned = planBlockInsert(
      editor.state,
      0,
      blockContent("mermaidBlock"),
    );
    assert.ok(planned?.selection instanceof NodeSelection);
    assert.equal(
      insertKdocBlock(editor, blockContent("mermaidBlock"), 0),
      true,
    );
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "mermaidBlock");
  } finally {
    editor.destroy();
  }
});
