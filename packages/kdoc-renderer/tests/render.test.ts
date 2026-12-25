import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  calloutLabels,
  canonicalMermaidCode,
  collectBlockRefs,
  hashMermaidCodeSha256,
  kdocUiLabels,
  mountSanitizedMermaidSvg,
  renderKdocHtml,
  renderMermaidToPng,
  sanitizeMermaidSvg,
  type KDocNode,
  type KdocRenderContext,
} from "../src/index.ts";
import { Window } from "happy-dom";

const text = (value: string, marks?: KDocNode["marks"]): KDocNode => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

const paragraph = (...content: KDocNode[]): KDocNode => ({
  type: "paragraph",
  id: "p-1",
  content,
});

test("paragraph, heading and inline marks share one canonical structure", () => {
  const html = renderKdocHtml([
    {
      type: "heading",
      id: "h-1",
      attrs: { level: 2, align: "center", indent: 1 },
      content: [text("标题")],
    },
    paragraph(
      text("粗", [{ type: "bold" }]),
      text("斜", [{ type: "italic" }]),
      text("下", [{ type: "underline" }]),
      text("删", [{ type: "strike" }]),
      text("码", [{ type: "code" }]),
      text("背", [
        { type: "highlight", attrs: { color: "#ff0000", opacity: 50 } },
      ]),
      text("色", [
        { type: "textStyle", attrs: { color: "#123456", fontSize: 18 } },
      ]),
      text("链", [{ type: "link", attrs: { href: "https://example.com" } }]),
    ),
  ]);
  assert.match(
    html,
    /<h2 id="h-1" data-block-id="h-1" class="kdoc-heading kdoc-h2" style="text-align: center; margin-left: 2em">标题<\/h2>/,
  );
  assert.match(
    html,
    /<p id="p-1" data-block-id="p-1" class="kdoc-p"><strong>粗<\/strong><em>斜<\/em><u>下<\/u><s>删<\/s><code class="kdoc-inline-code">码<\/code><mark class="kdoc-mark" style="background-color: rgba\(255, 0, 0, 0.5\)">背<\/mark><span class="kdoc-text-style" style="color: #123456; font-size: 18px">色<\/span><a class="kdoc-link" href="https:\/\/example.com" rel="noopener noreferrer">链<\/a><\/p>/,
  );
});

test("text is escaped and unsafe links are not clickable", () => {
  const html = renderKdocHtml([
    paragraph(
      text('<script>alert("x")</script>'),
      text("坏链", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]),
      text("锚点", [{ type: "link", attrs: { href: "#section-1" } }]),
      text("邮件", [{ type: "link", attrs: { href: "mailto:a@b.com" } }]),
    ),
  ]);
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("javascript:"));
  assert.ok(html.includes('href="#section-1"'));
  assert.ok(html.includes('href="mailto:a@b.com"'));
});

test("mention never exposes the referenced user identity", () => {
  const html = renderKdocHtml([
    paragraph({ type: "mention", attrs: { userId: "user-9" } }),
  ]);
  assert.ok(html.includes(">@</span>"));
  assert.ok(!html.includes("user-9"));
});

test("blockquote, lists, task list, steps, tabs and details", () => {
  const html = renderKdocHtml([
    {
      type: "blockquote",
      id: "q-1",
      content: [paragraph(text("引用"))],
    },
    {
      type: "bulletList",
      id: "ul-1",
      content: [
        { type: "listItem", id: "li-1", content: [paragraph(text("项"))] },
      ],
    },
    {
      type: "orderedList",
      id: "ol-1",
      attrs: { start: 3 },
      content: [
        { type: "listItem", id: "li-2", content: [paragraph(text("项"))] },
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
          content: [paragraph(text("完成"))],
        },
      ],
    },
    {
      type: "steps",
      id: "st-1",
      content: [
        { type: "step", id: "stp-1", content: [paragraph(text("第一步"))] },
      ],
    },
    {
      type: "tabs",
      id: "tb-1",
      content: [
        {
          type: "tab",
          id: "tab-1",
          attrs: { label: "标签" },
          content: [paragraph(text("内容"))],
        },
      ],
    },
    {
      type: "details",
      id: "d-1",
      attrs: { summary: "展开" },
      content: [paragraph(text("隐藏"))],
    },
  ]);
  assert.match(
    html,
    /<blockquote id="q-1" data-block-id="q-1" class="kdoc-blockquote">/,
  );
  assert.match(html, /<ul id="ul-1" data-block-id="ul-1" class="kdoc-list">/);
  assert.match(
    html,
    /<ol id="ol-1" data-block-id="ol-1" class="kdoc-list kdoc-list-ordered" start="3">/,
  );
  assert.match(
    html,
    /<ul id="tl-1" data-block-id="tl-1" class="kdoc-tasklist">/,
  );
  assert.match(html, /class="kdoc-task" data-checked="true"/);
  assert.match(html, /class="kdoc-task-checkbox" disabled checked/);
  assert.match(html, /<ol id="st-1" data-block-id="st-1" class="kdoc-steps">/);
  assert.match(html, /<li id="stp-1" data-block-id="stp-1" class="kdoc-step">/);
  assert.match(
    html,
    /<div id="tb-1" data-block-id="tb-1" class="kdoc-tabs" data-kdoc-tabs="">/,
  );
  assert.match(html, /<h3 class="kdoc-tab-label">标签<\/h3>/);
  assert.match(
    html,
    /<details id="d-1" data-block-id="d-1" class="kdoc-details"><summary class="kdoc-details-summary">展开<\/summary>/,
  );
});

