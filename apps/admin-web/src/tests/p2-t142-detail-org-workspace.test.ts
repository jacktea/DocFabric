import test, { after, before } from "node:test";
import { loadDemoServices } from "../services/demoServices.ts";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import type * as PageHeaderModule from "../components/patterns/PageHeader.tsx";
import type * as ProjectHubModule from "../components/hub/ProjectHub.tsx";
import type * as OrgSettingsModule from "../components/organizations/OrganizationSettings.tsx";
import type * as OrgMembersModule from "../components/organizations/OrganizationMembersView.tsx";
import type * as TeamsHubModule from "../components/teams/TeamsHub.tsx";
import type * as OrgRuntimesModule from "../components/organizations/OrganizationSiteRuntimesView.tsx";
import type * as IdentityModule from "../components/identity/IdentityIntegration.tsx";
import type * as ApiTokensModule from "../components/identity/ApiTokensView.tsx";
import type * as SitePublicationModule from "../components/sites/SitePublicationTab.tsx";
import {
  analyzeSourceHygiene,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import type { Organization, Project } from "../types.ts";
import type { Site } from "../services/siteService.ts";

await loadDemoServices();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");

function readRepoFile(relPath: string): string {
  return documentEditorSource(path.join(repoRoot, relPath));
}

const DEMO_ORG: Organization = {
  id: "org-1",
  name: "AirPLM",
  fullName: "AirPLM 演示组织",
  plan: "Enterprise",
  projectsCount: 2,
  membersCount: 8,
};

const DEMO_PROJECT: Project = {
  id: "project-airplm",
  orgId: "org-1",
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
let pageHeaderMod: typeof PageHeaderModule;
let projectHubMod: typeof ProjectHubModule;
let orgSettingsMod: typeof OrgSettingsModule;
let orgMembersMod: typeof OrgMembersModule;
let teamsHubMod: typeof TeamsHubModule;
let orgRuntimesMod: typeof OrgRuntimesModule;
let identityMod: typeof IdentityModule;
let apiTokensMod: typeof ApiTokensModule;
let sitePubMod: typeof SitePublicationModule;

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
  pageHeaderMod = (await viteServer.ssrLoadModule(
    "/src/components/patterns/PageHeader.tsx",
  )) as typeof PageHeaderModule;
  projectHubMod = (await viteServer.ssrLoadModule(
    "/src/components/hub/ProjectHub.tsx",
  )) as typeof ProjectHubModule;
  orgSettingsMod = (await viteServer.ssrLoadModule(
    "/src/components/organizations/OrganizationSettings.tsx",
  )) as typeof OrgSettingsModule;
  orgMembersMod = (await viteServer.ssrLoadModule(
    "/src/components/organizations/OrganizationMembersView.tsx",
  )) as typeof OrgMembersModule;
  teamsHubMod = (await viteServer.ssrLoadModule(
    "/src/components/teams/TeamsHub.tsx",
  )) as typeof TeamsHubModule;
  orgRuntimesMod = (await viteServer.ssrLoadModule(
    "/src/components/organizations/OrganizationSiteRuntimesView.tsx",
  )) as typeof OrgRuntimesModule;
  identityMod = (await viteServer.ssrLoadModule(
    "/src/components/identity/IdentityIntegration.tsx",
  )) as typeof IdentityModule;
  apiTokensMod = (await viteServer.ssrLoadModule(
    "/src/components/identity/ApiTokensView.tsx",
  )) as typeof ApiTokensModule;
  sitePubMod = (await viteServer.ssrLoadModule(
    "/src/components/sites/SitePublicationTab.tsx",
  )) as typeof SitePublicationModule;
});

after(async () => {
  await viteServer?.close();
});

