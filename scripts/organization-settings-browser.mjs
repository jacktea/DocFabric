// P7-T011: run with admin-search-query-core.mjs --organization-settings.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { serveConsole } from "./admin-search-navigation-browser.mjs";
import { setupActivePublication } from "./space-settings-browser.mjs";

/** @typedef {Awaited<ReturnType<typeof import("playwright").chromium.launch>>} Browser */
/** @typedef {import("playwright").Page} Page */
/** @typedef {import("playwright").Locator} Locator */
/** @typedef {{status:number, body:any, etag:string|null}} CoreResponse */
/** @typedef {(method:string, route:string, body?:unknown, headers?:Record<string,string>) => Promise<CoreResponse>} CoreRequest */
/** @typedef {{base:string, projectId:string, spaceId:string, documentId:string, adminEmail:string, memberEmail:string, password:string, sql:(query:string)=>string, admin:CoreRequest, activePublication?: import("./space-settings-browser.mjs").ActivePublication}} Options */

const primaryId = "query-org";
const alternateId = "settings-second-org";
const primaryName = "Query Org";
const alternateName = "第二验收组织";
const profile = `/organizations/${primaryId}`;
const route = "#/org/settings";

/** @param {CoreResponse} result @param {number} status */
function check(result, status) {
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result;
}

/** @param {Page} page @param {string} pathname @param {string} [method] */
function response(page, pathname, method = "GET") {
  return page.waitForResponse(
    (result) =>
      new URL(result.url()).pathname === "/api/v1" + pathname &&
      result.request().method() === method,
  );
}

/** @param {Locator} locator @param {string} value */
async function waitValue(locator, value) {
  const input = await locator.elementHandle();
  await (
    await input?.ownerFrame()
  )?.waitForFunction(
    ({ element, expected }) =>
      (element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement) &&
      element.value === expected,
    { element: input, expected: value },
  );
  assert.equal(await locator.inputValue(), value);
}

/** @param {Page} page @param {string} text */
async function namedStatus(page, text) {
  await page.getByRole("status").filter({ hasText: text }).waitFor();
}

/** @param {Page} page @param {string} text */
async function announcedError(page, text) {
  const alert = page.getByRole("alert").filter({ hasText: text });
  await alert.waitFor();
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    assert(
      nodes.some(
        (node) =>
          node.role?.value === "alert" &&
          node.properties?.some(
            (property) =>
              property.name === "live" && property.value?.value === "assertive",
          ),
      ),
      "Chromium exposes an assertive error live region",
    );
    assert(
      nodes.some((node) => node.name?.value === text),
      "Chromium exposes error text",
    );
  } finally {
    await cdp.detach();
  }
}

/** @param {Page} page @param {string} file */
async function capture(page, file) {
  const directory = process.env.DOCFABRIC_ORGANIZATION_SETTINGS_SCREENSHOTS;
  if (!directory) return;
  fs.mkdirSync(directory, { recursive: true });
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await page.screenshot({
    path: path.join(directory, `P7-T011-${file}.png`),
    animations: "disabled",
  });
}

