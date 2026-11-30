import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { Editor, getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  applyInlineMathTransaction,
  blockContent,
  buildKdocDocumentDiff,
  convertBlock,
  convertInlineMathToBlockTransaction,
  convertMathBlockToInlineTransaction,
  createEditorExtensions,
  createFaqEditorExtensions,
  createMarkdownInputRules,
  editorStatePlugins,
  filterSlashItems,
  groupInsertItems,
  InlineMathNodeView,
  insertKdocBlock,
  insertKinds,
  kdocToMarkdown,
  markdownToHtml,
  MathBlockNodeView,
  newBlockId,
  openInlineMathCreationPopover,
  pasteHtmlIntoView,
  planBlockInsert,
  prepareSnippetCopyNodes,
  renderBlockDiffHtml,
  selectOrConvertInlineMath,
  shouldOpenSlashOnKey,
  slashContextAtCursor,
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

test("mathBlock and inlineMath round-trip through Tiptap <-> KDoc and strip default align", () => {
  const raw = {
    type: "doc",
    content: [
      {
        type: "mathBlock",
        attrs: { id: "mb-1", latex: "E = mc^2", align: null },
      },
      {
        type: "mathBlock",
        attrs: { id: "mb-2", latex: "a^2 + b^2 = c^2", align: "left" },
      },
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [
          { type: "text", text: "See " },
          { type: "inlineMath", attrs: { latex: "\\alpha + \\beta" } },
        ],
      },
    ],
  };
  const kdocInput = toKdocInput(raw);
  const adapted = tiptapToKdoc(kdocInput);
  assert.equal(adapted.ok, true, JSON.stringify(adapted));
  if (!adapted.ok) return;
  assert.equal(
    "align" in (adapted.value.content[0].attrs ?? {}),
    false,
    "default null align must be stripped at save boundary",
  );
  assert.equal(adapted.value.content[1].attrs?.align, "left");
  const back = kdocToTiptap(adapted.value);
  assert.equal(back.ok, true, JSON.stringify(back));
});

test("markdownInput rules convert $$...$$, $$, and $...$ while guarding currency and code", () => {
  withDom(() => {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: createEditorExtensions(),
      content: {
        type: "doc",
        content: [{ type: "paragraph", attrs: { id: "p-1" }, content: [] }],
      },
    });
    const rules = createMarkdownInputRules(editor.schema, newBlockId);
    assert.ok(
      rules.length > 0,
      "createMarkdownInputRules should build rules for full schema",
    );

    const applyTextInput = (text: string) => {
      const from = editor.state.selection.from;
      editor.view.dispatch(editor.state.tr.insertText(text, from));
    };

    // Simulate ProseMirror handleTextInput with $$formula$$ + Space via real view prop
    const triggerAtEnd = (prefix: string, lastChar: string) => {
      const pPos = editor.state.selection.$from.start();
      const endPos = editor.state.selection.$from.end();
      editor.view.dispatch(editor.state.tr.insertText(prefix, pPos, endPos));
      const cursor = editor.state.selection.from;
      let handled = false;
      editor.view.someProp("handleTextInput", (fn) => {
        if (fn(editor.view, cursor, cursor, lastChar)) {
          handled = true;
          return true;
        }
        return false;
      });
      if (!handled) {
        applyTextInput(lastChar);
      }
    };

    triggerAtEnd("$$E = mc^2$$", " ");
    assert.equal(editor.state.doc.firstChild?.type.name, "mathBlock");
    assert.equal(editor.state.doc.firstChild?.attrs.latex, "E = mc^2");
    assert.ok(editor.state.doc.firstChild?.attrs.id);

    // Inline math in second paragraph, and ensure currency does not trigger
    const docSize = editor.state.doc.content.size;
    editor.view.dispatch(
      editor.state.tr.insert(
        docSize,
        editor.schema.nodes.paragraph.create({ id: "p-2" }),
      ),
    );
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.near(editor.state.doc.resolve(docSize + 1)),
      ),
    );
    triggerAtEnd("Value $x^2 + y^2", "$");
    const p2 = editor.state.doc.child(1);
    assert.equal(p2.childCount, 2);
    assert.equal(p2.child(1).type.name, "inlineMath");
    assert.equal(p2.child(1).attrs.latex, "x^2 + y^2");

    // Currency $5 and $10 in a third paragraph must stay literal text
    const docSize2 = editor.state.doc.content.size;
    editor.view.dispatch(
      editor.state.tr.insert(
        docSize2,
        editor.schema.nodes.paragraph.create({ id: "p-3" }),
      ),
    );
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.near(editor.state.doc.resolve(docSize2 + 1)),
      ),
    );
    triggerAtEnd("Costs $5 and $10", " ");
    const hasCurrencyInlineMath = (() => {
      let count = 0;
      editor.state.doc.child(2).forEach((child) => {
        if (child.type.name === "inlineMath") count += 1;
      });
      return count;
    })();
    assert.equal(hasCurrencyInlineMath, 0);

    editor.destroy();
  });
});

