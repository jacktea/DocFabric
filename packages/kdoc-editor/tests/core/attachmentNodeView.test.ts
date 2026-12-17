import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { Schema } from "@tiptap/pm/model";
import {
  AttachmentNodeView,
  createAttachmentDisplayRef,
} from "../../src/core/index.ts";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*" },
    attachment: {
      group: "block",
      atom: true,
      attrs: { id: { default: null }, assetId: { default: "" } },
    },
    text: { group: "inline" },
  },
});

const flushAsync = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function withDom(run: () => Promise<void>) {
  const win = new Window();
  const prevDoc = globalThis.document;
  const prevEl = globalThis.HTMLElement;
  Object.assign(globalThis, {
    document: win.document,
    HTMLElement: win.HTMLElement,
  });
  return run().finally(() => {
    Object.assign(globalThis, {
      document: prevDoc,
      HTMLElement: prevEl,
    });
    win.close();
  });
}

test("AttachmentNodeView 渲染与 PDF 一致的头部标签、完整文件名与可读大小", async () => {
  await withDom(async () => {
    const ref = createAttachmentDisplayRef({
      async getAsset(assetId) {
        return {
          value: {
            assetId,
            name: "领域驱动设计参考：定义和模式总结（中文版）.pdf",
            currentVersion: 2,
          },
          etag: '"v2"',
        };
      },
      async getAssetVersion() {
        return {
          version: 2,
          mediaType: "application/pdf",
          byteSize: 1445541,
        };
      },
      async getAssetVersionContent() {
        return {
          mediaType: "application/pdf",
          byteSize: 1445541,
          content: "",
        };
      },
    });
    const node = schema.nodes.attachment.create({
      id: "att-1",
      assetId: "ast-ddd",
    });
    const view = new AttachmentNodeView(
      { node, view: { editable: true } },
      ref,
      { current: null },
    );
    await flushAsync();

    const card = view.dom.querySelector(".attachment-card");
    assert.ok(card);
    assert.equal(card.getAttribute("data-attachment-state"), "ready");
    assert.equal(card.getAttribute("data-attachment-kind"), "pdf");
    assert.equal(
      view.dom.querySelector(".kdoc-attachment-label")?.textContent,
      "附件",
    );
    assert.equal(
      view.dom.querySelector(".kdoc-attachment-name")?.textContent,
      "领域驱动设计参考：定义和模式总结（中文版）.pdf",
    );
    assert.equal(
      view.dom.querySelector(".kdoc-attachment-meta")?.textContent,
      "(application/pdf, 1.4 MB)",
    );
    assert.ok(view.dom.querySelector('[data-attachment-action="download"]'));
    assert.ok(view.dom.querySelector('[data-attachment-action="replace"]'));
    view.destroy();
  });
});
