// P2-T056: run with admin-search-query-core.mjs --space-settings --organization-settings.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { serveConsole } from "./admin-search-navigation-browser.mjs";

/** @typedef {import("playwright").Browser} Browser */
/** @typedef {import("playwright").Page} Page */
/** @typedef {{status: number, body: any, etag: string | null}} CoreResponse */
/** @typedef {(method: string, route: string, body?: unknown, headers?: Record<string, string>) => Promise<CoreResponse>} CoreRequest */
/** @typedef {{siteId: string, buildId: string, publicationId: string}} ActivePublication */
/** @typedef {{base: string, projectId: string, spaceId?: string, documentId?: string, adminEmail: string, memberEmail: string, password: string, sql: (query: string) => string, admin: CoreRequest, member?: CoreRequest, activePublication?: ActivePublication}} Options */

const key = () => ({ "Idempotency-Key": randomUUID() });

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

/**
 * Verifies VersionManagementView against the live Core + PostgreSQL stack:
 * 4-role matrix, create drawer key validation & duplicate 409 input retention,
 * default version switch leaving ActivePublication/documents untouched,
 * filter/no-results, 412 conflict retaining input, one-way transitions + archive freeze,
 * real server cursor pagination (pageSize=20), 1440/1024/768/390 widths, and Axe 0 violations.
 *
 * @param {Options} options
 */