test("P2-T142 hygiene guard: zeroes admin-web transition-all, .console-*, and legacy ListPage slots", () => {
  const report = scanUiHygiene({ repoRoot });
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  assert.equal(report.baseline.uiPackageTransitionAllCount, 0);
  assert.equal(report.baseline.uiReducedMotionPresent, true);
  assert.equal(report.baseline.adminTransitionAllFiles.length, 0);
  assert.equal(report.baseline.adminConsoleLegacyClassFiles.length, 0);
  assert.equal(report.baseline.adminListPageLegacySlotFiles.length, 0);

  for (const relPath of [
    "apps/admin-web/src/components/organizations/OrganizationSiteRuntimesView.tsx",
    "apps/admin-web/src/components/spaces/SpaceSettingsTab.tsx",
    "apps/admin-web/src/components/spaces/SpaceOverviewTab.tsx",
    "apps/admin-web/src/components/sites/SiteThemeTab.tsx",
    "apps/admin-web/src/components/assets/AssetPickerModal.tsx",
    "apps/admin-web/src/components/sites/SiteManagementView.tsx",
    "apps/admin-web/src/components/api/ApiDefinitionDetailView.tsx",
  ]) {
    const analysis = analyzeSourceHygiene(relPath, readRepoFile(relPath));
    assert.deepEqual(analysis.transitionAllLines, [], relPath);
    assert.deepEqual(analysis.consoleLegacyClassLines, [], relPath);
    assert.deepEqual(analysis.listPageLegacySlots, [], relPath);
    assert.deepEqual(analysis.sectionNestedCards, [], relPath);
  }
});

test("P2-T142 DetailHeader & DetailTabs: 13px tabs, default hideBreadcrumb=true, and 32px back button", () => {
  const { DetailHeader, DetailTabs } = pageHeaderMod;
  const headerHtml = renderToStaticMarkup(
    React.createElement(DetailHeader, {
      projectName: "AirPLM",
      parentLabel: "发布站点",
      currentLabel: "用户手册",
      onBack: () => {},
      backLabel: "返回列表",
      icon: "public",
      title: "用户手册",
    }),
  );
  assert.doesNotMatch(headerHtml, /面包屑导航/);
  assert.match(headerHtml, /返回列表/);

  const tabsHtml = renderToStaticMarkup(
    React.createElement(DetailTabs, {
      ariaLabel: "详情标签",
      activeTab: "overview",
      onChange: () => {},
      tabs: [
        { id: "overview", label: "概览" },
        { id: "revisions", label: "修订历史", count: 4 },
      ],
    }),
  );
  assert.match(tabsHtml, /text-\[13px\]/);
  assert.doesNotMatch(tabsHtml, /text-\[10px\]/);
  assert.match(tabsHtml, /4/);

  const pageHeaderSrc = readRepoFile(
    "apps/admin-web/src/components/patterns/PageHeader.tsx",
  );
  assert.match(pageHeaderSrc, /hideBreadcrumb = true/);
  assert.match(pageHeaderSrc, /size="sm"[\s\S]*?\{backLabel\}/);
});

