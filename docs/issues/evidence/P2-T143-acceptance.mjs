import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import {
  DEFAULT_ADMIN_DIST,
  evaluateAdminGeometryBaseline,
  evaluateReaderGeometryBaseline,
  measureAdminPageGeometry,
  measureReaderPageGeometry,
} from "../../../apps/admin-web/scripts/ui-geometry-guard.mjs";
import {
  PUBLIC_SITE,
  RESTRICTED_SITE,
  TEMPLATE_SITES,
  startStack,
} from "../../../apps/site-renderer/src/tests/p3-t041-harness.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const screenshotDir = path.join(__dirname, "screenshots/P2-T143");
const reportPath = path.join(__dirname, "P2-T143-report.json");

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1024x768", width: 1024, height: 768 },
  { name: "390x844", width: 390, height: 844 },
];

const ADMIN_THEME_MODES = [
  {
    id: "pine-light",
    preference: "pine",
    colorScheme: "light",
    expectedTheme: "pine",
    expectedAppearance: "light",
  },
  {
    id: "slate-light",
    preference: "slate",
    colorScheme: "light",
    expectedTheme: "slate",
    expectedAppearance: "light",
  },
  {
    id: "warm-light",
    preference: "warm",
    colorScheme: "light",
    expectedTheme: "warm",
    expectedAppearance: "light",
  },
  {
    id: "midnight-dark",
    preference: "midnight",
    colorScheme: "dark",
    expectedTheme: "midnight",
    expectedAppearance: "dark",
  },
  {
    id: "system-light",
    preference: "system",
    colorScheme: "light",
    expectedTheme: "pine",
    expectedAppearance: "light",
  },
  {
    id: "system-dark",
    preference: "system",
    colorScheme: "dark",
    expectedTheme: "midnight",
    expectedAppearance: "dark",
  },
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const DEMO_PROJECT_PAYLOAD = {
  projectId: "project-airplm",
  organizationId: "org-demo",
  name: "AirPLM",
  slug: "airplm",
  description: "AirPLM 产品文档",
  defaultLocale: "zh-CN",
  lifecycle: "active",
  authorization: {
    principalId: "user-admin",
    organizationId: "org-demo",
    projectId: "project-airplm",
    spaceId: "",
    role: "administrator",
  },
};

const DEMO_SITES_PAYLOAD = {
  items: [
    {
      siteId: "site-help-center",
      projectId: "project-airplm",
      ownerUserId: "user-admin",
      lifecycle: "active",
      servingState: "serving",
      currentPublicationId: "pub-39",
      currentSnapshotNo: 39,
      primaryEntrypoint: {
        entrypointId: "ep-1",
        siteId: "site-help-center",
        kind: "managed_default",
        host: "docs.example.test",
        basePath: "/",
        url: "https://docs.example.test/",
        status: "active",
        isPrimary: true,
        verificationToken: null,
        verifiedAt: "2026-12-01T00:00:00Z",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
      draft: {
        name: "帮助中心 (Help Center)",
        description: "面向终端用户的产品帮助中心",
        basePath: "/",
        canonicalUrl: "https://docs.example.test/",
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        missingLocalePolicy: "hide",
        fallbackLocale: null,
        accessMode: "public",
        themePreset: "help-center",
      },
      authorization: DEMO_PROJECT_PAYLOAD.authorization,
    },
  ],
  nextCursor: null,
};

const DEMO_SITE_PINS_PAYLOAD = {
  projectId: "project-airplm",
  siteIds: ["site-help-center"],
};

function startAdminDistServer(distDir) {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      const reqPath = decodeURIComponent((req.url || "/").split("?")[0]);
      if (reqPath.startsWith("/api/v1/")) {
        if (reqPath === "/api/v1/projects/project-airplm") {
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            ETag: '"prj-demo-1"',
          });
          res.end(JSON.stringify(DEMO_PROJECT_PAYLOAD));
          return;
        }
        if (reqPath === "/api/v1/projects/project-airplm/sites") {
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
          });
          res.end(JSON.stringify(DEMO_SITES_PAYLOAD));
          return;
        }
        if (reqPath === "/api/v1/projects/project-airplm/site-pins") {
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            ETag: '"pins-demo-1"',
          });
          res.end(JSON.stringify(DEMO_SITE_PINS_PAYLOAD));
          return;
        }
      }
      const safePath = path
        .normalize(reqPath)
        .replace(/^(\.\.[/\\])+/, "")
        .replace(/^[/\\]+/, "");
      let filePath = path.join(distDir, safePath === "" ? "index.html" : safePath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, "index.html");
      }
      const ext = path.extname(filePath);
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      });
      res.end(fs.readFileSync(filePath));
    });
    server.on("error", rejectServer);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolveServer({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

async function runAxeCheck(page, label) {
  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const blocking = scan.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  if (blocking.length > 0) {
    const details = blocking.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
    }));
    throw new Error(
      `axe-core blocking violations on ${label}: ${JSON.stringify(details)}`,
    );
  }
  return {
    passes: scan.passes.length,
    minorOrModerate: scan.violations.length,
  };
}

