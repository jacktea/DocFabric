import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

const root = process.cwd();
const base = "http://127.0.0.1:4195";
const evidenceDir = path.join(root, "docs/issues/evidence");
const reportPath = path.join(evidenceDir, "P2-T095-layout-report.json");
const screenshotsDir = path.join(evidenceDir, "screenshots/p2-t095");
fs.mkdirSync(screenshotsDir, { recursive: true });

const server = spawn(
  "pnpm",
  ["--dir", "apps/admin-web", "preview", "--host", "127.0.0.1", "--port", "4195"],
  {
    cwd: root,
    env: process.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let serverLog = "";
server.stdout.on("data", (chunk) => (serverLog += chunk));
server.stderr.on("data", (chunk) => (serverLog += chunk));

async function until(probe, label) {
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      if (await probe()) return;
    } catch {
      // waiting
    }
    if (Date.now() > deadline) {
      throw new Error(`timeout waiting for ${label}\n${serverLog}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

function buildSiteFixtureRoutes(page) {
  const siteObj = {
    siteId: "site-1",
    projectId: "project-airplm",
    ownerUserId: "user-admin",
    lifecycle: "active",
    currentPublicationId: null,
    draft: {
      name: "帮助中心",
      description: "面向用户的公开帮助中心与文档门户",
      accessMode: "public",
      themePreset: "help-center",
      defaultLocale: "zh-CN",
      missingLocalePolicy: "hide",
      fallbackLocale: null,
    },
    authorization: {
      principalId: "user-admin",
      organizationId: "org-1",
      projectId: "project-airplm",
      spaceId: null,
      role: "administrator",
    },
  };

  return page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const json = (data, status = 200) =>
      route.fulfill({
        status,
        headers: {
          "Content-Type": "application/json",
          ETag: '"fixture-etag-1"',
        },
        body: JSON.stringify(data),
      });

    if (p === "/api/v1/projects/project-airplm") {
      return json({
        projectId: "project-airplm",
        organizationId: "org-1",
        name: "AirPLM",
        code: "AP",
        lifecycle: "active",
        defaultLocale: "zh-CN",
        authorization: siteObj.authorization,
      });
    }
    if (p === "/api/v1/projects/project-airplm/sites") {
      return json({ items: [siteObj], nextCursor: null });
    }
    if (p === "/api/v1/projects/project-airplm/site-pins") {
      return json({ siteIds: ["site-1"] });
    }
    if (p === "/api/v1/projects/project-airplm/spaces") {
      return json({
        items: [
          {
            spaceId: "space-user-guide",
            name: "产品使用指南",
            lifecycle: "active",
          },
        ],
        nextCursor: null,
      });
    }
    if (p === "/api/v1/spaces/space-user-guide/tree") {
      return json({ nodes: [] });
    }
    if (p === "/api/v1/sites/site-1") {
      return json(siteObj);
    }
    if (p === "/api/v1/sites/site-1/navigation") {
      return json({
        nodes: [
          {
            kind: "group",
            nodeId: "nav-g1",
            label: "快速入门",
            route: "/getting-started",
            documentId: null,
            spaceId: null,
            rootNodeId: null,
            children: [
              {
                kind: "page",
                nodeId: "nav-p1",
                label: "产品简介",
                route: "/getting-started/intro",
                documentId: "doc-1",
                spaceId: null,
                rootNodeId: null,
                children: null,
              },
            ],
          },
        ],
      });
    }
    if (p === "/api/v1/sites/site-1/navigation/resolution") {
      return json({
        nodes: [
          {
            nodeId: "nav-g1",
            kind: "group",
            label: "快速入门",
            route: "/getting-started",
            publishable: true,
            fallback: false,
            state: "ok",
            generatedCount: 0,
            publishableCount: 0,
            children: [
              {
                nodeId: "nav-p1",
                kind: "page",
                label: "产品简介",
                route: "/getting-started/intro",
                documentId: "doc-1",
                publishable: true,
                fallback: false,
                state: "ok",
                generatedCount: 0,
                publishableCount: 0,
                children: [],
              },
            ],
          },
        ],
        available: [
          {
            kind: "space",
            spaceId: "space-user-guide",
            rootNodeId: null,
            label: "产品使用指南",
            archivedSpace: false,
            documents: [
              {
                documentId: "doc-1",
                label: "产品简介",
                slug: "intro",
                publishable: true,
                fallback: false,
                unusableReason: null,
              },
              {
                documentId: "doc-2",
                label: "安装部署",
                slug: "install",
                publishable: false,
                fallback: false,
                unusableReason: "no_approved_revision",
              },
            ],
          },
        ],
        conflicts: [],
        lostSources: [],
      });
    }
    if (p === "/api/v1/sites/site-1/theme") {
      return json({
        presetKey: "help-center",
        overrides: {},
        appearance: {
          colorMode: "system",
          homeMode: "portal",
          contentWidth: "standard",
        },
      });
    }
    if (p === "/api/v1/sites/site-1/theme/resolution-v2") {
      return json({
        preset: {
          key: "help-center",
          label: "Help Center",
          recommendedHomeMode: "portal",
          recommendedWidth: "standard",
          lightTokens: {
            brandPrimary: "#2563EB",
            pageBackground: "#FFFFFF",
            bodyText: "#0F172A",
            bodyLink: "#2563EB",
            sidebarBackground: "#F8FAFC",
            mutedText: "#5B6B82",
            borderDivider: "#E2E8F0",
            containerBackground: "#F8FAFC",
          },
          darkTokens: {
            brandPrimary: "#60A5FA",
            pageBackground: "#0B0F17",
            bodyText: "#F1F5F9",
            bodyLink: "#60A5FA",
            sidebarBackground: "#111827",
            mutedText: "#94A3B8",
            borderDivider: "#263246",
            containerBackground: "#111827",
          },
        },
        appearance: {
          colorMode: "system",
          homeMode: "portal",
          contentWidth: "standard",
        },
        activeTokens: null,
        activeAppearance: null,
      });
    }
    if (p.includes("/entrypoints")) {
      return json({ items: [], summary: { total: 0 } });
    }
    if (p.includes("/site-runtimes")) {
      return json({ items: [], nextCursor: null });
    }
    return json({ items: [], nextCursor: null });
  });
}

async function applyTheme(page, themeId) {
  await page.addInitScript((id) => {
    window.localStorage.setItem("docfabric:console-theme", id);
  }, themeId);
}

async function checkAxeAndOverflow(page, label, expectedAppearance, resultsList) {
  const appearance = await page.evaluate(() =>
    document.documentElement.getAttribute("data-console-appearance"),
  );
  assert.equal(
    appearance,
    expectedAppearance,
    `${label}: expected data-console-appearance=${expectedAppearance}, got ${appearance}`,
  );
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  assert.equal(overflow, 0, `${label}: horizontal overflow ${overflow}px`);

  const axe = await new AxeBuilder({ page }).analyze();
  assert.equal(
    axe.violations.length,
    0,
    `${label}: axe violations: ${JSON.stringify(
      axe.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.slice(0, 2).map((n) => n.html),
      })),
    )}`,
  );
  resultsList.push({
    label,
    appearance,
    overflowPx: overflow,
    axeViolations: axe.violations.length,
  });
}

/** @type {import("playwright").Browser | undefined} */
let browser;
const report = {
  generatedAt: new Date().toISOString(),
  specMetrics: {},
  viewportThemeMatrix: [],
  pageErrors: [],
};

try {
  await until(async () => (await fetch(base)).ok, "vite preview");
  browser = await chromium.launch();

  // -----------------------------------------------------------------------
  // Part 1: Spec §5 Quantitative Metrics & Behavioral Verification (Desktop)
  // -----------------------------------------------------------------------
  {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    await applyTheme(context, "pine");
    const page = await context.newPage();
    page.on("pageerror", (err) => report.pageErrors.push(String(err)));
    await buildSiteFixtureRoutes(page);

    // 1.1 Space Document Workspace (1280x800 default state)
    await page.goto(
      `${base}/#/projects/project-airplm/spaces/space-user-guide/docs/doc-1?demo=fixture`,
      { waitUntil: "networkidle" },
    );
    await page.locator(".editor-page").waitFor();
    await page.waitForTimeout(300);

    const workspaceDefault = await page.evaluate(() => {
      const sidebar = document.querySelector("aside[data-collapsed]");
      const compactHeader = document.querySelector(
        '[data-testid="space-compact-header"]',
      );
      const topBar = document.querySelector("header.console-palette");
      const actionbar = document.querySelector(".editor-actionbar");
      const editorPage = document.querySelector(".editor-page");
      const prose = document.querySelector(".editor-page .kdoc-body");
      const tree = document.querySelector('[data-testid="space-tree-panel"]');
      const topFixedHeight =
        (topBar?.getBoundingClientRect().height ?? 0) +
        (compactHeader?.getBoundingClientRect().height ?? 0) +
        (actionbar?.getBoundingClientRect().height ?? 0);
      return {
        sidebarWidth: sidebar?.getBoundingClientRect().width ?? 0,
        compactHeaderHeight: compactHeader?.getBoundingClientRect().height ?? 0,
        topBarHeight: topBar?.getBoundingClientRect().height ?? 0,
        actionbarHeight: actionbar?.getBoundingClientRect().height ?? 0,
        topFixedHeight,
        treeWidth: tree?.getBoundingClientRect().width ?? 0,
        editorPageWidth: editorPage?.getBoundingClientRect().width ?? 0,
        proseWidth: prose?.getBoundingClientRect().width ?? 0,
        overflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      };
    });
    assert.equal(workspaceDefault.sidebarWidth, 56, "sidebar auto Icon Rail 56px");
    assert.equal(workspaceDefault.compactHeaderHeight, 44, "compact space bar 44px");
    assert.ok(
      workspaceDefault.editorPageWidth >= 840,
      `editorPageWidth ${workspaceDefault.editorPageWidth} must be >= 840`,
    );
    assert.ok(
      workspaceDefault.topFixedHeight <= 145,
      `topFixedHeight ${workspaceDefault.topFixedHeight} must be <= 145`,
    );
    assert.equal(workspaceDefault.overflow, 0);
    report.specMetrics.spaceWorkspace1280Default = workspaceDefault;
    await page.screenshot({
      path: path.join(screenshotsDir, "space-workspace-1280-light.png"),
    });

    // 1.2 Open Properties -> Sheet Drawer (<1120px) + focus return
    const propToggle = page.locator('[data-testid="editor-properties-toggle"]');
    await propToggle.click();
    await page.locator('[data-drawer=""]').waitFor();
    const workspacePropOpen = await page.evaluate(() => ({
      drawerVisible: !!document.querySelector('[data-drawer=""]'),
      editorPageWidth:
        document.querySelector(".editor-page")?.getBoundingClientRect().width ?? 0,
    }));
    assert.equal(workspacePropOpen.drawerVisible, true);
    assert.ok(workspacePropOpen.editorPageWidth >= 840);
    await page.keyboard.press("Escape");
    await page.locator('[data-drawer=""]').waitFor({ state: "hidden" });
    await page.waitForTimeout(100);
    const focusedTestIdAfterPropClose = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-testid"),
    );
    assert.equal(focusedTestIdAfterPropClose, "editor-properties-toggle");
    report.specMetrics.spaceWorkspace1280PropsDrawer = {
      ...workspacePropOpen,
      focusedTestIdAfterClose: focusedTestIdAfterPropClose,
    };

    // 1.3 Tree resize & reload persistence
    const separator = page.locator('[role="separator"]');
    await separator.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(150);
    const resizedWidth = await page.evaluate(() => {
      const val = document
        .querySelector('[role="separator"]')
        ?.getAttribute("aria-valuenow");
      const raw = window.localStorage.getItem("docfabric.admin.layout.v1");
      return {
        ariaValueNow: Number(val),
        persisted: raw ? JSON.parse(raw) : null,
      };
    });
    assert.equal(resizedWidth.ariaValueNow, 288);
    assert.equal(resizedWidth.persisted?.spaceTreeWidth, 288);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".editor-page").waitFor();
    const persistedAfterReload = await page.evaluate(() =>
      Number(
        document
          .querySelector('[role="separator"]')
          ?.getAttribute("aria-valuenow"),
      ),
    );
    assert.equal(persistedAfterReload, 288);
    // Reset width back to 256 via double click
    await page.locator('[role="separator"]').dblclick();
    await page.waitForTimeout(100);
    report.specMetrics.treeResizePersistence = {
      resizedWidth: resizedWidth.ariaValueNow,
      persistedAfterReload,
    };

    // 1.4 True Zen Mode at 1280x800
    await page.locator('[data-testid="editor-zen-toggle"]').click();
    await page.locator('.console-shell[data-zen-mode="true"]').waitFor();
    await page.waitForTimeout(150);
    const zenMetrics = await page.evaluate(() => {
      const topBarVisible = !!document.querySelector("header.console-palette");
      const sidebarVisible = !!document.querySelector("aside[data-collapsed]");
      const compactBarVisible = !!document.querySelector(
        '[data-testid="space-compact-header"]',
      );
      const treeVisible = !!document.querySelector(
        '[data-testid="space-tree-panel"]',
      );
      const canvasHeight =
        document.querySelector(".editor-workspace")?.getBoundingClientRect()
          .height ?? 0;
      return {
        topBarVisible,
        sidebarVisible,
        compactBarVisible,
        treeVisible,
        canvasHeight,
      };
    });
    assert.equal(zenMetrics.topBarVisible, false);
    assert.equal(zenMetrics.sidebarVisible, false);
    assert.equal(zenMetrics.compactBarVisible, false);
    assert.equal(zenMetrics.treeVisible, false);
    assert.ok(
      zenMetrics.canvasHeight >= 740,
      `zen canvasHeight ${zenMetrics.canvasHeight} must be >= 740`,
    );
    await page.screenshot({
      path: path.join(screenshotsDir, "space-zen-1280-light.png"),
    });
    await page.keyboard.press("Escape");
    await page.locator("header.console-palette").waitFor();
    report.specMetrics.zenMode1280 = zenMetrics;

    // 1.5 Asset Library at 1280x800 (folder collapse persistence + container-breakpoint drawer + focus restore)
    await page.goto(`${base}/#/projects/project-airplm/assets?demo=fixture`, {
      waitUntil: "networkidle",
    });
    await page.locator('[data-asset-card]').first().waitFor();
    await page.waitForTimeout(200);
    const assetsDefault = await page.evaluate(() => ({
      mainCanvasWidth:
        document
          .querySelector('[data-testid="asset-main-canvas"]')
          ?.getBoundingClientRect().width ?? 0,
      folderSidebarWidth:
        document
          .querySelector('[data-testid="asset-folder-sidebar"]')
          ?.getBoundingClientRect().width ?? 0,
      overflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    }));
    assert.ok(
      assetsDefault.mainCanvasWidth >= 700,
      `assets mainCanvasWidth ${assetsDefault.mainCanvasWidth} must be >= 700`,
    );
    assert.equal(assetsDefault.overflow, 0);

    // Click first asset card -> opens Sheet drawer (< 1120px container) -> close & restore focus
    const firstAssetCard = page.locator("[data-asset-card]").first();
    const firstAssetId = await firstAssetCard.getAttribute("data-asset-card");
    await firstAssetCard.focus();
    await firstAssetCard.click();
    await page.locator('[data-testid="asset-inspector-drawer"]').waitFor();
    const mainWidthDuringDrawer = await page.evaluate(
      () =>
        document
          .querySelector('[data-testid="asset-main-canvas"]')
          ?.getBoundingClientRect().width ?? 0,
    );
    assert.ok(mainWidthDuringDrawer >= 700, "drawer must not squeeze asset table");
    await page.keyboard.press("Escape");
    await page
      .locator('[data-testid="asset-inspector-drawer"]')
      .waitFor({ state: "hidden" });
    await page.waitForTimeout(100);
    const restoredAssetId = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-asset-card"),
    );
    assert.equal(restoredAssetId, firstAssetId);

    // Collapse folder bar -> reload -> persisted -> expand back
    await page.locator('[data-testid="asset-folder-collapse-btn"]').click();
    await page.locator('[data-testid="asset-folder-expand-btn"]').waitFor();
    const assetsCollapsedWidth = await page.evaluate(
      () =>
        document
          .querySelector('[data-testid="asset-main-canvas"]')
          ?.getBoundingClientRect().width ?? 0,
    );
    await page.reload({ waitUntil: "networkidle" });
    await page.locator('[data-testid="asset-folder-expand-btn"]').waitFor();
    await page.locator('[data-testid="asset-folder-expand-btn"]').click();
    await page.locator('[data-testid="asset-folder-sidebar"]').waitFor();
    report.specMetrics.assets1280 = {
      ...assetsDefault,
      mainWidthDuringDrawer,
      assetsCollapsedWidth,
      focusRestoredToCard: restoredAssetId === firstAssetId,
    };

    // 1.6 Site Navigation at 1280x800 (2-col + Sheet drawer + no duplicate DetailHeader breadcrumb)
    await page.goto(
      `${base}/#/projects/project-airplm/sites?siteId=site-1&siteTab=navigation&demo=fixture`,
      { waitUntil: "networkidle" },
    );
    await page.locator('[data-testid="site-nav-tree-pane"]').waitFor();
    await page.waitForTimeout(200);
    const siteNavDefault = await page.evaluate(() => ({
      navTreeWidthDefaultSidebar:
        document
          .querySelector('[data-testid="site-nav-tree-pane"]')
          ?.getBoundingClientRect().width ?? 0,
      duplicateDetailBreadcrumbCount: document.querySelectorAll(
        'main nav[aria-label="面包屑导航"]',
      ).length,
      overflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    }));
    assert.equal(siteNavDefault.duplicateDetailBreadcrumbCount, 0);
    assert.equal(siteNavDefault.overflow, 0);
    // Toggle sidebar Icon Rail to also record tree width in Icon Rail mode
    await page.locator('[data-testid="sidebar-collapse-toggle"]').click();
    await page.waitForTimeout(250);
    const navTreeWidthIconRail = await page.evaluate(
      () =>
        document
          .querySelector('[data-testid="site-nav-tree-pane"]')
          ?.getBoundingClientRect().width ?? 0,
    );
    assert.ok(navTreeWidthIconRail >= 700);
    // Expand sidebar back
    await page.locator('[data-testid="sidebar-collapse-toggle"]').click();
    await page.waitForTimeout(250);
    // Open Available Content Sheet -> Esc -> focus returns
    await page.locator('[data-testid="site-nav-available-btn"]').click();
    await page.getByRole("dialog", { name: /^可用内容/ }).waitFor();
    await page.keyboard.press("Escape");
    await page
      .getByRole("dialog", { name: /^可用内容/ })
      .waitFor({ state: "hidden" });
    await page.waitForTimeout(100);
    const navTriggerFocused = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-testid"),
    );
    assert.equal(navTriggerFocused, "site-nav-available-btn");
    report.specMetrics.siteNavigation1280 = {
      ...siteNavDefault,
      navTreeWidthIconRail,
      focusRestoredToAvailableBtn: navTriggerFocused === "site-nav-available-btn",
    };

    // 1.7 Site Theme at 1280x800 (3-col card grid + Expanded Preview Dialog)
    await page
      .locator('nav[aria-label="站点页面"] button')
      .filter({ hasText: "主题与模板" })
      .click();
    await page.locator('[data-testid="theme-preview-expand-btn"]').waitFor();
    await page.waitForTimeout(200);
    const themeCardMinWidth = await page.evaluate(
      () =>
        document
          .querySelector('[data-testid="template-card-help-center"]')
          ?.getBoundingClientRect().width ?? 0,
    );
    await page.locator('[data-testid="theme-preview-expand-btn"]').click();
    await page
      .locator('[data-testid="theme-preview-expanded-desktop"]')
      .waitFor();
    await page.keyboard.press("Escape");
    await page
      .locator('[data-testid="theme-preview-expanded-desktop"]')
      .waitFor({ state: "hidden" });
    await page.waitForTimeout(100);
    const themeFocusRestored = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-testid"),
    );
    assert.equal(themeFocusRestored, "theme-preview-expand-btn");
    report.specMetrics.siteTheme1280 = {
      templateCardWidth: themeCardMinWidth,
      focusRestoredToExpandBtn: themeFocusRestored === "theme-preview-expand-btn",
    };

    // 1.8 API Contract Operations & Schemas at 1280x800 (>= 700px detail net width + no duplicate DetailHeader breadcrumb)
    await page.goto(
      `${base}/#/projects/project-airplm/api?apiDefinitionId=api-airplm-contract&apiTab=interfaces&demo=fixture`,
      { waitUntil: "networkidle" },
    );
    await page.locator('[data-testid="api-operation-detail"]').waitFor();
    await page.waitForTimeout(200);
    const apiOpsMetrics = await page.evaluate(() => ({
      operationDetailWidth:
        document
          .querySelector('[data-testid="api-operation-detail"]')
          ?.getBoundingClientRect().width ?? 0,
      duplicateDetailBreadcrumbCount: document.querySelectorAll(
        'main nav[aria-label="面包屑导航"]',
      ).length,
      overflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    }));
    assert.ok(
      apiOpsMetrics.operationDetailWidth >= 700,
      `operationDetailWidth ${apiOpsMetrics.operationDetailWidth} must be >= 700`,
    );
    assert.equal(apiOpsMetrics.duplicateDetailBreadcrumbCount, 0);
    assert.equal(apiOpsMetrics.overflow, 0);

    await page
      .locator('nav[aria-label="API 定义详情页签"] button')
      .filter({ hasText: "数据模型" })
      .click();
    await page.locator('[data-testid="api-schema-detail"]').waitFor();
    await page.waitForTimeout(200);
    const apiSchemaMetrics = await page.evaluate(() => ({
      schemaDetailWidth:
        document
          .querySelector('[data-testid="api-schema-detail"]')
          ?.getBoundingClientRect().width ?? 0,
      overflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    }));
    assert.ok(
      apiSchemaMetrics.schemaDetailWidth >= 700,
      `schemaDetailWidth ${apiSchemaMetrics.schemaDetailWidth} must be >= 700`,
    );
    assert.equal(apiSchemaMetrics.overflow, 0);
    report.specMetrics.apiContract1280 = {
      ...apiOpsMetrics,
      ...apiSchemaMetrics,
    };

    await context.close();
  }

  // -----------------------------------------------------------------------
  // Part 2: 1440x900 Three Width Modes + TOC Smart Avoidance
  // -----------------------------------------------------------------------
  {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await applyTheme(context, "pine");
    const page = await context.newPage();
    page.on("pageerror", (err) => report.pageErrors.push(String(err)));

    await page.goto(
      `${base}/#/projects/project-airplm/spaces/space-user-guide/docs/doc-1?demo=fixture`,
      { waitUntil: "networkidle" },
    );
    await page.locator(".editor-page").waitFor();
    await page.waitForTimeout(250);

    const widthMeasurements = {};
    for (const mode of ["standard", "wide", "full"]) {
      await page.locator('[data-testid="editor-width-toggle"]').click();
      await page.locator(`[data-testid="editor-width-option-${mode}"]`).click();
      await page.waitForTimeout(150);
      widthMeasurements[mode] = await page.evaluate(() => ({
        dataWidth: document
          .querySelector(".editor-page")
          ?.getAttribute("data-width"),
        editorPageWidth:
          document.querySelector(".editor-page")?.getBoundingClientRect()
            .width ?? 0,
      }));
    }
    assert.ok(
      widthMeasurements.wide.editorPageWidth >
        widthMeasurements.standard.editorPageWidth,
      "wide mode must be wider than standard",
    );
    assert.ok(
      widthMeasurements.full.editorPageWidth >=
        widthMeasurements.wide.editorPageWidth,
      "full mode must be >= wide",
    );
    // In full mode, TOC right gutter is narrow -> expanding TOC enters overlay mode and auto-closes on outside click
    const tocToggle = page.locator('[data-testid="editor-toc-toggle"]').first();
    let tocOverlayVerified = false;
    if ((await tocToggle.count()) > 0) {
      await tocToggle.click();
      await page.waitForTimeout(150);
      const isOverlayOpen = await page.evaluate(
        () =>
          document.querySelector(
            '[data-testid="editor-toc"][data-toc-overlay="true"][data-toc-collapsed="false"]',
          ) !== null,
      );
      if (isOverlayOpen) {
        await page.locator(".kdoc-body").click({ position: { x: 40, y: 40 } });
        await page.waitForTimeout(150);
        const closedAfterOutside = await page.evaluate(
          () =>
            document.querySelector(
              '[data-testid="editor-toc"][data-toc-collapsed="true"]',
            ) !== null,
        );
        assert.equal(closedAfterOutside, true);
        tocOverlayVerified = true;
      }
    }
    // Reset width back to standard
    await page.locator('[data-testid="editor-width-toggle"]').click();
    await page.locator('[data-testid="editor-width-option-standard"]').click();
    report.specMetrics.widthModesAndToc1440 = {
      widthMeasurements,
      tocOverlayVerified,
    };
    await context.close();
  }

  // -----------------------------------------------------------------------
  // Part 3: Multi-Viewport (1280x800, 1440x900, 1920x1080, 390x844) x Light/Dark + axe-core
  // -----------------------------------------------------------------------
  const viewports = [
    { name: "1280x800", width: 1280, height: 800 },
    { name: "1440x900", width: 1440, height: 900 },
    { name: "1920x1080", width: 1920, height: 1080 },
    { name: "390x844", width: 390, height: 844 },
  ];
  const themes = [
    { id: "pine", label: "light" },
    { id: "midnight", label: "dark" },
  ];
  const routes = [
    {
      key: "hub",
      hash: "#/org?orgNav=projects&demo=fixture",
      waitSelector: '[data-testid="hub-org-stats"]',
    },
    {
      key: "space-workspace",
      hash: "#/projects/project-airplm/spaces/space-user-guide/docs/doc-1?demo=fixture",
      waitSelector: ".editor-page",
    },
    {
      key: "assets",
      hash: "#/projects/project-airplm/assets?demo=fixture",
      waitSelector: '[data-testid="asset-main-canvas"]',
    },
    {
      key: "site-navigation",
      hash: "#/projects/project-airplm/sites?siteId=site-1&siteTab=navigation&demo=fixture",
      waitSelector: '[data-testid="site-nav-tree-pane"]',
    },
    {
      key: "site-theme",
      hash: "#/projects/project-airplm/sites?siteId=site-1&siteTab=theme&demo=fixture",
      waitSelector: '[data-testid="theme-preview-expand-btn"]',
    },
    {
      key: "api-operations",
      hash: "#/projects/project-airplm/api?apiDefinitionId=api-airplm-contract&apiTab=interfaces&demo=fixture",
      waitSelector: '[data-testid="api-operation-detail"]',
    },
    {
      key: "api-schemas",
      hash: "#/projects/project-airplm/api?apiDefinitionId=api-airplm-contract&apiTab=models&demo=fixture",
      waitSelector: '[data-testid="api-schema-detail"]',
    },
  ];

  for (const vp of viewports) {
    for (const theme of themes) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
      });
      await applyTheme(context, theme.id);
      const page = await context.newPage();
      page.on("pageerror", (err) => report.pageErrors.push(String(err)));
      await buildSiteFixtureRoutes(page);

      for (const route of routes) {
        if (route.key === "site-theme") {
          await page
            .locator('nav[aria-label="站点页面"] button')
            .filter({ hasText: "主题与模板" })
            .click();
        } else if (route.key === "api-schemas") {
          await page
            .locator('nav[aria-label="API 定义详情页签"] button')
            .filter({ hasText: "数据模型" })
            .click();
        } else {
          await page.goto(`${base}/${route.hash}`, { waitUntil: "networkidle" });
        }
        await page.locator(route.waitSelector).waitFor();
        await page.waitForTimeout(200);

        const label = `${vp.name}/${theme.label}/${route.key}`;
        await checkAxeAndOverflow(page, label, theme.label, report.viewportThemeMatrix);

        // Mobile 390x844 specific invariants: NavigationDrawer stays full-width (not Icon Rail), SpaceTree drawer is w-full
        if (vp.width === 390 && route.key === "space-workspace") {
          await page.getByRole("button", { name: "打开项目导航" }).click();
          const drawerSidebar = page.locator('[role="dialog"] aside[data-collapsed]');
          await drawerSidebar.waitFor();
          const drawerWidth = await drawerSidebar.evaluate(
            (el) => el.getBoundingClientRect().width,
          );
          assert.ok(
            drawerWidth >= 200,
            `mobile NavigationDrawer sidebar must stay expanded (>=200px), got ${drawerWidth}`,
          );
          await page.keyboard.press("Escape");
          await drawerSidebar.waitFor({ state: "hidden" });

          await page.locator('[data-testid="workspace-mobile-tree-btn"]').click();
          const treeDrawer = page.locator('[role="dialog"] [data-testid="space-tree-panel"]');
          await treeDrawer.waitFor();
          const treeDrawerWidth = await treeDrawer.evaluate(
            (el) => el.getBoundingClientRect().width,
          );
          assert.ok(
            treeDrawerWidth >= 320,
            `mobile space tree drawer must be w-full (>=320px), got ${treeDrawerWidth}`,
          );
          await page.keyboard.press("Escape");
          await treeDrawer.waitFor({ state: "hidden" });
        }
      }

      if (vp.width === 1280 && theme.id === "midnight") {
        await page.goto(`${base}/#/projects/project-airplm/assets?demo=fixture`, {
          waitUntil: "networkidle",
        });
        await page.locator('[data-testid="asset-main-canvas"]').waitFor();
        await page.screenshot({
          path: path.join(screenshotsDir, "assets-1280-dark.png"),
        });
      }
      if (vp.width === 390 && theme.id === "pine") {
        await page.goto(
          `${base}/#/projects/project-airplm/spaces/space-user-guide/docs/doc-1?demo=fixture`,
          { waitUntil: "networkidle" },
        );
        await page.locator(".editor-page").waitFor();
        await page.screenshot({
          path: path.join(screenshotsDir, "space-workspace-390-light.png"),
        });
      }

      await context.close();
    }
  }

  assert.deepEqual(report.pageErrors, [], "unexpected browser pageerrors");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(
    `PASS: P2-T095 Chromium + @axe-core/playwright acceptance (${report.viewportThemeMatrix.length} viewport×theme×route checks, 0 overflow, 0 axe violations, 0 pageerrors).`,
  );
  console.log(`Report saved to: ${reportPath}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      // already exited
    }
    await Promise.race([
      once(server, "exit").catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    try {
      process.kill(-server.pid, "SIGKILL");
    } catch {
      // already exited
    }
  }
}
