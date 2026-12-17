import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractKdocSummary,
  renderKdocToMarkdown,
  rewriteRouteToMarkdownHref,
} from "../src/markdown.ts";
import type {
  KDocDocument,
  KDocNode,
  KdocRenderContext,
} from "../src/index.ts";

const text = (value: string, marks?: KDocNode["marks"]): KDocNode => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

const p = (...content: KDocNode[]): KDocNode => ({
  type: "paragraph",
  id: "p-1",
  content,
});

test("markdown module is zero-DOM and clean of browser/UI dependencies", () => {
  const srcPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "../src/markdown.ts",
  );
  const source = readFileSync(srcPath, "utf8");
  assert.doesNotMatch(
    source,
    /\b(document|window|HTMLElement|DOMParser|XMLSerializer)\b/,
  );
  assert.doesNotMatch(
    source,
    /from\s+["'](?:react|react-dom|@tiptap\/|@docfabric\/ui|@docfabric\/kdoc-editor|mermaid|katex)/,
  );
});

test("renders headings with P2-E31 multi-level numbering and all inline marks safely", () => {
  const doc: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "h-1",
        attrs: { level: 1, numbering: true },
        content: [text("Overview")],
      },
      {
        type: "heading",
        id: "h-2",
        attrs: { level: 2, numbering: true, numberingStart: 3 },
        content: [text("Details")],
      },
      {
        type: "heading",
        id: "h-3",
        attrs: { level: 3 },
        content: [text("Unnumbered Sub")],
      },
      p(
        text("bold", [{ type: "bold" }]),
        text(" "),
        text("italic", [{ type: "italic" }]),
        text(" "),
        text("strike", [{ type: "strike" }]),
        text(" "),
        text("a`b", [{ type: "code" }]),
        text(" "),
        text("under", [{ type: "underline" }]),
        text(" "),
        text("mark", [{ type: "highlight", attrs: { color: "#fef08a" } }]),
        text(" "),
        text("styled", [{ type: "textStyle", attrs: { color: "#123456" } }]),
        text(" "),
        text("web", [{ type: "link", attrs: { href: "https://example.com" } }]),
        text(" "),
        text("bad", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]),
        text(" "),
        text("anchor", [{ type: "link", attrs: { href: "#h-2" } }]),
        text(" "),
        text("missing-anchor", [
          { type: "link", attrs: { href: "#missing-id" } },
        ]),
        { type: "hardBreak" },
        { type: "mention", attrs: { userId: "secret-user-9" } },
        text(" "),
        { type: "inlineMath", attrs: { latex: "x^2 + y^2" } },
      ),
    ],
  };

  const md = renderKdocToMarkdown(doc, {
    blockHref: (id) => (id === "h-2" ? "#h-2" : undefined),
  });
  assert.ok(md.includes("# 1 Overview"));
  assert.ok(md.includes("## 1.3 Details"));
  assert.ok(md.includes("### Unnumbered Sub"));
  assert.ok(
    md.includes(
      "**bold** *italic* ~~strike~~ `` a`b `` under ==mark== styled [web](https://example.com) bad [anchor](#h-2) missing-anchor  \n@ $x^2 + y^2$",
    ),
    md,
  );
  assert.ok(!md.includes("javascript:"));
  assert.ok(!md.includes("secret-user-9"));
  assert.ok(!md.includes("<u>"));
  assert.ok(!md.includes("#123456"));
});

