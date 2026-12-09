import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import type * as PatternsNamespace from "../components/patterns/index.ts";
import {
  analyzeSourceHygiene,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import {
  computeAxisSpread,
  evaluateAdminGeometryBaseline,
  evaluateReaderGeometryBaseline,
} from "../../scripts/ui-geometry-guard.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");

let viteServer: ViteDevServer | null = null;
let patterns: typeof PatternsNamespace;

before(async () => {
  viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  patterns = (await viteServer.ssrLoadModule(
    "/src/components/patterns/index.ts",
  )) as typeof PatternsNamespace;
});

after(async () => {
  await viteServer?.close();
});

test("P2-T138 SummaryBar: renders horizontal tabular-nums counts, optional dots, null placeholder, and trailing hint", () => {
  const { SummaryBar } = patterns;
  const emptyMarkup = renderToStaticMarkup(
    React.createElement(SummaryBar, { items: [] }),
  );
  assert.equal(emptyMarkup, "");

  const markup = renderToStaticMarkup(
    React.createElement(SummaryBar, {
      "data-testid": "doc-summary-bar",
      ariaLabel: "文档编校统计",
      hint: "文档状态反映编校阶段",
      items: [
        { id: "total", label: "全部", value: 12, emphasis: true },
        { id: "draft", label: "草稿", value: 5, tone: "warning" },
        { id: "unknown", label: "待同步", value: null, tone: "neutral" },
      ],
    }),
  );

  assert.match(markup, /data-summary-bar=""/);
  assert.match(markup, /data-testid="doc-summary-bar"/);
  assert.match(markup, /aria-label="文档编校统计"/);
  assert.match(markup, /tabular-nums/);
  assert.match(markup, /bg-warning/);
  assert.match(markup, /12/);
  assert.match(markup, /—/);
  assert.match(markup, /文档状态反映编校阶段/);
  assert.doesNotMatch(markup, /text-\[10px\]|text-\[11px\]/);
});

test("P2-T138 ViewTabs: renders 13px segmented controls with aria-pressed, counts, and disabled labels", () => {
  const { ViewTabs } = patterns;
  const markup = renderToStaticMarkup(
    React.createElement(ViewTabs<"all" | "trash" | "stale">, {
      ariaLabel: "视图切换",
      activeView: "all",
      onChange: () => {},
      "data-testid": "doc-view-tabs",
      items: [
        { id: "all", label: "全部文档", count: 18, testId: "view-all" },
        { id: "trash", label: "回收站", count: 3, testId: "view-trash" },
        {
          id: "stale",
          label: "长期草稿",
          count: null,
          disabled: true,
          disabledReason: "暂不可用",
          disabledLabel: "未开放",
        },
      ],
    }),
  );

  assert.match(markup, /data-view-tabs=""/);
  assert.match(markup, /role="group"/);
  assert.match(markup, /text-\[13px\]/);
  assert.match(markup, /aria-pressed="true"/);
  assert.match(markup, /aria-pressed="false"/);
  assert.match(markup, /18/);
  assert.match(markup, /未开放/);
  assert.match(markup, /disabled=""/);
  assert.doesNotMatch(markup, /aria-controls=/);
});

test("P2-T138 ContextBanner: renders semantic banner outside tables/cards with optional icon and actions", () => {
  const { ContextBanner } = patterns;
  const warningMarkup = renderToStaticMarkup(
    React.createElement(ContextBanner, {
      tone: "warning",
      title: "空间已归档",
      description: "当前内容处于只读冻结状态。",
      "data-testid": "archived-banner",
      actions: React.createElement("span", null, "只读"),
    }),
  );

  assert.match(warningMarkup, /data-context-banner=""/);
  assert.match(warningMarkup, /data-tone="warning"/);
  assert.match(warningMarkup, /role="alert"/);
  assert.match(warningMarkup, /bg-warning-surface/);
  assert.match(warningMarkup, /空间已归档/);
  assert.match(warningMarkup, /只读/);

  const noIconMarkup = renderToStaticMarkup(
    React.createElement(ContextBanner, {
      tone: "info",
      icon: null,
      title: "后台任务进行中",
    }),
  );
  assert.match(noIconMarkup, /role="status"/);
  assert.doesNotMatch(noIconMarkup, /<svg\b/);
});