export async function verifyVersionManagementBrowser(options) {
  const {
    base,
    projectId,
    documentId,
    adminEmail,
    memberEmail,
    password,
    sql,
    admin,
    member,
    activePublication,
  } = options;

  const { server, origin } = await serveConsole(base);
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  /** @type {Browser | undefined} */
  let browser;
  /** @type {Page | undefined} */
  let activePage;
  const pageErrors = /** @type {string[]} */ ([]);
  const screenshots = process.env.DOCFABRIC_VERSION_MANAGEMENT_SCREENSHOTS;

  /** @param {Page} page @param {string} file */
  async function capture(page, file) {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, { recursive: true });
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await page.screenshot({
      path: path.join(screenshots, `P2-T056-versions-${file}.png`),
      animations: "disabled",
    });
  }

  /** @param {string} email @param {string} routeUrl @param {string} [orgChoice] */
  async function loginToVersions(email, routeUrl, orgChoice) {
    assert(browser);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await context.route("https://fonts.*/**", (route) => route.abort());
    const page = await context.newPage();
    activePage = page;
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(routeUrl);
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    if (orgChoice) {
      const chooser = page.getByRole("button", {
        name: new RegExp(orgChoice),
      });
      if (await chooser.isVisible().catch(() => false)) {
        await chooser.click();
      }
    }
    await page
      .getByRole("heading", { name: "产品版本管理", exact: true })
      .waitFor();
    return page;
  }

  try {
    browser = await chromium.launch({
      executablePath: fs.existsSync(chrome) ? chrome : undefined,
    });
    console.log(`P2-T056 versions browser Chromium ${browser.version()}`);

    // 1. Real 4-role permission matrix against Core + PostgreSQL
    if (member) {
      const roleResults = [];
      try {
        for (const projectRole of [
          "viewer",
          "editor",
          "reviewer",
          "administrator",
        ]) {
          sql(
            `UPDATE project_memberships SET role='${projectRole}' WHERE project_id='${projectId}' AND user_id='member-user';`,
          );
          const memberProject = check(
            await member("GET", `/projects/${projectId}`),
            200,
          );
          const listRes = await member(
            "GET",
            `/projects/${projectId}/versions?limit=20`,
          );
          assert.equal(listRes.status, 200);
          const patchRes = await member(
            "PATCH",
            `/projects/${projectId}`,
            {
              defaultProductVersionId:
                memberProject.body.defaultProductVersionId ?? null,
            },
            { "If-Match": memberProject.etag ?? "" },
          );
          assert.equal(
            patchRes.status,
            projectRole === "administrator" ? 200 : 403,
          );
          if (projectRole !== "administrator") {
            const createRes = await member(
              "POST",
              `/projects/${projectId}/versions`,
              { key: `probe-${projectRole}`, name: "Role Probe" },
              key(),
            );
            assert.equal(createRes.status, 403);
          }
          roleResults.push({
            projectRole,
            listStatus: listRes.status,
            patchStatus: patchRes.status,
          });
        }
      } finally {
        sql(
          `UPDATE project_memberships SET role='editor' WHERE project_id='${projectId}' AND user_id='member-user';`,
        );
      }
      console.log("P2-T056 VERSION ROLES " + JSON.stringify(roleResults));
    }

    const versionsUrl = `${origin}/#/project/${projectId}/versions`;

    // 2. Non-admin (editor) browser view verifies read-only permissions & disabled controls
    const editorPage = await loginToVersions(memberEmail, versionsUrl);
    await editorPage
      .getByRole("status")
      .filter({
        hasText:
          "版本治理（创建/改名/状态推进/设为默认）需要项目管理员权限；当前角色可查看完整注册表。",
      })
      .waitFor();
    assert(
      await editorPage
        .getByRole("button", { name: "新建产品版本" })
        .isDisabled(),
    );
    await editorPage.context().close();

    // 3. Admin browser: offline error + retry recovery + empty state
    const initialList = check(
      await admin("GET", `/projects/${projectId}/versions?limit=20`),
      200,
    ).body;
    const page = await loginToVersions(adminEmail, versionsUrl);
    await page.route(
      (url) =>
        url.pathname === `/api/v1/projects/${projectId}/versions` &&
        url.searchParams.get("limit") === "20",
      (route) => route.abort("internetdisconnected"),
      { times: 1 },
    );
    await page.reload();
    await page
      .getByRole("alert")
      .filter({ hasText: "无法打开版本管理" })
      .waitFor();
    const retryRes = response(page, `/projects/${projectId}/versions`);
    await page.getByRole("button", { name: "重试加载", exact: true }).click();
    assert.equal((await retryRes).status(), 200);
    await page
      .getByRole("heading", { name: "产品版本管理", exact: true })
      .waitFor();

    if (initialList.items.length === 0) {
      await page.getByText("尚无产品版本", { exact: true }).waitFor();
    }

    // 4. Create Sheet: key validation, Esc focus restore, duplicate 409 input retention
    const createBtn = page.getByRole("button", { name: "新建产品版本" });
    await createBtn.click();
    const createSheet = page.getByRole("dialog", { name: "新建产品版本" });
    await createSheet.waitFor();
    const keyInput = createSheet.getByLabel(/版本标识 \(Identifier\)/);
    const nameInput = createSheet.getByLabel(/显示名称 \(Display Name\)/);
    assert(await keyInput.evaluate((el) => el === document.activeElement));

    await keyInput.fill("bad key!");
    await createSheet
      .getByText("形状要求：1-64 位，字母或数字开头，仅含字母、数字与 . _ -")
      .waitFor();
    assert.equal(await keyInput.getAttribute("aria-invalid"), "true");
    assert(
      await createSheet.getByRole("button", { name: "确认创建" }).isDisabled(),
    );

    await page.keyboard.press("Escape");
    await createSheet.waitFor({ state: "hidden" });
    assert(await createBtn.evaluate((el) => el === document.activeElement));

    /** @param {string} vKey @param {string} vName */
    async function createVersionUi(vKey, vName) {
      await createBtn.click();
      await createSheet.waitFor();
      await keyInput.fill(vKey);
      await nameInput.fill(vName);
      const post = response(page, `/projects/${projectId}/versions`, "POST");
      await createSheet.getByRole("button", { name: "确认创建" }).click();
      assert.equal((await post).status(), 201);
      await createSheet.waitFor({ state: "hidden" });
      await page.locator("tr", { hasText: vKey }).waitFor();
    }

    await createVersionUi("v1.0", "AirPLM 1.0 基础版");
    await createVersionUi("v2.0", "AirPLM 2.0 协同版");

    // Duplicate 409 preserves typed inputs and recovers with unique key
    await createBtn.click();
    await createSheet.waitFor();
    await keyInput.fill("v1.0");
    await nameInput.fill("重复冲突保留名称");
    const dupPost = response(page, `/projects/${projectId}/versions`, "POST");
    await createSheet.getByRole("button", { name: "确认创建" }).click();
    assert.equal((await dupPost).status(), 409);
    await createSheet
      .getByRole("alert")
      .filter({
        hasText:
          "版本标识已存在：同一项目内 key 唯一（跨项目允许重名）。请更换标识。",
      })
      .waitFor();
    assert.equal(await keyInput.inputValue(), "v1.0");
    assert.equal(await nameInput.inputValue(), "重复冲突保留名称");

    await keyInput.fill("v3.0");
    await nameInput.fill("AirPLM 3.0 旗舰版");
    const recoveredPost = response(
      page,
      `/projects/${projectId}/versions`,
      "POST",
    );
    await createSheet.getByRole("button", { name: "确认创建" }).click();
    assert.equal((await recoveredPost).status(), 201);
    await createSheet.waitFor({ state: "hidden" });

    // 5. Default product version switch + verify ActivePublication / existing document invariance
    const manifestBefore = activePublication
      ? check(
          await admin(
            "GET",
            `/public/sites/${activePublication.siteId}/publication`,
          ),
          200,
        ).body
      : null;
    const docBefore = documentId
      ? check(await admin("GET", `/documents/${documentId}`), 200).body
      : null;

    const v1Row = page.locator("tbody tr", { hasText: "v1.0" });
    const v2Row = page.locator("tbody tr", { hasText: "v2.0" });
    const setV1Default = response(page, `/projects/${projectId}`, "PATCH");
    await v1Row.getByRole("button", { name: "设为默认" }).click();
    assert.equal((await setV1Default).status(), 200);
    await page
      .getByRole("status")
      .filter({
        hasText:
          "默认产品版本已切换为 v1.0；仅影响后续新建文档/FAQ/站点的初始值，既有内容适用范围与来源规则不变。",
      })
      .waitFor();
    await v1Row.getByText("★ 是", { exact: true }).waitFor();

    const versionsAfterCreate = check(
      await admin("GET", `/projects/${projectId}/versions?limit=20`),
      200,
    ).body.items;
    const v1Obj = versionsAfterCreate.find(
      (/** @type {{key: string}} */ v) => v.key === "v1.0",
    );
    const v2Obj = versionsAfterCreate.find(
      (/** @type {{key: string}} */ v) => v.key === "v2.0",
    );
    assert(v1Obj && v2Obj);
    assert.equal(
      sql(
        `SELECT default_product_version_id FROM projects WHERE id='${projectId}';`,
      ),
      v1Obj.versionId,
    );

    if (activePublication && manifestBefore) {
      const manifestAfter = check(
        await admin(
          "GET",
          `/public/sites/${activePublication.siteId}/publication`,
        ),
        200,
      ).body;
      assert.deepEqual(manifestAfter, manifestBefore);
    }
    if (documentId && docBefore) {
      const docAfter = check(
        await admin("GET", `/documents/${documentId}`),
        200,
      ).body;
      assert.deepEqual(docAfter, docBefore);
    }

    // Switch default to v2.0 so v2.0 becomes default
    const setV2Default = response(page, `/projects/${projectId}`, "PATCH");
    await v2Row.getByRole("button", { name: "设为默认" }).click();
    assert.equal((await setV2Default).status(), 200);
    await v2Row.getByText("★ 是", { exact: true }).waitFor();
    await v1Row.getByRole("button", { name: "设为默认" }).waitFor();

    // 6. Full single-page FilterToolbar + no-results recovery
    const filterInput = page.getByRole("textbox", { name: "筛选版本" });
    await filterInput.fill("v2.0");
    assert.equal(await page.locator("tbody tr").count(), 1);
    await filterInput.fill("nonexistent-version-xyz");
    await page.getByText("未找到匹配的产品版本", { exact: true }).waitFor();
    await page.getByRole("button", { name: "清除筛选条件" }).click();
    assert.equal(await filterInput.inputValue(), "");
    assert((await page.locator("tbody tr").count()) >= 3);

    // 7. Edit Dialog: default archive protection, 412 concurrent conflict retaining input, one-way archive + detail modal
    await v2Row.getByRole("button", { name: "编辑" }).click();
    const v2Dialog = page.getByRole("dialog", { name: "编辑版本 · v2.0" });
    await v2Dialog.waitFor();
    assert(await v2Dialog.getByLabel("版本标识").isDisabled());
    await v2Dialog.getByRole("combobox", { name: "状态推进（单向）" }).click();
    await page.getByRole("option", { name: "推进到 已归档" }).click();
    await v2Dialog
      .getByText("该版本是当前默认版本：先在项目设置中清除或切换默认，再归档。")
      .waitFor();
    assert(
      await v2Dialog.getByRole("button", { name: "保存修改" }).isDisabled(),
    );
    await page.keyboard.press("Escape");
    await v2Dialog.waitFor({ state: "hidden" });

    // Switch default back to v1.0 so v2.0 can be edited & archived, and verify Core API blocks archiving default v1.0
    const setV1Again = response(page, `/projects/${projectId}`, "PATCH");
    await v1Row.getByRole("button", { name: "设为默认" }).click();
    assert.equal((await setV1Again).status(), 200);
    await v1Row.getByText("★ 是", { exact: true }).waitFor();

    const v1Tag = check(
      await admin("GET", `/versions/${v1Obj.versionId}`),
      200,
    ).etag;
    check(
      await admin(
        "PATCH",
        `/versions/${v1Obj.versionId}`,
        { status: "archived" },
        { "If-Match": v1Tag ?? "" },
      ),
      422,
    );

    // Trigger 412 conflict inside Edit Dialog for v2.0 while preserving local typed name & target status
    await v2Row.getByRole("button", { name: "编辑" }).click();
    await v2Dialog.waitFor();
    const editNameInput = v2Dialog.getByLabel(/显示名称/);
    await editNameInput.fill("本地冲突保留名称");
    await v2Dialog.getByRole("combobox", { name: "状态推进（单向）" }).click();
    await page.getByRole("option", { name: "推进到 维护中" }).click();

    const v2Fresh = check(
      await admin("GET", `/versions/${v2Obj.versionId}`),
      200,
    );
    check(
      await admin(
        "PATCH",
        `/versions/${v2Obj.versionId}`,
        { name: "服务端并发抢先名称" },
        { "If-Match": v2Fresh.etag ?? "" },
      ),
      200,
    );

    const stalePatch = response(page, `/versions/${v2Obj.versionId}`, "PATCH");
    await v2Dialog.getByRole("button", { name: "保存修改" }).click();
    assert.equal((await stalePatch).status(), 412);
    await v2Dialog
      .getByRole("alert")
      .filter({
        hasText:
          "表示已被并发修改（ETag 不一致），已加载最新数据，请核对后重试。",
      })
      .waitFor();
    await v2Dialog
      .getByRole("status")
      .filter({
        hasText:
          "服务端最新基准：服务端并发抢先名称（活跃支持）。当前本地输入已保留，可核对后重新保存或取消。",
      })
      .waitFor();
    assert.equal(await editNameInput.inputValue(), "本地冲突保留名称");

    // Retry save against refreshed ETag
    const retrySave = response(page, `/versions/${v2Obj.versionId}`, "PATCH");
    await v2Dialog.getByRole("button", { name: "保存修改" }).click();
    assert.equal((await retrySave).status(), 200);
    await v2Dialog.waitFor({ state: "hidden" });
    await v2Row.getByText("维护中", { exact: true }).waitFor();

    // Verify one-way status options (no backward transition to 活跃支持) and archive v2.0
    await v2Row.getByRole("button", { name: "编辑" }).click();
    await v2Dialog.waitFor();
    await v2Dialog.getByRole("combobox", { name: "状态推进（单向）" }).click();
    assert.equal(
      await page.getByRole("option", { name: "推进到 活跃支持" }).count(),
      0,
    );
    await page.getByRole("option", { name: "推进到 已归档" }).click();
    const archivePatch = response(
      page,
      `/versions/${v2Obj.versionId}`,
      "PATCH",
    );
    await v2Dialog.getByRole("button", { name: "保存修改" }).click();
    assert.equal((await archivePatch).status(), 200);
    await v2Dialog.waitFor({ state: "hidden" });
    await v2Row.getByText("已归档", { exact: true }).waitFor();

    const detailBtn = v2Row.getByRole("button", { name: "查看详情" });
    await detailBtn.click();
    const detailDialog = page.getByRole("dialog", { name: "版本详情 · v2.0" });
    await detailDialog.waitFor();
    await detailDialog
      .getByText(
        "已归档为冻结终态：一切写操作（含改名与状态回退）被拒绝，读取与既有内容引用保持有效；恢复不在产品范围内。",
      )
      .waitFor();
    await page.keyboard.press("Escape");
    await detailDialog.waitFor({ state: "hidden" });
    assert(await detailBtn.evaluate((el) => el === document.activeElement));

    // Confirm Core rejects post-archive mutations with 409 ARCHIVED
    const archivedGet = check(
      await admin("GET", `/versions/${v2Obj.versionId}`),
      200,
    );
    const archivedPatch = check(
      await admin(
        "PATCH",
        `/versions/${v2Obj.versionId}`,
        { name: "不可改名" },
        { "If-Match": archivedGet.etag ?? "" },
      ),
      409,
    );
    assert.equal(archivedPatch.body.code, "ARCHIVED");

    // 8. Responsive widths (1440 / 1024 / 768 / 390) + @axe-core/playwright WCAG scan
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert(
        await page
          .locator("main")
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
        `VersionManagementView <main> overflows at ${width}px`,
      );
      await capture(page, `width-${width}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const axeResult = await new AxeBuilder({ page })
      .include("main")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    assert.deepEqual(
      axeResult.violations,
      [],
      `Axe violations on VersionManagementView: ${JSON.stringify(axeResult.violations)}`,
    );

    // 9. Seed additional versions to cross pageSize=20 and verify real Core server cursor pagination
    let countNow = check(
      await admin("GET", `/projects/${projectId}/versions?limit=100`),
      200,
    ).body.items.length;
    for (let i = 1; countNow < 22; i += 1) {
      check(
        await admin(
          "POST",
          `/projects/${projectId}/versions`,
          { key: `v0.${i}`, name: `Cursor Seed ${i}` },
          key(),
        ),
        201,
      );
      countNow += 1;
    }

    const page1Get = response(page, `/projects/${projectId}/versions`);
    await page.reload();
    assert.equal((await page1Get).status(), 200);
    await page.getByText(/当前处于服务端游标分页模式（每页 20 条）/).waitFor();
    assert(await filterInput.isDisabled());
    await page
      .getByText(/第 1 页 · 当前页 20 条（存在下一页 · 服务端游标分页）/)
      .waitFor();
    assert(await page.getByRole("button", { name: "上一页" }).isDisabled());
    const nextBtn = page.getByRole("button", { name: "下一页" });
    assert(await nextBtn.isEnabled());

    const page2Get = response(page, `/projects/${projectId}/versions`);
    await nextBtn.click();
    assert.equal((await page2Get).status(), 200);
    await page
      .getByText(/第 2 页 · 当前页 \d+ 条（已到末页 · 服务端游标分页）/)
      .waitFor();
    assert(await nextBtn.isDisabled());
    const prevBtn = page.getByRole("button", { name: "上一页" });
    assert(await prevBtn.isEnabled());

    const backPage1 = response(page, `/projects/${projectId}/versions`);
    await prevBtn.click();
    assert.equal((await backPage1).status(), 200);
    await page
      .getByText(/第 1 页 · 当前页 20 条（存在下一页 · 服务端游标分页）/)
      .waitFor();
    await capture(page, "cursor-page-1");

    assert.deepEqual(pageErrors, []);
    await page.context().close();
    console.log(
      "PASS P2-T056 VersionManagementView: 4 roles, create 409 input retention, default switch invariant, FilterToolbar/no-results, 412 conflict input retention, one-way archive freeze, 1440/1024/768/390, Axe 0 violations, real server cursor pagination",
    );
  } catch (error) {
    if (activePage) {
      await capture(activePage, "failed").catch(() => {});
    }
    throw error;
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * Verifies VersionManagementView becomes read-only when its Project is archived.
 * @param {Options} options
 */
export async function verifyVersionManagementArchivedProject(options) {
  const { base, projectId, adminEmail, password, admin } = options;

  const archivedCreate = check(
    await admin(
      "POST",
      `/projects/${projectId}/versions`,
      { key: "blocked-archived", name: "Blocked By Project Archive" },
      key(),
    ),
    409,
  );
  assert.equal(archivedCreate.body.code, "ARCHIVED");

  const { server, origin } = await serveConsole(base);
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  /** @type {Browser | undefined} */
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: fs.existsSync(chrome) ? chrome : undefined,
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await context.route("https://fonts.*/**", (route) => route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(`${origin}/#/project/${projectId}/versions`);
    await page.getByLabel("邮箱").fill(adminEmail);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const orgChoice = page.getByRole("button", { name: /资料验收组织/ });
    await Promise.race([
      orgChoice.waitFor({ state: "visible" }).catch(() => undefined),
      page
        .getByRole("heading", { name: "产品版本管理", exact: true })
        .waitFor()
        .catch(() => undefined),
    ]);
    if (await orgChoice.isVisible()) {
      await orgChoice.click();
    }
    await page
      .getByRole("heading", { name: "产品版本管理", exact: true })
      .waitFor();
    await page
      .getByRole("status")
      .filter({ hasText: "当前项目已归档（只读状态）" })
      .waitFor();
    assert(
      await page.getByRole("button", { name: "新建产品版本" }).isDisabled(),
    );
    await context.close();
    console.log(
      "PASS P2-T056 VersionManagementView archived project freeze verified (409 ARCHIVED + UI read-only)",
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
