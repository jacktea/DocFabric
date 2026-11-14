// P2-T017 编辑器图片显示期解析的单元测试：显示版本记录（会话口径、
// assetId 绑定）、resolveImageDisplay 的状态机（pinned/latest、AltText
// 三语义、404/403/网络/非图片占位、共享 store 去重）、以及 KDoc 往返
// 与 schema 守卫（image 持久化 id/assetId/altText 与 P2-T030 显示 attrs
// width/height/align；src/version 等越界属性判错）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createImageDisplayRecord,
  createImageDisplayRef,
  imageAltSemantics,
  resolveImageDisplay,
} from "@docfabric/kdoc-editor/core";
import { createEditorExtensions, leaves } from "@docfabric/kdoc-editor/core";
import { ImageNodeView } from "@docfabric/kdoc-editor/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { assetPreviews } from "../components/assets/assetPreview.ts";
import type {
  AssetService,
  CoreAssetVersionContent,
} from "../services/assetService.ts";

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

interface FakeAsset {
  assetId: string;
  defaultAltText: string;
  currentVersion: number;
}

function serviceWith(
  asset: FakeAsset | { error: unknown },
  content: (
    assetId: string,
    version: number,
  ) => Promise<CoreAssetVersionContent>,
): { service: AssetService; contentCalls: string[] } {
  const contentCalls: string[] = [];
  const service = {
    getAsset: async (assetId: string) => {
      if ("error" in asset) throw asset.error;
      if (asset.assetId !== assetId) throw new Error("unexpected assetId");
      return { value: asset, etag: '"etag"' };
    },
    getAssetVersionContent: async (assetId: string, version: number) => {
      contentCalls.push(`${assetId}:${version}`);
      return content(assetId, version);
    },
  } as unknown as AssetService;
  return { service, contentCalls };
}

const notFound = Object.assign(new Error("missing"), { status: 404 });
const forbidden = Object.assign(new Error("denied"), { status: 403 });

test("ImageDisplay: AltText three semantics map to alt + source", () => {
  assert.deepEqual(imageAltSemantics(undefined, "默认描述"), {
    alt: "默认描述",
    source: "default",
  });
  assert.deepEqual(imageAltSemantics("", "默认描述"), {
    alt: "",
    source: "explicit-empty",
  });
  assert.deepEqual(imageAltSemantics("上下文覆写", "默认描述"), {
    alt: "上下文覆写",
    source: "override",
  });
});

test("ImageDisplay: session record pins (blockId, assetId, version) and never crosses assets", () => {
  const record = createImageDisplayRecord();
  assert.equal(record.pinnedVersion("b1", "ast-a"), undefined);
  record.pin("b1", "ast-a", 2);
  assert.equal(record.pinnedVersion("b1", "ast-a"), 2);
  // 撤销/重做把节点换回另一素材时，旧版本记录不得跨素材误用。
  assert.equal(record.pinnedVersion("b1", "ast-b"), undefined);
  // 非法版本不入记录。
  record.pin("b2", "ast-a", 0);
  record.pin("b3", "ast-a", Number.NaN);
  assert.equal(record.pinnedVersion("b2", "ast-a"), undefined);
  assert.equal(record.pinnedVersion("b3", "ast-a"), undefined);
  // 覆盖更换素材后的新版本。
  record.pin("b1", "ast-b", 7);
  assert.equal(record.pinnedVersion("b1", "ast-b"), 7);
  assert.equal(record.pinnedVersion("b1", "ast-a"), undefined);
});

test("ImageDisplay: pinned version wins over asset currentVersion and renders real bytes", async () => {
  assetPreviews.reset();
  const { service, contentCalls } = serviceWith(
    { assetId: "ast-a", defaultAltText: "默认", currentVersion: 5 },
    async (assetId, version) => ({
      assetId,
      version,
      mediaType: "image/png",
      byteSize: 68,
      sha256: "x",
      createdAt: "2026-10-23T00:00:00Z",
      content: PNG_1X1,
    }),
  );
  const ref = createImageDisplayRef(service);
  ref.current.record.pin("b1", "ast-a", 2);
  const state = await resolveImageDisplay(
    ref.current,
    "ast-a",
    undefined,
    "b1",
  );
  assert.equal(state.kind, "image");
  if (state.kind !== "image") return;
  assert.equal(state.version, 2);
  assert.equal(state.pinned, true);
  assert.ok(state.url.startsWith("blob:"));
  assert.deepEqual(imageAltSemantics(undefined, "默认"), {
    alt: state.alt,
    source: state.altSource,
  });
  assert.equal(state.alt, "默认");
  assert.deepEqual(contentCalls, ["ast-a:2"]);
  assetPreviews.release("ast-a:2");
  assetPreviews.reset();
});

