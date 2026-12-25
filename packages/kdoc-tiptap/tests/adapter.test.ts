import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  kdocToTiptap,
  tiptapToKdoc,
  validateKdocDocument,
  type AdapterResult,
  type KDocDocument,
  type TiptapDocument,
} from "../src/index.ts";
import { STRUCTURAL_CONTAINERS } from "../src/nesting.mjs";
import { nodeSpecs } from "../src/generated/nodes.ts";
const { createKDocValidator } =
  await import("../../../scripts/kdoc-validator.mjs");
const fixtures = new URL("../../kdoc-schema/fixtures/", import.meta.url);
const read = (name: string) =>
  JSON.parse(readFileSync(new URL(name, fixtures), "utf8"));
const manifest = read("cases.json");
const get = <T>(result: AdapterResult<T>): T => {
  assert.equal(
    result.ok,
    true,
    result.ok ? undefined : JSON.stringify(result.issues),
  );
  if (!result.ok) throw new Error("Expected success");
  return result.value;
};
const rejected = (
  result: AdapterResult<unknown>,
  path: string,
  code?: string,
) => {
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("Expected failure");
  assert(!("value" in result), "No partial result");
  assert(
    result.issues.some((i) => i.path === path && (!code || i.code === code)),
    JSON.stringify(result.issues),
  );
};
const p = (text = "text") => ({
  type: "paragraph",
  id: "p-1",
  content: [{ type: "text", text }],
});
const doc = (content: unknown[]) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
const editor = (content: unknown[]) => ({ type: "doc", content });

for (const entry of manifest.entries) {
  test("formal fixture: " + entry.file, () => {
    const input = read(entry.file);
    const original = structuredClone(input);
    // P3-T032: the adapter speaks only the formal KDoc V1 schema, so future
    // version fixtures stay invalid at both the adapter and strict layers.
    const forward = kdocToTiptap(input);
    assert.equal(forward.ok, entry.expect === "valid", JSON.stringify(forward));
    if (forward.ok) {
      const backward = get(tiptapToKdoc(forward.value));
      assert.deepEqual(backward, input);
      assert.deepEqual(get(kdocToTiptap(backward)), forward.value);
    } else assert(forward.issues.length);
    assert.deepEqual(input, original);
  });
}

test("rich fixture + columns/section/documentInclude fixtures exercise all 37 node names and 7 Marks, nested IDs and attrs", () => {
  const input = read("rich-document.json");
  const columnsFixture = read("cases/valid-columns-layouts.json");
  const sectionFixture = read("cases/valid-section-mixed-and-nested.json");
  const includeFixture = read("cases/valid-document-include.json");
  const nodes = new Set<string>(),
    marks = new Set<string>();
  const walk = (node: any) => {
    nodes.add(node.type);
    node.marks?.forEach((m: any) => marks.add(m.type));
    node.content?.forEach(walk);
  };
  input.content.forEach(walk);
  columnsFixture.content.forEach(walk);
  sectionFixture.content.forEach(walk);
  includeFixture.content.forEach(walk);
  assert.deepEqual([...nodes].sort(), Object.keys(nodeSpecs).sort());
  assert.deepEqual([...marks].sort(), [
    "bold",
    "code",
    "highlight",
    "italic",
    "link",
    "strike",
    "underline",
  ]);
  assert.deepEqual(get(tiptapToKdoc(get(kdocToTiptap(input)))), input);
});

test("semantic oracle: adapter output satisfies existing shared validator", () => {
  const { validate } = createKDocValidator();
  for (const entry of manifest.entries.filter(
    (e: any) => e.expect === "valid",
  )) {
    const result = get(tiptapToKdoc(get(kdocToTiptap(read(entry.file)))));
    assert.equal(validate(result).verdict, "valid");
  }
});

test("AltText omission, explicit empty and exact Unicode override; no versions or URLs", () => {
  for (const override of [{}, { altText: "" }, { altText: "图示\n<&> é 🎈" }]) {
    const input = doc([
      {
        type: "image",
        id: "image-1",
        attrs: { assetId: "asset-1", ...override },
      },
    ]);
    const middle = get(kdocToTiptap(input));
    assert.deepEqual(
      middle,
      editor([
        {
          type: "image",
          attrs: { assetId: "asset-1", ...override, id: "image-1" },
        },
      ]),
    );
    assert.deepEqual(get(tiptapToKdoc(middle)), input);
  }
  rejected(
    tiptapToKdoc(
      editor([
        { type: "image", attrs: { id: "i", assetId: "a", altText: null } },
      ]),
    ),
    "/content/0/attrs/altText",
  );
  for (const key of ["src", "url", "version", "assetVersionId"])
    rejected(
      tiptapToKdoc(
        editor([{ type: "image", attrs: { id: "i", assetId: "a", [key]: 1 } }]),
      ),
      "/content/0/attrs/" + key,
    );
});

