import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createExternalUrlResourceAdapter,
  createHostUploadResourceAdapter,
  createInlineBase64ResourceAdapter,
  htmlToKdoc,
  kdocToHtml,
  kdocToHtmlAsync,
  kdocToHtmlDetailedAsync,
  type KDocDocument,
} from "../src/index.ts";
import { createKDocValidator } from "../../../scripts/kdoc-validator.mjs";

const PNG_1X1_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const validator = createKDocValidator();

function assertValidCoreKdoc(doc: KDocDocument, contextLabel: string): void {
  const result = validator.validate(doc);
  assert.equal(
    result.verdict,
    "valid",
    `${contextLabel} failed KDoc Core validation: ${JSON.stringify(result.issues)}`,
  );
}

test("htmlToKdoc parses all core HTML blocks, tables, lists and inline marks into valid KDoc", () => {
  const html = `
    <!DOCTYPE html>
    <html>
      <head><title>Ignored Title</title></head>
      <body>
        <h1 style="text-align: center; margin-left: 2em">Main Title</h1>
        <p>
          <strong>Bold</strong>
          <em>Italic</em>
          <u>Underline</u>
          <s>Strike</s>
          <code>code()</code>
          <mark style="background-color: rgba(255, 0, 0, 0.5)">Highlight</mark>
          <span style="color: #123456; font-size: 18px">Styled</span>
          <a href="https://example.com/docs">Docs</a>
          <a href="mailto:hi@example.com">Mail</a>
          <a href="#b_1">Anchor</a>
          <br>Line 2
        </p>
        <div>Plain div paragraph</div>
        <ul>
          <li>Bullet A<ul><li>Nested bullet</li></ul></li>
        </ul>
        <ol start="3">
          <li>Ordered 3</li>
        </ol>
        <ul data-type="taskList">
          <li data-type="taskItem" data-checked="true"><input type="checkbox" checked>Done task</li>
          <li data-type="taskItem"><input type="checkbox">Open task</li>
        </ul>
        <blockquote><p>Quoted text</p></blockquote>
        <pre><code class="language-ts">const x = 1;\nconst y = 2;</code></pre>
        <details>
          <summary>More details</summary>
          <p>Inside details</p>
        </details>
        <hr>
        <table>
          <colgroup><col style="width: 120px"><col style="width: 240px"></colgroup>
          <thead>
            <tr>
              <th colspan="2" style="background-color: #eef2ff; text-align: center">Header Span</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td rowspan="2" style="border: 1px solid #d8dbe7">Left</td>
              <td>Top Right</td>
            </tr>
            <tr>
              <td>Bottom Right</td>
            </tr>
          </tbody>
        </table>
        <img data-asset-id="ast_known_1" alt="Known Asset" width="320" height="180" align="center">
      </body>
    </html>
  `;

  const { document, warnings } = htmlToKdoc(html);
  assert.deepEqual(warnings, []);
  assertValidCoreKdoc(document, "full-html-import");

  const types = document.content.map((n) => n.type);
  assert.deepEqual(types, [
    "heading",
    "paragraph",
    "paragraph",
    "bulletList",
    "orderedList",
    "taskList",
    "blockquote",
    "codeBlock",
    "details",
    "divider",
    "table",
    "image",
  ]);

  assert.deepEqual(document.content[0].attrs, {
    level: 1,
    align: "center",
    indent: 1,
  });
  assert.equal(document.content[4].attrs?.start, 3);
  assert.equal(document.content[5].content?.[0].attrs?.checked, true);
  assert.equal(document.content[5].content?.[1].attrs?.checked, false);
  assert.equal(document.content[7].attrs?.language, "ts");
  assert.equal(
    document.content[7].content?.[0].text,
    "const x = 1;\nconst y = 2;",
  );
  assert.equal(document.content[8].attrs?.summary, "More details");
  assert.deepEqual(document.content[10].content?.[0].content?.[0].attrs, {
    colspan: 2,
    colwidth: [120, 240],
    backgroundColor: "#eef2ff",
  });
  assert.equal(
    document.content[10].content?.[0].content?.[0].content?.[0].attrs?.align,
    "center",
  );
  assert.deepEqual(document.content[11].attrs, {
    assetId: "ast_known_1",
    altText: "Known Asset",
    width: 320,
    height: 180,
    align: "center",
  });
});