test("tabs render a horizontal top bar with hidden non-first panels", () => {
  const html = renderKdocHtml([
    {
      type: "tabs",
      id: "tb-2",
      content: [
        {
          type: "tab",
          id: "tab-a",
          attrs: { label: "安装" },
          content: [paragraph(text("第一步内容"))],
        },
        {
          type: "tab",
          id: "tab-b",
          attrs: { label: "配置 <b>" },
          content: [paragraph(text("第二步内容"))],
        },
      ],
    },
  ]);
  // 顶栏：按钮按序输出，第一项选中，其余不可聚焦。
  assert.match(html, /class="kdoc-tabs-bar" role="tablist">/);
  assert.match(
    html,
    /<button type="button" class="kdoc-tab-btn" role="tab" data-kdoc-tab="0" aria-selected="true" aria-controls="tab-a">安装<\/button>/,
  );
  assert.match(
    html,
    /<button type="button" class="kdoc-tab-btn" role="tab" data-kdoc-tab="1" aria-selected="false" tabindex="-1" aria-controls="tab-b">配置 &lt;b&gt;<\/button>/,
  );
  // 面板：第一个可见，其余 hidden；节内标题保留（样式层在容器内隐藏）。
  assert.match(
    html,
    /<section id="tab-a" data-block-id="tab-a" class="kdoc-tab" role="tabpanel" aria-label="安装"><h3 class="kdoc-tab-label">安装<\/h3>/,
  );
  assert.match(
    html,
    /<section id="tab-b" data-block-id="tab-b" class="kdoc-tab" role="tabpanel" hidden aria-label="配置 &lt;b&gt;"><h3 class="kdoc-tab-label">配置 &lt;b&gt;<\/h3>/,
  );
  assert.ok(html.includes("第一步内容"));
  assert.ok(html.includes("第二步内容"));
});