test("ImageDisplay: without a session record the caliber falls back to the asset latest version", async () => {
  assetPreviews.reset();
  const { service, contentCalls } = serviceWith(
    { assetId: "ast-a", defaultAltText: "默认", currentVersion: 5 },
    async (assetId, version) => ({
      assetId,
      version,
      mediaType: "image/png",
      byteSize: 68,
      sha256: "x",
      createdAt: "2026-10-23T00:00:00Z",
      content: PNG_1X1,
    }),
  );
  const ref = createImageDisplayRef(service);
  const state = await resolveImageDisplay(ref.current, "ast-a", "覆写", "b1");
  assert.equal(state.kind, "image");
  if (state.kind !== "image") return;
  assert.equal(state.version, 5);
  assert.equal(state.pinned, false);
  assert.equal(state.alt, "覆写");
  assert.equal(state.altSource, "override");
  assert.deepEqual(contentCalls, ["ast-a:5"]);
  assetPreviews.release("ast-a:5");
  assetPreviews.reset();
});

test("ImageDisplay: explicit empty AltText stays decorative on the img alt", async () => {
  assetPreviews.reset();
  const { service } = serviceWith(
    { assetId: "ast-a", defaultAltText: "默认", currentVersion: 1 },
    async (assetId, version) => ({
      assetId,
      version,
      mediaType: "image/png",
      byteSize: 68,
      sha256: "x",
      createdAt: "2026-10-23T00:00:00Z",
      content: PNG_1X1,
    }),
  );
  const ref = createImageDisplayRef(service);
  const state = await resolveImageDisplay(ref.current, "ast-a", "", "b1");
  assert.equal(state.kind, "image");
  if (state.kind !== "image") return;
  assert.equal(state.alt, "");
  assert.equal(state.altSource, "explicit-empty");
  assetPreviews.release("ast-a:1");
  assetPreviews.reset();
});

test("ImageDisplay: unreachable assets resolve to honest placeholders, never images", async () => {
  assetPreviews.reset();
  const png = async (assetId: string, version: number) => ({
    assetId,
    version,
    mediaType: "image/png",
    byteSize: 68,
    sha256: "x",
    createdAt: "2026-10-23T00:00:00Z",
    content: PNG_1X1,
  });

  const missing = createImageDisplayRef(
    serviceWith({ error: notFound }, png).service,
  ).current;
  const missingState = await resolveImageDisplay(
    missing,
    "ast-x",
    undefined,
    "b1",
  );
  assert.equal(missingState.kind, "placeholder");
  assert.equal(
    missingState.kind === "placeholder" && missingState.reason,
    "unavailable",
  );

  const deniedMeta = createImageDisplayRef(
    serviceWith({ error: forbidden }, png).service,
  ).current;
  const deniedMetaState = await resolveImageDisplay(
    deniedMeta,
    "ast-x",
    undefined,
    "b1",
  );
  assert.equal(
    deniedMetaState.kind === "placeholder" && deniedMetaState.reason,
    "denied",
  );

  const deniedContent = createImageDisplayRef(
    serviceWith(
      { assetId: "ast-a", defaultAltText: "d", currentVersion: 1 },
      async () => {
        throw forbidden;
      },
    ).service,
  ).current;
  const deniedContentState = await resolveImageDisplay(
    deniedContent,
    "ast-a",
    undefined,
    "b1",
  );
  assert.equal(
    deniedContentState.kind === "placeholder" && deniedContentState.reason,
    "denied",
  );

  const missingContent = createImageDisplayRef(
    serviceWith(
      { assetId: "ast-a", defaultAltText: "d", currentVersion: 1 },
      async () => {
        throw notFound;
      },
    ).service,
  ).current;
  const missingContentState = await resolveImageDisplay(
    missingContent,
    "ast-a",
    undefined,
    "b1",
  );
  assert.equal(
    missingContentState.kind === "placeholder" && missingContentState.reason,
    "unavailable",
  );

  const offline = createImageDisplayRef(
    serviceWith(
      { assetId: "ast-a", defaultAltText: "d", currentVersion: 1 },
      async () => {
        throw new TypeError("fetch failed");
      },
    ).service,
  ).current;
  const offlineState = await resolveImageDisplay(
    offline,
    "ast-a",
    undefined,
    "b1",
  );
  assert.equal(
    offlineState.kind === "placeholder" && offlineState.reason,
    "failed",
  );

  const pdf = createImageDisplayRef(
    serviceWith(
      { assetId: "ast-a", defaultAltText: "d", currentVersion: 1 },
      async (assetId, version) => ({
        assetId,
        version,
        mediaType: "application/pdf",
        byteSize: 12,
        sha256: "x",
        createdAt: "2026-10-23T00:00:00Z",
        content: "JVBERi0xLjQK",
      }),
    ).service,
  ).current;
  const pdfState = await resolveImageDisplay(pdf, "ast-a", "x", "b1");
  assert.equal(pdfState.kind, "placeholder");
  assert.equal(pdfState.kind === "placeholder" && pdfState.reason, "non-image");
  assetPreviews.reset();
});

