import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { Editor } from "@tiptap/core";
import {
  AddMarkStep,
  AttrStep,
  DocAttrStep,
  RemoveMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
} from "@tiptap/pm/transform";
import { Fragment, Slice } from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import type {
  BlockPermissionConfig,
  KdocStructureConstraint,
} from "@docfabric/kdoc-tiptap/permissions";
import {
  BLOCK_PERMISSION_BYPASS_META,
  BLOCK_PERMISSION_MOVE_META,
  blockPermissionPluginKey,
  canDeleteBlockAt,
  canEditBlockAt,
  canInsertAtPos,
  canInsertChildAt,
  canMoveBlockAt,
  clearEditorHistory,
  createBlockPermissionPlugin,
  createEditorExtensions,
  deleteBlockTransaction,
  duplicateBlockTransaction,
  editorJSON,
  filterInsertItemsForPos,
  foldableRangeAt,
  insertKinds,
  moveBlockTransaction,
  planBlockConvert,
  planBlockInsert,
  planMarkdownPasteTransaction,
  planPasteSliceTransaction,
  replaceKdocDocumentInEditor,
  resolveBlockPermissionAt,
  setBlockPermissions,
  applyWholeDocumentKdocToEditor,
  allowedConvertTargetsAt,
  deleteCurrentColumn,
  insertColumnAfter,
  insertTableRowBelow,
  removeTable,
  setColumnsGap,
  type BlockChromeAdapter,
  type BlockCreatedEvent,
  type BlockPermissionDeniedEvent,
} from "../../src/core/index.ts";
import { undo, undoDepth, redoDepth } from "@tiptap/pm/history";

function installDom() {
  const win = new Window({ url: "http://localhost/" });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevElement = globalThis.Element;
  const prevNode = globalThis.Node;
  const prevDOMParser = globalThis.DOMParser;
  const prevMutationObserver = globalThis.MutationObserver;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  const prevRequestAnimationFrame = globalThis.requestAnimationFrame;
  const prevNavigator = globalThis.navigator;

  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    DOMParser: win.DOMParser,
    MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: (cb: FrameRequestCallback) =>
      setTimeout(() => cb(Date.now()), 0),
  });
  if (!globalThis.navigator) {
    Object.defineProperty(globalThis, "navigator", {
      value: win.navigator,
      configurable: true,
    });
  }

  return () => {
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      HTMLElement: prevHTMLElement,
      Element: prevElement,
      Node: prevNode,
      DOMParser: prevDOMParser,
      MutationObserver: prevMutationObserver,
      getComputedStyle: prevGetComputedStyle,
      requestAnimationFrame: prevRequestAnimationFrame,
    });
    if (prevNavigator === undefined) {
      delete (globalThis as Record<string, unknown>).navigator;
    } else {
      Object.defineProperty(globalThis, "navigator", {
        value: prevNavigator,
        configurable: true,
      });
    }
    win.close();
  };
}

function findBlockPosById(state: EditorState, id: string): number {
  let found = -1;
  state.doc.descendants((node, pos) => {
    if (found < 0 && node.attrs?.id === id) {
      found = pos;
      return false;
    }
    return true;
  });
  assert.ok(found >= 0, `expected block with id=${id}`);
  return found;
}

function createHeadlessEditor(
  content: Record<string, unknown>,
  options: {
    blockPermissions?: BlockPermissionConfig;
    structureConstraint?: KdocStructureConstraint;
    blockChrome?: BlockChromeAdapter;
    ensureTrailingBlock?: boolean;
    onPermissionDenied?: (event: BlockPermissionDeniedEvent) => void;
    onBlockCreated?: (events: BlockCreatedEvent[]) => void;
  } = {},
) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const extensions = createEditorExtensions({
    blockPermissions: options.blockPermissions,
    structureConstraint: options.structureConstraint,
    blockChrome: options.blockChrome,
    hostHooks:
      options.ensureTrailingBlock !== undefined
        ? { ensureTrailingBlock: options.ensureTrailingBlock }
        : undefined,
    onPermissionDenied: options.onPermissionDenied,
    onBlockCreated: options.onBlockCreated,
  });
  const editor = new Editor({
    element: el,
    extensions,
    content,
  });
  return {
    editor,
    cleanup() {
      editor.destroy();
      el.remove();
    },
  };
}