test("exact Snippet revision at safe integer boundary and service-owned approval", () => {
  const input = doc([
    {
      type: "snippetRef",
      id: "ref-1",
      attrs: { snippetId: "snippet-1", revision: Number.MAX_SAFE_INTEGER },
    },
  ]);
  assert.deepEqual(get(tiptapToKdoc(get(kdocToTiptap(input)))), input);
  for (const revision of [
    "latest",
    "1",
    0,
    -1,
    1.2,
    Number.MAX_SAFE_INTEGER + 1,
    null,
  ])
    rejected(
      tiptapToKdoc(
        editor([
          { type: "snippetRef", attrs: { id: "s", snippetId: "s", revision } },
        ]),
      ),
      "/content/0/attrs/revision",
    );
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "snippetRef",
          attrs: { id: "s", snippetId: "s", revision: 1, approved: true },
        },
      ]),
    ),
    "/content/0/attrs/approved",
  );
});

test("marks order, attr order, empty marks and text segments remain unchanged", () => {
  const input = doc([
    {
      type: "paragraph",
      id: "p",
      content: [
        {
          type: "text",
          text: "A",
          marks: [
            { type: "link", attrs: { href: "#p" } },
            { type: "bold" },
            { type: "italic" },
          ],
        },
        { type: "text", text: "B", marks: [] },
        { type: "text", text: "C" },
      ],
    },
  ]);
  assert.deepEqual(get(tiptapToKdoc(get(kdocToTiptap(input)))), input);
});

test("editor empty containers restore KDoc arrays; divider uses horizontalRule", () => {
  assert.deepEqual(get(tiptapToKdoc({ type: "doc" })), doc([]));
  assert.deepEqual(
    get(tiptapToKdoc(editor([{ type: "paragraph", attrs: { id: "p" } }]))),
    doc([{ type: "paragraph", id: "p", content: [] }]),
  );
  assert.deepEqual(
    get(kdocToTiptap(doc([{ type: "divider", id: "d" }]))),
    editor([{ type: "horizontalRule", attrs: { id: "d" } }]),
  );
  rejected(
    tiptapToKdoc(editor([{ type: "bulletList", attrs: { id: "l" } }])),
    "/content/0/content",
  );
});

test("closed editor envelope, unknown nodes/Marks/attrs and inline locations", () => {
  rejected(
    tiptapToKdoc({ type: "document", content: [] }),
    "/type",
    "unknown_node",
  );
  rejected(
    tiptapToKdoc({ type: "doc", attrs: {}, content: [] }),
    "/attrs",
    "unexpected_property",
  );
  for (const type of [
    "html",
    "iframe",
    "script",
    "doc",
    "constructor",
    "__proto__",
  ])
    rejected(
      tiptapToKdoc(editor([{ type }])),
      "/content/0/type",
      "unknown_node",
    );
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "paragraph",
          attrs: { id: "p", style: "color:red" },
          content: [],
        },
      ]),
    ),
    "/content/0/attrs/style",
  );
  rejected(
    tiptapToKdoc(editor([{ type: "paragraph", id: "p", content: [] }])),
    "/content/0/id",
  );
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "paragraph",
          attrs: { id: "p" },
          content: [{ type: "text", text: "x", marks: [{ type: "html" }] }],
        },
      ]),
    ),
    "/content/0/content/0/marks/0/type",
  );
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "paragraph",
          attrs: { id: "p" },
          content: [{ type: "image", attrs: { id: "i", assetId: "a" } }],
        },
      ]),
    ),
    "/content/0/content/0/type",
  );
  rejected(
    tiptapToKdoc(editor([{ type: "text", text: "root text" }])),
    "/content/0/type",
  );
});

test("nested duplicate and missing ID diagnostics point at editor attrs.id", () => {
  const input = get(kdocToTiptap(doc([p()])));
  delete input.content![0].attrs!.id;
  rejected(tiptapToKdoc(input), "/content/0/attrs/id");
  const duplicate = doc([p(), { type: "blockquote", id: "q", content: [p()] }]);
  rejected(kdocToTiptap(duplicate), "/content/1/content/0/id", "duplicate_id");
  rejected(
    tiptapToKdoc(
      editor([
        { type: "paragraph", attrs: { id: "p" }, content: [] },
        {
          type: "blockquote",
          attrs: { id: "q" },
          content: [{ type: "paragraph", attrs: { id: "p" }, content: [] }],
        },
      ]),
    ),
    "/content/1/content/0/attrs/id",
    "duplicate_id",
  );
});

