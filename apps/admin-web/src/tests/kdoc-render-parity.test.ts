// P2-T034: editor DOM spec parity with the shared KDoc renderer.
//
// The editor keeps ProseMirror for editing, so its block DOM is defined by
// node specs rather than by renderKdocHtml. This test pins the shared class
// vocabulary and the static shells (code bar, callout title/body, tab label,
// details summary) so the editor cannot drift from the other surfaces again.
// Image/attachment leaves are covered by their NodeViews and the shared CSS
// alignment; their no-context fallback is intentionally a missing card.

import fs from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode, DOMOutputSpec } from "@tiptap/pm/model";
import { kdocToTiptap, type KDocNode } from "@docfabric/kdoc-tiptap";
import { renderKdocHtml } from "@docfabric/kdoc-renderer";
import { createEditorExtensions } from "@docfabric/kdoc-editor/core";

const schema = getSchema(createEditorExtensions());

const pmNodeOf = (kdoc: KDocNode): ProseMirrorNode => {
  const converted = kdocToTiptap({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [kdoc],
  });
  assert.equal(
    converted.ok,
    true,
    converted.ok ? undefined : JSON.stringify(converted.issues),
  );
  if (!converted.ok) throw new Error("adapter failed");
  return schema.nodeFromJSON({
    type: "doc",
    content: converted.value.content,
  }).firstChild!;
};

const specOf = (node: ProseMirrorNode): DOMOutputSpec =>
  node.type.spec.toDOM!(node);

/** Render a DOMOutputSpec to an HTML-ish string (enough for class checks). */
const specHtml = (spec: DOMOutputSpec): string => {
  if (typeof spec === "string") return spec;
  if ((spec as unknown) === 0) return "";
  if (Array.isArray(spec)) {
    const [tag, attrs, ...children] = spec as [
      string,
      Record<string, unknown> | 0 | string,
      ...unknown[],
    ];
    if (attrs === 0 || typeof attrs === "string")
      return `<${tag}>${specHtml(attrs as unknown as DOMOutputSpec)}${children
        .map((child) => specHtml(child as DOMOutputSpec))
        .join("")}</${tag}>`;
    const attrText = Object.entries(attrs)
      .map(([name, value]) => ` ${name}="${String(value)}"`)
      .join("");
    return `<${tag}${attrText}>${children
      .map((child) => specHtml(child as DOMOutputSpec))
      .join("")}</${tag}>`;
  }
  return "";
};

const staticHtml = (kdoc: KDocNode): string =>
  renderKdocHtml([kdoc], { emitIds: false });

const classesOf = (html: string): string[] =>
  [...html.matchAll(/class="([^"]+)"/g)]
    .flatMap((match) => match[1].split(/\s+/))
    // P3-T040: `tok-*` are inline lexical syntax-highlight spans emitted inside
    // `.kdoc-code-text` during rendering rather than ProseMirror block/mark classes.
    .filter((name) => Boolean(name) && !name.startsWith("tok-"));

const editorClassesOf = (node: ProseMirrorNode): Set<string> => {
  const classes = new Set<string>();
  const visit = (current: ProseMirrorNode) => {
    if (current.isText) {
      for (const mark of current.marks) {
        const markSpec = mark.type.spec.toDOM?.(mark, true);
        if (markSpec)
          for (const name of classesOf(specHtml(markSpec as DOMOutputSpec)))
            classes.add(name);
      }
      return;
    }
    const spec = current.type.spec.toDOM?.(current);
    if (spec) for (const name of classesOf(specHtml(spec))) classes.add(name);
    current.content.forEach(visit);
  };
  visit(node);
  return classes;
};

const assertClassParity = (kdoc: KDocNode) => {
  const editorClasses = editorClassesOf(pmNodeOf(kdoc));
  const staticClasses = new Set(classesOf(staticHtml(kdoc)));
  for (const name of staticClasses) {
    assert.ok(
      editorClasses.has(name),
      `editor misses shared class "${name}" for ${kdoc.type}`,
    );
  }
};

