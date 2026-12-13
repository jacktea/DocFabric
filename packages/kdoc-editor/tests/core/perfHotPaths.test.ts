import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import {
  editorJSON,
  editorExtensions,
  toKdocInput,
} from "../../src/core/extensions.ts";
import {
  headingNumberingKey,
  headingNumberingPlugin,
} from "../../src/core/headingNumbering.ts";
import {
  orderedListNumberingKey,
  orderedListNumberingPlugin,
} from "../../src/core/listNumbering.ts";
import {
  renderStreamingMarkdownToHtml,
  resetStreamingRenderCache,
} from "../../src/core/aiAuthoring.ts";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";

const schema = getSchema(editorExtensions);

const listDoc = (): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "orderedList",
      attrs: { id: "ol_1", start: 1 },
      content: [
        {
          type: "listItem",
          attrs: { id: "li_1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_1" },
              content: [{ type: "text", text: "first" }],
            },
          ],
        },
        {
          type: "listItem",
          attrs: { id: "li_2" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_2" },
              content: [{ type: "text", text: "second" }],
            },
          ],
        },
      ],
    },
    {
      type: "heading",
      attrs: { id: "h_1", level: 2 },
      content: [{ type: "text", text: "Heading" }],
    },
  ],
});

test("list/heading numbering decorations are cached across cursor-only transactions", () => {
  const doc = schema.nodeFromJSON(listDoc());
  const state = EditorState.create({
    schema,
    doc,
    plugins: [orderedListNumberingPlugin(), headingNumberingPlugin()],
  });
  const listDecos = orderedListNumberingKey.getState(state);
  const headingDecos = headingNumberingKey.getState(state);
  assert.ok(listDecos && listDecos !== undefined);
  assert.ok(headingDecos && headingDecos !== undefined);

  const textPos = 2;
  const moved = state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, textPos)),
  );
  assert.equal(orderedListNumberingKey.getState(moved), listDecos);
  assert.equal(headingNumberingKey.getState(moved), headingDecos);

  const inserted = state.apply(state.tr.insertText("x", textPos));
  assert.notEqual(orderedListNumberingKey.getState(inserted), listDecos);
});

