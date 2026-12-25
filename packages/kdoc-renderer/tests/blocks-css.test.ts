// 步骤条/页签/折叠块的共享呈现契约（编辑器、预览与发布读者同源样式）：
// 步骤连接线、页签顶栏与面板隐藏、折叠角标随展开态旋转。样式层测试与
// callout-contrast 同款——直接断言共享 styles.css 的关键规则。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderKdocHtml } from "../src/index.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styles = fs.readFileSync(
  path.resolve(__dirname, "../src/styles.css"),
  "utf8",
);

test("steps draw a connector line between consecutive number circles", () => {
  assert.match(styles, /\.kdoc-body \.kdoc-step:not\(:last-child\)::after/);
  assert.match(styles, /\.kdoc-body \.kdoc-step \{[\s\S]*?position: relative/);
});

test("tabs render a horizontal top bar and hide inactive panels", () => {
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-tabs > \.kdoc-tabs-bar \{[^}]*display: flex/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-tabs > \.kdoc-tabs-bar > \.kdoc-tab-btn/,
  );
  assert.match(
    styles,
    /\.kdoc-body\s+\.kdoc-tabs\s+>\s+\.kdoc-tabs-bar\s+>\s+\.kdoc-tab-btn\[aria-selected="true"\]/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-tabs > \.kdoc-tabs-panels > \.kdoc-tab > \.kdoc-tab-label \{[^}]*display: none/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-tabs > \.kdoc-tabs-panels > \.kdoc-tab\[hidden\] \{[^}]*display: none/,
  );
  // 打印/无 JS 回退：全部面板可见，内容不丢。
  assert.match(
    styles,
    /@media print \{[\s\S]*?\.kdoc-body \.kdoc-tabs > \.kdoc-tabs-panels > \.kdoc-tab\[hidden\] \{[^}]*display: block/,
  );
});

test("details use a custom chevron that rotates when open", () => {
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-details-summary\{?[\s\S]*?list-style: none/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-details-summary::-webkit-details-marker \{[^}]*display: none/,
  );
  assert.match(styles, /\.kdoc-body \.kdoc-details-summary::before/);
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-details\[open\] > \.kdoc-details-summary::before \{[^}]*rotate\(45deg\)/,
  );
});

test("table cells constrain complex nested blocks and nested table scroll containers stay bounded", () => {
  assert.match(styles, /\.kdoc-body\s+\.kdoc-td\s+>\s+:is\(/);
  assert.match(styles, /max-width:\s*100%;/);
  assert.match(
    styles,
    /\.kdoc-body\s+\.kdoc-details\s+>\s+\.kdoc-details-summary\s+\+\s+\.kdoc-table-scroll/,
  );
  const tableHtml = renderKdocHtml([
    {
      type: "table",
      id: "t-a11y",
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
                  id: "p-1",
                  content: [{ type: "text", text: "cell" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  assert.match(tableHtml, /<div class="kdoc-table-scroll" tabindex="0"><table/);
});

test("columns prevent horizontal blowout and collapse to a single column at <= 720px", () => {
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-columns \{[\s\S]*?display:\s*grid;[\s\S]*?min-width:\s*0;/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-column \{[\s\S]*?min-width:\s*0;[\s\S]*?overflow-wrap:\s*anywhere;/,
  );
  assert.match(styles, /\.kdoc-body\s+\.kdoc-column\s+:is\(/);
  assert.match(
    styles,
    /@media \(max-width:\s*720px\)\s*\{[\s\S]*?\.kdoc-body \.kdoc-columns \{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*!important;/,
  );
});

test("image figures shrink-wrap to media width, align via margins, and center captions without widening", () => {
  assert.match(
    styles,
    /\.kdoc-body figure\.kdoc-image \{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*align-items:\s*center;[^}]*width:\s*fit-content;[^}]*max-width:\s*100%;/,
  );
  assert.match(
    styles,
    /\.kdoc-body figure\.kdoc-image\[style\*="text-align: center" i\][\s\S]*?\{[^}]*margin-left:\s*auto;[^}]*margin-right:\s*auto;/,
  );
  assert.match(
    styles,
    /\.kdoc-body figure\.kdoc-image\[style\*="text-align: right" i\][\s\S]*?\{[^}]*margin-left:\s*auto;[^}]*margin-right:\s*0;/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-image-img \{[^}]*display:\s*block;[^}]*max-width:\s*100%;[^}]*height:\s*auto;/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-image-caption \{[^}]*text-align:\s*center;[^}]*overflow-wrap:\s*break-word;/,
  );
  assert.match(
    styles,
    /\.kdoc-body figure\.kdoc-image > \.kdoc-image-caption \{[^}]*width:\s*0;[^}]*min-width:\s*100%;[^}]*box-sizing:\s*border-box;/,
  );
});

test("drawing figures shrink-wrap to surface width, align via margins, and keep captions centered across all alignments", () => {
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-drawing \{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*align-items:\s*center;[^}]*width:\s*fit-content;[^}]*max-width:\s*100%;/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-drawing\[data-drawing-align="left"\] \{[^}]*margin-left:\s*0;[^}]*margin-right:\s*0;/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-drawing\[data-drawing-align="center"\] \{[^}]*margin-left:\s*auto;[^}]*margin-right:\s*auto;/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-drawing\[data-drawing-align="right"\] \{[^}]*margin-left:\s*auto;[^}]*margin-right:\s*0;/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-drawing-surface \{[^}]*display:\s*block;[^}]*max-width:\s*100%;[^}]*box-sizing:\s*border-box;/,
  );
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-drawing-caption \{[^}]*width:\s*0;[^}]*min-width:\s*100%;[^}]*box-sizing:\s*border-box;[^}]*text-align:\s*center;[^}]*overflow-wrap:\s*break-word;/,
  );
  assert.doesNotMatch(
    styles,
    /\.kdoc-drawing\[data-drawing-align="(?:left|right)"\] \.kdoc-drawing-caption/,
  );
});
