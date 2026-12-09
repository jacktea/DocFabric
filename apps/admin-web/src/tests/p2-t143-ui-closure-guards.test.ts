import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LEGACY_ADMIN_TRANSITION_ALL_ALLOWLIST,
  LEGACY_CONSOLE_CLASS_ALLOWLIST,
  LEGACY_LIST_PAGE_SLOT_ALLOWLIST,
  LEGACY_SECTION_NESTED_CARD_ALLOWLIST,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import {
  evaluateAdminGeometryBaseline,
  evaluateReaderGeometryBaseline,
  runDemoFixtureBaseline,
} from "../../scripts/ui-geometry-guard.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");

test("P2-T143: all ui-hygiene-guard allowlists are zeroed and repo passes with zero violations", () => {
  assert.equal(LEGACY_LIST_PAGE_SLOT_ALLOWLIST.size, 0);
  assert.equal(LEGACY_ADMIN_TRANSITION_ALL_ALLOWLIST.size, 0);
  assert.equal(LEGACY_CONSOLE_CLASS_ALLOWLIST.size, 0);
  assert.equal(LEGACY_SECTION_NESTED_CARD_ALLOWLIST.size, 0);

  const report = scanUiHygiene({ repoRoot });
  assert.equal(
    report.ok,
    true,
    `Unexpected hygiene violations: ${JSON.stringify(report.violations)}`,
  );
  assert.equal(report.baseline.uiPackageTransitionAllCount, 0);
  assert.equal(report.baseline.uiReducedMotionPresent, true);
  assert.equal(report.baseline.readerReducedMotionPresent, true);
  assert.equal(report.baseline.readerHomePublicationLeakFiles.length, 0);
  assert.equal(report.baseline.adminTransitionAllFiles.length, 0);
  assert.equal(report.baseline.adminListPageLegacySlotFiles.length, 0);
  assert.equal(report.baseline.adminConsoleLegacyClassFiles.length, 0);
  assert.equal(report.baseline.adminSectionNestedCardFiles.length, 0);
});

test("P2-T143: retired transitional components, ListPage deprecated props, and .console-* CSS are completely removed", () => {
  assert.equal(
    fs.existsSync(
      path.join(adminRoot, "src/components/documents/DocumentSummaryStrip.tsx"),
    ),
    false,
  );
  assert.equal(
    fs.existsSync(
      path.join(adminRoot, "src/components/documents/DocumentSavedViews.tsx"),
    ),
    false,
  );

  const pageHeaderSrc = fs.readFileSync(
    path.join(adminRoot, "src/components/patterns/PageHeader.tsx"),
    "utf8",
  );
  assert.doesNotMatch(pageHeaderSrc, /\bsummary\?:\s*React\.ReactNode\b/);
  assert.doesNotMatch(pageHeaderSrc, /\btoolbar\?:\s*React\.ReactNode\b/);
  assert.doesNotMatch(pageHeaderSrc, /@deprecated/);

  const indexCss = fs.readFileSync(
    path.join(adminRoot, "src/index.css"),
    "utf8",
  );
  assert.doesNotMatch(indexCss, /\.console-panel\b/);
  assert.doesNotMatch(indexCss, /\.console-page-title\b/);

  const showcaseSrc = fs.readFileSync(
    path.join(adminRoot, "src/components/dev/ShowcasePatternsSection.tsx"),
    "utf8",
  );
  assert.match(showcaseSrc, /summaryBar=\{\{/);
  assert.match(showcaseSrc, /filterToolbar=\{\{/);
  assert.doesNotMatch(showcaseSrc, /\btoolbar=\{\s*<FilterToolbar/);

  const aiUsageSrc = fs.readFileSync(
    path.join(adminRoot, "src/components/ai/AiUsageSummaryCard.tsx"),
    "utf8",
  );
  assert.doesNotMatch(aiUsageSrc, /<Card\b/);
});

test("P2-T143: relative geometry guard enforces admin + reader invariants (unit + Chromium dist when present)", async () => {
  const adminEval = evaluateAdminGeometryBaseline(
    [
      {
        route: "#/project/airplm/spaces?demo=fixture",
        h1Left: 264,
        mainContentLeft: 240,
        h1Top: 80,
        topBarBottom: 56,
        headerButtonHeights: [32],
        summaryBarHeight: 38,
        filterToolbarHeight: 54,
        firstDataSurfaceTop: 224,
        includeInDataSurfaceSpread: true,
        scrollWidth: 1440,
        clientWidth: 1440,
      },
      {
        route: "#/project/airplm/sites?demo=fixture",
        h1Left: 264,
        mainContentLeft: 240,
        h1Top: 80,
        topBarBottom: 56,
        headerButtonHeights: [32],
        summaryBarHeight: 38,
        filterToolbarHeight: 54,
        firstDataSurfaceTop: 240,
        includeInDataSurfaceSpread: true,
        scrollWidth: 1440,
        clientWidth: 1440,
      },
    ],
    { expectedButtonHeight: 32 },
  );
  assert.equal(adminEval.ok, true);

  const readerEval = evaluateReaderGeometryBaseline([
    {
      route: "/en/v1/guide/",
      containerLeft: 296,
      containerWidth: 848,
      bodyWidth: 758,
      h1Count: 1,
      requireSingleH1: true,
      scrollWidth: 1440,
      clientWidth: 1440,
    },
    {
      route: "/search/",
      containerLeft: 296,
      containerWidth: 848,
      bodyWidth: 758,
      h1Count: 1,
      requireSingleH1: true,
      scrollWidth: 1440,
      clientWidth: 1440,
    },
  ]);
  assert.equal(readerEval.ok, true);

  const distIndex = path.join(adminRoot, "dist/index.html");
  if (
    process.env.DOCFABRIC_RUN_BROWSER_GUARDS === "1" &&
    fs.existsSync(distIndex)
  ) {
    const report = await runDemoFixtureBaseline({
      strict: true,
      withReader: false,
    });
    assert.equal(report.ok, true, JSON.stringify(report));
  }
});
