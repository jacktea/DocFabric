import { test } from "node:test";
import assert from "node:assert/strict";
import {
  inlineMarkdown,
  looksLikeMarkdown,
  markdownToHtml,
} from "../../src/core/markdownPaste.ts";

test("ordinary prose stays plain text", () => {
  assert.equal(looksLikeMarkdown("普通文本，带 * 和 _ 但不是 Markdown"), false);
  assert.equal(markdownToHtml("普通文本，没有块级标记"), null);
});

test("headings, emphasis, code and links are converted", () => {
  const html = markdownToHtml(
    "## 标题\n\n正文 **加粗**、*斜体*、`code` 与 [链接](https://example.com/a?b=1)。",
  );
  assert.ok(html);
  assert.match(html, /<h2>标题<\/h2>/);
  assert.match(html, /<strong>加粗<\/strong>/);
  assert.match(html, /<em>斜体<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<a href="https:\/\/example.com\/a\?b=1">链接<\/a>/);
});

test("unsafe links are not turned into anchors", () => {
  assert.equal(
    inlineMarkdown("[点我](javascript:alert(1))"),
    "[点我](javascript:alert(1))",
  );
});

test("lists, quotes and fenced code retain structure", () => {
  const html = markdownToHtml(
    "- 第一项\n- 第二项\n\n> 引用段落\n\n```ts\nconst a = 1;\n```",
  );
  assert.ok(html);
  assert.match(html, /<ul><li><p>第一项<\/p><\/li>/);
  assert.match(html, /<blockquote><p>引用段落<\/p><\/blockquote>/);
  assert.match(
    html,
    /<pre><code class="language-ts">const a = 1;<\/code><\/pre>/,
  );
});

test("task lists and GFM tables are converted", () => {
  const html = markdownToHtml(
    "- [x] 完成\n- [ ] 未完成\n\n| 名称 | 说明 |\n| --- | --- |\n| A | **粗** |",
  );
  assert.ok(html);
  assert.match(html, /<ul data-type="taskList">/);
  assert.match(html, /data-checked="true"/);
  assert.match(html, /data-checked="false"/);
  assert.match(html, /<table><tbody><tr><th>名称<\/th><th>说明<\/th><\/tr>/);
  assert.match(html, /<td><strong>粗<\/strong><\/td>/);
});

test("nested list items stay inside the parent item", () => {
  const html = markdownToHtml("- 父项\n  - 子项\n- 同级项");
  assert.ok(html);
  assert.match(html, /<li><p>父项<\/p><ul><li><p>子项<\/p><\/li><\/ul><\/li>/);
  assert.match(html, /<li><p>同级项<\/p><\/li>/);
});

test("uppercase protocol links are normalized and invalid anchors stay literal", () => {
  assert.equal(
    inlineMarkdown("[链接](HTTPS://example.com/Path)"),
    '<a href="https://example.com/Path">链接</a>',
  );
  assert.equal(inlineMarkdown("[目录](#使用方法)"), "[目录](#使用方法)");
});

test("markdown images with http(s) and data URIs are recognized and converted to img tags", () => {
  assert.equal(
    looksLikeMarkdown("![架构图](https://cdn.example.com/arch.png)"),
    true,
  );
  const html = markdownToHtml(
    "前面说明\n\n![架构图](HTTPS://cdn.example.com/arch.png?w=600)\n\n[普通链接](https://example.com)",
  );
  assert.ok(html);
  assert.match(
    html,
    /<img src="https:\/\/cdn\.example\.com\/arch\.png\?w=600" alt="架构图">/,
  );
  assert.match(html, /<a href="https:\/\/example\.com">普通链接<\/a>/);
  assert.equal(
    inlineMarkdown("![恶意](javascript:alert(1))"),
    "![恶意](javascript:alert(1))",
  );
});
