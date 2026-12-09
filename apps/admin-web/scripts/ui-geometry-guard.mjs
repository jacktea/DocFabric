import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ADMIN_DIST = resolve(scriptDir, "../dist");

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
export async function measureAdminPageGeometry(page, routeLabel) {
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
      scrollWidth: docEl.scrollWidth,
      clientWidth: docEl.clientWidth,
    };
  });

  return {
    route: routeLabel,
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

function startStaticServer(distDir) {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || "/").split("?")[0];
      const safePath = normalize(reqPath).replace(/^(\.\.[/\\])+/, "");
      let filePath = join(distDir, safePath === "/" ? "index.html" : safePath);
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(distDir, "index.html");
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

async function runDemoFixtureBaseline({ baseUrl, strict }) {
  const { chromium } = await import("playwright");
  let staticHandle = null;
  let activeBaseUrl = baseUrl;
  if (!activeBaseUrl) {
    if (!existsSync(join(DEFAULT_ADMIN_DIST, "index.html"))) {
      throw new Error(
        `Built admin-web dist not found at ${DEFAULT_ADMIN_DIST}; run pnpm --filter @docfabric/admin-web build first.`,
      );
    }
    staticHandle = await startStaticServer(DEFAULT_ADMIN_DIST);
    activeBaseUrl = staticHandle.baseUrl;
  }

  const demoRoutes = [
    "#/project/airplm/documents?demo=fixture",
    "#/project/airplm/faq?demo=fixture",
    "#/project/airplm/snippets?demo=fixture",
    "#/project/airplm/members?demo=fixture",
    "#/project/airplm/settings?demo=fixture",
  ];

  const browser = await chromium.launch();
  const pageErrors = [];
  const snapshots = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });

    for (const hash of demoRoutes) {
      const page = await context.newPage();
      page.on("pageerror", (err) => {
        pageErrors.push(`${hash}: ${err.message}`);
      });
      await page.goto(`${activeBaseUrl}/${hash}`, { waitUntil: "networkidle" });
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
      const snap = await measureAdminPageGeometry(page, hash);
      snapshots.push(snap);
      await page.close();
    }

    await context.close();
  } finally {
    await browser.close();
    if (staticHandle) {
      await new Promise((done) => staticHandle.server.close(done));
    }
  }

  const evaluation = evaluateAdminGeometryBaseline(snapshots, {
    maxH1LeftSpread: strict ? 2 : 9999,
    maxH1TopSpread: strict ? 2 : 9999,
    maxButtonHeightSpread: strict ? 0 : 9999,
  });

  const report = {
    mode: strict ? "strict" : "baseline",
    pageErrors,
    snapshots,
    evaluation,
  };

  console.log(JSON.stringify(report, null, 2));

  if (pageErrors.length > 0) {
    process.exitCode = 1;
  } else if (!evaluation.ok) {
    process.exitCode = 1;
  }
}

const isCli =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  const args = process.argv.slice(2);
  const urlIdx = args.indexOf("--url");
  const baseUrl = urlIdx >= 0 ? args[urlIdx + 1] : undefined;
  const strict = args.includes("--strict");
  await runDemoFixtureBaseline({ baseUrl, strict });
}
