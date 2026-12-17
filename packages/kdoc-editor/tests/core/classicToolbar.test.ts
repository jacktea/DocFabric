import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import {
  applyTextStyle,
  classicOverflowItemsForBreakpoint,
  clearClassicFormatting,
  createEditorExtensions,
  editorStatePlugins,
  evaluateClassicConvertGate,
  evaluateClassicInsertGate,
  executeClassicBlockToggle,
  FAQ_ANSWER_RESTRICTION,
  insertKinds,
  readClassicToolbarSnapshot,
  resolveClassicToolbarBreakpoint,
  resolveClassicToolbarCapabilities,
} from "../../src/core/index.ts";

function makeEditorWithDoc(
  docJson: Record<string, unknown>,
  restriction?: Parameters<typeof createEditorExtensions>[0] extends infer O
    ? O extends { restriction?: infer R }
      ? R
      : never
    : never,
) {
  const extensions = createEditorExtensions({ restriction });
  const schema = getSchema(extensions);
  let state = EditorState.create({
    doc: schema.nodeFromJSON(docJson),
    plugins: editorStatePlugins({}, restriction),
  });
  const fakeEditor = {
    get state() {
      return state;
    },
    get schema() {
      return schema;
    },
    isEditable: true,
    isActive: (name: string) => {
      const { $from } = state.selection;
      for (let d = $from.depth; d >= 0; d -= 1) {
        if ($from.node(d).type.name === name) return true;
      }
      if (state.selection.empty) {
        const marks = state.storedMarks || $from.marks();
        return marks.some((m) => m.type.name === name);
      }
      const markType = schema.marks[name];
      return Boolean(
        markType &&
        state.doc.rangeHasMark(
          state.selection.from,
          state.selection.to,
          markType,
        ),
      );
    },
    getAttributes: (name: string) => {
      const { $from } = state.selection;
      for (let d = $from.depth; d >= 0; d -= 1) {
        if ($from.node(d).type.name === name) return $from.node(d).attrs;
      }
      const mark = (state.storedMarks || $from.marks()).find(
        (m) => m.type.name === name,
      );
      return mark?.attrs ?? {};
    },
    commands: {
      focus: () => true,
    },
    chain: () => {
      const tr = state.tr;
      let ok = true;
      const chainObj = {
        focus: () => chainObj,
        command: (
          fn: (props: {
            tr: Transaction;
            state: EditorState;
            dispatch: (() => void) | undefined;
          }) => boolean,
        ) => {
          ok =
            fn({
              tr,
              state,
              dispatch: () => {},
            }) && ok;
          return chainObj;
        },
        run: () => {
          state = state.apply(tr);
          return ok;
        },
      };
      return chainObj;
    },
    view: {
      get state() {
        return state;
      },
      dispatch: (tr: Parameters<typeof state.apply>[0]) => {
        state = state.apply(tr);
      },
    },
  } as unknown as Editor;

  return {
    schema,
    getState: () => state,
    setSelection: (from: number, to = from) => {
      state = state.apply(
        state.tr.setSelection(TextSelection.create(state.doc, from, to)),
      );
    },
    editor: fakeEditor,
  };
}

function findTextPos(state: EditorState, needle: string): number {
  let found = -1;
  state.doc.descendants((node, pos) => {
    if (found !== -1) return false;
    if (node.isText && node.text && node.text.includes(needle)) {
      found = pos + node.text.indexOf(needle) + 1;
      return false;
    }
    return true;
  });
  return found;
}

