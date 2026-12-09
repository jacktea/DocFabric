import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(scriptDir, "../../..");
export const DEFAULT_ADMIN_DIST = resolve(scriptDir, "../dist");
export const DEFAULT_SITE_RENDERER_DIR = resolve(
  DEFAULT_REPO_ROOT,
  "apps/site-renderer",
);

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

/**
 * Computes min/max/spread for a numeric metric array.
 */
export function computeAxisSpread(values) {
  const finite = values.filter(
    (value) => typeof value === "number" && Number.isFinite(value),
  );
  if (finite.length === 0) {
    return { count: 0, min: null, max: null, spread: null };
  }
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  return {
    count: finite.length,
    min: Number(min.toFixed(2)),
    max: Number(max.toFixed(2)),
    spread: Number((max - min).toFixed(2)),
  };
}

/**
 * Evaluates relative alignment & overflow invariants across admin pages.
 */
export function evaluateAdminGeometryBaseline(
  snapshots,
  {
    maxH1LeftSpread = 2,
    maxH1TopSpread = 2,
    maxButtonHeightSpread = 0,
    expectedButtonHeight = null,
    maxDataSurfaceTopSpread = 40,
    maxControlBarHeight = 60,
  } = {},
) {
  const violations = [];
  const h1LeftOffsets = [];
  const h1TopOffsets = [];
  const dataSurfaceTops = [];

  for (const snap of snapshots) {
    if (
      typeof snap.scrollWidth === "number" &&
      typeof snap.clientWidth === "number" &&
      snap.scrollWidth > snap.clientWidth
    ) {
      violations.push({
        rule: "horizontal-overflow",
        route: snap.route,
        detail: `scrollWidth (${snap.scrollWidth}) > clientWidth (${snap.clientWidth})`,
      });
    }

    if (
      typeof snap.h1Left === "number" &&
      typeof snap.mainContentLeft === "number"
    ) {
      h1LeftOffsets.push(snap.h1Left - snap.mainContentLeft);
    }
    if (
      typeof snap.h1Top === "number" &&
      typeof snap.topBarBottom === "number"
    ) {
      h1TopOffsets.push(snap.h1Top - snap.topBarBottom);
    }

    if (
      Array.isArray(snap.headerButtonHeights) &&
      snap.headerButtonHeights.length > 0
    ) {
      const btnSpread = computeAxisSpread(snap.headerButtonHeights);
      if (
        btnSpread.spread !== null &&
        btnSpread.spread > maxButtonHeightSpread
      ) {
        violations.push({
          rule: "header-button-height-mismatch",
          route: snap.route,
          detail: `button heights vary by ${btnSpread.spread}px (${snap.headerButtonHeights.join(", ")})`,
        });
      }
      if (expectedButtonHeight !== null) {
        for (const h of snap.headerButtonHeights) {
          if (Math.abs(h - expectedButtonHeight) > maxButtonHeightSpread) {
            violations.push({
              rule: "header-button-unexpected-height",
              route: snap.route,
              detail: `expected ${expectedButtonHeight}px button height, got ${h}px`,
            });
          }
        }
      }
    }

    if (
      typeof snap.summaryBarHeight === "number" &&
      snap.summaryBarHeight > maxControlBarHeight
    ) {
      violations.push({
        rule: "summary-bar-height",
        route: snap.route,
        detail: `summaryBar height ${snap.summaryBarHeight}px > ${maxControlBarHeight}px`,
      });
    }
    if (
      typeof snap.filterToolbarHeight === "number" &&
      snap.filterToolbarHeight > maxControlBarHeight
    ) {
      violations.push({
        rule: "filter-toolbar-height",
        route: snap.route,
        detail: `filterToolbar height ${snap.filterToolbarHeight}px > ${maxControlBarHeight}px`,
      });
    }

    if (
      snap.includeInDataSurfaceSpread &&
      typeof snap.firstDataSurfaceTop === "number" &&
      typeof snap.topBarBottom === "number"
    ) {
      dataSurfaceTops.push(snap.firstDataSurfaceTop - snap.topBarBottom);
    }
  }

  const h1LeftSpread = computeAxisSpread(h1LeftOffsets);
  const h1TopSpread = computeAxisSpread(h1TopOffsets);
  const dataSurfaceTopSpread = computeAxisSpread(dataSurfaceTops);

  if (h1LeftSpread.spread !== null && h1LeftSpread.spread > maxH1LeftSpread) {
    violations.push({
      rule: "h1-left-relative-alignment",
      route: "cross-page",
      detail: `h1.left - mainContent.left spread is ${h1LeftSpread.spread}px (max ${maxH1LeftSpread}px)`,
    });
  }
  if (h1TopSpread.spread !== null && h1TopSpread.spread > maxH1TopSpread) {
    violations.push({
      rule: "h1-top-relative-alignment",
      route: "cross-page",
      detail: `h1.top - topBar.bottom spread is ${h1TopSpread.spread}px (max ${maxH1TopSpread}px)`,
    });
  }
  if (
    dataSurfaceTopSpread.spread !== null &&
    dataSurfaceTopSpread.spread > maxDataSurfaceTopSpread
  ) {
    violations.push({
      rule: "first-data-surface-spread",
      route: "cross-page",
      detail: `first data surface top spread is ${dataSurfaceTopSpread.spread}px (max ${maxDataSurfaceTopSpread}px)`,
    });
  }

  return {
    ok: violations.length === 0,
    metrics: {
      h1LeftSpread,
      h1TopSpread,
      dataSurfaceTopSpread,
    },
    violations,
  };
}