test("Slice 1: blockPermissionPlugin gates all 6 Step types, honors bypass meta, and tracks version/decorations", () => {
  const restore = installDom();
  const denied: BlockPermissionDeniedEvent[] = [];
  const { editor, cleanup } = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_ro" },
          content: [{ type: "text", text: "locked text" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p_rw" },
          content: [{ type: "text", text: "editable text" }],
        },
      ],
    },
    {
      blockPermissions: {
        blocks: {
          p_ro: "readonly",
          p_rw: "editable",
        },
      },
      onPermissionDenied: (event) => denied.push(event),
    },
  );

  try {
    const roPos = findBlockPosById(editor.state, "p_ro");
    const rwPos = findBlockPosById(editor.state, "p_rw");
    assert.equal(canEditBlockAt(editor.state, roPos), false);
    assert.equal(canDeleteBlockAt(editor.state, roPos), false);
    assert.equal(canMoveBlockAt(editor.state, roPos), false);
    assert.equal(canEditBlockAt(editor.state, rwPos), true);
    assert.equal(canDeleteBlockAt(editor.state, rwPos), true);
    assert.equal(canMoveBlockAt(editor.state, rwPos), true);
    assert.equal(canInsertChildAt(editor.state, null), true);
    assert.equal(canInsertAtPos(editor.state, roPos), false);
    assert.equal(canInsertAtPos(editor.state, rwPos), true);
    assert.deepEqual(resolveBlockPermissionAt(editor.state, roPos), {
      edit: false,
      delete: false,
      move: false,
      insertBefore: false,
      insertAfter: false,
      insertChild: false,
    });

    // Decorations mark readonly blocks
    const roDom = editor.view.nodeDOM(roPos) as HTMLElement;
    assert.equal(roDom.getAttribute("data-kdoc-readonly"), "true");
    assert.equal(roDom.getAttribute("data-kdoc-perm-edit"), "false");
    assert.equal(roDom.getAttribute("data-kdoc-perm-delete"), "false");
    assert.equal(roDom.getAttribute("data-kdoc-perm-move"), "false");
    assert.ok(roDom.classList.contains("kdoc-block-readonly"));

    const rwDom = editor.view.nodeDOM(rwPos) as HTMLElement;
    assert.equal(rwDom.getAttribute("data-kdoc-readonly"), null);

    // 1. ReplaceStep inside readonly block rejected
    const beforeText = editor.state.doc.textContent;
    editor.view.dispatch(editor.state.tr.insertText("X", roPos + 1, roPos + 1));
    assert.equal(editor.state.doc.textContent, beforeText);
    assert.ok(denied.length >= 1);
    assert.equal(denied[0].blockId, "p_ro");

    // 2. AddMarkStep & RemoveMarkStep rejected on readonly block
    const boldMark = editor.schema.marks.bold.create();
    editor.view.dispatch(
      editor.state.tr.step(new AddMarkStep(roPos + 1, roPos + 5, boldMark)),
    );
    assert.equal(editor.state.doc.nodeAt(roPos)?.firstChild?.marks.length, 0);

    // Bypass "remote" adds mark to readonly block
    editor.view.dispatch(
      editor.state.tr
        .step(new AddMarkStep(roPos + 1, roPos + 5, boldMark))
        .setMeta(BLOCK_PERMISSION_BYPASS_META, "remote"),
    );
    assert.equal(editor.state.doc.nodeAt(roPos)?.firstChild?.marks.length, 1);

    // RemoveMarkStep without bypass rejected
    editor.view.dispatch(
      editor.state.tr.step(new RemoveMarkStep(roPos + 1, roPos + 5, boldMark)),
    );
    assert.equal(editor.state.doc.nodeAt(roPos)?.firstChild?.marks.length, 1);

    // 3. AttrStep rejected on readonly block
    editor.view.dispatch(
      editor.state.tr.step(new AttrStep(roPos, "align", "center")),
    );
    assert.equal(editor.state.doc.nodeAt(roPos)?.attrs.align ?? null, null);

    // 4. ReplaceAroundStep (setNodeMarkup) rejected on readonly block
    const headingType = editor.schema.nodes.heading;
    const roNode = editor.state.doc.nodeAt(roPos)!;
    const wrapSlice = new Slice(
      Fragment.from(headingType.create({ id: "p_ro", level: 2 })),
      0,
      0,
    );
    editor.view.dispatch(
      editor.state.tr.step(
        new ReplaceAroundStep(
          roPos,
          roPos + roNode.nodeSize,
          roPos + 1,
          roPos + roNode.nodeSize - 1,
          wrapSlice,
          1,
        ),
      ),
    );
    assert.equal(editor.state.doc.nodeAt(roPos)?.type.name, "paragraph");

    // 5. DocAttrStep rejected when doc default is readonly
    const version0 = blockPermissionPluginKey.getState(
      editor.state,
    )!.permissionVersion;
    setBlockPermissions(editor.view, {
      defaultPermission: "readonly",
      blocks: { p_ro: "readonly", p_rw: "editable" },
    });
    const version1 = blockPermissionPluginKey.getState(
      editor.state,
    )!.permissionVersion;
    assert.ok(version1 > version0);

    // Re-applying identical effective bits does NOT bump permissionVersion
    setBlockPermissions(editor.view, {
      defaultPermission: "readonly",
      blocks: { p_ro: "readonly", p_rw: "editable" },
    });
    const version2 = blockPermissionPluginKey.getState(
      editor.state,
    )!.permissionVersion;
    assert.equal(version2, version1);

    const docAttrAccepted = !editor.state.tr.step(
      new DocAttrStep("custom", "bad"),
    ).docChanged;
    assert.equal(docAttrAccepted, false);
    const plugin = createBlockPermissionPlugin({
      config: { defaultPermission: "readonly" },
    });
    assert.equal(
      plugin.spec.filterTransaction?.(
        editor.state.tr.step(new DocAttrStep("custom", "bad")),
        editor.state,
      ),
      false,
    );

    // 6. Cross-boundary selection delete (editable + readonly) atomically rejected (Fail-Closed)
    const crossBefore = editor.state.doc.toJSON();
    editor.view.dispatch(editor.state.tr.delete(roPos + 3, rwPos + 4));
    assert.deepEqual(editor.state.doc.toJSON(), crossBefore);

    // 7. Editable block accepts edits cleanly; bypass "host" and "system" also pass
    editor.view.dispatch(editor.state.tr.insertText("!", rwPos + 1, rwPos + 1));
    assert.ok(
      editor.state.doc.nodeAt(rwPos)?.textContent.startsWith("!editable"),
    );

    editor.view.dispatch(
      editor.state.tr
        .insertText("[host]", roPos + 1, roPos + 1)
        .setMeta(BLOCK_PERMISSION_BYPASS_META, "host"),
    );
    assert.ok(editor.state.doc.nodeAt(roPos)?.textContent.startsWith("[host]"));

    editor.view.dispatch(
      editor.state.tr
        .insertText("[sys]", roPos + 1, roPos + 1)
        .setMeta(BLOCK_PERMISSION_BYPASS_META, "system"),
    );
    assert.ok(editor.state.doc.nodeAt(roPos)?.textContent.startsWith("[sys]"));

    // 8. Pure selection (non-docChanged) always allowed
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, roPos + 1),
      ),
    );
    assert.equal(editor.state.selection.from, roPos + 1);
  } finally {
    cleanup();
  }
});

