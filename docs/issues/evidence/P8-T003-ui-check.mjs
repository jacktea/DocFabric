// P8-T003: fixture-console governance dashboard, filters, detail, review intent,
// keyboard and 390px states. The fixture is evidence of UI behavior only; the
// real Core integration lives in TestProjectGovernanceIntegration.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const origin = process.env.DOCFABRIC_VISUAL_ORIGIN ?? "http://127.0.0.1:5193";
const output = process.env.DOCFABRIC_VISUAL_SCREENSHOTS;
const base = origin + "/#/project/airplm/governance?demo=fixture";
const browser = await chromium.launch({ channel: "chrome" });
const errors = [];

async function open(params = "", width = 1440, height = 1000, expectHeading = true) {
  const page = await browser.newPage({
    viewport: { width, height },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    const location = message.location()?.url ?? "";
    if (
      message.type() === "error" &&
      !location.includes("favicon.ico")
    )
      errors.push(message.text() + " @ " + (location || "unknown"));
  });
  await page.goto(base + params);
  if (expectHeading) {
    await page.getByRole("heading", { name: "内容治理", exact: true }).waitFor();
  } else {
    await page.getByRole("main").waitFor();
  }
  return page;
}

async function shot(locator, name) {
  if (!output) return;
  await mkdir(output, { recursive: true });
  await locator.screenshot({
    path: path.join(output, `${name}.png`),
    animations: "disabled",
  });
}

function rows(page) {
  return page.locator('li[data-testid^="governance-row-"]');
}