test("P2-T142 Site & API details: stepper, disambiguated live header, isolated draft/AI settings tabs, and flattened detail cards", async () => {
  const siteMgmtSrc = readRepoFile(
    "apps/admin-web/src/components/sites/SiteManagementView.tsx",
  );
  assert.match(siteMgmtSrc, /当前线上版本：/);
  assert.doesNotMatch(siteMgmtSrc, /当前发布版本：/);
  assert.match(siteMgmtSrc, /data-testid="site-settings-tab-draft"/);
  assert.match(siteMgmtSrc, /data-testid="site-settings-tab-ai"/);
  assert.match(siteMgmtSrc, /onDirtyChange=\{setAiDirty\}/);

  const sitePubSrc = readRepoFile(
    "apps/admin-web/src/components/sites/SitePublicationTab.tsx",
  );
  assert.match(sitePubSrc, /data-testid="publication-flow-stepper"/);
  assert.match(sitePubSrc, /发布快照/);
  assert.match(sitePubSrc, /候选构建/);
  assert.match(sitePubSrc, /线上生效版本/);
  assert.match(sitePubSrc, /当前线上版本/);

  const sampleSite: Site = {
    siteId: "site-help",
    projectId: DEMO_PROJECT.id,
    ownerUserId: "user-admin",
    lifecycle: "active",
    servingState: "serving",
    currentPublicationId: "pub-39",
    currentSnapshotNo: 39,
    draft: {
      name: "用户手册",
      description: "",
      basePath: "/",
      canonicalUrl: "",
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN"],
      missingLocalePolicy: "hide",
      fallbackLocale: null,
      accessMode: "public",
      themePreset: "help-center",
      includeNonKdocFiles: true,
    },
    authorization: {
      principalId: "user-admin",
      organizationId: DEMO_ORG.id,
      projectId: DEMO_PROJECT.id,
      spaceId: "",
      role: "administrator",
    },
  };
  const pubHtml = renderToStaticMarkup(
    React.createElement(sitePubMod.SitePublicationTab, {
      site: { value: sampleSite, etag: '"site-1"' },
    }),
  );
  assert.match(pubHtml, /正在加载发布快照/);

  const apiDetailSrc = readRepoFile(
    "apps/admin-web/src/components/api/ApiDefinitionDetailView.tsx",
  );
  assert.match(apiDetailSrc, /hideBreadcrumb:\s*true/);
  assert.doesNotMatch(apiDetailSrc, /text-\[11px\]/);
});

