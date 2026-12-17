import fs from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import {
  buildHandleDecorations,
  createTableContent,
  editorExtensions,
  ImageNodeView,
  measureBlock,
} from "../../src/core/index.ts";
import { assetPreviews } from "../../src/core/assetPreviewStore.ts";
import { createImageDisplayRef } from "../../src/core/imageDisplay.ts";
import {
  clearColumnHighlight,
  setColumnHighlight,
} from "../../src/core/tableColumnResize.ts";
import type { AssetService } from "../../src/core/assetTypes.ts";

const schema = getSchema(editorExtensions);

test("table renderHTML wraps kdoc-table inside .kdoc-table-scroll and tbody", () => {
  const table = schema.nodes.table.create({ id: "t-wrap-1" }, [
    schema.nodes.tableRow.create(null, [
      schema.nodes.tableCell.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("cell")]),
      ]),
    ]),
  ]);

  const toDOM = schema.nodes.table.spec.toDOM;
  assert.ok(toDOM, "table node spec must declare toDOM");
  const spec = toDOM(table) as unknown as [
    string,
    Record<string, unknown>,
    [string, Record<string, unknown>, [string, number]],
  ];

  assert.equal(spec[0], "div");
  assert.equal(spec[1].class, "kdoc-table-scroll");
  // P2-T137：编辑态 `.kdoc-table-scroll` 始终带 tabindex="0"，保证窄屏
  // 横向滚动区域可键盘聚焦（axe scrollable-region-focusable）；焦点蓝框由
  // styles.css 在 contenteditable 内显式关闭。
  assert.equal(spec[1].tabindex, "0");
  assert.equal(spec[2][0], "table");
  assert.equal(spec[2][1].class, "kdoc-table");
  assert.equal(spec[2][1]["data-block-id"], "t-wrap-1");
  assert.equal(spec[2][2][0], "tbody");
  assert.equal(spec[2][2][1], 0);
  assert.ok(DOMSerializer.fromSchema(schema), "schema serializer builds");
});

test("createTableContent renders sized table width (200px) matching 100px per column", () => {
  const table = schema.nodeFromJSON(createTableContent(2, 2));
  const toDOM = schema.nodes.table.spec.toDOM;
  assert.ok(toDOM);
  const spec = toDOM(table) as unknown as [
    string,
    Record<string, unknown>,
    [string, Record<string, unknown>, [string, number]],
  ];
  assert.equal(spec[2][1]["data-table-sized"], "true");
  assert.equal(spec[2][1].style, "width: 200px");
});

test("measureBlock resolves first td/th inside .kdoc-table-scroll wrapper", () => {
  interface MockEl {
    tagName: string;
    className: string;
    isConnected: boolean;
    firstCell: MockEl | null;
    matches: (sel: string) => boolean;
    querySelector: (sel: string) => MockEl | null;
    getBoundingClientRect: () => {
      top: number;
      left: number;
      width: number;
      height: number;
    };
  }

  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const prevGetComputedStyle = (globalThis as { getComputedStyle?: unknown })
    .getComputedStyle;

  class MockHTMLElement {}
  (globalThis as { HTMLElement: unknown }).HTMLElement = MockHTMLElement;
  (globalThis as { getComputedStyle: unknown }).getComputedStyle = (
    el: MockEl,
  ) =>
    el.tagName === "TD"
      ? {
          lineHeight: "24",
          paddingTop: "8",
          borderTopWidth: "0",
        }
      : {
          lineHeight: "28",
          paddingTop: "0",
          borderTopWidth: "0",
        };

  try {
    const td = Object.assign(new MockHTMLElement(), {
      tagName: "TD",
      className: "kdoc-td",
      isConnected: true,
      firstCell: null,
      matches: (sel: string) => sel.includes("td"),
      querySelector: () => null,
      getBoundingClientRect: () => ({
        top: 120,
        left: 40,
        width: 200,
        height: 40,
      }),
    }) as MockEl;

    const scrollWrapper = Object.assign(new MockHTMLElement(), {
      tagName: "DIV",
      className: "kdoc-table-scroll",
      isConnected: true,
      firstCell: td,
      matches: (sel: string) =>
        sel.split(",").some((s) => s.trim() === ".kdoc-table-scroll"),
      querySelector: (sel: string) => (sel.includes("td") ? td : null),
      getBoundingClientRect: () => ({
        top: 120,
        left: 40,
        width: 480,
        height: 100,
      }),
    }) as MockEl;

    const pageEl = Object.assign(new MockHTMLElement(), {
      tagName: "DIV",
      className: "editor-body",
      isConnected: true,
      firstCell: null,
      matches: () => false,
      querySelector: () => null,
      getBoundingClientRect: () => ({
        top: 20,
        left: 10,
        width: 800,
        height: 1000,
      }),
    }) as MockEl;

    const fakeEditor = {
      state: {
        doc: {
          nodeAt: () => ({ attrs: { id: "t-wrap-1" } }),
        },
      },
      view: {
        dom: { isConnected: true },
        nodeDOM: () => scrollWrapper,
      },
    };

    const measured = measureBlock(
      fakeEditor as unknown as Parameters<typeof measureBlock>[0],
      pageEl as unknown as HTMLElement,
      0,
    );
    assert.ok(measured);
    // first line center = td inset (8) + lineHeight/2 (12) = 20
    assert.equal(measured.line, 20);
    assert.equal(measured.top, 100);
    assert.equal(measured.height, 100);
  } finally {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHTMLElement;
    (globalThis as { getComputedStyle?: unknown }).getComputedStyle =
      prevGetComputedStyle;
  }
});