test("markdownPaste parses $$...$$ block math and $...$ inline math into KDoc nodes", () => {
  withDom(() => {
    const md =
      "Euler $e^{i\\pi}+1=0$ holds.\n\n$$\n\\sum_{i=1}^n i = \\frac{n(n+1)}{2}\n$$";
    const html = markdownToHtml(md);
    assert.ok(html, "markdownToHtml should recognize math syntax");
    assert.match(html!, /data-type="inlineMath"/);
    assert.match(html!, /data-type="mathBlock"/);

    const mount = document.createElement("div");
    const state = EditorState.create({
      schema: fullSchema,
      doc: fullSchema.nodeFromJSON({
        type: "doc",
        content: [{ type: "paragraph", attrs: { id: "p-paste" }, content: [] }],
      }),
      plugins: editorStatePlugins(),
    });
    const view = new EditorView(mount, { state });
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)),
    );
    const pasted = pasteHtmlIntoView(view, html!);
    assert.equal(pasted, true);
    const json = view.state.doc.toJSON();
    const types = (json.content ?? []).map((n: any) => n.type);
    assert.ok(types.includes("mathBlock"));
    const mathBlk = (json.content ?? []).find(
      (n: any) => n.type === "mathBlock",
    );
    assert.match(mathBlk.attrs.latex, /\\sum_\{i=1\}\^n/);
    const para = (json.content ?? []).find(
      (n: any) =>
        n.type === "paragraph" &&
        (n.content ?? []).some((c: any) => c.type === "inlineMath"),
    );
    assert.ok(para, "pasted paragraph must contain inlineMath");
    view.destroy();
  });
});

test("MathBlockNodeView and InlineMathNodeView support KaTeX preview, live error, commit, and read-only guard", () => {
  withDom(() => {
    const mount = document.createElement("div");
    document.body.append(mount);
    const editor = new Editor({
      element: mount,
      extensions: createEditorExtensions(),
      content: {
        type: "doc",
        content: [
          {
            type: "mathBlock",
            attrs: { id: "mb-nv", latex: "x^2", align: "center" },
          },
          {
            type: "paragraph",
            attrs: { id: "p-nv" },
            content: [
              { type: "text", text: "A " },
              { type: "inlineMath", attrs: { latex: "y_1" } },
            ],
          },
        ],
      },
    });

    const blockEl = mount.querySelector<HTMLElement>(
      ".kdoc-math-block-editor",
    )!;
    assert.ok(blockEl);
    assert.match(blockEl.innerHTML, /katex/);

    // Click to open MathBlock source editor, edit latex, commit with Done
    const preview = blockEl.querySelector<HTMLElement>(
      ".kdoc-math-block-preview",
    )!;
    preview.click();
    const textarea = blockEl.querySelector<HTMLTextAreaElement>(
      ".kdoc-math-textarea",
    )!;
    assert.equal(textarea.value, "x^2");
    textarea.value = "\\frac{1}{";
    textarea.dispatchEvent(new Event("input"));
    const errorBox = blockEl.querySelector<HTMLElement>(
      ".kdoc-math-source-error",
    )!;
    assert.equal(errorBox.hidden, false);

    textarea.value = "\\frac{1}{2}";
    textarea.dispatchEvent(new Event("input"));
    assert.equal(errorBox.hidden, true);
    const doneBtn = blockEl.querySelector<HTMLButtonElement>(
      ".kdoc-math-btn-primary",
    )!;
    doneBtn.click();
    assert.equal(editor.state.doc.firstChild?.attrs.latex, "\\frac{1}{2}");

    // InlineMathNodeView click -> popover -> edit -> Enter
    const inlineEl = mount.querySelector<HTMLElement>(
      ".kdoc-math-inline-editor",
    )!;
    inlineEl.click();
    const popover = document.querySelector<HTMLElement>(
      ".kdoc-math-inline-popover",
    )!;
    assert.ok(popover);
    const input = popover.querySelector<HTMLInputElement>(
      ".kdoc-math-inline-input",
    )!;
    assert.equal(input.value, "y_1");
    input.value = "z_2";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    assert.equal(editor.state.doc.child(1).child(1).attrs.latex, "z_2");
    assert.equal(document.querySelector(".kdoc-math-inline-popover"), null);

    // Read-only mode refuses opening editors
    editor.setEditable(false);
    preview.click();
    assert.equal(blockEl.classList.contains("is-editing"), false);
    inlineEl.click();
    assert.equal(document.querySelector(".kdoc-math-inline-popover"), null);

    editor.destroy();
    mount.remove();
  });
});