test("Slice 1: move meta distinguishes move:true/delete:false from move:false and blocks smuggling deletes", () => {
  const restore = installDom();
  const { editor, cleanup } = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_a" },
          content: [{ type: "text", text: "A" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p_b" },
          content: [{ type: "text", text: "B" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p_nomove" },
          content: [{ type: "text", text: "C" }],
        },
      ],
    },
    {
      blockPermissions: {
        blocks: {
          p_a: { edit: true, delete: false, move: true },
          p_b: { edit: true, delete: false, move: true },
          p_nomove: { edit: true, delete: false, move: false },
        },
      },
    },
  );

  try {
    const posA = findBlockPosById(editor.state, "p_a");
    const nodeA = editor.state.doc.nodeAt(posA)!;
    // Deleting p_a is forbidden
    editor.view.dispatch(editor.state.tr.delete(posA, posA + nodeA.nodeSize));
    assert.equal(editor.state.doc.child(0).attrs.id, "p_a");

    // Moving p_a below p_b WITH BLOCK_PERMISSION_MOVE_META succeeds
    const posB = findBlockPosById(editor.state, "p_b");
    const nodeB = editor.state.doc.nodeAt(posB)!;
    const dest = posB + nodeB.nodeSize;
    const moveTr = editor.state.tr
      .replaceWith(dest, dest, nodeA)
      .delete(posA, posA + nodeA.nodeSize)
      .setMeta(BLOCK_PERMISSION_MOVE_META, {
        kind: "move",
        sourceBlockId: "p_a",
        sourceParentId: null,
        targetParentId: null,
        targetIndex: 1,
      });
    editor.view.dispatch(moveTr);
    assert.deepEqual(
      [
        editor.state.doc.child(0).attrs.id,
        editor.state.doc.child(1).attrs.id,
        editor.state.doc.child(2).attrs.id,
      ],
      ["p_b", "p_a", "p_nomove"],
    );

    // Moving p_nomove (move: false) is forbidden even with move meta
    const posC = findBlockPosById(editor.state, "p_nomove");
    const nodeC = editor.state.doc.nodeAt(posC)!;
    const blockedMove = editor.state.tr
      .delete(posC, posC + nodeC.nodeSize)
      .insert(0, nodeC)
      .setMeta(BLOCK_PERMISSION_MOVE_META, {
        kind: "move",
        sourceBlockId: "p_nomove",
        sourceParentId: null,
        targetParentId: null,
        targetIndex: 0,
      });
    editor.view.dispatch(blockedMove);
    assert.deepEqual(
      [
        editor.state.doc.child(0).attrs.id,
        editor.state.doc.child(1).attrs.id,
        editor.state.doc.child(2).attrs.id,
      ],
      ["p_b", "p_a", "p_nomove"],
    );

    // Smuggling delete of p_b inside move meta for p_a is rejected
    const posB2 = findBlockPosById(editor.state, "p_b");
    const nodeB2 = editor.state.doc.nodeAt(posB2)!;
    const smuggleTr = editor.state.tr
      .delete(posB2, posB2 + nodeB2.nodeSize)
      .setMeta(BLOCK_PERMISSION_MOVE_META, {
        kind: "move",
        sourceBlockId: "p_a",
        sourceParentId: null,
        targetParentId: null,
        targetIndex: 0,
      });
    editor.view.dispatch(smuggleTr);
    assert.equal(editor.state.doc.childCount, 3);
  } finally {
    cleanup();
  }
});

test("Slice 1: parent readonly + child editable isolates container byte-range changes, parent editable + child readonly locks child", () => {
  const restore = installDom();
  const { editor, cleanup } = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "callout",
          attrs: { id: "co_ro", kind: "info" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_locked" },
              content: [{ type: "text", text: "nope" }],
            },
            {
              type: "paragraph",
              attrs: { id: "p_unlocked" },
              content: [{ type: "text", text: "ok" }],
            },
          ],
        },
        {
          type: "callout",
          attrs: { id: "co_rw", kind: "tip" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_rw_outer" },
              content: [{ type: "text", text: "outer" }],
            },
            {
              type: "callout",
              attrs: { id: "co_child_ro", kind: "warning" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_child_ro" },
                  content: [{ type: "text", text: "frozen" }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      blockPermissions: {
        blocks: {
          co_ro: "readonly",
          p_unlocked: { edit: true },
          co_rw: "editable",
          co_child_ro: "readonly",
        },
      },
    },
  );

  try {
    const pLocked = findBlockPosById(editor.state, "p_locked");
    const pUnlocked = findBlockPosById(editor.state, "p_unlocked");
    const coRo = findBlockPosById(editor.state, "co_ro");

    // Parent readonly + child editable: typing in p_unlocked works (parent byte range grows!)
    editor.view.dispatch(
      editor.state.tr.insertText("!", pUnlocked + 3, pUnlocked + 3),
    );
    assert.equal(editor.state.doc.nodeAt(pUnlocked)?.textContent, "ok!");

    // Sibling p_locked stays readonly
    editor.view.dispatch(
      editor.state.tr.insertText("!", pLocked + 1, pLocked + 1),
    );
    assert.equal(editor.state.doc.nodeAt(pLocked)?.textContent, "nope");

    // Deleting p_unlocked or modifying co_ro attrs is still forbidden
    const pUnlockedNode = editor.state.doc.nodeAt(pUnlocked)!;
    editor.view.dispatch(
      editor.state.tr.delete(pUnlocked, pUnlocked + pUnlockedNode.nodeSize),
    );
    assert.equal(editor.state.doc.nodeAt(pUnlocked)?.textContent, "ok!");

    editor.view.dispatch(
      editor.state.tr.step(new AttrStep(coRo, "kind", "danger")),
    );
    assert.equal(editor.state.doc.nodeAt(coRo)?.attrs.kind, "info");

    // Parent editable + child readonly
    const pRwOuter2 = findBlockPosById(editor.state, "p_rw_outer");
    editor.view.dispatch(
      editor.state.tr.insertText("+", pRwOuter2 + 1, pRwOuter2 + 1),
    );
    assert.equal(
      editor.state.doc.nodeAt(findBlockPosById(editor.state, "p_rw_outer"))
        ?.textContent,
      "+outer",
    );

    const pChildRo2 = findBlockPosById(editor.state, "p_child_ro");
    editor.view.dispatch(
      editor.state.tr.insertText("+", pChildRo2 + 1, pChildRo2 + 1),
    );
    assert.equal(
      editor.state.doc.nodeAt(findBlockPosById(editor.state, "p_child_ro"))
        ?.textContent,
      "frozen",
    );

    const coChildRo2 = findBlockPosById(editor.state, "co_child_ro");
    const coChildRoNode = editor.state.doc.nodeAt(coChildRo2)!;
    editor.view.dispatch(
      editor.state.tr.delete(coChildRo2, coChildRo2 + coChildRoNode.nodeSize),
    );
    assert.equal(
      editor.state.doc.nodeAt(findBlockPosById(editor.state, "co_child_ro"))
        ?.type.name,
      "callout",
    );
  } finally {
    cleanup();
  }
});

