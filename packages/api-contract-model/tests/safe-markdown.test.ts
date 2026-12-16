import { test } from "node:test";
import assert from "node:assert/strict";
import {
  escapeHtml,
  isSafeMarkdownUrl,
  markdownPlainText,
  parseMarkdownInlines,
  parseSafeMarkdown,
  renderSafeMarkdownHtml,
} from "../src/safeMarkdown.ts";

test("isSafeMarkdownUrl accepts safe schemes/paths and rejects injection vectors", () => {
  assert.equal(isSafeMarkdownUrl("https://docs.example.com/a"), true);
  assert.equal(isSafeMarkdownUrl("http://localhost:8080/health"), true);
  assert.equal(isSafeMarkdownUrl("mailto:support@example.com"), true);
  assert.equal(isSafeMarkdownUrl("/docs/guide"), true);
  assert.equal(isSafeMarkdownUrl("#section-1"), true);

  assert.equal(isSafeMarkdownUrl(""), false);
  assert.equal(isSafeMarkdownUrl("   "), false);
  assert.equal(isSafeMarkdownUrl("//evil.example.com"), false);
  assert.equal(isSafeMarkdownUrl("javascript:alert(1)"), false);
  assert.equal(isSafeMarkdownUrl("data:text/html,<script>1</script>"), false);
  assert.equal(isSafeMarkdownUrl("vbscript:msgbox(1)"), false);
  assert.equal(isSafeMarkdownUrl("https://example.com\\path"), false);
  assert.equal(isSafeMarkdownUrl("java\nscript:alert(1)"), false);
  assert.equal(isSafeMarkdownUrl("https://example.com\x00/a"), false);
});

test("parseSafeMarkdown parses headings, lists, blockquotes, fenced code, and snake_case preservation", () => {
  const md = [
    "## 接口说明",
    "",
    "支持 **粗体**、*斜体*、`target_space_id` 与 user_id_token 下划线，及 [安全](https://example.com) 和 [危险](javascript:alert(1))。",
    "",
    "> 仅在 **沙箱** 环境下使用",
    "",
    "- 第一项",
    "- 第二项",
    "",
    "1. 步骤一",
    "2. 步骤二",
    "",
    "```json",
    '{"ok": true}',
    "```",
  ].join("\n");

  const blocks = parseSafeMarkdown(md);
  assert.equal(blocks.length, 6);
  assert.equal(blocks[0].kind, "heading");
  assert.equal(blocks[1].kind, "paragraph");
  assert.equal(blocks[2].kind, "blockquote");
  assert.equal(blocks[3].kind, "ul");
  assert.equal(blocks[4].kind, "ol");
  assert.equal(blocks[5].kind, "code");
  assert.equal(blocks[5].kind === "code" ? blocks[5].lang : null, "json");

  const inlines = parseMarkdownInlines(
    "token user_id_token with _word_ and __bold__",
  );
  assert.equal(
    inlines.some((n) => n.kind === "text" && n.text.includes("user_id_token")),
    true,
  );
  assert.equal(
    inlines.some((n) => n.kind === "em"),
    true,
  );
  assert.equal(
    inlines.some((n) => n.kind === "strong"),
    true,
  );

  assert.equal(
    markdownPlainText("**状态**：`running` [查看](/docs/api)"),
    "状态：running 查看",
  );
});

test("renderSafeMarkdownHtml escapes raw HTML, downgrades headings to <p>, and marks external links", () => {
  assert.equal(renderSafeMarkdownHtml(null), "");
  assert.equal(renderSafeMarkdownHtml(""), "");

  const html = renderSafeMarkdownHtml(
    [
      "# Title <img src=x onerror=alert(1)>",
      "",
      "<script>alert(1)</script> [xss](javascript:alert(1)) [ext](https://example.com) [local](/docs)",
      "",
      "```ts",
      "const tag = '<script>';",
      "```",
    ].join("\n"),
    { compact: true },
  );

  assert.match(html, /^<div class="api-md api-md-compact">/);
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("<h1>"), false);
  assert.equal(
    html.includes('<p class="api-md-heading api-md-heading-major">'),
    true,
  );
  assert.equal(
    html.includes(
      'href="https://example.com" target="_blank" rel="noopener noreferrer"',
    ),
    true,
  );
  assert.equal(html.includes('href="/docs"'), true);
  assert.equal(html.includes('href="/docs" target="_blank"'), false);
  assert.equal(html.includes('data-lang="ts"'), true);
  assert.equal(
    escapeHtml(`a&b<c>"d"'e'`),
    "a&amp;b&lt;c&gt;&quot;d&quot;&#39;e&#39;",
  );
});