test("inline conversion helper converts selected text to inlineMath", () => {
  const doc = fullSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "p-conv" },
        content: [{ type: "text", text: "Formula E=mc^2 end" }],
      },
    ],
  });
  const state = EditorState.create({
    schema: fullSchema,
    doc,
    selection: TextSelection.create(doc, 9, 15), // "E=mc^2"
  });
  const target = selectOrConvertInlineMath(state);
  assert.deepEqual(target, {
    kind: "convert",
    from: 9,
    to: 15,
    latex: "E=mc^2",
  });
  const tr = applyInlineMathTransaction(state, 9, 15, "E=mc^2");
  assert.ok(tr);
  const next = state.apply(tr!);
  const para = next.doc.firstChild!;
  assert.equal(para.child(1).type.name, "inlineMath");
  assert.equal(para.child(1).attrs.latex, "E=mc^2");
  assert.ok(MathBlockNodeView);
  assert.ok(InlineMathNodeView);
  assert.ok(NodeSelection);
});

test("kdocToMarkdown, diff, diffRender, snippetCopy, slashMenu, and FAQ schema support math", () => {
  const left = {
    type: "doc",
    content: [
      {
        type: "mathBlock",
        attrs: { id: "m1", latex: "x = 1" },
      },
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Let " },
          { type: "inlineMath", attrs: { latex: "x=1" } },
        ],
      },
    ],
  };
  const right = {
    type: "doc",
    content: [
      {
        type: "mathBlock",
        attrs: { id: "m1", latex: "x = 2", align: "left" },
      },
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Let " },
          { type: "inlineMath", attrs: { latex: "x=2" } },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [
          { type: "text", text: "Added " },
          { type: "inlineMath", attrs: { latex: "y=3" } },
        ],
      },
    ],
  };

  const md = kdocToMarkdown(right);
  assert.match(md, /\$\$ <!-- align=left -->\nx = 2\n\$\$/);
  assert.match(md, /Let \$x=2\$/);

  const diff = buildKdocDocumentDiff(left, right);
  const mathDiff = diff.blocks.find((b) => b.type === "mathBlock");
  assert.ok(mathDiff && mathDiff.status === "modified");
  const html = diff.blocks
    .map((block) => renderBlockDiffHtml(block, "right"))
    .join("");
  assert.match(html, /kdoc-math-block/);
  assert.match(html, /kdoc-math-inline/);
  assert.match(html, /katex/);

  // Snippet copy into FAQ schema keeps both mathBlock and inlineMath
  const prepared = prepareSnippetCopyNodes(
    faqSchema,
    {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        { type: "mathBlock", id: "src-m", attrs: { latex: "a+b" } },
        {
          type: "paragraph",
          id: "src-p",
          content: [{ type: "inlineMath", attrs: { latex: "c" } }],
        },
      ],
    },
    new Set(),
  );
  assert.equal(prepared.ok, true);
  if (prepared.ok) {
    assert.deepEqual(prepared.degradedKinds, []);
    assert.equal(prepared.nodes[0].type.name, "mathBlock");
    assert.equal(prepared.nodes[1].firstChild?.type.name, "inlineMath");
  }

  // Insert menu + slash menu keywords
  assert.ok(insertKinds.some(([kind]) => kind === "mathBlock"));
  assert.equal(blockContent("mathBlock").type, "mathBlock");
  const slashItems = [
    {
      kind: "mathBlock",
      label: "数学公式 (LaTeX)",
      keywords: "math formula latex gongshi",
    },
  ];
  assert.equal(filterSlashItems(slashItems, "公式").length, 1);
  assert.equal(filterSlashItems(slashItems, "math").length, 1);
  assert.equal(filterSlashItems(slashItems, "latex").length, 1);
  assert.equal(
    convertBlock(
      {
        type: "paragraph",
        attrs: { id: "p-t" },
        content: [{ type: "inlineMath", attrs: { latex: "x" } }],
      },
      "heading-2",
    )[0].content?.[0].type,
    "inlineMath",
  );
});