test("measureBlock places image handle comfortably below top border even with line-height: 0", () => {
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const prevGetComputedStyle = (globalThis as { getComputedStyle?: unknown })
    .getComputedStyle;

  class MockHTMLElement {}
  (globalThis as { HTMLElement: unknown }).HTMLElement = MockHTMLElement;
  (globalThis as { getComputedStyle: unknown }).getComputedStyle = () => ({
    fontSize: "16",
    lineHeight: "0px",
    paddingTop: "0",
    borderTopWidth: "0",
  });

  try {
    const makeImageDom = (height: number) =>
      Object.assign(new MockHTMLElement(), {
        tagName: "DIV",
        className: "reference-block image-block kdoc-image",
        isConnected: true,
        classList: { contains: (cls: string) => cls === "kdoc-image" },
        matches: () => false,
        querySelector: () => null,
        getBoundingClientRect: () => ({
          top: 120,
          left: 40,
          width: 480,
          height,
        }),
      });

    const pageEl = Object.assign(new MockHTMLElement(), {
      tagName: "DIV",
      isConnected: true,
      getBoundingClientRect: () => ({
        top: 20,
        left: 10,
        width: 800,
        height: 1000,
      }),
    });

    const fakeEditorFor = (height: number) => ({
      state: {
        doc: {
          nodeAt: () => ({ type: { name: "image" }, attrs: { id: "img-1" } }),
        },
      },
      view: {
        dom: { isConnected: true },
        nodeDOM: () => makeImageDom(height),
      },
    });

    const tall = measureBlock(
      fakeEditorFor(200) as unknown as Parameters<typeof measureBlock>[0],
      pageEl as unknown as HTMLElement,
      0,
    );
    assert.ok(tall);
    // 手柄高 24，center=22 时手柄 top 位于图片顶边下方 10px，不再骑在顶边框上
    assert.equal(tall.line, 22);

    const short = measureBlock(
      fakeEditorFor(20) as unknown as Parameters<typeof measureBlock>[0],
      pageEl as unknown as HTMLElement,
      0,
    );
    assert.ok(short);
    assert.equal(short.line, 10);
  } finally {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHTMLElement;
    (globalThis as { getComputedStyle?: unknown }).getComputedStyle =
      prevGetComputedStyle;
  }
});