test("Slice 2: section schema, SectionNodeView BlockChromeAdapter hot update, stopEvent, Enter anti-split and empty fallback", () => {
  const restore = installDom();
  const calls: string[] = [];
  const adapter: BlockChromeAdapter = {
    renderHeader(ctx) {
      calls.push(`renderH:${ctx.blockId}:${ctx.effectiveReadOnly}`);
      const el = document.createElement("div");
      el.className = "test-sec-header";
      el.textContent = ctx.effectiveReadOnly ? "RO" : "RW";
      return el;
    },
    updateHeader(el, ctx) {
      calls.push(`updateH:${ctx.blockId}:${ctx.effectiveReadOnly}`);
      el.textContent = ctx.effectiveReadOnly ? "RO" : "RW";
    },
    destroyHeader() {
      calls.push("destroyH");
    },
    renderFooter(ctx) {
      const el = document.createElement("div");
      el.className = "test-sec-footer";
      el.textContent = `foot:${ctx.blockId}`;
      return el;
    },
    getBlockAttributes(ctx) {
      return { "data-test-ro": String(ctx.effectiveReadOnly) };
    },
  };

  const { editor, cleanup } = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "section",
          attrs: { id: "sec_1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_in_sec" },
              content: [{ type: "text", text: "inside" }],
            },
          ],
        },
      ],
    },
    {
      blockPermissions: {
        blocks: {
          sec_1: {
            edit: true,
            delete: false,
            move: false,
            insertBefore: false,
            insertAfter: true,
            insertChild: true,
          },
        },
      },
      blockChrome: adapter,
    },
  );

  try {
    // section must NOT be in block group
    assert.ok(!editor.schema.nodes.section.spec.group?.includes("block"));
    assert.equal(editor.schema.nodes.doc.spec.content, "(section | block)+");
    assert.ok(editor.schema.nodes.documentInclude);

    const secPos = findBlockPosById(editor.state, "sec_1");
    const secDom = editor.view.nodeDOM(secPos) as HTMLElement;
    const header = secDom.querySelector(".test-sec-header") as HTMLElement;
    const footer = secDom.querySelector(".test-sec-footer") as HTMLElement;
    assert.ok(header);
    assert.ok(footer);
    assert.equal(header.textContent, "RW");
    assert.equal(
      header.parentElement?.getAttribute("contenteditable"),
      "false",
    );
    assert.equal(
      footer.parentElement?.getAttribute("contenteditable"),
      "false",
    );
    assert.equal(secDom.getAttribute("data-test-ro"), "false");

    // Hot update flips section to readonly -> updateHeader called
    setBlockPermissions(editor.view, {
      blocks: { sec_1: "readonly" },
    });
    assert.equal(header.textContent, "RO");
    assert.equal(secDom.getAttribute("data-test-ro"), "true");
    assert.ok(calls.includes("updateH:sec_1:true"));

    // Restore editable inner with non-deletable section shell
    setBlockPermissions(editor.view, {
      blocks: {
        sec_1: {
          edit: true,
          delete: false,
          move: false,
          insertBefore: false,
          insertAfter: true,
          insertChild: true,
        },
      },
    });

    // Deleting section itself is blocked
    const secNode = editor.state.doc.nodeAt(secPos)!;
    editor.view.dispatch(
      editor.state.tr.delete(secPos, secPos + secNode.nodeSize),
    );
    assert.equal(editor.state.doc.child(0).attrs.id, "sec_1");

    // Deleting sole child block replaces with empty paragraph and keeps sec_1
    const pPos = findBlockPosById(editor.state, "p_in_sec");
    const delChildTr = deleteBlockTransaction(editor.state, pPos);
    assert.ok(delChildTr);
    editor.view.dispatch(delChildTr);
    assert.equal(editor.state.doc.child(0).attrs.id, "sec_1");
    assert.equal(editor.state.doc.child(0).childCount, 1);
    assert.equal(editor.state.doc.child(0).child(0).type.name, "paragraph");

    // Repeated Enter inside section stays inside sec_1 and never splits it
    const innerPos = findBlockPosById(
      editor.state,
      editor.state.doc.child(0).child(0).attrs.id,
    );
    const seedTr = editor.state.tr.insertText(
      "line1",
      innerPos + 1,
      innerPos + 1,
    );
    seedTr.setSelection(TextSelection.create(seedTr.doc, innerPos + 6));
    editor.view.dispatch(seedTr);
    const enterEvent = new window.KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(enterEvent);
    editor.view.dom.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(editor.state.doc.childCount, 1);
    assert.equal(editor.state.doc.child(0).attrs.id, "sec_1");
    assert.ok(editor.state.doc.child(0).childCount >= 2);
  } finally {
    cleanup();
  }
});