test("insertKdocBlock keeps selection and textarea focus on empty mathBlock and align updates .kdoc-math-block-editor + KaTeX CSS", async () => {
  const editorCss = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  const rendererCss = readFileSync(
    new URL("../../../kdoc-renderer/src/styles.css", import.meta.url),
    "utf8",
  );
  assert.match(
    editorCss,
    /\.kdoc-math-block-render\s*\{[^}]*overflow-x:\s*auto;[^}]*overflow-y:\s*hidden;/,
  );
  assert.match(
    editorCss,
    /\.kdoc-math-block-editor\[data-math-align="left"\]\s*\.katex-display\s*>\s*\.katex/,
  );
  assert.match(
    editorCss,
    /\.kdoc-math-block-editor\[data-math-align="right"\]\s*\.katex-display\s*>\s*\.katex/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body\s+\.kdoc-math-block\[data-math-align="left"\]\s*\.katex-display\s*>\s*\.katex/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body\s+\.kdoc-math-block\[data-math-align="right"\]\s*\.katex-display\s*>\s*\.katex/,
  );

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
    const mount = document.createElement("div");
    const extBtn = document.createElement("button");
    document.body.append(extBtn, mount);
    extBtn.focus();

    const editor = new Editor({
      element: mount,
      extensions: createEditorExtensions(),
      content: {
        type: "doc",
        content: [{ type: "paragraph", attrs: { id: "p-ins" }, content: [] }],
      },
    });

    const planned = planBlockInsert(editor.state, 0, blockContent("mathBlock"));
    assert.ok(planned);
    assert.ok(planned.selection instanceof NodeSelection);
    assert.equal(planned.selection.node.type.name, "mathBlock");
    assert.equal(planned.doc.childCount, 2);
    assert.equal(planned.doc.child(1).type.name, "paragraph");

    assert.equal(insertKdocBlock(editor, blockContent("mathBlock"), 0), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "mathBlock");

    await new Promise((r) => setTimeout(r, 40));
    const textarea = mount.querySelector<HTMLTextAreaElement>(
      ".kdoc-math-textarea",
    );
    assert.ok(textarea);
    assert.equal(document.activeElement, textarea);

    editor.commands.updateAttributes("mathBlock", { align: "left" });
    const blockEl = mount.querySelector<HTMLElement>(
      ".kdoc-math-block-editor",
    )!;
    assert.equal(blockEl.getAttribute("data-math-align"), "left");
    editor.commands.updateAttributes("mathBlock", { align: "right" });
    assert.equal(blockEl.getAttribute("data-math-align"), "right");
    editor.commands.updateAttributes("mathBlock", { align: null });
    assert.equal(blockEl.getAttribute("data-math-align"), "center");

    editor.destroy();
    extBtn.remove();
    mount.remove();
  } finally {
    Object.assign(globalThis, prev);
    win.close();
  }
});