test("block class vocabulary matches the shared renderer", () => {
  const cases: KDocNode[] = [
    { type: "paragraph", id: "p1", content: [{ type: "text", text: "x" }] },
    {
      type: "heading",
      id: "h1",
      attrs: { level: 2 },
      content: [{ type: "text", text: "x" }],
    },
    {
      type: "blockquote",
      id: "q1",
      content: [
        { type: "paragraph", id: "p2", content: [{ type: "text", text: "x" }] },
      ],
    },
    {
      type: "callout",
      id: "c1",
      attrs: { kind: "tip" },
      content: [
        { type: "paragraph", id: "p3", content: [{ type: "text", text: "x" }] },
      ],
    },
    {
      type: "codeBlock",
      id: "code1",
      attrs: { language: "ts" },
      content: [{ type: "text", text: "const a = 1;" }],
    },
    {
      type: "bulletList",
      id: "ul1",
      content: [
        {
          type: "listItem",
          id: "li1",
          content: [
            {
              type: "paragraph",
              id: "p4",
              content: [{ type: "text", text: "x" }],
            },
          ],
        },
      ],
    },
    {
      type: "orderedList",
      id: "ol1",
      attrs: { start: 2 },
      content: [
        {
          type: "listItem",
          id: "li2",
          content: [
            {
              type: "paragraph",
              id: "p5",
              content: [{ type: "text", text: "x" }],
            },
          ],
        },
      ],
    },
    {
      type: "taskList",
      id: "tl1",
      content: [
        {
          type: "taskItem",
          id: "ti1",
          attrs: { checked: true },
          content: [
            {
              type: "paragraph",
              id: "p6",
              content: [{ type: "text", text: "x" }],
            },
          ],
        },
      ],
    },
    {
      type: "steps",
      id: "st1",
      content: [
        {
          type: "step",
          id: "sp1",
          content: [
            {
              type: "paragraph",
              id: "p7",
              content: [{ type: "text", text: "x" }],
            },
          ],
        },
      ],
    },
    {
      type: "tabs",
      id: "tb1",
      content: [
        {
          type: "tab",
          id: "tab1",
          attrs: { label: "L" },
          content: [
            {
              type: "paragraph",
              id: "p8",
              content: [{ type: "text", text: "x" }],
            },
          ],
        },
      ],
    },
    {
      type: "details",
      id: "d1",
      attrs: { summary: "S" },
      content: [
        { type: "paragraph", id: "p9", content: [{ type: "text", text: "x" }] },
      ],
    },
    { type: "divider", id: "hr1" },
    {
      type: "table",
      id: "t1",
      content: [
        {
          type: "tableRow",
          id: "r1",
          content: [
            {
              type: "tableHeader",
              id: "th1",
              attrs: { colwidth: [100] },
              content: [
                {
                  type: "paragraph",
                  id: "p10",
                  content: [{ type: "text", text: "x" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ];
  for (const kdoc of cases) assertClassParity(kdoc);
});

test("code block, callout, tab and details keep their static shells", () => {
  const code = specHtml(
    specOf(
      pmNodeOf({
        type: "codeBlock",
        id: "code1",
        attrs: { language: "ts" },
        content: [{ type: "text", text: "code" }],
      }),
    ),
  );
  assert.match(code, /kdoc-code-bar/);
  assert.match(code, /kdoc-code-lang/);
  assert.match(code, /data-copy-code/);
  assert.match(code, /kdoc-code-scroll/);
  assert.match(code, /kdoc-code-text/);

  const callout = specHtml(
    specOf(
      pmNodeOf({
        type: "callout",
        id: "c1",
        attrs: { kind: "warning" },
        content: [
          {
            type: "paragraph",
            id: "p1",
            content: [{ type: "text", text: "x" }],
          },
        ],
      }),
    ),
  );
  assert.match(callout, /kdoc-callout-title/);
  assert.match(callout, /警告/);
  assert.match(callout, /kdoc-callout-body/);

  const tabs = pmNodeOf({
    type: "tabs",
    id: "tb1",
    content: [
      {
        type: "tab",
        id: "tab1",
        attrs: { label: "标签" },
        content: [
          {
            type: "paragraph",
            id: "p1",
            content: [{ type: "text", text: "x" }],
          },
        ],
      },
    ],
  });
  const tab = specHtml(specOf(tabs.content.firstChild!));
  assert.match(tab, /kdoc-tab-label/);

  const details = specHtml(
    specOf(
      pmNodeOf({
        type: "details",
        id: "d1",
        attrs: { summary: "展开" },
        content: [
          {
            type: "paragraph",
            id: "p1",
            content: [{ type: "text", text: "x" }],
          },
        ],
      }),
    ),
  );
  assert.match(details, /kdoc-details-summary/);

  const math = specHtml(
    specOf(
      pmNodeOf({
        type: "mathBlock",
        id: "m1",
        attrs: { latex: "E = mc^2", align: "left" },
      }),
    ),
  );
  assert.match(math, /kdoc-math-block/);
  assert.match(math, /data-math-align="left"/);

  const mermaid = specHtml(
    specOf(
      pmNodeOf({
        type: "mermaidBlock",
        id: "mmd1",
        attrs: { code: "flowchart LR\n  A --> B", align: "left" },
      }),
    ),
  );
  assert.match(mermaid, /kdoc-mermaid-block/);
  assert.match(mermaid, /data-mermaid-align="left"/);
});

test("mention is a neutral @ chip in the editor too", () => {
  const mention = schema.nodes.mention.create({ userId: "user-9" });
  const spec = specOf(mention) as [string, Record<string, unknown>, string];
  assert.equal(spec[0], "span");
  assert.equal(spec[1].class, "kdoc-mention");
  assert.equal(spec[2], "@");
  // 编辑期的 title 是作者悬停辨识，不改变可见正文；可见文本只有 @。
  assert.ok(!String(spec[2]).includes("user-9"));
});

test("mark classes match the shared renderer", () => {
  const paragraph = pmNodeOf({
    type: "paragraph",
    id: "p1",
    content: [
      { type: "text", text: "a", marks: [{ type: "code" }] },
      { type: "text", text: "b", marks: [{ type: "highlight" }] },
      {
        type: "text",
        text: "c",
        marks: [{ type: "link", attrs: { href: "https://example.com" } }],
      },
      {
        type: "text",
        text: "d",
        marks: [{ type: "textStyle", attrs: { color: "#123456" } }],
      },
    ],
  });
  const children = paragraph.content.content;
  const specs = children.map(
    (child) =>
      child.marks[0].type.spec.toDOM!(child.marks[0], true) as [
        string,
        Record<string, unknown>,
        0,
      ],
  );
  assert.equal(specs[0][1].class, "kdoc-inline-code");
  assert.equal(specs[1][1].class, "kdoc-mark");
  assert.equal(specs[2][1].class, "kdoc-link");
  assert.equal(specs[3][1].class, "kdoc-text-style");
});

test("editor table spec outputs .kdoc-table-scroll > .kdoc-table > tbody matching static renderer", () => {
  const tableNode = pmNodeOf({
    type: "table",
    id: "tbl-dom",
    content: [
      {
        type: "tableRow",
        id: "tr-1",
        content: [
          {
            type: "tableCell",
            id: "td-1",
            content: [
              {
                type: "paragraph",
                id: "tp-1",
                content: [{ type: "text", text: "cell" }],
              },
            ],
          },
        ],
      },
    ],
  });
  const spec = specOf(tableNode) as [
    string,
    Record<string, unknown>,
    [string, Record<string, unknown>, [string, number]],
  ];
  assert.equal(spec[0], "div");
  assert.equal(spec[1].class, "kdoc-table-scroll");
  assert.equal(spec[2][0], "table");
  assert.equal(spec[2][1].class, "kdoc-table");
  assert.equal(spec[2][1]["data-block-id"], "tbl-dom");
  assert.equal(spec[2][2][0], "tbody");
  assert.equal(spec[2][2][1], 0);
});

test("shared stylesheet tokens, container collapse, cell flow and editor caption overrides match standard", () => {
  const rendererCss = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-renderer/src/styles.css",
      import.meta.url,
    ),
    "utf8",
  );
  for (const token of [
    "--kdoc-gap-flow: 1rem;",
    "--kdoc-gap-block: 1.25rem;",
    "--kdoc-gap-section: 1.75rem;",
    "--kdoc-gap-cell-flow: 0.5rem;",
  ]) {
    assert.ok(
      rendererCss.includes(token),
      `renderer styles.css missing spacing token: ${token}`,
    );
  }
  assert.match(
    rendererCss,
    /\.kdoc-body \.kdoc-p \{\s*margin: 0 0 var\(--kdoc-gap-flow\);/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body \.kdoc-image \{\s*margin: var\(--kdoc-gap-block\) 0;\s*line-height: 0;\s*text-align: left;/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body figure\.kdoc-image \{[^}]*display: flex;[^}]*flex-direction: column;[^}]*align-items: center;[^}]*width: fit-content;[^}]*max-width: 100%;/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body \.kdoc-image-img \{\s*display: block;/,
  );
  assert.doesNotMatch(
    rendererCss,
    /\.kdoc-body \.kdoc-image-img \{[^}]*border:/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body \.kdoc-image-caption \{[^}]*text-align: center;/,
  );
  assert.doesNotMatch(
    rendererCss,
    /\.kdoc-body \.kdoc-mermaid-block \{[^}]*border:/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body \.kdoc-drawing-surface \{[^}]*border: 1px solid transparent;[^}]*background: transparent;/,
  );
  assert.match(
    rendererCss,
    /\[data-mode="dark"\] \.kdoc-body \.kdoc-drawing-surface[\s\S]*?background: #f8fafc;/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body \.kdoc-table-scroll,\s*\n\.kdoc-body \.tableWrapper \{\s*overflow-x: auto;\s*margin: var\(--kdoc-gap-block\) 0;/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body \.kdoc-td > \.kdoc-p,\s*\n\.kdoc-body \.kdoc-th > \.kdoc-p \{\s*margin: 0 0 var\(--kdoc-gap-cell-flow\);/,
  );
  assert.match(
    rendererCss,
    /\.kdoc-body \.kdoc-td > :last-child,\s*\n\.kdoc-body \.kdoc-th > :last-child \{\s*margin-bottom: 0;/,
  );

  const editorCss = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-editor/src/core/styles.css",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    editorCss,
    /\.editor-body\[data-empty="true"\] \.tiptap > p:first-child::before \{[^}]*font-size: inherit;/,
  );
  assert.match(
    editorCss,
    /\.tiptap \.image-block \.image-block-caption:empty \{\s*display: none;/,
  );
  assert.doesNotMatch(
    editorCss,
    /\.tiptap \.image-block \.image-block-caption \{[^}]*(margin-top|min-height)/,
  );
  assert.match(
    editorCss,
    /\.tiptap \.attachment-block \{[^}]*margin: var\(--kdoc-gap-block, 1\.25rem\) 0;/,
  );
  assert.match(
    editorCss,
    /\.tiptap \.attachment-block \.kdoc-attachment \{\s*margin: 0;/,
  );
  assert.match(
    editorCss,
    /\.tiptap:not\(\[contenteditable="false"\]\)[\s\S]*?\.image-block:not\(\.image-block-selected\)[\s\S]*?\.image-figure:hover[\s\S]*?\.image-wrapper\s*\{[^}]*outline:\s*2px solid rgb\(var\(--console-accent-channels,\s*59 130 246\)\s*\/\s*0\.45\);/,
  );
});