test("editorJSON single-pass normalization matches toKdocInput and never mutates editor attrs", () => {
  const sharedCellAttrs = {
    colspan: 1,
    rowspan: 1,
    colwidth: null,
    backgroundColor: null,
    backgroundOpacity: 100,
  };
  const input: JSONContent = {
    type: "doc",
    content: [
      {
        type: "table",
        attrs: { id: "tbl_1", borderOpacity: 100, borderStyle: "solid" },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                attrs: sharedCellAttrs,
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "p_1", align: null, indent: 0 },
                    content: [
                      {
                        type: "text",
                        text: "cell",
                        marks: [
                          { type: "textStyle", attrs: { color: null } },
                          { type: "highlight", attrs: { opacity: 100 } },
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
    ],
  };
  const pristine = structuredClone(input);
  const expected = toKdocInput(structuredClone(input));
  // Editor.getJSON() allocates fresh node objects while node `attrs` stay
  // shared with the live document; simulate that contract.
  const cloneNodes = (node: JSONContent): JSONContent => ({
    ...node,
    ...(node.attrs ? { attrs: node.attrs } : {}),
    ...(node.content ? { content: node.content.map(cloneNodes) } : {}),
  });
  const actual = editorJSON({
    getJSON: () => cloneNodes(input),
  } as unknown as Parameters<typeof editorJSON>[0]);
  assert.deepEqual(actual, expected);
  assert.deepEqual(input, pristine);
  assert.deepEqual(sharedCellAttrs, {
    colspan: 1,
    rowspan: 1,
    colwidth: null,
    backgroundColor: null,
    backgroundOpacity: 100,
  });
});

test("50k-character document keystroke path guards against quadratic regressions (isolated P99 ~5ms)", () => {
  const content: JSONContent[] = [];
  const words = "一段用于测试长文档击键性能的中文内容".repeat(10);
  let totalChars = 0;
  let id = 0;
  while (totalChars < 50_000) {
    const text = words.slice(0, 240);
    totalChars += text.length;
    content.push({
      type: "paragraph",
      attrs: { id: `p_${++id}` },
      content: [{ type: "text", text }],
    });
  }
  const doc: JSONContent = { type: "doc", content };
  // Mirrors editorJSON (fresh tree, shared attrs) plus the session's KDoc
  // validation/adaptation for one keystroke.
  const fakeEditor = {
    getJSON: () => structuredClone(doc),
  } as unknown as Parameters<typeof editorJSON>[0];
  const samples: number[] = [];
  // Warm up JIT/GC before measuring the steady-state keystroke path.
  for (let i = 0; i < 10; i += 1) {
    editorJSON(fakeEditor);
    tiptapToKdoc(editorJSON(fakeEditor));
  }
  for (let i = 0; i < 60; i += 1) {
    const started = performance.now();
    const json = editorJSON(fakeEditor);
    tiptapToKdoc(json);
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  const p99 = samples[Math.floor(samples.length * 0.99) - 1] ?? samples.at(-1)!;
  assert.ok(
    p99 < 250,
    `50k-char keystroke path P99 ${p99.toFixed(2)}ms exceeds 250ms (isolated run measures ~5ms P99; guard against quadratic regressions under shared CI noise)`,
  );
});

test("incremental AI streaming render equals a full re-parse of the same markdown", () => {
  const full = [
    "# Title",
    "",
    "First paragraph with **bold** text.",
    "",
    "- item one",
    "- item two",
    "",
    "```ts",
    "const a = 1;",
    "```",
    "",
    "Last paragraph.",
  ].join("\n");
  resetStreamingRenderCache();
  const expected = renderStreamingMarkdownToHtml(full, true);
  resetStreamingRenderCache();
  let streamed = "";
  const chunks = full.match(/[^\n]+\n?|\n/g) ?? [];
  for (const chunk of chunks) {
    streamed += chunk;
    renderStreamingMarkdownToHtml(streamed, true);
  }
  assert.ok(streamed === full);
  assert.equal(renderStreamingMarkdownToHtml(full, true), expected);
});

test("editorJSON omits undefined attrs (such as image altText) from ProseMirror JSON while preserving null for fail-closed validation", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "image",
        attrs: { id: "img_default_alt", assetId: "ast_1" },
      },
      {
        type: "paragraph",
        attrs: { id: "p_link" },
        content: [
          {
            type: "text",
            text: "doc",
            marks: [
              {
                type: "documentLink",
                attrs: {
                  occurrenceId: "occ_1",
                  documentId: "doc_2",
                  blockId: null,
                },
              },
            ],
          },
        ],
      },
    ],
  });
  const fakeEditor = {
    getJSON: () => doc.toJSON(),
  } as unknown as Parameters<typeof editorJSON>[0];
  const actual = editorJSON(fakeEditor);
  const expected = toKdocInput(doc.toJSON());
  assert.deepEqual(actual, expected);
  assert.equal("altText" in (actual.content?.[0]?.attrs ?? {}), false);
  const kdocRes = tiptapToKdoc(actual);
  assert.equal(kdocRes.ok, true);

  // Explicit null altText must remain unstripped so KDoc adapter fails closed.
  const nullAltInput: JSONContent = {
    type: "doc",
    content: [
      {
        type: "image",
        attrs: { id: "img_null_alt", assetId: "ast_2", altText: null },
      },
    ],
  };
  const nullNormalized = editorJSON({
    getJSON: () => structuredClone(nullAltInput),
  } as unknown as Parameters<typeof editorJSON>[0]);
  assert.equal(nullNormalized.content?.[0]?.attrs?.altText, null);
  const nullKdocRes = tiptapToKdoc(nullNormalized);
  assert.equal(nullKdocRes.ok, false);
});