test("slashContextAtCursor supports mid-sentence /inlineMath while ignoring paths and codeBlocks", () => {
  const doc = fullSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "p-start" },
        content: [{ type: "text", text: "/公式" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-mid" },
        content: [{ type: "text", text: "由公式 /公式 可知" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-path" },
        content: [{ type: "text", text: "路径 a/b" }],
      },
      {
        type: "codeBlock",
        attrs: { id: "cb-1", language: "text" },
        content: [{ type: "text", text: " /公式" }],
      },
    ],
  });

  const slashItems = [
    {
      kind: "inlineMath",
      label: "行内公式 (LaTeX)",
      inline: true,
      keywords: "inline math formula latex gongshi",
    },
    {
      kind: "mathBlock",
      label: "块级公式 (LaTeX)",
      keywords: "block math formula latex gongshi",
    },
  ];

  // Block-start slash exposes both block & inline items
  const pStart = 0;
  const startState = EditorState.create({
    schema: fullSchema,
    doc,
    selection: TextSelection.create(doc, pStart + 4),
  });
  const startCtx = slashContextAtCursor(startState);
  assert.deepEqual(startCtx, {
    query: "公式",
    inlineOnly: false,
    from: pStart + 1,
    to: pStart + 4,
  });
  assert.equal(
    filterSlashItems(slashItems, startCtx!.query, {
      inlineOnly: startCtx!.inlineOnly,
    }).length,
    2,
  );

  // Mid-sentence slash after whitespace exposes only inline items
  const pMid = doc.child(0).nodeSize;
  const midCursor = pMid + 1 + "由公式 /公式".length;
  const midState = EditorState.create({
    schema: fullSchema,
    doc,
    selection: TextSelection.create(doc, midCursor),
  });
  const midCtx = slashContextAtCursor(midState);
  assert.deepEqual(midCtx, {
    query: "公式",
    inlineOnly: true,
    from: pMid + 1 + "由公式 ".length,
    to: midCursor,
  });
  const midItems = filterSlashItems(slashItems, midCtx!.query, {
    inlineOnly: midCtx!.inlineOnly,
  });
  assert.deepEqual(
    midItems.map((i) => i.kind),
    ["inlineMath"],
  );

  // Path `a/b` must not trigger slash menu
  const pPath = pMid + doc.child(1).nodeSize;
  const pathState = EditorState.create({
    schema: fullSchema,
    doc,
    selection: TextSelection.create(doc, pPath + 1 + "路径 a/b".length),
  });
  assert.equal(slashContextAtCursor(pathState), null);
  assert.equal(shouldOpenSlashOnKey(pathState), false);

  // Whitespace before caret allows opening slash menu, codeBlock does not
  const spaceState = EditorState.create({
    schema: fullSchema,
    doc,
    selection: TextSelection.create(doc, pMid + 1 + "由公式 ".length),
  });
  assert.equal(shouldOpenSlashOnKey(spaceState), true);

  const cbPos = pPath + doc.child(2).nodeSize;
  const cbState = EditorState.create({
    schema: fullSchema,
    doc,
    selection: TextSelection.create(doc, cbPos + 1 + " /公式".length),
  });
  assert.equal(slashContextAtCursor(cbState), null);
  assert.equal(shouldOpenSlashOnKey(cbState), false);

  assert.ok(insertKinds.some(([kind]) => kind === "inlineMath"));
  const grouped = groupInsertItems(insertKinds);
  assert.equal(
    grouped.basic.length + grouped.common.length,
    insertKinds.length,
  );
  assert.ok(grouped.common.some((item) => item.kind === "inlineMath"));
});

