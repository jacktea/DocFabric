import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  kdocToTiptap,
  tiptapToKdoc,
  type AdapterResult,
  type KDocDocument,
  type TiptapDocument,
} from "../src/index.ts";
import { nodeSpecs } from "../src/generated/nodes.ts";
// The strict per-version readers stay the version gate the V2 contract names;
// the adapter itself is a V1+V2 reader since P3-T019.
import validateV1 from "../src/generated/validator.js";
import validateV2 from "../src/generated/validator-v2.js";
const { createKDocValidator } = await import(
  "../../../scripts/kdoc-validator.mjs"
);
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
    // P3-T019: the adapter reads V1 and V2. The two future-version fixtures
    // stay invalid to the strict V1 schema (asserted here directly) while the
    // dual reader accepts them as V2; saving them out is the explicit V1
    // projection because they carry no cross-site node or mark.
    const v2Input = input.version === 2;
    const forward = kdocToTiptap(input);
    assert.equal(
      forward.ok,
      entry.expect === "valid" || v2Input,
      JSON.stringify(forward),
    );
    if (v2Input) {
      assert.equal(validateV1(input), false);
      assert.equal(validateV2(input), true);
      const backward = get(tiptapToKdoc(forward.value));
      assert.deepEqual(backward, { ...input, version: 1 });
      assert.deepEqual(get(kdocToTiptap(backward)), forward.value);
    } else if (forward.ok) {
      const backward = get(tiptapToKdoc(forward.value));
      assert.deepEqual(backward, input);
      assert.deepEqual(get(kdocToTiptap(backward)), forward.value);
    } else assert(forward.issues.length);
    assert.deepEqual(input, original);
  });
}

test("rich fixture exercises all 30 node names and 7 Marks, nested IDs and attrs", () => {
  const input = read("rich-document.json");
  const nodes = new Set<string>(),
    marks = new Set<string>();
  const walk = (node: any) => {
    nodes.add(node.type);
    node.marks?.forEach((m: any) => marks.add(m.type));
    node.content?.forEach(walk);
  };
  input.content.forEach(walk);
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

test("V2 cross-site bodies round-trip and project to the explicit V1 save", () => {
  const candidate = JSON.parse(
    readFileSync(
      new URL(
        "../../publication-schema/fixtures/cross-site-v2/candidate.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  for (const source of candidate.sources) {
    const input = source.body;
    assert.equal(validateV1(input), false, "V2 must fail the strict V1 reader");
    assert.equal(validateV2(input), true, "fixture must be valid V2");
    const forward = get(kdocToTiptap(input));
    const backward = get(tiptapToKdoc(forward));
    assert.deepEqual(backward, input);
    assert.deepEqual(get(kdocToTiptap(backward)), forward);
  }
  // Removing every cross-site node and mark yields the explicit V1 projection
  // the stopped-write deployment may save; no implicit version remains.
  const strip = (node: any) => {
    if (Array.isArray(node.marks))
      node.marks = node.marks.filter(
        (mark: any) => mark.type !== "crossSiteDocumentLink",
      );
    if (Array.isArray(node.content))
      node.content = node.content
        .filter((child: any) => child.type !== "crossSiteDocumentRef")
        .map(strip);
    return node;
  };
  const tip = get(kdocToTiptap(candidate.sources[0].body));
  const withoutCrossSite = strip(structuredClone(tip));
  const saved = get(tiptapToKdoc(withoutCrossSite));
  assert.equal(saved.version, 1);
  assert.equal(JSON.stringify(saved).includes("crossSite"), false);
  assert.equal(validateV1(saved), true);
});

test("V2 semantic occurrence rules and the closed attribute envelope fail closed", () => {
  const link = (occurrenceId: string, siteId: string, text = "target") => ({
    type: "text",
    text,
    marks: [
      {
        type: "crossSiteDocumentLink",
        attrs: { occurrenceId, siteId, documentId: "doc-1" },
      },
    ],
  });
  const v2 = (content: unknown[]) => ({
    schema: "kdoc",
    version: 2,
    type: "document",
    content,
  });
  // A run cannot carry both an external link and a cross-site link.
  rejected(
    kdocToTiptap(
      v2([
        {
          type: "paragraph",
          id: "p-1",
          content: [
            {
              type: "text",
              text: "both",
              marks: [
                { type: "link", attrs: { href: "https://example.test" } },
                {
                  type: "crossSiteDocumentLink",
                  attrs: {
                    occurrenceId: "occ-1",
                    siteId: "site-1",
                    documentId: "doc-1",
                  },
                },
              ],
            },
          ],
        },
      ]),
    ),
    "/content/0/content/0/marks/1",
    "schema",
  );
  // One occurrence cannot span two separate ranges.
  rejected(
    kdocToTiptap(
      v2([
        {
          type: "paragraph",
          id: "p-1",
          content: [
            link("occ-1", "site-1"),
            { type: "text", text: " gap " },
            link("occ-1", "site-1"),
          ],
        },
      ]),
    ),
    "/content/0/content/2/marks/0/attrs/occurrenceId",
    "schema",
  );
  // One occurrence cannot silently change its target.
  rejected(
    kdocToTiptap(
      v2([
        {
          type: "paragraph",
          id: "p-1",
          content: [link("occ-1", "site-1"), link("occ-1", "site-2")],
        },
      ]),
    ),
    "/content/0/content/1/marks/0/attrs/occurrenceId",
    "schema",
  );
  // The cross-site attrs stay closed: no project, title, URL or route fields.
  rejected(
    kdocToTiptap(
      v2([
        {
          type: "paragraph",
          id: "p-1",
          content: [
            {
              type: "text",
              text: "x",
              marks: [
                {
                  type: "crossSiteDocumentLink",
                  attrs: {
                    occurrenceId: "occ-1",
                    siteId: "site-1",
                    documentId: "doc-1",
                    projectId: "project-1",
                  },
                },
              ],
            },
          ],
        },
        {
          type: "crossSiteDocumentRef",
          id: "ref-1",
          attrs: { siteId: "site-1", documentId: "doc-1", label: "Label" },
        },
      ]),
    ),
    "/content/0/content/0/marks/0/attrs/projectId",
  );
  // A V1 root cannot carry the cross-site block even when the switch is on.
  rejected(
    kdocToTiptap(
      doc([
        {
          type: "crossSiteDocumentRef",
          id: "ref-1",
          attrs: { siteId: "site-1", documentId: "doc-1", label: "Label" },
        },
      ]),
    ),
    "/content/0/type",
  );
  // A block reference must keep a non-empty author label.
  rejected(
    kdocToTiptap(
      v2([
        {
          type: "crossSiteDocumentRef",
          id: "ref-1",
          attrs: { siteId: "site-1", documentId: "doc-1", label: "" },
        },
      ]),
    ),
    "/content/0/attrs/label",
  );
});