/**
 * Evaluates reader-side reading stream alignment, max line width, h1 & overflow invariants.
 */
export function evaluateReaderGeometryBaseline(
  snapshots,
  { maxContainerSpread = 4, maxBodyWidth = 760 } = {},
) {
  const violations = [];
  const containerLefts = [];
  const containerWidths = [];

  for (const snap of snapshots) {
    if (
      typeof snap.scrollWidth === "number" &&
      typeof snap.clientWidth === "number" &&
      snap.scrollWidth > snap.clientWidth
    ) {
      violations.push({
        rule: "reader-horizontal-overflow",
        route: snap.route,
        detail: `scrollWidth (${snap.scrollWidth}) > clientWidth (${snap.clientWidth})`,
      });
    }

    if (typeof snap.containerLeft === "number") {
      containerLefts.push(snap.containerLeft);
    }
    if (typeof snap.containerWidth === "number") {
      containerWidths.push(snap.containerWidth);
    }
    if (typeof snap.bodyWidth === "number" && snap.bodyWidth > maxBodyWidth) {
      violations.push({
        rule: "reader-body-width",
        route: snap.route,
        detail: `body width ${snap.bodyWidth}px > ${maxBodyWidth}px`,
      });
    }
    if (snap.requireSingleH1 && snap.h1Count !== 1) {
      violations.push({
        rule: "reader-single-h1",
        route: snap.route,
        detail: `expected 1 <h1>, found ${snap.h1Count}`,
      });
    }
  }

  const containerLeftSpread = computeAxisSpread(containerLefts);
  const containerWidthSpread = computeAxisSpread(containerWidths);

  if (
    containerLeftSpread.spread !== null &&
    containerLeftSpread.spread > maxContainerSpread
  ) {
    violations.push({
      rule: "reader-container-left-alignment",
      route: "cross-page",
      detail: `container left spread is ${containerLeftSpread.spread}px (max ${maxContainerSpread}px)`,
    });
  }
  if (
    containerWidthSpread.spread !== null &&
    containerWidthSpread.spread > maxContainerSpread
  ) {
    violations.push({
      rule: "reader-container-width-alignment",
      route: "cross-page",
      detail: `container width spread is ${containerWidthSpread.spread}px (max ${maxContainerSpread}px)`,
    });
  }

  return {
    ok: violations.length === 0,
    metrics: {
      containerLeftSpread,
      containerWidthSpread,
    },
    violations,
  };
}