test("openInlineMathCreationPopover inserts inlineMath into sentence and positions popover itself", () => {
  withDom(() => {
    const mount = document.createElement("div");
    mount.setAttribute("data-kdoc-editor", "");
    document.body.append(mount);
    const editor = new Editor({
      element: mount,
      extensions: createEditorExtensions(),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "p-inline-create" },
            content: [{ type: "text", text: "已知  成立" }],
          },
        ],
      },
    });

    // Cursor right after "已知 " (pos 4)
    const caret = 1 + "已知 ".length;
    editor.view.coordsAtPos = () => ({
      left: 120,
      right: 120,
      top: 100,
      bottom: 120,
    });
    const close = openInlineMathCreationPopover(editor.view, {
      from: caret,
      to: caret,
      host: mount,
    });
    const popover = mount.querySelector<HTMLElement>(
      ".kdoc-math-inline-popover",
    )!;
    assert.ok(popover);
    assert.equal(popover.style.position, "fixed");

    const input = popover.querySelector<HTMLInputElement>(
      ".kdoc-math-inline-input",
    )!;
    // Empty commit shows validation alert and keeps popover open
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    const err = popover.querySelector<HTMLElement>(".kdoc-math-source-error")!;
    assert.equal(err.hidden, false);

    // Valid commit inserts inlineMath in the middle of the paragraph
    input.value = "x^2 + 1 = 0";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    assert.equal(mount.querySelector(".kdoc-math-inline-popover"), null);
    const para = editor.state.doc.firstChild!;
    assert.equal(para.childCount, 3);
    assert.equal(para.child(0).text, "已知 ");
    assert.equal(para.child(1).type.name, "inlineMath");
    assert.equal(para.child(1).attrs.latex, "x^2 + 1 = 0");
    assert.equal(para.child(2).text, " 成立");

    close();
    editor.destroy();
    mount.remove();
  });
});

test("convertInlineMathToBlockTransaction and convertMathBlockToInlineTransaction convert cleanly", () => {
  // 1. Standalone paragraph with only inlineMath -> replaces in-place preserving id
  const soloDoc = fullSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "p-solo" },
        content: [{ type: "inlineMath", attrs: { latex: "a^2+b^2=c^2" } }],
      },
    ],
  });
  const soloState = EditorState.create({ schema: fullSchema, doc: soloDoc });
  const soloTr = convertInlineMathToBlockTransaction(soloState, 1);
  assert.ok(soloTr);
  const soloNext = soloState.apply(soloTr!);
  assert.equal(soloNext.doc.childCount, 1);
  assert.equal(soloNext.doc.firstChild?.type.name, "mathBlock");
  assert.equal(soloNext.doc.firstChild?.attrs.id, "p-solo");
  assert.equal(soloNext.doc.firstChild?.attrs.latex, "a^2+b^2=c^2");

  // 2. Inline formula inside a sentence -> extracts mathBlock after paragraph while keeping text
  const midDoc = fullSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "p-mid" },
        content: [
          { type: "text", text: "前置 " },
          { type: "inlineMath", attrs: { latex: "E=mc^2" } },
          { type: "text", text: " 后置" },
        ],
      },
    ],
  });
  const midState = EditorState.create({ schema: fullSchema, doc: midDoc });
  const inlinePos = 1 + "前置 ".length;
  const midTr = convertInlineMathToBlockTransaction(midState, inlinePos);
  assert.ok(midTr);
  const midNext = midState.apply(midTr!);
  assert.equal(midNext.doc.childCount, 2);
  assert.equal(midNext.doc.child(0).type.name, "paragraph");
  assert.equal(midNext.doc.child(0).textContent, "前置  后置");
  assert.equal(midNext.doc.child(1).type.name, "mathBlock");
  assert.equal(midNext.doc.child(1).attrs.latex, "E=mc^2");

  // 3. mathBlock -> paragraph containing inlineMath with caret right after it
  const toInlineTr = convertMathBlockToInlineTransaction(
    midNext,
    midNext.doc.child(0).nodeSize,
  );
  assert.ok(toInlineTr);
  const backDoc = midNext.apply(toInlineTr!);
  assert.equal(backDoc.doc.child(1).type.name, "paragraph");
  assert.equal(backDoc.doc.child(1).firstChild?.type.name, "inlineMath");
  assert.equal(backDoc.doc.child(1).firstChild?.attrs.latex, "E=mc^2");

  // Empty mathBlock cannot become invalid empty inlineMath
  const emptyMathDoc = fullSchema.nodeFromJSON({
    type: "doc",
    content: [{ type: "mathBlock", attrs: { id: "mb-empty", latex: "" } }],
  });
  assert.equal(
    convertMathBlockToInlineTransaction(
      EditorState.create({ schema: fullSchema, doc: emptyMathDoc }),
      0,
    ),
    null,
  );
});
