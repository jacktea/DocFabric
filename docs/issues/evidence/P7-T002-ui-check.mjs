import { chromium } from "/Users/xiaogang/github/jacktea/DocFabric/node_modules/playwright/index.mjs";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on("pageerror", (err) => errors.push(String(err)));

await page.goto("http://localhost:5199/#/org?orgNav=members&demo=fixture", {
  waitUntil: "networkidle",
});
await page.getByRole("heading", { name: "成员" }).waitFor({ timeout: 10000 });

const rows = page.locator("li");
const rowCount = await rows.count();
const layout = await page
  .locator("li")
  .first()
  .evaluate((el) => getComputedStyle(el).flexDirection);
const widthOverflow = await page.evaluate(
  () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
);

// Keyboard: focus the primary action through the DOM and confirm it is reachable.
await page.getByRole("button", { name: "添加成员" }).focus();
const focusTarget = await page.evaluate(() => {
  const el = document.activeElement;
  return { tag: el?.tagName, text: el?.textContent?.trim() };
});
await page.keyboard.press("Enter");
const formVisible = await page
  .getByLabel("身份 ID")
  .isVisible()
  .catch(() => false);
await page.keyboard.press("Escape");

await page.screenshot({
  path: "/tmp/p7-t002-members-narrow.png",
  fullPage: true,
});

console.log(
  JSON.stringify({ rowCount, layout, widthOverflow, focusTarget, formVisible, errors }, null, 2),
);
await browser.close();