async function main() {
  fs.rmSync(screenshotDir, { recursive: true, force: true });
  fs.mkdirSync(screenshotDir, { recursive: true });

  if (!fs.existsSync(path.join(DEFAULT_ADMIN_DIST, "index.html"))) {
    throw new Error(
      `Built admin-web dist not found at ${DEFAULT_ADMIN_DIST}. Run pnpm --filter @docfabric/admin-web build first.`,
    );
  }

  const adminServer = await startAdminDistServer(DEFAULT_ADMIN_DIST);
  const stack = await startStack();

  const allReaderSites = [
    { template: "help-center", ...PUBLIC_SITE },
    ...TEMPLATE_SITES,
  ];

  const browser = await chromium.launch({
    args: [
      "--proxy-server=direct://",
      "--proxy-bypass-list=*",
      `--host-resolver-rules=${[PUBLIC_SITE, RESTRICTED_SITE, ...TEMPLATE_SITES]
        .map((site) => `MAP ${site.host} 127.0.0.1`)
        .join(", ")}`,
    ],
  });

  const checks = [];
  const screenshots = [];
  const adminDesktopSnapshots = [];
  const readerDesktopSnapshots = [];

  function record(id, group, status, detail) {
    checks.push({ id, group, status, detail });
    console.log(`[${status}] ${id} (${group}): ${JSON.stringify(detail)}`);
  }

  try {
    // =========================================================================
    // 1. Admin-Web: 4 themes (pine/slate/warm/midnight) + system light/dark × 3 viewports
    // =========================================================================
    const themeCoreRoutes = [
      { key: "documents", hash: "#/project/airplm/documents?demo=fixture" },
      { key: "sites", hash: "#/project/airplm/sites?demo=fixture" },
      { key: "settings", hash: "#/project/airplm/settings?demo=fixture" },
      { key: "org", hash: "#/org?demo=fixture" },
      { key: "showcase", hash: "#/ui-showcase?demo=fixture" },
    ];

    for (const themeMode of ADMIN_THEME_MODES) {
      for (const vp of VIEWPORTS) {
        const context = await browser.newContext({
          viewport: { width: vp.width, height: vp.height },
          colorScheme: themeMode.colorScheme,
        });
        await context.addInitScript((pref) => {
          window.localStorage.setItem("docfabric:console-theme", pref);
        }, themeMode.preference);

        for (const route of themeCoreRoutes) {
          const page = await context.newPage();
          const pageErrors = [];
          page.on("pageerror", (err) => pageErrors.push(err.message));

          await page.goto(`${adminServer.baseUrl}/${route.hash}`, {
            waitUntil: "networkidle",
          });
          await page.waitForFunction(
            () => {
              const h1 = document.querySelector("main h1, h1");
              if (!h1) return false;
              const rect = h1.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            },
            null,
            { timeout: 10000 },
          );
          await page.waitForTimeout(150);

          const state = await page.evaluate(() => ({
            theme: document.documentElement.getAttribute("data-console-theme"),
            appearance: document.documentElement.getAttribute(
              "data-console-appearance",
            ),
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          }));
          assert.equal(pageErrors.length, 0, pageErrors.join("; "));
          assert.equal(state.theme, themeMode.expectedTheme);
          assert.equal(state.appearance, themeMode.expectedAppearance);
          assert.ok(
            state.scrollWidth <= state.clientWidth,
            `Overflow on admin ${themeMode.id} ${vp.name} ${route.key}: ${state.scrollWidth} > ${state.clientWidth}`,
          );

          const axe = await runAxeCheck(
            page,
            `admin ${themeMode.id} ${vp.name} ${route.key}`,
          );

          // Capture 3-viewport screenshots for representative theme & routes
          const shouldCapture =
            route.key === "documents" ||
            (themeMode.id === "pine-light" &&
              (route.key === "sites" ||
                route.key === "settings" ||
                route.key === "org" ||
                route.key === "showcase")) ||
            (themeMode.id === "midnight-dark" &&
              (route.key === "sites" || route.key === "showcase"));

          if (shouldCapture) {
            const shotName = `admin-${themeMode.id}-${route.key}-${vp.name}.png`;
            await page.screenshot({
              path: path.join(screenshotDir, shotName),
            });
            screenshots.push(shotName);
          }

          record(
            `admin-theme-${themeMode.id}-${route.key}-${vp.name}`,
            "admin-theme-matrix",
            "PASS",
            { ...state, axe },
          );
          await page.close();
        }
        await context.close();
      }
    }

    // =========================================================================
    // 2. Admin-Web: Full 22-route geometry, overflow, axe & interaction sweep
    // =========================================================================
    const fullAdminRoutes = [
      { key: "documents", hash: "#/project/airplm/documents?demo=fixture", topLevel: true, standardList: false },
      { key: "faq", hash: "#/project/airplm/faq?demo=fixture", topLevel: true, standardList: false },
      { key: "snippets", hash: "#/project/airplm/snippets?demo=fixture", topLevel: true, standardList: false },
      { key: "spaces", hash: "#/project/airplm/spaces?demo=fixture", topLevel: true, standardList: true },
      { key: "sites", hash: "#/project/airplm/sites?demo=fixture", topLevel: true, standardList: true },
      { key: "api", hash: "#/project/airplm/api?demo=fixture", topLevel: true, standardList: false },
      { key: "members", hash: "#/project/airplm/members?demo=fixture", topLevel: true, standardList: false },
      { key: "search", hash: "#/project/airplm/search?demo=fixture", topLevel: true, standardList: false },
      { key: "settings", hash: "#/project/airplm/settings?demo=fixture", topLevel: true, standardList: false },
      { key: "overview", hash: "#/project/airplm/overview?demo=fixture", topLevel: true, standardList: false },
      { key: "governance", hash: "#/project/airplm/governance?demo=fixture", topLevel: true, standardList: false },
      { key: "analytics", hash: "#/project/airplm/analytics?demo=fixture", topLevel: true, standardList: false },
      { key: "assets", hash: "#/project/airplm/assets?demo=fixture", topLevel: true, standardList: false },
      { key: "org", hash: "#/org?demo=fixture", topLevel: true, standardList: false },
      { key: "org-members", hash: "#/org/members?demo=fixture", topLevel: true, standardList: false },
      { key: "org-teams", hash: "#/org/teams?demo=fixture", topLevel: true, standardList: false },
      { key: "org-settings", hash: "#/org/settings?demo=fixture", topLevel: true, standardList: false },
      { key: "org-runtimes", hash: "#/org/runtimes?demo=fixture", topLevel: true, standardList: false },
      { key: "org-integrations", hash: "#/org/integrations?demo=fixture", topLevel: true, standardList: false },
      { key: "org-tokens", hash: "#/org/tokens?demo=fixture", topLevel: true, standardList: false },
      { key: "space-workspace", hash: "#/project/airplm/spaces/space-user-guide?demo=fixture", topLevel: false, standardList: false },
    ];

    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        colorScheme: "light",
      });
      await context.addInitScript(() => {
        window.localStorage.setItem("docfabric:console-theme", "pine");
      });

      for (const route of fullAdminRoutes) {
        const page = await context.newPage();
        const pageErrors = [];
        page.on("pageerror", (err) => pageErrors.push(err.message));

        await page.goto(`${adminServer.baseUrl}/${route.hash}`, {
          waitUntil: "networkidle",
        });
        await page.waitForFunction(
          (requireMainH1) => {
            const h1 = document.querySelector(requireMainH1 ? "main h1" : "h1");
            if (!h1) return false;
            const rect = h1.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          },
          route.topLevel,
          { timeout: 10000 },
        );
        await page.waitForTimeout(150);

        const snap = await measureAdminPageGeometry(page, route.hash, {
          includeInDataSurfaceSpread: vp.name === "1440x900" && route.standardList,
        });
        assert.equal(pageErrors.length, 0, pageErrors.join("; "));
        assert.ok(
          snap.scrollWidth <= snap.clientWidth,
          `Admin overflow on ${vp.name} ${route.key}: ${snap.scrollWidth} > ${snap.clientWidth}`,
        );
        if (vp.name === "1440x900" && route.topLevel) {
          adminDesktopSnapshots.push(snap);
        }

        const axe = await runAxeCheck(page, `admin-full ${vp.name} ${route.key}`);

        if (route.key === "assets" || route.key === "space-workspace") {
          const shotName = `admin-${route.key}-${vp.name}.png`;
          await page.screenshot({ path: path.join(screenshotDir, shotName) });
          screenshots.push(shotName);
        }

        record(
          `admin-route-${route.key}-${vp.name}`,
          "admin-full-routes",
          "PASS",
          {
            h1Text: snap.h1Text,
            scrollWidth: snap.scrollWidth,
            clientWidth: snap.clientWidth,
            axe,
          },
        );
        await page.close();
      }
      await context.close();
    }

    const adminGeoEval = evaluateAdminGeometryBaseline(adminDesktopSnapshots, {
      maxH1LeftSpread: 2,
      maxH1TopSpread: 2,
      maxButtonHeightSpread: 0,
      expectedButtonHeight: 32,
      maxDataSurfaceTopSpread: 40,
      maxControlBarHeight: 60,
    });
    assert.equal(
      adminGeoEval.ok,
      true,
      `Admin geometry baseline failed: ${JSON.stringify(adminGeoEval)}`,
    );
    record(
      "admin-geometry-baseline-1440x900",
      "admin-geometry",
      "PASS",
      adminGeoEval.metrics,
    );

    // Interactive checks on Admin (1440x900)
    {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await context.newPage();

      // ListPage search without submit button + Esc clears
      await page.goto(
        `${adminServer.baseUrl}/#/project/airplm/faq?demo=fixture`,
        { waitUntil: "networkidle" },
      );
      await page.locator('[data-testid="faq-search-input"]').waitFor();
      assert.equal(
        await page
          .locator('[data-filter-toolbar] button[type="submit"]')
          .count(),
        0,
      );
      await page.fill('[data-testid="faq-search-input"]', "sso");
      await page.locator('[data-testid="faq-search-input"]').press("Escape");
      assert.equal(
        await page.locator('[data-testid="faq-search-input"]').inputValue(),
        "",
      );

      // ProjectSearchView retains explicit submit button
      await page.goto(
        `${adminServer.baseUrl}/#/project/airplm/search?demo=fixture`,
        { waitUntil: "networkidle" },
      );
      await page.locator('[data-filter-toolbar] button[type="submit"]').waitFor();

      // ShowcasePatternsSection uses SummaryBar + FilterToolbar
      await page.goto(`${adminServer.baseUrl}/#/ui-showcase?demo=fixture`, {
        waitUntil: "networkidle",
      });
      await page
        .locator('[data-testid="showcase-patterns-section"] [data-summary-bar]')
        .waitFor();
      await page
        .locator('[data-testid="showcase-patterns-section"] [data-filter-toolbar]')
        .waitFor();

      record(
        "admin-interaction-contracts",
        "admin-interactions",
        "PASS",
        {
          faqSearchSubmitButtonCount: 0,
          faqSearchEscCleared: true,
          projectSearchSubmitPresent: true,
          showcaseTypedSlotsPresent: true,
        },
      );
      await context.close();
    }

    // =========================================================================
    // 3. Site-Renderer: 5 Templates × Light/Dark × 3 Viewports + Subpages + 404/401/403
    // =========================================================================
    const readerUrl = (site, sitePath) =>
      `http://${site.host}:${stack.rendererPort}${site.mountPrefix}${sitePath}`;

    for (const site of allReaderSites) {
      for (const mode of ["light", "dark"]) {
        for (const vp of VIEWPORTS) {
          const context = await browser.newContext({
            viewport: { width: vp.width, height: vp.height },
            colorScheme: mode,
          });
          await context.addInitScript(
            ({ scope, colorMode }) => {
              window.localStorage.setItem(
                `docfabric:reader:color-mode:${scope}`,
                colorMode,
              );
            },
            { scope: site.mountPrefix || "/", colorMode: mode },
          );

          const page = await context.newPage();
          const pageErrors = [];
          page.on("pageerror", (err) => pageErrors.push(err.message));

          await page.goto(readerUrl(site, "/"), { waitUntil: "networkidle" });
          const homeState = await page.evaluate(() => ({
            mode: document.documentElement.getAttribute("data-mode"),
            template: document.documentElement.getAttribute("data-template"),
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            hasPublicationLeak: /\bPublication\s+V\d*\b/.test(
              document.body.innerText || "",
            ),
          }));

          assert.equal(pageErrors.length, 0, pageErrors.join("; "));
          assert.equal(homeState.template, site.template);
          assert.equal(homeState.mode, mode);
          assert.equal(
            homeState.hasPublicationLeak,
            false,
            `Publication V* leak on ${site.template} home`,
          );
          assert.ok(
            homeState.scrollWidth <= homeState.clientWidth,
            `Reader home overflow on ${site.template} ${mode} ${vp.name}`,
          );

          const axe = await runAxeCheck(
            page,
            `reader-home ${site.template} ${mode} ${vp.name}`,
          );

          if (mode === "light" || site.template === "help-center" || site.template === "developer-portal") {
            const shotName = `reader-home-${site.template}-${mode}-${vp.name}.png`;
            await page.screenshot({ path: path.join(screenshotDir, shotName) });
            screenshots.push(shotName);
          }

          record(
            `reader-home-${site.template}-${mode}-${vp.name}`,
            "reader-template-matrix",
            "PASS",
            { ...homeState, axe },
          );
          await page.close();
          await context.close();
        }
      }
    }

    // Reader subpages: help-center + developer-portal × light/dark × 3 viewports
    const subpageTargets = [
      { key: "doc", path: "/en/guide", readingStream: true },
      { key: "faq-index", path: "/en/faq", readingStream: true },
      { key: "faq-detail", path: "/en/faq/reset-password", readingStream: true },
      { key: "search", path: "/search?q=guide", readingStream: true },
      { key: "api-catalog", path: "/en/api", readingStream: false },
      { key: "api-reference", path: "/en/api/platform", readingStream: false },
      { key: "not-found-404", path: "/en/not-found-p2-t143", readingStream: false, expectedStatus: 404 },
    ];

    for (const site of [allReaderSites[0], allReaderSites[1]]) {
      for (const mode of ["light", "dark"]) {
        for (const vp of VIEWPORTS) {
          const context = await browser.newContext({
            viewport: { width: vp.width, height: vp.height },
            colorScheme: mode,
          });
          await context.addInitScript(
            ({ scope, colorMode }) => {
              window.localStorage.setItem(
                `docfabric:reader:color-mode:${scope}`,
                colorMode,
              );
            },
            { scope: site.mountPrefix || "/", colorMode: mode },
          );

          for (const sub of subpageTargets) {
            const page = await context.newPage();
            const pageErrors = [];
            page.on("pageerror", (err) => pageErrors.push(err.message));

            const resp = await page.goto(readerUrl(site, sub.path), {
              waitUntil: "networkidle",
            });
            assert.equal(
              resp?.status(),
              sub.expectedStatus ?? 200,
              `Unexpected status on ${site.template} ${sub.path}`,
            );
            assert.equal(pageErrors.length, 0, pageErrors.join("; "));

            const snap = await measureReaderPageGeometry(
              page,
              `${site.template}:${sub.path}`,
            );
            snap.requireSingleH1 = true;
            assert.ok(
              snap.scrollWidth <= snap.clientWidth,
              `Overflow on ${site.template} ${mode} ${vp.name} ${sub.key}: ${snap.scrollWidth} > ${snap.clientWidth}`,
            );

            if (
              site.template === "help-center" &&
              mode === "light" &&
              vp.name === "1440x900" &&
              sub.readingStream
            ) {
              readerDesktopSnapshots.push(snap);
            }

            const axe = await runAxeCheck(
              page,
              `reader-${sub.key} ${site.template} ${mode} ${vp.name}`,
            );

            if (site.template === "help-center" && mode === "light") {
              const shotName = `reader-${sub.key}-${vp.name}.png`;
              await page.screenshot({ path: path.join(screenshotDir, shotName) });
              screenshots.push(shotName);
            }

            record(
              `reader-${sub.key}-${site.template}-${mode}-${vp.name}`,
              "reader-subpage-matrix",
              "PASS",
              {
                status: resp?.status(),
                h1Count: snap.h1Count,
                bodyWidth: snap.bodyWidth,
                scrollWidth: snap.scrollWidth,
                clientWidth: snap.clientWidth,
                axe,
              },
            );
            await page.close();
          }
          await context.close();
        }
      }
    }

    const readerGeoEval = evaluateReaderGeometryBaseline(
      readerDesktopSnapshots,
      {
        maxContainerSpread: 4,
        maxBodyWidth: 760,
      },
    );
    assert.equal(
      readerGeoEval.ok,
      true,
      `Reader geometry baseline failed: ${JSON.stringify(readerGeoEval)}`,
    );
    record(
      "reader-geometry-baseline-1440x900",
      "reader-geometry",
      "PASS",
      readerGeoEval.metrics,
    );

    // =========================================================================
    // 4. Restricted Denial Pages: 401 & 403 × Light/Dark × 3 Viewports
    // =========================================================================
    for (const denialCase of [
      { key: "denied-401", expectedStatus: 401, cookieValue: null },
      { key: "denied-403", expectedStatus: 403, cookieValue: "forbidden" },
    ]) {
      for (const mode of ["light", "dark"]) {
        for (const vp of VIEWPORTS) {
          const context = await browser.newContext({
            viewport: { width: vp.width, height: vp.height },
            colorScheme: mode,
          });
          if (denialCase.cookieValue) {
            await context.addCookies([
              {
                name: "docfabric_session",
                value: denialCase.cookieValue,
                domain: RESTRICTED_SITE.host,
                path: "/",
              },
            ]);
          }
          const page = await context.newPage();
          const pageErrors = [];
          page.on("pageerror", (err) => pageErrors.push(err.message));

          const resp = await page.goto(readerUrl(RESTRICTED_SITE, "/en/guide"), {
            waitUntil: "load",
          });
          assert.equal(resp?.status(), denialCase.expectedStatus);
          assert.equal(pageErrors.length, 0, pageErrors.join("; "));

          const denialState = await page.evaluate(() => ({
            h1Count: document.querySelectorAll("h1").length,
            h1Text: (document.querySelector("h1")?.textContent || "").trim(),
            leaksGuideTitle: (document.body.innerText || "").includes(
              "Troubleshoot",
            ),
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          }));
          assert.equal(denialState.h1Count, 1);
          assert.equal(denialState.leaksGuideTitle, false);
          assert.ok(denialState.scrollWidth <= denialState.clientWidth);

          const axe = await runAxeCheck(
            page,
            `reader-${denialCase.key} ${mode} ${vp.name}`,
          );

          if (mode === "light") {
            const shotName = `reader-${denialCase.key}-${vp.name}.png`;
            await page.screenshot({ path: path.join(screenshotDir, shotName) });
            screenshots.push(shotName);
          }

          record(
            `reader-${denialCase.key}-${mode}-${vp.name}`,
            "reader-denial-matrix",
            "PASS",
            { status: resp?.status(), ...denialState, axe },
          );
          await page.close();
          await context.close();
        }
      }
    }

    const report = {
      issue: "P2-T143",
      generatedAt: new Date().toISOString(),
      summary: {
        totalChecks: checks.length,
        passedChecks: checks.filter((c) => c.status === "PASS").length,
        failedChecks: checks.filter((c) => c.status !== "PASS").length,
        screenshotCount: screenshots.length,
      },
      adminGeometry: adminGeoEval,
      readerGeometry: readerGeoEval,
      screenshots,
      checks,
    };
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(
      `P2-T143 acceptance PASSED: ${report.summary.passedChecks}/${report.summary.totalChecks} checks, ${screenshots.length} screenshots -> ${reportPath}`,
    );
  } finally {
    await browser.close();
    await stack.stop();
    await new Promise((done) => adminServer.server.close(done));
  }
}

main().catch((err) => {
  console.error("P2-T143 acceptance FAILED:", err);
  process.exitCode = 1;
});