/**
 * Measures relative geometry of the currently rendered admin-web route in Playwright.
 */
export async function measureAdminPageGeometry(
  page,
  routeLabel,
  { includeInDataSurfaceSpread = false } = {},
) {
  const data = await page.evaluate(() => {
    const docEl = document.documentElement;
    const topBarEl = document.querySelector("header.console-palette");
    const mainEl =
      document.querySelector("main.console-page, main") ||
      document.querySelector('[role="main"]');
    const h1El =
      (mainEl ? mainEl.querySelector("h1") : null) ||
      document.querySelector("h1");
    const headerEl = h1El ? h1El.closest("header") : null;

    const headerButtonHeights = [];
    if (headerEl) {
      const buttons = headerEl.querySelectorAll("button, a[role='button']");
      for (const btn of buttons) {
        const rect = btn.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          headerButtonHeights.push(Math.round(rect.height * 100) / 100);
        }
      }
    }

    const summaryBarEl = document.querySelector("[data-summary-bar]");
    const filterToolbarEl = document.querySelector("[data-filter-toolbar]");
    let firstDataSurfaceTop = null;
    if (mainEl) {
      const containerEl =
        mainEl.querySelector(":scope > .console-container") || mainEl;
      for (const child of containerEl.children) {
        if (
          child === headerEl ||
          child.tagName === "HEADER" ||
          child.matches(
            "[data-context-banner], [data-list-meta-row], [data-summary-bar], [data-view-tabs], [data-filter-toolbar], [role='alert'], [role='status']",
          )
        ) {
          continue;
        }
        const rect = child.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          firstDataSurfaceTop = Math.round(rect.top * 100) / 100;
          break;
        }
      }
    }

    const topBarRect = topBarEl ? topBarEl.getBoundingClientRect() : null;
    const mainRect = mainEl ? mainEl.getBoundingClientRect() : null;
    const h1Rect = h1El ? h1El.getBoundingClientRect() : null;

    return {
      h1Text: h1El ? (h1El.textContent || "").trim() : null,
      h1Left: h1Rect ? Math.round(h1Rect.left * 100) / 100 : null,
      h1Top: h1Rect ? Math.round(h1Rect.top * 100) / 100 : null,
      mainContentLeft: mainRect ? Math.round(mainRect.left * 100) / 100 : null,
      topBarBottom: topBarRect
        ? Math.round(topBarRect.bottom * 100) / 100
        : null,
      headerButtonHeights,
      summaryBarHeight: summaryBarEl
        ? Math.round(summaryBarEl.getBoundingClientRect().height * 100) / 100
        : null,
      filterToolbarHeight: filterToolbarEl
        ? Math.round(filterToolbarEl.getBoundingClientRect().height * 100) / 100
        : null,
      firstDataSurfaceTop,
      scrollWidth: docEl.scrollWidth,
      clientWidth: docEl.clientWidth,
    };
  });

  return {
    route: routeLabel,
    includeInDataSurfaceSpread,
    ...data,
  };
}

/**
 * Measures reading stream alignment & width of a site-renderer route in Playwright.
 */
export async function measureReaderPageGeometry(page, routeLabel) {
  const data = await page.evaluate(() => {
    const docEl = document.documentElement;
    const containerEl =
      document.querySelector(".article-container") ||
      document.querySelector(".reader-main") ||
      document.querySelector("main");
    const bodyEl =
      document.querySelector(".kdoc-body") ||
      document.querySelector(".faq-item-body") ||
      document.querySelector(".faq-view") ||
      document.querySelector(".search-page") ||
      containerEl;
    const containerRect = containerEl
      ? containerEl.getBoundingClientRect()
      : null;
    const bodyRect = bodyEl ? bodyEl.getBoundingClientRect() : null;
    return {
      h1Count: document.querySelectorAll("h1").length,
      containerLeft: containerRect
        ? Math.round(containerRect.left * 100) / 100
        : null,
      containerWidth: containerRect
        ? Math.round(containerRect.width * 100) / 100
        : null,
      bodyWidth: bodyRect ? Math.round(bodyRect.width * 100) / 100 : null,
      scrollWidth: docEl.scrollWidth,
      clientWidth: docEl.clientWidth,
    };
  });

  return {
    route: routeLabel,
    ...data,
  };
}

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