test("htmlToKdoc strips XSS, dangerous protocols, unsafe styles and produces structured warnings", () => {
  const candidates: Array<{ src: string; altText?: string; blockId: string }> =
    [];
  const xssHtml = `
    <script>alert("xss")</script>
    <style>body { display: none; }</style>
    <iframe src="https://evil.example"></iframe>
    <form><input type="text"><button>Submit</button></form>
    <svg onload="alert(1)"><circle /></svg>
    <p onclick="alert(1)" style="position: fixed; background-image: url(javascript:alert(1))">
      <span style="color: #ff0000; font-size: 200px">Safe text</span>
      <a href="javascript:alert(1)">Bad link</a>
      <a href="vbscript:msgbox(1)">Bad link 2</a>
    </p>
    <custom-widget>Kept inner text</custom-widget>
    <img src="https://cdn.example.com/ext.png" alt="External">
    <img src="javascript:alert(1)" alt="BadImg">
  `;

  const { document, warnings } = htmlToKdoc(xssHtml, {
    onExternalImageCandidate: (c) => candidates.push(c),
  });
  assertValidCoreKdoc(document, "xss-sanitized-asset-only");

  const json = JSON.stringify(document);
  assert.ok(!json.includes("alert("));
  assert.ok(!json.includes("<script"));
  assert.ok(!json.includes("javascript:"));
  assert.ok(!json.includes("vbscript:"));
  assert.ok(json.includes("Safe text"));
  assert.ok(json.includes("Bad link"));
  assert.ok(json.includes("Kept inner text"));

  const byCode = new Map(warnings.map((w) => [`${w.code}:${w.tag ?? ""}`, w]));
  assert.equal(byCode.get("unsafe_element_stripped:script")?.count, 1);
  assert.equal(byCode.get("unsafe_element_stripped:style")?.count, 1);
  assert.equal(byCode.get("unsafe_element_stripped:iframe")?.count, 1);
  assert.equal(byCode.get("unsafe_element_stripped:form")?.count, 1);
  assert.equal(byCode.get("unsafe_element_stripped:svg")?.count, 1);
  assert.equal(byCode.get("unsafe_element_stripped:p")?.count, 1);
  assert.equal(byCode.get("unsafe_href_stripped:a")?.count, 2);
  assert.equal(byCode.get("unsupported_style_dropped:p")?.count, 2);
  assert.equal(byCode.get("unsupported_style_dropped:span")?.count, 1);
  assert.equal(
    byCode.get("unsupported_element_unwrapped:custom-widget")?.count,
    1,
  );
  assert.equal(byCode.get("image_dropped_asset_only:img")?.count, 1);
  assert.equal(byCode.get("image_src_rejected:img")?.count, 1);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].src, "https://cdn.example.com/ext.png");
});

test("htmlToKdoc splits inline images inside paragraphs and respects external-allowed security policy", () => {
  const html = `
    <p>
      Before
      <img src="https://cdn.example.com/pic.png" alt="Pic" width="400">
      <img src="${PNG_1X1_DATA_URL}" alt="Inline">
      <img src="javascript:alert(1)" alt="Evil">
      <img src="data:image/svg+xml;base64,PHN2Zy8+" alt="EvilSvg">
      After
    </p>
  `;
  const { document, warnings } = htmlToKdoc(html, {
    imageSourceMode: "external-allowed",
  });

  assert.equal(document.content[0].type, "paragraph");
  assert.equal(document.content[1].type, "image");
  assert.equal(
    document.content[1].attrs?.src,
    "https://cdn.example.com/pic.png",
  );
  assert.equal(document.content[1].attrs?.width, 400);
  assert.equal(document.content[2].type, "image");
  assert.equal(document.content[2].attrs?.src, PNG_1X1_DATA_URL);
  assert.equal(document.content[3].type, "paragraph");

  const rejected = warnings.find((w) => w.code === "image_src_rejected");
  assert.equal(rejected?.count, 2);
});