describe("classicToolbar presets & capabilities", () => {
  test("classic-standard excludes advanced KDoc blocks and DocFabric internal ref blocks", () => {
    const caps = resolveClassicToolbarCapabilities({
      preset: "classic-standard",
      capabilities: {
        hasImageUpload: true,
        hasImagePicker: true,
        hasAttachmentPicker: true,
        hasDrawingEditor: true,
        hasSnippetPicker: true,
        hasDocumentRefPicker: true,
      },
    });
    assert.equal(caps.preset, "classic-standard");
    assert.deepEqual(
      caps.blockStyles.map((b) => b.target),
      ["paragraph", "heading-1", "heading-2", "heading-3", "heading-4"],
    );
    assert.equal(caps.allowBold, true);
    assert.equal(caps.allowTable, true);
    assert.equal(caps.allowImage, true);
    assert.equal(caps.imageMode, "both");
    assert.deepEqual(caps.insertComponents, []);
  });

  test("classic-full exposes full KDoc component dropdown intersected with host capabilities & restriction", () => {
    const fullStandalone = resolveClassicToolbarCapabilities({
      preset: "classic-full",
    });
    assert.deepEqual(
      fullStandalone.insertComponents.map((i) => i.kind),
      [
        "callout",
        "details",
        "tabs",
        "steps",
        "columns",
        "codeBlock",
        "inlineMath",
        "mathBlock",
        "mermaidBlock",
      ],
    );

    const faqFiltered = resolveClassicToolbarCapabilities({
      preset: "classic-full",
      restriction: FAQ_ANSWER_RESTRICTION,
      insertKinds,
      capabilities: {
        hasImagePicker: true,
        hasAttachmentPicker: true,
        hasDrawingEditor: true,
        hasSnippetPicker: true,
        hasDocumentRefPicker: true,
      },
    });
    const faqKinds = faqFiltered.insertComponents.map((i) => i.kind);
    assert.ok(faqKinds.includes("callout"));
    assert.ok(faqKinds.includes("tabs"));
    assert.ok(faqKinds.includes("attachment"));
    assert.ok(!faqKinds.includes("details"), "FAQ forbids details");
    assert.ok(!faqKinds.includes("snippetRef"), "FAQ forbids snippetRef");
    assert.ok(
      !faqKinds.includes("documentRef"),
      "insertKinds intersection excludes documentRef",
    );
  });

  test("responsive breakpoints map container width to overflow item sets", () => {
    assert.equal(resolveClassicToolbarBreakpoint(0), "wide");
    assert.equal(resolveClassicToolbarBreakpoint(1080), "wide");
    assert.equal(resolveClassicToolbarBreakpoint(800), "medium");
    assert.equal(resolveClassicToolbarBreakpoint(600), "compact");
    assert.equal(resolveClassicToolbarBreakpoint(390), "narrow");

    assert.equal(classicOverflowItemsForBreakpoint("wide").size, 0);
    assert.ok(classicOverflowItemsForBreakpoint("medium").has("fontSize"));
    assert.ok(
      !classicOverflowItemsForBreakpoint("medium").has("insertComponents"),
    );
    assert.ok(classicOverflowItemsForBreakpoint("compact").has("strike"));
    assert.ok(
      classicOverflowItemsForBreakpoint("narrow").has("insertComponents"),
    );
  });
});