test("ImageDisplay: concurrent/duplicate reads of one immutable version hit the content endpoint once", async () => {
  assetPreviews.reset();
  const { service, contentCalls } = serviceWith(
    { assetId: "ast-a", defaultAltText: "d", currentVersion: 3 },
    async (assetId, version) => ({
      assetId,
      version,
      mediaType: "image/png",
      byteSize: 68,
      sha256: "x",
      createdAt: "2026-10-23T00:00:00Z",
      content: PNG_1X1,
    }),
  );
  const ref = createImageDisplayRef(service);
  const [a, b] = await Promise.all([
    resolveImageDisplay(ref.current, "ast-a", undefined, "b1"),
    resolveImageDisplay(ref.current, "ast-a", undefined, "b2"),
  ]);
  assert.equal(a.kind, "image");
  assert.equal(b.kind, "image");
  assert.deepEqual(contentCalls, ["ast-a:3"]);
  assetPreviews.release("ast-a:3");
  assetPreviews.release("ast-a:3");
  assetPreviews.reset();
});

test("ImageDisplay: editor schema keeps image attributes exactly id/assetId/altText + display attrs and only image gets a NodeView", () => {
  assert.deepEqual(leaves.image, [
    "assetId",
    "altText",
    "width",
    "height",
    "align",
  ]);
  type LeafConfig = {
    addAttributes?: () => Record<string, unknown>;
    addNodeView?: unknown;
  };
  const withoutRef = createEditorExtensions();
  const plainImage = withoutRef.find((e) => e.name === "image");
  assert.ok(plainImage);
  const plainConfig = plainImage.config as unknown as LeafConfig;
  assert.deepEqual(Object.keys(plainConfig.addAttributes?.() ?? {}), [
    "id",
    "assetId",
    "altText",
    "width",
    "height",
    "align",
  ]);
  assert.equal(plainConfig.addNodeView, undefined);

  const ref = createImageDisplayRef({} as AssetService);
  const withRef = createEditorExtensions({ imageDisplay: ref });
  const image = withRef.find((e) => e.name === "image");
  assert.equal(
    typeof (image?.config as unknown as LeafConfig).addNodeView,
    "function",
  );
  for (const other of [
    "attachment",
    "snippetRef",
    "documentRef",
    "apiRef",
    "embed",
  ]) {
    const ext = withRef.find((e) => e.name === other);
    assert.equal(
      (ext?.config as unknown as LeafConfig).addNodeView,
      undefined,
      other,
    );
  }
});

