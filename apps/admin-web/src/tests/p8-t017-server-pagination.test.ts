import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { HttpSnippetService } from "../services/snippetService.ts";
import { HttpDocumentService } from "../services/documentService.ts";
import { HttpFaqService } from "../services/faqService.ts";
import { HttpSpaceService } from "../services/spaceService.ts";
import { HttpIdentityService } from "../services/identityService.ts";
import { HttpOrganizationMemberService } from "../services/organizationMemberService.ts";
import { clearHttpCache, setHttpPrincipal } from "../services/http.ts";

const adminSrc = path.resolve(import.meta.dirname, "..");
const readSrc = (rel: string) => documentEditorSource(path.join(adminSrc, rel));

const AUTH = {
  principalId: "user-admin",
  organizationId: "org-1",
  projectId: "project-airplm",
  spaceId: null,
  role: "administrator",
} as const;

interface Call {
  method: string;
  url: URL;
}

function stubFetch(handler: (call: Call) => unknown) {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      method: (init?.method ?? "GET").toUpperCase(),
      url: new URL(String(input), "http://console.test"),
    };
    calls.push(call);
    const body = handler(call);
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

test.beforeEach(() => {
  setHttpPrincipal("user-admin");
  clearHttpCache();
});

test("200 Snippet：列表首屏 1 页 + 统计 2 页 = 3 个请求，搜索/翻页均为单页", async () => {
  const items = Array.from({ length: 200 }, (_, i) => ({
    snippetId: `snp-${String(i).padStart(4, "0")}`,
    projectId: "project-airplm",
    name: `Snippet ${i}`,
    lifecycle: i % 10 === 0 ? "archived" : "active",
    authorization: AUTH,
    referenceCount: i % 3,
    approvedRevision: i % 2 === 0 ? 1 : undefined,
    latestRevision: 1,
    hasUnapprovedChanges: i % 2 === 1,
    locales: ["zh-CN"],
  }));
  const calls = stubFetch(({ url }) => {
    if (url.pathname !== "/api/v1/projects/project-airplm/snippets")
      return undefined;
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const cursor = Number(url.searchParams.get("cursor") ?? "0");
    return {
      items: items.slice(cursor, cursor + limit),
      nextCursor: cursor + limit < items.length ? String(cursor + limit) : null,
      total: items.length,
    };
  });
  try {
    const service = new HttpSnippetService("/api/v1");
    // 1) list page
    await service.listSnippets("project-airplm", {
      limit: 20,
      includeCounts: true,
      lifecycle: "all",
      sort: "name",
    });
    // 2) statistics read walks the cursor twice for 200 rows.
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await service.listSnippets("project-airplm", {
        limit: 100,
        includeCounts: true,
        lifecycle: "all",
        cursor,
      });
      pages += 1;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.equal(pages, 2);
    assert.equal(
      calls.calls.length,
      3,
      "initial Snippet screen must stay <= 3 requests",
    );
    assert.ok(
      calls.calls.every(
        (call) => call.url.searchParams.get("includeCounts") === "true",
      ),
    );

    calls.calls.length = 0;
    await service.listSnippets("project-airplm", {
      search: "Snippet 42",
      lifecycle: "active",
      limit: 20,
    });
    assert.equal(calls.calls.length, 1, "one search term = one page request");
    const filtered = calls.calls[0].url.searchParams;
    assert.equal(filtered.get("q"), "Snippet 42");
    assert.equal(filtered.get("lifecycle"), "active");
  } finally {
    calls.restore();
  }
});

test("DocumentManagementView：单页游标请求 + 项目级统计，搜索/翻页不重拉全量", async () => {
  const documentItem = {
    documentId: "doc-1",
    projectId: "project-airplm",
    spaceId: "space-1",
    lifecycle: "active",
    ownerUserId: "user-admin",
    parentNodeId: null,
    position: 1,
    ancestorPath: [],
    variants: [
      {
        locale: "zh-CN",
        title: "Doc 1",
        editorialState: "draft",
        approvedRevision: null,
        reviewRevision: null,
        audience: "Customer",
      },
    ],
  };
  const calls = stubFetch(({ url }) => {
    if (url.pathname === "/api/v1/projects/project-airplm") {
      return {
        projectId: "project-airplm",
        organizationId: "org-1",
        name: "AirPLM",
        lifecycle: "active",
        defaultLocale: "zh-CN",
        authorization: AUTH,
      };
    }
    if (url.pathname === "/api/v1/projects/project-airplm/spaces") {
      return {
        items: [
          {
            spaceId: "space-1",
            projectId: "project-airplm",
            name: "Guide",
            slug: "guide",
            description: "",
            defaultAudience: "Customer",
            defaultLocale: "zh-CN",
            lifecycle: "active",
            authorization: AUTH,
            documentCount: 150,
            folderCount: 3,
          },
        ],
        nextCursor: null,
      };
    }
    if (url.pathname === "/api/v1/projects/project-airplm/documents") {
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const total = url.searchParams.get("editorialState") === null ? 150 : 1;
      return {
        items:
          url.searchParams.get("editorialState") === null ? [documentItem] : [],
        nextCursor: limit < total ? "next-page" : null,
        total,
      };
    }
    return undefined;
  });
  try {
    const service = new HttpDocumentService("/api/v1");
    const page = await service.listDocumentsPage("project-airplm", {
      limit: 50,
      sort: "id",
      order: "asc",
      search: "Doc",
    });
    assert.equal(page.documents.length, 1);
    assert.equal(page.total, 150);
    assert.equal(page.nextCursor, "next-page");
    const documentRequests = calls.calls.filter(
      (call) =>
        call.url.pathname === "/api/v1/projects/project-airplm/documents",
    );
    const listRequests = documentRequests.filter(
      (call) => call.url.searchParams.get("limit") === "50",
    );
    assert.equal(listRequests.length, 1, "the list page is one server request");
    assert.equal(listRequests[0].url.searchParams.get("q"), "Doc");
    assert.equal(listRequests[0].url.searchParams.get("sort"), "id");
    const summary = await service.getDocumentSummary("project-airplm");
    assert.deepEqual(summary, {
      total: 150,
      draft: 1,
      inReview: 1,
      approved: 1,
      archived: 147,
    });
    const summaryRequests = calls.calls.filter(
      (call) =>
        call.url.pathname === "/api/v1/projects/project-airplm/documents" &&
        call.url.searchParams.get("limit") === "1",
    );
    assert.equal(summaryRequests.length, 4);
  } finally {
    calls.restore();
  }
});

