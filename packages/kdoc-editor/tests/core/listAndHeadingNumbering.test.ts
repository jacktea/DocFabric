import { test } from "node:test";
import assert from "node:assert/strict";
import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import { redo, undo } from "@tiptap/pm/history";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  clearHeadingNumberingStart,
  computeHeadingNumbersFromPmDoc,
  computeOrderedListMarkers,
  continuePreviousOrderedList,
  convertBlock,
  createEditorExtensions,
  disableHeadingNumbering,
  editorExtensions,
  executeClassicBlockToggle,
  extractDocumentToc,
  extractDocumentTocFromJson,
  previewHeadingNumberAtPos,
  readClassicToolbarSnapshot,
  restartOrderedListAtItem,
  setHeadingNumberingStart,
  setOrderedListItemNumber,
  tocItemsEqual,
  toKdocInput,
  toggleHeadingNumbering,
} from "../../src/core/index.ts";

const schema = getSchema(editorExtensions);

function makeHarness(docJson: JSONContent) {
  const extensions = createEditorExtensions();
  const editor = new Editor({
    extensions,
    content: docJson,
  });
  const plugins = editor.extensionManager.plugins;
  let state = EditorState.create({
    schema: editor.schema,
    doc: editor.schema.nodeFromJSON(docJson),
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

  const typeChar = (char: string) => {
    const { from, to } = state.selection;
    for (const plugin of plugins) {
      if (plugin.props.handleTextInput?.(view as never, from, to, char)) {
        return;
      }
    }
    view.dispatch(state.tr.insertText(char, from, to));
  };

  const typeText = (text: string) => {
    for (const ch of text) typeChar(ch);
  };

  const pressKey = (key: string) => {
    const event = { key, preventDefault() {} } as unknown as KeyboardEvent;
    for (const plugin of plugins) {
      if (plugin.props.handleKeyDown?.(view as never, event)) return true;
    }
    return false;
  };

  const setSelection = (pos: number) => {
    view.dispatch(
      state.tr.setSelection(TextSelection.near(state.doc.resolve(pos), 1)),
    );
  };

  const toKdoc = () => {
    const kdoc = tiptapToKdoc(toKdocInput(state.doc.toJSON() as JSONContent));
    assert.equal(
      kdoc.ok,
      true,
      `KDoc validation failed: ${!kdoc.ok ? JSON.stringify(kdoc.issues) : ""}`,
    );
    return kdoc.value;
  };

  return {
    editor,
    get state() {
      return state;
    },
    setState(next: EditorState) {
      state = next;
    },
    setSelection,
    typeText,
    pressKey,
    toKdoc,
  };
}

function findTextPos(state: EditorState, needle: string): number {
  let found = -1;
  state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.isText && node.text?.includes(needle)) {
      found = pos + node.text.indexOf(needle);
      return false;
    }
    return true;
  });
  return found;
}