test("Slice 2: default-readonly whitelist creation triggers onBlockCreated, hot lock rejects undo atomically, clearEditorHistory resets stack", () => {
  const restore = installDom();
  const created: BlockCreatedEvent[] = [];
  const denied: BlockPermissionDeniedEvent[] = [];
  const { editor, cleanup } = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_base" },
          content: [{ type: "text", text: "base" }],
        },
        {
          type: "documentInclude",
          attrs: { id: "inc_1", documentId: "doc_src", revision: 2 },
        },
      ],
    },
    {
      blockPermissions: {
        defaultPermission: "readonly",
        documentRoot: { insertChild: true },
        newBlockPolicy: "editable",
        blocks: {
          p_base: "readonly",
          inc_1: {
            edit: false,
            delete: false,
            move: false,
            insertBefore: false,
            insertAfter: true,
            insertChild: false,
          },
        },
      },
      onBlockCreated: (events) => created.push(...events),
      onPermissionDenied: (event) => denied.push(event),
    },
  );

  try {
    // Verify documentInclude JSON normalization
    const json = editorJSON(editor);
    const incJson = json.content?.find((n) => n.type === "documentInclude");
    assert.equal(incJson?.attrs?.documentId, "doc_src");
    assert.equal(incJson?.attrs?.revision, 2);
    assert.equal(Object.hasOwn(incJson?.attrs ?? {}, "blockId"), false);
    assert.equal(Object.hasOwn(incJson?.attrs ?? {}, "headingOffset"), false);

    // Insert new top-level block in allowed root slot
    const newPara = editor.schema.nodes.paragraph.create({ id: "p_new_1" });
    editor.view.dispatch(
      editor.state.tr.insert(editor.state.doc.content.size, newPara),
    );
    assert.ok(created.some((ev) => ev.blockId === "p_new_1"));

    // Session-created unregistered root block can be typed into continuously
    const newPos = findBlockPosById(editor.state, "p_new_1");
    editor.view.dispatch(
      editor.state.tr.insertText("hello", newPos + 1, newPos + 1),
    );
    assert.equal(
      editor.state.doc.nodeAt(findBlockPosById(editor.state, "p_new_1"))
        ?.textContent,
      "hello",
    );
    assert.ok(undoDepth(editor.state) > 0);

    // Host delivers explicit readonly lock -> takes effect immediately, history NOT auto-cleared
    setBlockPermissions(editor.view, {
      defaultPermission: "readonly",
      documentRoot: { insertChild: false },
      blocks: {
        p_base: "readonly",
        p_new_1: "readonly",
      },
    });
    assert.ok(undoDepth(editor.state) > 0);

    // Undo touching locked block is atomically rejected and fires onPermissionDenied
    const deniedBefore = denied.length;
    const undone = undo(editor.state, editor.view.dispatch);
    assert.equal(undone, true);
    assert.equal(
      editor.state.doc.nodeAt(findBlockPosById(editor.state, "p_new_1"))
        ?.textContent,
      "hello",
    );
    assert.ok(denied.length > deniedBefore);

    // Explicit clearEditorHistory empties undo/redo stack without changing document
    const textBefore = editor.state.doc.textContent;
    assert.equal(clearEditorHistory(editor), true);
    assert.equal(undoDepth(editor.state), 0);
    assert.equal(redoDepth(editor.state), 0);
    assert.equal(editor.state.doc.textContent, textBefore);
  } finally {
    cleanup();
  }
});

test("Slice 2: generic structureConstraint enforces single leading heading per section while unconstrained section allows multiple", () => {
  const restore = installDom();
  const singleHeadingConstraint: KdocStructureConstraint = {
    validateStructure(doc) {
      const pmDoc = doc as EditorState["doc"];
      const violations: {
        code: string;
        message: string;
        blockId?: string | null;
      }[] = [];
      pmDoc.forEach((child) => {
        if (child.type.name !== "section") return;
        let headingCount = 0;
        child.forEach((inner, _off, idx) => {
          if (inner.type.name === "heading") {
            headingCount += 1;
            if (idx !== 0 || headingCount > 1) {
              violations.push({
                code: "section_heading_position",
                message: "Only one leading heading allowed",
                blockId: child.attrs?.id ?? null,
              });
            }
          }
        });
      });
      return violations;
    },
  };

  // Unconstrained section accepts multiple headings
  const free = createHeadlessEditor({
    type: "doc",
    content: [
      {
        type: "section",
        attrs: { id: "sec_free" },
        content: [
          {
            type: "heading",
            attrs: { id: "h1", level: 2 },
            content: [{ type: "text", text: "One" }],
          },
          {
            type: "heading",
            attrs: { id: "h2", level: 2 },
            content: [{ type: "text", text: "Two" }],
          },
        ],
      },
    ],
  });
  try {
    assert.equal(free.editor.state.doc.child(0).childCount, 2);
  } finally {
    free.cleanup();
  }

  // Constrained section rejects inserting second heading
  const constrained = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "section",
          attrs: { id: "sec_constrained" },
          content: [
            {
              type: "heading",
              attrs: { id: "h_lead", level: 2 },
              content: [{ type: "text", text: "Lead" }],
            },
          ],
        },
      ],
    },
    { structureConstraint: singleHeadingConstraint },
  );
  try {
    const secNode = constrained.editor.state.doc.child(0);
    const secondHeading = constrained.editor.schema.nodes.heading.create(
      { id: "h_extra", level: 3 },
      constrained.editor.schema.text("Extra"),
    );
    constrained.editor.view.dispatch(
      constrained.editor.state.tr.insert(secNode.nodeSize - 1, secondHeading),
    );
    assert.equal(constrained.editor.state.doc.child(0).childCount, 1);
  } finally {
    constrained.cleanup();
  }
});

