import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import {
  editorExtensions,
  ImageNodeView,
  measureBlock,
} from "../../src/core/index.ts";
import { createImageDisplayRef } from "../../src/core/imageDisplay.ts";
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
  assert.equal(spec[2][0], "table");
  assert.equal(spec[2][1].class, "kdoc-table");
  assert.equal(spec[2][1]["data-block-id"], "t-wrap-1");
  assert.equal(spec[2][2][0], "tbody");
  assert.equal(spec[2][2][1], 0);
  assert.ok(DOMSerializer.fromSchema(schema), "schema serializer builds");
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
  } finally {
    (globalThis as { document?: unknown }).document = prevDocument;
  }
});
