// P8-T002: fixture-console dependency-health panel, retry, keyboard and narrow states.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const origin = process.env.DOCFABRIC_VISUAL_ORIGIN ?? "http://127.0.0.1:5193";
const output = process.env.DOCFABRIC_VISUAL_SCREENSHOTS;
const base =
  origin + "/#/project/airplm/documents?documentId=doc-1&demo=fixture";
const browser = await chromium.launch({ channel: "chrome" });
const errors = [];

async function open(params = "", width = 1440, height = 900) {
  const page = await browser.newPage({
    viewport: { width, height },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base + params);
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

async function panelOf(page) {
  await page.getByRole("textbox", { name: "文档正文", exact: true }).waitFor();
  const panel = page.getByRole("complementary", { name: "文档属性" });
  await panel.waitFor();
  const health = panel.getByLabel("依赖健康");
  await health.waitFor();
  return { panel, health };
}

try {
  // Healthy: current WorkingCopy and the current approved Revision both resolve.
  const desktop = await open();
  const { health } = await panelOf(desktop);
  await health.getByText("引用健康", { exact: true }).waitFor();
  await health
    .getByText("当前草稿与当前 Revision 的引用均可解析", { exact: true })
    .waitFor();
  await health.getByText("当前草稿 · zh-CN", { exact: true }).waitFor();
  await health.getByText("Revision #17 · zh-CN", { exact: true }).waitFor();
  await health
    .getByText(
      "仅检测当前草稿与当前 Revision；线上 Publication 使用固定快照，当前引用漂移不会判坏或追写旧快照。外链不做联网探测。",
      { exact: true },
    )
    .waitFor();
  await shot(health, "P8-T002-health-desktop");
  await desktop.close();

  // Broken: locatable reasons, separate unverified external state.
  const broken = await open("&scenario=health-broken");
  const brokenPanel = await panelOf(broken);
  await brokenPanel.health.getByText("3 处坏链", { exact: true }).waitFor();
  await brokenPanel.health
    .getByText("1 条外链未校验", { exact: true })
    .waitFor();
  await brokenPanel.health
    .getByText("目标不可用或不可见", { exact: true })
    .first()
    .waitFor();
  await brokenPanel.health
    .getByText("素材不存在", { exact: true })
    .first()
    .waitFor();
  await brokenPanel.health
    .getByText("外链未校验", { exact: true })
    .first()
    .waitFor();
  await brokenPanel.health
    .getByText("editor-description", { exact: true })
    .first()
    .waitFor();
  await brokenPanel.health
    .getByText("editor-asset-img", { exact: true })
    .waitFor();
  await shot(brokenPanel.health, "P8-T002-health-broken");
  await broken.close();

  // Error: explicit failure and keyboard-accessible retry; the retry recovers.
  const failed = await open("&scenario=health-error");
  const failedPanel = await panelOf(failed);
  await failedPanel.health.getByRole("alert").waitFor();
  const retry = failedPanel.health.getByRole("button", { name: "重试检测" });
  await retry.focus();
  assert.equal(
    await retry.evaluate((element) => element === document.activeElement),
    true,
  );
  await shot(failedPanel.health, "P8-T002-health-error");
  await retry.click();
  await failedPanel.health.getByRole("alert").waitFor();
  assert.equal(
    await failedPanel.health.getByText("引用健康", { exact: true }).count(),
    0,
  );
  await failed.close();

  // Health-specific loading is independent of the editor shell.
  const loading = await open("&scenario=health-loading");
  const loadingPanel = await panelOf(loading);
  await loadingPanel.health
    .getByText("正在检测正文引用…", { exact: true })
    .waitFor();
  await loading.close();

  // Viewer and archived contexts read the same report without write actions.
  const viewer = await open("&scenario=viewer");
  const viewerPanel = await panelOf(viewer);
  await viewerPanel.health.getByText("引用健康", { exact: true }).waitFor();
  await viewer.close();
  const archived = await open("&scenario=archived");
  const archivedPanel = await panelOf(archived);
  await archivedPanel.health.getByText("引用健康", { exact: true }).waitFor();
  await archived.close();

  // Narrow viewport: the properties drawer holds the panel without overflow.
  const narrow = await open("&scenario=health-broken", 390, 844);
  await narrow
    .getByRole("textbox", { name: "文档正文", exact: true })
    .waitFor();
  await narrow.getByRole("button", { name: "属性", exact: true }).click();
  const dialog = narrow.getByRole("dialog", { name: "文档属性" });
  await dialog.waitFor();
  const narrowHealth = dialog.getByLabel("依赖健康");
  await narrowHealth.waitFor();
  assert.equal(await dialog.getAttribute("aria-modal"), "true");
  const overflow = await narrow.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(overflow <= 0, `horizontal overflow ${overflow}`);
  await narrowHealth.getByText("3 处坏链", { exact: true }).waitFor();
  await shot(narrowHealth, "P8-T002-health-390");
  await narrow.close();

  assert.deepEqual(errors, []);
  console.log(
    "PASS: P8-T002 health panel healthy/broken/error-retry/loading/viewer/archived/390",
  );
} finally {
  await browser.close();
}