function startStaticServer(
  distDir,
  { fallbackToRoot = true, mockAdminDemoApi = false } = {},
) {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      const reqPath = decodeURIComponent((req.url || "/").split("?")[0]);
      if (mockAdminDemoApi && reqPath.startsWith("/api/v1/")) {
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
      const safePath = normalize(reqPath).replace(/^(\.\.[/\\])+/, "");
      let filePath = join(distDir, safePath === "/" ? "index.html" : safePath);
      if (existsSync(filePath) && statSync(filePath).isDirectory()) {
        filePath = join(filePath, "index.html");
      }
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        if (fallbackToRoot) {
          filePath = join(distDir, "index.html");
        } else {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not Found");
          return;
        }
      }
      const ext = extname(filePath);
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      });
      res.end(readFileSync(filePath));
    });
    server.on("error", rejectServer);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        rejectServer(new Error("Failed to bind ephemeral port"));
        return;
      }
      resolveServer({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

function ensureReaderFixtureBuildDir() {
  const cacheRoot = join(DEFAULT_SITE_RENDERER_DIR, ".cache/test-builds");
  if (existsSync(cacheRoot)) {
    const cached = readdirSync(cacheRoot)
      .filter((name) => name.startsWith("fixture-reader-v3-"))
      .sort()
      .map((name) => join(cacheRoot, name))
      .find((dir) => existsSync(join(dir, ".ready")));
    if (cached) {
      return cached;
    }
  }
  const distDir = join(cacheRoot, "fixture-reader-v3-geometry");
  if (existsSync(join(distDir, "en/v1/guide/index.html"))) {
    return distDir;
  }
  const env = { ...process.env };
  delete env.DOCFABRIC_SITE_ID;
  delete env.DOCFABRIC_SITE_MODE;
  delete env.DOCFABRIC_CORE_URL;
  delete env.DOCFABRIC_RENDERER_SECRET;
  delete env.DOCFABRIC_RENDERER_CACHE_DIR;
  env.DOCFABRIC_RENDERER_MODE = "fixture";
  env.DOCFABRIC_FIXTURE = "reader-v3";
  execFileSync("pnpm", ["exec", "astro", "build", "--outDir", distDir], {
    cwd: DEFAULT_SITE_RENDERER_DIR,
    env,
    stdio: "inherit",
  });
  return distDir;
}

const DEFAULT_ADMIN_ROUTE_SPECS = [
  { hash: "#/project/airplm/documents?demo=fixture", standardList: false },
  { hash: "#/project/airplm/faq?demo=fixture", standardList: false },
  { hash: "#/project/airplm/snippets?demo=fixture", standardList: false },
  { hash: "#/project/airplm/spaces?demo=fixture", standardList: true },
  { hash: "#/project/airplm/sites?demo=fixture", standardList: true },
  { hash: "#/project/airplm/api?demo=fixture", standardList: false },
  { hash: "#/project/airplm/members?demo=fixture", standardList: false },
  { hash: "#/project/airplm/search?demo=fixture", standardList: false },
  { hash: "#/project/airplm/settings?demo=fixture", standardList: false },
  { hash: "#/project/airplm/overview?demo=fixture", standardList: false },
  { hash: "#/project/airplm/governance?demo=fixture", standardList: false },
  { hash: "#/project/airplm/analytics?demo=fixture", standardList: false },
  { hash: "#/project/airplm/assets?demo=fixture", standardList: false },
  { hash: "#/org?demo=fixture", standardList: false },
  { hash: "#/org/members?demo=fixture", standardList: false },
  { hash: "#/org/teams?demo=fixture", standardList: false },
  { hash: "#/org/settings?demo=fixture", standardList: false },
  { hash: "#/org/runtimes?demo=fixture", standardList: false },
  { hash: "#/org/integrations?demo=fixture", standardList: false },
  { hash: "#/org/tokens?demo=fixture", standardList: false },
];

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900, strictLayout: true },
  { name: "1024x768", width: 1024, height: 768, strictLayout: false },
  { name: "390x844", width: 390, height: 844, strictLayout: false },
];

