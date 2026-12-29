import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { renderKdocHtml, type KDocNode } from "@jacktea/kdoc-renderer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);
const rendererCss = fs.readFileSync(
  req.resolve("@jacktea/kdoc-renderer/styles.css"),
  "utf8",
);
const readerCss = fs.readFileSync(
  path.resolve(__dirname, "../styles/reader.css"),
  "utf8",
);

function makeTable(idPrefix: string): KDocNode {
  return {
    type: "table",
    id: `${idPrefix}-t`,
    content: [
      {
        type: "tableRow",
        id: `${idPrefix}-r1`,
        content: [
          {
            type: "tableHeader",
            id: `${idPrefix}-h1`,
            content: [
              {
                type: "paragraph",
                id: `${idPrefix}-p1`,
                content: [{ type: "text", text: "Key" }],
              },
            ],
          },
          {
            type: "tableHeader",
            id: `${idPrefix}-h2`,
            content: [
              {
                type: "paragraph",
                id: `${idPrefix}-p2`,
                content: [{ type: "text", text: "Value" }],
              },
            ],
          },
        ],
      },
      {
        type: "tableRow",
        id: `${idPrefix}-r2`,
        content: [
          {
            type: "tableCell",
            id: `${idPrefix}-c1`,
            content: [
              {
                type: "paragraph",
                id: `${idPrefix}-p3`,
                content: [{ type: "text", text: "A" }],
              },
            ],
          },
          {
            type: "tableCell",
            id: `${idPrefix}-c2`,
            content: [
              {
                type: "paragraph",
                id: `${idPrefix}-p4`,
                content: [{ type: "text", text: "B" }],
              },
            ],
          },
        ],
      },
    ],
  };
}

test("P2-T147: site-renderer renders side-by-side tables and 3 images in columns with mobile collapse and containment CSS", () => {
  const doc: KDocNode[] = [
    {
      type: "columns",
      id: "cols-tables",
      attrs: { gap: 20 },
      content: [
        {
          type: "column",
          id: "col-t1",
          attrs: { width: 40 },
          content: [makeTable("t1")],
        },
        {
          type: "column",
          id: "col-t2",
          attrs: { width: 60 },
          content: [makeTable("t2")],
        },
      ],
    },
    {
      type: "columns",
      id: "cols-images",
      content: [
        {
          type: "column",
          id: "col-i1",
          content: [{ type: "image", id: "img-1", attrs: { assetId: "a1" } }],
        },
        {
          type: "column",
          id: "col-i2",
          content: [{ type: "image", id: "img-2", attrs: { assetId: "a2" } }],
        },
        {
          type: "column",
          id: "col-i3",
          content: [{ type: "image", id: "img-3", attrs: { assetId: "a3" } }],
        },
      ],
    },
  ];

  const html = renderKdocHtml(doc, {
    context: {
      resolveImage: (assetId) => ({
        src: `https://cdn.example.test/${assetId}.png`,
        alt: assetId,
      }),
    },
  });

  assert.match(
    html,
    /class="kdoc-columns" data-columns-count="2" data-gap="20" style="grid-template-columns: minmax\(0, 40fr\) minmax\(0, 60fr\); gap: 20px"/,
  );
  assert.match(
    html,
    /class="kdoc-columns" data-columns-count="3" style="grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\) minmax\(0, 1fr\); gap: 16px"/,
  );
  assert.equal((html.match(/class="kdoc-table-scroll"/g) ?? []).length, 2);
  assert.equal((html.match(/class="kdoc-image-img"/g) ?? []).length, 3);

  assert.match(readerCss, /\.article-container\s*\{[^}]*min-width:\s*0;/);
  assert.match(
    rendererCss,
    /@media \(max-width:\s*720px\)\s*\{[\s\S]*?\.kdoc-body \.kdoc-columns \{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*!important;/,
  );
});
