import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  compileKDoc,
  duplicateBlockIds,
  checkExamples,
  schemaPath,
} from "./kdoc-contract.mjs";

const validate = compileKDoc();
const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
/** @param {any[]} content */
const doc = (content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
/** @param {string} [id] */
const paragraph = (id = "paragraph-1") => ({
  type: "paragraph",
  id,
  content: [],
});
/** @param {string} type @param {object} [rest] */
const node = (type, rest = {}) => ({ type, id: `${type}-1`, ...rest });
/** @param {any} value */
const valid = (value) =>
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
/** @param {any} value */
const invalid = (value) =>
  assert.equal(validate(value), false, JSON.stringify(value));

test("strict schema compiles and committed positive/negative examples are checked", () => {
  checkExamples();
  assert.throws(() => compileKDoc({ type: "not-a-json-schema-type" }));
  valid(doc([]));
  const original = JSON.parse(
    readFileSync(
      new URL("../packages/kdoc-schema/examples/valid.json", import.meta.url),
      "utf8",
    ),
  );
  const before = structuredClone(original);
  valid(original);
  assert.deepEqual(
    original,
    before,
    "validation must not rewrite IDs, defaults or references",
  );
});

test("all 30 planned node kinds work in their actual parent contexts", () => {
  const content = [
    node("heading", {
      attrs: { level: 2 },
      content: [{ type: "text", text: "Title" }],
    }),
    node("paragraph", {
      content: [
        { type: "text", text: "Text" },
        { type: "hardBreak" },
        { type: "mention", attrs: { userId: "user-1" } },
        { type: "inlineMath", attrs: { latex: "x^2" } },
      ],
    }),
    node("blockquote", { content: [paragraph("quote-p")] }),
    node("codeBlock", {
      attrs: { language: "typescript" },
      content: [{ type: "text", text: "const n = 1;" }],
    }),
    node("divider"),
    node("bulletList", {
      content: [
        node("listItem", {
          content: [
            paragraph("bullet-p"),
            node("orderedList", {
              id: "nested-list",
              attrs: { start: 2 },
              content: [
                node("listItem", {
                  id: "nested-item",
                  content: [paragraph("nested-p")],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
    node("orderedList", {
      attrs: { start: 1 },
      content: [
        node("listItem", {
          id: "ordered-item",
          content: [paragraph("ordered-p")],
        }),
      ],
    }),
    node("taskList", {
      content: [
        node("taskItem", {
          attrs: { checked: false },
          content: [paragraph("task-p")],
        }),
      ],
    }),
    node("image", { attrs: { assetId: "asset-1", altText: "Context" } }),
    node("attachment", { attrs: { assetId: "asset-2" } }),
    node("table", {
      content: [
        node("tableRow", {
          content: [
            node("tableHeader", { content: [paragraph("header-p")] }),
            node("tableCell", { content: [paragraph("cell-p")] }),
          ],
        }),
      ],
    }),
    node("callout", {
      attrs: { kind: "info" },
      content: [paragraph("callout-p")],
    }),
    node("steps", {
      content: [node("step", { content: [paragraph("step-p")] })],
    }),
    node("tabs", {
      content: [
        node("tab", {
          attrs: { label: "First" },
          content: [paragraph("tab-p")],
        }),
      ],
    }),
    node("details", {
      attrs: { summary: "More" },
      content: [paragraph("details-p")],
    }),
    node("snippetRef", { attrs: { snippetId: "snippet-1", revision: 7 } }),
    node("documentRef", {
      attrs: { documentId: "doc-1", blockId: "section-1" },
    }),
    node("apiRef", {
      attrs: { apiDefinitionId: "api-1", operationId: "listUsers" },
    }),
    node("embed", { attrs: { provider: "vimeo", resourceId: "123456789" } }),
    node("mathBlock", { attrs: { latex: "E = mc^2", align: "center" } }),
    node("mermaidBlock", {
      attrs: { code: "graph TD\n  A --> B", align: "center" },
    }),
    node("drawingBlock", {
      attrs: {
        drawingId: "drw_1",
        version: 1,
        title: "Diagram",
        width: 640,
        align: "center",
      },
    }),
  ];
  const document = doc(content);
  valid(document);
  assert.deepEqual(duplicateBlockIds(document), []);
  const kinds = new Set();
  /** @param {any} n */
  const visit = (n) => {
    kinds.add(n.type);
    for (const c of n.content ?? []) visit(c);
  };
  visit(document);
  const planned =
    "document heading paragraph blockquote codeBlock divider bulletList orderedList listItem taskList taskItem image attachment table tableRow tableCell tableHeader callout steps step tabs tab details snippetRef documentRef apiRef embed mathBlock mermaidBlock drawingBlock text hardBreak mention inlineMath".split(
      " ",
    );
  assert.deepEqual([...kinds].sort(), planned.sort());
});

test("all seven marks accept explicit text; unsupported marks/attrs/unsafe links fail", () => {
  for (const type of [
    "bold",
    "italic",
    "underline",
    "strike",
    "code",
    "highlight",
    "link",
  ]) {
    const mark =
      type === "link"
        ? { type, attrs: { href: "https://example.org/docs" } }
        : { type };
    valid(
      doc([
        node("paragraph", {
          content: [{ type: "text", text: "Marked", marks: [mark] }],
        }),
      ]),
    );
  }
  for (const href of [
    "http://example.org",
    "mailto:author@example.org",
    "#block-1",
  ]) {
    valid(
      doc([
        node("paragraph", {
          content: [
            {
              type: "text",
              text: "Link",
              marks: [{ type: "link", attrs: { href } }],
            },
          ],
        }),
      ]),
    );
  }
  for (const mark of [
    { type: "html" },
    { type: "bold", attrs: { style: "red" } },
    ...[
      "javascript:alert(1)",
      "data:text/html,hi",
      "//example.org",
      "https://example.org/\nscript",
      "https://example.org/trailing\n",
      "https://example.org/<script>",
      "https://example.org/\\evil",
    ].map((href) => ({ type: "link", attrs: { href } })),
  ]) {
    invalid(
      doc([
        node("paragraph", {
          content: [{ type: "text", text: "Bad", marks: [mark] }],
        }),
      ]),
    );
  }
  invalid(doc([node("paragraph", { marks: [{ type: "bold" }], content: [] })]));
  invalid(
    doc([
      node("codeBlock", {
        attrs: {},
        content: [{ type: "text", text: "Code", marks: [{ type: "bold" }] }],
      }),
    ]),
  );
});

test("root/body metadata, unknown properties, raw HTML and illegal parents fail closed", () => {
  for (const patch of [
    { schema: "tiptap" },
    { version: 2 },
    { type: "doc" },
    { title: "Business metadata" },
    { owner: "user-1" },
    { content: null },
  ])
    invalid({ ...doc([]), ...patch });
  const missing = doc([]);
  delete (/** @type {any} */ (missing).version);
  invalid(missing);
  for (const type of ["html", "iframe", "script", "unknown"])
    invalid(doc([node(type)]));
  invalid(doc([doc([])]));
  for (const child of [
    { type: "text", text: "orphan" },
    node("listItem", { content: [paragraph()] }),
    node("taskItem", { attrs: { checked: true }, content: [paragraph()] }),
    node("tableRow", { content: [] }),
    node("tableCell", { content: [paragraph()] }),
    node("tableHeader", { content: [paragraph()] }),
    node("step", { content: [paragraph()] }),
    node("tab", { attrs: { label: "Tab" }, content: [paragraph()] }),
  ])
    invalid(doc([child]));
  for (const parent of [
    "bulletList",
    "orderedList",
    "taskList",
    "table",
    "tableRow",
    "steps",
    "tabs",
  ]) {
    const attrs = parent === "orderedList" ? { start: 1 } : undefined;
    invalid(
      doc([
        node(parent, { ...(attrs ? { attrs } : {}), content: [paragraph()] }),
      ]),
    );
    invalid(doc([node(parent, { ...(attrs ? { attrs } : {}), content: [] })]));
  }
  invalid(doc([node("paragraph", { content: [paragraph()] })]));
  invalid(
    doc([node("paragraph", { content: [{ type: "hardBreak", attrs: {} }] })]),
  );
  invalid(doc([node("heading", { attrs: { level: 7 }, content: [] })]));
  invalid(
    doc([
      node("taskList", {
        content: [
          node("taskItem", {
            attrs: { checked: "false" },
            content: [paragraph()],
          }),
        ],
      }),
    ]),
  );
  invalid(doc([node("paragraph", { style: "color:red", content: [] })]));
  // HTML-like text is literal content, not an HTML node. Renderers must escape it.
  valid(
    doc([
      node("paragraph", {
        content: [{ type: "text", text: "<script>literal</script>" }],
      }),
    ]),
  );
});

test("every block definition requires an ID and a closed property set", () => {
  for (const [name, def] of Object.entries(
    /** @type {Record<string, any>} */ (schema.$defs),
  )) {
    if (!def.properties?.id) continue;
    assert.ok(def.required.includes("id"), name);
    assert.equal(def.additionalProperties, false, name);
  }
  for (const id of [
    undefined,
    "",
    "bad id",
    "trailing-newline\n",
    "https://example.org/id",
    "a".repeat(129),
    1,
  ])
    invalid(doc([{ ...paragraph(), id }]));
  const duplicated = doc([
    paragraph("same"),
    node("blockquote", { content: [paragraph("same")] }),
  ]);
  valid(duplicated); // JSON Schema alone cannot compare IDs across a recursive tree.
  assert.deepEqual(duplicateBlockIds(duplicated), ["same"]);
});

test("image AltText omission, empty override and exact override remain distinct; storage URLs/versions are rejected", () => {
  for (const attrs of [
    { assetId: "asset-1" },
    { assetId: "asset-1", altText: "" },
    { assetId: "asset-1", altText: "Context" },
  ])
    valid(doc([node("image", { attrs })]));
  for (const attrs of [
    { src: "https://storage.example/image.png" },
    { assetId: "https://storage.example/image.png" },
    { assetId: "asset-1", altText: null },
    ...[
      "src",
      "url",
      "assetVersionId",
      "defaultAltText",
      "html",
      "onerror",
    ].map((key) => ({ assetId: "asset-1", [key]: "bad" })),
  ])
    invalid(doc([node("image", { attrs })]));
  invalid(
    doc([
      node("attachment", {
        attrs: { assetId: "asset-1", url: "https://storage.example/file" },
      }),
    ]),
  );
});

test("references require IDs, snippet exact integer revision and no caller approval claim", () => {
  for (const revision of [1, 9007199254740991])
    valid(
      doc([
        node("snippetRef", { attrs: { snippetId: "snippet-1", revision } }),
      ]),
    );
  for (const revision of [
    undefined,
    "latest",
    "3",
    0,
    -1,
    1.5,
    9007199254740992,
    null,
    { id: "revision-1" },
  ])
    invalid(
      doc([
        node("snippetRef", { attrs: { snippetId: "snippet-1", revision } }),
      ]),
    );
  invalid(
    doc([
      node("snippetRef", {
        attrs: { snippetId: "snippet-1", revision: 1, approved: true },
      }),
    ]),
  );
  for (const [type, key] of [
    ["snippetRef", "snippetId"],
    ["documentRef", "documentId"],
    ["apiRef", "apiDefinitionId"],
  ]) {
    /** @type {Record<string, string | number>} */
    const attrs = {
      [key]: "entity-1",
      ...(type === "snippetRef" ? { revision: 1 } : {}),
    };
    valid(doc([node(type, { attrs })]));
    invalid(
      doc([
        node(type, { attrs: { ...attrs, [key]: "https://example.org/ref" } }),
      ]),
    );
    invalid(
      doc([
        node(type, { attrs: { ...attrs, url: "https://example.org/ref" } }),
      ]),
    );
    delete attrs[key];
    invalid(doc([node(type, { attrs })]));
  }
});

test("embeds accept only enumerated providers and resource IDs, never arbitrary URLs/HTML", () => {
  for (const attrs of [
    { provider: "youtube", resourceId: "dQw4w9WgXcQ" },
    { provider: "vimeo", resourceId: "123456" },
  ])
    valid(doc([node("embed", { attrs })]));
  for (const attrs of [
    { provider: "custom", resourceId: "123" },
    { provider: "youtube", resourceId: "123" },
    { provider: "vimeo", resourceId: "dQw4w9WgXcQ" },
    { provider: "vimeo", resourceId: "0" },
    {
      provider: "youtube",
      resourceId: "https://youtube.com/watch?v=dQw4w9WgXcQ",
    },
    { provider: "youtube", resourceId: "dQw4w9WgXcQ", html: "<iframe>" },
    {
      provider: "youtube",
      resourceId: "dQw4w9WgXcQ",
      src: "https://evil.example",
    },
  ])
    invalid(doc([node("embed", { attrs })]));
});
