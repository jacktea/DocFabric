// Runs inside P8-T005's browser harness with the same real Core and sessions.
import assert from "node:assert/strict";

export async function checkGovernance({
  origin,
  pageFor,
  capture,
  admin,
  viewer,
}) {
  const url = (project = "aep") =>
    origin + "/#/project/" + project + "/governance";
  const list = "/api/v1/projects/aep/governance";
  const health = "/api/v1/documents/aedoc/health";
  const rowId = "governance-row-aedoc";
  const adminPage = await pageFor(admin);
  const isList = (response) => new URL(response.url()).pathname === list;
  const status = adminPage.getByRole("status", { name: "正在加载内容治理" });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const pause = async (route) => {
    await gate;
    await route.continue();
  };
  await adminPage.route("**" + list + "*", pause);
  const loaded = adminPage.waitForResponse(isList);
  await adminPage.goto(url());
  try {
    await status.waitFor();
    assert.equal(await adminPage.getByTestId(rowId).count(), 0);
  } finally {
    release();
  }
  const first = await loaded;
  assert.equal(first.status(), 200);
  assert.equal((await first.json()).summary.documents, 1);
  await adminPage.unroute("**" + list + "*", pause);

  const heading = (page) =>
    page.getByRole("heading", { name: "内容治理", exact: true });
  await heading(adminPage).waitFor();
  const row = adminPage.getByTestId(rowId);
  for (const marker of ["needs_review", "expired", "broken", "unassigned"]) {
    assert.equal(
      await adminPage
        .getByTestId(`governance-summary-${marker}-count`)
        .innerText(),
      "1",
    );
  }
  const quickFilter = adminPage.getByTestId("governance-summary-broken");
  await quickFilter.focus();
  assert(await quickFilter.evaluate((node) => node === document.activeElement));
  const filtered = adminPage.waitForResponse(
    (response) =>
      isList(response) && response.url().includes("issueType=broken"),
  );
  await adminPage.keyboard.press("Enter");
  assert.equal((await filtered).status(), 200);
  assert.equal(
    await adminPage.getByTestId("governance-filter-issue").inputValue(),
    "broken",
  );

  const detail = row.getByRole("button", { name: "隐患详情" });
  const healthResponse = adminPage.waitForResponse(
    (response) => new URL(response.url()).pathname === health,
  );
  await detail.focus();
  await adminPage.keyboard.press("Enter");
  assert.equal((await healthResponse).status(), 200);
  assert.equal(await detail.getAttribute("aria-expanded"), "true");
  await row.getByText("目标不可用或不可见", { exact: true }).waitFor();
  await row.getByText("p8t006-reference", { exact: true }).waitFor();
  await row.getByRole("button", { name: "定位", exact: true }).waitFor();
  await capture(adminPage, "P8-T006-governance-desktop.png");

  await row
    .getByRole("button", { name: "发起复核", exact: true })
    .first()
    .click();
  const dialog = adminPage.getByRole("dialog", { name: "提交精确修订审核" });
  await dialog.getByTestId("governance-review-intent").waitFor();
  await dialog.getByText("Current draft guide · en", { exact: true }).waitFor();
  for (const key of ["Tab", "Shift+Tab"]) {
    await adminPage.keyboard.press(key);
    assert(
      await dialog.evaluate((node) => node.contains(document.activeElement)),
    );
  }
  await capture(adminPage, "P8-T006-governance-review.png");
  await adminPage.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  const narrow = await pageFor(admin, 390);
  await narrow.goto(url());
  await heading(narrow).waitFor();
  await narrow
    .getByTestId(rowId)
    .getByRole("button", { name: "发起复核" })
    .waitFor();
  assert(
    await heading(narrow).evaluate((node) => {
      const main = node.closest("main");
      return (
        main.scrollWidth <= main.clientWidth &&
        document.documentElement.scrollWidth <= innerWidth
      );
    }),
  );
  await capture(narrow, "P8-T006-governance-390.png");

  const abort = (route) => route.abort("failed");
  await narrow.route("**" + list + "*", abort);
  await narrow.reload();
  await narrow.getByText("无法打开内容治理", { exact: true }).waitFor();
  assert.equal(await narrow.getByTestId(rowId).count(), 0);
  await narrow.unroute("**" + list + "*", abort);
  const retry = narrow.getByRole("button", { name: "重试加载" });
  await retry.focus();
  assert(await retry.evaluate((node) => node === document.activeElement));
  await narrow.keyboard.press("Enter");
  await narrow.getByTestId(rowId).waitFor();

  await narrow.goto(url("aa-empty"));
  await narrow.getByText("当前可见范围内没有治理问题").waitFor();
  const limited = await pageFor(viewer);
  await limited.goto(url());
  await limited.getByText("当前可见范围内没有治理问题").waitFor();
  const masked = await limited.request.get(origin + list);
  assert.equal(masked.status(), 200);
  const maskedResult = await masked.json();
  assert.equal(maskedResult.summary.documents, 0);
  assert.equal(maskedResult.total, 0);
  assert.deepEqual(maskedResult.items, []);
  assert.equal((await limited.request.get(origin + health)).status(), 404);
  assert.equal(await limited.getByTestId(rowId).count(), 0);
  assert.equal(
    await limited.getByText("Current draft guide", { exact: true }).count(),
    0,
  );

  const anonymous = await pageFor(undefined);
  await anonymous.goto(url());
  await anonymous.getByRole("button", { name: "登录", exact: true }).waitFor();
  assert.equal((await anonymous.request.get(origin + list)).status(), 401);
  assert.equal(await anonymous.getByTestId(rowId).count(), 0);
  console.log(
    "PASS: real Core governance Chromium summary, masked viewer scope, loading/empty/retry, keyboard filter and detail, review dialog focus/Escape, anonymous and 390px layout",
  );
}