test("Slice 3: Mod-a layered select-all, boundary Backspace/Delete anti-merge, paste/drop preflight denial", () => {
  const restore = installDom();
  const denied: BlockPermissionDeniedEvent[] = [];
  const { editor, cleanup } = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "section",
          attrs: { id: "sec_ro" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_sro" },
              content: [{ type: "text", text: "locked" }],
            },
          ],
        },
        {
          type: "section",
          attrs: { id: "sec_rw" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_srw_1" },
              content: [{ type: "text", text: "alpha" }],
            },
            {
              type: "paragraph",
              attrs: { id: "p_srw_2" },
              content: [{ type: "text", text: "beta" }],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "p_tail_ro" },
          content: [{ type: "text", text: "end" }],
        },
      ],
    },
    {
      blockPermissions: {
        blocks: {
          sec_ro: "readonly",
          sec_rw: "editable",
          p_tail_ro: "readonly",
        },
      },
      onPermissionDenied: (e) => denied.push(e),
    },
  );

  try {
    // 1. Mod-a layered select-all inside editable sec_rw
    const p1Pos = findBlockPosById(editor.state, "p_srw_1");
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, p1Pos + 2),
      ),
    );
    const modA1 = new window.KeyboardEvent("keydown", {
      key: "a",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(modA1);
    const p2Start = findBlockPosById(editor.state, "p_srw_2");
    const p2End = p2Start + editor.state.doc.nodeAt(p2Start)!.nodeSize - 1;
    assert.equal(editor.state.selection.from, p1Pos + 1);
    assert.equal(editor.state.selection.to, p2End);

    // Second Mod-a passes through blockPermissionPlugin so selectAll expands to the whole document
    const modA2 = new window.KeyboardEvent("keydown", {
      key: "a",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(modA2);
    assert.ok(editor.state.selection.from < p1Pos);
    assert.ok(editor.state.selection.to > p2End);

    // 2. Boundary Backspace at start of p_srw_1 (section boundary) blocked
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, p1Pos + 1),
      ),
    );
    const bsEvent = new window.KeyboardEvent("keydown", {
      key: "Backspace",
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(bsEvent);
    assert.equal(bsEvent.defaultPrevented, true);
    assert.equal(editor.state.doc.childCount, 3);

    // 3. Boundary Delete at end of p_srw_2 (next is section boundary -> p_tail_ro) blocked
    const p2Pos = findBlockPosById(editor.state, "p_srw_2");
    const p2Node = editor.state.doc.nodeAt(p2Pos)!;
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, p2Pos + p2Node.nodeSize - 1),
      ),
    );
    const delEvent = new window.KeyboardEvent("keydown", {
      key: "Delete",
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(delEvent);
    assert.equal(delEvent.defaultPrevented, true);
    assert.equal(editor.state.doc.childCount, 3);

    // 4. handlePaste preflight denies paste into readonly block and emits onPermissionDenied
    const roPos = findBlockPosById(editor.state, "p_sro");
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, roPos + 1),
      ),
    );
    const deniedBeforePaste = denied.length;
    const pasteEvent = new window.Event("paste", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: { getData: () => "hacked", files: [] },
    });
    editor.view.dom.dispatchEvent(pasteEvent);
    assert.equal(pasteEvent.defaultPrevented, true);
    assert.equal(
      editor.state.doc.nodeAt(findBlockPosById(editor.state, "p_sro"))
        ?.textContent,
      "locked",
    );
    assert.ok(denied.length > deniedBeforePaste);
    assert.equal(denied.at(-1)?.action, "paste");

    // 5. handleDrop preflight denies drop onto readonly block and emits onPermissionDenied
    const deniedBeforeDrop = denied.length;
    const dropEvent = new window.Event("drop", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(dropEvent, "clientX", { value: 10 });
    Object.defineProperty(dropEvent, "clientY", { value: 10 });
    Object.defineProperty(dropEvent, "dataTransfer", {
      value: { files: [] },
    });
    editor.view.someProp("handleDrop", (f) =>
      f(editor.view, dropEvent as unknown as DragEvent, Slice.empty, false),
    );
    assert.equal(dropEvent.defaultPrevented, true);
    assert.ok(denied.length > deniedBeforeDrop);
    assert.equal(denied.at(-1)?.action, "drop");
  } finally {
    cleanup();
  }
});

test("Slice 3: foldableRangeAt folds across flat sections when leading heading level governs following child sections", () => {
  const restore = installDom();
  const { editor, cleanup } = createHeadlessEditor({
    type: "doc",
    content: [
      {
        type: "section",
        attrs: { id: "sec_1" },
        content: [
          {
            type: "heading",
            attrs: { id: "h_1", level: 1 },
            content: [{ type: "text", text: "Chapter 1" }],
          },
          {
            type: "paragraph",
            attrs: { id: "p_1" },
            content: [{ type: "text", text: "Intro" }],
          },
        ],
      },
      {
        type: "section",
        attrs: { id: "sec_1_sub" },
        content: [
          {
            type: "heading",
            attrs: { id: "h_1_1", level: 2 },
            content: [{ type: "text", text: "Section 1.1" }],
          },
          {
            type: "paragraph",
            attrs: { id: "p_1_1" },
            content: [{ type: "text", text: "Detail" }],
          },
        ],
      },
      {
        type: "section",
        attrs: { id: "sec_1_nohead" },
        content: [
          {
            type: "paragraph",
            attrs: { id: "p_nohead" },
            content: [{ type: "text", text: "Loose note" }],
          },
        ],
      },
      {
        type: "section",
        attrs: { id: "sec_2" },
        content: [
          {
            type: "heading",
            attrs: { id: "h_2", level: 1 },
            content: [{ type: "text", text: "Chapter 2" }],
          },
        ],
      },
    ],
  });

  try {
    const h1Pos = findBlockPosById(editor.state, "h_1");
    const p1Pos = findBlockPosById(editor.state, "p_1");
    const secSubPos = findBlockPosById(editor.state, "sec_1_sub");
    const secNoHeadPos = findBlockPosById(editor.state, "sec_1_nohead");
    const sec2Pos = findBlockPosById(editor.state, "sec_2");

    const range = foldableRangeAt(editor.state.doc, h1Pos);
    assert.ok(range);
    assert.equal(range.kind, "heading");
    assert.equal(range.id, "h_1");
    const hiddenFroms = range.hiddenRanges.map((r) => r.from);
    assert.deepEqual(hiddenFroms, [p1Pos, secSubPos, secNoHeadPos]);
    assert.equal(
      range.hiddenRanges.some((r) => r.from === sec2Pos),
      false,
    );

    // Folding sub-section h_1_1 only hides p_1_1 inside sec_1_sub plus sec_1_nohead (non-heading)
    const h11Pos = findBlockPosById(editor.state, "h_1_1");
    const p11Pos = findBlockPosById(editor.state, "p_1_1");
    const subRange = foldableRangeAt(editor.state.doc, h11Pos);
    assert.ok(subRange);
    assert.deepEqual(
      subRange.hiddenRanges.map((r) => r.from),
      [p11Pos, secNoHeadPos],
    );
  } finally {
    cleanup();
  }
});