test("FAQ 列表：服务端 editorialState/audience/locale/q 与分页 total", async () => {
  const calls = stubFetch(({ url }) => {
    if (url.pathname !== "/api/v1/projects/project-airplm/faqs")
      return undefined;
    return {
      items: [
        {
          faqId: "faq-1",
          projectId: "project-airplm",
          locales: ["zh-CN"],
          authorization: AUTH,
          categories: [],
          variants: [],
        },
      ],
      nextCursor: "faq-next",
      total: 150,
    };
  });
  try {
    const service = new HttpFaqService("/api/v1");
    const page = await service.listFaqs("project-airplm", {
      limit: 50,
      editorialState: "approved",
      audience: "Customer",
      locale: "zh-CN",
      search: "权限",
      sort: "id",
    });
    assert.equal(calls.calls.length, 1);
    assert.equal(page.total, 150);
    assert.equal(page.nextCursor, "faq-next");
    const query = calls.calls[0].url.searchParams;
    assert.equal(query.get("editorialState"), "approved");
    assert.equal(query.get("audience"), "Customer");
    assert.equal(query.get("locale"), "zh-CN");
    assert.equal(query.get("q"), "权限");
  } finally {
    calls.restore();
  }
});

test("Space 列表：includeCounts 直接消费 /spaces 聚合，零 /documents 与 /tree 请求", async () => {
  const calls = stubFetch(({ url }) => {
    if (url.pathname !== "/api/v1/projects/project-airplm/spaces")
      return undefined;
    return {
      items: [
        {
          spaceId: "space-1",
          projectId: "project-airplm",
          name: "Guide",
          slug: "guide",
          description: "",
          defaultAudience: "Customer",
          defaultLocale: "zh-CN",
          ownerTeamId: null,
          ownerUserId: "user-admin",
          lifecycle: "active",
          authorization: AUTH,
          documentCount: 12,
          folderCount: 4,
        },
      ],
      nextCursor: null,
    };
  });
  try {
    const service = new HttpSpaceService("/api/v1");
    const result = await service.listSpaces("project-airplm", undefined, {
      includeCounts: true,
    });
    assert.equal(calls.calls.length, 1);
    assert.equal(calls.calls[0].url.searchParams.get("includeCounts"), "true");
    assert.equal(result.summary.totalDocs, 12);
    assert.equal(result.summary.totalFolders, 4);
    assert.equal(result.spaces[0].docCount, 12);
    assert.equal(result.spaces[0].folderCount, 4);
    assert.equal(
      calls.calls.some(
        (call) =>
          call.url.pathname.includes("/documents") ||
          call.url.pathname.includes("/tree"),
      ),
      false,
    );
    assert.equal(result.summary.docsAvailable, true);
    assert.equal(result.summary.foldersAvailable, true);
  } finally {
    calls.restore();
  }
});