describe("classicToolbar nestingPolicy gates & block conversions", () => {
  test("tableCell disables table insertion; tabs disables nested tabs; depth 3 disables all 6 structural containers", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "table",
          attrs: { id: "tbl_1" },
          content: [
            {
              type: "tableRow",
              attrs: { id: "tr_1" },
              content: [
                {
                  type: "tableCell",
                  attrs: { id: "td_1" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "p_cell" },
                      content: [{ type: "text", text: "IN_CELL" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "tabs",
          attrs: { id: "tabs_1" },
          content: [
            {
              type: "tab",
              attrs: { id: "tab_1", label: "Tab 1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_tab" },
                  content: [{ type: "text", text: "IN_TAB" }],
                },
              ],
            },
          ],
        },
        {
          type: "details",
          attrs: { id: "det_1", summary: "L1" },
          content: [
            {
              type: "callout",
              attrs: { id: "cal_2", kind: "info" },
              content: [
                {
                  type: "blockquote",
                  attrs: { id: "bq_3" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "p_depth3" },
                      content: [{ type: "text", text: "AT_DEPTH_3" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const harness = makeEditorWithDoc(doc);

    // 1) Inside tableCell: table forbidden, callout allowed
    harness.setSelection(findTextPos(harness.getState(), "IN_CELL"));
    const tableInTable = evaluateClassicInsertGate(harness.getState(), "table");
    assert.equal(tableInTable.enabled, false);
    assert.match(tableInTable.reason ?? "", /表格/);
    assert.equal(
      evaluateClassicInsertGate(harness.getState(), "callout").enabled,
      true,
    );

    // 2) Inside tabs: tabs forbidden, table allowed
    harness.setSelection(findTextPos(harness.getState(), "IN_TAB"));
    const tabsInTabs = evaluateClassicInsertGate(harness.getState(), "tabs");
    assert.equal(tabsInTabs.enabled, false);
    assert.match(tabsInTabs.reason ?? "", /标签页/);
    assert.equal(
      evaluateClassicInsertGate(harness.getState(), "table").enabled,
      true,
    );

    // 3) At depth 3 (details > callout > blockquote > p): all 6 structural containers disabled, blockquote convert disabled, lists/headings allowed
    harness.setSelection(findTextPos(harness.getState(), "AT_DEPTH_3"));
    for (const kind of [
      "details",
      "tabs",
      "callout",
      "steps",
      "table",
      "blockquote",
    ]) {
      const gate = evaluateClassicInsertGate(harness.getState(), kind);
      assert.equal(
        gate.enabled,
        false,
        `${kind} should be disabled at depth 3`,
      );
      assert.match(gate.reason ?? "", /3/);
    }
    const headingGate = evaluateClassicConvertGate(
      harness.getState(),
      "heading-2",
    );
    assert.equal(headingGate.enabled, true);
    const listGate = evaluateClassicConvertGate(
      harness.getState(),
      "bulletList",
    );
    assert.equal(listGate.enabled, true);
    assert.equal(
      evaluateClassicInsertGate(harness.getState(), "codeBlock").enabled,
      true,
    );

    // Inside blockquote (even at depth 3): blockquote button toggles off -> enabled
    assert.equal(
      evaluateClassicConvertGate(harness.getState(), "blockquote").enabled,
      true,
    );
  });

  test("depth-3 paragraph (details > callout > steps > step > p) blocks blockquote conversion", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "details",
          attrs: { id: "d1", summary: "D" },
          content: [
            {
              type: "callout",
              attrs: { id: "c1", kind: "info" },
              content: [
                {
                  type: "steps",
                  attrs: { id: "s1" },
                  content: [
                    {
                      type: "step",
                      attrs: { id: "st1" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p_deep" },
                          content: [{ type: "text", text: "DEEP_STEP" }],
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
    };

    const harness = makeEditorWithDoc(doc);
    harness.setSelection(findTextPos(harness.getState(), "DEEP_STEP"));
    const bqGate = evaluateClassicConvertGate(harness.getState(), "blockquote");
    assert.equal(bqGate.enabled, false);
    assert.equal(
      executeClassicBlockToggle(harness.editor, "blockquote"),
      false,
      "must refuse blockquote conversion beyond depth 3",
    );
  });

  test("executeClassicBlockToggle converts paragraph -> heading -> bulletList -> toggle off -> blockquote -> toggle off while keeping blockId", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "blk_main" },
          content: [{ type: "text", text: "Hello Classic" }],
        },
      ],
    };
    const harness = makeEditorWithDoc(doc);
    harness.setSelection(findTextPos(harness.getState(), "Hello"));

    assert.equal(executeClassicBlockToggle(harness.editor, "heading-2"), true);
    assert.equal(harness.getState().doc.child(0).type.name, "heading");
    assert.equal(harness.getState().doc.child(0).attrs.level, 2);
    assert.equal(harness.getState().doc.child(0).attrs.id, "blk_main");

    assert.equal(executeClassicBlockToggle(harness.editor, "bulletList"), true);
    assert.equal(harness.getState().doc.child(0).type.name, "bulletList");

    // Toggle off same list type -> lifts back to paragraph
    assert.equal(executeClassicBlockToggle(harness.editor, "bulletList"), true);
    assert.equal(harness.getState().doc.child(0).type.name, "paragraph");

    assert.equal(executeClassicBlockToggle(harness.editor, "blockquote"), true);
    assert.equal(harness.getState().doc.child(0).type.name, "blockquote");

    // Toggle off blockquote -> paragraph
    assert.equal(executeClassicBlockToggle(harness.editor, "blockquote"), true);
    assert.equal(harness.getState().doc.child(0).type.name, "paragraph");
  });

  test("clearClassicFormatting strips inline formatting marks and preserves links", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p1" },
          content: [
            {
              type: "text",
              text: "StyledLink",
              marks: [
                { type: "bold" },
                { type: "italic" },
                {
                  type: "textStyle",
                  attrs: { color: "#dc2626", fontSize: 20 },
                },
                { type: "link", attrs: { href: "https://example.com" } },
              ],
            },
          ],
        },
      ],
    };
    const harness = makeEditorWithDoc(doc);
    const pos = findTextPos(harness.getState(), "StyledLink");
    harness.setSelection(pos - 1, pos + 9);

    assert.equal(clearClassicFormatting(harness.editor), true);
    const textNode = harness.getState().doc.child(0).child(0);
    assert.deepEqual(
      textNode.marks.map((m) => m.type.name),
      ["link"],
    );
  });

  test("readClassicToolbarSnapshot disables all gates in readOnly mode", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p1" },
          content: [{ type: "text", text: "Read only" }],
        },
      ],
    };
    const harness = makeEditorWithDoc(doc);
    harness.setSelection(findTextPos(harness.getState(), "Read"));
    const snap = readClassicToolbarSnapshot(harness.editor, undefined, true);
    assert.equal(snap.canUndo, false);
    assert.equal(snap.canRedo, false);
    assert.equal(snap.gates.heading1.enabled, false);
    assert.equal(snap.gates.bulletList.enabled, false);
    assert.equal(snap.gates.table.enabled, false);
    assert.equal(snap.gates.canInsert("callout").enabled, false);
  });
});

function createHeadlessShortcutEditor(initialDoc: JSONContent) {
  const extensions = createEditorExtensions({
    hostHooks: { ensureTrailingBlock: true },
  });
  const editor = new Editor({
    extensions,
    content: initialDoc,
  });
  const plugins = editor.extensionManager.plugins;
  let state = EditorState.create({
    schema: editor.schema,
    doc: editor.schema.nodeFromJSON(initialDoc),
    plugins,
  });
  const view = {
    composing: false,
    editable: true,
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      state = state.apply(tr);
    },
  };
  Object.defineProperty(editor, "view", { value: view, configurable: true });
  Object.defineProperty(editor, "state", {
    get() {
      return state;
    },
    configurable: true,
  });
  Object.defineProperty(editor, "isEditable", {
    get() {
      return true;
    },
    configurable: true,
  });
  const KEY_CODES: Record<string, number> = {
    "0": 48,
    "1": 49,
    "2": 50,
    "3": 51,
    "4": 52,
    "7": 55,
    "8": 56,
    "9": 57,
    b: 66,
    c: 67,
    m: 77,
    Enter: 13,
    Backspace: 8,
    ArrowUp: 38,
    ArrowDown: 40,
    ArrowLeft: 37,
    ArrowRight: 39,
  };
  return {
    editor,
    getState: () => state,
    setState: (next: EditorState) => {
      state = next;
    },
    runShortcut: (name: string) => {
      const parts = name.split("-");
      const key = parts[parts.length - 1];
      const mods = new Set(parts.slice(0, -1));
      const isMac =
        typeof navigator !== "undefined" &&
        /Mac|iP(hone|[oa]d)/.test(navigator.platform ?? "");
      const hasMod = mods.has("Mod");
      const event = {
        key,
        keyCode: KEY_CODES[key] ?? key.toUpperCase().charCodeAt(0),
        ctrlKey: mods.has("Ctrl") || (hasMod && !isMac),
        metaKey: mods.has("Meta") || (hasMod && isMac),
        altKey: mods.has("Alt"),
        shiftKey: mods.has("Shift"),
        preventDefault() {},
      } as unknown as KeyboardEvent;
      for (const plugin of plugins) {
        if (plugin.props.handleKeyDown?.(view as never, event)) {
          return true;
        }
      }
      return false;
    },
  };
}

