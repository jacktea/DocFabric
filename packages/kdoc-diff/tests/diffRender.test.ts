import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createExternalUrlResourceAdapter,
  createHostUploadResourceAdapter,
  createInlineBase64ResourceAdapter,
} from "@docfabric/kdoc-renderer";
import {
  buildKdocDocumentDiff,
  collectKdocDiffAssetRefs,
  renderBlockDiffHtml,
  resolveDiffAssets,
  safeImageSrc,
  type JSONContent,
} from "../dist/core/index.js";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("diffRender renders external https URL and Base64 images directly with zero config and escapes XSS", () => {
  const left: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        {
          type: "text",
          text: "<script>alert(1)</script>",
          marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
        },
      ],
    },
    {
      type: "image",
      attrs: {
        id: "img1",
        src: "https://cdn.example.com/old.png",
        altText: "Old photo",
      },
    },
  ];
  const right: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        {
          type: "text",
          text: "Safe text",
          marks: [{ type: "link", attrs: { href: "https://example.com" } }],
        },
      ],
    },
    {
      type: "image",
      attrs: {
        id: "img1",
        src: TINY_PNG,
        altText: "Inline photo",
      },
    },
  ];

  const refs = collectKdocDiffAssetRefs(left, right);
  assert.equal(refs.imageAssetIds.length, 0);
  assert.equal(refs.imageRefs?.length, 2);

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const html = diff.blocks
    .map((b) => renderBlockDiffHtml(b, "unified"))
    .join("\n");

  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /kdoc-diff-image-pair/);
  assert.match(html, /https:\/\/cdn\.example\.com\/old\.png/);
  assert.match(html, /data:image\/png;base64,/);
});

test("diffRender respects KdocResourceAdapter decisions for external URL, Base64, and asset-only policies", async () => {
  const externalAdapter = createExternalUrlResourceAdapter({
    allowDataUrl: false,
  });
  const base64Adapter = createInlineBase64ResourceAdapter();
  const assetOnlyAdapter = createHostUploadResourceAdapter({
    imageSourceMode: "asset-only",
    async upload() {
      throw new Error("unused");
    },
  });

  const blocksLeft: JSONContent[] = [
    {
      type: "image",
      attrs: {
        id: "im1",
        src: "https://cdn.example.com/a.png",
        altText: "HTTPS",
      },
    },
  ];
  const blocksRight: JSONContent[] = [
    {
      type: "image",
      attrs: { id: "im1", src: TINY_PNG, altText: "Base64" },
    },
  ];

  const diff = buildKdocDocumentDiff(blocksLeft, blocksRight, {
    collapseUnchanged: false,
  });
  const imgBlock = diff.blocks[0]!;

  // externalAdapter (allowDataUrl: false) allows https:// on left, denies data: on right
  const extHtml = renderBlockDiffHtml(imgBlock, "unified", {
    resourceAdapter: externalAdapter,
  });
  assert.match(extHtml, /https:\/\/cdn\.example\.com\/a\.png/);
  assert.doesNotMatch(extHtml, /data:image\/png;base64,/);

  // base64Adapter allows both data:image/png and https://
  const b64Html = renderBlockDiffHtml(imgBlock, "unified", {
    resourceAdapter: base64Adapter,
  });
  assert.match(b64Html, /https:\/\/cdn\.example\.com\/a\.png/);
  assert.match(b64Html, /data:image\/png;base64,/);

  // assetOnlyAdapter denies external src images without assetId
  const resolved = await resolveDiffAssets(blocksLeft, blocksRight, {
    resourceAdapter: assetOnlyAdapter,
  });
  const assetOnlyHtml = renderBlockDiffHtml(imgBlock, "unified", {
    resolvedAssets: resolved.assets,
    resourceAdapter: assetOnlyAdapter,
  });
  assert.doesNotMatch(assetOnlyHtml, /<img\b/);
  assert.match(assetOnlyHtml, /kdoc-diff-asset-placeholder/);
  resolved.release();

  assert.equal(safeImageSrc("javascript:alert(1)"), null);
  assert.equal(safeImageSrc("data:image/svg+xml;base64,AAAA"), null);
});