test("orderedList renumbering splits at index > 0, updates start at index 0, continues previous list, and supports 1-step Undo/Redo", () => {
  const h = makeHarness({
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: { id: "ol-1", start: 1 },
        content: [
          {
            type: "listItem",
            attrs: { id: "li-1" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-1" },
                content: [{ type: "text", text: "One" }],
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
                content: [{ type: "text", text: "Two" }],
              },
            ],
          },
          {
            type: "listItem",
            attrs: { id: "li-3" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-3" },
                content: [{ type: "text", text: "Three" }],
              },
            ],
          },
          {
            type: "listItem",
            attrs: { id: "li-4" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-4" },
                content: [{ type: "text", text: "Four" }],
              },
            ],
          },
        ],
      },
    ],
  });

  // Invalid inputs rejected
  const markersBefore = computeOrderedListMarkers(h.state.doc);
  assert.equal(markersBefore.length, 4);
  assert.equal(
    setOrderedListItemNumber(h.state, markersBefore[2].itemPos, 0),
    null,
  );
  assert.equal(
    setOrderedListItemNumber(h.state, markersBefore[2].itemPos, -3),
    null,
  );
  assert.equal(
    setOrderedListItemNumber(h.state, markersBefore[2].itemPos, 1.5),
    null,
  );

  // Split at item 3 (index 2) -> reset to 1
  let seq = 0;
  const splitTr = restartOrderedListAtItem(
    h.state,
    markersBefore[2].itemPos,
    () => `ol-split-${++seq}`,
  );
  assert.ok(splitTr);
  h.editor.view.dispatch(splitTr);

  assert.equal(h.state.doc.childCount, 2);
  assert.equal(h.state.doc.child(0).attrs.id, "ol-1");
  assert.equal(h.state.doc.child(0).attrs.start, 1);
  assert.equal(h.state.doc.child(0).childCount, 2);
  assert.equal(h.state.doc.child(1).attrs.id, "ol-split-1");
  assert.equal(h.state.doc.child(1).attrs.start, 1);
  assert.equal(h.state.doc.child(1).childCount, 2);

  // Every listItem preserved its exact original id
  assert.deepEqual(
    computeOrderedListMarkers(h.state.doc).map((m) => [
      m.itemId,
      m.markerText,
      m.canContinue,
    ]),
    [
      ["li-1", "1.", false],
      ["li-2", "2.", false],
      ["li-3", "1.", true],
      ["li-4", "2.", false],
    ],
  );
  h.toKdoc();

  // Single-step Undo & Redo
  assert.equal(undo(h.state, h.editor.view.dispatch), true);
  assert.equal(h.state.doc.childCount, 1);
  assert.equal(h.state.doc.child(0).childCount, 4);
  assert.equal(redo(h.state, h.editor.view.dispatch), true);
  assert.equal(h.state.doc.childCount, 2);

  // Update start of second list (index 0) to 9
  const markersSplit = computeOrderedListMarkers(h.state.doc);
  const customTr = setOrderedListItemNumber(
    h.state,
    markersSplit[2].itemPos,
    9,
  );
  assert.ok(customTr);
  h.editor.view.dispatch(customTr);
  assert.deepEqual(
    computeOrderedListMarkers(h.state.doc).map((m) => m.markerText),
    ["1.", "2.", "9.", "10."],
  );
  assert.equal(h.state.doc.child(1).attrs.id, "ol-split-1");

  // Continue previous ordered list merges back in one step
  const list2Pos = h.state.doc.child(0).nodeSize;
  const mergeTr = continuePreviousOrderedList(h.state, list2Pos);
  assert.ok(mergeTr);
  h.editor.view.dispatch(mergeTr);
  assert.equal(h.state.doc.childCount, 1);
  assert.deepEqual(
    computeOrderedListMarkers(h.state.doc).map((m) => [m.itemId, m.markerText]),
    [
      ["li-1", "1."],
      ["li-2", "2."],
      ["li-3", "3."],
      ["li-4", "4."],
    ],
  );
  assert.equal(undo(h.state, h.editor.view.dispatch), true);
  assert.equal(h.state.doc.childCount, 2);
});

