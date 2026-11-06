// P2-T033 浏览器走查：文字背景多色/透明度、单元格底色透明度、单元格边框、
// 表格整体外框。fixture 模式（demo=editor）下验证控件真实写入编辑器 DOM；
// 跨 reload 持久由单测往返 + 保存边界覆盖（fixture 保存为页面内存）。
import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseUrl = process.env.DOCFABRIC_ADMIN_URL ?? "http://127.0.0.1:5173";
const output =
  process.env.P2T033_SCREENSHOT ??
  "docs/issues/evidence/P2-T033-walkthrough.png";

const browser = await chromium.launch({
  executablePath:
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error" && !message.text().includes("404"))
    errors.push(message.text());
});

const setRange = async (locator, value) => {
  await locator.evaluate((element, next) => {
    const input = element;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    setter.call(input, String(next));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
};

await page.goto(
  `${baseUrl}/#/project/airplm/documents?documentId=doc-1&demo=editor`,
  { waitUntil: "networkidle" },
);
await page.locator('.tiptap[contenteditable="true"]').waitFor();

// 1. 在首个段落之后插入表格。
await page.locator(".tiptap > p").first().hover();
await page.getByRole("button", { name: "插入内容块", exact: true }).click();
await page.getByRole("menuitem", { name: "表格", exact: true }).click();
await page.locator(".table-grid-picker").waitFor();
// 2×2 表格 = 网格第 2 行第 2 列（索引 11）。
await page.locator(".table-grid-picker .grid > div").nth(11).click();
await page.locator(".tiptap table").waitFor();

// 2. 单元格边框：实线 / 3px / 蓝色 / 55%。
const firstCell = page.locator(".tiptap table td, .tiptap table th").first();
// 表格气泡在 CellSelection 下出现：用左上角菜单全选表格后关闭菜单（保持选区）。
await page.locator(".tiptap table").first().hover();
await page.getByTitle("表格选项 (全选表格并打开菜单)").click();
await page.getByTitle("表格选项 (全选表格并打开菜单)").click();
await page.locator('[data-bubble-context="table"]').waitFor({ timeout: 10000 });
await page.getByRole("button", { name: "单元格边框", exact: true }).click();
const borderPanel = page.getByTestId("border-panel");
await borderPanel.waitFor();
await borderPanel.getByRole("button", { name: "实线", exact: true }).click();
await borderPanel.getByRole("button", { name: "3px", exact: true }).click();
await borderPanel.getByRole("button", { name: "蓝", exact: true }).click();
await setRange(borderPanel.getByLabel("边框不透明度"), 55);
await page.keyboard.press("Escape");
assert.match(
  (await firstCell.getAttribute("style")) ?? "",
  /border:\s*3px solid rgba\(37, 99, 235, 0\.55\)/,
  "cell border applied",
);

// 3. 单元格底色透明度：浅黄 / 70%。
await page.getByRole("button", { name: "单元格背景色", exact: true }).click();
const fillCard = page.getByTestId("color-preset-card");
await fillCard.waitFor();
await fillCard.getByRole("button", { name: "浅黄", exact: true }).click();
await setRange(fillCard.getByLabel("不透明度", { exact: true }), 70);
await page.keyboard.press("Escape");
assert.match(
  (await firstCell.getAttribute("style")) ?? "",
  /background-color:\s*rgba\(254, 243, 199, 0\.7\)/,
  "cell background opacity applied",
);

// 4. 表格整体外框：虚线 / 2px / 深灰 / 80%。
await page.locator(".tiptap table").first().hover();
await page.getByTitle("表格选项 (全选表格并打开菜单)").click();
await page.getByRole("button", { name: /表格边框/ }).click();
const tablePanel = page.getByTestId("border-panel");
await tablePanel.waitFor();
await tablePanel.getByRole("button", { name: "虚线", exact: true }).click();
await tablePanel.getByRole("button", { name: "2px", exact: true }).click();
await tablePanel.getByRole("button", { name: "深灰", exact: true }).click();
await setRange(tablePanel.getByLabel("边框不透明度"), 80);
await page.keyboard.press("Escape");
assert.match(
  (await page.locator(".tiptap table").first().getAttribute("style")) ?? "",
  /border:\s*2px dashed rgba\(55, 65, 81, 0\.8\)/,
  "table frame applied",
);

// 5. 文字背景：浅蓝 / 65%。
const paragraph = page.locator(".tiptap p").last();
await paragraph.click();
await page.keyboard.press("Home");
await page.keyboard.down("Shift");
await page.keyboard.press("End");
await page.keyboard.up("Shift");
await page
  .getByRole("button", { name: "文字颜色与背景高亮", exact: true })
  .click();
const textCard = page.getByTestId("color-preset-card");
await textCard.waitFor();
await textCard.getByRole("button", { name: "浅蓝", exact: true }).click();
await setRange(textCard.getByLabel("文字背景不透明度", { exact: true }), 65);
await page.keyboard.press("Escape");
const markStyle = await page
  .locator(".tiptap mark")
  .first()
  .getAttribute("style");
assert.match(
  markStyle ?? "",
  /background-color:\s*rgba\(219, 234, 254, 0\.65\)/,
  "text highlight color/opacity applied",
);

// 清掉选区/气泡：点回段落折叠光标，再点属性栏让编辑器失焦。
await paragraph.click();
await page.mouse.click(1350, 500);
await page.waitForTimeout(400);
await page.screenshot({ path: output, fullPage: true });
assert.deepEqual(errors, [], "no page errors");
console.log(
  JSON.stringify(
    {
      ok: true,
      cellBorder: await firstCell.getAttribute("style"),
      tableBorder: await page
        .locator(".tiptap table")
        .first()
        .getAttribute("style"),
      highlight: markStyle,
      screenshot: output,
    },
    null,
    2,
  ),
);
await browser.close();