test("P2-T142 all 7 organization-level pages: aligned 32px actions, AsyncState(inline), SummaryBar, FormActions, and no nested Card", () => {
  const hubSrc = readRepoFile(
    "apps/admin-web/src/components/hub/ProjectHub.tsx",
  );
  assert.match(hubSrc, /size="sm"[\s\S]*?新建项目/);
  assert.match(hubSrc, /variant="inline"[\s\S]*?surface="dashed"/);
  assert.doesNotMatch(hubSrc, /border-2 border-dashed/);

  const hubHtml = renderToStaticMarkup(
    React.createElement(projectHubMod.ProjectHub, {
      currentOrg: DEMO_ORG,
      projects: [DEMO_PROJECT],
      demo: true,
      onEnterProject: () => {},
    }),
  );
  assert.match(hubHtml, /<h1[^>]*>项目<\/h1>/);
  assert.match(hubHtml, /data-async-variant="inline"/);
  assert.match(hubHtml, /初始化新项目/);

  const runtimesSrc = readRepoFile(
    "apps/admin-web/src/components/organizations/OrganizationSiteRuntimesView.tsx",
  );
  assert.match(runtimesSrc, /summaryBar=\{\{/);
  assert.doesNotMatch(runtimesSrc, /\bsummary=\{/);
  assert.doesNotMatch(runtimesSrc, /<Card\b/);
  assert.match(runtimesSrc, /size="sm"[\s\S]*?刷新/);
  assert.match(runtimesSrc, /size="sm"[\s\S]*?新建运行时/);

  const runtimesHtml = renderToStaticMarkup(
    React.createElement(orgRuntimesMod.OrganizationSiteRuntimesView, {
      currentOrg: DEMO_ORG,
      canManage: true,
      href: (nav) => `#/org/${nav}`,
      demo: true,
    }),
  );
  assert.match(runtimesHtml, /<h1[^>]*>站点渲染器<\/h1>/);
  assert.match(runtimesHtml, /data-summary-bar=""/);

  const orgMembersSrc = readRepoFile(
    "apps/admin-web/src/components/organizations/OrganizationMembersView.tsx",
  );
  assert.match(orgMembersSrc, /size="sm"[\s\S]*?添加成员/);
  assert.match(orgMembersSrc, /<CopyableId\b[^>]*label="成员 ID"/);

  const teamsSrc = readRepoFile(
    "apps/admin-web/src/components/teams/TeamsHub.tsx",
  );
  assert.match(teamsSrc, /size="sm"[\s\S]*?新建团队/);
  assert.doesNotMatch(teamsSrc, /text-\[11px\]/);

  const identitySrc = readRepoFile(
    "apps/admin-web/src/components/identity/IdentityIntegration.tsx",
  );
  assert.match(identitySrc, /<FormActions\b/);
  assert.doesNotMatch(identitySrc, /text-\[11px\]/);

  const tokensSrc = readRepoFile(
    "apps/admin-web/src/components/identity/ApiTokensView.tsx",
  );
  assert.match(tokensSrc, /size="sm"[\s\S]*?签发令牌/);

  // Verify SSR of the remaining organization views does not throw.
  const orgSettingsHtml = renderToStaticMarkup(
    React.createElement(orgSettingsMod.OrganizationSettings, {
      scope: { organizationId: DEMO_ORG.id, principalId: "user-admin" },
      href: (nav) => `#/org/${nav}`,
      navigate: () => {},
      registerLeave: () => {},
      embedded: true,
      demo: true,
    }),
  );
  assert.match(orgSettingsHtml, /<h1[^>]*>组织设置<\/h1>/);

  const orgMembersHtml = renderToStaticMarkup(
    React.createElement(orgMembersMod.OrganizationMembersView, {
      currentOrg: DEMO_ORG,
      demo: true,
    }),
  );
  assert.match(orgMembersHtml, /正在加载组织成员|成员/);

  const teamsHtml = renderToStaticMarkup(
    React.createElement(teamsHubMod.TeamsHub, {
      currentOrg: DEMO_ORG,
      projects: [DEMO_PROJECT],
      demo: true,
    }),
  );
  assert.match(teamsHtml, /正在加载团队|团队/);

  const identityHtml = renderToStaticMarkup(
    React.createElement(identityMod.IdentityIntegration, {
      currentOrg: DEMO_ORG,
      demo: true,
    }),
  );
  assert.match(identityHtml, /正在加载身份配置|身份集成/);

  const apiTokensHtml = renderToStaticMarkup(
    React.createElement(apiTokensMod.ApiTokensView, {
      currentOrg: DEMO_ORG,
      demo: true,
    }),
  );
  assert.match(apiTokensHtml, /正在加载 API 令牌|API 令牌/);
});

test("P2-T142 SpaceWorkspaceView, SpaceSettingsTab, and editors/review workbench convergence", () => {
  const workspaceSrc = readRepoFile(
    "apps/admin-web/src/components/spaces/SpaceWorkspaceView.tsx",
  );
  assert.match(workspaceSrc, /\bh-11\b/);
  assert.match(workspaceSrc, /hidden xl:inline">导入文档/);
  assert.match(workspaceSrc, /xl:hidden">导入/);
  assert.match(workspaceSrc, /hidden xl:inline">导出知识库/);
  assert.match(workspaceSrc, /xl:hidden">导出/);

  const spaceSettingsSrc = readRepoFile(
    "apps/admin-web/src/components/spaces/SpaceSettingsTab.tsx",
  );
  assert.doesNotMatch(spaceSettingsSrc, /console-panel/);
  assert.match(spaceSettingsSrc, /<FormActions\b/);
  assert.match(spaceSettingsSrc, /<Section\b/);

  const reviewWorkbenchSrc = readRepoFile(
    "apps/admin-web/src/components/editor/ContentReviewWorkbench.tsx",
  );
  assert.doesNotMatch(
    reviewWorkbenchSrc,
    /<p[^>]*text-\[11px\]|<li[^>]*text-\[11px\]/,
  );

  const revisionReviewSrc = readRepoFile(
    "apps/admin-web/src/components/editor/RevisionReview.tsx",
  );
  assert.doesNotMatch(revisionReviewSrc, /text-\[11px\]/);

  const faqEditorSrc = readRepoFile(
    "apps/admin-web/src/components/faqs/FaqEditorView.tsx",
  );
  assert.doesNotMatch(faqEditorSrc, /text-\[10px\]/);

  const docEditorSrc = readRepoFile(
    "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  );
  assert.doesNotMatch(
    docEditorSrc,
    /<DropdownMenuLabel className="text-\[11px\]/,
  );
});