test("dangerous links, unknown mark attributes and embed providers fail closed", () => {
  for (const href of [
    "javascript:alert(1)",
    "//example.com",
    "data:text/html,x",
    "https://good.test/\\evil",
    "https://good.test/\nx",
  ]) {
    rejected(
      tiptapToKdoc(
        editor([
          {
            type: "paragraph",
            attrs: { id: "p" },
            content: [
              {
                type: "text",
                text: "x",
                marks: [{ type: "link", attrs: { href } }],
              },
            ],
          },
        ]),
      ),
      "/content/0/content/0/marks/0/attrs/href",
    );
  }
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "paragraph",
          attrs: { id: "p" },
          content: [
            {
              type: "text",
              text: "x",
              marks: [{ type: "bold", attrs: { html: "x" } }],
            },
          ],
        },
      ]),
    ),
    "/content/0/content/0/marks/0/attrs",
  );
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "embed",
          attrs: { id: "e", provider: "html", resourceId: "x" },
        },
      ]),
    ),
    "/content/0/attrs/provider",
  );
});

test("input/output trees are independent; no random ID replacement", () => {
  const input = doc([p()]);
  const middle = get(kdocToTiptap(input));
  middle.content![0].attrs!.id = "edited";
  assert.equal(input.content[0].id, "p-1");
  const output = get(tiptapToKdoc(middle));
  middle.content![0].content![0].text = "new editor text";
  assert.equal(output.content[0].content![0].text, "text");
  assert.equal(output.content[0].id, "edited");
});

test("non-JSON input, cycles, sparse arrays, getters, deep nesting and nonfinite values diagnose", () => {
  for (const value of [undefined, new Date(), NaN, Infinity, 1n, () => 1]) {
    rejected(kdocToTiptap(value), "", "invalid_json");
    rejected(tiptapToKdoc(value), "", "invalid_json");
  }
  const cyclic: any = { type: "doc" };
  cyclic.content = [cyclic];
  rejected(tiptapToKdoc(cyclic), "/content/0", "invalid_json");
  rejected(
    tiptapToKdoc({ type: "doc", content: Array(1) }),
    "/content/0",
    "invalid_json",
  );
  const getter = Object.defineProperty({ type: "doc" }, "content", {
    enumerable: true,
    get() {
      throw new Error("getter executed");
    },
  });
  rejected(tiptapToKdoc(getter), "/content", "invalid_json");
  let deep: any = p();
  for (let i = 0; i < 130; i++)
    deep = { type: "blockquote", id: "q" + i, content: [deep] };
  const result = kdocToTiptap(doc([deep]));
  assert(!result.ok && result.issues.some((i) => i.code === "invalid_json"));
});

