// @ts-nocheck
// Run via DOCFABRIC_ANALYTICS_BROWSER=1 pnpm core:integration.
// The Go integration supplies an isolated Core URL and authenticated sessions.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
const viteEntry = new URL(
  "../apps/admin-web/node_modules/vite/dist/node/index.js",
  import.meta.url,
).href;
const { createServer } = await import(viteEntry);

const {
  DOCFABRIC_ANALYTICS_CORE: core,
  DOCFABRIC_ANALYTICS_ADMIN_SESSION: admin,
  DOCFABRIC_ANALYTICS_VIEWER_SESSION: viewer,
  DOCFABRIC_ANALYTICS_SITE: site,
  DOCFABRIC_ANALYTICS_EMPTY_SITE: emptySite,
  DOCFABRIC_ANALYTICS_START: start,
  DOCFABRIC_ANALYTICS_END: end,
  DOCFABRIC_ANALYTICS_SCREENSHOTS: screenshots,
} = process.env;

assert(core && admin && viewer && site && emptySite && start && end);
const root = fileURLToPath(new URL("../apps/admin-web/", import.meta.url));
const screenshotDirectory = screenshots ? resolve(screenshots) : undefined;
process.chdir(root);
const vite = await createServer({
  root,
  server: {
    host: "127.0.0.1",
    port: 0,
    proxy: { "/api": { target: core, changeOrigin: true } },
  },
});
let browser;
try {
  await vite.listen();
  const origin = vite.resolvedUrls.local[0].replace(/\/$/, "");
  browser = await chromium.launch({ channel: "chrome" });
  const errors = [];
  const reportURL = "**/api/v1/projects/aep/analytics?*";
  const deepLink = (project = "aep") =>
    origin + "/#/project/" + project + "/analytics";

  async function pageFor(cookie, width = 1536) {
    const context = await browser.newContext({
      viewport: { width, height: width < 500 ? 860 : 1160 },
      reducedMotion: "reduce",
    });
    if (cookie) {
      await context.addCookies([
        {
          name: "docfabric_session",
          value: cookie,
          httpOnly: true,
          url: origin,
        },
      ]);
    }
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  }

  async function capture(page, name) {
    if (!screenshotDirectory) return;
    await mkdir(screenshotDirectory, { recursive: true });
    await page.screenshot({
      path: join(screenshotDirectory, name),
      animations: "disabled",
    });
  }

  const page = await pageFor(admin);
  let unblock;
  const hold = new Promise((resolve) => {
    unblock = resolve;
  });
  const delay = async (route) => {
    await hold;
    await route.continue();
  };
  await page.route(reportURL, delay);
  await page.goto(deepLink());
  await page.getByRole("status", { name: "正在加载访问分析" }).waitFor();
  assert.equal(await page.getByText("页面浏览量（PV）").count(), 0);
  const initialReport = page.waitForResponse(
    (res) => res.url().includes("/projects/aep/analytics?") && res.ok(),
  );
  unblock();
  await initialReport;
  await page.unroute(reportURL, delay);
  await page.getByRole("heading", { name: "访问分析" }).waitFor();
  assert.equal(await page.getByLabel("目标站点").inputValue(), site);
  await page.getByLabel("开始日期（UTC）").fill(start);
  await page.getByLabel("结束日期（UTC）").fill(end);
  const applied = page.waitForResponse(
    (res) => res.url().includes("startDate=" + start) && res.ok(),
  );
  await page.getByRole("button", { name: "应用筛选" }).focus();
  await page.keyboard.press("Enter");
  const { report } = await (await applied).json();
  assert.equal(report.totals.pageViews, 6);
  assert.equal(report.timeZone, "UTC");
  await page.getByText(start + " 至 " + end + "（UTC，含首尾）").waitFor();
  for (const [label, value] of [
    ["页面浏览量（PV）", "6"],
    ["独立访客数（UV）", "3"],
    ["站内检索次数", "3"],
    ["无结果率", "33.3%"],
    ["有帮助率", "66.7%"],
  ]) {
    const card = page
      .locator("dl > div")
      .filter({ has: page.getByText(label, { exact: true }) });
    await card.getByText(value, { exact: true }).waitFor();
  }
  assert.equal(
    await page
      .getByRole("button", { name: "应用筛选" })
      .evaluate((node) => document.activeElement === node),
    true,
  );
  await page.getByText("Analytics guide", { exact: true }).waitFor();
  await page.getByText("zzqvxrplmnt005", { exact: true }).waitFor();
  assert.equal(await page.getByText("/unknown-previous-route").count(), 0);
  await page.locator("canvas").waitFor();
  assert(
    await page.locator("canvas").evaluate((canvas) => {
      const { data } = canvas
        .getContext("2d")
        .getImageData(0, 0, canvas.width, canvas.height);
      return data.some((value, index) => index % 4 === 3 && value > 0);
    }),
  );
  await capture(page, "P8-T005-analytics-desktop.png");
  const daily = page.getByText("查看每日数据（UTC）");
  await daily.focus();
  await page.keyboard.press("Space");
  await page.getByRole("rowheader", { name: start }).waitFor();
  await page.getByRole("rowheader", { name: end }).waitFor();
  assert.deepEqual(
    await page
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: end }) })
      .getByRole("cell")
      .allTextContents(),
    ["4", "2", "2"],
  );
  await page.keyboard.press("Space");

  const abort = (route) => route.abort("failed");
  await page.route(reportURL, abort);
  await page.getByLabel("目标站点").selectOption(emptySite);
  await page.getByRole("button", { name: "应用筛选" }).click();
  await page.getByRole("alert").getByText("访问分析加载失败。").waitFor();
  assert.equal(
    await page.getByText("Analytics guide", { exact: true }).count(),
    0,
  );
  await page.unroute(reportURL, abort);
  await page.getByRole("button", { name: "重试加载" }).focus();
  await page.keyboard.press("Enter");
  await page.getByText("这个时段暂无统计数据").waitFor();
  assert.equal(await page.getByText("不计算", { exact: true }).count(), 2);
  assert(
    await page
      .getByRole("heading", { name: "访问分析" })
      .evaluate((node) => document.activeElement === node),
  );

  await page.goto(deepLink("aa-empty"));
  await page.getByText("此项目还没有发布站点").waitFor();
  assert.equal(await page.getByLabel("目标站点").count(), 0);

  const narrow = await pageFor(admin, 390);
  await narrow.goto(deepLink());
  await narrow.getByText("Analytics guide", { exact: true }).waitFor();
  assert(
    await narrow.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  assert(
    await narrow
      .getByRole("heading", { name: "访问分析" })
      .evaluate(
        (node) =>
          node.closest(".console-page").scrollWidth <=
          node.closest(".console-page").clientWidth,
      ),
  );
  assert((await narrow.getByLabel("目标站点").boundingBox()).width >= 200);
  await capture(narrow, "P8-T005-analytics-390.png");

  const limited = await pageFor(viewer);
  await limited.goto(deepLink());
  await limited
    .getByRole("alert")
    .getByText("没有权限访问此分析数据，或所选资源不可用。")
    .waitFor();
  for (const text of ["Analytics guide", "zzqvxrplmnt005", "A Report Site"]) {
    assert.equal(await limited.getByText(text, { exact: true }).count(), 0);
  }
  const anonymous = await pageFor(undefined);
  await anonymous.goto(deepLink());
  await anonymous.getByRole("button", { name: "登录", exact: true }).waitFor();
  assert.equal(await anonymous.locator("canvas").count(), 0);
  if (process.env.DOCFABRIC_GOVERNANCE_BROWSER === "1") {
    const { checkGovernance } =
      await import("./P8-T006-governance-browser.mjs");
    await checkGovernance({ origin, pageFor, capture, admin, viewer });
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: real Core analytics UI data, loading, date/site filters, chart and keyboard, retry focus, no-data/no-site, 390px layout and authenticated/anonymous boundaries",
  );
} finally {
  await browser?.close();
  await vite.close();
}