test("renders lists, tasks, blockquote, divider, codeBlock, mathBlock, mermaidBlock and table", () => {
  const md = renderKdocToMarkdown([
    {
      type: "blockquote",
      id: "bq-1",
      content: [p(text("Quoted line"))],
    },
    {
      type: "divider",
      id: "div-1",
    },
    {
      type: "bulletList",
      id: "ul-1",
      content: [
        {
          type: "listItem",
          id: "li-1",
          content: [
            p(text("Parent")),
            {
              type: "orderedList",
              id: "ol-1",
              attrs: { start: 3 },
              content: [
                {
                  type: "listItem",
                  id: "li-2",
                  content: [p(text("Child three"))],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "taskList",
      id: "tl-1",
      content: [
        {
          type: "taskItem",
          id: "ti-1",
          attrs: { checked: true },
          content: [p(text("Done task"))],
        },
        {
          type: "taskItem",
          id: "ti-2",
          attrs: { checked: false },
          content: [p(text("Open task"))],
        },
      ],
    },
    {
      type: "codeBlock",
      id: "cb-1",
      attrs: { language: "ts" },
      content: [text("const fence = '```';")],
    },
    {
      type: "mathBlock",
      id: "mb-1",
      attrs: { latex: "E = mc^2" },
    },
    {
      type: "mermaidBlock",
      id: "mm-1",
      attrs: { code: "graph TD\n  A --> B" },
    },
    {
      type: "table",
      id: "tbl-1",
      content: [
        {
          type: "tableRow",
          id: "r-1",
          content: [
            {
              type: "tableHeader",
              id: "th-1",
              attrs: { colspan: 2 },
              content: [p(text("Col A|B"))],
            },
            {
              type: "tableHeader",
              id: "th-2",
              content: [p(text("Col C"))],
            },
          ],
        },
        {
          type: "tableRow",
          id: "r-2",
          content: [
            { type: "tableCell", id: "td-1", content: [p(text("1"))] },
            { type: "tableCell", id: "td-2", content: [p(text("2"))] },
            { type: "tableCell", id: "td-3", content: [p(text("3"))] },
          ],
        },
      ],
    },
  ]);

  assert.ok(md.includes("> Quoted line"));
  assert.ok(md.includes("\n---\n"));
  assert.ok(md.includes("- Parent\n\n  3. Child three"));
  assert.ok(md.includes("- [x] Done task\n- [ ] Open task"));
  assert.ok(md.includes("````ts\nconst fence = '```';\n````"));
  assert.ok(md.includes("$$\nE = mc^2\n$$"));
  assert.ok(md.includes("```mermaid\ngraph TD\n  A --> B\n```"));
  assert.ok(
    md.includes("| Col A\\|B |  | Col C |\n| --- | --- | --- |\n| 1 | 2 | 3 |"),
    md,
  );
});

test("renders nested containers: callout, steps, tabs, details, and P2-E31 columns with continuous numbering", () => {
  const md = renderKdocToMarkdown(
    [
      {
        type: "heading",
        id: "h-top",
        attrs: { level: 1, numbering: true },
        content: [text("Intro")],
      },
      {
        type: "columns",
        id: "cols-1",
        attrs: { gap: 16 },
        content: [
          {
            type: "column",
            id: "col-1",
            attrs: { width: 40 },
            content: [
              {
                type: "heading",
                id: "h-c1",
                attrs: { level: 2, numbering: true },
                content: [text("Left Column")],
              },
              {
                type: "callout",
                id: "cal-1",
                attrs: { kind: "warning" },
                content: [p(text("Watch out"))],
              },
            ],
          },
          {
            type: "column",
            id: "col-2",
            attrs: { width: 60 },
            content: [
              {
                type: "heading",
                id: "h-c2",
                attrs: { level: 2, numbering: true },
                content: [text("Right Column")],
              },
              {
                type: "steps",
                id: "st-1",
                content: [
                  { type: "step", id: "stp-1", content: [p(text("First"))] },
                  { type: "step", id: "stp-2", content: [p(text("Second"))] },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "tabs",
        id: "tabs-1",
        content: [
          {
            type: "tab",
            id: "tab-1",
            attrs: { label: "Node.js" },
            content: [p(text("npm install docfabric"))],
          },
          {
            type: "tab",
            id: "tab-2",
            attrs: { label: "Go" },
            content: [p(text("go get docfabric"))],
          },
        ],
      },
      {
        type: "details",
        id: "det-1",
        attrs: { summary: "More info" },
        content: [p(text("Hidden body"))],
      },
    ],
    { locale: "en" },
  );

  assert.ok(md.includes("# 1 Intro"));
  assert.ok(md.includes("## 1.1 Left Column"));
  assert.ok(md.includes("> [!WARNING]\n> Watch out"));
  assert.ok(md.includes("## 1.2 Right Column"));
  assert.ok(md.includes("1. First\n\n2. Second"));
  assert.ok(md.includes("#### Node.js\n\nnpm install docfabric"));
  assert.ok(md.includes("#### Go\n\ngo get docfabric"));
  assert.ok(md.includes("> **More info**\n>\n> Hidden body"));
});

test("renders image, attachment, drawingBlock, embed, apiRef, snippetRef, V2/V3 excerpts and documentLink rewriting", () => {
  const context: KdocRenderContext = {
    resolveImage: (id) =>
      id === "img-ok"
        ? { src: "/_pub/b1/assets/a.png", alt: "Default alt" }
        : null,
    resolveAttachment: (id) =>
      id === "att-ok"
        ? {
            href: "/_pub/b1/assets/spec.pdf",
            name: "spec.pdf",
            mediaType: "application/pdf",
            byteSize: 4096,
          }
        : null,
    resolveDrawing: (id) =>
      id === "drw-ok"
        ? { src: "/_pub/b1/drawings/d1.svg", title: "Flowchart" }
        : null,
    resolveSnippet: (id) =>
      id === "snp-ok"
        ? {
            content: [p(text("Frozen snippet text"))],
            context: {},
          }
        : null,
    resolveExcerpt: (id) => {
      if (id === "ref-avail") {
        return {
          available: true,
          href: "/s/site/en/v1/target#sec-1",
          target: {
            documentId: "doc_secret_id",
            revision: 7,
            locale: "en",
            title: "Target Guide",
            blockId: "sec-1",
            content: [
              p(
                text("Excerpt body with "),
                text("suppressed link", [
                  { type: "link", attrs: { href: "https://evil.example" } },
                ]),
              ),
            ],
          },
        };
      }
      if (id === "ref-denied") {
        return { available: false };
      }
      return null;
    },
    resolveDocument: (_blockId, attrs, occurrenceId) => {
      if (occurrenceId === "occ-1" || attrs.documentId === "doc-v1") {
        return {
          href: "/s/site/en/v1/guide#overview",
          title: "User Guide",
        };
      }
      return null;
    },
    resolveApiRef: (id) =>
      id === "api-ok"
        ? {
            apiDefinitionId: "api_1",
            operationId: "createOrder",
            method: "post",
            path: "/orders",
            summary: "Create order",
            apiName: "Orders API",
          }
        : null,
  };

  const docLinkMark = {
    type: "documentLink",
    attrs: {
      occurrenceId: "occ-1",
      documentId: "doc_internal_only",
      blockId: "overview",
    },
  };
  const missingDocLinkMark = {
    type: "documentLink",
    attrs: {
      occurrenceId: "occ-missing",
      documentId: "doc_hidden",
      blockId: "hidden-sec",
    },
  };

  const nodes: KDocNode[] = [
    {
      type: "paragraph",
      id: "p-links",
      content: [
        text("Read ", []),
        text("the ", [docLinkMark]),
        text("guide", [{ type: "bold" }, docLinkMark]),
        text(" and ", []),
        text("secret", [missingDocLinkMark]),
      ],
    },
    { type: "image", id: "img-ok", attrs: { assetId: "a-1" } },
    { type: "image", id: "img-miss", attrs: { assetId: "a-missing" } },
    { type: "attachment", id: "att-ok", attrs: { assetId: "a-2" } },
    { type: "attachment", id: "att-miss", attrs: { assetId: "a-missing" } },
    { type: "drawingBlock", id: "drw-ok", attrs: { drawingId: "d-1" } },
    {
      type: "drawingBlock",
      id: "drw-miss",
      attrs: { drawingId: "d-secret", title: "Arch" },
    },
    {
      type: "snippetRef",
      id: "snp-ok",
      attrs: { snippetId: "s-1", revision: 3 },
    },
    {
      type: "snippetRef",
      id: "snp-miss",
      attrs: { snippetId: "s-secret", revision: 9 },
    },
    {
      type: "documentRef",
      id: "ref-avail",
      attrs: { documentId: "doc_secret_id" },
    },
    {
      type: "documentRef",
      id: "ref-denied",
      attrs: { documentId: "doc_denied_id" },
    },
    { type: "documentRef", id: "ref-v1", attrs: { documentId: "doc-v1" } },
    {
      type: "apiRef",
      id: "api-ok",
      attrs: { apiDefinitionId: "api_1", operationId: "createOrder" },
    },
    {
      type: "apiRef",
      id: "api-miss",
      attrs: { apiDefinitionId: "api_hidden", operationId: "hiddenOp" },
    },
    {
      type: "embed",
      id: "emb-ok",
      attrs: { provider: "youtube", resourceId: "abcdefghijk" },
    },
    {
      type: "embed",
      id: "emb-bad",
      attrs: { provider: "unknown", resourceId: "123" },
    },
  ];

  const md = renderKdocToMarkdown(nodes, {
    context,
    locale: "en",
    documentLinkFormat: "markdown",
  });

  assert.ok(
    md.includes(
      "Read [the **guide**](/s/site/en/v1/guide.md#overview) and secret",
    ),
    md,
  );
  assert.ok(md.includes("![Default alt](/_pub/b1/assets/a.png)"));
  assert.ok(md.includes("[This image reference is unavailable.]"));
  assert.ok(
    md.includes(
      "[Attachment: spec.pdf (application/pdf, 4.0 KB)](/_pub/b1/assets/spec.pdf)",
    ),
  );
  assert.ok(md.includes("[This attachment reference is unavailable.]"));
  assert.ok(md.includes("![Flowchart](/_pub/b1/drawings/d1.svg)"));
  assert.ok(md.includes("[Drawing content is unavailable.: Arch]"));
  assert.ok(md.includes("Frozen snippet text"));
  assert.ok(md.includes("> [This fixed reference is unavailable.]"));
  assert.ok(
    md.includes("> **Excerpt: Target Guide** (Approved revision #7 · en)"),
  );
  assert.ok(md.includes("> Excerpt body with suppressed link"));
  assert.ok(!md.includes("https://evil.example"));
  assert.ok(md.includes("> [Open original](/s/site/en/v1/target.md#sec-1)"));
  assert.ok(md.includes("> [The excerpt is unavailable.]"));
  assert.ok(
    md.includes(
      "[Related document: User Guide](/s/site/en/v1/guide.md#overview)",
    ),
  );
  assert.ok(
    md.includes(
      "> **POST** Orders API: `/orders` · createOrder — Create order",
    ),
  );
  assert.ok(
    md.includes(
      "[View on YouTube](https://www.youtube.com/watch?v=abcdefghijk)",
    ),
  );
  assert.ok(md.includes("[This embedded content is not supported.]"));

  // Ensure internal IDs never leak
  for (const secret of [
    "doc_internal_only",
    "doc_hidden",
    "doc_denied_id",
    "d-secret",
    "s-secret",
    "api_hidden",
    "hiddenOp",
  ]) {
    assert.ok(!md.includes(secret), `must not leak ${secret}`);
  }
});

test("rewriteRouteToMarkdownHref handles root, trailing slashes, queries and hashes", () => {
  assert.equal(rewriteRouteToMarkdownHref("/"), "/index.md");
  assert.equal(rewriteRouteToMarkdownHref("/en/v1/guide"), "/en/v1/guide.md");
  assert.equal(
    rewriteRouteToMarkdownHref("/s/docs/en/v1/guide/#sec"),
    "/s/docs/en/v1/guide.md#sec",
  );
  assert.equal(
    rewriteRouteToMarkdownHref("/en/v1/guide.md#sec"),
    "/en/v1/guide.md#sec",
  );
  assert.equal(
    rewriteRouteToMarkdownHref("https://example.com/a"),
    "https://example.com/a",
  );
});

test("extractKdocSummary prefers prose over headings, expands snippets, skips code blocks, and caps length", () => {
  const nodes: KDocNode[] = [
    {
      type: "heading",
      id: "h1",
      attrs: { level: 1 },
      content: [text("Document Title")],
    },
    {
      type: "codeBlock",
      id: "cb1",
      attrs: { language: "bash" },
      content: [text("echo should-be-skipped")],
    },
    {
      type: "snippetRef",
      id: "snp1",
      attrs: { snippetId: "s1", revision: 1 },
    },
    p(
      text("First "),
      text("paragraph", [{ type: "bold" }]),
      text(" with "),
      { type: "inlineMath", attrs: { latex: "E=mc^2" } },
      text(" details."),
    ),
  ];

  const summary = extractKdocSummary(nodes, {
    maxLength: 160,
    context: {
      resolveSnippet: () => ({
        content: [p(text("Snippet lead."))],
        context: {},
      }),
    },
  });
  assert.equal(summary, "Snippet lead. First paragraph with E=mc^2 details.");
  assert.ok(!summary.includes("Document Title"));
  assert.ok(!summary.includes("should-be-skipped"));

  const truncated = extractKdocSummary([p(text("A".repeat(200)))], 140);
  assert.equal(truncated.length, 140);
  assert.ok(truncated.endsWith("…"));

  // Heading fallback when no prose exists
  assert.equal(
    extractKdocSummary([
      {
        type: "heading",
        id: "h-only",
        attrs: { level: 1 },
        content: [text("Only Heading")],
      },
    ]),
    "Only Heading",
  );
  assert.equal(extractKdocSummary([]), "");
});