try {
  // Desktop summary and default urgency list.
  const desktop = await open();
  const summary = desktop.getByLabel("治理计数");
  await summary.getByTestId("governance-summary-needs_review-count").waitFor();
  assert.equal(
    await summary.getByTestId("governance-summary-needs_review-count").innerText(),
    "2",
  );
  assert.equal(
    await summary.getByTestId("governance-summary-expired-count").innerText(),
    "1",
  );
  assert.equal(
    await summary.getByTestId("governance-summary-broken-count").innerText(),
    "2",
  );
  assert.equal(
    await summary.getByTestId("governance-summary-unassigned-count").innerText(),
    "3",
  );
  await desktop.getByText(/共 8 项治理标记，涉及 5 篇知识资产/).waitFor();
  await desktop.getByText(/当前可见文档 6 篇/).waitFor();
  assert.equal(await rows(desktop).count(), 5);
  const first = desktop.locator('li[data-testid="governance-row-doc-2"]');
  await first.getByText("2025 年度企业服务等级协议（SLA）实施细则").waitFor();
  const needs = desktop.locator('li[data-testid="governance-row-doc-1"]');
  await needs.getByText("需复核", { exact: true }).first().waitFor();
  await needs.getByText("潜在断链", { exact: true }).first().waitFor();
  await shot(desktop.getByRole("main"), "P8-T003-governance-desktop");
  await desktop.close();

  // Filters: issue type, Space, owner, editorial state and deterministic sort.
  const filtered = await open();
  await filtered.getByTestId("governance-filter-issue").selectOption("expired");
  await filtered.waitForFunction(
    () =>
      document.querySelectorAll('li[data-testid^="governance-row-"]').length ===
      1,
  );
  assert.equal(
    await filtered.getByTestId("governance-row-doc-2").count(),
    1,
  );
  await filtered.getByRole("button", { name: "清除筛选" }).click();
  await filtered.waitForFunction(
    () =>
      document.querySelectorAll('li[data-testid^="governance-row-"]').length ===
      5,
  );
  await filtered.getByTestId("governance-filter-space").selectOption({ index: 1 });
  await filtered.waitForTimeout(50);
  const spaceCount = await rows(filtered).count();
  assert(spaceCount > 0 && spaceCount < 5, "Space filter must narrow the list");
  await filtered.getByTestId("governance-filter-owner").selectOption("unassigned");
  await filtered.waitForTimeout(50);
  assert(
    (await rows(filtered).count()) >= 1,
    "unassigned owner filter must return rows",
  );
  await filtered.getByRole("button", { name: "清除筛选" }).click();
  await filtered.getByTestId("governance-filter-state").selectOption("archived");
  await filtered.waitForFunction(
    () =>
      document.querySelectorAll('li[data-testid^="governance-row-"]').length ===
      1,
  );
  assert.equal(await filtered.getByTestId("governance-row-doc-6").count(), 1);
  await filtered.getByRole("button", { name: "清除筛选" }).click();
  await filtered.getByTestId("governance-filter-sort").selectOption("review_date");
  await filtered.waitForTimeout(50);
  const order = await rows(filtered).evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-testid")),
  );
  assert.deepEqual(order, [
    "governance-row-doc-1",
    "governance-row-doc-4",
    "governance-row-doc-3",
    "governance-row-doc-2",
    "governance-row-doc-6",
  ]);
  await filtered.close();

  // Keyboard: quick filter is a real button and Enter applies the filter.
  const keyboard = await open();
  const quick = keyboard.getByRole("button", { name: "潜在断链（2）" });
  await quick.focus();
  assert.equal(
    await quick.evaluate((element) => element === document.activeElement),
    true,
  );
  await keyboard.keyboard.press("Enter");
  await keyboard.waitForFunction(
    () =>
      document.querySelectorAll('li[data-testid^="governance-row-"]').length ===
      2,
  );
  assert.equal(await keyboard.getByTestId("governance-filter-issue").inputValue(), "broken");
  await keyboard.close();

  // Detail: current WorkingCopy issues, locatable block IDs and unverified copy.
  const detail = await open();
  const detailRow = detail.getByTestId("governance-row-doc-1");
  const toggle = detailRow.getByRole("button", { name: "隐患详情" });
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await detailRow.getByText("2 坏链", { exact: false }).first().waitFor();
  await detailRow
    .getByText("目标不可用或不可见", { exact: true })
    .first()
    .waitFor();
  await detailRow.getByText("素材不存在", { exact: true }).first().waitFor();
  await detailRow.getByText("外链未校验", { exact: true }).first().waitFor();
  await detailRow.getByText("editor-ref-doc", { exact: true }).waitFor();
  await detailRow.getByRole("button", { name: "定位" }).first().waitFor();
  await detailRow
    .getByText(/不改变编校状态、Revision 或当前线上 Publication/)
    .waitFor();
  await shot(detail.getByRole("main"), "P8-T003-governance-detail");
  await detail.close();

  // Empty, error and health error/loading are mutually exclusive states.
  const empty = await open("&scenario=empty");
  await empty.getByText("当前可见范围内没有治理问题").waitFor();
  await shot(empty.getByRole("main"), "P8-T003-governance-empty");
  await empty.close();

  const failed = await open("&scenario=error", 1440, 1000, false);
  await failed.getByText("无法打开内容治理").waitFor();
  const retry = failed.getByRole("button", { name: "重试加载" });
  await retry.focus();
  assert.equal(
    await retry.evaluate((element) => element === document.activeElement),
    true,
  );
  await shot(failed.getByRole("main"), "P8-T003-governance-error");
  await failed.close();

  const healthFailed = await open("&scenario=health-error");
  await healthFailed
    .getByTestId("governance-row-doc-1")
    .getByRole("button", { name: "隐患详情" })
    .click();
  await healthFailed
    .getByTestId("governance-row-doc-1")
    .getByRole("alert")
    .waitFor();
  await healthFailed
    .getByTestId("governance-row-doc-1")
    .getByRole("button", { name: "重试检测" })
    .waitFor();
  await healthFailed.close();

  const healthLoading = await open("&scenario=health-loading");
  await healthLoading
    .getByTestId("governance-row-doc-1")
    .getByRole("button", { name: "隐患详情" })
    .click();
  await healthLoading
    .getByTestId("governance-row-doc-1")
    .getByText("正在检测依赖健康…")
    .waitFor();
  await healthLoading.close();

  // "发起复核" enters the existing editor submit confirmation; it does not
  // submit directly and does not create a ticket/workflow.
  const review = await open();
  await review
    .getByTestId("governance-row-doc-1")
    .getByRole("button", { name: "发起复核" })
    .click();
  await review.getByRole("textbox", { name: "文档正文", exact: true }).waitFor();
  await review.getByText("提交精确修订审核").waitFor();
  await review.getByTestId("governance-review-intent").waitFor();
  await review
    .getByText(/不创建工单，也不会自动下线或改变当前线上/)
    .waitFor();
  await shot(review.getByRole("main"), "P8-T003-governance-review-intent");
  await review.close();

  // Overview entry reads the same summary and navigates to the governance page.
  const overview = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  overview.setDefaultTimeout(10000);
  overview.on("pageerror", (error) => errors.push(error.message));
  await overview.goto(origin + "/#/project/airplm/overview?demo=fixture");
  await overview
    .getByTestId("overview-governance-count")
    .waitFor();
  assert.equal(
    await overview.getByTestId("overview-governance-count").innerText(),
    "8",
  );
  await overview.getByRole("button", { name: /治理问题/ }).click();
  await overview
    .getByRole("heading", { name: "内容治理", exact: true })
    .waitFor();
  await overview.close();

  // 390px: no horizontal overflow and the compact list keeps actions readable.
  const narrow = await open("", 390, 844);
  const overflow = await narrow.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(overflow <= 1, `390px horizontal overflow: ${overflow}`);
  await rows(narrow).first().getByRole("button", { name: "发起复核" }).waitFor();
  await shot(narrow.getByRole("main"), "P8-T003-governance-390");
  await narrow.close();

  if (errors.length > 0) {
    throw new Error("browser errors: " + errors.join(" | "));
  }
  console.log(
    "PASS P8-T003 UI: summary 2/1/2/3, 8 issues over 5 assets (6 visible), filters, sort, detail, empty/error/health states, review intent, overview entry, keyboard, 390px.",
  );
} finally {
  await browser.close();
}