test("code block keeps the language bar, highlights known languages, and escapes XSS", () => {
  const plain = renderKdocHtml([
    {
      type: "codeBlock",
      id: "c-0",
      attrs: { language: "unknownlang" },
      content: [text("const a = 1 < 2;")],
    },
  ]);
  assert.match(plain, /class="kdoc-code" data-language="unknownlang"/);
  assert.match(plain, /class="kdoc-code-lang">unknownlang</);
  assert.match(plain, /data-copy-code/);
  assert.ok(plain.includes("const a = 1 &lt; 2;"));
  assert.doesNotMatch(plain, /class="tok-/);

  const html = renderKdocHtml([
    {
      type: "codeBlock",
      id: "c-1",
      attrs: { language: "ts" },
      content: [text('const a = 1 < 2; // <script>alert("x")</script>')],
    },
  ]);
  assert.match(html, /class="kdoc-code" data-language="ts"/);
  assert.match(html, /class="kdoc-code-lang">ts</);
  assert.match(html, /data-copy-code/);
  assert.ok(html.includes('<span class="tok-kw">const</span>'));
  assert.ok(html.includes('<span class="tok-num">1</span>'));
  assert.ok(html.includes('<span class="tok-pun">&lt;</span>'));
  assert.ok(
    html.includes(
      '<span class="tok-com">// &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</span>',
    ),
  );
  assert.ok(!html.includes("<script>"));
  // The horizontally scrollable code area must be keyboard reachable
  // (axe `scrollable-region-focusable`): overflow-x containers need a focus stop.
  assert.ok(html.includes('<pre class="kdoc-code-scroll" tabindex="0">'));
});

test("code block highlights go, json, yaml, bash, sql, html, css and tsx safely", () => {
  const samples: Array<{ language: string; code: string; expected: RegExp[] }> =
    [
      {
        language: "go",
        code: "package main\nfunc run() int { return 42 }",
        expected: [
          /tok-kw">package</,
          /tok-kw">func</,
          /tok-fn">run</,
          /tok-num">42</,
        ],
      },
      {
        language: "json",
        code: '{"enabled": true, "count": 3}',
        expected: [
          /tok-key">&quot;enabled&quot;</,
          /tok-kw">true</,
          /tok-num">3</,
        ],
      },
      {
        language: "yaml",
        code: "colorMode: system # default\nretries: 2",
        expected: [/tok-key">colorMode</, /tok-com"># default</, /tok-num">2</],
      },
      {
        language: "bash",
        code: 'curl --silent "https://example.com" # fetch',
        expected: [
          /tok-fn">curl</,
          /tok-key">--silent</,
          /tok-str">&quot;https:\/\/example\.com&quot;</,
          /tok-com"># fetch</,
        ],
      },
      {
        language: "sql",
        code: "SELECT id FROM users WHERE active = true; -- note",
        expected: [/tok-kw">SELECT</, /tok-kw">FROM</, /tok-com">-- note</],
      },
      {
        language: "html",
        code: '<div class="x" onclick="alert(1)"><script>bad</script></div>',
        expected: [
          /tok-kw">div</,
          /tok-key">class</,
          /tok-str">&quot;x&quot;</,
        ],
      },
      {
        language: "css",
        code: ".card { color: #2563EB; padding: 16px; }",
        expected: [/tok-key">color</, /tok-num">#2563EB</, /tok-num">16px</],
      },
      {
        language: "tsx",
        code: "export const App = () => renderApp(1);",
        expected: [/tok-kw">export</, /tok-fn">renderApp</, /tok-num">1</],
      },
    ];
  for (const sample of samples) {
    const html = renderKdocHtml([
      {
        type: "codeBlock",
        id: `code-${sample.language}`,
        attrs: { language: sample.language },
        content: [text(sample.code)],
      },
    ]);
    for (const pattern of sample.expected) {
      assert.match(html, pattern, `${sample.language} should match ${pattern}`);
    }
    assert.ok(
      !html.includes("<script>"),
      `${sample.language} must escape <script>`,
    );
  }
});

test("code block supports additional mainstream languages, wrap attr, icon buttons, and unknown fallback", () => {
  const mainstream: Array<{
    language: string;
    code: string;
    expected: RegExp[];
  }> = [
    {
      language: "rust",
      code: 'fn main() { let count = 42; println!("hi"); }',
      expected: [
        /tok-kw">fn</,
        /tok-fn">main</,
        /tok-num">42</,
        /tok-str">&quot;hi&quot;</,
      ],
    },
    {
      language: "python",
      code: 'def greet(name): # comment\n    return "hi"',
      expected: [
        /tok-kw">def</,
        /tok-fn">greet</,
        /tok-com"># comment</,
        /tok-str">&quot;hi&quot;</,
      ],
    },
    {
      language: "java",
      code: "public class App { int x = 7; }",
      expected: [
        /tok-kw">public</,
        /tok-kw">class</,
        /tok-fn">App</,
        /tok-num">7</,
      ],
    },
    {
      language: "c++",
      code: "int add(int a, int b) { return a + b; }",
      expected: [/tok-kw">int</, /tok-fn">add</, /tok-kw">return</],
    },
    {
      language: "c#",
      code: "var ok = true; // note",
      expected: [/tok-kw">var</, /tok-kw">true</, /tok-com">\/\/ note</],
    },
    {
      language: "dockerfile",
      code: 'FROM node:24-alpine\nRUN echo "ok"',
      expected: [/tok-kw">FROM</, /tok-kw">RUN</, /tok-str">&quot;ok&quot;</],
    },
    {
      language: "toml",
      code: "[server]\nport = 8080",
      expected: [/tok-key">port</, /tok-num">8080</],
    },
  ];
  for (const sample of mainstream) {
    const html = renderKdocHtml([
      {
        type: "codeBlock",
        id: `code-${sample.language}`,
        attrs: { language: sample.language },
        content: [text(sample.code)],
      },
    ]);
    for (const pattern of sample.expected) {
      assert.match(html, pattern, `${sample.language} should match ${pattern}`);
    }
  }

  const wrapped = renderKdocHtml([
    {
      type: "codeBlock",
      id: "code-wrap",
      attrs: {
        language: "my-custom-dsl",
        wrap: true,
        title: "需求测试",
        collapsed: true,
        height: 240,
      },
      content: [text("let very_long_line = 123;")],
    },
  ]);
  assert.match(wrapped, /data-language="my-custom-dsl"/);
  assert.match(wrapped, /data-wrap="true"/);
  assert.match(wrapped, /data-collapsed="true"/);
  assert.match(wrapped, /data-title="需求测试"/);
  assert.match(wrapped, /data-height="240"/);
  assert.match(wrapped, /style="height: 240px"/);
  assert.match(
    wrapped,
    /kdoc-code-bar-left[\s\S]*data-collapse-code[^>]*aria-expanded="false"[\s\S]*class="kdoc-code-title">需求测试<\/span>/,
  );
  assert.match(
    wrapped,
    /kdoc-code-actions[\s\S]*class="kdoc-code-lang">my-custom-dsl<\/span>[\s\S]*<button[^>]*data-wrap-code[^>]*aria-pressed="true"[^>]*><svg[\s\S]*<button[^>]*data-copy-code[^>]*><svg/,
  );
  assert.doesNotMatch(wrapped, />复制<\/button>/);
  assert.doesNotMatch(wrapped, />自动换行<\/button>/);
  assert.doesNotMatch(wrapped, />取消自动换行<\/button>/);
  assert.doesNotMatch(wrapped, /class="tok-/);
});

test("image uses KDoc display attrs and the asset default alt text", () => {
  const context: KdocRenderContext = {
    resolveImage: () => ({ src: "https://cdn/x.png", alt: "默认描述" }),
  };
  const html = renderKdocHtml(
    [
      {
        type: "image",
        id: "img-1",
        attrs: { assetId: "a-1", width: 300, height: 200, align: "center" },
      },
    ],
    { context },
  );
  assert.match(
    html,
    /<figure id="img-1" data-block-id="img-1" class="kdoc-image" style="text-align: center">/,
  );
  assert.match(html, /src="https:\/\/cdn\/x.png" alt="默认描述"/);
  assert.match(html, /style="width: 300px; height: 200px"/);
  assert.match(
    html,
    /<figcaption class="kdoc-image-caption">默认描述<\/figcaption>/,
  );

  const overridden = renderKdocHtml(
    [{ type: "image", id: "img-2", attrs: { assetId: "a-1", altText: "" } }],
    { context },
  );
  assert.ok(overridden.includes('alt=""'));
  assert.ok(!overridden.includes("figcaption"));
});

test("missing assets use one shared fallback card", () => {
  const html = renderKdocHtml([
    { type: "image", id: "img-1", attrs: { assetId: "a-1" } },
    { type: "attachment", id: "att-1", attrs: { assetId: "a-1" } },
    {
      type: "snippetRef",
      id: "sn-1",
      attrs: { snippetId: "s-1", revision: 1 },
    },
    {
      type: "documentRef",
      id: "doc-1",
      attrs: { documentId: "d-1" },
    },
  ]);
  assert.ok(html.includes("此图片引用不可用。"));
  assert.ok(html.includes("此附件引用不可用。"));
  assert.ok(html.includes("固定引用不可用。"));
  assert.ok(html.includes("固定文档引用不可用。"));
  assert.equal((html.match(/class="kdoc-missing"/g) ?? []).length, 4);
});

test("attachment renders PDF-style card with filename and human-readable size, and degrades cleanly without host metadata", () => {
  const richHtml = renderKdocHtml(
    [{ type: "attachment", id: "att-1", attrs: { assetId: "a-1" } }],
    {
      context: {
        resolveAttachment: () => ({
          href: "https://cdn.example/x.pdf",
          name: "领域驱动设计参考：定义和模式总结（中文版）.pdf",
          mediaType: "application/pdf",
          byteSize: 1445541,
        }),
      },
    },
  );
  assert.match(richHtml, /data-attachment-kind="pdf"/);
  assert.match(richHtml, /<span class="kdoc-attachment-label">附件<\/span>/);
  assert.match(
    richHtml,
    /<span class="kdoc-attachment-name">领域驱动设计参考：定义和模式总结（中文版）\.pdf<\/span>/,
  );
  assert.match(
    richHtml,
    /<span class="kdoc-attachment-meta">\(application\/pdf, 1\.4 MB\)<\/span>/,
  );

  const legacyHtml = renderKdocHtml(
    [{ type: "attachment", id: "att-2", attrs: { assetId: "a-2" } }],
    {
      context: {
        resolveAttachment: () => ({
          href: "https://cdn.example/y.pdf",
          mediaType: "application/pdf",
        }),
      },
    },
  );
  assert.match(legacyHtml, /<span class="kdoc-attachment-label">附件<\/span>/);
  assert.doesNotMatch(legacyHtml, /class="kdoc-attachment-name"/);
  assert.match(
    legacyHtml,
    /<span class="kdoc-attachment-meta">\(application\/pdf\)<\/span>/,
  );
});

test("tables use a colgroup, merged spans, cell paint and explicit borders", () => {
  const html = renderKdocHtml([
    {
      type: "table",
      id: "t-1",
      attrs: {
        borderStyle: "dashed",
        borderWidth: 2,
        borderColor: "#112233",
        borderOpacity: 50,
      },
      content: [
        {
          type: "tableRow",
          id: "r-1",
          content: [
            {
              type: "tableHeader",
              id: "h-1",
              attrs: {
                colwidth: [120, 80],
                colspan: 2,
                backgroundColor: "#eeeeee",
              },
              content: [paragraph(text("合并"))],
            },
            {
              type: "tableCell",
              id: "c-1",
              attrs: { rowspan: 2, borderStyle: "solid", borderWidth: 3 },
              content: [paragraph(text("右"))],
            },
          ],
        },
        {
          type: "tableRow",
          id: "r-2",
          content: [
            {
              type: "tableCell",
              id: "c-2",
              attrs: {},
              content: [paragraph(text("下"))],
            },
          ],
        },
      ],
    },
  ]);
  assert.ok(
    html.includes(
      'class="kdoc-table" style="border: 2px dashed rgba(17, 34, 51, 0.5)"',
    ),
  );
  assert.ok(
    html.includes(
      '<colgroup><col style="width: 120px"><col style="width: 80px"><col></colgroup>',
    ),
  );
  assert.ok(html.includes('colspan="2"'));
  assert.ok(html.includes('rowspan="2"'));
  assert.ok(html.includes("background-color: #eeeeee"));
  assert.ok(html.includes("border: 3px solid #d8dbe7"));
});

test("snippet bodies expand with their own resolution context and depth limit", () => {
  const inner: KdocNode[] = [paragraph(text("片段正文"))];
  const context: KdocRenderContext = {
    resolveSnippet: () => ({ content: inner, context: {} }),
  };
  const html = renderKdocHtml(
    [
      {
        type: "snippetRef",
        id: "sn-1",
        attrs: { snippetId: "s-1", revision: 2 },
      },
    ],
    { context },
  );
  assert.match(html, /class="kdoc-snippet-body"><p id="p-1"/);
  assert.ok(html.includes("片段正文"));

  const limited = renderKdocHtml(
    [
      {
        type: "snippetRef",
        id: "sn-1",
        attrs: { snippetId: "s-1", revision: 2 },
      },
    ],
    { context, maxSnippetDepth: 0 },
  );
  assert.ok(limited.includes("固定引用不可用。"));
});

test("id prefix applies to DOM ids while data-block-id keeps the raw id", () => {
  const html = renderKdocHtml([paragraph(text("x"))], {
    idPrefix: "preview-block-",
  });
  assert.ok(html.includes('id="preview-block-p-1"'));
  assert.ok(html.includes('data-block-id="p-1"'));
});

test("apiRef and embed use the reader-visible fallbacks everywhere", () => {
  const html = renderKdocHtml([
    { type: "apiRef", id: "api-1", attrs: { apiDefinitionId: "a-1" } },
    {
      type: "embed",
      id: "e-1",
      attrs: { provider: "youtube", resourceId: "abcdefghijk" },
    },
    {
      type: "embed",
      id: "e-2",
      attrs: { provider: "vimeo", resourceId: "12345" },
    },
  ]);
  assert.ok(html.includes("API 引用阅读将在 Developer Portal 阶段开放。"));
  assert.ok(
    html.includes('href="https://www.youtube.com/watch?v=abcdefghijk"'),
  );
  assert.ok(html.includes('href="https://vimeo.com/12345"'));
  assert.ok(html.includes("在 YouTube 上查看"));
});

test("apiRef renders an endpoint card when resolveApiRef returns operation metadata", () => {
  const html = renderKdocHtml(
    [
      {
        type: "apiRef",
        id: "api-1",
        attrs: { apiDefinitionId: "api_orders", operationId: "createOrder" },
      },
    ],
    {
      context: {
        resolveApiRef: (_blockId, attrs) =>
          attrs.apiDefinitionId === "api_orders" &&
          attrs.operationId === "createOrder"
            ? {
                apiDefinitionId: "api_orders",
                operationId: "createOrder",
                method: "post",
                path: "/orders",
                summary: "创建订单",
              }
            : null,
      },
    },
  );
  assert.ok(html.includes('class="kdoc-ref-card"'));
  assert.ok(html.includes('data-node="apiRef"'));
  assert.ok(html.includes(">POST<"));
  assert.ok(html.includes("<code>/orders</code>"));
  assert.ok(html.includes("createOrder — 创建订单"));
});

test("unresolved inline document links keep escaped author text and formatting", () => {
  const link = {
    type: "documentLink",
    attrs: {
      occurrenceId: "ref-1",
      documentId: "hidden-doc",
      blockId: "section",
    },
  };
  const html = renderKdocHtml([
    paragraph(text("See <", [link]), text("guide>", [{ type: "bold" }, link])),
  ]);
  assert.match(html, /See &lt;<strong>guide&gt;<\/strong>/);
  assert.doesNotMatch(html, /<a\b|hidden-doc|ref-1|section/);
});

test("mathBlock and inlineMath render KaTeX safely without trust escapes", () => {
  const html = renderKdocHtml([
    {
      type: "mathBlock",
      id: "mb-1",
      attrs: { latex: "E = mc^2", align: "left" },
    },
    {
      type: "mathBlock",
      id: "mb-empty",
      attrs: { latex: "" },
    },
    paragraph(
      text("Formula "),
      { type: "inlineMath", attrs: { latex: "a^2 + b^2 = c^2" } },
      text(" and "),
      {
        type: "inlineMath",
        attrs: { latex: "\\href{javascript:alert(1)}{x} + \\unknowncmd" },
      },
    ),
  ]);
  assert.match(html, /class="kdoc-math-block"/);
  assert.match(html, /data-math-align="left"/);
  assert.match(html, /class="katex-display"/);
  assert.match(html, /空公式/);
  assert.match(html, /class="kdoc-math-inline"/);
  assert.match(html, /data-math-error="true"/);
  assert.doesNotMatch(html, /<a\b|href="javascript:/);
});

test("mermaidBlock renders core SVG diagrams synchronously and preserves safe fallback for extended/invalid diagrams", () => {
  const html = renderKdocHtml([
    {
      type: "mermaidBlock",
      id: "mm-1",
      attrs: { code: "graph TD\n  A[Start] --> B[Done]", align: "left" },
    },
    {
      type: "mermaidBlock",
      id: "mm-empty",
      attrs: { code: "" },
    },
    {
      type: "mermaidBlock",
      id: "mm-pie",
      attrs: { code: 'pie title Pets\n  "Dogs" : 40\n  "Cats" : 60' },
    },
    {
      type: "mermaidBlock",
      id: "mm-xss",
      attrs: { code: "graph LR\n  A[<script>alert(1)</script>] --> B[Safe]" },
    },
  ]);
  assert.match(html, /class="kdoc-mermaid-block"/);
  assert.match(html, /data-mermaid-align="left"/);
  assert.match(html, /<svg\b[^>]*>/);
  assert.doesNotMatch(html, /fonts\.googleapis\.com/);
  assert.match(html, /空 Mermaid 图表/);
  assert.match(html, /data-mermaid-pending="true"/);
  assert.doesNotMatch(html, /<script\b/i);
});

test("canonicalMermaidCode, hashMermaidCodeSha256 and renderMermaidToPng guards stay deterministic", async () => {
  const a = canonicalMermaidCode("  flowchart LR\r\n  A --> B\r\n  ");
  const b = canonicalMermaidCode("flowchart LR\n  A --> B");
  assert.equal(a, b);
  assert.equal(a, "flowchart LR\n  A --> B");
  assert.equal(
    await hashMermaidCodeSha256("flowchart LR\r\n  A --> B  "),
    await hashMermaidCodeSha256("flowchart LR\n  A --> B"),
  );
  assert.match(await hashMermaidCodeSha256(a), /^[0-9a-f]{64}$/);
  const emptyPng = await renderMermaidToPng("   ");
  assert.equal(emptyPng.ok, false);
  const nodePng = await renderMermaidToPng(a);
  assert.equal(nodePng.ok, false);
  assert.match(nodePng.error ?? "", /Browser DOM/);

  // Plain HTTP LAN fallback when crypto.subtle is unavailable
  const originalCryptoDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "crypto",
  );
  const originalCrypto = globalThis.crypto;
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {
      getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
    },
  });
  try {
    const samples = [
      "",
      "flowchart LR\n  A --> B",
      'graph TD\n  中文节点["产品概述"] --> 另一个节点["用户指南"]\n  ' +
        "x".repeat(120),
    ];
    for (const sample of samples) {
      const expected = createHash("sha256")
        .update(canonicalMermaidCode(sample))
        .digest("hex");
      assert.equal(await hashMermaidCodeSha256(sample), expected);
    }
  } finally {
    if (originalCryptoDesc) {
      Object.defineProperty(globalThis, "crypto", originalCryptoDesc);
    } else {
      Object.defineProperty(globalThis, "crypto", {
        configurable: true,
        value: originalCrypto,
      });
    }
  }
});

test("sanitizeMermaidSvg enforces strict allowlist, strips XSS vectors, and scopes IDs in O(N)", () => {
  const malicious = [
    `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 100 100">`,
    `<defs><marker id="arrow"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>`,
    `<style>@import url("https://evil.test/font.css"); #arrow { fill: red; } .x { background: url(https://evil.test/track); }</style>`,
    `<script>alert(1)</script>`,
    `<foreignObject width="50" height="50"><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"></body></foreignObject>`,
    `<animate attributeName="href" values="javascript:alert(1)"/>`,
    `<set attributeName="onmouseover" to="alert(1)"/>`,
    `<iframe src="https://evil.test"></iframe>`,
    `<use href="https://evil.test/sprite.svg#x"/>`,
    `<use href="#arrow"/>`,
    `<a href="&#106;avascript:alert(1)" onclick="alert(2)"><rect width="10" height="10"/></a>`,
    `<a href="https://docs.example.com/guide"><text x="10" y="20">Safe</text></a>`,
    `<path d="M0 0 L20 20" marker-end="url(#arrow)" onclick="alert(3)" fill="url(https://evil.test/#x)"/>`,
    `</svg>`,
  ].join("");

  const safe = sanitizeMermaidSvg(malicious, "km-test");
  assert.doesNotMatch(safe, /onload=|onclick=|onerror=/i);
  assert.doesNotMatch(safe, /<script/i);
  assert.doesNotMatch(safe, /<foreignObject/i);
  assert.doesNotMatch(safe, /<animate|<set|<iframe/i);
  assert.doesNotMatch(safe, /javascript:/i);
  assert.doesNotMatch(safe, /evil\.test/i);
  assert.doesNotMatch(safe, /@import/i);
  assert.match(safe, /id="km-test-arrow"/);
  assert.match(safe, /marker-end="url\(#km-test-arrow\)"/);
  assert.match(safe, /<use href="#km-test-arrow"\/>/);
  assert.match(safe, /#km-test-arrow\s*\{/);
  assert.match(safe, /<a href="https:\/\/docs\.example\.com\/guide">/);

  // P8-R2 P0/P1: CDATA breakout inside <style>, CSS hex escapes, and mixed-quote url()
  const styleBreakout = sanitizeMermaidSvg(
    `<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[</style><script>alert(1)</script><svg onload="alert(1)"/><style>]]></style></svg>`,
    "km-cdata",
  );
  assert.doesNotMatch(
    styleBreakout,
    /<script|<svg[^>]*onload|<\/style.*<style/i,
  );
  const cdataWin = new Window({ url: "https://example.test/" });
  const xmlDoc = new cdataWin.DOMParser().parseFromString(
    styleBreakout,
    "image/svg+xml",
  );
  assert.equal(xmlDoc.querySelector("script"), null);
  assert.equal(xmlDoc.querySelector("[onload]"), null);
  const htmlDoc = new cdataWin.DOMParser().parseFromString(
    styleBreakout,
    "text/html",
  );
  assert.equal(htmlDoc.querySelector("script"), null);
  assert.equal(htmlDoc.querySelector("[onload]"), null);

  const escapedStyle = sanitizeMermaidSvg(
    `<svg xmlns="http://www.w3.org/2000/svg"><defs><marker id="arrow"><path d="M0,0 L10,5 L0,10 z"/></marker></defs><style>@\\69 mport "https://evil.example/a.css"; rect{fill:\\75 rl(https://evil.example/b); stroke:url("https://evil.example/a'b"); marker-end:url(#arrow)}</style><rect fill="url(&quot;https://evil.example/a'b&quot;)" marker-end="url(#arrow)"/></svg>`,
    "km-css",
  );
  assert.doesNotMatch(escapedStyle, /@import/i);
  assert.doesNotMatch(escapedStyle, /evil\.example/i);
  assert.match(escapedStyle, /marker-end:\s*url\(#km-css-arrow\)/i);
  assert.match(escapedStyle, /marker-end="url\(#km-css-arrow\)"/);

  // O(N) performance smoke with 2,500 distinct IDs
  const manyDefs = Array.from(
    { length: 2500 },
    (_, i) =>
      `<linearGradient id="g_${i}"><stop offset="0%"/></linearGradient>`,
  ).join("");
  const manyRects = Array.from(
    { length: 2500 },
    (_, i) => `<rect width="1" height="1" fill="url(#g_${i})"/>`,
  ).join("");
  const start = performance.now();
  const largeSafe = sanitizeMermaidSvg(
    `<svg xmlns="http://www.w3.org/2000/svg"><defs>${manyDefs}</defs>${manyRects}</svg>`,
    "km-perf",
  );
  const elapsedMs = performance.now() - start;
  assert.match(largeSafe, /id="km-perf-g_2499"/);
  assert.match(largeSafe, /fill="url\(#km-perf-g_2499\)"/);
  assert.ok(
    elapsedMs < 2000,
    `expected fast O(N) sanitization, took ${elapsedMs}ms`,
  );

  // Safe DOM mounting via DOMParser + importNode
  const win = new Window({ url: "https://example.test/" });
  const prevDomParser = globalThis.DOMParser;
  const prevDocument = globalThis.document;
  Object.assign(globalThis, {
    DOMParser: win.DOMParser,
    document: win.document,
  });
  try {
    const host = win.document.createElement("div") as unknown as HTMLElement;
    const mounted = mountSanitizedMermaidSvg(host, malicious, "km-dom");
    assert.equal(mounted, true);
    assert.equal(Boolean(host.querySelector("svg")), true);
    assert.equal(host.querySelector("foreignObject"), null);
    assert.equal(host.querySelector("script"), null);
    assert.equal(host.querySelector("animate"), null);
  } finally {
    Object.assign(globalThis, {
      DOMParser: prevDomParser,
      document: prevDocument,
    });
    win.close();
  }
});

test("fully sized tables emit explicit table width and data-table-sized while legacy tables stay auto-width", () => {
  const sizedHtml = renderKdocHtml([
    {
      type: "table",
      id: "t-sized",
      attrs: { borderStyle: "solid", borderWidth: 2, borderColor: "#112233" },
      content: [
        {
          type: "tableRow",
          id: "r-1",
          content: [
            {
              type: "tableCell",
              id: "c-1",
              attrs: { colwidth: [100] },
              content: [paragraph(text("A"))],
            },
            {
              type: "tableCell",
              id: "c-2",
              attrs: { colwidth: [140] },
              content: [paragraph(text("B"))],
            },
          ],
        },
      ],
    },
  ]);
  assert.ok(
    sizedHtml.includes(
      'class="kdoc-table" data-table-sized="true" style="width: 240px; border: 2px solid #112233"',
    ),
    sizedHtml,
  );
  assert.ok(
    sizedHtml.includes(
      '<colgroup><col style="width: 100px"><col style="width: 140px"></colgroup>',
    ),
  );

  const legacyHtml = renderKdocHtml([
    {
      type: "table",
      id: "t-legacy",
      content: [
        {
          type: "tableRow",
          id: "r-2",
          content: [
            {
              type: "tableCell",
              id: "c-3",
              content: [paragraph(text("C"))],
            },
            {
              type: "tableCell",
              id: "c-4",
              content: [paragraph(text("D"))],
            },
          ],
        },
      ],
    },
  ]);
  assert.ok(!legacyHtml.includes("data-table-sized"));
  assert.ok(legacyHtml.includes('class="kdoc-table">'));
});

test("drawingBlock renders isolated <img> inside .kdoc-drawing-surface, supports width/align/title, and degrades neutrally when missing", () => {
  const nodes = [
    {
      type: "drawingBlock",
      id: "drw_blk_1",
      attrs: {
        drawingId: "drw_arch_1",
        version: 2,
        title: '系统拓扑 <script>alert("x")</script>',
        width: 640,
        align: "right",
      },
    },
  ];
  const refs = collectBlockRefs(nodes);
  assert.equal(refs.drawings.length, 1);

  const html = renderKdocHtml(nodes, {
    context: {
      resolveDrawing: (_blockId, attrs) => ({
        src: `/assets/drawings/${String(attrs.drawingId)}-v${String(attrs.version)}.svg`,
      }),
    },
  });
  assert.match(
    html,
    /<figure id="drw_blk_1" data-block-id="drw_blk_1" class="kdoc-drawing" data-node="drawingBlock" data-drawing-align="right">/,
  );
  assert.match(
    html,
    /<div class="kdoc-drawing-surface"><img class="kdoc-drawing-img" src="\/assets\/drawings\/drw_arch_1-v2\.svg" alt="系统拓扑 &lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;" loading="lazy" style="width: 640px"><\/div>/,
  );
  assert.match(
    html,
    /<figcaption class="kdoc-drawing-caption">系统拓扑 &lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;<\/figcaption>/,
  );
  assert.ok(!html.includes("<script>"));

  const missingZh = renderKdocHtml(nodes);
  assert.equal(
    missingZh,
    '<div id="drw_blk_1" data-block-id="drw_blk_1" class="kdoc-missing">画板内容不可用</div>',
  );
  const missingEn = renderKdocHtml(nodes, {
    labels: kdocUiLabels("en-US"),
  });
  assert.equal(
    missingEn,
    '<div id="drw_blk_1" data-block-id="drw_blk_1" class="kdoc-missing">Drawing content is unavailable.</div>',
  );
});

test("callout titles localize across document locales (zh, en, ja, ko, fr, de, es, fallback)", () => {
  const calloutNode = (kind: string): KDocNode => ({
    type: "callout",
    id: `c-${kind}`,
    attrs: { kind },
    content: [paragraph(text("Body"))],
  });

  const cases: Array<[string, Record<string, string>]> = [
    ["zh-CN", { info: "说明", tip: "提示", warning: "警告", danger: "重要" }],
    [
      "en-US",
      { info: "Note", tip: "Tip", warning: "Warning", danger: "Important" },
    ],
    ["ja-JP", { info: "注記", tip: "ヒント", warning: "警告", danger: "重要" }],
    ["ko-KR", { info: "참고", tip: "팁", warning: "경고", danger: "중요" }],
    [
      "fr-FR",
      {
        info: "Note",
        tip: "Astuce",
        warning: "Avertissement",
        danger: "Important",
      },
    ],
    [
      "de-DE",
      { info: "Hinweis", tip: "Tipp", warning: "Warnung", danger: "Wichtig" },
    ],
    [
      "es-ES",
      {
        info: "Nota",
        tip: "Consejo",
        warning: "Advertencia",
        danger: "Importante",
      },
    ],
    [
      "pt-BR",
      { info: "Note", tip: "Tip", warning: "Warning", danger: "Important" },
    ],
  ];

  for (const [locale, expected] of cases) {
    assert.deepEqual(calloutLabels(locale), expected, locale);
    const labels = kdocUiLabels(locale);
    for (const [kind, title] of Object.entries(expected)) {
      const html = renderKdocHtml([calloutNode(kind)], { labels });
      assert.match(
        html,
        new RegExp(`<div class="kdoc-callout-title">${title}</div>`),
        `${locale}/${kind}`,
      );
    }
  }
});

test("columns and column render equal-width, explicit fractional widths, custom gap, and nested numbered headings", () => {
  const html = renderKdocHtml([
    {
      type: "columns",
      id: "cols-1",
      attrs: { gap: 24 },
      content: [
        {
          type: "column",
          id: "col-1",
          attrs: { width: 35 },
          content: [
            {
              type: "heading",
              id: "h-col-1",
              attrs: { level: 2, numbering: true },
              content: [text("Left Section")],
            },
            paragraph(text("Left paragraph")),
          ],
        },
        {
          type: "column",
          id: "col-2",
          content: [paragraph(text("Right paragraph"))],
        },
      ],
    },
  ]);

  assert.match(
    html,
    /<div id="cols-1" data-block-id="cols-1" class="kdoc-columns" data-columns-count="2" data-gap="24" style="grid-template-columns: minmax\(0, 35fr\) minmax\(0, 1fr\); gap: 24px">/,
  );
  assert.match(
    html,
    /<div id="col-1" data-block-id="col-1" class="kdoc-column" data-column-width="35">/,
  );
  assert.match(
    html,
    /<div id="col-2" data-block-id="col-2" class="kdoc-column">/,
  );
  assert.match(
    html,
    /<span class="kdoc-heading-number">1\.1<\/span>Left Section/,
  );
});

test("image and drawing blocks render left/center/right, short/long/empty captions, and table-cell nesting consistently", () => {
  const longCaption =
    "这是一段明显超出图片或画板宽度的长说明文字，用于确认在只读渲染与表格单元格中仍保留完整说明并按图形宽度居中折行";
  const context: KdocRenderContext = {
    resolveImage: (_id, attrs) => ({
      src: `https://cdn.example/${String(attrs.assetId ?? "img")}.png`,
      alt: "默认说明",
    }),
    resolveDrawing: (_id, attrs) => ({
      src: `/assets/drawings/${String(attrs.drawingId)}-v${String(attrs.version)}.svg`,
      title: "",
    }),
  };

  const html = renderKdocHtml(
    [
      {
        type: "image",
        id: "img-left-short",
        attrs: {
          assetId: "a1",
          width: 240,
          align: "left",
          altText: "短说明",
        },
      },
      {
        type: "image",
        id: "img-center-long",
        attrs: {
          assetId: "a2",
          width: 240,
          align: "center",
          altText: longCaption,
        },
      },
      {
        type: "image",
        id: "img-right-nocap",
        attrs: { assetId: "a3", width: 240, align: "right", altText: "" },
      },
      {
        type: "drawingBlock",
        id: "drw-left-short",
        attrs: {
          drawingId: "d1",
          version: 1,
          width: 260,
          align: "left",
          title: "画板短说明",
        },
      },
      {
        type: "drawingBlock",
        id: "drw-center-long",
        attrs: {
          drawingId: "d2",
          version: 1,
          width: 260,
          align: "center",
          title: longCaption,
        },
      },
      {
        type: "drawingBlock",
        id: "drw-right-nocap",
        attrs: { drawingId: "d3", version: 1, width: 260, align: "right" },
      },
      {
        type: "table",
        id: "tbl-media",
        content: [
          {
            type: "tableRow",
            id: "tr-head",
            content: [
              {
                type: "tableHeader",
                id: "th-img",
                content: [
                  {
                    type: "image",
                    id: "img-in-th",
                    attrs: {
                      assetId: "a4",
                      width: 480,
                      align: "center",
                      altText: "表头内图片",
                    },
                  },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            id: "tr-body",
            content: [
              {
                type: "tableCell",
                id: "td-img",
                content: [
                  {
                    type: "image",
                    id: "img-in-td",
                    attrs: {
                      assetId: "a5",
                      width: 480,
                      align: "right",
                      altText: longCaption,
                    },
                  },
                  {
                    type: "drawingBlock",
                    id: "drw-in-td",
                    attrs: {
                      drawingId: "d4",
                      version: 2,
                      width: 480,
                      align: "left",
                      title: "单元格内画板",
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    { context },
  );

  // Image: left (no style), center, right (without caption)
  assert.match(
    html,
    /<figure id="img-left-short" data-block-id="img-left-short" class="kdoc-image"><img class="kdoc-image-img"[^>]*style="width: 240px"><figcaption class="kdoc-image-caption">短说明<\/figcaption><\/figure>/,
  );
  assert.match(
    html,
    /<figure id="img-center-long" data-block-id="img-center-long" class="kdoc-image" style="text-align: center"><img class="kdoc-image-img"[^>]*style="width: 240px"><figcaption class="kdoc-image-caption">这是一段明显超出图片或画板宽度的长说明文字/,
  );
  assert.match(
    html,
    /<figure id="img-right-nocap" data-block-id="img-right-nocap" class="kdoc-image" style="text-align: right"><img class="kdoc-image-img"[^>]*alt=""[^>]*style="width: 240px"><\/figure>/,
  );

  // Drawing: left, center, right (without caption)
  assert.match(
    html,
    /<figure id="drw-left-short" data-block-id="drw-left-short" class="kdoc-drawing" data-node="drawingBlock" data-drawing-align="left"><div class="kdoc-drawing-surface"><img class="kdoc-drawing-img"[^>]*style="width: 260px"><\/div><figcaption class="kdoc-drawing-caption">画板短说明<\/figcaption><\/figure>/,
  );
  assert.match(
    html,
    /<figure id="drw-center-long" data-block-id="drw-center-long" class="kdoc-drawing" data-node="drawingBlock" data-drawing-align="center"><div class="kdoc-drawing-surface"><img class="kdoc-drawing-img"[^>]*style="width: 260px"><\/div><figcaption class="kdoc-drawing-caption">这是一段明显超出图片或画板宽度的长说明文字/,
  );
  assert.match(
    html,
    /<figure id="drw-right-nocap" data-block-id="drw-right-nocap" class="kdoc-drawing" data-node="drawingBlock" data-drawing-align="right"><div class="kdoc-drawing-surface"><img class="kdoc-drawing-img"[^>]*style="width: 260px"><\/div><\/figure>/,
  );

  // Table header and body cells with embedded image & drawing
  assert.match(
    html,
    /<th scope="col" class="kdoc-th"><figure id="img-in-th"[^>]*class="kdoc-image" style="text-align: center">[\s\S]*?<figcaption class="kdoc-image-caption">表头内图片<\/figcaption><\/figure><\/th>/,
  );
  assert.match(
    html,
    /<td class="kdoc-td"><figure id="img-in-td"[^>]*class="kdoc-image" style="text-align: right">[\s\S]*?<figure id="drw-in-td"[^>]*class="kdoc-drawing" data-node="drawingBlock" data-drawing-align="left">[\s\S]*?<figcaption class="kdoc-drawing-caption">单元格内画板<\/figcaption><\/figure><\/td>/,
  );
});
