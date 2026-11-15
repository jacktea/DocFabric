// P8-T001: fixture-console governance panel, keyboard, read-only and narrow states.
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

async function shot(page, name) {
  if (!output) return;
  await mkdir(output, { recursive: true });
  await page.screenshot({
    path: path.join(output, `${name}.png`),
    animations: "disabled",
  });
}

async function openDesktopPanel(page) {
  await page.getByRole("textbox", { name: "文档正文", exact: true }).waitFor();
  const panel = page.getByRole("complementary", { name: "文档属性" });
  await panel.waitFor();
  return panel;
}

try {
  // Desktop: visible governance section, due badge, keyboard order and save.
  const desktop = await open();
  const panel = await openDesktopPanel(desktop);
  const governance = panel.getByLabel("治理与复审");
  await governance.waitFor();
  assert.equal(
    await governance.getByText("需复核", { exact: true }).count(),
    1,
  );
  const owner = panel.getByLabel("文档负责人", { exact: true });
  assert.equal(await owner.inputValue(), "user-lf");
  const review = panel.getByLabel("复审日期", { exact: true });
  const expiration = panel.getByLabel("过期日期", { exact: true });
  const save = panel.getByRole("button", { name: "保存治理设置" });
  assert.equal(await review.inputValue().then(Boolean), true);
  await owner.focus();
  await desktop.keyboard.press("Tab");
  assert.equal(
    await desktop.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "复审日期",
  );
  for (
    let attempt = 0;
    attempt < 4 &&
    (await desktop.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    )) !== "过期日期";
    attempt++
  ) {
    await desktop.keyboard.press("Tab");
  }
  assert.equal(
    await desktop.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "过期日期",
  );
  await shot(desktop, "P8-T001-governance-desktop");

  await owner.selectOption("user-admin");
  await save.focus();
  assert.equal(
    await save.evaluate((el) => el === document.activeElement),
    true,
  );
  await review.fill(
    new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10),
  );
  await save.click();
  await panel.getByText("治理设置已保存", { exact: true }).waitFor();
  assert.equal(await owner.inputValue(), "user-admin");
  assert.equal(
    await governance.getByText("需复核", { exact: true }).count(),
    0,
  );
  // Empty governance state: no owner and no dates is explicit, not fabricated.
  await owner.selectOption("");
  await review.fill("");
  await expiration.fill("");
  await save.click();
  await panel.getByText("治理设置已保存", { exact: true }).waitFor();
  assert.equal(
    await governance
      .locator("span")
      .filter({ hasText: "未指派负责人" })
      .count(),
    1,
  );
  assert.equal(
    await governance.getByText("需复核", { exact: true }).count(),
    0,
  );
  assert.equal(
    await governance.getByText("已过期", { exact: true }).count(),
    0,
  );
  await shot(desktop, "P8-T001-governance-empty");
  await desktop.close();

  // Conflict: the panel reports the failure without claiming success.
  const conflict = await open("&scenario=conflict");
  const conflictPanel = await openDesktopPanel(conflict);
  await conflictPanel.getByLabel("复审日期", { exact: true }).fill("");
  await conflictPanel.getByRole("button", { name: "保存治理设置" }).click();
  await conflictPanel.getByRole("alert").waitFor();
  const conflictText = await conflictPanel.getByRole("alert").innerText();
  assert.match(conflictText, /上下文已变化/);
  assert.equal(
    await conflictPanel.getByText("治理设置已保存", { exact: true }).count(),
    0,
  );
  await shot(conflict, "P8-T001-governance-conflict");
  await conflict.close();

  // Viewer and archived contexts stay readable but read-only.
  const viewer = await open("&scenario=viewer");
  const viewerPanel = await openDesktopPanel(viewer);
  assert.equal(
    await viewerPanel.getByLabel("文档负责人", { exact: true }).isDisabled(),
    true,
  );
  assert.equal(
    await viewerPanel
      .getByRole("button", { name: "保存治理设置" })
      .isDisabled(),
    true,
  );
  await viewerPanel.getByText("当前账号没有编辑权限").waitFor();
  await viewer.close();

  const archived = await open("&scenario=archived");
  const archivedPanel = await openDesktopPanel(archived);
  await archivedPanel.getByText("归档上下文下治理设置只读").waitFor();
  await shot(archived, "P8-T001-governance-archived");
  await archived.close();

  // Narrow viewport: the properties drawer holds the same controls without overflow.
  const narrow = await open("", 390, 844);
  await narrow
    .getByRole("textbox", { name: "文档正文", exact: true })
    .waitFor();
  await narrow.getByRole("button", { name: "属性", exact: true }).click();
  const dialog = narrow.getByRole("dialog", { name: "文档属性" });
  await dialog.waitFor();
  const narrowGovernance = dialog.getByLabel("治理与复审");
  await narrowGovernance.waitFor();
  assert.equal(await dialog.getAttribute("aria-modal"), "true");
  const overflow = await narrow.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(overflow <= 0, `horizontal overflow ${overflow}`);
  await dialog.getByLabel("复审日期", { exact: true }).focus();
  assert.equal(
    await narrow.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "复审日期",
  );
  await shot(narrow, "P8-T001-governance-390");
  await narrow.close();

  // Editor-level loading and error states remain explicit.
  const loading = await open("&scenario=loading");
  await loading.getByRole("status", { name: "正在加载编辑器" }).waitFor();
  await loading.close();
  const failed = await open("&scenario=error");
  await failed.getByRole("alert").waitFor();
  await failed.getByRole("button", { name: "重试加载" }).waitFor();
  await shot(failed, "P8-T001-governance-error");
  await failed.close();

  assert.deepEqual(errors, []);
  console.log(
    "PASS: P8-T001 governance panel desktop/empty/conflict/viewer/archived/390/loading/error",
  );
} finally {
  await browser.close();
}
