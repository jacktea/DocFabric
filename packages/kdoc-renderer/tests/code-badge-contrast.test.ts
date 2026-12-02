// P9-T016：代码块语言徽章必须在共享渲染器的所有主题下保持 AA。
// 编辑器只读预览没有读者端 dark code surface 覆盖，旧规则使用
// --kdoc-code-muted（为深色代码面设计）在浅色 bar tint 上低于 4.5:1。
// 该测试锁定徽章使用与代码正文相同的 --kdoc-code-text。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styles = fs.readFileSync(
  path.resolve(__dirname, "../src/styles.css"),
  "utf8",
);

test("kdoc code language badge uses the AA code text color", () => {
  const rule = /\.kdoc-body \.kdoc-code-lang \{[\s\S]*?\}/.exec(styles);
  assert.ok(rule, ".kdoc-code-lang rule must exist");
  assert.match(
    rule[0],
    /color: var\(--kdoc-code-text\)/,
    "badge color must use --kdoc-code-text for AA contrast on every theme",
  );
  assert.doesNotMatch(
    rule[0],
    /color: var\(--kdoc-code-muted\)/,
    "badge must not fall back to the dark-surface muted token",
  );
});