test("ImageDisplay: KDoc round trip keeps only assetId/altText and rejects src/version persistence", () => {
  const kdoc = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "p1",
        content: [{ type: "text", text: "前文" }],
      },
      {
        type: "image",
        id: "img1",
        attrs: { assetId: "ast-arch-diagram", altText: "覆写描述" },
      },
    ],
  };
  const toTiptap = kdocToTiptap(kdoc);
  assert.ok(toTiptap.ok);
  if (!toTiptap.ok) return;
  const imageNode = (toTiptap.value.content ?? []).find(
    (n) => n.type === "image",
  );
  assert.ok(imageNode);
  assert.deepEqual(imageNode.attrs, {
    assetId: "ast-arch-diagram",
    altText: "覆写描述",
    id: "img1",
  });
  const back = tiptapToKdoc(toTiptap.value);
  assert.ok(back.ok);
  if (!back.ok) return;
  const backImage = (back.value.content ?? []).find(
    (n) => n.type === "image",
  ) as {
    type: string;
    id?: string;
    attrs?: Record<string, unknown>;
  };
  assert.deepEqual(
    { type: backImage.type, id: backImage.id, attrs: backImage.attrs },
    {
      type: "image",
      id: "img1",
      attrs: { assetId: "ast-arch-diagram", altText: "覆写描述" },
    },
  );
  assert.equal("src" in backImage, false);

  // 显示口径若被误写进节点 attrs（version/src），KDoc schema 判错——
  // 这正是版本记录必须留在会话内 Map 的原因。
  const polluted = tiptapToKdoc({
    type: "doc",
    content: [
      {
        type: "image",
        attrs: { id: "img1", assetId: "ast-a", altText: "x", version: 2 },
      },
    ],
  });
  assert.equal(polluted.ok, false);
  if (polluted.ok) return;
  assert(polluted.issues.length > 0);
  const withSrc = tiptapToKdoc({
    type: "doc",
    content: [
      {
        type: "image",
        attrs: { id: "img1", assetId: "ast-a", src: "blob:leak" },
      },
    ],
  });
  assert.equal(withSrc.ok, false);
});

test("ImageDisplay: ImageNodeView.update preserves rendered image DOM on altText or id changes", async () => {
  const originalDoc = (globalThis as any).document;
  try {
    const createMockEl = (tag: string) => {
      const children: any[] = [];
      const attrs = new Map<string, string>();
      const el: any = {
        tagName: tag.toUpperCase(),
        children,
        style: {},
        classList: { add() {}, remove() {}, contains: () => false },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k);
        },
        append(...nodes: any[]) {
          children.push(...nodes);
        },
        prepend(...nodes: any[]) {
          children.unshift(...nodes);
        },
        querySelector(sel: string) {
          const findIn = (node: any): any => {
            if (sel.includes("img") && node.tagName === "IMG") return node;
            if (
              sel.includes("image-figure") &&
              node.className === "image-figure"
            )
              return node;
            if (
              sel.includes("image-wrapper") &&
              node.className === "image-wrapper"
            )
              return node;
            if (
              sel.includes("image-block-placeholder") &&
              node.className === "image-block-placeholder"
            )
              return node;
            for (const child of node.children ?? []) {
              const res = findIn(child);
              if (res) return res;
            }
            return null;
          };
          return findIn(el);
        },
        querySelectorAll(sel: string) {
          const results: any[] = [];
          const collect = (node: any) => {
            if (
              sel.includes("image-resize-handle") &&
              node.className?.includes("image-resize-handle")
            )
              results.push(node);
            for (const child of node.children ?? []) collect(child);
          };
          collect(el);
          return results;
        },
        contains(node: any) {
          const check = (parent: any): boolean => {
            if (parent === node) return true;
            return (parent.children ?? []).some(check);
          };
          return check(el);
        },
        remove() {},
        addEventListener() {},
      };
      return el;
    };

    (globalThis as any).document = {
      createElement: createMockEl,
    };

    const dummyAssetService = {
      getAsset: async (id: string) => ({
        ok: true as const,
        value: { id, defaultAltText: "default", currentVersion: 1 },
        status: 200,
      }),
      getAssetVersionContent: async () => ({
        mediaType: "image/png",
        content: PNG_1X1,
      }),
    } as unknown as AssetService;

    const displayRef = createImageDisplayRef(dummyAssetService);
    const initialNode = {
      type: { name: "image" },
      attrs: { id: "blk-1", assetId: "ast-1", altText: "old" },
    } as unknown as ProseMirrorNode;

    const nodeView = new ImageNodeView(
      {
        node: initialNode,
        view: { editable: true },
      },
      displayRef,
    );

    // 模拟已渲染出真实图片
    const figure = nodeView.dom.querySelector(".image-figure");
    assert.ok(figure);
    const wrapper = (globalThis as any).document.createElement("div");
    wrapper.className = "image-wrapper";
    const img = (globalThis as any).document.createElement("img");
    img.className = "image-block-img";
    img.src = "blob:test-image";
    img.alt = "old";
    wrapper.append(img);
    figure.prepend(wrapper);

    // 1. 修改 altText
    const updatedNode = {
      type: { name: "image" },
      attrs: { id: "blk-1", assetId: "ast-1", altText: "new-description" },
    } as unknown as ProseMirrorNode;
    const updateResult = nodeView.update(updatedNode);
    assert.equal(updateResult, true);

    // 验证图片元素依然完整存在且 alt 同步更新，绝未被清空
    const currentImg = nodeView.dom.querySelector("img.image-block-img") as any;
    assert.ok(currentImg);
    assert.equal(currentImg.src, "blob:test-image");
    assert.equal(currentImg.alt, "new-description");

    // 2. 修改 id（比如触发 appendTransaction 自动分配新 id），图片依然完整保留绝不清空
    const reIdNode = {
      type: { name: "image" },
      attrs: { id: "blk-new-2", assetId: "ast-1", altText: "new-description" },
    } as unknown as ProseMirrorNode;
    nodeView.update(reIdNode);
    assert.ok(nodeView.dom.querySelector("img.image-block-img"));

    // 3. stopEvent 拦截 input/caption 键盘输入，避免 ProseMirror 将图片选区替换删除
    const fakeInput = (globalThis as any).document.createElement("input");
    fakeInput.className = "image-caption-input";
    assert.equal(nodeView.stopEvent({ target: fakeInput } as any), true);

    // 4. selectNode 在 imgWrapper 就绪前绝不往 this.dom 挂载 handles
    (nodeView as any).imgWrapper = null;
    nodeView.selectNode();
    assert.equal(
      nodeView.dom.querySelectorAll(".image-resize-handle").length,
      0,
    );

    nodeView.destroy();
    await new Promise((r) => setTimeout(r, 20));
  } finally {
    (globalThis as any).document = originalDoc;
  }
});

