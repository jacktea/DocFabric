import { FixtureOverviewService } from "../fixtures/services/overviewServiceFixture.ts";
import { FixtureFaqService } from "../fixtures/services/faqServiceFixture.ts";
import { FixtureApiDefinitionService } from "../fixtures/services/apiDefinitionServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildOverviewAggregate,
  collectPendingReviews,
  HttpOverviewService,
  overviewCounts,
  overviewHttpError,
  OVERVIEW_SITE_SLOTS,
  siteCardSlots,
} from "../services/overviewService.ts";
import type {
  CoreDocument,
  CoreProject,
  CoreSnippet,
  CoreSpace,
} from "../services/overviewService.ts";
import { clearHttpCache } from "../services/http.ts";

const authorization: CoreProject["authorization"] = {
  principalId: "user-1",
  organizationId: "org-1",
  projectId: "project-airplm",
  spaceId: null,
  role: "administrator",
};

const doc = (input: {
  documentId: string;
  locale?: string;
  title?: string;
  editorialState?: "draft" | "in_review" | "approved" | "archived";
  approvedRevision?: number | null;
  reviewRevision?: number | null;
  spaceId?: string;
}): CoreDocument => ({
  documentId: input.documentId,
  projectId: "project-airplm",
  spaceId: input.spaceId ?? "space-1",
  parentNodeId: null,
  position: 1,
  ancestorPath: [],
  variants: [
    {
      locale: input.locale ?? "zh-CN",
      title: input.title ?? "未标题文档",
      editorialState: input.editorialState ?? "draft",
      approvedRevision: input.approvedRevision ?? null,
      reviewRevision: input.reviewRevision ?? null,
    },
  ],
  authorization,
});

const space = (spaceId: string): CoreSpace => ({
  spaceId,
  projectId: "project-airplm",
  name: `空间 ${spaceId}`,
  slug: spaceId,
  description: "",
  defaultAudience: "Customer",
  defaultLocale: null,
  ownerTeamId: null,
  ownerUserId: null,
  lifecycle: "active",
  authorization,
});
const snippet = (snippetId: string): CoreSnippet => ({
  snippetId,
  projectId: "project-airplm",
  name: `片段 ${snippetId}`,
  lifecycle: "active",
  authorization,
});
const site = () => ({
  siteId: "site-a",
  projectId: "p1",
  ownerUserId: "user-1",
  lifecycle: "active" as const,
  servingState: "serving" as const,
  currentPublicationId: null,
  draft: {
    name: "帮助中心",
    description: "",
    basePath: "/",
    canonicalUrl: "",
    defaultLocale: "zh-CN",
    enabledLocales: ["zh-CN"],
    missingLocalePolicy: "hide" as const,
    fallbackLocale: null,
    accessMode: "public" as const,
    themePreset: "help-center" as const,
  },
  authorization,
});

const project = (overrides: Partial<CoreProject> = {}): CoreProject => ({
  projectId: "project-airplm",
  organizationId: "org-1",
  name: "AirPLM",
  lifecycle: "active",
  defaultLocale: "zh-CN",
  authorization,
  ...overrides,
});

test("P2-T014: pending-review aggregation keeps only open in_review variants with exact revisions", () => {
  const items = collectPendingReviews([
    doc({
      documentId: "doc-a",
      editorialState: "in_review",
      approvedRevision: 23,
      reviewRevision: 24,
      title: "审核中文档",
    }),
    doc({ documentId: "doc-b", editorialState: "draft" }),
    doc({
      documentId: "doc-c",
      editorialState: "approved",
      approvedRevision: 4,
    }),
    doc({
      documentId: "doc-d",
      editorialState: "archived",
      approvedRevision: 9,
    }),
    // reviewRevision null 的 in_review 形状不构成开放审核目标
    doc({
      documentId: "doc-e",
      editorialState: "in_review",
      reviewRevision: null,
    }),
  ]);
  assert.deepEqual(
    items.map((i) => [i.documentId, i.reviewRevision]),
    [["doc-a", 24]],
  );
  assert.equal(items[0].approvedRevision, 23);
  assert.equal(items[0].locale, "zh-CN");
});

