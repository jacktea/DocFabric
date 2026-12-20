import test, { after, before } from "node:test";
import { loadDemoServices } from "../services/demoServices.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import type * as TemplateLibraryModule from "../components/templates/TemplateLibraryView.tsx";
import type * as SpaceDocumentsTabModule from "../components/spaces/SpaceDocumentsTab.tsx";
import type * as DocumentToolbarModule from "../components/documents/DocumentToolbar.tsx";
import type * as FaqMgmtModule from "../components/faqs/FaqManagementView.tsx";
import type * as FaqAiBannerModule from "../components/ai/FaqAiJobsBanner.tsx";
import { FAQ_SEARCH_DEBOUNCE_MS } from "../components/faqs/faqList.ts";
import {
  analyzeSourceHygiene,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import type { Project } from "../types.ts";
import type { AiJob } from "../services/aiService.ts";

await loadDemoServices();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8");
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
let templateLibraryMod: typeof TemplateLibraryModule;
let spaceDocumentsTabMod: typeof SpaceDocumentsTabModule;
let docToolbarMod: typeof DocumentToolbarModule;
let faqMgmtMod: typeof FaqMgmtModule;
let faqAiBannerMod: typeof FaqAiBannerModule;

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
  templateLibraryMod = (await viteServer.ssrLoadModule(
    "/src/components/templates/TemplateLibraryView.tsx",
  )) as typeof TemplateLibraryModule;
  spaceDocumentsTabMod = (await viteServer.ssrLoadModule(
    "/src/components/spaces/SpaceDocumentsTab.tsx",
  )) as typeof SpaceDocumentsTabModule;
  docToolbarMod = (await viteServer.ssrLoadModule(
    "/src/components/documents/DocumentToolbar.tsx",
  )) as typeof DocumentToolbarModule;
  faqMgmtMod = (await viteServer.ssrLoadModule(
    "/src/components/faqs/FaqManagementView.tsx",
  )) as typeof FaqMgmtModule;
  faqAiBannerMod = (await viteServer.ssrLoadModule(
    "/src/components/ai/FaqAiJobsBanner.tsx",
  )) as typeof FaqAiBannerModule;
});

after(async () => {
  await viteServer?.close();
});

test("P2-T139 hygiene guard: three pilot views removed from LEGACY_LIST_PAGE_SLOT_ALLOWLIST with zero legacy slots", () => {
  const pilots = [
    "apps/admin-web/src/components/templates/TemplateLibraryView.tsx",
    "apps/admin-web/src/components/spaces/SpaceDocumentsTab.tsx",
    "apps/admin-web/src/components/faqs/FaqManagementView.tsx",
    "apps/admin-web/src/components/sites/SiteManagementView.tsx",
  ] as const;

  const hygieneGuardSrc = readRepoFile(
    "apps/admin-web/scripts/ui-hygiene-guard.mjs",
  );
  const allowlistBlockMatch = hygieneGuardSrc.match(
    /export const LEGACY_LIST_PAGE_SLOT_ALLOWLIST = new Set\(\[([\s\S]*?)\]\);/,
  );
  assert.ok(allowlistBlockMatch, "LEGACY_LIST_PAGE_SLOT_ALLOWLIST must exist");
  const allowlistText = allowlistBlockMatch[1];

  for (const relPath of pilots) {
    assert.equal(
      allowlistText.includes(relPath),
      false,
      `${relPath} must be removed from LEGACY_LIST_PAGE_SLOT_ALLOWLIST`,
    );
    const analysis = analyzeSourceHygiene(relPath, readRepoFile(relPath));
    assert.deepEqual(
      analysis.listPageLegacySlots,
      [],
      `${relPath} must not use legacy <ListPage summary|toolbar>`,
    );
  }

  const report = scanUiHygiene({ repoRoot });
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  assert.ok(
    report.baseline.adminListPageLegacySlotFiles.length <= 5,
    `expected <= 5 legacy ListPage slot files, got ${report.baseline.adminListPageLegacySlotFiles.length}`,
  );

  // Transitional files and @deprecated props retired in P2-T143.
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
  const pageHeaderSrc = readRepoFile(
    "apps/admin-web/src/components/patterns/PageHeader.tsx",
  );
  assert.doesNotMatch(pageHeaderSrc, /@deprecated[\s\S]*?summary\?:/);
  assert.doesNotMatch(pageHeaderSrc, /@deprecated[\s\S]*?toolbar\?:/);
});