test("ImageDisplay: SVG without explicit width/height falls back to half width instead of 0px point", async () => {
  const originalDoc = (globalThis as any).document;
  try {
    const createMockEl = (tag: string) => {
      const children: any[] = [];
      const attrs = new Map<string, string>();
      const el: any = {
        tagName: tag.toUpperCase(),
        children,
        style: {},
        clientWidth: tag.toLowerCase() === "div" ? 800 : 0,
        complete: true,
        naturalWidth: 0,
        naturalHeight: 0,
        getBoundingClientRect: () => ({ width: 0, height: 0 }),
        classList: { add() {}, remove() {}, contains: () => false },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k);
        },
        append(...nodes: any[]) {
          children.push(...nodes);
        },
        prepend(...nodes: any[]) {
          children.unshift(...nodes);
        },
        querySelector(sel: string) {
          const findIn = (node: any): any => {
            if (sel.includes("img") && node.tagName === "IMG") return node;
            if (
              sel.includes("image-figure") &&
              node.className === "image-figure"
            )
              return node;
            if (
              sel.includes("image-wrapper") &&
              node.className === "image-wrapper"
            )
              return node;
            if (
              sel.includes("image-block-placeholder") &&
              node.className === "image-block-placeholder"
            )
              return node;
            for (const child of node.children ?? []) {
              const res = findIn(child);
              if (res) return res;
            }
            return null;
          };
          return findIn(el);
        },
        querySelectorAll() {
          return [];
        },
        contains(node: any) {
          const check = (parent: any): boolean => {
            if (parent === node) return true;
            return (parent.children ?? []).some(check);
          };
          return check(el);
        },
        remove() {},
        addEventListener() {},
      };
      return el;
    };
    (globalThis as any).document = { createElement: createMockEl };

    const svgBytes = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10"/></svg>',
    ).toString("base64");
    const svgService = {
      getAsset: async (id: string) => ({
        ok: true as const,
        value: { id, defaultAltText: "svg diagram", currentVersion: 1 },
        status: 200,
      }),
      getAssetVersionContent: async () => ({
        mediaType: "image/svg+xml",
        content: svgBytes,
      }),
    } as unknown as AssetService;

    const displayRef = createImageDisplayRef(svgService);
    const nodeView = new ImageNodeView(
      {
        node: {
          type: { name: "image" },
          attrs: { id: "blk-svg", assetId: "ast-svg" },
        } as unknown as ProseMirrorNode,
        view: { editable: true },
      },
      displayRef,
    );

    await new Promise((r) => setTimeout(r, 30));
    const renderedImg = nodeView.dom.querySelector(
      "img.image-block-img",
    ) as any;
    assert.ok(renderedImg);
    assert.equal(renderedImg.style.width, "400px");
    assert.equal(renderedImg.style.height, "auto");

    nodeView.destroy();
  } finally {
    assetPreviews.release("ast-svg:1");
    assetPreviews.reset();
    (globalThis as any).document = originalDoc;
  }
});