test("Slice 4: write entries, trailingLine convergence, documentReplace host bypass, aiAuthoring guard, and structureConstraint alignment", () => {
  const restore = installDom();
  const { editor, cleanup } = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_a" },
          content: [{ type: "text", text: "A" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p_b" },
          content: [{ type: "text", text: "B" }],
        },
        {
          type: "heading",
          attrs: { id: "h_end", level: 2 },
          content: [{ type: "text", text: "End" }],
        },
      ],
    },
    {
      ensureTrailingBlock: true,
      blockPermissions: {
        documentRoot: { insertChild: false },
        blocks: {
          p_a: { edit: true, delete: false, move: true },
          p_b: { edit: true, delete: false, move: true },
          h_end: "readonly",
        },
      },
    },
  );

  try {
    // 1. trailingLine does NOT auto-append empty paragraph or show widget when tail insert is forbidden
    const pAPos = findBlockPosById(editor.state, "p_a");
    editor.view.dispatch(editor.state.tr.insertText("!", pAPos + 1, pAPos + 1));
    assert.equal(editor.state.doc.childCount, 3);
    assert.equal(editor.state.doc.lastChild?.attrs.id, "h_end");
    assert.equal(
      editor.view.dom.querySelector("[data-kdoc-trailing-line]"),
      null,
    );

    // 2. moveBlockTransaction attaches BLOCK_PERMISSION_MOVE_META and works with move:true/delete:false
    const moveTr = moveBlockTransaction(
      editor.state,
      findBlockPosById(editor.state, "p_a"),
      "down",
    );
    assert.ok(moveTr);
    assert.equal(
      (moveTr.getMeta(BLOCK_PERMISSION_MOVE_META) as { kind?: string })?.kind,
      "move",
    );
    editor.view.dispatch(moveTr);
    assert.deepEqual(
      [
        editor.state.doc.child(0).attrs.id,
        editor.state.doc.child(1).attrs.id,
        editor.state.doc.child(2).attrs.id,
      ],
      ["p_b", "p_a", "h_end"],
    );

    // 3. deleteBlockTransaction / duplicateBlockTransaction / planBlockConvert / planBlockInsert blocked on readonly or forbidden slot
    assert.equal(
      deleteBlockTransaction(
        editor.state,
        findBlockPosById(editor.state, "p_a"),
      ),
      null,
    );
    assert.equal(
      duplicateBlockTransaction(
        editor.state,
        findBlockPosById(editor.state, "h_end"),
      ),
      null,
    );
    assert.equal(
      planBlockConvert(
        editor.state,
        findBlockPosById(editor.state, "h_end"),
        "paragraph",
      ),
      null,
    );
    assert.equal(
      planBlockInsert(editor.state, findBlockPosById(editor.state, "h_end"), {
        type: "paragraph",
        attrs: { id: "p_bad" },
      }),
      null,
    );

    // 4. aiAuthoring does NOT set bypass and returns false when blocked
    const aiOk = applyWholeDocumentKdocToEditor(
      editor,
      {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "p_ai",
            content: [{ type: "text", text: "ai overwrite" }],
          },
        ],
      },
      "replace",
    );
    assert.equal(aiOk, false);
    assert.equal(editor.state.doc.childCount, 3);

    // 5. documentReplace sets BLOCK_PERMISSION_BYPASS_META = "host" and replaces readonly doc
    const replaced = replaceKdocDocumentInEditor(editor, {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "section",
          id: "sec_replaced",
          content: [
            {
              type: "heading",
              id: "h_rep",
              attrs: { level: 2 },
              content: [{ type: "text", text: "Replaced" }],
            },
          ],
        },
      ],
    });
    assert.equal(replaced, true);
    assert.equal(editor.state.doc.child(0).attrs.id, "sec_replaced");

    // 6. Four-way structureConstraint alignment (menu, convert, paste, markdown paste)
    const noHeadingConstraint: KdocStructureConstraint = {
      canInsertAt({ candidateType }) {
        return candidateType !== "heading";
      },
      canConvertBlock({ targetType }) {
        return targetType !== "heading";
      },
    };
    const secInnerPos = findBlockPosById(editor.state, "h_rep");
    const filteredInsert = filterInsertItemsForPos(
      insertKinds,
      editor.state,
      secInnerPos,
      undefined,
      noHeadingConstraint,
    );
    assert.equal(
      filteredInsert.some(([kind]) => kind === "heading-1"),
      false,
    );
    const allowedConverts = allowedConvertTargetsAt(
      editor.state,
      secInnerPos,
      undefined,
      noHeadingConstraint,
    );
    assert.equal(allowedConverts.has("heading-1"), false);

    // Paste & markdown paste respect structureConstraint
    const hSlice = new Slice(
      Fragment.from(
        editor.schema.nodes.heading.create(
          { id: "h_paste", level: 2 },
          editor.schema.text("No"),
        ),
      ),
      0,
      0,
    );
    const pastePlan = planPasteSliceTransaction(
      editor.state,
      hSlice,
      () => "p_gen",
      undefined,
      noHeadingConstraint,
    );
    assert.equal(pastePlan.flattenedKinds.includes("heading"), true);
    assert.equal(pastePlan.slice.content.size, 0);

    const mdPlan = planMarkdownPasteTransaction(
      editor.state,
      "## Blocked Heading",
      (html) => new DOMParser().parseFromString(html, "text/html").body,
      () => "p_md",
      undefined,
      noHeadingConstraint,
    );
    assert.equal(mdPlan, null);
  } finally {
    cleanup();
  }
});

