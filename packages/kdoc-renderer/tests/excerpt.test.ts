import { test } from "node:test";
import assert from "node:assert/strict";
import {
  renderKdocHtml,
  type KDocNode,
  type KdocRenderContext,
} from "../src/index.ts";

const text = (value: string, marks?: KDocNode["marks"]): KDocNode => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

const documentRef = (id = "ref-1", documentId = "doc-target"): KDocNode => ({
  type: "documentRef",
  id,
  attrs: { documentId, blockId: "b-1" },
});

const excerptTarget = (overrides: Record<string, unknown> = {}) => ({
  documentId: "doc-target",
  revision: 3,
  locale: "zh-CN",
  title: "目标文档",
  blockId: "b-1",
  content: [
    {
      type: "paragraph",
      id: "b-1",
      content: [text("冻结摘录内容")],
    },
  ] as KDocNode[],
  ...overrides,
});

const availableContext = (
  href?: string,
  target = excerptTarget(),
): KdocRenderContext => ({
  resolveExcerpt: () => ({ available: true, target, href }),
});

test("an available excerpt renders a marker with an accessible floating layer", () => {
  const html = renderKdocHtml([documentRef()], {
    context: availableContext("/en/v1/target#b-1"),
  });
  assert.match(
    html,
    /<div id="ref-1" data-block-id="ref-1" class="kdoc-ref-wrapper">/,
  );
  assert.match(
    html,
    /<button type="button" class="kdoc-ref-marker" aria-haspopup="dialog" aria-expanded="false" aria-controls="kdoc-ref-popover-ref-1">/,
  );
  assert.match(html, /<span class="kdoc-ref-badge">段落引用<\/span>/);
  assert.match(html, /<span class="kdoc-ref-title">目标文档<\/span>/);
  assert.match(html, /<span class="kdoc-ref-preview">冻结摘录内容<\/span>/);
  assert.match(
    html,
    /<div id="kdoc-ref-popover-ref-1" class="kdoc-ref-popover" role="dialog" aria-label="引用内容：目标文档" tabindex="-1" hidden>/,
  );
  assert.match(html, /已批准修订 #3 · zh-CN/);
  assert.match(
    html,
    /<a class="kdoc-ref-open" href="\/en\/v1\/target#b-1">打开原文<\/a>/,
  );
  // Frozen content is rendered, but without entering the page id space.
  assert.ok(html.includes('<p class="kdoc-p">冻结摘录内容</p>'));
  assert.equal(
    (html.match(/ id="/g) ?? []).length,
    2,
    "wrapper + popover only",
  );
  assert.equal((html.match(/data-block-id="/g) ?? []).length, 1);
  assert.ok(!html.includes('id="b-1"'));
  assert.ok(!html.includes('data-block-id="b-1"'));
});

test("an unavailable excerpt is a neutral placeholder without target identity", () => {
  const html = renderKdocHtml([documentRef()], {
    context: {
      resolveExcerpt: () => ({
        available: false,
        // A host bug must not leak identity through an unavailable entry.
        target: excerptTarget({ title: "隐藏目标", documentId: "doc-hidden" }),
      }),
      resolveDocument: () => ({ href: "/leak", title: "隐藏目标" }),
    },
  });
  assert.match(
    html,
    /<div id="ref-1" data-block-id="ref-1" class="kdoc-missing">段落摘录不可用。<\/div>/,
  );
  assert.ok(!html.includes("doc-hidden"));
  assert.ok(!html.includes("隐藏目标"));
  assert.ok(!html.includes("kdoc-ref-marker"));
  assert.ok(!html.includes("kdoc-ref-popover"));
});

test("a missing excerpt falls back to the V1 related-document card only when resolved", () => {
  const html = renderKdocHtml([documentRef()], {
    context: {
      resolveExcerpt: () => null,
      resolveDocument: () => ({ href: "/en/v1/old", title: "历史目标" }),
    },
  });
  assert.match(html, /class="kdoc-ref-card" href="\/en\/v1\/old"/);
  assert.match(html, /<span class="kdoc-ref-badge">相关文档<\/span>/);
  assert.match(html, /<span class="kdoc-ref-title">历史目标<\/span>/);

  const unresolved = renderKdocHtml([documentRef()], {
    context: { resolveExcerpt: () => null, resolveDocument: () => null },
  });
  assert.equal((unresolved.match(/class="kdoc-missing"/g) ?? []).length, 1);
  assert.ok(unresolved.includes("固定文档引用不可用。"));
});

test("an available excerpt wins over the V1 card and escapes every value", () => {
  const context: KdocRenderContext = {
    resolveExcerpt: () => ({
      available: true,
      target: excerptTarget({
        title: '<script>alert("title")</script>',
        content: [
          {
            type: "paragraph",
            id: "b-1",
            content: [text('<img src=x onerror="alert(1)">')],
          },
        ],
      }),
      href: "javascript:alert(1)",
    }),
    resolveDocument: () => ({ href: "/v1", title: "V1 卡片" }),
  };
  const html = renderKdocHtml([documentRef()], { context });
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  assert.ok(!html.includes("javascript:"));
  assert.ok(!html.includes("打开原文"));
  assert.ok(!html.includes("V1 卡片"));
});

test("excerpt content never generates jumps or duplicate ids", () => {
  const content: KDocNode[] = [
    {
      type: "paragraph",
      id: "b-1",
      content: [
        text("链接文字", [
          { type: "link", attrs: { href: "https://example.com" } },
          {
            type: "documentLink",
            attrs: { occurrenceId: "occ-1", documentId: "doc-other" },
          },
        ]),
      ],
    },
  ];
  const context: KdocRenderContext = {
    resolveExcerpt: () => ({
      available: true,
      target: excerptTarget({ content }),
    }),
    resolveDocument: () => ({ href: "/should-not-appear", title: "别的文档" }),
  };
  const html = renderKdocHtml([documentRef()], { context });
  assert.ok(!html.includes('<a class="kdoc-link"'));
  assert.ok(!html.includes("example.com"));
  assert.ok(!html.includes("/should-not-appear"));
  assert.ok(html.includes("链接文字"));
});

test("multiple markers keep unique popover ids and id prefixes", () => {
  const html = renderKdocHtml([documentRef("ref-1"), documentRef("ref-2")], {
    context: availableContext(),
    idPrefix: "preview-block-",
  });
  const controls = [...html.matchAll(/aria-controls="([^"]+)"/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(controls, [
    "preview-block-kdoc-ref-popover-ref-1",
    "preview-block-kdoc-ref-popover-ref-2",
  ]);
  assert.equal(new Set(controls).size, 2);
  for (const id of controls) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.includes('id="preview-block-ref-1"'));
});

test("a local block link degrades to author text when the anchor is missing", () => {
  const body: KDocNode[] = [
    {
      type: "paragraph",
      id: "p-1",
      content: [
        text("跳到章节", [{ type: "link", attrs: { href: "#missing-block" } }]),
      ],
    },
  ];
  const missing = renderKdocHtml(body, { blockHref: () => undefined });
  assert.ok(!missing.includes("href="));
  assert.ok(missing.includes("跳到章节"));

  const present = renderKdocHtml(body, {
    blockHref: (blockId) => `#${blockId}`,
  });
  assert.ok(present.includes('href="#missing-block"'));
});

test("emitBlockIds suppresses data-block-id together with emitIds", () => {
  const html = renderKdocHtml([documentRef()], {
    context: availableContext(),
    emitIds: false,
    emitBlockIds: false,
  });
  assert.equal((html.match(/data-block-id="/g) ?? []).length, 0);
  assert.ok(html.includes('aria-expanded="false"'));
  assert.ok(html.includes('id="kdoc-ref-popover-ref-1"'));
});
