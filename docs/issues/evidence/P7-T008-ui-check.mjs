// P7-T008/P7-T009 admin console auth UI check. This script proves the browser
// state machine and the absence of the legacy manual Core connection; server
// authorization, revocation and password/token semantics are proven by
// scripts/console-identity-core.mjs and the Go real-stack integration suite.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = process.cwd();
const base = "http://127.0.0.1:5201";
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });

const server = spawn(
  "pnpm",
  ["--dir", "apps/admin-web", "dev", "--host", "127.0.0.1", "--port", "5201"],
  { cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"] },
);
let log = "";
server.stdout.on("data", (chunk) => (log += chunk));
server.stderr.on("data", (chunk) => (log += chunk));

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

const session = {
  principalId: "user-admin",
  displayName: "李文华",
  email: "admin@example.com",
  organizationId: "org-1",
  organizationName: "智汇科技",
  role: "administrator",
  authMethod: "password",
  mustChangePassword: false,
  expiresAt: "2026-11-09T20:00:00Z",
};
const organizations = {
  items: [
    {
      organizationId: "org-1",
      name: "智汇科技",
      role: "administrator",
      current: true,
    },
  ],
};
const projects = {
  items: [
    {
      projectId: "project-airplm",
      organizationId: "org-1",
      name: "AirPLM",
      lifecycle: "active",
      defaultLocale: "zh-CN",
      defaultProductVersionId: null,
    },
  ],
  nextCursor: null,
};

const json = (body, status = 200, headers = {}) => ({
  status,
  contentType: "application/json",
  headers: { "cache-control": "no-store", ...headers },
  body: JSON.stringify(body),
});

let browser;
try {
  await until(async () => (await fetch(base)).ok, "vite dev");
  browser = await chromium.launch();
  const newContext = async (options) => {
    const context = await browser.newContext(options);
    await context.route("**/fonts.googleapis.com/**", (route) => route.abort());
    await context.route("**/fonts.gstatic.com/**", (route) => route.abort());
    return context;
  };

  // 1. Login page is the only anonymous surface; legacy credential inputs are gone.
  {
    const context = await newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.route("**/api/v1/auth/session", (route) =>
      route.fulfill(json({ code: "UNAUTHENTICATED" }, 401)),
    );
    await page.goto(`${base}/#/org`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "登录" }).waitFor();
    const text = await page.locator("body").innerText();
    assert(!text.includes("Bearer 凭证"), "login page must not ask for a bearer token");
    assert(!text.includes("API 地址"), "login page must not ask for an API base URL");
    assert(!text.includes("连接 Core API"), "login page must not expose the legacy connect dialog");
    assert(text.includes("企业 SSO 登录"), "SSO entry must be available");
    assert(text.includes("忘记密码"), "recovery guidance must be visible");
    assert.equal(errors.length, 0, errors.join("\n"));
    await page.screenshot({
      path: path.join(screenshots, "P7-T008-login.png"),
      fullPage: true,
    });
    await context.close();
  }

  // 2. Successful login reaches the real organization shell.
  {
    const context = await newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    let authenticated = false;
    await page.route("**/api/v1/auth/session", (route) =>
      route.fulfill(
        authenticated
          ? json(session)
          : json({ code: "UNAUTHENTICATED" }, 401),
      ),
    );
    await page.route("**/api/v1/auth/login", (route) => {
      authenticated = true;
      return route.fulfill(
        json(
          { status: "authenticated", session },
          200,
          {
            "set-cookie":
              "docfabric_session=ui-check-session-0000000000000001; Path=/; HttpOnly; SameSite=Lax",
          },
        ),
      );
    });
    await page.route("**/api/v1/auth/organizations", (route) =>
      route.fulfill(json(organizations)),
    );
    await page.route("**/api/v1/projects**", (route) =>
      route.fulfill(json(projects)),
    );
    await page.goto(`${base}/#/org`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "登录" }).waitFor();
    await page.getByLabel("邮箱").fill("admin@example.com");
    await page.getByLabel("密码").fill("administrator password 1");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.getByRole("heading", { name: "项目", exact: true }).waitFor();
    const body = await page.locator("body").innerText();
    assert(body.includes("李文华"), "session user must appear in the shell");
    assert(body.includes("智汇科技"), "session Organization name must appear");
    assert(!body.includes("连接 Core API"), "shell must not expose the connect dialog");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert(overflow <= 1, `desktop shell overflows by ${overflow}px`);
    assert.equal(errors.length, 0, errors.join("\n"));
    await context.close();
  }

  // 3. Temporary password gate.
  {
    const context = await newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    await page.route("**/api/v1/auth/session", (route) =>
      route.fulfill(json({ ...session, mustChangePassword: true })),
    );
    await page.route("**/api/v1/auth/organizations", (route) =>
      route.fulfill(json(organizations)),
    );
    await page.goto(`${base}/#/org`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "修改临时密码" }).waitFor();
    assert(
      (await page.locator("body").innerText()).includes("完成修改后才能进入控制台"),
      "temporary-password gate copy must be explicit",
    );
    await context.close();
  }

  // 4. Demo mode remains available for offline screenshots and fixtures.
  {
    const context = await newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    await page.goto(`${base}/#/org?orgNav=members&demo=fixture`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByRole("heading", { name: "成员" }).waitFor();
    await page.getByRole("button", { name: "添加成员" }).click();
    await page.getByRole("button", { name: "创建新账号" }).waitFor();
    assert(
      (await page.locator("body").innerText()).includes("创建新账号"),
      "member management must expose the local-account creation path",
    );
    await page.getByLabel("邮箱").waitFor();
    await page.getByLabel("姓名").waitFor();
    await page.getByLabel("初始密码").waitFor();
    await page.screenshot({
      path: path.join(screenshots, "P7-T008-members-create.png"),
      fullPage: true,
    });
    await page.goto(`${base}/#/org?orgNav=tokens&demo=fixture`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByRole("heading", { name: "API 令牌" }).waitFor();
    assert(
      (await page.locator("body").innerText()).includes("签发令牌"),
      "API token page must expose the issue action",
    );
    await page.getByRole("button", { name: "签发令牌" }).first().click();
    await page.getByLabel("名称").fill("Demo integration");
    await page.getByRole("button", { name: "签发", exact: true }).click();
    await page.getByText("原始令牌只显示一次").waitFor();
    await page.screenshot({
      path: path.join(screenshots, "P7-T009-tokens.png"),
      fullPage: true,
    });
    await context.close();
  }

  // 5. Login page at 390px has no horizontal overflow.
  {
    const context = await newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    await page.route("**/api/v1/auth/session", (route) =>
      route.fulfill(json({ code: "UNAUTHENTICATED" }, 401)),
    );
    await page.goto(`${base}/#/org`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "登录" }).waitFor();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert(overflow <= 1, `login page overflows by ${overflow}px at 390px`);
    await page.screenshot({
      path: path.join(screenshots, "P7-T008-login-390.png"),
      fullPage: true,
    });
    await context.close();
  }

  // 6. Member management at 390px has no horizontal overflow.
  {
    const context = await newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(`${base}/#/org?orgNav=members&demo=fixture`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByRole("heading", { name: "成员" }).waitFor();
    await page.getByRole("button", { name: "添加成员" }).click();
    await page.getByLabel("邮箱").waitFor();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert(overflow <= 1, `member page overflows by ${overflow}px at 390px`);
    await page.screenshot({
      path: path.join(screenshots, "P7-T008-members-390.png"),
      fullPage: true,
    });
    await context.close();
  }

  console.log("PASS: P7-T008 login gate, session shell, forced password change, demo members and 390px layout");
} finally {
  if (browser) await browser.close();
  server.kill("SIGTERM");
}
