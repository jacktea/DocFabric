// P2-T051 browser acceptance against the disposable Core/PostgreSQL stack.
// Run after building admin-web: node scripts/admin-search-query-core.mjs --space-settings
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { serveConsole } from "./admin-search-navigation-browser.mjs";

/** @typedef {{status: number, body: any, etag: string | null}} Response */
/** @typedef {(method: string, route: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>} CoreRequest */
/** @typedef {{siteId: string, buildId: string, publicationId: string}} ActivePublication */
/** @typedef {{base: string, projectId: string, publishedDocument: string, spacePublic: string, spacePrivate: string, adminEmail: string, memberEmail: string, password: string, sql: (sql: string) => string, admin: CoreRequest, activePublication?: ActivePublication}} Options */
const key = () => ({ "Idempotency-Key": randomUUID() });
/** @param {Response} response @param {number} status */
function check(response, status) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  return response;
}

/** @param {CoreRequest} admin @param {string} project @param {string} spaceId @param {string} documentId @param {string} [faqCategoryId] @returns {Promise<ActivePublication>} */
export async function setupActivePublication(
  admin,
  project,
  spaceId,
  documentId,
  faqCategoryId,
) {
  const { siteId } = check(
    await admin(
      "POST",
      project + "/sites",
      {
        name: "Space Defaults Publication",
        template: "internal-knowledge",
        ownerUserId: "admin-user",
      },
      key(),
    ),
    201,
  ).body;
  const site = `/sites/${siteId}`;
  const settings = check(await admin("GET", site), 200);
  check(
    await admin(
      "PUT",
      site + "/draft",
      {
        ...settings.body.draft,
        enabledLocales: ["zh"],
        defaultLocale: "zh",
        missingLocalePolicy: "hide",
        fallbackLocale: null,
        productVersionId: null,
      },
      { "If-Match": settings.etag ?? "" },
    ),
    200,
  );
  const sources = check(await admin("GET", site + "/sources"), 200);
  /** @type {{kind: string, label: string, spaceId: string | null, collectionId: null, categoryId?: string}[]} */
  const sourceRules = [
    {
      kind: "space",
      label: "Published Space",
      spaceId,
      collectionId: null,
    },
  ];
  if (faqCategoryId) {
    sourceRules.push({
      kind: "faq_category",
      label: "Published FAQ category",
      spaceId: null,
      collectionId: null,
      categoryId: faqCategoryId,
    });
  }
  check(
    await admin(
      "PUT",
      site + "/sources",
      {
        sources: sourceRules,
      },
      { "If-Match": sources.etag ?? "" },
    ),
    200,
  );
  const navigation = check(await admin("GET", site + "/navigation"), 200);
  check(
    await admin(
      "PUT",
      site + "/navigation",
      {
        nodes: [
          {
            nodeId: "reference-doc",
            kind: "page",
            label: "Reference",
            route: "/reference",
            spaceId: null,
            collectionId: null,
            children: null,
            documentId,
          },
        ],
      },
      { "If-Match": navigation.etag ?? "" },
    ),
    200,
  );
  const { publicationId } = check(
    await admin("POST", site + "/publications", {}, key()),
    201,
  ).body;
  const { buildId } = check(
    await admin(
      "POST",
      site + `/publications/${publicationId}/builds`,
      { retryOf: null },
      key(),
    ),
    201,
  ).body;
  for (let attempt = 0; attempt < 80; attempt++) {
    const build = check(
      await admin("GET", site + "/builds/" + buildId),
      200,
    ).body;
    assert.notEqual(build.state, "failed", JSON.stringify(build));
    if (build.state === "succeeded") {
      const activation = site + `/builds/${buildId}/activation`;
      const { comparisonToken } = check(
        await admin("GET", activation),
        200,
      ).body;
      check(
        await admin(
          "POST",
          activation,
          { confirmed: true, comparisonToken },
          key(),
        ),
        201,
      );
      return { siteId, buildId, publicationId };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.fail("Worker did not finish the Publication build.");
}

/** @param {Options} options */
export async function verifySpaceSettingsBrowser(options) {
  const {
    base,
    projectId,
    publishedDocument,
    spacePublic,
    spacePrivate,
    adminEmail,
    memberEmail,
    password,
    sql,
    admin,
  } = options;
  const { server, origin } = await serveConsole(base);
  const screenshots = process.env.DOCFABRIC_SPACE_SETTINGS_SCREENSHOTS;
  const executable =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({
    executablePath: fs.existsSync(executable) ? executable : undefined,
  });
  const primary = `${origin}/#/project/${projectId}`;
  /** @param {string} email @param {string} route */
  async function login(email, route) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await context.route("https://fonts.*/**", (route) => route.abort());
    await page.goto(route);
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    return page;
  }
  /** @param {import("playwright").Page} page @param {string} file */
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
      path: path.join(screenshots, file + ".png"),
      animations: "disabled",
    });
  }
  /** @param {import("playwright").Page} page @param {string} label @param {string | RegExp} option */
  async function select(page, label, option) {
    await page.getByRole("combobox", { name: label, exact: true }).click();
    await page
      .getByRole("option", { name: option, exact: typeof option === "string" })
      .click();
  }
  /** @param {import("playwright").Page} page @param {string} pathname @param {string} method */
  function response(page, pathname, method) {
    return page.waitForResponse(
      (result) =>
        new URL(result.url()).pathname === "/api/v1" + pathname &&
        result.request().method() === method,
    );
  }
  /** @param {import("playwright").Locator} locator @param {string} value */
  async function waitValue(locator, value) {
    await locator.waitFor();
    const handle = await locator.elementHandle();
    await handle
      ?.ownerFrame()
      .then((frame) =>
        frame?.waitForFunction(
          ({ element, expected }) =>
            (element instanceof HTMLInputElement ||
              element instanceof HTMLTextAreaElement) &&
            element.value === expected,
          { element: handle, expected: value },
        ),
      );
    assert.equal(await locator.inputValue(), value);
  }

  /** @param {import("playwright").Page} page @param {import("playwright").Locator} locator */
  async function waitFocus(page, locator) {
    const target = await locator.elementHandle();
    assert(target);
    await page.waitForFunction(
      (node) => node === document.activeElement,
      target,
    );
  }

  let activePage;
  try {
    console.log(`P2-T051 browser Chromium ${browser.version()}`);
    const projectRoute = `/projects/${projectId}`;
    const createPath = projectRoute + "/spaces";
    const duplicate = "guide-conflict";
    check(
      await admin(
        "POST",
        createPath,
        { name: "Reserved slug", slug: duplicate },
        key(),
      ),
      201,
    );
    const version = check(
      await admin(
        "POST",
        projectRoute + "/versions",
        { key: "space-v1", name: "Space Version" },
        key(),
      ),
      201,
    ).body.versionId;
    const project = check(await admin("GET", projectRoute), 200);
    check(
      await admin(
        "PATCH",
        projectRoute,
        { defaultLocale: "de-DE", defaultProductVersionId: version },
        { "If-Match": project.etag ?? "" },
      ),
      200,
    );
    sql(
      "INSERT INTO teams(id,organization_id,name,metadata_version) VALUES('settings-team','query-org','Settings Team','v1');",
    );
    const page = await login(adminEmail, primary + "/spaces");
    activePage = page;
    /** @type {string[]} */
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const openSpace = page
      .getByRole("button", { name: "新建知识空间", exact: true })
      .first();
    const name = page.getByRole("textbox", { name: "空间名称" });
    const description = page.getByRole("textbox", { name: "空间描述" });
    const slug = page.getByRole("textbox", { name: /空间标识/ });
    const locale = page.getByRole("textbox", { name: "默认主语言" });
    const submitSpace = page.getByRole("button", {
      name: "创建空间",
      exact: true,
    });
    const closeDialog = page.getByRole("button", { name: "关闭", exact: true });
    const getDialog = () => page.getByRole("dialog");
    await openSpace.click();
    assert(await name.evaluate((node) => node === document.activeElement));
    await description.waitFor();
    await closeDialog.focus();
    await page.keyboard.press("Shift+Tab");
    assert(
      await submitSpace.evaluate((node) => node === document.activeElement),
    );
    await page.keyboard.press("Tab");
    assert(
      await closeDialog.evaluate((node) => node === document.activeElement),
    );
    await page.keyboard.press("Escape");
    await getDialog().waitFor({ state: "hidden" });
    await waitFocus(page, openSpace);

    await openSpace.click();
    await name.fill("  设置验收知识空间  ");
    await description.fill("Plain <b>text</b> 中文说明");
    await page.getByRole("button", { name: "更多设置" }).click();
    assert((await locale.getAttribute("placeholder"))?.includes("de-DE"));
    await slug.fill(duplicate);
    await locale.fill("fr-CA");
    const audience = page.getByRole("combobox", { name: "默认受众分类" });
    await audience.click();
    await page.getByRole("listbox").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("listbox").waitFor({ state: "hidden" });
    assert(await getDialog().isVisible());
    await select(page, "默认受众分类", /Partner/);
    await select(page, "负责团队", "Settings Team");
    await select(page, "空间负责人", "Search Member");

    let pending = response(page, createPath, "POST");
    await submitSpace.click();
    let result = await pending;
    assert.equal(result.status(), 422);
    const duplicateKey = result.request().headers()["idempotency-key"];
    await page.getByText("此标识已被使用，请换一个。").waitFor();
    assert.equal(await name.inputValue(), "  设置验收知识空间  ");
    assert.equal(await description.inputValue(), "Plain <b>text</b> 中文说明");
    await slug.fill("settings-acceptance");
    /** @type {{body: any, key: string}[]} */
    const interceptedResponses = [];
    let unblockSubmit = () => {};
    let markSubmitStarted = () => {};
    const submitStarted = new Promise((resolve) => {
      markSubmitStarted = () => resolve(undefined);
    });
    const submitGate = new Promise((resolve) => {
      unblockSubmit = () => resolve(undefined);
    });
    await page.route(
      "**" + createPath,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        markSubmitStarted();
        await submitGate;
        const real = await route.fetch();
        assert.equal(real.status(), 201);
        interceptedResponses.push({
          body: await real.json(),
          key: route.request().headers()["idempotency-key"],
        });
        await route.abort("failed");
      },
      { times: 1 },
    );
    await submitSpace.click();
    await submitStarted;
    assert(
      await getDialog().getByRole("button", { name: "创建中…" }).isDisabled(),
    );
    await page.keyboard.press("Escape");
    assert(await getDialog().isVisible());
    unblockSubmit();
    await page
      .getByRole("alert")
      .filter({ hasText: "无法连接服务器" })
      .waitFor();
    const [intercepted] = interceptedResponses;
    assert(intercepted);
    assert.notEqual(intercepted.key, duplicateKey);
    assert.equal(await slug.inputValue(), "settings-acceptance");
    pending = response(page, createPath, "POST");
    await submitSpace.click();
    result = await pending;
    assert.equal(result.status(), 201);
    assert.equal(
      result.request().headers()["idempotency-key"],
      intercepted.key,
    );
    const created = await result.json();
    assert.deepEqual(created, intercepted.body);
    assert.equal(created.name, "设置验收知识空间");
    assert.equal(created.description, "Plain <b>text</b> 中文说明");
    assert.equal(created.defaultAudience, "Partner");
    assert.equal(created.defaultLocale, "fr-CA");
    assert.equal(created.ownerTeamId, "settings-team");
    assert.equal(created.ownerUserId, "member-user");
    const spaceId = created.spaceId;
    const spacePath = `/spaces/${spaceId}`;
    await getDialog().waitFor({ state: "hidden" });
    await page.getByRole("button", { name: created.name }).waitFor();
    await page
      .getByText(created.description, { exact: true })
      .first()
      .waitFor();
    console.log(
      "PASS S01 browser full metadata, real slug error, lost response and exact replay, refreshed list",
    );

    const settings = primary + "/spaces?spaceId=" + spaceId + "&tab=settings";
    await page.goto(settings);
    await waitValue(slug, "settings-acceptance");
    assert.equal(await slug.getAttribute("readonly"), "");
    assert.equal(await name.inputValue(), created.name);
    assert.equal(await description.inputValue(), created.description);
    assert.equal(await locale.inputValue(), "fr-CA");
    await page
      .getByRole("combobox", { name: "空间负责人" })
      .getByText("Search Member")
      .waitFor();
    await page
      .getByRole("combobox", { name: "负责团队" })
      .getByText("Settings Team")
      .waitFor();
    const save = page.getByRole("button", { name: "保存修改" });
    assert(await save.isDisabled());
    await description.fill("保留本地改动");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page
      .getByRole("navigation", { name: "空间详情标签页" })
      .getByRole("button", { name: "概览" })
      .click();
    assert.equal(await description.inputValue(), "保留本地改动");
    const originalSettingsURL = page.url();
    const rejectedRoute = page
      .waitForEvent("dialog")
      .then((dialog) => dialog.dismiss());
    await page.evaluate(() => {
      window.location.hash =
        window.location.hash.split("/spaces")[0] + "/documents";
    });
    await rejectedRoute;
    await page.waitForURL(originalSettingsURL);
    assert.equal(await description.inputValue(), "保留本地改动");
    const before = check(await admin("GET", spacePath), 200);
    const concurrent = check(
      await admin(
        "PATCH",
        spacePath,
        { description: "其他会话设置" },
        { "If-Match": before.etag ?? "" },
      ),
      200,
    );
    pending = response(page, spacePath, "PATCH");
    await save.click();
    result = await pending;
    assert.equal(result.status(), 412);
    assert.equal(result.request().headers()["if-match"], before.etag);
    await page
      .getByRole("alert")
      .filter({ hasText: "设置已被其他人修改" })
      .waitFor();
    assert.equal(await description.inputValue(), "保留本地改动");
    assert(await save.isDisabled());
    await page.getByRole("button", { name: "查看最新值" }).click();
    await page.getByText("其他会话设置", { exact: true }).waitFor();
    await page
      .getByRole("region", { name: "最新维护归属" })
      .getByRole("combobox", { name: "空间负责人" })
      .getByText("Search Member", { exact: true })
      .waitFor();
    assert.equal(await description.inputValue(), "保留本地改动");
    const reload = page.getByRole("button", { name: "重新载入最新设置" });
    page.once("dialog", (dialog) => dialog.dismiss());
    await reload.click();
    assert.equal(await description.inputValue(), "保留本地改动");
    page.once("dialog", (dialog) => dialog.accept());
    await reload.click();
    await waitValue(description, "其他会话设置");
    await description.fill("空间最终描述");
    pending = response(page, spacePath, "PATCH");
    await save.click();
    result = await pending;
    assert.equal(result.status(), 200);
    assert.equal(result.request().headers()["if-match"], concurrent.etag);
    assert.deepEqual(result.request().postDataJSON(), {
      description: "空间最终描述",
    });
    await page
      .getByRole("status")
      .filter({ hasText: "空间设置已保存" })
      .waitFor();

    // Losing the Space's inherited membership must not erase or disclose the old assignee.
    sql(
      `UPDATE spaces SET permission_mode='restricted' WHERE id='${spaceId}';`,
    );
    await page.reload();
    await page
      .getByRole("combobox", { name: "空间负责人" })
      .getByText("负责人已不可用")
      .waitFor();
    assert(!(await page.getByText("Search Member", { exact: true }).count()));
    assert.equal(
      check(await admin("GET", spacePath), 200).body.ownerUserId,
      "member-user",
    );
    const dbBefore = sql(
      "SELECT md5(string_agg(row_to_json(d)::text, '' ORDER BY id)) FROM documents d;",
    );
    await locale.fill("");
    await save.click();
    await page
      .getByRole("status")
      .filter({ hasText: "空间设置已保存" })
      .waitFor();
    assert.equal(
      check(await admin("GET", spacePath), 200).body.defaultLocale,
      null,
    );
    assert.equal(
      check(await admin("GET", spacePath), 200).body.ownerUserId,
      "member-user",
    );
    assert.equal(
      sql(
        "SELECT md5(string_agg(row_to_json(d)::text, '' ORDER BY id)) FROM documents d;",
      ),
      dbBefore,
    );
    console.log(
      "PASS S02/S03/S05 browser stale If-Match, explicit compare/reload, unavailable exact candidate, original document rows",
    );

    const contrast = await save.evaluate((control) => {
      const style = getComputedStyle(control);
      /** @param {string} color */
      function luminance(color) {
        const rgb = color
          .match(/\d+/g)
          ?.slice(0, 3)
          .map((value) => {
            const channel = Number(value) / 255;
            return channel <= 0.04045
              ? channel / 12.92
              : ((channel + 0.055) / 1.055) ** 2.4;
          });
        if (!rgb || rgb.length !== 3) return NaN;
        return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
      }
      const colors = [luminance(style.color), luminance(style.backgroundColor)];
      return (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05);
    });
    assert(
      contrast >= 4.5,
      `Default theme primary button contrast ${contrast}`,
    );
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await save.isVisible());
      const inputBox = await locale.boundingBox();
      assert(
        inputBox && inputBox.x >= 0 && inputBox.x + inputBox.width <= width + 1,
      );
      await capture(page, `settings-${width}`);
    }

    // Publish an approved document before changing defaults in the serving Space.
    const head =
      options.activePublication ??
      (await setupActivePublication(
        admin,
        projectRoute,
        spacePublic,
        publishedDocument,
      ));
    const manifestPath = `/public/sites/${head.siteId}/publication`;
    const publicationBefore = check(await admin("GET", manifestPath), 200).body;
    assert.equal(publicationBefore.publicationId, head.publicationId);
    assert.equal(publicationBefore.buildId, head.buildId);
    const existingContent = () =>
      sql(
        `SELECT jsonb_build_array(
        (SELECT jsonb_agg(d ORDER BY id) FROM documents d),
        (SELECT jsonb_agg(v ORDER BY document_id,locale) FROM document_variants v),
        (SELECT jsonb_agg(r ORDER BY document_id,locale,revision_no) FROM document_revisions r),
        (SELECT jsonb_agg(f ORDER BY id) FROM faqs f),
        (SELECT jsonb_agg(r ORDER BY faq_id,locale,revision_no) FROM faq_revisions r),
        (SELECT to_jsonb(a) FROM publication_build_artifacts a WHERE build_id='${head.buildId}')
      )::text;`,
      );
    const beforeExistingContent = existingContent();
    const source = check(await admin("GET", `/spaces/${spacePublic}`), 200);
    await page.goto(primary + `/spaces?spaceId=${spacePublic}&tab=settings`);
    await locale.fill("ja-JP");
    await select(page, "默认受众分类", /Internal/);
    pending = response(page, `/spaces/${spacePublic}`, "PATCH");
    await save.click();
    assert.equal((await pending).status(), 200);
    assert.deepEqual(
      check(await admin("GET", manifestPath), 200).body,
      publicationBefore,
    );
    assert.equal(existingContent(), beforeExistingContent);
    console.log(
      "PASS S05 browser Space save with existing approved content, active reader manifest and exact artifact receipt",
    );
    const collection = check(
      await admin(
        "POST",
        `/spaces/${spacePublic}/collections`,
        { name: "Same-space collection" },
        key(),
      ),
      201,
    ).body;
    await page.setViewportSize({ width: 1440, height: 900 });
    const docTitle = page.getByRole("textbox", { name: "文档标题" });
    const docLocale = page.getByLabel("首选语言");
    const docAudience = page.getByRole("combobox", { name: "受众分类" });
    const docCreate = page.getByRole("button", {
      name: "创建文档",
      exact: true,
    });
    const openDoc = page.getByRole("button", { name: "新建文档", exact: true });
    const loadedSpace = check(await admin("GET", spacePath), 200);
    const spaceName = loadedSpace.body.name;
    const sourceName = source.body.name;
    await page.goto(primary + "/documents");
    await openDoc.click();
    const currentSelect = page.getByRole("combobox", { name: "所属知识空间" });
    await currentSelect.waitFor();

    // Force an earlier genuine GET response to finish after the later Space.
    if (!(await currentSelect.innerText()).includes(spaceName))
      await select(page, "所属知识空间", spaceName);
    await waitValue(docLocale, "de-DE");
    let releaseOld = () => {};
    let markHeld = () => {};
    const held = new Promise((resolve) => {
      markHeld = () => resolve(undefined);
    });
    const oldGate = new Promise((resolve) => {
      releaseOld = () => resolve(undefined);
    });
    await page.route(
      "**/api/v1/spaces/" + spacePublic,
      async (route) => {
        const real = await route.fetch();
        assert.equal(real.status(), 200);
        markHeld();
        await oldGate;
        await route.fulfill({ response: real }).catch(() => {});
      },
      { times: 1 },
    );
    await select(page, "所属知识空间", sourceName);
    await held;
    assert(await docCreate.isDisabled());
    await docTitle.fill("Doc list explicit");
    await select(page, "所属知识空间", spaceName);
    await waitValue(docLocale, "de-DE");
    await docAudience.getByText(/Partner/).waitFor();
    releaseOld();
    await docLocale.fill("es-MX");
    await select(page, "所属知识空间", sourceName);
    await docAudience.getByText(/Internal/).waitFor();
    await page.getByRole("checkbox", { name: collection.name }).check();
    await select(page, "受众分类", /Private/);
    await select(page, "所属知识空间", spaceName);
    await docAudience.getByText(/Private/).waitFor();
    assert.equal(await docLocale.inputValue(), "es-MX");
    assert.equal(
      await page.getByRole("checkbox", { name: collection.name }).count(),
      0,
    );
    pending = response(page, spacePath + "/documents", "POST");
    await docCreate.click();
    result = await pending;
    assert.equal(result.status(), 201);
    const payload = result.request().postDataJSON();
    assert.equal(payload.locale, "es-MX");
    assert.equal(payload.audience, "Private");
    assert.deepEqual(payload.membership, {
      collectionIds: [],
      primaryCollectionId: null,
    });
    assert(!("applicableProductVersionIds" in payload));
    assert.deepEqual(
      (await result.json()).variants[0].applicableProductVersionIds,
      [version],
    );
    await getDialog().waitFor({ state: "hidden" });

    for (const tab of ["overview", "structure"]) {
      await page.goto(primary + `/spaces?spaceId=${spacePublic}&tab=${tab}`);
      await openDoc.click();
      await waitValue(docLocale, "ja-JP");
      await docAudience.getByText(/Internal/).waitFor();
      if (tab === "overview") {
        const original = check(
          await admin("GET", `/spaces/${spacePublic}`),
          200,
        );
        const updated = check(
          await admin(
            "PATCH",
            `/spaces/${spacePublic}`,
            { defaultLocale: "it-IT" },
            { "If-Match": original.etag ?? "" },
          ),
          200,
        );
        assert.equal(await docLocale.inputValue(), "ja-JP");
        check(
          await admin(
            "PATCH",
            `/spaces/${spacePublic}`,
            { defaultLocale: "ja-JP" },
            { "If-Match": updated.etag ?? "" },
          ),
          200,
        );
      }
      await docTitle.fill("Doc via " + tab);
      await page.getByRole("checkbox", { name: collection.name }).check();
      pending = response(page, `/spaces/${spacePublic}/documents`, "POST");
      await docCreate.click();
      result = await pending;
      assert.equal(result.status(), 201);
      assert.deepEqual(result.request().postDataJSON().membership, {
        collectionIds: [collection.collectionId],
        primaryCollectionId: collection.collectionId,
      });
      await getDialog().waitFor({ state: "hidden" });
    }

    const emptyProject = check(
      await admin(
        "POST",
        "/projects",
        {
          organizationId: "query-org",
          name: "Space Settings Onboarding",
          defaultLocale: "pt-BR",
        },
        key(),
      ),
      201,
    ).body.projectId;
    const onboardingPath = `${origin}/#/project/${emptyProject}`;
    await page.goto(onboardingPath + "/overview");
    await page.reload();
    await page.getByTestId("onboarding-step-space").click();
    await page.getByTestId("onboarding-cta").click();
    await page
      .getByRole("button", { name: "新建知识空间", exact: true })
      .last()
      .click();
    await name.fill("First Space");
    await description.waitFor();
    pending = response(page, `/projects/${emptyProject}/spaces`, "POST");
    await submitSpace.click();
    result = await pending;
    assert.equal(result.status(), 201);
    const onboarding = await result.json();
    assert.match(onboarding.slug, /^space-[0-9a-f]+$/);
    assert.equal(onboarding.defaultLocale, null);
    await getDialog().waitFor({ state: "hidden" });
    await page.goto(onboardingPath + "/overview");
    await page.getByTestId("onboarding-step-document").click();
    await page.getByTestId("onboarding-cta").click();
    await waitValue(docLocale, "pt-BR");
    await docAudience.getByText(/Customer/).waitFor();
    await page.getByText("当前空间暂无集合，文档将位于空间根节点。").waitFor();
    await docTitle.fill("Doc via onboarding");
    pending = response(page, `/spaces/${onboarding.spaceId}/documents`, "POST");
    await docCreate.click();
    result = await pending;
    assert.equal(result.status(), 201);
    await getDialog().waitFor({ state: "hidden" });
    const emptyListProject = check(
      await admin(
        "POST",
        "/projects",
        {
          organizationId: "query-org",
          name: "Space Settings Empty Documents",
          defaultLocale: "nl-NL",
        },
        key(),
      ),
      201,
    ).body.projectId;
    const emptyListSpace = check(
      await admin(
        "POST",
        `/projects/${emptyListProject}/spaces`,
        {
          name: "Empty Docs Space",
          defaultAudience: "Partner",
        },
        key(),
      ),
      201,
    ).body.spaceId;
    sql(
      `INSERT INTO project_memberships VALUES('${emptyListProject}', 'member-user', 'viewer');`,
    );
    const emptyDocuments = `${origin}/#/project/${emptyListProject}/documents`;
    const member = await login(memberEmail, emptyDocuments);
    await member.getByText("暂无知识文档", { exact: true }).waitFor();
    assert.equal(
      await member.getByRole("button", { name: /新建.*文档/ }).count(),
      0,
    );
    await page.goto(emptyDocuments);
    await page.reload();
    await page
      .getByRole("button", { name: "新建第一篇文档", exact: true })
      .click();
    await waitValue(docLocale, "nl-NL");
    await docAudience.getByText(/Partner/).waitFor();
    await docTitle.fill("Doc via empty state");
    pending = response(page, `/spaces/${emptyListSpace}/documents`, "POST");
    await docCreate.click();
    result = await pending;
    assert.equal(result.status(), 201);
    await getDialog().waitFor({ state: "hidden" });
    console.log(
      "PASS S04 browser document list header and empty state, Space overview, structure, onboarding, project defaults, edited fields, delayed old Space and Collection scope",
    );

    await member.goto(primary + `/spaces?spaceId=${spacePublic}&tab=settings`);
    await member
      .getByRole("status")
      .filter({ hasText: "当前账号仅可查看空间设置" })
      .waitFor();
    assert.equal(
      await member
        .getByRole("textbox", { name: "空间名称" })
        .getAttribute("readonly"),
      "",
    );
    assert.equal(
      await member.getByRole("button", { name: "保存修改" }).count(),
      0,
    );
    await member.goto(primary + `/spaces?spaceId=${spacePrivate}&tab=settings`);
    await member
      .getByText(/知识空间未找到|目标不存在|不存在或不可见/)
      .first()
      .waitFor();
    sql(
      `UPDATE project_memberships SET role='administrator' WHERE project_id='${projectId}' AND user_id='member-user';`,
    );
    await member.goto(primary + `/spaces?spaceId=${spacePublic}&tab=settings`);
    await member.reload();
    const memberSave = member.getByRole("button", { name: "保存修改" });
    await memberSave.waitFor();
    await member
      .getByRole("textbox", { name: "空间描述" })
      .fill("Revoked input");
    sql(
      `UPDATE project_memberships SET role='editor' WHERE project_id='${projectId}' AND user_id='member-user';`,
    );
    const denied = response(member, `/spaces/${spacePublic}`, "PATCH");
    await memberSave.click();
    assert.equal((await denied).status(), 403);
    await member
      .getByRole("status")
      .filter({ hasText: "当前账号仅可查看空间设置" })
      .waitFor();
    await member.context().close();

    // Failed read during creation retains the title and requires a successful retry.
    await page.goto(onboardingPath + "/documents");
    await page.route(
      "**/api/v1/spaces/" + onboarding.spaceId,
      (route) => route.abort("failed"),
      { times: 1 },
    );
    await openDoc.click();
    await docTitle.fill("Read retry input");
    await page
      .getByRole("alert")
      .filter({ hasText: "无法连接服务器" })
      .waitFor();
    assert(await docCreate.isDisabled());
    await page.getByRole("button", { name: "重试读取空间" }).click();
    await waitValue(docLocale, "pt-BR");
    assert.equal(await docTitle.inputValue(), "Read retry input");
    await page.setViewportSize({ width: 390, height: 560 });
    const formBounds = await getDialog().locator("form").boundingBox();
    assert(
      formBounds &&
        formBounds.x >= 0 &&
        formBounds.x + formBounds.width <= 390 &&
        formBounds.y + formBounds.height <= 560,
    );
    await capture(page, "document-390");
    await page.keyboard.press("Escape");
    const discard = page.getByRole("alertdialog", {
      name: "放弃尚未创建的文档？",
    });
    await discard.getByRole("button", { name: "放弃", exact: true }).click();
    await getDialog().waitFor({ state: "hidden" });
    await waitFocus(page, openDoc);
    // A concurrently archived Space returns 409 and the UI disables repeated writes.
    const onboardingSettings =
      onboardingPath + `/spaces?spaceId=${onboarding.spaceId}&tab=settings`;
    await page.goto(onboardingSettings);
    await description.fill("Archive conflict input");
    check(
      await admin(
        "POST",
        `/spaces/${onboarding.spaceId}/archive`,
        undefined,
        key(),
      ),
      200,
    );
    pending = response(page, `/spaces/${onboarding.spaceId}`, "PATCH");
    await save.click();
    assert.equal((await pending).status(), 409);
    await page.getByRole("alert").filter({ hasText: "已归档" }).waitFor();
    assert(await save.isDisabled());
    assert.equal(await description.inputValue(), "Archive conflict input");
    await page.getByRole("button", { name: "查看最新值" }).click();
    await page.getByText("最新空间状态").waitFor();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "重新载入最新设置" }).click();
    await page.getByRole("status").filter({ hasText: "设置只读" }).waitFor();

    // Expire the real browser session while a different form is open.
    await page.goto(primary + `/spaces?spaceId=${spacePublic}&tab=settings`);
    await description.fill("Expired session input");
    await page.context().clearCookies();
    pending = response(page, `/spaces/${spacePublic}`, "PATCH");
    await save.click();
    assert.equal((await pending).status(), 401);
    await page.getByRole("button", { name: "登录", exact: true }).waitFor();
    assert.equal(await description.count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      "PASS U01/U02 browser offline retry, pending submission lock, live 401/403/404/409/412/422, Esc, Tab/Shift-Tab, focus restoration, default theme contrast and 1440/1024/768/390 widths",
    );
  } catch (error) {
    if (activePage) await capture(activePage, "failure").catch(() => {});
    throw error;
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
