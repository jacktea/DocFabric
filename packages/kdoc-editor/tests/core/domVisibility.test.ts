import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { getSchema } from "@tiptap/core";
import {
  computeDualTrackHandlePositions,
  createTableContent,
  editorExtensions,
  isDomNodeVisibleInEditor,
} from "../../src/core/index.ts";

const schema = getSchema(editorExtensions);

test("isDomNodeVisibleInEditor filters collapsed details, inactive tabs, hidden/display:none/visibility:hidden, and zero rects", () => {
  const win = new Window({ url: "http://editor.example.test/" });
  const prevGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = win.getComputedStyle.bind(
    win,
  ) as unknown as typeof getComputedStyle;

  try {
    const editorRoot = win.document.createElement(
      "div",
    ) as unknown as HTMLElement;
    editorRoot.getBoundingClientRect = () =>
      ({
        width: 800,
        height: 600,
        top: 0,
        left: 0,
        right: 800,
        bottom: 600,
      }) as DOMRect;
    win.document.body.appendChild(editorRoot as unknown as Node);

    const mockRect = (el: HTMLElement, w: number, h: number) => {
      el.getBoundingClientRect = () =>
        ({
          width: w,
          height: h,
          top: 10,
          left: 10,
          right: 10 + w,
          bottom: 10 + h,
        }) as DOMRect;
      el.getClientRects = () =>
        (w > 0 && h > 0
          ? [el.getBoundingClientRect()]
          : []) as unknown as DOMRectList;
    };

    // 1. Collapsed details hides body & table, keeps details & summary visible
    const details = win.document.createElement(
      "details",
    ) as unknown as HTMLDetailsElement;
    mockRect(details, 600, 40);
    const summary = win.document.createElement(
      "summary",
    ) as unknown as HTMLElement;
    summary.className = "kdoc-details-summary";
    mockRect(summary, 580, 24);
    const body = win.document.createElement("div") as unknown as HTMLElement;
    body.className = "kdoc-details-body";
    mockRect(body, 580, 0);
    const table = win.document.createElement("table") as unknown as HTMLElement;
    mockRect(table, 400, 80);
    body.appendChild(table as unknown as Node);
    details.append(summary as unknown as Node, body as unknown as Node);
    editorRoot.appendChild(details as unknown as Node);

    assert.equal(isDomNodeVisibleInEditor(details, editorRoot), true);
    assert.equal(isDomNodeVisibleInEditor(summary, editorRoot), true);
    assert.equal(isDomNodeVisibleInEditor(table, editorRoot), false);

    // Direct child table without .kdoc-details-body wrapper also blocked when closed
    const directTable = win.document.createElement(
      "table",
    ) as unknown as HTMLElement;
    mockRect(directTable, 400, 80);
    details.appendChild(directTable as unknown as Node);
    assert.equal(isDomNodeVisibleInEditor(directTable, editorRoot), false);

    details.open = true;
    mockRect(body, 580, 120);
    assert.equal(isDomNodeVisibleInEditor(table, editorRoot), true);
    assert.equal(isDomNodeVisibleInEditor(directTable, editorRoot), true);

    // 2. Inactive tab (data-kdoc-tabs-active and [hidden])
    const tabs = win.document.createElement("div") as unknown as HTMLElement;
    tabs.className = "kdoc-tabs";
    tabs.setAttribute("data-kdoc-tabs-active", "0");
    mockRect(tabs, 600, 200);
    const panels = win.document.createElement("div") as unknown as HTMLElement;
    panels.className = "kdoc-tabs-panels";
    mockRect(panels, 600, 160);
    const tab0 = win.document.createElement(
      "section",
    ) as unknown as HTMLElement;
    tab0.className = "kdoc-tab";
    mockRect(tab0, 580, 140);
    const tab1 = win.document.createElement(
      "section",
    ) as unknown as HTMLElement;
    tab1.className = "kdoc-tab";
    mockRect(tab1, 580, 140);
    const p0 = win.document.createElement("p") as unknown as HTMLElement;
    mockRect(p0, 500, 24);
    const t1 = win.document.createElement("table") as unknown as HTMLElement;
    mockRect(t1, 400, 80);
    tab0.appendChild(p0 as unknown as Node);
    tab1.appendChild(t1 as unknown as Node);
    panels.append(tab0 as unknown as Node, tab1 as unknown as Node);
    tabs.appendChild(panels as unknown as Node);
    editorRoot.appendChild(tabs as unknown as Node);

    assert.equal(isDomNodeVisibleInEditor(p0, editorRoot), true);
    assert.equal(isDomNodeVisibleInEditor(t1, editorRoot), false);
    tabs.setAttribute("data-kdoc-tabs-active", "1");
    assert.equal(isDomNodeVisibleInEditor(p0, editorRoot), false);
    assert.equal(isDomNodeVisibleInEditor(t1, editorRoot), true);

    // 3. display:none / visibility:hidden / hidden / zero-size / disconnected
    const hiddenEl = win.document.createElement(
      "div",
    ) as unknown as HTMLElement;
    mockRect(hiddenEl, 100, 20);
    hiddenEl.style.display = "none";
    editorRoot.appendChild(hiddenEl as unknown as Node);
    assert.equal(isDomNodeVisibleInEditor(hiddenEl, editorRoot), false);

    hiddenEl.style.display = "block";
    hiddenEl.style.visibility = "hidden";
    assert.equal(isDomNodeVisibleInEditor(hiddenEl, editorRoot), false);

    hiddenEl.style.visibility = "visible";
    hiddenEl.setAttribute("hidden", "");
    assert.equal(isDomNodeVisibleInEditor(hiddenEl, editorRoot), false);

    hiddenEl.removeAttribute("hidden");
    mockRect(hiddenEl, 0, 0);
    assert.equal(isDomNodeVisibleInEditor(hiddenEl, editorRoot), false);

    const detached = win.document.createElement("p") as unknown as HTMLElement;
    assert.equal(isDomNodeVisibleInEditor(detached, editorRoot), false);
  } finally {
    globalThis.getComputedStyle = prevGetComputedStyle;
    win.close();
  }
});