export async function runDemoFixtureBaseline({
  baseUrl,
  strict = true,
  withReader = false,
  readerOnly = false,
  readerBaseUrl,
  readerDistDir,
} = {}) {
  const { chromium } = await import("playwright");
  let adminStaticHandle = null;
  let readerStaticHandle = null;
  let activeAdminBaseUrl = baseUrl;
  let activeReaderBaseUrl = readerBaseUrl;

  if (!readerOnly && !activeAdminBaseUrl) {
    if (!existsSync(join(DEFAULT_ADMIN_DIST, "index.html"))) {
      throw new Error(
        `Built admin-web dist not found at ${DEFAULT_ADMIN_DIST}; run pnpm --filter @docfabric/admin-web build first.`,
      );
    }
    adminStaticHandle = await startStaticServer(DEFAULT_ADMIN_DIST, {
      fallbackToRoot: true,
      mockAdminDemoApi: true,
    });
    activeAdminBaseUrl = adminStaticHandle.baseUrl;
  }

  if ((withReader || readerOnly) && !activeReaderBaseUrl) {
    const resolvedReaderDir = readerDistDir || ensureReaderFixtureBuildDir();
    readerStaticHandle = await startStaticServer(resolvedReaderDir, {
      fallbackToRoot: false,
    });
    activeReaderBaseUrl = readerStaticHandle.baseUrl;
  }

  const browser = await chromium.launch();
  const pageErrors = [];
  const adminDesktopSnapshots = [];
  const adminOverflowViolations = [];
  const readerDesktopSnapshots = [];
  const readerOverflowViolations = [];

  try {
    if (!readerOnly) {
      for (const vp of VIEWPORTS) {
        const context = await browser.newContext({
          viewport: { width: vp.width, height: vp.height },
        });
        for (const spec of DEFAULT_ADMIN_ROUTE_SPECS) {
          const page = await context.newPage();
          page.on("pageerror", (err) => {
            pageErrors.push(`admin[${vp.name}] ${spec.hash}: ${err.message}`);
          });
          await page.goto(`${activeAdminBaseUrl}/${spec.hash}`, {
            waitUntil: "networkidle",
          });
          try {
            await page.waitForFunction(
              () => {
                const h1 = document.querySelector("main h1");
                if (!h1) return false;
                const rect = h1.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              },
              null,
              { timeout: 10000 },
            );
          } catch (err) {
            throw new Error(
              `Timed out waiting for main h1 on ${vp.name} ${spec.hash}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          // Wait for async demo fixture spinners to settle so summaryBar / data surface are mounted.
          await page.waitForTimeout(150);
          const snap = await measureAdminPageGeometry(page, spec.hash, {
            includeInDataSurfaceSpread: vp.strictLayout && spec.standardList,
          });
          await page.close();
          if (vp.strictLayout) {
            adminDesktopSnapshots.push(snap);
          } else if (
            typeof snap.scrollWidth === "number" &&
            typeof snap.clientWidth === "number" &&
            snap.scrollWidth > snap.clientWidth
          ) {
            adminOverflowViolations.push({
              rule: "horizontal-overflow",
              route: `${vp.name} ${spec.hash}`,
              detail: `scrollWidth (${snap.scrollWidth}) > clientWidth (${snap.clientWidth})`,
            });
          }
        }
        await context.close();
      }
    }

    if (withReader || readerOnly) {
      const readerRoutes = [
        { path: "/en/v1/guide/", requireSingleH1: true },
        { path: "/en/faq/", requireSingleH1: true },
        { path: "/en/faq/sign-in/", requireSingleH1: true },
        { path: "/search/", requireSingleH1: true },
      ];
      for (const vp of VIEWPORTS) {
        const context = await browser.newContext({
          viewport: { width: vp.width, height: vp.height },
        });
        const page = await context.newPage();
        for (const route of readerRoutes) {
          const onPageError = (err) => {
            pageErrors.push(`reader[${vp.name}] ${route.path}: ${err.message}`);
          };
          page.on("pageerror", onPageError);
          await page.goto(`${activeReaderBaseUrl}${route.path}`, {
            waitUntil: "networkidle",
          });
          const snap = await measureReaderPageGeometry(page, route.path);
          snap.requireSingleH1 = route.requireSingleH1;
          page.off("pageerror", onPageError);
          if (vp.strictLayout) {
            readerDesktopSnapshots.push(snap);
          } else if (
            typeof snap.scrollWidth === "number" &&
            typeof snap.clientWidth === "number" &&
            snap.scrollWidth > snap.clientWidth
          ) {
            readerOverflowViolations.push({
              rule: "reader-horizontal-overflow",
              route: `${vp.name} ${route.path}`,
              detail: `scrollWidth (${snap.scrollWidth}) > clientWidth (${snap.clientWidth})`,
            });
          }
        }
        await context.close();
      }
    }
  } finally {
    await browser.close();
    if (adminStaticHandle) {
      await new Promise((done) => adminStaticHandle.server.close(done));
    }
    if (readerStaticHandle) {
      await new Promise((done) => readerStaticHandle.server.close(done));
    }
  }

  const adminEvaluation = readerOnly
    ? null
    : evaluateAdminGeometryBaseline(adminDesktopSnapshots, {
        maxH1LeftSpread: strict ? 2 : 9999,
        maxH1TopSpread: strict ? 2 : 9999,
        maxButtonHeightSpread: strict ? 0 : 9999,
        expectedButtonHeight: strict ? 32 : null,
        maxDataSurfaceTopSpread: strict ? 40 : 9999,
        maxControlBarHeight: strict ? 60 : 9999,
      });

  if (adminEvaluation) {
    adminEvaluation.violations.push(...adminOverflowViolations);
    adminEvaluation.ok = adminEvaluation.violations.length === 0;
  }

  const readerEvaluation =
    withReader || readerOnly
      ? evaluateReaderGeometryBaseline(readerDesktopSnapshots, {
          maxContainerSpread: strict ? 4 : 9999,
          maxBodyWidth: strict ? 760 : 9999,
        })
      : null;

  if (readerEvaluation) {
    readerEvaluation.violations.push(...readerOverflowViolations);
    readerEvaluation.ok = readerEvaluation.violations.length === 0;
  }

  const ok =
    pageErrors.length === 0 &&
    (adminEvaluation ? adminEvaluation.ok : true) &&
    (readerEvaluation ? readerEvaluation.ok : true);

  return {
    mode: strict ? "strict" : "baseline",
    ok,
    pageErrors,
    admin: adminEvaluation
      ? {
          snapshots: adminDesktopSnapshots,
          evaluation: adminEvaluation,
        }
      : null,
    reader: readerEvaluation
      ? {
          snapshots: readerDesktopSnapshots,
          evaluation: readerEvaluation,
        }
      : null,
  };
}

const isCli =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  const args = process.argv.slice(2);
  const urlIdx = args.indexOf("--url");
  const baseUrl = urlIdx >= 0 ? args[urlIdx + 1] : undefined;
  const readerUrlIdx = args.indexOf("--reader-url");
  const readerBaseUrl = readerUrlIdx >= 0 ? args[readerUrlIdx + 1] : undefined;
  const readerDistIdx = args.indexOf("--reader-dist");
  const readerDistDir =
    readerDistIdx >= 0 ? args[readerDistIdx + 1] : undefined;
  const strict = args.includes("--strict");
  const withReader = args.includes("--with-reader");
  const readerOnly = args.includes("--reader-only");
  const report = await runDemoFixtureBaseline({
    baseUrl,
    strict,
    withReader,
    readerOnly,
    readerBaseUrl,
    readerDistDir,
  });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) {
    process.exitCode = 1;
  }
}
