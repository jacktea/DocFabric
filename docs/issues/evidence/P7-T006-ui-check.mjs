// P7-T006 admin UI state check (fixture demo). The fixture only proves state
// mapping, keyboard reachability and responsive layout; server-side
// permissions, revocation and zero-leak denials are proven by
// scripts/identity-access-joint-core.mjs against the real Core stack.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = process.cwd();
const base = "http://127.0.0.1:5199";
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });

const server = spawn(
  "pnpm",
  ["--dir", "apps/admin-web", "dev", "--host", "127.0.0.1", "--port", "5199"],
  { cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"] },
);
let log = "";
server.stdout.on("data", (chunk) => (log += chunk));
server.stderr.on("data", (chunk) => (log += chunk));
/** @param {() => Promise<any>} probe @param {string} label */
async function until(probe, label) {
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      if (await probe()) return;
    } catch {
      // not ready
    }
    if (Date.now() > deadline) throw new Error(`timeout: ${label}\n${log}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
/** @type {import("playwright").Browser | undefined} */
let browser;
try {
  await until(async () => (await fetch(base)).ok, "vite dev");
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));

  // Organization members: roster, last-administrator marker, add-member form.
  await page.goto(`${base}/#/org?orgNav=members&demo=fixture`, {
    waitUntil: "networkidle",
  });
  await page.getByRole("heading", { name: "成员" }).waitFor();
  const rows = page.locator("li");
  assert((await rows.count()) >= 4, "fixture roster must render multiple members");
  assert(
    (await page.locator("body").innerText()).includes("最后"),
    "the roster must expose the last-administrator marker",
  );
  await page.getByRole("button", { name: "添加成员" }).focus();
  assert.equal(
    await page.evaluate(() => document.activeElement?.tagName),
    "BUTTON",
  );
  await page.keyboard.press("Enter");
  assert(await page.getByLabel("身份 ID").isVisible(), "Enter must open the add form");
  await page.keyboard.press("Escape");
  const orgWidth = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  assert.equal(orgWidth, 0, "desktop organization members must not overflow");

  // Project members and the effective-permission explanation panel.
  await page.goto(`${base}/#/project/airplm/members?demo=fixture`, {
    waitUntil: "networkidle",
  });
  await page.getByRole("heading", { name: "成员与权限" }).waitFor();
  await page.getByRole("heading", { name: "有效权限解释" }).waitFor();
  const target = page.getByLabel("选择要解释权限的成员");
  await target.waitFor();
  const options = await target.locator("option").count();
  assert(options > 0, "fixture must offer explain targets");
  await target.selectOption("user-admin");
  await page.getByRole("button", { name: "解释该成员" }).click();
  await page.waitForTimeout(1500);
  if (!(await page.getByText("生效项目角色").isVisible().catch(() => false))) {
    const text = await page.locator("main").innerText();
    console.error(
      "EXPLAIN DIAGNOSTIC:",
      text
        .split("\n")
        .filter((line) => /解释|失败|权限来源|目标|403|无权/.test(line))
        .join("\n"),
    );
  }
  await page.getByText("生效项目角色").waitFor();
  const explanationText = await page.locator("body").innerText();
  assert(
    explanationText.includes("组织角色") &&
      explanationText.includes("仅准入，不产生项目操作"),
    "the panel must explain that Organization admission is not a Project role",
  );
  assert(
    explanationText.includes("权限来源") || explanationText.includes("来源"),
    "the panel must expose the source chain",
  );
  await page.getByRole("button", { name: "解释该成员" }).focus();
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent?.trim()),
    "解释该成员",
    "explain action must be keyboard focusable",
  );
  const projectWidth = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  assert.equal(projectWidth, 0, "desktop project members must not overflow");

  // Identity integration: write-only secret, account bindings and session UI.
  await page.goto(`${base}/#/org?orgNav=integrations&demo=fixture`, {
    waitUntil: "networkidle",
  });
  await page.getByRole("heading", { name: "身份集成" }).waitFor();
  assert(
    await page.getByText("hasClientSecret").first().isVisible().catch(() => false),
    "the read surface must expose hasClientSecret rather than the secret",
  );
  const secret = page.getByLabel(/Client Secret|客户端密钥/i);
  assert.equal(
    await secret.getAttribute("type"),
    "password",
    "the client secret input must be a password field",
  );
  assert(
    (await page.locator("body").innerText()).includes("账号绑定"),
    "the identity page must expose explicit account bindings",
  );
  assert(
    (await page.locator("body").innerText()).includes("登录") ||
      (await page.locator("body").innerText()).includes("会话"),
    "the identity page must expose session/login state",
  );

  // Narrow screens: members and identity pages must stack without horizontal
  // page overflow (tables may scroll inside their own container).
  const narrow = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const narrowPage = await narrow.newPage();
  await narrowPage.goto(`${base}/#/org?orgNav=members&demo=fixture`, {
    waitUntil: "networkidle",
  });
  await narrowPage.getByRole("heading", { name: "成员" }).waitFor();
  assert.equal(
    await narrowPage.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
    0,
    "390px organization members must not overflow",
  );
  await narrowPage.screenshot({
    path: path.join(screenshots, "P7-T006-admin-members-390.png"),
    fullPage: true,
  });
  await narrowPage.goto(`${base}/#/org?orgNav=integrations&demo=fixture`, {
    waitUntil: "networkidle",
  });
  await narrowPage.getByRole("heading", { name: "身份集成" }).waitFor();
  assert.equal(
    await narrowPage.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
    0,
    "390px identity integration must not overflow",
  );
  await narrowPage.screenshot({
    path: path.join(screenshots, "P7-T006-admin-identity-390.png"),
    fullPage: true,
  });
  await narrow.close();

  assert.deepEqual(errors, [], "admin UI check must be error-free");
  console.log(
    "PASS: P7-T006 admin fixture states (members roster/last administrator, effective-permission explanation, write-only identity secret, bindings/session, keyboard focus, 390px) rendered without page errors.",
  );
  console.log(
    "LIMIT: fixture copy maps states only; server-side permissions/revocation/zero-leak denial are proven by the real-stack joint script.",
  );
  await context.close();
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server.exitCode === null) {
    server.kill("SIGTERM");
    await Promise.race([
      once(server, "exit"),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (server.exitCode === null) server.kill("SIGKILL");
  }
}
