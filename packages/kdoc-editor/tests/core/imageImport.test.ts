import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createEditorExtensions,
  deriveImageLabel,
  editorStatePlugins,
  extractDataUriImageFile,
  getImageImportSlotPos,
  imageImportPluginKey,
  MAX_PASTE_EXTERNAL_IMAGES,
  normalizeExternalImageSrc,
  pasteHtmlIntoView,
  resolveImageInsertPos,
  sanitizeClipboardHtmlWithImages,
  toKdocInput,
  type PastedExternalImage,
} from "../../src/core/index.ts";

let win: Window;
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

before(() => {
  win = new Window({ url: "http://localhost:5173/" });
  for (const key of [
    "window",
    "document",
    "DOMParser",
    "HTMLElement",
    "Element",
    "Node",
    "Text",
    "DocumentFragment",
    "Event",
  ]) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: (win as unknown as Record<string, unknown>)[key],
    });
  }
});

after(() => {
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  win.close();
});

test("normalizeExternalImageSrc accepts http(s), protocol-relative, data:image and blob while rejecting unsafe schemes", () => {
  assert.equal(
    normalizeExternalImageSrc("//cdn.example.com/a.png?w=800"),
    "https://cdn.example.com/a.png?w=800",
  );
  assert.equal(
    normalizeExternalImageSrc("HTTPS://Example.COM/pic.jpg"),
    "https://Example.COM/pic.jpg",
  );
  assert.equal(
    normalizeExternalImageSrc(
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    )?.startsWith("data:image/png;base64,"),
    true,
  );
  assert.equal(
    normalizeExternalImageSrc("blob:https://example.com/1234-5678"),
    "blob:https://example.com/1234-5678",
  );
  assert.equal(normalizeExternalImageSrc("javascript:alert(1)"), null);
  assert.equal(normalizeExternalImageSrc("file:///etc/passwd"), null);
  assert.equal(normalizeExternalImageSrc("/relative/path.png"), null);
  assert.equal(normalizeExternalImageSrc("data:text/html,<script>"), null);
});

test("extractDataUriImageFile decodes base64 PNG and UTF-8 SVG data URIs", () => {
  const pngFile = extractDataUriImageFile(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "图表.png",
  );
  assert.ok(pngFile);
  assert.equal(pngFile.type, "image/png");
  assert.equal(pngFile.name, "图表.png");
  assert.ok(pngFile.size > 0);

  const svgFile = extractDataUriImageFile(
    "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E",
    "矢量图",
  );
  assert.ok(svgFile);
  assert.equal(svgFile.type, "image/svg+xml");
  assert.equal(svgFile.name, "矢量图.svg");

  assert.equal(extractDataUriImageFile("data:image/bmp;base64,AAAA"), null);
});

test("deriveImageLabel extracts readable filenames or falls back to alt", () => {
  assert.equal(
    deriveImageLabel("https://cdn.example.com/docs/%E6%9E%B6%E6%9E%84.png?v=1"),
    "架构.png",
  );
  assert.equal(
    deriveImageLabel("data:image/png;base64,AAAA", "内联截图"),
    "内联截图",
  );
});

test("sanitizeClipboardHtmlWithImages handles lazy data-src, protocol-relative, tracking pixels, unsafe urls, and max cap", () => {
  const manyImgs = Array.from(
    { length: MAX_PASTE_EXTERNAL_IMAGES + 3 },
    (_, i) => `<img src="https://cdn.example.com/${i}.png" alt="img-${i}">`,
  ).join("");
  const capResult = sanitizeClipboardHtmlWithImages(manyImgs, {
    allowImages: true,
  });
  assert.ok(capResult);
  assert.equal(capResult.images.length, MAX_PASTE_EXTERNAL_IMAGES);

  const html = `
    <p>第一段</p>
    <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" data-src="//cdn.example.com/lazy.webp" alt="懒加载图">
    <img src="https://tracker.example.com/pixel.gif" width="1" height="1" alt="tracker">
    <img src="javascript:alert(1)" alt="bad">
    <img src="/local-only.png" alt="relative">
    <img src="https://cdn.example.com/ok.png" alt="架构图">
  `;
  const result = sanitizeClipboardHtmlWithImages(html, { allowImages: true });
  assert.ok(result);
  assert.equal(result.images.length, 2);
  assert.equal(result.images[0]?.src, "https://cdn.example.com/lazy.webp");
  assert.equal(result.images[0]?.alt, "懒加载图");
  assert.equal(result.images[1]?.src, "https://cdn.example.com/ok.png");
  assert.equal(result.images[1]?.alt, "架构图");
});

