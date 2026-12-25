import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_INCLUDE_DEPTH,
  kdocToHtml,
  kdocToHtmlAsync,
  normalizeKdocNesting,
  renderKdocHtml,
  renderKdocToMarkdown,
  extractKdocSummary,
  type KDocNode,
  type KdocIncludeResolution,
} from "../src/index.ts";

test("renders section wrapper and exempts section from 3-layer structural nesting budget", () => {
  const nodes: KDocNode[] = [
    {
      type: "section",
      id: "sec-1",
      content: [
        {
          type: "callout",
          id: "c-1",
          attrs: { kind: "info" },
          content: [
            {
              type: "details",
              id: "d-1",
              attrs: { summary: "More" },
              content: [
                {
                  type: "blockquote",
                  id: "bq-1",
                  content: [
                    {
                      type: "paragraph",
                      id: "p-1",
                      content: [{ type: "text", text: "Inside 3 layers" }],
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

  let seq = 0;
  const normalized = normalizeKdocNesting(nodes, () => `gen-${++seq}`);
  assert.equal(normalized.events.length, 0);
  assert.equal(normalized.nodes[0]?.type, "section");

  const html = renderKdocHtml(nodes);
  assert.match(
    html,
    /^<section id="sec-1" data-block-id="sec-1" class="kdoc-section"><aside id="c-1"/,
  );
  assert.match(html, /Inside 3 layers/);
  assert.match(html, /<\/section>$/);

  const md = renderKdocToMarkdown(nodes);
  assert.match(md, /^> \[!NOTE\]/);
  assert.match(md, /Inside 3 layers/);
  assert.ok(!md.includes("<section"));
});

test("expands documentInclude with headingOffset, continuous heading numbering, duplicate-id safety, cycle detection, and MAX_INCLUDE_DEPTH=16", async () => {
  assert.equal(MAX_INCLUDE_DEPTH, 16);

  const docs: Record<string, KdocIncludeResolution> = {
    "mod-a": {
      title: "Module A",
      isLive: true,
      content: [
        {
          type: "heading",
          id: "mod-h1",
          attrs: { level: 1, numbering: true },
          content: [{ type: "text", text: "Included Heading" }],
        },
        {
          type: "paragraph",
          id: "mod-p1",
          content: [{ type: "text", text: "Included body" }],
        },
      ],
    },
    "secret-doc": {
      title: "TOP SECRET TITLE",
      isLive: true,
      unavailableReason: "forbidden",
      content: [
        {
          type: "paragraph",
          id: "sec-p",
          content: [{ type: "text", text: "SECRET CONTENT" }],
        },
      ],
    },
    "cyc-a": {
      title: "Cycle A",
      isLive: true,
      content: [
        {
          type: "documentInclude",
          id: "to-b",
          attrs: { documentId: "cyc-b" },
        },
      ],
    },
    "cyc-b": {
      title: "Cycle B",
      isLive: true,
      content: [
        {
          type: "documentInclude",
          id: "to-a",
          attrs: { documentId: "cyc-a" },
        },
      ],
    },
  };

  for (let i = 1; i <= 18; i += 1) {
    docs[`d-${i}`] = {
      title: `Depth ${i}`,
      isLive: true,
      content:
        i < 18
          ? [
              {
                type: "paragraph",
                id: `dp-${i}`,
                content: [{ type: "text", text: `Level ${i}` }],
              },
              {
                type: "documentInclude",
                id: `di-${i}`,
                attrs: { documentId: `d-${i + 1}` },
              },
            ]
          : [
              {
                type: "paragraph",
                id: `dp-${i}`,
                content: [{ type: "text", text: `Level ${i}` }],
              },
            ],
    };
  }

  const rootNodes: KDocNode[] = [
    {
      type: "heading",
      id: "top-h1",
      attrs: { level: 1, numbering: true },
      content: [{ type: "text", text: "Intro" }],
    },
    {
      type: "documentInclude",
      id: "inc-1",
      attrs: { documentId: "mod-a", headingOffset: 1 },
    },
    {
      type: "documentInclude",
      id: "inc-2",
      attrs: { documentId: "mod-a", headingOffset: 1 },
    },
    {
      type: "heading",
      id: "top-h2",
      attrs: { level: 2, numbering: true },
      content: [{ type: "text", text: "After" }],
    },
    {
      type: "documentInclude",
      id: "inc-secret",
      attrs: { documentId: "secret-doc" },
    },
    {
      type: "documentInclude",
      id: "inc-cycle",
      attrs: { documentId: "cyc-a" },
    },
    {
      type: "documentInclude",
      id: "inc-depth",
      attrs: { documentId: "d-1" },
    },
  ];

  const resolveInclude = (_blockId: string, attrs: Record<string, unknown>) =>
    docs[String(attrs.documentId)] ?? null;

  const html = renderKdocHtml(rootNodes, {
    context: { resolveInclude },
  });

  // headingOffset=1 turns included h1 into h2 and integrates into main numbering (1 -> 1.1 -> 1.2 -> 1.3).
  assert.match(html, /<span class="kdoc-heading-number">1<\/span>Intro/);
  assert.match(
    html,
    /<h2 class="kdoc-heading kdoc-h2" data-heading-numbering="true"><span class="kdoc-heading-number">1\.1<\/span>Included Heading<\/h2>/,
  );
  assert.match(
    html,
    /<h2 class="kdoc-heading kdoc-h2" data-heading-numbering="true"><span class="kdoc-heading-number">1\.2<\/span>Included Heading<\/h2>/,
  );
  assert.match(html, /<span class="kdoc-heading-number">1\.3<\/span>After/);

  // Reused module does not emit duplicate DOM id attributes.
  assert.equal((html.match(/id="mod-h1"/g) ?? []).length, 0);

  // Forbidden / cycle / max_depth degrade neutrally without leaking titles or secret bodies.
  assert.ok(!html.includes("TOP SECRET TITLE"));
  assert.ok(!html.includes("SECRET CONTENT"));
  assert.match(
    html,
    /<div id="inc-secret" data-block-id="inc-secret" class="kdoc-missing">/,
  );
  // Depth 16 renders, depth 17 is truncated to .kdoc-missing.
  assert.ok(html.includes("Level 16"));
  assert.ok(!html.includes("Level 17"));
  assert.ok(html.includes('class="kdoc-missing"'));

  // includeEmbeddedHeadings: false keeps main numbering independent (1 -> 1.1).
  const isolatedHtml = renderKdocHtml(rootNodes.slice(0, 4), {
    includeEmbeddedHeadings: false,
    context: { resolveInclude },
  });
  assert.match(
    isolatedHtml,
    /<span class="kdoc-heading-number">1\.1<\/span>After/,
  );

  // kdocToHtml & kdocToHtmlAsync forward resolveInclude cleanly.
  const asyncHtml = await kdocToHtmlAsync(rootNodes.slice(0, 2), {
    context: { resolveInclude },
  });
  assert.match(asyncHtml, /Included body/);
  assert.equal(
    kdocToHtml(rootNodes.slice(0, 2), { context: { resolveInclude } }),
    asyncHtml,
  );

  // Markdown expansion respects headingOffset, neutral unavailability, and summary skips documentInclude.
  const md = renderKdocToMarkdown(
    [
      rootNodes[1],
      rootNodes[4],
      {
        type: "documentInclude",
        id: "inc-unresolved",
        attrs: { documentId: "offline-doc", revision: 2, blockId: "s1" },
      },
    ],
    { context: { resolveInclude } },
  );
  assert.match(md, /## 1\.1 Included Heading|## Included Heading/);
  assert.ok(!md.includes("TOP SECRET TITLE"));
  assert.match(md, /> \[此展开引用不可用。\]/);
  assert.match(md, /> \[文档展开: offline-doc@2#s1\]/);

  const summary = extractKdocSummary(
    [
      {
        type: "section",
        id: "sum-sec",
        content: [
          {
            type: "paragraph",
            id: "sum-p",
            content: [{ type: "text", text: "Visible summary" }],
          },
          rootNodes[1],
        ],
      },
    ],
    { context: { resolveInclude } },
  );
  assert.equal(summary, "Visible summary");
});

test("applies decorateBlock hook safely escaping className and attrs while blocking event handlers", () => {
  const nodes: KDocNode[] = [
    {
      type: "section",
      id: "s1",
      content: [
        {
          type: "paragraph",
          id: "p1",
          content: [{ type: "text", text: "Hello" }],
        },
      ],
    },
    {
      type: "divider",
      id: "hr1",
    },
  ];

  const html = renderKdocHtml(nodes, {
    decorateBlock: (node) => {
      if (node.type === "section") {
        return {
          className: 'req-locked "injected',
          attrs: {
            "data-owner": 'alice" onclick="evil()',
            onclick: "alert(1)",
            "bad attr": "ignored",
          },
          headerHtml: '<span class="badge">Locked</span>',
          footerHtml: '<span class="meta">v2</span>',
        };
      }
      if (node.type === "divider") {
        return {
          className: "sep-custom",
          headerHtml: "<span>before</span>",
        };
      }
      return null;
    },
  });

  assert.match(html, /class="kdoc-section req-locked"/);
  assert.ok(!html.includes('injected"'));
  assert.ok(!html.includes(' onclick="alert(1)"'));
  assert.ok(!html.includes("bad attr"));
  assert.match(html, /data-owner="alice&quot; onclick=&quot;evil\(\)"/);
  assert.match(
    html,
    /<div class="kdoc-block-header"><span class="badge">Locked<\/span><\/div>/,
  );
  assert.match(
    html,
    /<div class="kdoc-block-footer"><span class="meta">v2<\/span><\/div><\/section>/,
  );
  assert.match(
    html,
    /<div class="kdoc-block-decorated"><div class="kdoc-block-header"><span>before<\/span><\/div><hr id="hr1" data-block-id="hr1" class="kdoc-divider sep-custom" \/><\/div>/,
  );
});
