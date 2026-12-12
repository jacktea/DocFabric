import test, { after, before } from "node:test";
import { loadDemoServices } from "../services/demoServices.ts";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import type * as SpaceListModule from "../components/spaces/SpaceListView.tsx";
import type * as SnippetMgmtModule from "../components/snippets/SnippetManagementView.tsx";
import type * as ApiMgmtModule from "../components/api/ApiDefinitionManagementView.tsx";
import type * as MembersModule from "../components/members/MembersPermissionsView.tsx";
import type * as SearchModule from "../components/search/ProjectSearchView.tsx";
import type * as SettingsModule from "../components/settings/ProjectSettingsView.tsx";
import type * as OverviewModule from "../components/overview/ProjectOverviewView.tsx";
import type * as GovernanceModule from "../components/governance/GovernanceDashboardView.tsx";
import type * as AnalyticsModule from "../components/analytics/AnalyticsDashboardView.tsx";
import type * as AssetMgmtModule from "../components/assets/AssetManagementView.tsx";
import {
  analyzeSourceHygiene,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import type { Project } from "../types.ts";

await loadDemoServices();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");

function readRepoFile(relPath: string): string {
  return documentEditorSource(path.join(repoRoot, relPath));
}

const DEMO_PROJECT: Project = {
  id: "project-airplm",
  orgId: "org-demo",
  code: "AP",
  name: "AirPLM",
  description: "AirPLM 产品文档",
  team: "产品研发部",
  contentCount: 8,
  sitesCount: 2,
  sites: [],
  risksCount: 0,
  membersCount: 5,
  lastVisited: "刚刚",
  lastUpdated: "今天",
  defaultLocale: "zh-CN",
  status: "active",
  role: "administrator",
};

let viteServer: ViteDevServer | null = null;
let spaceListMod: typeof SpaceListModule;
let snippetMgmtMod: typeof SnippetMgmtModule;
let apiMgmtMod: typeof ApiMgmtModule;
let membersMod: typeof MembersModule;
let searchMod: typeof SearchModule;
let settingsMod: typeof SettingsModule;
let overviewMod: typeof OverviewModule;
let governanceMod: typeof GovernanceModule;
let analyticsMod: typeof AnalyticsModule;
let assetMgmtMod: typeof AssetMgmtModule;

before(async () => {
  viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  await (
    await viteServer.ssrLoadModule("/src/services/demoServices.ts")
  ).loadDemoServices();
  spaceListMod = (await viteServer.ssrLoadModule(
    "/src/components/spaces/SpaceListView.tsx",
  )) as typeof SpaceListModule;
  snippetMgmtMod = (await viteServer.ssrLoadModule(
    "/src/components/snippets/SnippetManagementView.tsx",
  )) as typeof SnippetMgmtModule;
  apiMgmtMod = (await viteServer.ssrLoadModule(
    "/src/components/api/ApiDefinitionManagementView.tsx",
  )) as typeof ApiMgmtModule;
  membersMod = (await viteServer.ssrLoadModule(
    "/src/components/members/MembersPermissionsView.tsx",
  )) as typeof MembersModule;
  searchMod = (await viteServer.ssrLoadModule(
    "/src/components/search/ProjectSearchView.tsx",
  )) as typeof SearchModule;
  settingsMod = (await viteServer.ssrLoadModule(
    "/src/components/settings/ProjectSettingsView.tsx",
  )) as typeof SettingsModule;
  overviewMod = (await viteServer.ssrLoadModule(
    "/src/components/overview/ProjectOverviewView.tsx",
  )) as typeof OverviewModule;
  governanceMod = (await viteServer.ssrLoadModule(
    "/src/components/governance/GovernanceDashboardView.tsx",
  )) as typeof GovernanceModule;
  analyticsMod = (await viteServer.ssrLoadModule(
    "/src/components/analytics/AnalyticsDashboardView.tsx",
  )) as typeof AnalyticsModule;
  assetMgmtMod = (await viteServer.ssrLoadModule(
    "/src/components/assets/AssetManagementView.tsx",
  )) as typeof AssetMgmtModule;
});

after(async () => {
  await viteServer?.close();
});

test("P2-T141 hygiene guard: shrinks ListPage, transition-all, and .console-* allowlists cleanly", () => {
  const migratedListFiles = [
    "apps/admin-web/src/components/spaces/SpaceListView.tsx",
    "apps/admin-web/src/components/snippets/SnippetManagementView.tsx",
    "apps/admin-web/src/components/api/ApiDefinitionManagementView.tsx",
    "apps/admin-web/src/components/members/MembersPermissionsView.tsx",
    "apps/admin-web/src/components/search/ProjectSearchView.tsx",
  ];
  const cleanedConsoleFiles = [
    "apps/admin-web/src/components/analytics/AnalyticsDashboardView.tsx",
    "apps/admin-web/src/components/analytics/AnalyticsTrend.tsx",
    "apps/admin-web/src/components/assets/AssetManagementView.tsx",
    "apps/admin-web/src/components/governance/GovernanceDashboardView.tsx",
    "apps/admin-web/src/components/overview/ProjectOverviewView.tsx",
    "apps/admin-web/src/components/settings/ProjectSettingsView.tsx",
    "apps/admin-web/src/components/spaces/SpaceListView.tsx",
  ];

  for (const relPath of [...migratedListFiles, ...cleanedConsoleFiles]) {
    const analysis = analyzeSourceHygiene(relPath, readRepoFile(relPath));
    assert.deepEqual(
      analysis.listPageLegacySlots,
      [],
      `${relPath} must not use legacy ListPage summary/toolbar`,
    );
    assert.deepEqual(
      analysis.consoleLegacyClassLines,
      [],
      `${relPath} must not use .console-panel or .console-page-title`,
    );
  }

  const spaceAnalysis = analyzeSourceHygiene(
    "apps/admin-web/src/components/spaces/SpaceListView.tsx",
    readRepoFile("apps/admin-web/src/components/spaces/SpaceListView.tsx"),
  );
  assert.deepEqual(spaceAnalysis.transitionAllLines, []);

  const report = scanUiHygiene({ repoRoot });
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  assert.ok(report.baseline.adminListPageLegacySlotFiles.length <= 2);
  assert.ok(report.baseline.adminTransitionAllFiles.length <= 3);
  assert.ok(report.baseline.adminConsoleLegacyClassFiles.length <= 1);
});

test("P2-T141 project list views: migrate to strongly-typed ListPage slots and 32px header actions", () => {
  const spaceHtml = renderToStaticMarkup(
    React.createElement(spaceListMod.SpaceListView, {
      currentProject: DEMO_PROJECT,
      demo: true,
      onSelectSpace: () => {},
    }),
  );
  assert.match(spaceHtml, /<h1[^>]*>知识空间<\/h1>/);
  assert.match(spaceHtml, /data-summary-bar=""/);
  assert.match(spaceHtml, /data-filter-toolbar=""/);
  assert.match(spaceHtml, /data-testid="spaces-view-grid-btn"/);
  assert.match(spaceHtml, /data-testid="spaces-view-list-btn"/);

  const snippetHtml = renderToStaticMarkup(
    React.createElement(snippetMgmtMod.SnippetManagementView, {
      currentProject: DEMO_PROJECT,
      demo: true,
    }),
  );
  assert.match(snippetHtml, /<h1[^>]*>复用内容<\/h1>/);
  assert.match(snippetHtml, /data-view-tabs=""/);
  assert.match(snippetHtml, /data-filter-toolbar=""/);
  const snippetSrc = readRepoFile(
    "apps/admin-web/src/components/snippets/SnippetManagementView.tsx",
  );
  assert.match(snippetSrc, /summaryBar=\{/);
  assert.match(snippetSrc, /viewTabs=\{/);
  assert.match(snippetSrc, /filterToolbar=\{/);
  assert.match(snippetSrc, /size="sm"/);

  const apiSrc = readRepoFile(
    "apps/admin-web/src/components/api/ApiDefinitionManagementView.tsx",
  );
  assert.match(apiSrc, /summaryBar=\{/);
  assert.match(apiSrc, /viewTabs=\{/);
  assert.match(apiSrc, /filterToolbar=\{/);
  assert.match(apiSrc, /testId:\s*"api-tab-list"/);
  assert.match(apiSrc, /size="sm"[\s\S]*?新建 API 定义/);
  const apiHtml = renderToStaticMarkup(
    React.createElement(apiMgmtMod.ApiDefinitionManagementView, {
      currentProject: DEMO_PROJECT,
      demo: true,
      onOpenDefinition: () => {},
    }),
  );
  assert.match(apiHtml, /正在加载 API 定义|API 定义/);

  const membersSrc = readRepoFile(
    "apps/admin-web/src/components/members/MembersPermissionsView.tsx",
  );
  assert.match(membersSrc, /viewTabs=\{/);
  assert.match(membersSrc, /filterToolbar=\{/);
  assert.match(membersSrc, /variant="flush"/);
  assert.doesNotMatch(membersSrc, /currentProject\.code/);

  const membersHtml = renderToStaticMarkup(
    React.createElement(membersMod.MembersPermissionsView, {
      currentProject: DEMO_PROJECT,
      demo: true,
    }),
  );
  assert.match(membersHtml, /正在加载项目成员与权限/);

  const searchHtml = renderToStaticMarkup(
    React.createElement(searchMod.ProjectSearchView, {
      currentProject: DEMO_PROJECT,
      demo: true,
      focusRequest: 0,
    }),
  );
  assert.match(searchHtml, /<h1[^>]*>项目全局搜索<\/h1>/);
  assert.match(searchHtml, /data-view-tabs=""/);
  assert.match(searchHtml, /data-filter-toolbar=""/);
  assert.match(searchHtml, /type="submit"[^>]*>搜索<\/button>/);
});

test("P2-T141 ProjectSettingsView: splits into basic/AI tabs, uses bottom FormActions + Dirty Guard, and removes header save and 11px hints", () => {
  const settingsSrc = readRepoFile(
    "apps/admin-web/src/components/settings/ProjectSettingsView.tsx",
  );
  assert.match(settingsSrc, /TabsTrigger value="basic"/);
  assert.match(settingsSrc, /TabsTrigger value="ai"/);
  assert.match(settingsSrc, /基本设置/);
  assert.match(settingsSrc, /AI 能力/);
  assert.match(settingsSrc, /<FormActions/);
  assert.match(settingsSrc, /registerLeave/);
  assert.match(settingsSrc, /beforeunload/);
  assert.match(settingsSrc, /projectEtag/);
  assert.doesNotMatch(settingsSrc, /text-\[11px\]/);
  assert.doesNotMatch(settingsSrc, /currentProject\.code/);

  // Header must not carry save/cancel actions anymore.
  const headerBlock = settingsSrc.slice(
    settingsSrc.indexOf("header={{"),
    settingsSrc.indexOf("banners={"),
  );
  assert.doesNotMatch(headerBlock, /actions:/);
  assert.doesNotMatch(headerBlock, /保存更改/);

  const aiSrc = readRepoFile(
    "apps/admin-web/src/components/settings/ProjectAiSettingsSection.tsx",
  );
  assert.match(aiSrc, /onDirtyChange/);
  assert.match(aiSrc, /basis\.etag/);
  assert.match(aiSrc, /<FormActions/);

  const settingsHtml = renderToStaticMarkup(
    React.createElement(settingsMod.ProjectSettingsView, {
      currentProject: DEMO_PROJECT,
      demo: true,
    }),
  );
  assert.match(settingsHtml, /正在加载项目设置|项目设置/);
});

test("P2-T141 Dashboard views: ProjectOverviewView uses AsyncState inline dashed, GovernanceDashboardView moves back into PageHeader.actions, AnalyticsDashboardView uses Section + FilterToolbar", () => {
  const overviewSrc = readRepoFile(
    "apps/admin-web/src/components/overview/ProjectOverviewView.tsx",
  );
  assert.match(
    overviewSrc,
    /<AsyncState[\s\S]*?variant="inline"[\s\S]*?surface="dashed"/,
  );
  assert.doesNotMatch(overviewSrc, /currentProject\.code/);

  const onboardingSrc = readRepoFile(
    "apps/admin-web/src/components/onboarding/OnboardingPanel.tsx",
  );
  assert.doesNotMatch(onboardingSrc, /text-\[11px\]/);
  assert.doesNotMatch(
    onboardingSrc,
    /<div className="space-y-1">\s*<p[^>]*>初次使用示例<\/p>\s*<PageHeader/,
  );

  const govSrc = readRepoFile(
    "apps/admin-web/src/components/governance/GovernanceDashboardView.tsx",
  );
  const govBeforeHeader = govSrc.slice(
    govSrc.indexOf("return (\n    <PageShell"),
    govSrc.indexOf("<PageHeader"),
  );
  assert.doesNotMatch(govBeforeHeader, /<nav/);
  assert.match(govSrc, /返回项目总览/);
  assert.doesNotMatch(govSrc, /text-\[11px\]/);

  const analyticsSrc = readRepoFile(
    "apps/admin-web/src/components/analytics/AnalyticsDashboardView.tsx",
  );
  assert.match(analyticsSrc, /<FilterToolbar/);
  assert.match(analyticsSrc, /<Section[\s\S]*?title="热门访问内容"/);
  assert.match(analyticsSrc, /<Section[\s\S]*?title="未命中检索"/);

  const trendSrc = readRepoFile(
    "apps/admin-web/src/components/analytics/AnalyticsTrend.tsx",
  );
  assert.match(trendSrc, /<Section[\s\S]*?title="访问与检索趋势"/);

  const originalStorage = (globalThis as { localStorage?: Storage })
    .localStorage;
  (globalThis as { localStorage?: Storage }).localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
    key: () => null,
    length: 0,
  };
  try {
    const overviewHtml = renderToStaticMarkup(
      React.createElement(overviewMod.ProjectOverviewView, {
        currentProject: DEMO_PROJECT,
        demo: true,
      }),
    );
    assert.match(overviewHtml, /正在加载项目总览/);
  } finally {
    if (originalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = originalStorage;
    }
  }

  const govHtml = renderToStaticMarkup(
    React.createElement(governanceMod.GovernanceDashboardView, {
      currentProject: DEMO_PROJECT,
      demo: true,
    }),
  );
  assert.match(govHtml, /正在加载内容治理/);

  const analyticsHtml = renderToStaticMarkup(
    React.createElement(analyticsMod.AnalyticsDashboardView, {
      projectId: DEMO_PROJECT.id,
      demo: true,
    }),
  );
  assert.match(analyticsHtml, /<h1[^>]*>访问分析<\/h1>/);
});

test("P2-T141 AssetManagementView: compact full-width PageHeader, lower w-52 folder bar, right-canvas FilterToolbar, and list-only citation note", () => {
  const assetSrc = readRepoFile(
    "apps/admin-web/src/components/assets/AssetManagementView.tsx",
  );
  assert.doesNotMatch(assetSrc, /console-page-title/);
  assert.match(assetSrc, /<PageHeader[\s\S]*?title="素材库"/);
  assert.match(assetSrc, /data-testid="asset-citations-contract-banner"/);
  assert.match(assetSrc, /<FilterToolbar/);

  // PageHeader must appear before the w-52 folder sidebar, and FilterToolbar lives inside the right canvas after the sidebar.
  const pageHeaderIdx = assetSrc.indexOf(
    '<PageHeader\n              title="素材库"',
  );
  const folderAsideIdx = assetSrc.indexOf('data-testid="asset-folder-sidebar"');
  const filterToolbarIdx = assetSrc.indexOf("<FilterToolbar");
  assert.ok(pageHeaderIdx > 0 && folderAsideIdx > pageHeaderIdx);
  assert.ok(filterToolbarIdx > folderAsideIdx);

  // Per-row table citation cell no longer repeats "引用信息未开放".
  const tableBodyStart = assetSrc.indexOf("<tbody");
  const tableBodyEnd = assetSrc.indexOf("</tbody>");
  assert.ok(tableBodyStart > 0 && tableBodyEnd > tableBodyStart);
  const tableBody = assetSrc.slice(tableBodyStart, tableBodyEnd);
  assert.doesNotMatch(tableBody, /引用信息未开放/);
  assert.match(tableBody, /!capabilities\.citations\s*\?\s*"—"/);

  const assetHtml = renderToStaticMarkup(
    React.createElement(assetMgmtMod.AssetManagementView, {
      currentProject: DEMO_PROJECT,
      demo: true,
    }),
  );
  assert.match(assetHtml, /<h1[^>]*>素材库<\/h1>/);
  assert.match(assetHtml, /data-filter-toolbar=""/);
  assert.match(assetHtml, /data-testid="asset-folder-sidebar"/);

  // Default grid view stays clean without the list-only citation banner.
  const contractAssetHtml = renderToStaticMarkup(
    React.createElement(assetMgmtMod.AssetManagementView, {
      currentProject: DEMO_PROJECT,
      demo: false,
    }),
  );
  assert.doesNotMatch(
    contractAssetHtml,
    /data-testid="asset-citations-contract-banner"/,
  );
});