test("htmlToKdoc applies P2-E28 nesting normalization (nested table, nested tabs, depth > 3)", () => {
  const nestedHtml = `
    <table>
      <tr>
        <td>
          <p>Outer Cell</p>
          <table>
            <tr><td><p>Inner Table Cell</p></td></tr>
          </table>
        </td>
      </tr>
    </table>
    <div class="kdoc-tabs" data-kdoc-tabs="">
      <div class="kdoc-tabs-panels">
        <section class="kdoc-tab" aria-label="Tab 1">
          <div class="kdoc-tabs" data-kdoc-tabs="">
            <div class="kdoc-tabs-panels">
              <section class="kdoc-tab" aria-label="Nested Tab">
                <p>Inside nested tab</p>
              </section>
            </div>
          </div>
        </section>
      </div>
    </div>
    <details>
      <summary>Level 1</summary>
      <aside class="kdoc-callout" data-kind="info">
        <div class="kdoc-callout-body">
          <blockquote>
            <details>
              <summary>Level 4 Forbidden</summary>
              <p>Flattened depth 4</p>
              <ul><li><ul><li><p>Deep list allowed</p></li></ul></li></ul>
            </details>
          </blockquote>
        </div>
      </aside>
    </details>
  `;

  const { document, warnings } = htmlToKdoc(nestedHtml);
  assertValidCoreKdoc(document, "normalized-nested-containers");

  const codes = new Set(warnings.map((w) => w.code));
  assert.ok(codes.has("nested_table_flattened"));
  assert.ok(codes.has("nested_tabs_flattened"));
  assert.ok(codes.has("max_nesting_depth_flattened"));

  const serialized = JSON.stringify(document);
  assert.ok(serialized.includes("Inner Table Cell"));
  assert.ok(serialized.includes("Nested Tab"));
  assert.ok(serialized.includes("Inside nested tab"));
  assert.ok(serialized.includes("Level 4 Forbidden"));
  assert.ok(serialized.includes("Flattened depth 4"));
  assert.ok(serialized.includes("Deep list allowed"));
});

test("htmlToKdoc never throws on empty, malformed, adversarial, or duplicate-ID inputs", () => {
  for (const input of [
    "",
    "   \n\t  ",
    "<<<unclosed<p>hello<b>world",
    `<p data-block-id="dup">A</p><p data-block-id="dup">B</p>`,
    `${"<div>".repeat(400)}deep${"</div>".repeat(400)}`,
    "plain text \0 with null byte",
  ]) {
    const res = htmlToKdoc(input, { allocateId: () => "dup" });
    assertValidCoreKdoc(
      res.document,
      `adversarial-input:${input.slice(0, 20)}`,
    );
    assert.ok(res.document.content.length >= 1);
  }
});