test("Slice 5: writable NodeViews and table/columns/numbering plugins enforce per-block edit permissions and sync on hot update", () => {
  const restore = installDom();
  const { editor, cleanup } = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "taskList",
          attrs: { id: "tl_1" },
          content: [
            {
              type: "taskItem",
              attrs: { id: "ti_ro", checked: false },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "tip_ro" },
                  content: [{ type: "text", text: "locked task" }],
                },
              ],
            },
            {
              type: "taskItem",
              attrs: { id: "ti_rw", checked: false },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "tip_rw" },
                  content: [{ type: "text", text: "open task" }],
                },
              ],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { id: "cb_ro", language: "ts" },
          content: [{ type: "text", text: "const x = 1;" }],
        },
        {
          type: "columns",
          attrs: { id: "cols_ro" },
          content: [
            {
              type: "column",
              attrs: { id: "col_1" },
              content: [{ type: "paragraph", attrs: { id: "cp_1" } }],
            },
            {
              type: "column",
              attrs: { id: "col_2" },
              content: [{ type: "paragraph", attrs: { id: "cp_2" } }],
            },
          ],
        },
        {
          type: "table",
          attrs: { id: "tbl_ro" },
          content: [
            {
              type: "tableRow",
              attrs: { id: "tr_ro" },
              content: [
                {
                  type: "tableCell",
                  attrs: { id: "tc_ro" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "tp_ro" },
                      content: [{ type: "text", text: "cell" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "heading",
          attrs: { id: "h_num_ro", level: 2, numbering: true },
          content: [{ type: "text", text: "Num" }],
        },
        {
          type: "orderedList",
          attrs: { id: "ol_num_ro", start: 1 },
          content: [
            {
              type: "listItem",
              attrs: { id: "li_ro" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "lip_ro" },
                  content: [{ type: "text", text: "one" }],
                },
              ],
            },
          ],
        },
        {
          type: "mathBlock",
          attrs: { id: "mb_ro", latex: "E=mc^2" },
        },
        {
          type: "mermaidBlock",
          attrs: { id: "mm_ro", code: "graph TD; A-->B;" },
        },
      ],
    },
    {
      blockPermissions: {
        blocks: {
          ti_ro: "readonly",
          ti_rw: "editable",
          cb_ro: "readonly",
          cols_ro: "readonly",
          tbl_ro: "readonly",
          h_num_ro: "readonly",
          ol_num_ro: "readonly",
          mb_ro: "readonly",
          mm_ro: "readonly",
        },
      },
    },
  );

  try {
    // 1. taskItem readonly checkbox is disabled; editable checkbox stays enabled
    const tiRoDom = editor.view.nodeDOM(
      findBlockPosById(editor.state, "ti_ro"),
    ) as HTMLElement;
    const tiRwDom = editor.view.nodeDOM(
      findBlockPosById(editor.state, "ti_rw"),
    ) as HTMLElement;
    const cbRoInput = tiRoDom.querySelector(
      "input[type='checkbox']",
    ) as HTMLInputElement;
    const cbRwInput = tiRwDom.querySelector(
      "input[type='checkbox']",
    ) as HTMLInputElement;
    assert.equal(cbRoInput.disabled, true);
    assert.equal(cbRwInput.disabled, false);

    // 2. codeBlock readonly hides resize handle and renders readonly title/lang spans
    const codeDom = editor.view.nodeDOM(
      findBlockPosById(editor.state, "cb_ro"),
    ) as HTMLElement;
    const resizeHandle = codeDom.querySelector(
      ".kdoc-code-resize-handle",
    ) as HTMLElement | null;
    if (resizeHandle) assert.equal(resizeHandle.hidden, true);
    assert.equal(codeDom.querySelector("[data-code-title-input]"), null);

    // 3. columns readonly drops data-columns-editable
    const colsDom = editor.view.nodeDOM(
      findBlockPosById(editor.state, "cols_ro"),
    ) as HTMLElement;
    assert.equal(colsDom.hasAttribute("data-columns-editable"), false);

    // 4. tableCommands & columnsCommands refuse mutations in readonly containers
    const cp1Pos = findBlockPosById(editor.state, "cp_1");
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, cp1Pos + 1),
      ),
    );
    assert.equal(insertColumnAfter(editor.view), false);
    assert.equal(deleteCurrentColumn(editor.view), false);
    assert.equal(setColumnsGap(editor.view, 24), false);

    const tpPos = findBlockPosById(editor.state, "tp_ro");
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, tpPos + 1),
      ),
    );
    assert.equal(insertTableRowBelow(editor), false);
    assert.equal(removeTable(editor), false);

    // 5. headingNumbering & listNumbering marker buttons are disabled on readonly blocks
    const hDom = editor.view.nodeDOM(
      findBlockPosById(editor.state, "h_num_ro"),
    ) as HTMLElement;
    const hBtn = hDom.querySelector(
      ".kdoc-heading-number-btn",
    ) as HTMLButtonElement | null;
    if (hBtn) assert.equal(hBtn.disabled, true);

    const liDom = editor.view.nodeDOM(
      findBlockPosById(editor.state, "li_ro"),
    ) as HTMLElement;
    const olBtn = liDom.querySelector(
      ".kdoc-ol-marker-btn",
    ) as HTMLButtonElement | null;
    if (olBtn) assert.equal(olBtn.disabled, true);

    // 6. Hot update flips ti_rw -> readonly and cols_ro -> editable; NodeView controls sync immediately
    setBlockPermissions(editor.view, {
      blocks: {
        ti_ro: "readonly",
        ti_rw: "readonly",
        cb_ro: "readonly",
        cols_ro: "editable",
        tbl_ro: "readonly",
        h_num_ro: "readonly",
        ol_num_ro: "readonly",
        mb_ro: "readonly",
        mm_ro: "readonly",
      },
    });
    assert.equal(cbRwInput.disabled, true);
    assert.equal(colsDom.hasAttribute("data-columns-editable"), true);
  } finally {
    cleanup();
  }
});

test("Mod-a inside an editable section that contains a readonly child narrows first selection to the editable block", () => {
  const restore = installDom();
  const { editor, cleanup } = createHeadlessEditor(
    {
      type: "doc",
      content: [
        {
          type: "section",
          attrs: { id: "sec_mixed" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_rw_mix" },
              content: [{ type: "text", text: "editable body" }],
            },
            {
              type: "callout",
              attrs: { id: "c_ro_mix", kind: "warning" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_ro_mix" },
                  content: [{ type: "text", text: "frozen clause" }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      blockPermissions: {
        blocks: {
          sec_mixed: "editable",
          c_ro_mix: "readonly",
        },
      },
    },
  );

  try {
    const pRwPos = findBlockPosById(editor.state, "p_rw_mix");
    const pRwNode = editor.state.doc.nodeAt(pRwPos)!;
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, pRwPos + 2),
      ),
    );
    editor.view.dom.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "a",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(editor.state.selection.from, pRwPos + 1);
    assert.equal(editor.state.selection.to, pRwPos + pRwNode.nodeSize - 1);
  } finally {
    cleanup();
  }
});
