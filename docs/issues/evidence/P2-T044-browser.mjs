// P2-T044 fixture walkthrough: exact-revision review layout, states, keyboard
// and responsive behaviour at 1440/1024/768/390. Publication pages need the
// real Core/Worker stack and are covered by P2-T044-core.mjs.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const origin = process.env.DOCFABRIC_VISUAL_ORIGIN ?? "http://127.0.0.1:5211";
const output = process.env.DOCFABRIC_VISUAL_SCREENSHOTS;
const project = `${origin}/#/project/airplm`;
const review = (params = "") =>
  `${project}/documents?documentId=doc-1&demo=fixture&scenario=review&mode=review${params}`;
const browser = await chromium.launch({ channel: "chrome" });
const errors = [];

async function open(url, width) {
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 1000 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  return page;
}
async function shot(page, name) {
  if (!output) return;
  await mkdir(output, { recursive: true });
  await page.screenshot({
    path: path.join(output, `${name}.png`),
    animations: "disabled",
  });
}

for (const width of [1440, 1024, 768, 390]) {
  const page = await open(review("&revision=24&baseRevision=23"), width);
  try {
    await page.getByRole("region", { name: "隔离保护提示" }).waitFor();
    await page
      .getByText("审核中 (待审修订 #24)", { exact: false })
      .waitFor();
    assert(
      (await page.locator('[data-testid^="diff-block-"]').count()) > 0,
      "diff blocks",
    );
    const approve = page.getByRole("button", { name: "批准此修订", exact: true });
    const back = page.getByRole("button", { name: "退回修改", exact: true });
    assert.equal(await approve.isEnabled(), true);
    assert.equal(await back.isEnabled(), true);
    assert.equal(
      await approve.evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgb(26, 94, 72)",
      "console accent on the primary review action",
    );
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `horizontal overflow at ${width}`,
    );
    const geometry = await page.evaluate(() => {
      const canvas = document.querySelector(
        'section[aria-label="只读对比审校画布"]',
      );
      const aside = document.querySelector(
        'aside[aria-label="审校处置与属性检查器"]',
      );
      const a = canvas.getBoundingClientRect();
      const b = aside.getBoundingClientRect();
      return { canvasRight: a.right, canvasBottom: a.bottom, asideLeft: b.left, asideTop: b.top };
    });
    if (width >= 1280)
      assert(geometry.asideLeft >= geometry.canvasRight - 1, JSON.stringify(geometry));
    else
      assert(geometry.asideTop >= geometry.canvasBottom - 1, JSON.stringify(geometry));
    await page.getByLabel("审校批注与处置说明").fill(`走查批注 ${width}`);
    await shot(page, `review-diff-${width}`);

    await page.getByRole("button", { name: "全文", exact: true }).click();
    assert.equal(
      await page.getByRole("button", { name: "全文", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await page.locator(".kdoc-body").waitFor();
    if (width === 1440) await shot(page, "review-full-text-1440");
    await page.getByRole("button", { name: "差异", exact: true }).click();
    await page.getByLabel("审校批注与处置说明").fill("");
    await page.getByRole("button", { name: "退回修改", exact: true }).click();
    await page
      .getByText("退回修改必须填写退回理由", { exact: false })
      .waitFor();
    await page.getByLabel("审校批注与处置说明").fill(`走查批注 ${width}`);
  } finally {
    await page.close();
  }
}

// Keyboard disposition at 1440: return with a reason, then approve a fresh page.
{
  const page = await open(review("&revision=24&baseRevision=23"), 1440);
  try {
    await page.getByRole("region", { name: "隔离保护提示" }).waitFor();
    await page.getByLabel("审校批注与处置说明").fill("请补充回滚口径。");
    const back = page.getByRole("button", { name: "退回修改", exact: true });
    await back.focus();
    await page.keyboard.press("Enter");
    await page
      .getByText("已退回修订 #24 至草稿状态", { exact: false })
      .waitFor();
    await shot(page, "review-returned-1440");
  } finally {
    await page.close();
  }
  const approved = await open(review("&revision=24&baseRevision=23"), 1440);
  try {
    await approved.getByRole("region", { name: "隔离保护提示" }).waitFor();
    const approve = approved.getByRole("button", { name: "批准此修订", exact: true });
    await approve.focus();
    await approved.keyboard.press("Enter");
    await approved
      .getByText("已批准不可变修订 #24", { exact: false })
      .waitFor();
    assert.equal(await approve.isDisabled(), true);
    await shot(approved, "review-approved-1440");
  } finally {
    await approved.close();
  }
}

// Loading / error / unauthorized states of the review workspace itself.
for (const [scenario, text, shotName] of [
  ["review-history-loading", "正在加载修订审阅与差异", "review-loading-1440"],
  ["review-history-error", "加载审阅失败", "review-error-1440"],
  ["review-history-unauthorized", "登录已失效，请重新登录", "review-unauthorized-1440"],
]) {
  const page = await open(
    `${project}/documents?documentId=doc-1&demo=fixture&scenario=${scenario}&mode=review`,
    1440,
  );
  try {
    await page.getByText(text, { exact: false }).waitFor();
    await shot(page, shotName);
  } finally {
    await page.close();
  }
}

assert.deepEqual(errors, []);
console.log(
  "PASS review diff/full text at 1440/1024/768/390, inspector split, console accent, keyboard return/approve, loading/error/401",
);
await browser.close();
