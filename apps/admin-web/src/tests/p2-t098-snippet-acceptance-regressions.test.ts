// P2-T098：真实栈端到端验收暴露的 UI/a11y 缺陷回归（就地修复后的护栏）。
//
// 1) 复用内容选择器自动聚焦：候选数据加载完成后才渲染搜索框，焦点必须跟随
//    `loading` 结束进入搜索框（Spec §4.1「打开弹窗自动聚焦」）。修复前只在
//    挂载时 setTimeout 一次，真实加载态下焦点会落在底部模式单选上。
// 2) 深色主题 KDoc 内容桥接：选择器/片段预览里的 `.snippet-body-preview
//    .kdoc-body` 渲染在深色面板上，必须与文档编辑画布共用同一组深色 token
//    桥接，否则 `--kdoc-text` 保持浅色墨色（axe 实测 1.28:1）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

const read = (relPath: string) =>
  fs.readFileSync(path.join(srcRoot, relPath), "utf8");
const repositoryRoot = path.resolve(srcRoot, "..", "..", "..");
const readRepo = (relPath: string) =>
  fs.readFileSync(path.join(repositoryRoot, relPath), "utf8");

test("SnippetPickerModal: search autofocus follows the loading→ready transition", () => {
  const picker = read("components/snippets/SnippetPickerModal.tsx");
  // 自动聚焦 effect 必须依赖 loading，并在 loading 期间提前返回。
  assert.match(
    picker,
    /if \(loading\) return;[\s\S]*?searchInputRef\.current\?\.focus\(\)/,
    "autofocus must wait for candidates to load before focusing the search field",
  );
  assert.match(
    picker,
    /}, \[loading\]\);?/,
    "autofocus effect must re-run when loading settles",
  );
  // 搜索框本身就是真实输入控件，且带可访问名称与 testid。
  assert.match(picker, /aria-label="搜索复用内容"/);
  assert.match(picker, /data-testid="snippet-picker-search"/);
});

test("dark theme bridge covers the shared snippet body preview surface", () => {
  const css = read("index.css");
  const block = css.match(
    /\[data-console-appearance="dark"\]\s+\.document-editor\s+\.editor-page\s+\.kdoc-body[^{]*\{[\s\S]*?\n\}/,
  );
  assert.ok(block, "dark KDoc token bridge must exist");
  assert.match(
    block[0],
    /\[data-console-appearance="dark"\]\s+\.snippet-body-preview\s+\.kdoc-body/,
    "snippet body preview must share the dark KDoc token bridge",
  );
  // 桥接必须覆盖正文/次要文字两个最容易掉对比度的 token。
  assert.match(block[0], /--preview-text: var\(--foreground\)/);
  assert.match(block[0], /--preview-muted: var\(--muted-foreground\)/);
});

test("acceptance script registers only explicit absence reads as 404-tolerant", () => {
  const script = readRepo("docs/issues/evidence/P2-T098-acceptance.mjs");
  // 404 容忍必须是精确 URL 白名单，不能按状态码泛化，更不能吞 5xx。
  assert.match(script, /const EXPECTED_ABSENCE_READS = \[/);
  assert.match(script, /identity-provider\$/);
  assert.match(script, /const isExpectedAbsence = \(status, url\) =>/);
  assert.match(script, /isExpectedAbsence\(consoleStatus, source\)/);
  assert.match(script, /statusOfConsoleText/);
  assert.doesNotMatch(
    script,
    /status === 404[^\n]*return;/,
    "no blanket 404 swallowing is allowed in the acceptance script",
  );
});