describe("classic & table keyboard shortcuts", () => {
  test("heading/list/blockquote/codeBlock & mark shortcuts work and respect nesting depth 3", () => {
    const h = createHeadlessShortcutEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_sc" },
          content: [{ type: "text", text: "Shortcut Text" }],
        },
        {
          type: "details",
          attrs: { id: "d1", summary: "D" },
          content: [
            {
              type: "callout",
              attrs: { id: "c1", kind: "info" },
              content: [
                {
                  type: "steps",
                  attrs: { id: "s1" },
                  content: [
                    {
                      type: "step",
                      attrs: { id: "st1" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p_d3" },
                          content: [{ type: "text", text: "DEEP_BLOCK" }],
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

    const pPos = findTextPos(h.getState(), "Shortcut Text");
    h.setState(
      h
        .getState()
        .apply(
          h
            .getState()
            .tr.setSelection(TextSelection.create(h.getState().doc, pPos)),
        ),
    );

    assert.equal(h.runShortcut("Mod-Alt-2"), true);
    assert.equal(h.getState().doc.child(0).type.name, "heading");
    assert.equal(h.getState().doc.child(0).attrs.level, 2);

    assert.equal(h.runShortcut("Mod-Shift-8"), true);
    assert.equal(h.getState().doc.child(0).type.name, "bulletList");

    assert.equal(h.runShortcut("Mod-Shift-7"), true);
    assert.equal(h.getState().doc.child(0).type.name, "orderedList");

    assert.equal(h.runShortcut("Mod-Shift-9"), true);
    assert.equal(h.getState().doc.child(0).type.name, "taskList");
    assert.equal(h.runShortcut("Mod-Shift-9"), true);
    assert.equal(h.getState().doc.child(0).type.name, "paragraph");

    assert.equal(h.runShortcut("Mod-Shift-b"), true);
    assert.equal(h.getState().doc.child(0).type.name, "blockquote");
    assert.equal(h.runShortcut("Mod-Shift-b"), true);
    assert.equal(h.getState().doc.child(0).type.name, "paragraph");

    assert.equal(h.runShortcut("Mod-Alt-c"), true);
    assert.equal(h.getState().doc.child(0).type.name, "codeBlock");

    assert.equal(h.runShortcut("Mod-Alt-0"), true);
    assert.equal(h.getState().doc.child(0).type.name, "paragraph");

    // Depth 3 blocks Mod-Shift-b
    const d3Pos = findTextPos(h.getState(), "DEEP_BLOCK");
    h.setState(
      h
        .getState()
        .apply(
          h
            .getState()
            .tr.setSelection(TextSelection.create(h.getState().doc, d3Pos)),
        ),
    );
    // Depth 3 blocks Mod-Shift-b. ProseMirror may consume the blocked chord
    // through the unsuffixed Mod-b bold fallback on platforms where Shift
    // keeps a lowercase key name (Linux/Windows), so assert the observable
    // outcome — the deep paragraph stays unconverted — instead of pinning the
    // platform-dependent handler return value.
    const beforeBlockedShortcut = JSON.stringify(h.getState().doc.toJSON());
    h.runShortcut("Mod-Shift-b");
    assert.equal(
      JSON.stringify(h.getState().doc.toJSON()),
      beforeBlockedShortcut,
    );
  });

  test("table row/column & cell merge/split shortcuts work inside table context", () => {
    const h = createHeadlessShortcutEditor({
      type: "doc",
      content: [
        {
          type: "table",
          attrs: { id: "t_sc" },
          content: [
            {
              type: "tableRow",
              attrs: { id: "r1" },
              content: [
                {
                  type: "tableCell",
                  attrs: { id: "c1" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "p1" },
                      content: [{ type: "text", text: "C1" }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  attrs: { id: "c2" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "p2" },
                      content: [{ type: "text", text: "C2" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    const c1Pos = findTextPos(h.getState(), "C1");
    h.setState(
      h
        .getState()
        .apply(
          h
            .getState()
            .tr.setSelection(TextSelection.create(h.getState().doc, c1Pos)),
        ),
    );

    assert.equal(h.runShortcut("Mod-Enter"), true);
    assert.equal(h.getState().doc.child(0).childCount, 2);

    assert.equal(h.runShortcut("Mod-Alt-ArrowUp"), true);
    assert.equal(h.getState().doc.child(0).childCount, 3);

    assert.equal(h.runShortcut("Mod-Alt-Backspace"), true);
    assert.equal(h.getState().doc.child(0).childCount, 2);

    assert.equal(h.runShortcut("Mod-Alt-ArrowRight"), true);
    assert.equal(h.getState().doc.child(0).child(0).childCount, 3);

    assert.equal(h.runShortcut("Mod-Alt-Shift-Backspace"), true);
    assert.equal(h.getState().doc.child(0).child(0).childCount, 2);

    // CellSelection across first row -> merge & split via shortcuts
    const tableNode = h.getState().doc.child(0);
    const cell1Pos = 2; // doc(0) -> table(1) -> row(2) -> cell1
    const cell2Pos = cell1Pos + tableNode.child(0).child(0).nodeSize;
    h.setState(
      h
        .getState()
        .apply(
          h
            .getState()
            .tr.setSelection(
              CellSelection.create(h.getState().doc, cell1Pos, cell2Pos),
            ),
        ),
    );
    assert.equal(h.runShortcut("Mod-Alt-m"), true);
    assert.equal(h.getState().doc.child(0).child(0).childCount, 1);
    assert.equal(h.getState().doc.child(0).child(0).child(0).attrs.colspan, 2);

    assert.equal(h.runShortcut("Mod-Alt-Shift-m"), true);
    assert.equal(h.getState().doc.child(0).child(0).childCount, 2);
  });

  test("applyTextStyle resets fontSize to default while preserving color and removes empty textStyle marks", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p1" },
          content: [
            {
              type: "text",
              text: "Colored",
              marks: [{ type: "textStyle", attrs: { color: "#dc2626" } }],
            },
            { type: "text", text: " " },
            {
              type: "text",
              text: "BlueSized",
              marks: [
                {
                  type: "textStyle",
                  attrs: { color: "#2563eb", fontSize: 24 },
                },
              ],
            },
            { type: "text", text: " " },
            {
              type: "text",
              text: "OnlySize",
              marks: [{ type: "textStyle", attrs: { fontSize: 20 } }],
            },
            { type: "text", text: " Plain" },
          ],
        },
      ],
    };
    const harness = makeEditorWithDoc(doc);

    // 1. Add fontSize to text that already has color, then reset to default (fontSize: null)
    const coloredPos = findTextPos(harness.getState(), "Colored");
    harness.setSelection(coloredPos - 1, coloredPos + 6);
    assert.equal(applyTextStyle(harness.editor, { fontSize: 20 }), true);
    let snap = readClassicToolbarSnapshot(harness.editor);
    assert.equal(snap.textColor, "#dc2626");
    assert.equal(snap.fontSize, "20");

    assert.equal(applyTextStyle(harness.editor, { fontSize: null }), true);
    snap = readClassicToolbarSnapshot(harness.editor);
    assert.equal(snap.textColor, "#dc2626");
    assert.equal(snap.fontSize, "");
    const coloredNode = harness.getState().doc.child(0).child(0);
    assert.deepEqual(
      { ...coloredNode.marks.find((m) => m.type.name === "textStyle")?.attrs },
      { color: "#dc2626", fontSize: null },
    );

    // 2. Range spanning mixed runs: preserves distinct colors, drops empty mark, ignores plain text
    harness.setSelection(1, harness.getState().doc.child(0).nodeSize - 1);
    assert.equal(applyTextStyle(harness.editor, { fontSize: null }), true);
    const p = harness.getState().doc.child(0);
    assert.equal(p.childCount, 4);
    assert.deepEqual(
      p.child(0).marks.map((m) => ({ ...m.attrs })),
      [{ color: "#dc2626", fontSize: null }],
    );
    assert.deepEqual(
      p.child(2).marks.map((m) => ({ ...m.attrs })),
      [{ color: "#2563eb", fontSize: null }],
    );
    assert.equal(
      p.child(3).text,
      " OnlySize Plain",
      "node with only fontSize drops empty textStyle mark and merges with adjacent plain text",
    );
    assert.equal(
      p.child(3).marks.length,
      0,
      "plain text must not gain an empty textStyle mark",
    );

    // 3. Collapsed cursor inside colored text preserves color in storedMarks when resetting fontSize
    const bluePos = findTextPos(harness.getState(), "BlueSized");
    harness.setSelection(bluePos + 2);
    assert.equal(applyTextStyle(harness.editor, { fontSize: 24 }), true);
    assert.equal(applyTextStyle(harness.editor, { fontSize: null }), true);
    assert.deepEqual(
      {
        ...harness
          .getState()
          .storedMarks?.find((m) => m.type.name === "textStyle")?.attrs,
      },
      { color: "#2563eb", fontSize: null },
    );
  });
});