test("P2-T138 AsyncState(inline): supports plain & dashed inline empty, loading, and error states", () => {
  const { AsyncState } = patterns;
  const dashedEmpty = renderToStaticMarkup(
    React.createElement(AsyncState, {
      state: "empty",
      variant: "inline",
      surface: "dashed",
      title: "暂无发布站点",
      description: "创建站点后即可绑定知识空间并发布。",
    }),
  );
  assert.match(dashedEmpty, /data-async-variant="inline"/);
  assert.match(dashedEmpty, /data-async-surface="dashed"/);
  assert.match(dashedEmpty, /border-dashed/);
  assert.match(dashedEmpty, /暂无发布站点/);

  const plainLoading = renderToStaticMarkup(
    React.createElement(AsyncState, {
      state: "loading",
      variant: "inline",
      surface: "plain",
      loadingLabel: "正在检索…",
    }),
  );
  assert.match(plainLoading, /data-async-variant="inline"/);
  assert.match(plainLoading, /data-async-surface="plain"/);
  assert.doesNotMatch(plainLoading, /border-dashed/);
  assert.match(plainLoading, /正在检索…/);
});

test("P2-T138 CopyableId: supports truncate={false} full URL wrapping and iconOnly compact trigger mode", () => {
  const { CopyableId } = patterns;
  const longUrl =
    "https://docs.example.com/sites/airplm-help-center/v3/guides/getting-started";
  const fullUrlMarkup = renderToStaticMarkup(
    React.createElement(CopyableId, {
      value: longUrl,
      label: "站点地址",
      truncate: false,
      testId: "copy-full-url",
    }),
  );
  assert.match(fullUrlMarkup, /data-copyable-id-mode="badge"/);
  assert.match(fullUrlMarkup, /break-all/);
  assert.ok(fullUrlMarkup.includes(longUrl));

  const iconOnlyMarkup = renderToStaticMarkup(
    React.createElement(CopyableId, {
      value: "org_1234567890abcdef",
      label: "组织 ID",
      iconOnly: true,
      testId: "copy-icon-only",
    }),
  );
  assert.match(iconOnlyMarkup, /data-copyable-id-mode="icon-only"/);
  assert.doesNotMatch(iconOnlyMarkup, /<code\b/);
  assert.match(iconOnlyMarkup, /aria-label="复制 组织 ID"/);
  assert.match(iconOnlyMarkup, /role="status"/);
});

test("P2-T138 ListPage: supports strongly-typed P2-E30 slots while preserving deprecated summary/toolbar compatibility", () => {
  const { ListPage } = patterns;
  const typedMarkup = renderToStaticMarkup(
    React.createElement(ListPage, {
      as: "div",
      header: { title: "全部文档" },
      contextBanner: {
        tone: "info",
        title: "AI 同步任务完成",
      },
      summaryBar: {
        items: [{ id: "all", label: "全部", value: 42, emphasis: true }],
      },
      viewTabs: {
        ariaLabel: "文档视图",
        activeView: "all",
        onChange: () => {},
        items: [{ id: "all", label: "全部", count: 42 }],
      },
      filterToolbar: {
        searchValue: "",
        onSearchChange: () => {},
        searchPlaceholder: "过滤文档",
      },
      children: React.createElement("div", null, "表格内容"),
    }),
  );

  const bannerIdx = typedMarkup.indexOf("data-context-banner");
  const summaryIdx = typedMarkup.indexOf("data-summary-bar");
  const tabsIdx = typedMarkup.indexOf("data-view-tabs");
  const toolbarIdx = typedMarkup.indexOf("data-filter-toolbar");
  assert.ok(bannerIdx > 0);
  assert.ok(summaryIdx > bannerIdx);
  assert.ok(tabsIdx > summaryIdx);
  assert.ok(toolbarIdx > tabsIdx);

  const legacyMarkup = renderToStaticMarkup(
    React.createElement(ListPage, {
      as: "div",
      header: { title: "过渡页" },
      summary: React.createElement("div", null, "旧摘要插槽"),
      toolbar: React.createElement("div", null, "旧工具栏插槽"),
      children: React.createElement("div", null, "列表体"),
    }),
  );
  assert.match(legacyMarkup, /旧摘要插槽/);
  assert.match(legacyMarkup, /旧工具栏插槽/);

  const pageHeaderSrc = fs.readFileSync(
    path.join(adminRoot, "src/components/patterns/PageHeader.tsx"),
    "utf8",
  );
  assert.match(pageHeaderSrc, /@deprecated[\s\S]*?summary\?: React\.ReactNode/);
  assert.match(pageHeaderSrc, /@deprecated[\s\S]*?toolbar\?: React\.ReactNode/);
});