test("computeDualTrackHandlePositions anchors table outer/nested handles at top-left outside guides and keeps col-0 inner + clear of row dots", () => {
  const outerTable = schema.nodeFromJSON(createTableContent(2, 2));
  const outerDetails = schema.nodeFromJSON({
    type: "details",
    attrs: { id: "d1", summary: "折叠" },
    content: [createTableContent(2, 2)],
  });
  const emptyPara = schema.nodeFromJSON({
    type: "paragraph",
    attrs: { id: "p_empty" },
  });

  // Top-level table without inner selection still anchors at top-left outer corner (y <= top - 10, left = table.left - 10)
  const topTableOnly = computeDualTrackHandlePositions({
    outerBox: {
      pos: 0,
      id: "t1",
      top: 120,
      left: 64,
      width: 400,
      height: 100,
      line: 18,
    },
    outerNode: outerTable,
    innerBox: null,
    innerNode: null,
  });
  assert.ok(topTableOnly.outer);
  assert.equal(topTableOnly.outer.raised, true);
  assert.ok(topTableOnly.outer.top + 24 <= 120 - 10);
  assert.equal(topTableOnly.outer.left, 54);

  // Col-0 empty paragraph inside top-level table shifts inner + left of -24px row dots (left <= tableLeft - 26)
  const col0Inner = computeDualTrackHandlePositions({
    outerBox: {
      pos: 0,
      id: "t1",
      top: 120,
      left: 64,
      width: 400,
      height: 100,
      line: 18,
    },
    outerNode: outerTable,
    innerBox: {
      pos: 5,
      id: "p_empty",
      top: 129,
      left: 77,
      width: 180,
      height: 22,
      line: 11,
      depth: 3,
      containerType: "tableCell",
      inTableCell: true,
      inFirstTableCol: true,
      tableLeft: 64,
    },
    innerNode: emptyPara,
    activeLayer: "inner",
  });
  assert.ok(col0Inner.outer);
  assert.ok(col0Inner.inner);
  assert.ok(
    col0Inner.inner.left <= 64 - 24,
    `expected col-0 inner + right edge (${col0Inner.inner.left}) left of -24px row dots (${64 - 24})`,
  );
  assert.ok(
    col0Inner.outer.top + 24 <= col0Inner.inner.top,
    "outer table handle stays strictly above col-0 inner +",
  );

  // Nested table inside details anchors its own handle at top-left outer corner of its guides
  const nestedTablePlacement = computeDualTrackHandlePositions({
    outerBox: {
      pos: 0,
      id: "d1",
      top: 40,
      left: 64,
      width: 600,
      height: 220,
      line: 20,
    },
    outerNode: outerDetails,
    innerBox: {
      pos: 1,
      id: "t_nested",
      top: 112,
      left: 100,
      width: 400,
      height: 100,
      line: 18,
      depth: 1,
      containerType: "details",
      inTableCell: false,
    },
    innerNode: outerTable,
    activeLayer: "inner",
  });
  assert.ok(nestedTablePlacement.outer);
  assert.ok(nestedTablePlacement.inner);
  assert.equal(nestedTablePlacement.inner.raised, true);
  assert.ok(nestedTablePlacement.inner.top + 24 <= 112 - 10);
  assert.equal(nestedTablePlacement.inner.left, 90);
  assert.ok(
    nestedTablePlacement.outer.top + 24 <= nestedTablePlacement.inner.top,
    "details outer summary handle stays above nested table handle",
  );

  // Non-first columns (col >= 1) anchor inner handle inside the left adjacent cell (cellLeft - 8),
  // leaving the divider (cellLeft) and column-resize-handle ([cellLeft - 4, cellLeft + 4]) untouched.
  const col1Inner = computeDualTrackHandlePositions({
    outerBox: {
      pos: 0,
      id: "t1",
      top: 120,
      left: 64,
      width: 400,
      height: 100,
      line: 18,
    },
    outerNode: outerTable,
    innerBox: {
      pos: 10,
      id: "p_col1",
      top: 129,
      left: 277,
      width: 180,
      height: 22,
      line: 11,
      depth: 3,
      containerType: "tableCell",
      inTableCell: true,
      inFirstTableCol: false,
      tableLeft: 64,
      cellLeft: 264,
    },
    innerNode: emptyPara,
    activeLayer: "inner",
  });
  assert.ok(col1Inner.outer);
  assert.ok(
    col1Inner.inner,
    "col >= 1 inside table should render inner handle in left adjacent cell",
  );
  assert.equal(col1Inner.inner.left, 256);
  assert.ok(
    col1Inner.inner.left <= 264 - 8,
    "col >= 1 inner handle right edge must stay clear of column-resize-handle and divider",
  );
});