test("computeOrderedListMarkers cycles 1. -> a. -> i. -> 1. across 4 levels and ignores bulletList ancestors", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: { id: "ol-1", start: 1 },
        content: [
          {
            type: "listItem",
            attrs: { id: "li-1" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-1" },
                content: [{ type: "text", text: "L1" }],
              },
              {
                type: "bulletList",
                attrs: { id: "ul-mid" },
                content: [
                  {
                    type: "listItem",
                    attrs: { id: "li-ul" },
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "p-ul" },
                        content: [{ type: "text", text: "Bullet" }],
                      },
                      {
                        type: "orderedList",
                        attrs: { id: "ol-2", start: 2 },
                        content: [
                          {
                            type: "listItem",
                            attrs: { id: "li-2" },
                            content: [
                              {
                                type: "paragraph",
                                attrs: { id: "p-2" },
                                content: [{ type: "text", text: "L2" }],
                              },
                              {
                                type: "orderedList",
                                attrs: { id: "ol-3", start: 4 },
                                content: [
                                  {
                                    type: "listItem",
                                    attrs: { id: "li-3" },
                                    content: [
                                      {
                                        type: "paragraph",
                                        attrs: { id: "p-3" },
                                        content: [{ type: "text", text: "L3" }],
                                      },
                                      {
                                        type: "orderedList",
                                        attrs: { id: "ol-4", start: 1 },
                                        content: [
                                          {
                                            type: "listItem",
                                            attrs: { id: "li-4" },
                                            content: [
                                              {
                                                type: "paragraph",
                                                attrs: { id: "p-4" },
                                                content: [
                                                  { type: "text", text: "L4" },
                                                ],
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
      },
    ],
  });

  const markers = computeOrderedListMarkers(doc);
  assert.deepEqual(
    markers.map((m) => [m.itemId, m.orderedDepth, m.markerText]),
    [
      ["li-1", 0, "1."],
      ["li-2", 1, "b."],
      ["li-3", 2, "iv."],
      ["li-4", 3, "1."],
    ],
  );
});

test("markdownInput '1. ' after an existing multi-item orderedList does not accidentally merge user-split lists", () => {
  const h = makeHarness({
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: { id: "ol-1", start: 1 },
        content: [
          {
            type: "listItem",
            attrs: { id: "li-1" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-1" },
                content: [{ type: "text", text: "A" }],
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
                content: [{ type: "text", text: "B" }],
              },
            ],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p-new" },
      },
    ],
  });
  const pNewPos = h.state.doc.child(0).nodeSize + 1;
  h.setSelection(pNewPos);
  h.typeText("1. Fresh");
  assert.equal(h.state.doc.childCount, 2);
  assert.equal(h.state.doc.child(0).attrs.id, "ol-1");
  assert.equal(h.state.doc.child(0).childCount, 2);
  assert.equal(h.state.doc.child(1).type.name, "orderedList");
  assert.equal(h.state.doc.child(1).attrs.start, 1);
  h.toKdoc();
});

test("heading numbering attrs roundtrip cleanly through stripDefaultBlockFormat and computeHeadingNumbersFromPmDoc", () => {
  const h = makeHarness({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "h-plain", level: 2 },
        content: [{ type: "text", text: "Plain" }],
      },
      {
        type: "heading",
        attrs: { id: "h-1", level: 1, numbering: true },
        content: [{ type: "text", text: "Intro" }],
      },
      {
        type: "heading",
        attrs: { id: "h-2", level: 2, numbering: true, numberingStart: 5 },
        content: [{ type: "text", text: "Sub" }],
      },
    ],
  });

  const kdoc = h.toKdoc();
  assert.deepEqual(kdoc.content[0].attrs, { level: 2 });
  assert.deepEqual(kdoc.content[1].attrs, { level: 1, numbering: true });
  assert.deepEqual(kdoc.content[2].attrs, {
    level: 2,
    numbering: true,
    numberingStart: 5,
  });

  const entries = [...computeHeadingNumbersFromPmDoc(h.state.doc).values()];
  assert.deepEqual(
    entries.map((e) => [e.blockId, e.label, e.hasExplicitStart]),
    [
      ["h-1", "1", false],
      ["h-2", "1.5", true],
    ],
  );
  assert.equal(
    previewHeadingNumberAtPos(h.state.doc, entries[1].pos, 9),
    "1.9",
  );

  // Set, clear explicit start, toggle, disable
  const h1Pos = entries[0].pos;
  const h2Pos = entries[1].pos;
  const setTr = setHeadingNumberingStart(h.state, h1Pos, 3);
  assert.ok(setTr);
  h.editor.view.dispatch(setTr);
  assert.deepEqual(
    [...computeHeadingNumbersFromPmDoc(h.state.doc).values()].map(
      (e) => e.label,
    ),
    ["3", "3.5"],
  );

  const clearTr = clearHeadingNumberingStart(h.state, h2Pos);
  assert.ok(clearTr);
  h.editor.view.dispatch(clearTr);
  assert.deepEqual(
    [...computeHeadingNumbersFromPmDoc(h.state.doc).values()].map(
      (e) => e.label,
    ),
    ["3", "3.1"],
  );

  const disableTr = disableHeadingNumbering(h.state, h1Pos);
  assert.ok(disableTr);
  h.editor.view.dispatch(disableTr);
  assert.deepEqual(
    [...computeHeadingNumbersFromPmDoc(h.state.doc).values()].map(
      (e) => e.label,
    ),
    ["1.1"],
  );

  const toggleTr = toggleHeadingNumbering(h.state, h1Pos);
  assert.ok(toggleTr);
  h.editor.view.dispatch(toggleTr);
  assert.deepEqual(
    [...computeHeadingNumbersFromPmDoc(h.state.doc).values()].map(
      (e) => e.label,
    ),
    ["1", "1.1"],
  );
});

test("Heading & orderedList coexistence: toolbar toggle, markdownInput, blockTransform, and Backspace degradation", () => {
  const h = makeHarness({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "h-co", level: 2 },
        content: [{ type: "text", text: "Section" }],
      },
    ],
  });

  // 1) Cursor in heading -> ClassicToolbar orderedList toggles heading.attrs.numbering (never downgrades to list)
  const textPos = findTextPos(h.state, "Section");
  h.setSelection(textPos);
  let snap = readClassicToolbarSnapshot(h.editor);
  assert.equal(snap.gates.orderedList.enabled, true);
  assert.equal(snap.activeBlocks.orderedList, false);

  assert.equal(executeClassicBlockToggle(h.editor, "orderedList"), true);
  assert.equal(h.state.doc.child(0).type.name, "heading");
  assert.equal(h.state.doc.child(0).attrs.level, 2);
  assert.equal(h.state.doc.child(0).attrs.numbering, true);
  snap = readClassicToolbarSnapshot(h.editor);
  assert.equal(snap.activeBlocks.orderedList, true);

  // Toggle off
  assert.equal(executeClassicBlockToggle(h.editor, "orderedList"), true);
  assert.equal(h.state.doc.child(0).type.name, "heading");
  assert.equal(h.state.doc.child(0).attrs.numbering, undefined);

  // 2) Typing '3. ' at start of heading turns on numbering with numberingStart: 3
  h.setSelection(1);
  h.typeText("3. ");
  assert.equal(h.state.doc.child(0).type.name, "heading");
  assert.equal(h.state.doc.child(0).attrs.level, 2);
  assert.equal(h.state.doc.child(0).attrs.numbering, true);
  assert.equal(h.state.doc.child(0).attrs.numberingStart, 3);
  assert.equal(h.state.doc.child(0).textContent, "Section");

  // Backspace right after inputRule reverts '3. '
  assert.equal(h.pressKey("Backspace"), true);
  assert.equal(h.state.doc.child(0).textContent, "3. Section");

  // 3) Re-enable numbering via '1. ' then move cursor without inputRule undo and test Backspace 2-step downgrade
  h.setSelection(1);
  // Reset back to clean 'Section' heading with numbering + numberingStart
  h.editor.view.dispatch(
    h.state.tr.delete(1, 4).setNodeMarkup(0, undefined, {
      ...h.state.doc.child(0).attrs,
      numbering: true,
      numberingStart: 4,
    }),
  );
  h.setSelection(1);
  // First Backspace clears numbering + numberingStart while preserving heading level 2
  assert.equal(h.pressKey("Backspace"), true);
  assert.equal(h.state.doc.child(0).type.name, "heading");
  assert.equal(h.state.doc.child(0).attrs.level, 2);
  assert.equal(h.state.doc.child(0).attrs.numbering, undefined);
  assert.equal(h.state.doc.child(0).attrs.numberingStart, undefined);

  // Second Backspace downgrades heading to paragraph while preserving id & text
  assert.equal(h.pressKey("Backspace"), true);
  assert.equal(h.state.doc.child(0).type.name, "paragraph");
  assert.equal(h.state.doc.child(0).attrs.id, "h-co");
  assert.equal(h.state.doc.child(0).textContent, "Section");
  h.toKdoc();
});

test("Single-line orderedList -> heading-1..4 and '# ' inside orderedList item auto-enable numbering", () => {
  // 1) convertBlock pure conversion
  const [convertedHeading] = convertBlock(
    {
      type: "orderedList",
      attrs: { id: "ol-single", start: 2 },
      content: [
        {
          type: "listItem",
          attrs: { id: "li-single" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p-single" },
              content: [{ type: "text", text: "Chapter" }],
            },
          ],
        },
      ],
    },
    "heading-1",
  );
  assert.equal(convertedHeading.type, "heading");
  assert.equal(convertedHeading.attrs?.level, 1);
  assert.equal(convertedHeading.attrs?.numbering, true);
  assert.equal(convertedHeading.attrs?.numberingStart, 2);

  // convertBlock(heading -> orderedList) toggles numbering in place
  const [toggledOn] = convertBlock(convertedHeading, "orderedList");
  assert.equal(toggledOn.type, "heading");
  assert.equal(toggledOn.attrs?.numbering, undefined);
  assert.equal(toggledOn.attrs?.numberingStart, undefined);

  // 2) Typing '## ' at start of orderedList item
  const h = makeHarness({
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: { id: "ol-m", start: 1 },
        content: [
          {
            type: "listItem",
            attrs: { id: "li-m1" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-m1" },
                content: [{ type: "text", text: "First" }],
              },
            ],
          },
          {
            type: "listItem",
            attrs: { id: "li-m2" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-m2" },
                content: [{ type: "text", text: "Heading Item" }],
              },
            ],
          },
          {
            type: "listItem",
            attrs: { id: "li-m3" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-m3" },
                content: [{ type: "text", text: "Last" }],
              },
            ],
          },
        ],
      },
    ],
  });
  const secondItemStart = findTextPos(h.state, "Heading Item");
  h.setSelection(secondItemStart);
  h.typeText("## ");
  assert.equal(h.state.doc.childCount, 3);
  assert.equal(h.state.doc.child(0).type.name, "orderedList");
  assert.equal(h.state.doc.child(1).type.name, "heading");
  assert.equal(h.state.doc.child(1).attrs.level, 2);
  assert.equal(h.state.doc.child(1).attrs.numbering, true);
  assert.equal(h.state.doc.child(1).textContent, "Heading Item");
  assert.equal(h.state.doc.child(2).type.name, "orderedList");
  h.toKdoc();
});