test("static validator has no Node dependency, eval or runtime compiler", () => {
  const source = readFileSync(
    new URL("../src/generated/validator.js", import.meta.url),
    "utf8",
  );
  assert(!/require\(|node:|new Function|eval\(/.test(source));
  // Public types are consumable alongside unknown input; do not require callers
  // to claim that untrusted editor state has already passed validation.
  const typed: KDocDocument = get(tiptapToKdoc(editor([])));
  const tiptap: TiptapDocument = get(kdocToTiptap(typed));
  assert.equal(tiptap.type, "doc");
});

test("P2-T033: highlight attrs and cell/table border attrs round-trip losslessly", () => {
  const input = doc([
    {
      type: "paragraph",
      id: "hl-adapter-p",
      content: [
        {
          type: "text",
          text: "colored",
          marks: [
            { type: "highlight", attrs: { color: "#fde68a", opacity: 60 } },
          ],
        },
        { type: "text", text: "default", marks: [{ type: "highlight" }] },
      ],
    },
    {
      type: "table",
      id: "tbl-adapter",
      attrs: {
        borderStyle: "dotted",
        borderWidth: 8,
        borderColor: "#AABBCC",
        borderOpacity: 1,
      },
      content: [
        {
          type: "tableRow",
          id: "tbl-adapter-r1",
          content: [
            {
              type: "tableHeader",
              id: "tbl-adapter-h1",
              attrs: {
                backgroundColor: "#fef3c7",
                backgroundOpacity: 70,
                borderStyle: "none",
                borderWidth: 4,
                borderColor: "#2563eb",
                borderOpacity: 55,
              },
              content: [p()],
            },
          ],
        },
      ],
    },
  ]);
  const forward = get(kdocToTiptap(input));
  const backward = get(tiptapToKdoc(forward));
  assert.deepEqual(backward, input);
  // KDoc highlight without attrs stays without attrs (no default injection).
  const defaultHighlight = backward.content[0] as any;
  assert.deepEqual(defaultHighlight.content[1].marks, [{ type: "highlight" }]);
});

test("P2-T127: nesting rules match shared validator across nested positive and negative fixtures", () => {
  const { validate } = createKDocValidator();
  const nestedEntries = manifest.entries.filter(
    (e: any) =>
      e.file.startsWith("cases/valid-nested-") ||
      e.file.startsWith("cases/invalid-nested-"),
  );
  assert.equal(nestedEntries.length, 11);
  for (const entry of nestedEntries) {
    const input = read(entry.file);
    const shared = validate(input);
    const forward = kdocToTiptap(input);
    assert.equal(forward.ok, shared.verdict === "valid", entry.file);
    if (!forward.ok) {
      assert.deepEqual(forward.issues, shared.issues, entry.file);
    }
  }
});

test("P2-T127: tiptapToKdoc rejects nested table, nested tabs and depth > 3 with exact codes", () => {
  const nestedTableEditor = editor([
    {
      type: "table",
      attrs: { id: "t-out" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "tr-out" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "tc-out" },
              content: [
                {
                  type: "table",
                  attrs: { id: "t-in" },
                  content: [
                    {
                      type: "tableRow",
                      attrs: { id: "tr-in" },
                      content: [
                        {
                          type: "tableCell",
                          attrs: { id: "tc-in" },
                          content: [{ type: "paragraph", attrs: { id: "p1" } }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  rejected(
    tiptapToKdoc(nestedTableEditor),
    "/content/0/content/0/content/0/content/0",
    "nested_table",
  );

  const nestedTabsEditor = editor([
    {
      type: "tabs",
      attrs: { id: "tabs-out" },
      content: [
        {
          type: "tab",
          attrs: { id: "tab-out", label: "Outer" },
          content: [
            {
              type: "tabs",
              attrs: { id: "tabs-in" },
              content: [
                {
                  type: "tab",
                  attrs: { id: "tab-in", label: "Inner" },
                  content: [{ type: "paragraph", attrs: { id: "p2" } }],
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  rejected(
    tiptapToKdoc(nestedTabsEditor),
    "/content/0/content/0/content/0",
    "nested_tabs",
  );

  const tooDeepEditor = editor([
    {
      type: "details",
      attrs: { id: "d1", summary: "1" },
      content: [
        {
          type: "callout",
          attrs: { id: "c2", kind: "info" },
          content: [
            {
              type: "blockquote",
              attrs: { id: "b3" },
              content: [
                {
                  type: "steps",
                  attrs: { id: "s4" },
                  content: [
                    {
                      type: "step",
                      attrs: { id: "st4" },
                      content: [{ type: "paragraph", attrs: { id: "p3" } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  rejected(
    tiptapToKdoc(tooDeepEditor),
    "/content/0/content/0/content/0/content/0",
    "max_nesting_depth",
  );
});

test("P2-T127: kdoc-tiptap accepts 8-level lists inside depth-3 structural containers and complex tableCell blocks", () => {
  let listNode: any = {
    type: "bulletList",
    id: "tiptap-list-8",
    content: [
      {
        type: "listItem",
        id: "tiptap-li-8",
        content: [p("deep leaf")],
      },
    ],
  };
  for (let level = 7; level >= 1; level -= 1) {
    listNode = {
      type: "bulletList",
      id: `tiptap-list-${level}`,
      content: [
        {
          type: "listItem",
          id: `tiptap-li-${level}`,
          content: [listNode],
        },
      ],
    };
  }
  const input = doc([
    {
      type: "details",
      id: "tiptap-d1",
      attrs: { summary: "S" },
      content: [
        {
          type: "callout",
          id: "tiptap-c2",
          attrs: { kind: "info" },
          content: [
            {
              type: "table",
              id: "tiptap-t3",
              content: [
                {
                  type: "tableRow",
                  id: "tiptap-tr3",
                  content: [
                    {
                      type: "tableCell",
                      id: "tiptap-tc3",
                      content: [listNode],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  const forward = get(kdocToTiptap(input));
  assert.deepEqual(get(tiptapToKdoc(forward)), input);
});

test("P2-T145: heading numbering attrs and columns/column round-trip and enforce nesting/cardinality rules", () => {
  const { validate } = createKDocValidator();
  const entries = manifest.entries.filter(
    (e: any) =>
      e.file.startsWith("cases/valid-heading-numbering") ||
      e.file.startsWith("cases/valid-columns-") ||
      e.file.startsWith("cases/invalid-heading-numbering") ||
      e.file.startsWith("cases/invalid-column") ||
      e.file.startsWith("cases/invalid-nested-columns"),
  );
  assert.equal(entries.length, 14);
  for (const entry of entries) {
    const input = read(entry.file);
    const shared = validate(input);
    const forward = kdocToTiptap(input);
    assert.equal(forward.ok, shared.verdict === "valid", entry.file);
    if (forward.ok) {
      assert.deepEqual(get(tiptapToKdoc(forward.value)), input, entry.file);
    } else {
      assert(forward.issues.length > 0, entry.file);
    }
  }

  // Heading numbering attrs round-trip through tiptapToKdoc without leaking defaults
  const headingDoc = doc([
    {
      type: "heading",
      id: "h-num-1",
      attrs: { level: 1, numbering: true, numberingStart: 4 },
      content: [{ type: "text", text: "Numbered Heading" }],
    },
  ]);
  const tiptapHeading = get(kdocToTiptap(headingDoc));
  assert.deepEqual(get(tiptapToKdoc(tiptapHeading)), headingDoc);

  // Equal-width columns omit empty attrs on tiptapToKdoc
  const equalColsEditor = editor([
    {
      type: "columns",
      attrs: { id: "cols-e-1" },
      content: [
        {
          type: "column",
          attrs: { id: "col-e-1" },
          content: [{ type: "paragraph", attrs: { id: "pe-1" } }],
        },
        {
          type: "column",
          attrs: { id: "col-e-2" },
          content: [{ type: "paragraph", attrs: { id: "pe-2" } }],
        },
      ],
    },
  ]);
  const equalKdoc = get(tiptapToKdoc(equalColsEditor));
  assert.equal("attrs" in equalKdoc.content[0], false);
  assert.equal("attrs" in equalKdoc.content[0].content![0], false);

  // tiptapToKdoc rejects nested_columns, columns_in_table, max_nesting_depth with columns
  const nestedColsEditor = editor([
    {
      type: "columns",
      attrs: { id: "cols-out" },
      content: [
        {
          type: "column",
          attrs: { id: "col-out-1" },
          content: [
            {
              type: "columns",
              attrs: { id: "cols-in" },
              content: [
                {
                  type: "column",
                  attrs: { id: "col-in-1" },
                  content: [{ type: "paragraph", attrs: { id: "p-nc-1" } }],
                },
                {
                  type: "column",
                  attrs: { id: "col-in-2" },
                  content: [{ type: "paragraph", attrs: { id: "p-nc-2" } }],
                },
              ],
            },
          ],
        },
        {
          type: "column",
          attrs: { id: "col-out-2" },
          content: [{ type: "paragraph", attrs: { id: "p-nc-3" } }],
        },
      ],
    },
  ]);
  rejected(
    tiptapToKdoc(nestedColsEditor),
    "/content/0/content/0/content/0",
    "nested_columns",
  );

  const colsInTableEditor = editor([
    {
      type: "table",
      attrs: { id: "t-wrap" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "tr-wrap" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "tc-wrap" },
              content: [
                {
                  type: "columns",
                  attrs: { id: "cols-in-table" },
                  content: [
                    {
                      type: "column",
                      attrs: { id: "cit-c1" },
                      content: [{ type: "paragraph", attrs: { id: "cit-p1" } }],
                    },
                    {
                      type: "column",
                      attrs: { id: "cit-c2" },
                      content: [{ type: "paragraph", attrs: { id: "cit-p2" } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  rejected(
    tiptapToKdoc(colsInTableEditor),
    "/content/0/content/0/content/0/content/0",
    "columns_in_table",
  );

  const deepColsEditor = editor([
    {
      type: "details",
      attrs: { id: "d1-c", summary: "1" },
      content: [
        {
          type: "callout",
          attrs: { id: "c2-c", kind: "info" },
          content: [
            {
              type: "blockquote",
              attrs: { id: "b3-c" },
              content: [
                {
                  type: "columns",
                  attrs: { id: "cols4-c" },
                  content: [
                    {
                      type: "column",
                      attrs: { id: "c4-1" },
                      content: [{ type: "paragraph", attrs: { id: "p4-1" } }],
                    },
                    {
                      type: "column",
                      attrs: { id: "c4-2" },
                      content: [{ type: "paragraph", attrs: { id: "p4-2" } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  rejected(
    tiptapToKdoc(deepColsEditor),
    "/content/0/content/0/content/0/content/0",
    "max_nesting_depth",
  );
});

test("P2-T178: section and documentInclude specs, round-trips, nesting exemption and constraints", () => {
  assert.equal(STRUCTURAL_CONTAINERS.has("section"), false);
  assert.deepEqual(nodeSpecs.section, {
    block: true,
    content: true,
    emptyContent: false,
    attrs: false,
    attrsRequired: false,
  });
  assert.deepEqual(nodeSpecs.documentInclude, {
    block: true,
    content: false,
    emptyContent: false,
    attrs: true,
    attrsRequired: true,
  });

  const { validate } = createKDocValidator();
  const entries = manifest.entries.filter(
    (e: any) =>
      e.file.startsWith("cases/valid-section-") ||
      e.file.startsWith("cases/invalid-section-") ||
      e.file.startsWith("cases/valid-document-include") ||
      e.file.startsWith("cases/invalid-document-include"),
  );
  assert.equal(entries.length, 16);
  for (const entry of entries) {
    const input = read(entry.file);
    const shared = validate(input);
    const checked = validateKdocDocument(input);
    const forward = kdocToTiptap(input);
    assert.equal(checked.ok, shared.verdict === "valid", entry.file);
    assert.equal(forward.ok, shared.verdict === "valid", entry.file);
    if (forward.ok) {
      assert.deepEqual(get(tiptapToKdoc(forward.value)), input, entry.file);
    } else {
      assert(forward.issues.length > 0, entry.file);
    }
  }

  // Round-trip top-level section without empty attrs and documentInclude with optional attrs omitted.
  const sectionEditor = editor([
    {
      type: "section",
      attrs: { id: "rt-sec-1" },
      content: [
        {
          type: "documentInclude",
          attrs: { id: "rt-inc-1", documentId: "doc-mod-1" },
        },
        { type: "paragraph", attrs: { id: "rt-p-1" } },
      ],
    },
  ]);
  const sectionKdoc = get(tiptapToKdoc(sectionEditor));
  assert.equal("attrs" in sectionKdoc.content[0], false);
  assert.deepEqual(sectionKdoc.content[0].content![0], {
    type: "documentInclude",
    id: "rt-inc-1",
    attrs: { documentId: "doc-mod-1" },
  });
  assert.deepEqual(get(kdocToTiptap(sectionKdoc)), {
    type: "doc",
    content: [
      {
        type: "section",
        attrs: { id: "rt-sec-1" },
        content: [
          {
            type: "documentInclude",
            attrs: { id: "rt-inc-1", documentId: "doc-mod-1" },
          },
          { type: "paragraph", attrs: { id: "rt-p-1" }, content: [] },
        ],
      },
    ],
  });

  // Extra attrs on section, empty section, nested section, and out-of-range documentInclude fail closed.
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "section",
          attrs: { id: "bad-sec-attr", title: "Forbidden" },
          content: [{ type: "paragraph", attrs: { id: "bsa-p" } }],
        },
      ]),
    ),
    "/content/0/attrs/title",
    "unexpected_property",
  );
  rejected(
    tiptapToKdoc(
      editor([{ type: "section", attrs: { id: "empty-sec" }, content: [] }]),
    ),
    "/content/0/content",
  );
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "section",
          attrs: { id: "outer-sec" },
          content: [
            {
              type: "section",
              attrs: { id: "inner-sec" },
              content: [{ type: "paragraph", attrs: { id: "in-p" } }],
            },
          ],
        },
      ]),
    ),
    "/content/0/content/0/type",
  );
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "documentInclude",
          attrs: { id: "bad-inc-off", documentId: "doc-1", headingOffset: 6 },
        },
      ]),
    ),
    "/content/0/attrs/headingOffset",
  );
  rejected(
    tiptapToKdoc(
      editor([
        {
          type: "documentInclude",
          attrs: { id: "bad-inc-rev", documentId: "doc-1", revision: 0 },
        },
      ]),
    ),
    "/content/0/attrs/revision",
  );
});