test("kdocToHtml -> htmlToKdoc round-trips standard rich text and external images with zero warnings", () => {
  const original: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "h-main",
        attrs: { level: 2, align: "center", indent: 1 },
        content: [{ type: "text", text: "架构总览" }],
      },
      {
        type: "paragraph",
        id: "p-intro",
        content: [
          { type: "text", text: "支持" },
          { type: "text", text: "加粗", marks: [{ type: "bold" }] },
          { type: "text", text: "、" },
          {
            type: "text",
            text: "链接",
            marks: [{ type: "link", attrs: { href: "https://example.com" } }],
          },
          { type: "text", text: "与行内公式 " },
          { type: "inlineMath", attrs: { latex: "E=mc^2" } },
        ],
      },
      {
        type: "callout",
        id: "co-1",
        attrs: { kind: "tip" },
        content: [
          {
            type: "paragraph",
            id: "co-p1",
            content: [{ type: "text", text: "提示正文" }],
          },
        ],
      },
      {
        type: "tabs",
        id: "tabs-1",
        content: [
          {
            type: "tab",
            id: "tab-a",
            attrs: { label: "方案 A" },
            content: [
              {
                type: "paragraph",
                id: "tab-a-p",
                content: [{ type: "text", text: "方案 A 内容" }],
              },
            ],
          },
          {
            type: "tab",
            id: "tab-b",
            attrs: { label: "方案 B" },
            content: [
              {
                type: "paragraph",
                id: "tab-b-p",
                content: [{ type: "text", text: "方案 B 内容" }],
              },
            ],
          },
        ],
      },
      {
        type: "steps",
        id: "steps-1",
        content: [
          {
            type: "step",
            id: "step-1",
            content: [
              {
                type: "paragraph",
                id: "step-1-p",
                content: [{ type: "text", text: "第一步" }],
              },
            ],
          },
        ],
      },
      {
        type: "codeBlock",
        id: "code-1",
        attrs: { language: "go", wrap: true },
        content: [{ type: "text", text: 'fmt.Println("ok")' }],
      },
      {
        type: "table",
        id: "tbl-1",
        attrs: {
          borderStyle: "solid",
          borderWidth: 1,
          borderColor: "#d8dbe7",
        },
        content: [
          {
            type: "tableRow",
            id: "tr-1",
            content: [
              {
                type: "tableHeader",
                id: "th-1",
                attrs: { colwidth: [160], backgroundColor: "#f1f5f9" },
                content: [
                  {
                    type: "paragraph",
                    id: "th-1-p",
                    content: [{ type: "text", text: "字段" }],
                  },
                ],
              },
              {
                type: "tableHeader",
                id: "th-2",
                attrs: { colwidth: [240] },
                content: [
                  {
                    type: "paragraph",
                    id: "th-2-p",
                    content: [{ type: "text", text: "说明" }],
                  },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            id: "tr-2",
            content: [
              {
                type: "tableCell",
                id: "td-1",
                attrs: { colwidth: [160] },
                content: [
                  {
                    type: "paragraph",
                    id: "td-1-p",
                    content: [{ type: "text", text: "kdoc" }],
                  },
                ],
              },
              {
                type: "tableCell",
                id: "td-2",
                attrs: { colwidth: [240] },
                content: [
                  {
                    type: "paragraph",
                    id: "td-2-p",
                    content: [{ type: "text", text: "权威格式" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "mathBlock",
        id: "math-1",
        attrs: { latex: "a^2 + b^2 = c^2" },
      },
      {
        type: "mermaidBlock",
        id: "mer-1",
        attrs: { code: "graph TD; A-->B;" },
      },
      { type: "divider", id: "div-1" },
    ],
  };

  const html = kdocToHtml(original);
  const roundTripped = htmlToKdoc(html);
  assert.deepEqual(roundTripped.warnings, []);
  assertValidCoreKdoc(roundTripped.document, "round-trip-core");

  const stripCellRowIds = (value: unknown): unknown =>
    JSON.parse(
      JSON.stringify(value, function (this: Record<string, unknown>, key, val) {
        if (
          key === "id" &&
          (this?.type === "tableRow" ||
            this?.type === "tableCell" ||
            this?.type === "tableHeader")
        ) {
          return undefined;
        }
        return val;
      }),
    );
  assert.deepEqual(
    stripCellRowIds(roundTripped.document),
    stripCellRowIds(original),
  );

  // External image round-trip with external URL & Base64 adapters
  const extDoc = {
    schema: "kdoc" as const,
    version: 1 as const,
    type: "document" as const,
    content: [
      {
        type: "image",
        id: "ext-img-1",
        attrs: {
          src: "https://cdn.example.com/diagram.png",
          altText: "Diagram",
          width: 480,
          height: 270,
          align: "center",
        },
      },
      {
        type: "image",
        id: "ext-img-2",
        attrs: {
          src: PNG_1X1_DATA_URL,
          altText: "Inline",
        },
      },
    ],
  };

  const urlAdapter = createExternalUrlResourceAdapter();
  const base64Adapter = createInlineBase64ResourceAdapter();

  const htmlWithUrl = kdocToHtml(extDoc, { resourceAdapter: base64Adapter });
  assert.ok(htmlWithUrl.includes('src="https://cdn.example.com/diagram.png"'));
  assert.ok(htmlWithUrl.includes(`src="${PNG_1X1_DATA_URL}"`));

  const backExternal = htmlToKdoc(htmlWithUrl, {
    imageSourceMode: "external-allowed",
  });
  assert.deepEqual(backExternal.warnings, []);
  assert.deepEqual(backExternal.document, extDoc);

  // Pure asset-only kdocToHtml refuses external src without assetId
  const assetOnlyHtml = kdocToHtml(extDoc);
  assert.ok(!assetOnlyHtml.includes("cdn.example.com"));
  assert.ok(assetOnlyHtml.includes("此图片引用不可用。"));

  // urlAdapter blocks data:image by default when allowDataUrl=false
  const urlOnlyHtml = kdocToHtml(extDoc, { resourceAdapter: urlAdapter });
  assert.ok(urlOnlyHtml.includes('src="https://cdn.example.com/diagram.png"'));
  assert.ok(!urlOnlyHtml.includes(PNG_1X1_DATA_URL));
});

test("kdocToHtmlAsync resolves assetId, snippet, drawing, attachment and releases resources cleanly", async () => {
  const revoked: string[] = [];
  const adapter = createHostUploadResourceAdapter({
    createObjectUrl: (blob) => `blob:async/${revoked.length}:${blob.size}`,
    revokeObjectUrl: (url) => revoked.push(url),
    async upload() {
      return { assetId: "ast_new" };
    },
    async resolveImageAsset(ref) {
      if (ref.assetId === "ast_1") {
        return {
          content: PNG_1X1_DATA_URL.split(",")[1],
          mediaType: "image/png",
          altText: "Resolved PNG",
        };
      }
      return null;
    },
    async resolveSnippet() {
      return {
        body: {
          content: [
            {
              type: "paragraph",
              id: "sn-p1",
              content: [{ type: "text", text: "Snippet Paragraph" }],
            },
          ],
        },
      };
    },
    async resolveAttachment(ref) {
      return {
        name: "guide.pdf",
        mediaType: "application/pdf",
        byteSize: 2048,
        href: `https://files.example.com/${ref.assetId}`,
      };
    },
  });

  const doc: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      { type: "image", id: "img-a", attrs: { assetId: "ast_1" } },
      { type: "attachment", id: "att-a", attrs: { assetId: "ast_att" } },
      {
        type: "snippetRef",
        id: "sn-a",
        attrs: { snippetId: "snp_1", revision: 2 },
      },
    ],
  };

  const { html, release } = await kdocToHtmlDetailedAsync(doc, {
    resourceAdapter: adapter,
  });
  assert.ok(html.includes('src="blob:async/0:'));
  assert.ok(html.includes('alt="Resolved PNG"'));
  assert.ok(html.includes('href="https://files.example.com/ast_att"'));
  assert.ok(
    html.includes('<span class="kdoc-attachment-name">guide.pdf</span>'),
  );
  assert.ok(
    html.includes(
      '<span class="kdoc-attachment-meta">(application/pdf, 2.0 KB)</span>',
    ),
  );
  assert.ok(html.includes("Snippet Paragraph"));

  let secondRelease: (() => void) | undefined;
  const plainAsync = await kdocToHtmlAsync(doc, {
    resourceAdapter: adapter,
    onRelease: (fn) => {
      secondRelease = fn;
    },
  });
  assert.ok(plainAsync.includes("Snippet Paragraph"));

  release();
  assert.equal(revoked.length, 0);
  secondRelease?.();
  assert.equal(revoked.length, 1);
});

test("kdocToHtml and htmlToKdoc round-trip numbered headings and columns with tables/images losslessly", () => {
  const original: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "h-num-1",
        attrs: { level: 1, numbering: true, numberingStart: 3 },
        content: [{ type: "text", text: "Chapter Three" }],
      },
      {
        type: "heading",
        id: "h-num-2",
        attrs: { level: 2, numbering: true },
        content: [{ type: "text", text: "Sub Section" }],
      },
      {
        type: "heading",
        id: "h-plain",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Unnumbered Section" }],
      },
      {
        type: "columns",
        id: "cols-2",
        attrs: { gap: 24 },
        content: [
          {
            type: "column",
            id: "col-a",
            attrs: { width: 40 },
            content: [
              {
                type: "table",
                id: "col-tbl",
                content: [
                  {
                    type: "tableRow",
                    id: "col-tr-1",
                    content: [
                      {
                        type: "tableHeader",
                        id: "col-th-1",
                        content: [
                          {
                            type: "paragraph",
                            id: "col-th-p1",
                            content: [{ type: "text", text: "Key" }],
                          },
                        ],
                      },
                    ],
                  },
                  {
                    type: "tableRow",
                    id: "col-tr-2",
                    content: [
                      {
                        type: "tableCell",
                        id: "col-td-1",
                        content: [
                          {
                            type: "paragraph",
                            id: "col-td-p1",
                            content: [{ type: "text", text: "Value" }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          {
            type: "column",
            id: "col-b",
            attrs: { width: 60 },
            content: [
              {
                type: "paragraph",
                id: "col-p",
                content: [{ type: "text", text: "Side note" }],
              },
            ],
          },
        ],
      },
      {
        type: "columns",
        id: "cols-eq",
        content: [
          {
            type: "column",
            id: "eq-1",
            content: [
              {
                type: "paragraph",
                id: "eq-p1",
                content: [{ type: "text", text: "Left" }],
              },
            ],
          },
          {
            type: "column",
            id: "eq-2",
            content: [
              {
                type: "paragraph",
                id: "eq-p2",
                content: [{ type: "text", text: "Right" }],
              },
            ],
          },
        ],
      },
    ],
  };

  const html = kdocToHtml(original);
  assert.ok(html.includes('<span class="kdoc-heading-number">3</span>'));
  assert.ok(html.includes('<span class="kdoc-heading-number">3.1</span>'));
  assert.ok(html.includes('class="kdoc-columns"'));

  const roundTripped = htmlToKdoc(html);
  assert.deepEqual(roundTripped.warnings, []);
  assertValidCoreKdoc(roundTripped.document, "numbered-headings-and-columns");
  const stripCellRowIds = (value: unknown): unknown =>
    JSON.parse(
      JSON.stringify(value, function (this: Record<string, unknown>, key, val) {
        if (
          key === "id" &&
          (this?.type === "tableRow" ||
            this?.type === "tableCell" ||
            this?.type === "tableHeader")
        ) {
          return undefined;
        }
        return val;
      }),
    );
  assert.deepEqual(
    stripCellRowIds(roundTripped.document),
    stripCellRowIds(original),
  );

  // External-allowed image inside columns round-trips losslessly
  const extColsDoc: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "columns",
        id: "cols-img",
        content: [
          {
            type: "column",
            id: "col-img-1",
            attrs: { width: 50 },
            content: [
              {
                type: "image",
                id: "col-img",
                attrs: {
                  src: PNG_1X1_DATA_URL,
                  altText: "Column Figure",
                  width: 320,
                },
              },
            ],
          },
          {
            type: "column",
            id: "col-img-2",
            attrs: { width: 50 },
            content: [
              {
                type: "paragraph",
                id: "col-img-p",
                content: [{ type: "text", text: "Caption" }],
              },
            ],
          },
        ],
      },
    ],
  };
  const extHtml = kdocToHtml(extColsDoc, {
    resourceAdapter: createInlineBase64ResourceAdapter(),
  });
  const extBack = htmlToKdoc(extHtml, { imageSourceMode: "external-allowed" });
  assert.deepEqual(extBack.warnings, []);
  assert.deepEqual(extBack.document, extColsDoc);

  // Asset-only image inside columns imports as valid Core KDoc
  const assetColsHtml = `
    <div class="kdoc-columns" id="cols-asset">
      <div class="kdoc-column" id="col-ast-1"><img data-asset-id="ast_col_1" alt="Column Figure" width="320"></div>
      <div class="kdoc-column" id="col-ast-2"><p>Side note</p></div>
    </div>
  `;
  const assetBack = htmlToKdoc(assetColsHtml);
  assert.deepEqual(assetBack.warnings, []);
  assertValidCoreKdoc(assetBack.document, "asset-image-in-columns");
  assert.equal(
    assetBack.document.content[0].content?.[0].content?.[0].attrs?.assetId,
    "ast_col_1",
  );
});

test("htmlToKdoc flattens nested columns, columns in table, depth > 3, and orphan/oversized columns", () => {
  const html = `
    <div class="kdoc-columns" id="outer-cols">
      <div class="kdoc-column" id="outer-col-1">
        <div class="kdoc-columns" id="inner-cols">
          <div class="kdoc-column"><p>Inner Col A</p></div>
          <div class="kdoc-column"><p>Inner Col B</p></div>
        </div>
      </div>
      <div class="kdoc-column" id="outer-col-2">
        <p>Outer Col 2</p>
      </div>
    </div>
    <table>
      <tr>
        <td>
          <div class="kdoc-columns">
            <div class="kdoc-column"><p>Table Col 1</p></div>
            <div class="kdoc-column"><p>Table Col 2</p></div>
          </div>
        </td>
      </tr>
    </table>
    <details>
      <summary>D1</summary>
      <aside data-kind="info">
        <blockquote>
          <div class="kdoc-columns">
            <div class="kdoc-column"><p>Depth 4 Col 1</p></div>
            <div class="kdoc-column"><p>Depth 4 Col 2</p></div>
          </div>
        </blockquote>
      </aside>
    </details>
    <div class="kdoc-column"><p>Orphan column text</p></div>
    <div class="kdoc-columns">
      <div class="kdoc-column"><p>Only one column</p></div>
    </div>
    <div class="kdoc-columns">
      <div class="kdoc-column"><p>C1</p></div>
      <div class="kdoc-column"><p>C2</p></div>
      <div class="kdoc-column"><p>C3</p></div>
      <div class="kdoc-column"><p>C4</p></div>
      <div class="kdoc-column"><p>C5</p></div>
      <div class="kdoc-column"><p>C6</p></div>
      <div class="kdoc-column"><p>C7 Overflow</p></div>
    </div>
  `;

  const { document, warnings } = htmlToKdoc(html);
  assertValidCoreKdoc(document, "columns-nesting-normalization");

  const codes = new Set(warnings.map((w) => w.code));
  assert.ok(codes.has("nested_columns_flattened"));
  assert.ok(codes.has("columns_in_table_flattened"));
  assert.ok(codes.has("max_nesting_depth_flattened"));

  const json = JSON.stringify(document);
  for (const text of [
    "Inner Col A",
    "Inner Col B",
    "Outer Col 2",
    "Table Col 1",
    "Table Col 2",
    "Depth 4 Col 1",
    "Depth 4 Col 2",
    "Orphan column text",
    "Only one column",
    "C7 Overflow",
  ]) {
    assert.ok(json.includes(text), `missing preserved text: ${text}`);
  }

  const lastCols = document.content.at(-1);
  assert.equal(lastCols?.type, "columns");
  assert.equal(lastCols?.content?.length, 6);
});

test("kdocToHtml -> htmlToKdoc preserves image alignment (left/center/right), captions, empty alt, and table-cell images", () => {
  const doc: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "image",
        id: "img-l",
        attrs: {
          src: PNG_1X1_DATA_URL,
          altText: "短说明",
          width: 200,
        },
      },
      {
        type: "image",
        id: "img-c",
        attrs: {
          src: PNG_1X1_DATA_URL,
          altText:
            "这是一段明显长于图片宽度的说明文字，验证 HTML 编解码往返解析保持完整无损",
          width: 200,
          align: "center",
        },
      },
      {
        type: "image",
        id: "img-r-empty",
        attrs: {
          src: PNG_1X1_DATA_URL,
          altText: "",
          width: 200,
          align: "right",
        },
      },
      {
        type: "table",
        id: "tbl-img-rt",
        content: [
          {
            type: "tableRow",
            id: "tr-img-rt",
            content: [
              {
                type: "tableCell",
                id: "td-img-rt",
                content: [
                  {
                    type: "image",
                    id: "img-td-rt",
                    attrs: {
                      src: PNG_1X1_DATA_URL,
                      altText: "表格内图片说明",
                      width: 320,
                      align: "right",
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const html = kdocToHtml(doc, {
    resourceAdapter: createInlineBase64ResourceAdapter(),
  });
  const roundTripped = htmlToKdoc(html, {
    imageSourceMode: "external-allowed",
  });
  assert.deepEqual(roundTripped.warnings, []);
  const stripTableInnerIds = (d: KDocDocument) => ({
    ...d,
    content: d.content.map((node) =>
      node.type === "table"
        ? {
            ...node,
            content: (node.content ?? []).map((row) => ({
              type: row.type,
              content: (row.content ?? []).map((cell) => ({
                type: cell.type,
                content: cell.content,
              })),
            })),
          }
        : node,
    ),
  });
  assert.deepEqual(
    stripTableInnerIds(roundTripped.document),
    stripTableInnerIds(doc),
  );
});