test("P2-T014: each (document, locale) variant is one pending-review row", () => {
  const multiLocale: CoreDocument = {
    ...doc({
      documentId: "doc-x",
      editorialState: "in_review",
      reviewRevision: 3,
      title: "zh title",
    }),
    variants: [
      {
        locale: "zh-CN",
        title: "中文标题",
        editorialState: "in_review",
        approvedRevision: 2,
        reviewRevision: 3,
      },
      {
        locale: "en",
        title: "English title",
        editorialState: "in_review",
        approvedRevision: 1,
        reviewRevision: 4,
      },
      {
        locale: "ja",
        title: "日本語",
        editorialState: "draft",
        approvedRevision: null,
        reviewRevision: null,
      },
    ],
  };
  const items = collectPendingReviews([multiLocale]);
  assert.deepEqual(
    items.map((i) => [i.locale, i.reviewRevision, i.title]),
    [
      ["zh-CN", 3, "中文标题"],
      ["en", 4, "English title"],
    ],
  );
});

test("P2-T014: counts cover the four open content modules; members stay explicitly null", () => {
  const counts = overviewCounts(
    [doc({ documentId: "d1" }), doc({ documentId: "d2" })],
    [snippet("s1")],
    [space("sp1"), space("sp2"), space("sp3")],
    7,
    4,
  );
  assert.deepEqual(counts, {
    documents: 2,
    snippets: 1,
    spaces: 3,
    faq: 7,
    apiDefinitions: 4,
    assets: 0,
    members: null,
  });
});

test("P2-T014: site region is exactly three fixed not-open slots without pseudo data", () => {
  assert.equal(OVERVIEW_SITE_SLOTS, 3);
  const slots = siteCardSlots();
  assert.equal(slots.length, 3);
  for (const [index, slot] of slots.entries()) {
    assert.equal(slot.slot, index + 1);
    assert.equal(slot.available, false);
    assert.equal(slot.reason, "site_module_not_open");
    assert.equal(slot.phase, 3);
  }
});

test("P2-T014: fixture aggregate mirrors the frozen caliber (site slots not open, pending from documents only)", async () => {
  const { value } = await new FixtureOverviewService().load("project-airplm");
  assert.equal(value.counts.members, null);
  assert.equal(value.sites.length, 3);
  assert(value.sites.every((s) => !s.available));
  // fixture: 两文档开放审核（zh-CN + en），approved/archived/draft 不计入
  assert.equal(value.pendingReviews.length, 2);
  assert(value.pendingReviews.every((i) => i.reviewRevision > 0));
  assert.equal(value.counts.documents, 5);
  assert.equal(value.counts.spaces, 2);
  assert.equal(value.counts.snippets, 2);
  // FAQ / API 定义计数复用各自 fixture 服务：与演示 FAQ/API 页一致
  const faqs = await new FixtureFaqService().listFaqs("project-airplm");
  assert.equal(value.counts.faq, faqs.items.length);
  const apiDefinitions =
    await new FixtureApiDefinitionService().listApiDefinitions(
      "project-airplm",
      { lifecycle: "all", limit: 100 },
    );
  assert.equal(value.counts.apiDefinitions, apiDefinitions.items.length);
});