test("P2-T139 TemplateLibraryView + SpaceDocumentsTab: render strongly-typed summaryBar, viewTabs, filterToolbar, and contextBanner", () => {
  const templateMarkup = renderToStaticMarkup(
    React.createElement(templateLibraryMod.TemplateLibraryView, {
      currentProject: DEMO_PROJECT,
      demo: true,
    }),
  );
  assert.match(templateMarkup, /<h1[^>]*>模板库<\/h1>/);
  assert.match(templateMarkup, /data-filter-toolbar=""/);

  const archivedTemplateMarkup = renderToStaticMarkup(
    React.createElement(templateLibraryMod.TemplateLibraryView, {
      currentProject: { ...DEMO_PROJECT, status: "archived" },
      demo: true,
    }),
  );
  assert.match(archivedTemplateMarkup, /data-context-banner=""/);

  const spaceDocsSrc = readRepoFile(
    "apps/admin-web/src/components/spaces/SpaceDocumentsTab.tsx",
  );
  assert.match(spaceDocsSrc, /<SummaryBar/);
  assert.match(spaceDocsSrc, /<ViewTabs/);
  assert.match(spaceDocsSrc, /<FilterToolbar/);
  assert.match(spaceDocsSrc, /<ContextBanner/);
  assert.match(
    spaceDocsSrc,
    /文档状态反映编校阶段；发布状态由发布站点独立管理/,
  );

  const demoSpace = {
    id: "sp-1",
    projectId: "project-airplm",
    name: "用户指南",
    lifecycle: "active" as const,
    description: "",
    docCount: 1,
  };
  const spaceStats = {
    totalDocs: 1,
    draftDocs: 1,
    inReviewDocs: 0,
    approvedDocs: 0,
    folderCount: 0,
    maxDepth: 1,
    rootNodesCount: 1,
    rootDocsCount: 1,
    approvedRate: 0,
  };
  const spaceDocsMarkup = renderToStaticMarkup(
    React.createElement(spaceDocumentsTabMod.SpaceDocumentsTab, {
      currentProject: DEMO_PROJECT,
      space: demoSpace,
      treeNodes: [],
      stats: spaceStats,
      availableLocales: ["zh-CN"],
      effectiveLocale: "zh-CN",
      canAuthor: true,
      demo: true,
      onOpenDocument: () => {},
      onCreateDocument: () => {},
      onSpaceMutated: () => {},
    }),
  );
  assert.match(spaceDocsMarkup, /data-summary-bar=""/);
  assert.match(spaceDocsMarkup, /data-view-tabs=""/);
  assert.match(spaceDocsMarkup, /data-filter-toolbar=""/);
  assert.match(
    spaceDocsMarkup,
    /文档状态反映编校阶段；发布状态由发布站点独立管理/,
  );

  const archivedSpaceMarkup = renderToStaticMarkup(
    React.createElement(spaceDocumentsTabMod.SpaceDocumentsTab, {
      currentProject: { ...DEMO_PROJECT, status: "archived" },
      space: demoSpace,
      treeNodes: [],
      stats: spaceStats,
      availableLocales: ["zh-CN"],
      effectiveLocale: "zh-CN",
      canAuthor: false,
      demo: true,
      onOpenDocument: () => {},
      onSpaceMutated: () => {},
    }),
  );
  assert.match(archivedSpaceMarkup, /data-context-banner=""/);
  assert.match(archivedSpaceMarkup, /项目已归档/);

  const toolbarProps = docToolbarMod.buildDocumentFilterToolbarProps({
    spaces: [demoSpace],
    filters: { spaceId: "all" },
    onFilterChange: () => {},
    onResetFilters: () => {},
    ownerDirectory: false,
  });
  assert.equal(toolbarProps.filters?.length, 5);
  assert.equal(toolbarProps.filters?.[4]?.disabled, true);
});