test("ImageNodeView leaves .image-block-caption empty when unselected without altText", async () => {
  const prevDocument = (globalThis as { document?: unknown }).document;

  interface NodeStub {
    tagName: string;
    className: string;
    children: NodeStub[];
    _text: string;
    attrs: Record<string, string>;
    listeners: Record<string, Array<() => void>>;
    classList: {
      add: (c: string) => void;
      remove: (c: string) => void;
      contains: (c: string) => boolean;
    };
    setAttribute: (k: string, v: string) => void;
    addEventListener: (ev: string, cb: () => void) => void;
    append: (...nodes: NodeStub[]) => void;
    prepend: (...nodes: NodeStub[]) => void;
    contains: (target: NodeStub) => boolean;
    remove: () => void;
    querySelector: (sel: string) => NodeStub | null;
    get textContent(): string;
    set textContent(val: string);
  }

  const makeEl = (tag: string): NodeStub => {
    const classes = new Set<string>();
    const el: NodeStub = {
      tagName: tag.toUpperCase(),
      get className() {
        return [...classes].join(" ");
      },
      set className(val: string) {
        classes.clear();
        for (const c of val.split(/\s+/).filter(Boolean)) classes.add(c);
      },
      children: [],
      _text: "",
      attrs: {},
      style: {} as Record<string, string>,
      listeners: {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => {
        el.attrs[k] = v;
      },
      addEventListener: (ev, cb) => {
        (el.listeners[ev] ??= []).push(cb);
      },
      append: (...nodes) => {
        el.children.push(...nodes);
      },
      prepend: (...nodes) => {
        el.children.unshift(...nodes);
      },
      contains: (target) =>
        el === target || el.children.some((c) => c.contains(target)),
      remove: () => {},
      querySelector: (sel) => {
        const cls = sel.replace(/^\./, "");
        for (const child of el.children) {
          if (child.classList.contains(cls)) return child;
          const nested = child.querySelector(sel);
          if (nested) return nested;
        }
        return null;
      },
      get textContent() {
        return el._text + el.children.map((c) => c.textContent).join("");
      },
      set textContent(val: string) {
        el._text = val;
        if (val === "") el.children.length = 0;
      },
    };
    return el;
  };

  (globalThis as { document: unknown }).document = { createElement: makeEl };
  try {
    const service = {
      getAsset: async () => ({
        ok: true as const,
        value: { id: "ast-1", defaultAltText: "", currentVersion: 1 },
        status: 200,
      }),
      getAssetVersionContent: async () => ({
        mediaType: "image/png",
        content: new Uint8Array([1, 2, 3]),
      }),
    } as unknown as AssetService;

    const viewRef = createImageDisplayRef(service);
    const node = {
      type: { name: "image" },
      attrs: { id: "img-1", assetId: "ast-1" },
    };
    const nv = new ImageNodeView(
      {
        node: node as unknown as ConstructorParameters<
          typeof ImageNodeView
        >[0]["node"],
        view: { editable: true } as unknown as ConstructorParameters<
          typeof ImageNodeView
        >[0]["view"],
      },
      viewRef,
    );
    const captionEl = (nv.dom as unknown as NodeStub).querySelector(
      ".image-block-caption",
    );
    assert.ok(captionEl, "caption container must exist");
    assert.equal(captionEl.children.length, 0);
    assert.equal(captionEl.textContent, "");

    // 验证销毁后微任务清理完不会访问已恢复的全局 document
    nv.destroy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assetPreviews.reset();
  } finally {
    (globalThis as { document?: unknown }).document = prevDocument;
  }
});

test("ImageNodeView displays inherited defaultAltText in .image-block-caption when altText attr is omitted", async () => {
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevUrl = globalThis.URL;

  const makeEl = (tag: string) => {
    const classes = new Set<string>();
    const el: {
      tagName: string;
      className: string;
      children: unknown[];
      _text: string;
      attrs: Record<string, string>;
      style: Record<string, string>;
      classList: {
        add: (c: string) => void;
        remove: (c: string) => void;
        contains: (c: string) => boolean;
      };
      setAttribute: (k: string, v: string) => void;
      addEventListener: () => void;
      append: (...nodes: unknown[]) => void;
      prepend: (...nodes: unknown[]) => void;
      contains: (target: unknown) => boolean;
      remove: () => void;
      querySelector: (sel: string) => unknown;
      get textContent(): string;
      set textContent(val: string);
    } = {
      tagName: tag.toUpperCase(),
      get className() {
        return [...classes].join(" ");
      },
      set className(val: string) {
        classes.clear();
        for (const c of val.split(/\s+/).filter(Boolean)) classes.add(c);
      },
      children: [],
      _text: "",
      attrs: {},
      style: {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => {
        el.attrs[k] = v;
      },
      addEventListener: () => {},
      append: (...nodes) => {
        el.children.push(...nodes);
      },
      prepend: (...nodes) => {
        el.children.unshift(...nodes);
      },
      contains: (target) =>
        el === target ||
        el.children.some((c) => (c as typeof el).contains(target)),
      remove: () => {},
      querySelector: (sel) => {
        const cls = sel.replace(/^\./, "").replace(/^img\./, "");
        for (const child of el.children as Array<typeof el>) {
          if (child.classList.contains(cls)) return child;
          const nested = child.querySelector(sel);
          if (nested) return nested;
        }
        return null;
      },
      get textContent() {
        return (
          el._text +
          (el.children as Array<typeof el>).map((c) => c.textContent).join("")
        );
      },
      set textContent(val: string) {
        el._text = val;
        if (val === "") el.children.length = 0;
      },
    };
    return el;
  };

  (globalThis as { document: unknown }).document = { createElement: makeEl };
  if (typeof globalThis.URL?.createObjectURL !== "function") {
    globalThis.URL = {
      ...prevUrl,
      createObjectURL: () => "blob:test-default-alt",
      revokeObjectURL: () => {},
    } as unknown as typeof URL;
  }
  try {
    assetPreviews.reset();
    const service = {
      getAsset: async () => ({
        ok: true as const,
        value: {
          assetId: "ast-alt",
          defaultAltText: "AirEdge 权限架构图",
          currentVersion: 1,
        },
        status: 200,
      }),
      getAssetVersionContent: async () => ({
        assetId: "ast-alt",
        version: 1,
        mediaType: "image/png",
        byteSize: 68,
        sha256: "x",
        createdAt: "2026-10-23T00:00:00Z",
        content:
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      }),
    } as unknown as AssetService;

    const viewRef = createImageDisplayRef(service);
    const node = {
      type: { name: "image" },
      attrs: { id: "img-alt", assetId: "ast-alt" },
    };
    const nv = new ImageNodeView(
      {
        node: node as unknown as ConstructorParameters<
          typeof ImageNodeView
        >[0]["node"],
        view: { editable: true } as unknown as ConstructorParameters<
          typeof ImageNodeView
        >[0]["view"],
      },
      viewRef,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    const captionEl = (
      nv.dom as unknown as ReturnType<typeof makeEl>
    ).querySelector(".image-block-caption") as ReturnType<typeof makeEl> | null;
    assert.ok(captionEl, "caption container must exist");
    assert.equal(captionEl.textContent, "AirEdge 权限架构图");

    // 显式置空 altText=""（装饰图片）时，隐藏图注
    nv.update({
      type: { name: "image" },
      attrs: { id: "img-alt", assetId: "ast-alt", altText: "" },
    } as unknown as ConstructorParameters<typeof ImageNodeView>[0]["node"]);
    assert.equal(captionEl.textContent, "");

    nv.destroy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assetPreviews.reset();
  } finally {
    (globalThis as { document?: unknown }).document = prevDocument;
    globalThis.URL = prevUrl;
  }
});

test("table resize handles mark rightmost column and editor css zeroes last-block cell margin", () => {
  const prevDocument = (globalThis as { document?: unknown }).document;
  const created: Array<{
    className: string;
    attrs: Record<string, string>;
    setAttribute: (k: string, v: string) => void;
  }> = [];
  (globalThis as { document: unknown }).document = {
    createElement: () => {
      const el = {
        className: "",
        attrs: {} as Record<string, string>,
        setAttribute: (k: string, v: string) => {
          el.attrs[k] = v;
        },
      };
      created.push(el);
      return el;
    },
  };

  try {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.table.create({ id: "t-1" }, [
        schema.nodes.tableRow.create(null, [
          schema.nodes.tableCell.create(null, [
            schema.nodes.paragraph.create(null, [schema.text("A")]),
          ]),
          schema.nodes.tableCell.create(null, [
            schema.nodes.paragraph.create(null, [schema.text("B")]),
          ]),
        ]),
      ]),
    ]);
    const state = EditorState.create({ schema, doc });
    const decos = buildHandleDecorations(state);
    assert.equal(decos.find().length, 2);
    assert.equal(created[0].attrs["data-column"], "0");
    assert.equal(created[0].attrs["data-last-column"], undefined);
    assert.equal(created[1].attrs["data-column"], "1");
    assert.equal(created[1].attrs["data-last-column"], "true");
  } finally {
    (globalThis as { document?: unknown }).document = prevDocument;
  }

  const editorCss = fs.readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  assert.match(
    editorCss,
    /\.kdoc-body \.kdoc-td > :has\(\+ \.column-resize-handle:last-child\),\s*\n\.kdoc-body \.kdoc-th > :has\(\+ \.column-resize-handle:last-child\) \{\s*margin-bottom: 0;/,
  );
  assert.match(
    editorCss,
    /\.tiptap \.column-resize-handle\[data-last-column="true"\] \{\s*right: 0;/,
  );
  assert.match(
    editorCss,
    /\.tiptap \.column-resize-handle\[data-column-active="true"\]::after\s*\{/,
  );
  assert.match(
    editorCss,
    /\.tiptap \.column-resize-handle\[data-resizing="true"\]::after\s*\{/,
  );
});

test("setColumnHighlight highlights every cell handle in target column and excludes nested tables", () => {
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  class FakeHandle {
    attrs = new Map<string, string>();
    ownerTable: unknown;
    constructor(ownerTable: unknown, col: string) {
      this.ownerTable = ownerTable;
      this.attrs.set("data-column", col);
    }
    closest(selector: string) {
      return selector === "table" ? this.ownerTable : null;
    }
    setAttribute(name: string, value: string) {
      this.attrs.set(name, value);
    }
    removeAttribute(name: string) {
      this.attrs.delete(name);
    }
    getAttribute(name: string) {
      return this.attrs.get(name) ?? null;
    }
  }
  (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeHandle;

  try {
    const nestedTable = { tagName: "TABLE" };
    const col0Row0 = new FakeHandle(null, "0");
    const col0Row1 = new FakeHandle(null, "0");
    const col1Row0 = new FakeHandle(null, "1");
    const nestedCol0 = new FakeHandle(nestedTable, "0");
    const handles = [col0Row0, col0Row1, col1Row0, nestedCol0];

    const outerTable = {
      querySelectorAll: (selector: string) => {
        const match = /data-column="(\d+)"/.exec(selector);
        const col = match?.[1];
        return handles.filter((h) => h.getAttribute("data-column") === col);
      },
    } as unknown as HTMLTableElement;
    col0Row0.ownerTable = outerTable;
    col0Row1.ownerTable = outerTable;
    col1Row0.ownerTable = outerTable;

    // 悬停第 0 列：同列两行手柄全亮，其他列与嵌套表格手柄不变
    setColumnHighlight(outerTable, 0, false);
    assert.equal(col0Row0.getAttribute("data-column-active"), "true");
    assert.equal(col0Row1.getAttribute("data-column-active"), "true");
    assert.equal(col0Row0.getAttribute("data-resizing"), null);
    assert.equal(col1Row0.getAttribute("data-column-active"), null);
    assert.equal(nestedCol0.getAttribute("data-column-active"), null);

    // 拖拽第 0 列：保持高亮并加亮拖拽状态
    setColumnHighlight(outerTable, 0, true);
    assert.equal(col0Row0.getAttribute("data-resizing"), "true");
    assert.equal(col0Row1.getAttribute("data-resizing"), "true");

    // 切换到第 1 列时清除第 0 列旧高亮
    setColumnHighlight(outerTable, 1, false);
    assert.equal(col0Row0.getAttribute("data-column-active"), null);
    assert.equal(col0Row0.getAttribute("data-resizing"), null);
    assert.equal(col1Row0.getAttribute("data-column-active"), "true");

    clearColumnHighlight();
    assert.equal(col1Row0.getAttribute("data-column-active"), null);
  } finally {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHTMLElement;
  }
});