/** @param {Options} options */
export async function verifyOrganizationSettingsBrowser(options) {
  const {
    base,
    projectId,
    spaceId,
    documentId,
    adminEmail,
    memberEmail,
    password,
    sql,
    admin,
  } = options;
  const { server, origin } = await serveConsole(base);
  /** @type {Browser | undefined} */
  let browser;
  /** @type {Page | undefined} */
  let activePage;
  const pageErrors = /** @type {string[]} */ ([]);
  /** @param {string} email @param {string} [organization] */
  async function login(email, organization) {
    assert(browser);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await context.route("https://fonts.*/**", (request) => request.abort());
    const page = await context.newPage();
    activePage = page;
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(origin + route);
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    if (organization)
      await page
        .getByRole("button", { name: new RegExp(organization) })
        .click();
    await page
      .getByRole("heading", { name: "组织设置", exact: true })
      .waitFor();
    return page;
  }
  /** @param {Page} page @param {string} expectedId */
  async function switchThroughHub(page, expectedId) {
    const organization = expectedId === primaryId ? primaryName : alternateName;
    const pending = response(page, "/auth/session/organization", "POST");
    await page.getByTitle("切换企业与组织").click();
    await page
      .getByRole("dialog", { name: "切换组织" })
      .getByRole("button", { name: new RegExp(organization) })
      .click();
    const result = await pending;
    assert.equal(result.status(), 200);
    assert.equal((await result.json()).organizationId, expectedId);
  }

  try {
    const chrome =
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    browser = await chromium.launch({
      executablePath: fs.existsSync(chrome) ? chrome : undefined,
    });
    console.log(`P7-T011 browser Chromium ${browser.version()}`);
    sql(`INSERT INTO organizations(id,name) VALUES('${alternateId}','${alternateName}');
      INSERT INTO organization_memberships(organization_id,user_id,role)
        VALUES('${alternateId}','admin-user','administrator');
      UPDATE organization_memberships SET role='viewer'
        WHERE organization_id='${primaryId}' AND user_id='member-user';
      UPDATE project_memberships SET role='administrator'
        WHERE project_id='${projectId}' AND user_id='member-user';`);
    assert.equal(
      sql(
        "SELECT count(*) FROM schema_migrations WHERE version=48 AND checksum='a98a11e53150a47211f0f48d7e7814481abb08c3215de84dacc3a2c797417a4f';",
      ),
      "1",
    );
    check(
      await admin("POST", profile + "/api-tokens", {
        name: "Retained acceptance token",
        userId: "admin-user",
        expiresInDays: 1,
      }),
      201,
    );
    check(
      await admin(
        "PUT",
        profile + "/identity-provider",
        {
          issuer: "https://oidc.example.test",
          clientId: "organization-settings-acceptance",
          clientSecret: "disposable-test-secret",
          callbackUrl: base + "/auth/oidc/callback",
          allowedReturnUrls: [origin + "/"],
          enabled: true,
        },
        { "If-None-Match": "*" },
      ),
      201,
    );
    const head =
      options.activePublication ??
      (await setupActivePublication(
        admin,
        `/projects/${projectId}`,
        spaceId,
        documentId,
      ));
    const manifestPath = `/public/sites/${head.siteId}/publication`;
    const manifestBefore = check(await admin("GET", manifestPath), 200).body;
    assert.equal(manifestBefore.publicationId, head.publicationId);
    assert.equal(manifestBefore.buildId, head.buildId);

    const page = await login(adminEmail, primaryName);
    const name = page.getByLabel("组织名称", { exact: true });
    const description = page.getByLabel("组织描述", { exact: true });
    const idBox = page.locator("[data-copyable-id]").filter({
      has: page.locator("#org-profile-id"),
    });
    /** @param {string} expected */
    const waitOrgId = async (expected) => {
      await idBox.waitFor();
      assert.equal(
        await idBox.getAttribute("data-copyable-id-value"),
        expected,
      );
    };
    const save = page.getByRole("button", { name: "保存修改", exact: true });
    const heading = page.getByRole("heading", {
      name: "组织设置",
      exact: true,
    });
    const breadcrumb = page.getByRole("navigation", { name: "面包屑" });
    const navigation = page.getByRole("navigation", { name: "组织管理导航" });
    const hub = navigation.getByRole("button", { name: /^项目/ });
    await waitValue(name, primaryName);
    await waitOrgId(primaryId);
    assert.equal(await idBox.locator("input, textarea").count(), 0);
    assert.equal(
      await idBox.getByRole("button", { name: /复制 组织 ID/ }).count(),
      1,
    );
    assert.equal(await description.inputValue(), "");
    assert(await save.isDisabled());
    assert(
      await heading.evaluate((element) => document.activeElement === element),
    );
    assert.equal(
      await breadcrumb.locator("[aria-current=page]").textContent(),
      "组织设置",
    );
    assert.equal(await page.getByTitle("切换企业与组织").count(), 0);
    assert.equal(
      await page.getByRole("navigation", { name: "项目导航" }).count(),
      0,
    );

    // Deep link, real initial loading and retry after an interrupted GET.
    let releaseRead = () => {};
    const blockedRead = new Promise((resolve) => {
      releaseRead = () => resolve(undefined);
    });
    await page.route(
      "**/api/v1" + profile,
      async (request) => {
        await blockedRead;
        await request.abort("internetdisconnected");
      },
      { times: 1 },
    );
    await page.reload();
    await namedStatus(page, "正在加载组织资料");
    assert.equal(await name.count(), 0);
    releaseRead();
    await announcedError(page, "无法完成请求，请检查连接后重试。");
    const retry = response(page, profile);
    await page.getByRole("button", { name: "重试", exact: true }).click();
    assert.equal((await retry).status(), 200);
    await waitValue(name, primaryName);

    // Current membership and actual module-specific authorization.
    for (const [segment, label, endpoint, status] of [
      ["teams", "团队", "/teams", 200],
      ["members", "成员", "/members", 200],
      ["integrations", "身份集成", "/identity-provider", 200],
      ["tokens", "API 令牌", "/api-tokens", 200],
    ]) {
      const pending = response(page, profile + endpoint);
      await page
        .getByRole("link", { name: String(label), exact: true })
        .click();
      await page.waitForURL(`**/#/org/${segment}`);
      await page
        .getByRole("heading", { name: String(label), exact: true, level: 1 })
        .waitFor();
      assert.equal((await pending).status(), status);
      await page.goBack();
      await heading.waitFor();
      await page.goForward();
      await page
        .getByRole("heading", { name: String(label), exact: true, level: 1 })
        .waitFor();
      await page.goBack();
      await waitValue(name, primaryName);
    }
    const viewer = await login(memberEmail);
    await waitValue(viewer.getByLabel("组织名称"), primaryName);
    assert(
      await viewer
        .getByLabel("组织名称")
        .evaluate((input) => /** @type {HTMLInputElement} */ (input).readOnly),
    );
    assert.equal(
      await viewer.getByRole("button", { name: "保存修改" }).count(),
      0,
    );
    const identityDenied = response(viewer, profile + "/identity-provider");
    await viewer.getByRole("link", { name: "身份集成" }).click();
    assert.equal((await identityDenied).status(), 403);
    await viewer.goBack();
    const tokenDenied = response(viewer, profile + "/api-tokens");
    await viewer.getByRole("link", { name: "API 令牌" }).click();
    assert.equal((await tokenDenied).status(), 403);
    assert.equal(
      await viewer.evaluate(
        async (project) => (await fetch("/api/v1/projects/" + project)).status,
        projectId,
      ),
      200,
    );
    assert.equal(
      await viewer.evaluate(
        async (org) => (await fetch("/api/v1/organizations/" + org)).status,
        alternateId,
      ),
      404,
    );
    await viewer.context().close();
    activePage = page;
    console.log(
      "PASS O01/O02: deep link, refresh, history, four real management routes, organization viewer with Project admin, scoped 404",
    );

    // A server validation case exercising the real 422 mapper: Go trims NEL.
    await name.fill("\u0085");
    const invalid = response(page, profile, "PATCH");
    await save.click();
    assert.equal((await invalid).status(), 422);
    await announcedError(page, "服务器未接受这些资料，请检查输入。");
    assert.equal(await name.getAttribute("aria-invalid"), "true");
    assert(await name.getAttribute("aria-describedby"));
    assert.equal(await name.inputValue(), "\u0085");

    const renamed = "资料验收组织";
    const plainDescription = "<script>文字</script>\n第二行";
    await name.fill(renamed);
    await description.fill(plainDescription);
    await page.route(
      "**/api/v1" + profile,
      (request) => request.abort("internetdisconnected"),
      { times: 1 },
    );
    await save.click();
    await announcedError(page, "无法完成请求，请检查连接后重试。");
    assert.equal(await description.inputValue(), plainDescription);

    const accountSnapshot = () =>
      sql(`SELECT jsonb_build_array(
      (SELECT jsonb_agg(u ORDER BY id) FROM users u),
      (SELECT jsonb_agg(c ORDER BY id) FROM identity_credentials c),
      (SELECT jsonb_agg(i ORDER BY id) FROM organization_identity_providers i),
      (SELECT jsonb_agg(m ORDER BY organization_id,user_id) FROM organization_memberships m),
      (SELECT jsonb_agg(p ORDER BY project_id,user_id) FROM project_memberships p),
      (SELECT jsonb_agg(s ORDER BY id) FROM auth_sessions s),
      (SELECT to_jsonb(a) FROM publication_build_artifacts a WHERE build_id='${head.buildId}')
    )::text;`);
    const accountBefore = accountSnapshot();
    const strongTag = check(await admin("GET", profile), 200).etag;
    assert(strongTag?.startsWith('"'));
    let observedWrites = 0;
    let releaseWrite = () => {};
    const blockedWrite = new Promise((resolve) => {
      releaseWrite = () => resolve(undefined);
    });
    await page.route("**/api/v1" + profile, async (request) => {
      if (request.request().method() !== "PATCH") {
        await request.continue();
        return;
      }
      observedWrites += 1;
      await blockedWrite;
      await request.continue();
    });
    const written = response(page, profile, "PATCH");
    const session = response(page, "/auth/session");
    const organizations = response(page, "/auth/organizations");
    await save.click();
    await namedStatus(page, "正在保存组织资料");
    assert(await save.isDisabled());
    await page
      .locator("main form")
      .evaluate((form) =>
        /** @type {HTMLFormElement} */ (form).requestSubmit(),
      );
    await hub.click();
    assert(page.url().endsWith(route));
    releaseWrite();
    const writeResult = await written;
    assert.equal(writeResult.status(), 200);
    assert.match(writeResult.request().headers()["if-match"], /^"[^"]+"$/);
    assert.notEqual(
      writeResult.headers()["etag"],
      writeResult.request().headers()["if-match"],
    );
    assert.equal((await (await session).json()).organizationName, renamed);
    assert(
      (await (await organizations).json()).items.some(
        (/** @type {{organizationId:string,name:string}} */ item) =>
          item.organizationId === primaryId && item.name === renamed,
      ),
    );
    await namedStatus(page, "组织资料已保存");
    assert.equal(observedWrites, 1);
    await page.unroute("**/api/v1" + profile);
    await breadcrumb.getByRole("button", { name: renamed }).waitFor();
    assert.deepEqual(
      check(await admin("GET", manifestPath), 200).body,
      manifestBefore,
    );
    assert.equal(accountSnapshot(), accountBefore);
    await page.reload();
    await waitValue(name, renamed);
    assert.equal(await description.inputValue(), plainDescription);
    assert.equal(await page.locator("main script").count(), 0);
    await hub.click();
    await page.getByRole("heading", { name: "项目", exact: true }).waitFor();
    await page.locator("main").getByText(renamed, { exact: true }).waitFor();
    await page.getByTitle("切换企业与组织").click();
    await page
      .getByRole("dialog", { name: "切换组织" })
      .getByRole("button", { name: new RegExp(renamed) })
      .waitFor();
    await page.keyboard.press("Escape");
    await navigation.getByRole("button", { name: "组织设置" }).click();
    await waitValue(name, renamed);
    console.log(
      "PASS O03: persisted literal text, fresh session/list, Hub/breadcrumb/switcher, unchanged credentials/account/grants/sessions and Active Publication",
    );

    await name.fill("本地冲突草稿");
    const currentTag = check(await admin("GET", profile), 200).etag;
    check(
      await admin(
        "PATCH",
        profile,
        { description: "另一位管理员的更新" },
        { "If-Match": currentTag ?? "" },
      ),
      200,
    );
    const conflict = response(page, profile, "PATCH");
    await save.click();
    assert.equal((await conflict).status(), 412);
    await announcedError(page, "组织资料已被其他人修改。本地输入已保留。");
    assert.equal(await name.inputValue(), "本地冲突草稿");
    await page.getByRole("button", { name: "查看最新资料" }).click();
    await page.getByText("另一位管理员的更新", { exact: true }).waitFor();
    assert.equal(await description.inputValue(), plainDescription);
    const reload = page.getByRole("button", { name: "重新载入最新资料" });
    await reload.click();
    const confirm = page.getByRole("alertdialog", { name: "确认重新载入" });
    const keep = confirm.getByRole("button", { name: "保留本地修改" });
    const discard = confirm.getByRole("button", { name: "确认重新载入" });
    assert(
      await keep.evaluate((element) => element === document.activeElement),
    );
    await page.keyboard.press("Shift+Tab");
    assert(
      await discard.evaluate((element) => element === document.activeElement),
    );
    await page.keyboard.press("Tab");
    assert(
      await keep.evaluate((element) => element === document.activeElement),
    );
    await page.keyboard.press("Escape");
    await confirm.waitFor({ state: "hidden" });
    assert(
      await reload.evaluate((element) => element === document.activeElement),
    );
    assert.equal(await name.inputValue(), "本地冲突草稿");
    await reload.click();
    await discard.click();
    await waitValue(name, renamed);
    assert.equal(await description.inputValue(), "另一位管理员的更新");

    await name.fill("响应式草稿");
    const contrast = await save.evaluate((button) => {
      const { color, backgroundColor } = getComputedStyle(button);
      const luminance = (/** @type {string} */ rgb) => {
        const parts = [...rgb.matchAll(/\d+/g)]
          .slice(0, 3)
          .map(([value]) => Number(value) / 255);
        return parts
          .map((value) =>
            value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
          )
          .reduce(
            (sum, value, index) =>
              sum + value * [0.2126, 0.7152, 0.0722][index],
            0,
          );
      };
      const values = [luminance(color), luminance(backgroundColor)].sort(
        (a, b) => a - b,
      );
      return (values[1] + 0.05) / (values[0] + 0.05);
    });
    assert(contrast >= 4.5, `default primary action contrast ${contrast}`);
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const box = await name.boundingBox();
      assert(box && box.x >= 0 && box.x + box.width <= width + 1);
      assert(
        await page
          .locator("main")
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      );
      const basic = await page
        .getByRole("region", { name: "基本资料" })
        .boundingBox();
      const entries = await page
        .getByRole("region", { name: "管理入口" })
        .boundingBox();
      assert(
        basic &&
          entries &&
          (width >= 1024 ? entries.x > basic.x : entries.y > basic.y),
      );
      await capture(page, `settings-${width}`);
    }
    await page.getByRole("button", { name: "打开组织导航" }).click();
    const drawer = page.getByRole("dialog", { name: "组织导航" });
    await drawer.waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log(
      `PASS U02: 1440/1024/768/390, linked labels, keyboard modal trap/restoration, AX alerts, primary contrast ${contrast.toFixed(2)}:1`,
    );

    // In-app cancellation, rejected Back restores the original history entry.
    page.once("dialog", (dialog) => dialog.dismiss());
    await hub.click();
    assert(page.url().endsWith(route));
    assert.equal(await name.inputValue(), "响应式草稿");
    const rejectedBack = page.waitForEvent("dialog");
    const back = page.goBack();
    await (await rejectedBack).dismiss();
    await back;
    await page.waitForURL("**/" + route);
    assert.equal(await name.inputValue(), "响应式草稿");
    page.once("dialog", (dialog) => dialog.accept());
    await page.goBack();
    await page.waitForURL("**/#/org");
    await switchThroughHub(page, alternateId);
    await page.goForward();
    await waitOrgId(alternateId);
    assert.equal(await name.inputValue(), alternateName);
    assert.equal(await description.inputValue(), "");

    // Switch via another tab, then retry with the stale document's scoped route.
    await page.route(
      "**/api/v1/organizations/" + alternateId,
      (request) => request.abort(),
      { times: 1 },
    );
    await page.reload();
    await announcedError(page, "无法完成请求，请检查连接后重试。");
    const other = await page.context().newPage();
    await other.goto(origin + "/#/org");
    const changed = await other.evaluate(
      async (organizationId) =>
        (
          await fetch("/api/v1/auth/session/organization", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ organizationId }),
          })
        ).status,
      primaryId,
    );
    assert.equal(changed, 200);
    await other.close();
    const invisible = response(page, "/organizations/" + alternateId);
    await page.getByRole("button", { name: "重试", exact: true }).click();
    assert.equal((await invisible).status(), 404);
    await announcedError(page, "组织资料不可用。");
    assert.equal(await name.count(), 0);
    await page.reload();
    await waitOrgId(primaryId);
    assert.equal(await name.inputValue(), renamed);

    // Organization role removal takes effect on the next write, even though the
    // already-open form was built from a previously authorized real GET.
    await name.fill("撤权时保留的草稿");
    sql(`UPDATE organization_memberships SET role='reviewer'
      WHERE organization_id='${primaryId}' AND user_id='admin-user';`);
    const denied = response(page, profile, "PATCH");
    await save.click();
    assert.equal((await denied).status(), 403);
    await announcedError(page, "当前账号没有此操作权限。");
    assert.equal(await name.inputValue(), "撤权时保留的草稿");
    assert.equal(await save.count(), 0);
    assert.equal(check(await admin("GET", profile), 200).body.name, renamed);
    sql(`UPDATE organization_memberships SET role='administrator'
      WHERE organization_id='${primaryId}' AND user_id='admin-user';`);

    // Logout prompts before the request and never restores a discarded draft.
    const account = page.getByRole("button", { name: /Search Admin/ }).last();
    const logout = page.getByRole("button", { name: "退出登录" });
    await account.click();
    page.once("dialog", (dialog) => dialog.dismiss());
    await logout.click();
    assert(page.url().endsWith(route));
    assert.equal(await name.inputValue(), "撤权时保留的草稿");
    const logoutRequest = response(page, "/auth/logout", "POST");
    page.once("dialog", (dialog) => dialog.accept());
    await logout.click();
    assert.equal((await logoutRequest).status(), 204);
    await page.getByRole("button", { name: "登录", exact: true }).waitFor();
    const expired = await login(adminEmail, renamed);
    await waitValue(expired.getByLabel("组织名称"), renamed);
    await expired.getByLabel("组织名称").fill("会话过期前输入");
    sql(
      `DELETE FROM auth_sessions WHERE organization_id='${primaryId}' AND user_id='admin-user';`,
    );
    const unauthorized = response(expired, profile, "PATCH");
    await expired.getByRole("button", { name: "保存修改" }).click();
    assert.equal((await unauthorized).status(), 401);
    await expired.getByRole("button", { name: "登录", exact: true }).waitFor();
    assert.equal(await expired.getByLabel("组织名称").count(), 0);
    assert.deepEqual(pageErrors, []);
    console.log(
      "PASS O01/O02/U01: 412 preserves draft until confirmed, 422 field linkage, offline and retry, pending save guard, cancelled navigation/logout, cross-organization draft isolation, real 403/404/401",
    );
  } catch (error) {
    if (activePage) {
      console.error(
        "Browser state:",
        activePage.url(),
        (await activePage.locator("body").innerText()).slice(0, 2400),
      );
      await capture(activePage, "failed");
    }
    throw error;
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