test("P2-T138 static hygiene guard: passes on current repo baseline and catches injected regressions", () => {
  const repoReport = scanUiHygiene({ repoRoot });
  assert.equal(
    repoReport.ok,
    true,
    `Unexpected hygiene violations: ${JSON.stringify(repoReport.violations)}`,
  );
  assert.equal(repoReport.baseline.uiPackageTransitionAllCount, 0);
  assert.equal(repoReport.baseline.uiReducedMotionPresent, true);

  const badTsx = `
    export function Demo() {
      return (
        <ListPage header={{ title: "X" }} summary={<div />} toolbar={<div />}>
          <Section title="S">
            <Card className="transition-all console-panel">nested</Card>
          </Section>
        </ListPage>
      );
    }
  `;
  const analysis = analyzeSourceHygiene(
    "apps/admin-web/src/components/demo/Bad.tsx",
    badTsx,
  );
  assert.deepEqual(
    analysis.listPageLegacySlots.map((item) => item.prop),
    ["summary", "toolbar"],
  );
  assert.equal(analysis.sectionNestedCards.length, 1);
  assert.equal(analysis.transitionAllLines.length, 1);
  assert.equal(analysis.consoleLegacyClassLines.length, 1);

  const paginationSummaryTsx = `
    export function OkPagination() {
      return <PaginationBar summary="第 1 页" />;
    }
  `;
  const paginationAnalysis = analyzeSourceHygiene(
    "apps/admin-web/src/components/demo/Ok.tsx",
    paginationSummaryTsx,
  );
  assert.equal(paginationAnalysis.listPageLegacySlots.length, 0);
});

test("P2-T138 relative geometry guard: evaluates alignment, equal button heights, overflow, and reader line width", () => {
  assert.deepEqual(computeAxisSpread([264, 265, 264]), {
    count: 3,
    min: 264,
    max: 265,
    spread: 1,
  });

  const cleanAdmin = evaluateAdminGeometryBaseline(
    [
      {
        route: "#/project/airplm/documents",
        h1Left: 264,
        mainContentLeft: 240,
        h1Top: 80,
        topBarBottom: 56,
        headerButtonHeights: [32, 32],
        summaryBarHeight: 38,
        filterToolbarHeight: 54,
        firstDataSurfaceTop: 240,
        includeInDataSurfaceSpread: true,
        scrollWidth: 1440,
        clientWidth: 1440,
      },
      {
        route: "#/project/airplm/sites",
        h1Left: 264,
        mainContentLeft: 240,
        h1Top: 81,
        topBarBottom: 56,
        headerButtonHeights: [32],
        summaryBarHeight: 38,
        filterToolbarHeight: 54,
        firstDataSurfaceTop: 252,
        includeInDataSurfaceSpread: true,
        scrollWidth: 1440,
        clientWidth: 1440,
      },
    ],
    { expectedButtonHeight: 32 },
  );
  assert.equal(cleanAdmin.ok, true);

  const badAdmin = evaluateAdminGeometryBaseline([
    {
      route: "#/bad-1",
      h1Left: 264,
      mainContentLeft: 240,
      h1Top: 80,
      topBarBottom: 56,
      headerButtonHeights: [36, 32],
      scrollWidth: 1480,
      clientWidth: 1440,
    },
    {
      route: "#/bad-2",
      h1Left: 280,
      mainContentLeft: 240,
      h1Top: 128,
      topBarBottom: 56,
      headerButtonHeights: [32],
      scrollWidth: 1440,
      clientWidth: 1440,
    },
  ]);
  assert.equal(badAdmin.ok, false);
  const rules = new Set(badAdmin.violations.map((v) => v.rule));
  assert.ok(rules.has("horizontal-overflow"));
  assert.ok(rules.has("header-button-height-mismatch"));
  assert.ok(rules.has("h1-left-relative-alignment"));
  assert.ok(rules.has("h1-top-relative-alignment"));

  const cleanReader = evaluateReaderGeometryBaseline([
    {
      route: "/docs/intro",
      containerLeft: 296,
      containerWidth: 848,
      bodyWidth: 760,
      h1Count: 1,
      scrollWidth: 1440,
      clientWidth: 1440,
    },
    {
      route: "/search",
      containerLeft: 298,
      containerWidth: 848,
      bodyWidth: 760,
      h1Count: 1,
      requireSingleH1: true,
      scrollWidth: 1440,
      clientWidth: 1440,
    },
  ]);
  assert.equal(cleanReader.ok, true);

  const badReader = evaluateReaderGeometryBaseline([
    {
      route: "/faq",
      containerLeft: 120,
      containerWidth: 1200,
      bodyWidth: 1094,
      h1Count: 1,
      scrollWidth: 1440,
      clientWidth: 1440,
    },
    {
      route: "/search",
      containerLeft: 296,
      containerWidth: 848,
      bodyWidth: 760,
      h1Count: 0,
      requireSingleH1: true,
      scrollWidth: 1440,
      clientWidth: 1440,
    },
  ]);
  assert.equal(badReader.ok, false);
  const readerRules = new Set(badReader.violations.map((v) => v.rule));
  assert.ok(readerRules.has("reader-body-width"));
  assert.ok(readerRules.has("reader-single-h1"));
  assert.ok(readerRules.has("reader-container-left-alignment"));
  assert.ok(readerRules.has("reader-container-width-alignment"));
});
