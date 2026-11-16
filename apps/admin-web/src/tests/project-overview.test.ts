import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildOverviewAggregate,
  collectPendingReviews,
  FixtureOverviewService,
  HttpOverviewService,
  overviewCounts,
  overviewHttpError,
  OVERVIEW_SITE_SLOTS,
  siteCardSlots,
} from "../services/overviewService.ts";
import type {
  CoreAsset,
  CoreDocument,
  CoreProject,
  CoreProjectVersion,
  CoreSnippet,
  CoreSpace,
} from "../services/overviewService.ts";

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
  membership: { collectionIds: [], primaryCollectionId: null },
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
const asset = (assetId: string): CoreAsset => ({
  assetId,
  projectId: "project-airplm",
  name: `素材 ${assetId}`,
  defaultAltText: "alt",
  currentVersion: 1,
  authorization,
});
const version = (versionId: string, key: string): CoreProjectVersion => ({
  versionId,
  projectId: "project-airplm",
  key,
  name: key,
  status: "active",
  authorization,
});
const project = (overrides: Partial<CoreProject> = {}): CoreProject => ({
  projectId: "project-airplm",
  organizationId: "org-1",
  name: "AirPLM",
  lifecycle: "active",
  defaultLocale: "zh-CN",
  defaultProductVersionId: null,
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

test("P2-T014: counts cover frozen capabilities only; FAQ/API/members stay explicitly null", () => {
  const counts = overviewCounts(
    [doc({ documentId: "d1" }), doc({ documentId: "d2" })],
    [snippet("s1")],
    [space("sp1"), space("sp2"), space("sp3")],
    [asset("a1")],
    [version("v1", "v3.0"), version("v2", "v2.1")],
  );
  assert.deepEqual(counts, {
    documents: 2,
    snippets: 1,
    spaces: 3,
    assets: 1,
    versions: 2,
    faq: null,
    apiDefinitions: null,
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

test("P2-T014: aggregate resolves the default version key and never invents one", () => {
  const base = {
    spaces: [space("sp1")],
    documents: [],
    snippets: [],
    assets: [],
    versions: [version("v1", "v3.0")],
  };
  const withDefault = buildOverviewAggregate({
    project: project({ defaultProductVersionId: "v1" }),
    ...base,
  });
  assert.equal(withDefault.defaultVersionKey, "v3.0");
  const withoutDefault = buildOverviewAggregate({
    project: project({ defaultProductVersionId: null }),
    ...base,
  });
  assert.equal(withoutDefault.defaultVersionKey, null);
  // 指向不存在版本的悬空引用不得伪造 key，如实回退为 null
  const dangling = buildOverviewAggregate({
    project: project({ defaultProductVersionId: "v-missing" }),
    ...base,
  });
  assert.equal(dangling.defaultVersionKey, null);
});

test("P2-T014: fixture aggregate mirrors the frozen caliber (site slots not open, pending from documents only)", async () => {
  const { value } = await new FixtureOverviewService().load("project-airplm");
  assert.equal(value.counts.faq, null);
  assert.equal(value.counts.apiDefinitions, null);
  assert.equal(value.counts.members, null);
  assert.equal(value.sites.length, 3);
  assert(value.sites.every((s) => !s.available));
  // fixture: 两文档开放审核（zh-CN + en），approved/archived/draft 不计入
  assert.equal(value.pendingReviews.length, 2);
  assert(value.pendingReviews.every((i) => i.reviewRevision > 0));
  assert.equal(value.counts.documents, 5);
  assert.equal(value.counts.spaces, 2);
  assert.equal(value.counts.snippets, 2);
  assert.equal(value.counts.assets, 1);
  assert.equal(value.counts.versions, 2);
  assert.equal(value.defaultVersionKey, "v3.0");
});

test("P2-T014: HTTP service paginates every list fully and aggregates counts", async () => {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url.replace("http://core.test/api/v1", ""));
    if (url.endsWith("/projects/p1")) {
      return Response.json(project({ projectId: "p1" }));
    }
    if (url.endsWith("/site-pins"))
      return Response.json({ projectId: "p1", siteIds: [] });
    if (url.includes("/sites?"))
      return Response.json({ items: [], nextCursor: null });
    const match = url.match(/^http:\/\/core\.test\/api\/v1(\/[^?]*)\?(.*)$/);
    assert(match, url);
    // 每页 2 项；两个未终止页 + 终止页，验证 cursor 循环真正翻页
    const seen = calls.filter((c) => c.startsWith(match[1])).length;
    const next = seen < 3 ? `cursor-${seen}` : null;
    const route = match[1];
    const items = route.endsWith("/spaces")
      ? [space(`sp-${seen}-1`), space(`sp-${seen}-2`)]
      : route.endsWith("/documents")
        ? [
            doc({
              documentId: `d-${seen}-1`,
              editorialState: "in_review",
              reviewRevision: seen,
            }),
            doc({ documentId: `d-${seen}-2` }),
          ]
        : route.endsWith("/snippets")
          ? [snippet(`s-${seen}`), snippet(`s-${seen}-b`)]
          : route.endsWith("/assets")
            ? [asset(`a-${seen}`), asset(`a-${seen}-b`)]
            : [
                version(`v-${seen}`, `v${seen}`),
                version(`v-${seen}-b`, `w${seen}`),
              ];
    return Response.json({ items, nextCursor: next });
  }) as typeof fetch;
  try {
    const service = new HttpOverviewService("http://core.test/api/v1");
    const aggregate = await service.load("p1");
    assert.equal(aggregate.value.counts.documents, 6);
    // 待审聚合同样覆盖全部分页（每页 1 个 in_review 文档 × 3 页）
    assert.equal(aggregate.value.pendingReviews.length, 3);
    assert.equal(aggregate.value.counts.spaces, 6);
    assert.equal(aggregate.value.counts.snippets, 6);
    assert.equal(aggregate.value.counts.assets, 6);
    assert.equal(aggregate.value.counts.versions, 6);
    assert.equal(aggregate.value.counts.faq, null);
    // 每个列表恰好 3 次请求（两页 + 终止确认）
    for (const route of [
      "/spaces",
      "/documents",
      "/snippets",
      "/assets",
      "/versions",
    ]) {
      assert.equal(
        calls.filter((c) => c.startsWith(`/projects/p1${route}`)).length,
        3,
        route,
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2-T014: HTTP read errors carry honest read semantics and no resource paths in messages", async () => {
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
  // T013 公共状态实现必须复用，不得手写互斥状态
  for (const shared of [
    "ViewSkeleton",
    "ViewErrorState",
    "ViewEmptyState",
    "viewErrorFrom",
  ]) {
    assert(viewSrc.includes(shared), `${shared} must be reused`);
  }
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
