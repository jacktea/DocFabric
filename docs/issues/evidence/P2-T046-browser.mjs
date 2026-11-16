import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(
  new URL("../../../apps/admin-web/package.json", import.meta.url),
);
const { chromium } = require("playwright");

const origin = (
  process.env.DOCFABRIC_VISUAL_ORIGIN || "http://127.0.0.1:5192"
).replace(/\/+$/, "");
const screenshotDir = process.env.DOCFABRIC_VISUAL_DIR || "";
const projectBase = `${origin}/#/project/airplm`;

const PROJECT_MENUS = [
  ["documents", "文档"],
  ["faq", "FAQ"],
  ["api", "API 定义"],
  ["snippets", "复用内容"],
  ["spaces", "知识空间"],
  ["sites", "发布站点"],
  ["versions", "产品版本管理"],
  ["members", "成员与权限"],
  ["settings", "项目设置"],
  ["search", "项目全局搜索"],
];

async function capture(page, name) {
  if (!screenshotDir) return;
  await page.screenshot({
    path: path.join(screenshotDir, `${name}.png`),
    fullPage: false,
  });
}

async function run() {
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true });
  }

  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const errors = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });

    const coreProject = {
      projectId: "project-airplm",
      organizationId: "org-1",
      name: "AirPLM",
      code: "AP",
      lifecycle: "active",
      defaultLocale: "zh-CN",
      defaultProductVersionId: "ver-v3",
      authorization: {
        principalId: "user-admin",
        organizationId: "org-1",
        projectId: "project-airplm",
        spaceId: "",
        role: "administrator",
      },
    };
    const fixtureSite = {
      siteId: "site-help-center",
      projectId: "project-airplm",
      ownerUserId: "user-admin",
      lifecycle: "active",
      servingState: "serving",
      currentPublicationId: "pub-1",
      draft: {
        name: "AirPLM 帮助中心",
        description: "面向客户与实施顾问的产品帮助站点",
        basePath: "/help",
        canonicalUrl: "https://docs.airplm.example.com",
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en-US"],
        missingLocalePolicy: "hide",
        fallbackLocale: null,
        productVersionId: "ver-v3",
        accessMode: "public",
        themePreset: "help-center",
      },
      authorization: coreProject.authorization,
    };

    await page.route("**/api/v1/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith("/projects")) {
        return route.fulfill({
          json: { items: [coreProject], nextCursor: null },
        });
      }
      if (/\/projects\/[^/]+$/.test(pathname)) {
        return route.fulfill({
          json: coreProject,
          headers: { etag: '"proj-1"' },
        });
      }
      if (pathname.endsWith(`/sites/${fixtureSite.siteId}`)) {
        return route.fulfill({
          json: fixtureSite,
          headers: { etag: '"site-1"' },
        });
      }
      if (pathname.endsWith("/sites")) {
        return route.fulfill({
          json: { items: [fixtureSite], nextCursor: null },
        });
      }
      if (pathname.endsWith("/site-pins")) {
        return route.fulfill({
          json: { siteIds: ["site-help-center"] },
          headers: { etag: '"pins-1"' },
        });
      }
      if (pathname.endsWith("/versions")) {
        return route.fulfill({
          json: {
            items: [
              {
                versionId: "ver-v3",
                projectId: "project-airplm",
                label: "v3.2",
                status: "active",
              },
            ],
            nextCursor: null,
          },
        });
      }
      return route.fulfill({ json: { items: [], nextCursor: null } });
    });

    // 1. Verify layout & typography unification across all 10 Project menus at 1440px.
    const alignments = [];
    for (const [route, expectedHeading] of PROJECT_MENUS) {
      await page.goto(`${projectBase}/${route}?demo=fixture`);
      const heading = page.getByRole("heading", {
        name: expectedHeading,
        exact: true,
        level: 1,
      });
      await heading.waitFor();

      const metrics = await heading.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const pageScope = node.closest(".console-management, .console-page");
        const pageBg = pageScope
          ? getComputedStyle(pageScope).backgroundColor
          : "";
        return {
          x: Math.round(rect.x),
          fontSize: style.fontSize,
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          hasPageScope: Boolean(pageScope),
          pageBg,
        };
      });

      assert.equal(metrics.fontSize, "28px", `${route} h1 must be 28px`);
      assert.equal(
        metrics.hasPageScope,
        true,
        `${route} must sit inside .console-management/.console-page`,
      );
      assert(
        metrics.scrollWidth <= metrics.clientWidth + 1,
        `${route} overflowed horizontally at 1440px`,
      );
      const reloginBtnCount = await page
        .getByRole("button", { name: "重新登录", exact: true })
        .count();
      assert.equal(
        reloginBtnCount,
        0,
        `${route} must not display persistent 重新登录 button`,
      );
      alignments.push({ route, ...metrics });

      if (route === "documents" || route === "faq" || route === "search") {
        await capture(page, `menu-pine-${route}-1440`);
      }
      console.log(`PASS 1440 menu ${route}`, metrics);
    }

    const xs = alignments.map((a) => a.x);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    assert(
      maxX - minX <= 4,
      `All 10 project menu h1 headers should align horizontally (got x range ${minX}..${maxX}: ${JSON.stringify(alignments)})`,
    );
    console.log(
      `PASS unified h1 horizontal alignment across 10 menus (x=${minX}..${maxX})`,
    );

    // 2. Verify default theme ("pine") tokens.
    const pineState = await page.evaluate(() => {
      const root = document.documentElement;
      const scope = document.querySelector(
        ".console-page, .console-management",
      );
      const topbar = document.querySelector("header");
      return {
        theme: root.getAttribute("data-console-theme"),
        appearance: root.getAttribute("data-console-appearance"),
        canvasBg: scope ? getComputedStyle(scope).backgroundColor : "",
        topbarBg: topbar ? getComputedStyle(topbar).backgroundColor : "",
      };
    });
    assert.equal(pineState.theme, "pine");
    assert.equal(pineState.appearance, "light");
    assert.equal(pineState.canvasBg, "rgb(244, 246, 244)");
    console.log("PASS default theme pine", pineState);

    // 3. Switch theme via TopBar ThemeSwitcherButton -> midnight (dark) & verify reload persistence.
    await page.goto(`${projectBase}/documents?demo=fixture`);
    await page
      .getByRole("heading", { name: "文档", exact: true, level: 1 })
      .waitFor();

    const switcherBtn = page.getByRole("button", { name: "切换主题" });
    await switcherBtn.click();
    const themeMenu = page.getByRole("menu", { name: "控制台主题" });
    await themeMenu.waitFor();
    await themeMenu.getByRole("menuitemradio", { name: /深邃松夜/ }).click();

    await page.waitForFunction(() => {
      const btn = document.querySelector(".console-button-primary");
      return (
        document.documentElement.getAttribute("data-console-theme") ===
          "midnight" &&
        (!btn || getComputedStyle(btn).backgroundColor === "rgb(74, 193, 145)")
      );
    });

    const midnightState = await page.evaluate(() => {
      const root = document.documentElement;
      const pageEl = document.querySelector(".console-page");
      const panel = document.querySelector(".console-panel");
      const primaryBtn = document.querySelector(".console-button-primary");
      return {
        theme: root.getAttribute("data-console-theme"),
        appearance: root.getAttribute("data-console-appearance"),
        stored: window.localStorage.getItem("docfabric:console-theme"),
        canvasBg: pageEl ? getComputedStyle(pageEl).backgroundColor : "",
        panelBg: panel ? getComputedStyle(panel).backgroundColor : "",
        primaryBg: primaryBtn
          ? getComputedStyle(primaryBtn).backgroundColor
          : "",
      };
    });
    assert.equal(midnightState.theme, "midnight");
    assert.equal(midnightState.appearance, "dark");
    assert.equal(midnightState.stored, "midnight");
    assert.equal(midnightState.canvasBg, "rgb(16, 21, 19)");
    assert.equal(midnightState.panelBg, "rgb(24, 31, 28)");
    assert.equal(midnightState.primaryBg, "rgb(74, 193, 145)");
    await capture(page, "theme-midnight-documents-1440");
    console.log("PASS TopBar switch to midnight dark", midnightState);

    // Verify theme stays applied after reload & across another menu ("search").
    await page.reload();
    await page
      .getByRole("heading", { name: "文档", exact: true, level: 1 })
      .waitFor();
    assert.equal(
      await page.evaluate(() =>
        document.documentElement.getAttribute("data-console-theme"),
      ),
      "midnight",
    );
    await page.goto(`${projectBase}/search?demo=fixture`);
    await page
      .getByRole("heading", { name: "项目全局搜索", exact: true, level: 1 })
      .waitFor();
    await capture(page, "theme-midnight-search-1440");
    console.log("PASS theme persisted across reload and across routes");

    // 4. Switch to "warm" & verify token shift + screenshot on settings/sites.
    await page.goto(`${projectBase}/sites?demo=fixture`);
    await page
      .getByRole("heading", { name: "发布站点", exact: true, level: 1 })
      .waitFor();
    await page.getByRole("button", { name: "切换主题" }).click();
    await page
      .getByRole("menu", { name: "控制台主题" })
      .getByRole("menuitemradio", { name: /暖纸墨韵/ })
      .click();
    await page.waitForFunction(() => {
      const btn = document.querySelector(".console-button-primary");
      const pageEl = document.querySelector(".console-page");
      const combobox = document.querySelector('[role="combobox"]');
      return (
        document.documentElement.getAttribute("data-console-theme") ===
          "warm" &&
        (!btn ||
          getComputedStyle(btn).backgroundColor === "rgb(154, 72, 36)") &&
        (!pageEl ||
          getComputedStyle(pageEl).backgroundColor === "rgb(246, 244, 239)") &&
        (!combobox ||
          getComputedStyle(combobox).backgroundColor === "rgb(255, 253, 250)")
      );
    });
    await page.waitForTimeout(200);
    const warmState = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute("data-console-theme"),
      canvasBg: getComputedStyle(document.querySelector(".console-page"))
        .backgroundColor,
    }));
    assert.equal(warmState.canvasBg, "rgb(246, 244, 239)");
    await capture(page, "theme-warm-sites-1440");
    console.log("PASS switch to warm", warmState);

    // 5. Switch to "slate" via UserMenu theme option list.
    const userMenuBtn = page
      .locator("header button[aria-haspopup='menu']")
      .last();
    await userMenuBtn.click();
    const userMenu = page.getByRole("menu").last();
    await userMenu.getByRole("menuitemradio", { name: /青黛石板/ }).click();
    await page.waitForFunction(() => {
      const btn = document.querySelector(".console-button-primary");
      const pageEl = document.querySelector(".console-page");
      return (
        document.documentElement.getAttribute("data-console-theme") ===
          "slate" &&
        (!btn ||
          getComputedStyle(btn).backgroundColor === "rgb(37, 99, 235)") &&
        (!pageEl ||
          getComputedStyle(pageEl).backgroundColor === "rgb(244, 246, 249)")
      );
    });
    const slateState = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute("data-console-theme"),
      canvasBg: getComputedStyle(document.querySelector(".console-page"))
        .backgroundColor,
    }));
    assert.equal(slateState.canvasBg, "rgb(244, 246, 249)");
    console.log("PASS switch to slate via UserMenu", slateState);

    // 6. Verify unified SpaceDetailView & SiteManagementView secondary layout, ProjectSettings width, and 288px right panels.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "切换主题" }).click();
    await page
      .getByRole("menu", { name: "控制台主题" })
      .getByRole("menuitemradio", { name: /深松绿/ })
      .click();

    // 6a. Project Settings width matches header container right edge (no max-w-4xl gap).
    await page.goto(`${projectBase}/settings?demo=fixture`);
    await page
      .getByRole("heading", { name: "项目设置", exact: true, level: 1 })
      .waitFor();
    const settingsGeometry = await page.evaluate(() => {
      const header = document.querySelector(".console-management-header");
      const firstCard = document.querySelector("section.console-panel");
      return {
        headerRight: Math.round(header.getBoundingClientRect().right),
        cardRight: Math.round(firstCard.getBoundingClientRect().right),
      };
    });
    assert(
      Math.abs(settingsGeometry.headerRight - settingsGeometry.cardRight) <= 2,
      `ProjectSettings card right edge (${settingsGeometry.cardRight}) must match header (${settingsGeometry.headerRight})`,
    );
    await capture(page, "settings-pine-1440");

    // 6b. Right inspector panels in Assets & Spaces share 288px width.
    await page.goto(`${projectBase}/assets?demo=fixture`);
    await page
      .getByRole("heading", { name: "素材库", exact: true, level: 1 })
      .waitFor();
    const assetPanelWidth = await page
      .getByRole("complementary", { name: "素材详情面板" })
      .evaluate((node) => Math.round(node.getBoundingClientRect().width));
    assert.equal(
      assetPanelWidth,
      288,
      "AssetManagementView right panel must be 288px",
    );
    await capture(page, "assets-pine-1440");

    await page.goto(`${projectBase}/spaces?demo=fixture`);
    await page
      .getByRole("heading", { name: "知识空间", exact: true, level: 1 })
      .waitFor();
    const spaceListPanelWidth = await page
      .locator("aside.console-inspector")
      .evaluate((node) => Math.round(node.getBoundingClientRect().width));
    assert.equal(
      spaceListPanelWidth,
      288,
      "SpaceListView right panel must be 288px",
    );

    // 6c. Enter Space secondary page & capture header/tabs geometry.
    await page
      .locator("tr")
      .filter({ hasText: "用户指南" })
      .getByRole("button", { name: "打开空间" })
      .click();
    const spaceHeading = page.getByRole("heading", {
      name: "用户指南",
      exact: true,
      level: 1,
    });
    await spaceHeading.waitFor();
    const spaceDetailMetrics = await spaceHeading.evaluate((node) => {
      const scope = node.closest(".console-management, .console-page");
      const h1Style = getComputedStyle(node);
      const breadcrumb = document.querySelector('nav[aria-label="面包屑导航"]');
      const backBtn = Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent?.includes("返回空间列表"),
      );
      const tabsNav = document.querySelector(
        'nav[aria-label="空间详情标签页"]',
      );
      return {
        fontSize: h1Style.fontSize,
        h1Y: Math.round(node.getBoundingClientRect().y),
        h1X: Math.round(node.getBoundingClientRect().x),
        hasBreadcrumb: Boolean(breadcrumb),
        backBtnRight: backBtn
          ? Math.round(backBtn.getBoundingClientRect().right)
          : 0,
        tabsY: tabsNav ? Math.round(tabsNav.getBoundingClientRect().y) : 0,
        hasPageScope: Boolean(scope),
        hasContainer: Boolean(node.closest(".console-container")),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });
    assert.equal(spaceDetailMetrics.fontSize, "28px");
    assert.equal(spaceDetailMetrics.hasBreadcrumb, true);
    assert.equal(spaceDetailMetrics.hasPageScope, true);
    assert.equal(spaceDetailMetrics.hasContainer, true);
    assert(
      spaceDetailMetrics.scrollWidth <= spaceDetailMetrics.clientWidth + 1,
      "SpaceDetailView overview overflowed at 1440px",
    );
    await capture(page, "space-detail-overview-pine-1440");

    // 6d. Enter Site secondary page & verify identical header/breadcrumb/back/tab geometry + 288px right column.
    await page.goto(`${projectBase}/sites?demo=fixture`);
    await page
      .getByRole("heading", { name: "发布站点", exact: true, level: 1 })
      .waitFor();
    await page
      .locator("tr")
      .filter({ hasText: fixtureSite.draft.name })
      .getByRole("button", { name: /打开站点/ })
      .click();
    const siteDetailHeading = page.getByRole("heading", {
      name: fixtureSite.draft.name,
      exact: true,
      level: 1,
    });
    await siteDetailHeading.waitFor();
    const siteDetailMetrics = await siteDetailHeading.evaluate((node) => {
      const h1Style = getComputedStyle(node);
      const breadcrumb = document.querySelector('nav[aria-label="面包屑导航"]');
      const backBtn = Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent?.includes("返回发布站点列表"),
      );
      const tabsNav = document.querySelector('nav[aria-label="站点页面"]');
      const aside = document.querySelector(".console-container aside");
      return {
        fontSize: h1Style.fontSize,
        h1Y: Math.round(node.getBoundingClientRect().y),
        h1X: Math.round(node.getBoundingClientRect().x),
        hasBreadcrumb: Boolean(breadcrumb),
        backBtnRight: backBtn
          ? Math.round(backBtn.getBoundingClientRect().right)
          : 0,
        tabsY: tabsNav ? Math.round(tabsNav.getBoundingClientRect().y) : 0,
        asideWidth: aside ? Math.round(aside.getBoundingClientRect().width) : 0,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });
    assert.equal(siteDetailMetrics.fontSize, "28px");
    assert.equal(siteDetailMetrics.hasBreadcrumb, true);
    assert.equal(siteDetailMetrics.h1X, spaceDetailMetrics.h1X);
    assert(
      Math.abs(siteDetailMetrics.h1Y - spaceDetailMetrics.h1Y) <= 2,
      `Site and Space detail headings must share vertical rhythm (${siteDetailMetrics.h1Y} vs ${spaceDetailMetrics.h1Y})`,
    );
    assert(
      Math.abs(
        siteDetailMetrics.backBtnRight - spaceDetailMetrics.backBtnRight,
      ) <= 2,
      `Site and Space back buttons must align at right edge (${siteDetailMetrics.backBtnRight} vs ${spaceDetailMetrics.backBtnRight})`,
    );
    assert.equal(
      siteDetailMetrics.asideWidth,
      288,
      "Site overview right column must be 288px",
    );
    await capture(page, "site-detail-overview-pine-1440");

    await page
      .getByRole("button", { name: "返回发布站点列表", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "发布站点", exact: true, level: 1 })
      .waitFor();

    await page.goto(
      `${projectBase}/spaces?demo=fixture&spaceId=space-user-guide`,
    );
    await spaceHeading.waitFor();

    await page.getByRole("button", { name: /^内容结构/ }).click();
    await page.getByText("建议深度：≤3层").waitFor();
    await page.waitForTimeout(200);
    const spaceStructureAsideWidth = await page
      .locator(".console-container aside")
      .evaluate((node) => Math.round(node.getBoundingClientRect().width));
    assert.equal(
      spaceStructureAsideWidth,
      288,
      "Space structure right inspector must be 288px",
    );
    await capture(page, "space-detail-structure-pine-1440");

    // Switch SpaceDetailView to midnight dark theme across permissions & settings tabs.
    await page.getByRole("button", { name: "切换主题" }).click();
    await page
      .getByRole("menu", { name: "控制台主题" })
      .getByRole("menuitemradio", { name: /深邃松夜/ })
      .click();
    await page.waitForFunction(
      () =>
        document.documentElement.getAttribute("data-console-theme") ===
        "midnight",
    );

    await page.getByRole("button", { name: "权限", exact: true }).click();
    await page.getByText("空间直接授权").first().waitFor();
    await page.waitForTimeout(200);
    assert.equal(
      await page.getByRole("button", { name: "重新登录", exact: true }).count(),
      0,
      "SpacePermissionsTab must not display persistent 重新登录 button",
    );
    await capture(page, "space-detail-permissions-midnight-1440");

    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByText("空间基础设置").waitFor();
    await page.waitForTimeout(200);
    assert.equal(
      await page.locator('select:not([aria-hidden="true"])').count(),
      0,
      "SpaceSettingsTab must use UiSelect instead of visible native select",
    );
    assert.equal(
      await page.locator('[role="combobox"]').count(),
      4,
      "SpaceSettingsTab should render 4 UiSelect comboboxes",
    );
    await capture(page, "space-detail-settings-midnight-1440");

    // 7. Test mobile 390px across sites, search, and SpaceDetailView.
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [route, headingText] of [
      ["sites", "发布站点"],
      ["search", "项目全局搜索"],
    ]) {
      await page.goto(`${projectBase}/${route}?demo=fixture`);
      await page
        .getByRole("heading", { name: headingText, exact: true, level: 1 })
        .waitFor();
      const mobileCheck = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert(
        mobileCheck.scrollWidth <= mobileCheck.clientWidth + 1,
        `390px mobile overflow on ${route}`,
      );
      await capture(page, `menu-midnight-${route}-390`);
    }

    await page.goto(
      `${projectBase}/spaces?demo=fixture&spaceId=space-user-guide&tab=structure`,
    );
    await page
      .getByRole("heading", { name: "用户指南", exact: true, level: 1 })
      .waitFor();
    const spaceMobileCheck = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert(
      spaceMobileCheck.scrollWidth <= spaceMobileCheck.clientWidth + 1,
      "390px mobile overflow on SpaceDetailView structure tab",
    );
    await capture(page, "space-detail-structure-midnight-390");

    assert.deepEqual(
      errors,
      [],
      `Browser errors detected: ${errors.join("; ")}`,
    );
    console.log(
      "PASS P2-T046 full 10-menu, SpaceDetailView & system theme verification",
    );
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