test("P2-T139 FaqManagementView: removes explicit submit button, wires 350ms debounce + AbortController, and isolates FaqAiJobsBanner in ContextBanner", () => {
  assert.equal(FAQ_SEARCH_DEBOUNCE_MS, 350);

  const src = readRepoFile(
    "apps/admin-web/src/components/faqs/FaqManagementView.tsx",
  );
  const faqListViewSrc = src.slice(
    0,
    src.indexOf("export const CategoryManagerDialog"),
  );
  assert.match(faqListViewSrc, /FAQ_SEARCH_DEBOUNCE_MS/);
  assert.match(faqListViewSrc, /new AbortController\(\)/);
  assert.match(faqListViewSrc, /searchService\s*\n?\s*\.search\(/);
  assert.match(faqListViewSrc, /检索覆盖未提交审核草稿与答案正文/);
  assert.doesNotMatch(faqListViewSrc, /onSearchSubmit/);
  assert.doesNotMatch(faqListViewSrc, /submitLabel=/);
  assert.match(src, /contextBanner=\{/);
  assert.match(src, /summaryBar=\{/);
  assert.match(src, /viewTabs=\{/);
  assert.match(src, /filterToolbar=\{/);

  // FaqAiJobsBanner must live inside contextBanner, not inside <Section ariaLabel="FAQ 列表">.
  const listSectionStart = src.indexOf('<Section ariaLabel="FAQ 列表"');
  assert.ok(listSectionStart > 0);
  const listSectionBody = src.slice(listSectionStart);
  assert.doesNotMatch(listSectionBody, /FaqAiJobsBanner/);

  // Render initial shell of FaqManagementView (active + archived).
  const markup = renderToStaticMarkup(
    React.createElement(faqMgmtMod.FaqManagementView, {
      currentProject: DEMO_PROJECT,
      demo: true,
      onOpenEditor: () => {},
    }),
  );
  assert.match(markup, /<h1[^>]*>FAQ<\/h1>/);
  assert.match(markup, /data-view-tabs=""/);
  assert.match(markup, /data-filter-toolbar=""/);
  assert.match(markup, /data-testid="faq-search-input"/);
  // Explicit "检索" submit button must be absent.
  assert.doesNotMatch(markup, /type="submit"[^>]*>检索<\/button>/);

  const archivedMarkup = renderToStaticMarkup(
    React.createElement(faqMgmtMod.FaqManagementView, {
      currentProject: { ...DEMO_PROJECT, status: "archived" },
      demo: true,
      onOpenEditor: () => {},
    }),
  );
  assert.match(archivedMarkup, /data-context-banner=""/);
  assert.match(archivedMarkup, /项目已归档，只读。/);

  // hasVisibleFaqAiJobs & embedded banner mode
  const failedJob: AiJob = {
    jobId: "j-fail",
    organizationId: "org-1",
    projectId: "project-airplm",
    createdByUserId: "u-1",
    jobType: "generate_faq_drafts",
    status: "failed",
    targetKind: "project",
    targetId: "project-airplm",
    progressCurrent: 0,
    progressTotal: 1,
    attempts: 1,
    maxAttempts: 3,
    inputPayload: {},
    resultPayload: null,
    errorCode: "AI_UNAVAILABLE",
    errorMessage: "fail",
    appliedAt: null,
    createdAt: "2026-12-09T00:00:00Z",
    updatedAt: "2026-12-09T00:00:00Z",
  };
  assert.equal(faqAiBannerMod.hasVisibleFaqAiJobs([]), false);
  assert.equal(faqAiBannerMod.hasVisibleFaqAiJobs([failedJob]), false);

  const runningJob: AiJob = {
    ...failedJob,
    jobId: "j-run",
    status: "running",
    errorCode: null,
    errorMessage: null,
  };
  assert.equal(faqAiBannerMod.hasVisibleFaqAiJobs([runningJob]), true);

  const embeddedBannerHtml = renderToStaticMarkup(
    React.createElement(faqAiBannerMod.FaqAiJobsBanner, {
      jobs: [runningJob],
      embedded: true,
      onOpenJob: () => {},
    }),
  );
  assert.match(embeddedBannerHtml, /data-testid="faq-ai-jobs-panel"/);
  assert.doesNotMatch(embeddedBannerHtml, /bg-muted\/20 p-3/);
});

test("P2-T139 SiteManagementView (list state): replaces 4 stat cards with SummaryBar, aligns FilterToolbar trailing refresh and 32px action", () => {
  const src = readRepoFile(
    "apps/admin-web/src/components/sites/SiteManagementView.tsx",
  );
  const listSection = src.slice(
    src.indexOf("if (!selected || !draft)"),
    src.indexOf("{createOpen && ("),
  );
  assert.doesNotMatch(listSection, /xl:grid-cols-4/);
  assert.match(listSection, /summaryBar=\{/);
  assert.match(listSection, /filterToolbar=\{/);
  assert.match(listSection, /contextBanner=\{/);
  assert.match(listSection, /trailing:\s*\(/);
  assert.match(listSection, /size="sm"/);
  assert.match(
    listSection,
    /<Section ariaLabel="发布站点列表" variant="flush">/,
  );

  // Detail state remains untouched and intact.
  const detailSection = src.slice(src.indexOf("{createOpen && ("));
  assert.match(detailSection, /<DetailPage/);
  assert.match(detailSection, /SitePublicationTab/);
});