test("150 名成员 / 150 个 OIDC 账号：游标页完整读取", async () => {
  const calls = stubFetch(({ url }) => {
    if (url.pathname === "/api/v1/organizations/org-1/members") {
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const cursor = Number(url.searchParams.get("cursor") ?? "0");
      return {
        items: Array.from(
          { length: Math.min(limit, 150 - cursor) },
          (_, i) => ({
            userId: `user-${cursor + i}`,
            displayName: `User ${cursor + i}`,
            role: "viewer",
            lastAdministrator: false,
            etag: `"member-${cursor + i}"`,
          }),
        ),
        nextCursor: cursor + limit < 150 ? String(cursor + limit) : null,
      };
    }
    if (
      url.pathname === "/api/v1/organizations/org-1/identity-provider/accounts"
    ) {
      const limit = Number(url.searchParams.get("limit") ?? "100");
      const cursor = Number(url.searchParams.get("cursor") ?? "0");
      return {
        items: Array.from(
          { length: Math.min(limit, 150 - cursor) },
          (_, i) => ({
            userId: `user-${cursor + i}`,
            subject: `subject-${cursor + i}`,
          }),
        ),
        nextCursor: cursor + limit < 150 ? String(cursor + limit) : null,
      };
    }
    return undefined;
  });
  try {
    const members = new HttpOrganizationMemberService("/api/v1");
    const memberItems = [];
    let cursor: string | undefined;
    do {
      const page = await members.listMembers("org-1", cursor, 100);
      memberItems.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.equal(memberItems.length, 150);

    const identity = new HttpIdentityService("/api/v1");
    const accounts = [];
    let accountCursor: string | undefined;
    do {
      const page = await identity.listAccounts("org-1", {
        cursor: accountCursor,
        limit: 100,
      });
      accounts.push(...page.items);
      accountCursor = page.nextCursor ?? undefined;
    } while (accountCursor);
    assert.equal(accounts.length, 150);
  } finally {
    calls.restore();
  }
});

test("120 条 Snippet 修订 / 150 个 Token：服务端游标与调用点完整翻页", async () => {
  const calls = stubFetch(({ url }) => {
    if (url.pathname === "/api/v1/snippets/snp-1/revisions") {
      const limit = Number(url.searchParams.get("limit") ?? "100");
      const cursor = Number(url.searchParams.get("cursor") ?? "0");
      return {
        items: Array.from(
          { length: Math.min(limit, 120 - cursor) },
          (_, i) => ({
            snippetId: "snp-1",
            locale: "zh-CN",
            revision: cursor + i + 1,
            body: { schema: "kdoc", version: 1, type: "document", content: [] },
            approvedAt: null,
            approvedBy: null,
            createdAt: "2026-12-12T00:00:00Z",
          }),
        ),
        nextCursor: cursor + limit < 120 ? String(cursor + limit) : null,
      };
    }
    return undefined;
  });
  try {
    const snippets = new HttpSnippetService("/api/v1");
    const revisions = await snippets.listSnippetRevisions("snp-1", "zh-CN");
    assert.equal(revisions.length, 120);
    const revisionCalls = calls.calls.filter(
      (call) => call.url.pathname === "/api/v1/snippets/snp-1/revisions",
    );
    assert.equal(revisionCalls.length, 2);
    assert.ok(revisionCalls[1].url.searchParams.get("cursor"));
  } finally {
    calls.restore();
  }
  const source = readSrc("components/identity/ApiTokensView.tsx");
  assert.match(source, /do\s*\{[\s\S]*tokenService\.list\(/);
  assert.match(source, /tokenCursor,\s*100,/);
});

test("TeamsHub：组织成员接口、无伪 project ID、父级重渲染不重置依赖", () => {
  const teams = readSrc("components/teams/TeamsHub.tsx");
  const app = readSrc("AppRoot.tsx");
  assert.match(
    teams,
    /HttpOrganizationMemberService|FixtureOrganizationMemberService/,
  );
  assert.doesNotMatch(teams, /projectIds[\s\S]*\["project"\]/);
  assert.match(teams, /memberService\.listMembers\(/);
  // Callbacks depend on organization identity, never the parent's Project
  // array identity, so a parent re-render cannot clear edit state.
  assert.match(teams, /\}, \[memberService, organizationId\]\)/);
  assert.match(app, /const orgFilteredHub = useMemo\(/);
  assert.match(app, /\[projects, shellOrg\.id\]/);

  const webhookSource = readSrc(
    "components/notifications/OrganizationNotificationsView.tsx",
  );
  assert.match(webhookSource, /do\s*\{[\s\S]*listSubscriptions/);
});

test("列表/选择器源码：300ms 防抖、AbortSignal、无逐条状态风暴", () => {
  const snippetView = readSrc("components/snippets/SnippetManagementView.tsx");
  assert.match(snippetView, /setTimeout\([\s\S]*?300/);
  assert.match(snippetView, /new AbortController\(\)/);
  assert.doesNotMatch(snippetView, /service\.getSnippetDisplayState/);
  assert.match(snippetView, /includeCounts: true/);

  const documentView = readSrc(
    "components/documents/DocumentManagementView.tsx",
  );
  assert.match(documentView, /setTimeout\([\s\S]*?300/);
  assert.match(documentView, /listDocumentsPage\(/);
  assert.match(documentView, /getDocumentSummary\(/);

  const faqView = readSrc("components/faqs/FaqManagementView.tsx");
  assert.match(faqView, /listFaqs\(/);
  assert.doesNotMatch(faqView, /for\s*\(let page = 0; page < 30/);

  const picker = readSrc("components/snippets/snippetPickerModel.ts");
  assert.match(picker, /mapWithConcurrency/);
  assert.match(picker, /loadSnippetPickerCandidateBody/);

  const deepLink = readSrc("components/shell/DocumentDeepLinkResolver.tsx");
  assert.match(deepLink, /queryKey/);
  assert.match(deepLink, /for \(const space of spacesRes\.spaces\)/);
});