test("P8-T016: HTTP overview reads six aggregate endpoints instead of full list pagination", async () => {
  clearHttpCache();
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url.replace("http://core.test/api/v1", ""));
    const path = new URL(url, "http://core.test").pathname;
    if (path === "/api/v1/projects/p1")
      return Response.json(project({ projectId: "p1" }));
    if (path === "/api/v1/projects/p1/counts")
      return Response.json({
        projectId: "p1",
        spaces: 50,
        documents: 1000,
        pendingReviewDocuments: 7,
        assignedToMeDocuments: 2,
        ownedByMeDocuments: 5,
        faqs: 200,
        snippets: 120,
        assets: 32,
        apiDefinitions: 9,
        sites: 4,
        members: 6,
      });
    if (path === "/api/v1/projects/p1/spaces")
      return Response.json({
        items: [space("sp-1"), space("sp-2")],
        nextCursor: null,
      });
    if (path === "/api/v1/projects/p1/sites")
      return Response.json({
        items: [{ ...site(), siteId: "site-a" }],
        nextCursor: null,
      });
    if (path === "/api/v1/projects/p1/site-pins")
      return Response.json({ projectId: "p1", siteIds: ["site-a"] });
    if (path === "/api/v1/projects/p1/documents") {
      const query = new URL(url, "http://core.test").searchParams;
      assert.equal(query.get("editorialState"), "in_review");
      assert.equal(query.get("limit"), "5");
      return Response.json({
        items: [
          doc({
            documentId: "d-pending",
            editorialState: "in_review",
            reviewRevision: 4,
          }),
        ],
        nextCursor: null,
      });
    }
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
  try {
    const service = new HttpOverviewService("http://core.test/api/v1");
    const aggregate = await service.load("p1");
    // `/counts` is the single count caliber: no full-space/document/snippet loop.
    assert.equal(aggregate.value.counts.spaces, 50);
    assert.equal(aggregate.value.counts.documents, 1000);
    assert.equal(aggregate.value.counts.faq, 200);
    assert.equal(aggregate.value.counts.apiDefinitions, 9);
    assert.equal(aggregate.value.counts.snippets, 120);
    assert.equal(aggregate.value.counts.assets, 32);
    assert.equal(aggregate.value.counts.members, null);
    assert.equal(aggregate.value.pendingReviewTotal, 7);
    assert.equal(aggregate.value.assignedToMeTotal, 2);
    assert.equal(aggregate.value.pendingReviews.length, 1);
    assert.equal(aggregate.value.sites[0].available, true);
    assert.equal(aggregate.value.spaceNames.get("sp-1"), "空间 sp-1");
    // 冷启动固定 6 个读取：project / counts / spaces 首页 / sites / pins / 前 5 条待审
    assert.equal(calls.length, 6, calls.join(","));
    assert.equal(
      calls.filter((c) => c.includes("/documents")).length,
      1,
      "只有受限前 N 条待审列表，不翻页全量文档",
    );
    assert(
      calls.every((c) => !c.includes("/assets") && !c.includes("cursor=")),
      "overview must not page through collections",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P8-T016: concurrent overview reads share one in-flight fetch per URL", async () => {
  clearHttpCache();
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (url.endsWith("/projects/p1"))
      return Response.json(project({ projectId: "p1" }));
    if (url.endsWith("/counts"))
      return Response.json({
        projectId: "p1",
        spaces: 0,
        documents: 0,
        pendingReviewDocuments: 0,
        faqs: 0,
        snippets: 0,
        assets: 0,
        apiDefinitions: 0,
        sites: 0,
        members: 0,
      });
    if (url.includes("/spaces") || url.includes("/sites"))
      return Response.json({ items: [], nextCursor: null });
    if (url.endsWith("/site-pins"))
      return Response.json({ projectId: "p1", siteIds: [] });
    if (url.includes("/documents"))
      return Response.json({ items: [], nextCursor: null });
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  try {
    const a = new HttpOverviewService("http://core.test/api/v1");
    const b = new HttpOverviewService("http://core.test/api/v1");
    await Promise.all([a.load("p1"), b.load("p1")]);
    // 2 components loading the same overview issue at most one fetch per URL.
    const projectCalls = calls.filter((c) => c.endsWith("/projects/p1"));
    assert.equal(projectCalls.length, 1, calls.join(","));
    assert.equal(
      calls.filter((c) => c.endsWith("/counts")).length,
      1,
      calls.join(","),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2-T014: HTTP read errors carry honest read semantics and no resource paths in messages", async () => {
  clearHttpCache();
  for (const [status, expected] of [
    [401, "登录凭证缺失或已过期"],
    [403, "当前账号无权读取"],
    [404, "同形 404"],
    [409, "已归档冻结"],
  ] as const) {
    const err = overviewHttpError(status, { code: "X" }, "/secret-url");
    assert.equal(err.status, status);
    assert(err.message.includes(expected), err.message);
    assert(!err.message.includes("/secret-url"), "url must not leak");
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ code: "NOT_FOUND" }), {
      status: 404,
    })) as typeof fetch;
  try {
    await assert.rejects(
      new HttpOverviewService("http://core.test/api/v1").load("p1"),
      (err: Error & { status?: number }) => err.status === 404,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2-T014: the overview view reuses shared states and never renders pseudo publication data", () => {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const viewSrc = fs.readFileSync(
    path.join(repoRoot, "components/overview/ProjectOverviewView.tsx"),
    "utf8",
  );
  // 页面仍复用共享的加载、错误和空状态。
  for (const state of ["loading", "error", "empty"]) {
    assert.match(viewSrc, new RegExp(`<AsyncState\\s+state="${state}"`));
  }
  assert.match(viewSrc, /\bviewErrorFrom\b/);
  // 未开放不伪数据：原型中的站点实时元素不得出现在实现里
  for (const bannedCopy of [
    "Publication #",
    "打开站点",
    "配置管理",
    "最近更新",
  ]) {
    assert(
      !viewSrc.includes(bannedCopy),
      `overview must not fake "${bannedCopy}"`,
    );
  }
  // 未开放区域必须显式标注阶段
  assert(viewSrc.includes("Phase 3"));
  assert(viewSrc.includes("未开放"));
  // P8-T003：内容治理入口是真实读取，不是硬编码计数或未开放占位
  assert(viewSrc.includes("/governance"));
  assert(viewSrc.includes("demo=fixture"));
  assert(viewSrc.includes("overview-governance-count"));
  assert(viewSrc.includes("governanceService"));
  assert(viewSrc.includes("result.summary.issues"));
  // 工作区插槽不再渲染锁定占位
  const slotSrc = fs.readFileSync(
    path.join(repoRoot, "components/shell/WorkspaceSlot.tsx"),
    "utf8",
  );
  assert(!slotSrc.includes("SHELL_LOCKED"));
  assert(slotSrc.includes("ProjectOverviewView"));
});

test("PendingReviewItem carries assigned reviewer and open annotation metadata", () => {
  const aggregate = buildOverviewAggregate({
    project: project({ projectId: "p1" }),
    spaces: [space("sp-1")],
    documents: [
      {
        ...doc({
          documentId: "d-assigned",
          editorialState: "in_review",
          reviewRevision: 2,
        }),
        variants: [
          {
            locale: "zh-CN",
            title: "待审文档",
            editorialState: "in_review",
            approvedRevision: 1,
            reviewRevision: 2,
            assignedReviewerUserId: "user-reviewer",
            assignedReviewerDisplayName: "审阅专员",
            unresolvedAnnotationCount: 3,
          },
        ],
      },
    ],
    snippets: [],
    faqCount: 0,
    apiDefinitionCount: 0,
    assignedToMeTotal: 1,
  });
  assert.equal(aggregate.assignedToMeTotal, 1);
  assert.equal(
    aggregate.pendingReviews[0]?.assignedReviewerUserId,
    "user-reviewer",
  );
  assert.equal(
    aggregate.pendingReviews[0]?.assignedReviewerDisplayName,
    "审阅专员",
  );
  assert.equal(aggregate.pendingReviews[0]?.unresolvedAnnotationCount, 3);
});