test("extractDocumentToc & extractDocumentTocFromJson carry heading numbers without polluting text", () => {
  const json: JSONContent = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "h1", level: 1, numbering: true },
        content: [{ type: "text", text: "Overview" }],
      },
      {
        type: "heading",
        attrs: { id: "h2-plain", level: 2 },
        content: [{ type: "text", text: "Unnumbered" }],
      },
      {
        type: "heading",
        attrs: { id: "h2-num", level: 2, numbering: true },
        content: [{ type: "text", text: "Details" }],
      },
    ],
  };
  const doc = schema.nodeFromJSON(json);
  const live = extractDocumentToc(doc);
  const fromJson = extractDocumentTocFromJson(json);

  assert.equal(live[0].number, "1");
  assert.equal(live[0].text, "Overview");
  assert.equal("number" in live[1], false);
  assert.equal(live[2].number, "1.1");
  assert.equal(live[2].text, "Details");

  assert.equal(fromJson[0].number, "1");
  assert.equal("number" in fromJson[1], false);
  assert.equal(fromJson[2].number, "1.1");

  const mutatedJson: JSONContent = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "h1", level: 1, numbering: true, numberingStart: 3 },
        content: [{ type: "text", text: "Overview" }],
      },
      {
        type: "heading",
        attrs: { id: "h2-plain", level: 2 },
        content: [{ type: "text", text: "Unnumbered" }],
      },
      {
        type: "heading",
        attrs: { id: "h2-num", level: 2, numbering: true },
        content: [{ type: "text", text: "Details" }],
      },
    ],
  };
  assert.equal(
    tocItemsEqual(fromJson, extractDocumentTocFromJson(mutatedJson)),
    false,
  );
});