test("pasteHtmlIntoView strips sentinels before dispatch, mounts tracked slot decorations, and preserves valid KDoc across subsequent edits", () => {
  const schema = getSchema(createEditorExtensions());
  const state = EditorState.create({
    schema,
    doc: schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "b_initial00001" },
          content: [{ type: "text", text: "开头段落" }],
        },
      ],
    }),
    plugins: editorStatePlugins(),
  });

  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView(host, { state });

  try {
    const captured: PastedExternalImage[] = [];
    const html = `
      <p>正文前段</p>
      <p><img src="https://cdn.example.com/first.png" alt="图一"></p>
      <p>中间文字 <img src="https://cdn.example.com/second.jpg" alt="图二"> 结尾</p>
    `;
    const ok = pasteHtmlIntoView(view, html, {
      onExternalImages: (items) => captured.push(...items),
    });
    assert.equal(ok, true);
    assert.equal(captured.length, 2);
    assert.equal(captured[0]?.src, "https://cdn.example.com/first.png");
    assert.equal(captured[1]?.src, "https://cdn.example.com/second.jpg");

    // 1. 文档正文与 KDoc 输出绝不含任何哨兵字符或外部图片 URL
    const textContent = view.state.doc.textContent;
    assert.equal(textContent.includes("\uE000"), false);
    assert.equal(textContent.includes("KDOC_IMG"), false);
    const kdocRes = tiptapToKdoc(toKdocInput(view.state.doc.toJSON()));
    assert.equal(kdocRes.ok, true);

    // 2. 两个槽位均在 imageImportPlugin 装饰器中且位置有序
    const pos0Before = getImageImportSlotPos(view.state, captured[0]!.slotId);
    const pos1Before = getImageImportSlotPos(view.state, captured[1]!.slotId);
    assert.ok(pos0Before !== null && pos1Before !== null);
    assert.ok(pos0Before < pos1Before);

    // 3. 在文档开头插入一段文本，槽位装饰坐标应随映射精确右移
    const newPara = schema.nodes.paragraph.create(
      { id: "b_addedtop0001" },
      schema.text("新增首段"),
    );
    view.dispatch(view.state.tr.insert(0, newPara));
    const pos0AfterEdit = getImageImportSlotPos(
      view.state,
      captured[0]!.slotId,
    );
    const pos1AfterEdit = getImageImportSlotPos(
      view.state,
      captured[1]!.slotId,
    );
    assert.equal(pos0AfterEdit, pos0Before + newPara.nodeSize);
    assert.equal(pos1AfterEdit, pos1Before + newPara.nodeSize);

    // 4. 模拟后台第二张图先下载完成并插回，第一张图的槽位不受影响且保持相对顺序
    const insertPos1 = resolveImageInsertPos(
      view.state.doc,
      schema,
      pos1AfterEdit!,
    );
    assert.ok(insertPos1 !== null);
    const tr1 = view.state.tr.insert(
      insertPos1,
      schema.nodes.image.create({ id: "b_img00000002", assetId: "ast-2" }),
    );
    tr1.setMeta(imageImportPluginKey, {
      type: "remove",
      slotId: captured[1]!.slotId,
    });
    view.dispatch(tr1);

    assert.equal(getImageImportSlotPos(view.state, captured[1]!.slotId), null);
    const pos0StillValid = getImageImportSlotPos(
      view.state,
      captured[0]!.slotId,
    );
    assert.equal(pos0StillValid, pos0AfterEdit);
  } finally {
    view.destroy();
    host.remove();
  }
});

test("handlePaste and handleDrop block all mutations when view.editable is false (preview mode)", () => {
  const schema = getSchema(createEditorExtensions());
  const state = EditorState.create({
    schema,
    doc: schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "b_readonly0001" },
          content: [{ type: "text", text: "只读原文" }],
        },
      ],
    }),
    plugins: editorStatePlugins({
      onImageFiles: () => {
        throw new Error("should not upload image files in read-only mode");
      },
      onExternalImages: () => {
        throw new Error("should not import external images in read-only mode");
      },
    }),
  });

  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView(host, {
    state,
    editable: () => false,
  });

  try {
    let pastePrevented = false;
    const pasteHandled = view.someProp("handlePaste", (fn) =>
      fn(
        view,
        {
          target: view.dom,
          preventDefault: () => {
            pastePrevented = true;
          },
          clipboardData: {
            files: [],
            getData: (type: string) =>
              type === "text/plain"
                ? "试图粘贴"
                : '<p><img src="https://cdn.example.com/a.png"></p>',
          },
        } as unknown as ClipboardEvent,
        undefined as never,
      ),
    );
    assert.equal(pasteHandled, true);
    assert.equal(pastePrevented, true);
    assert.equal(view.state.doc.textContent, "只读原文");

    let dropPrevented = false;
    const dropHandled = view.someProp("handleDrop", (fn) =>
      fn(
        view,
        {
          preventDefault: () => {
            dropPrevented = true;
          },
          dataTransfer: { files: [] },
        } as unknown as DragEvent,
        undefined as never,
        false,
      ),
    );
    assert.equal(dropHandled, true);
    assert.equal(dropPrevented, true);
    assert.equal(view.state.doc.textContent, "只读原文");
  } finally {
    view.destroy();
    host.remove();
  }
});
