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

test("diffRender renders numbered headings, columns grid with side filtering, and 3-layer cyclic lists", () => {
  const left: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "h1", level: 1, numbering: true, numberingStart: 2 },
      content: [{ type: "text", text: "Section Two" }],
    },
    {
      type: "columns",
      attrs: { id: "cols1", gap: 16 },
      content: [
        {
          type: "column",
          attrs: { id: "c1", width: 50 },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p1" },
              content: [{ type: "text", text: "Old col 1" }],
            },
          ],
        },
        {
          type: "column",
          attrs: { id: "c2", width: 50 },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p2" },
              content: [{ type: "text", text: "Col 2" }],
            },
          ],
        },
      ],
    },
    {
      type: "orderedList",
      attrs: { id: "ol-1", start: 3 },
      content: [
        {
          type: "listItem",
          attrs: { id: "li-1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "li-p1" },
              content: [{ type: "text", text: "Level 1" }],
            },
            {
              type: "orderedList",
              attrs: { id: "ol-2", start: 1 },
              content: [
                {
                  type: "listItem",
                  attrs: { id: "li-2" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "li-p2" },
                      content: [{ type: "text", text: "Level 2" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ];
  const right: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "h1", level: 1, numbering: true, numberingStart: 4 },
      content: [{ type: "text", text: "Section Two" }],
    },
    {
      type: "columns",
      attrs: { id: "cols1", gap: 24 },
      content: [
        {
          type: "column",
          attrs: { id: "c1", width: 40 },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p1" },
              content: [{ type: "text", text: "New col 1" }],
            },
          ],
        },
        {
          type: "column",
          attrs: { id: "c2", width: 30 },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p2" },
              content: [{ type: "text", text: "Col 2" }],
            },
          ],
        },
        {
          type: "column",
          attrs: { id: "c3", width: 30 },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p3" },
              content: [{ type: "text", text: "Col 3 added" }],
            },
          ],
        },
      ],
    },
    left[2]!,
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const unifiedHtml = diff.blocks
    .map((b) => renderBlockDiffHtml(b, "unified"))
    .join("\n");
  assert.match(unifiedHtml, /<span class="kdoc-heading-number">4<\/span>/);
  assert.match(unifiedHtml, /class="kdoc-columns kdoc-diff-columns"/);
  assert.match(unifiedHtml, /data-columns-count="3"/);
  assert.match(unifiedHtml, /minmax\(0, 40fr\)/);
  assert.match(unifiedHtml, /Col 3 added/);
  assert.match(
    unifiedHtml,
    /<ol class="kdoc-list kdoc-list-ordered" start="3">/,
  );

  const leftHtml = diff.blocks
    .map((b) => renderBlockDiffHtml(b, "left"))
    .join("\n");
  assert.match(leftHtml, /<span class="kdoc-heading-number">2<\/span>/);
  assert.doesNotMatch(leftHtml, /Col 3 added/);
});