test("consecutive ordered-list and heading renumbering commands within 0ms undo/redo step by step", () => {
  const hOl = makeHarness({
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: { id: "ol-seq", start: 1 },
        content: [1, 2, 3, 4, 5].map((n) => ({
          type: "listItem",
          attrs: { id: `li-seq-${n}` },
          content: [
            {
              type: "paragraph",
              attrs: { id: `p-seq-${n}` },
              content: [{ type: "text", text: `Item ${n}` }],
            },
          ],
        })),
      },
    ],
  });

  const m0 = computeOrderedListMarkers(hOl.state.doc);
  const trRestart = restartOrderedListAtItem(hOl.state, m0[2].itemPos);
  assert.ok(trRestart);
  hOl.editor.view.dispatch(trRestart);

  const m1 = computeOrderedListMarkers(hOl.state.doc);
  const trCustom = setOrderedListItemNumber(hOl.state, m1[2].itemPos, 5);
  assert.ok(trCustom);
  hOl.editor.view.dispatch(trCustom);

  const m2 = computeOrderedListMarkers(hOl.state.doc);
  const trContinue = continuePreviousOrderedList(hOl.state, m2[2].listPos);
  assert.ok(trContinue);
  hOl.editor.view.dispatch(trContinue);

  const labels = (doc: typeof hOl.state.doc) =>
    computeOrderedListMarkers(doc).map((m) => m.markerText);
  assert.deepEqual(labels(hOl.state.doc), ["1.", "2.", "3.", "4.", "5."]);

  assert.equal(undo(hOl.state, hOl.editor.view.dispatch), true);
  assert.deepEqual(labels(hOl.state.doc), ["1.", "2.", "5.", "6.", "7."]);

  assert.equal(undo(hOl.state, hOl.editor.view.dispatch), true);
  assert.deepEqual(labels(hOl.state.doc), ["1.", "2.", "1.", "2.", "3."]);

  assert.equal(undo(hOl.state, hOl.editor.view.dispatch), true);
  assert.deepEqual(labels(hOl.state.doc), ["1.", "2.", "3.", "4.", "5."]);

  assert.equal(redo(hOl.state, hOl.editor.view.dispatch), true);
  assert.deepEqual(labels(hOl.state.doc), ["1.", "2.", "1.", "2.", "3."]);
  assert.equal(redo(hOl.state, hOl.editor.view.dispatch), true);
  assert.deepEqual(labels(hOl.state.doc), ["1.", "2.", "5.", "6.", "7."]);

  const hHd = makeHarness({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "h-step-1", level: 1 },
        content: [{ type: "text", text: "Chapter" }],
      },
    ],
  });
  const trOn = toggleHeadingNumbering(hHd.state, 0);
  assert.ok(trOn);
  hHd.editor.view.dispatch(trOn);
  const trStart = setHeadingNumberingStart(hHd.state, 0, 4);
  assert.ok(trStart);
  hHd.editor.view.dispatch(trStart);
  const trAuto = clearHeadingNumberingStart(hHd.state, 0);
  assert.ok(trAuto);
  hHd.editor.view.dispatch(trAuto);

  const hLabel = (doc: typeof hHd.state.doc) =>
    computeHeadingNumbersFromPmDoc(doc).get(0)?.label ?? null;
  assert.equal(hLabel(hHd.state.doc), "1");

  assert.equal(undo(hHd.state, hHd.editor.view.dispatch), true);
  assert.equal(hLabel(hHd.state.doc), "4");

  assert.equal(undo(hHd.state, hHd.editor.view.dispatch), true);
  assert.equal(hLabel(hHd.state.doc), "1");

  assert.equal(undo(hHd.state, hHd.editor.view.dispatch), true);
  assert.equal(hLabel(hHd.state.doc), null);
});
