import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createExternalUrlResourceAdapter,
  createHostUploadResourceAdapter,
  type KdocHtmlImportWarning,
} from "@docfabric/kdoc-renderer";
import { normalizeDiffInput } from "../dist/core/index.js";

test("normalizeDiffInput supports legacy { label, blocks } and tiptap formats", () => {
  const legacy = normalizeDiffInput({
    label: "Legacy",
    blocks: [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "A" }],
      },
    ],
  });
  assert.equal(legacy.format, "blocks");
  assert.equal(legacy.label, "Legacy");
  assert.equal(legacy.blocks.length, 1);
  assert.deepEqual(legacy.warnings, []);

  const tiptapDoc = normalizeDiffInput({
    label: "Tiptap Doc",
    format: "tiptap",
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p2" },
          content: [{ type: "text", text: "B" }],
        },
      ],
    },
  });
  assert.equal(tiptapDoc.format, "tiptap");
  assert.equal(tiptapDoc.blocks[0]?.attrs?.id, "p2");

  const tiptapArr = normalizeDiffInput({
    label: "Tiptap Array",
    format: "tiptap",
    content: [
      {
        type: "paragraph",
        attrs: { id: "p3" },
        content: [{ type: "text", text: "C" }],
      },
    ],
  });
  assert.equal(tiptapArr.blocks[0]?.attrs?.id, "p3");
});

test("normalizeDiffInput supports kdoc format including external-allowed images", () => {
  const coreDoc = normalizeDiffInput({
    label: "Core KDoc",
    format: "kdoc",
    content: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        { type: "divider", id: "d1" },
        {
          type: "image",
          id: "img1",
          attrs: { assetId: "asset-1", altText: "Asset image" },
        },
      ],
    },
  });
  assert.equal(coreDoc.format, "kdoc");
  assert.equal(coreDoc.blocks[0]?.type, "horizontalRule");
  assert.equal(coreDoc.blocks[0]?.attrs?.id, "d1");
  assert.equal(coreDoc.blocks[1]?.attrs?.assetId, "asset-1");

  const externalKdoc = normalizeDiffInput({
    label: "External KDoc",
    format: "kdoc",
    content: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "image",
          id: "img2",
          attrs: {
            src: "https://cdn.example.com/pic.png",
            altText: "External",
          },
        },
      ],
    },
  });
  assert.equal(externalKdoc.blocks.length, 1);
  assert.equal(
    externalKdoc.blocks[0]?.attrs?.src,
    "https://cdn.example.com/pic.png",
  );
});

test("normalizeDiffInput converts html via htmlToKdoc, preserves safe external images, and forwards onImportWarnings", () => {
  const captured: Array<{
    side: "left" | "right";
    warnings: readonly KdocHtmlImportWarning[];
  }> = [];

  const res = normalizeDiffInput(
    {
      label: "HTML Side",
      format: "html",
      content:
        '<h2>Overview</h2><p>Safe text <a href="javascript:alert(1)">bad</a></p><script>evil()</script><img src="https://cdn.example.com/hero.png" alt="Hero">',
    },
    {
      side: "right",
      resourceAdapter: createExternalUrlResourceAdapter(),
      onImportWarnings: (side, warnings) => captured.push({ side, warnings }),
    },
  );

  assert.equal(res.format, "html");
  assert.equal(res.label, "HTML Side");
  assert.equal(captured.length, 1);
  assert.equal(captured[0]?.side, "right");
  const codes = new Set(res.warnings.map((w) => w.code));
  assert.ok(codes.has("unsafe_element_stripped"));
  assert.ok(codes.has("unsafe_href_stripped"));
  assert.ok(
    res.blocks.some(
      (b) =>
        b.type === "image" &&
        b.attrs?.src === "https://cdn.example.com/hero.png",
    ),
  );

  // asset-only adapter drops external src without data-asset-id and records warning
  const assetOnlyRes = normalizeDiffInput(
    {
      label: "Asset Only",
      format: "html",
      content:
        '<p>Keep</p><img src="https://cdn.example.com/hero.png" alt="Drop">',
    },
    {
      side: "left",
      resourceAdapter: createHostUploadResourceAdapter({
        imageSourceMode: "asset-only",
        async upload() {
          throw new Error("unused");
        },
      }),
    },
  );
  assert.ok(
    assetOnlyRes.warnings.some((w) => w.code === "image_dropped_asset_only"),
  );
  assert.equal(
    assetOnlyRes.blocks.some((b) => b.type === "image"),
    false,
  );
});
