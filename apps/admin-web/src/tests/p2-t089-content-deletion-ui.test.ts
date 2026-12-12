import { FixtureTrashService } from "../fixtures/services/trashServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  HttpTrashService,
  TrashServiceError,
  describeSiteBindingKind,
  trashHttpError,
} from "../services/trashService.ts";
import { HttpApiDefinitionService } from "../services/apiDefinitionService.ts";
import { HttpFaqService } from "../services/faqService.ts";
import {
  buildSpaceWorkspaceHash,
  parseProjectHash,
} from "../utils/projectRoutes.ts";
import {
  apiTrashCount,
  collectDescendantDocumentIds,
  computeNextDocumentAfterDelete,
  faqTrashCount,
  pickFallbackLocaleAfterDelete,
  restoreApiFeedbackMessage,
  restoreDocumentFeedbackMessage,
  spaceTrashCount,
} from "../components/trash/trashFormatters.ts";
import type { SpaceTreeNodeItem } from "../types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  const responseHeaders = new Headers({
    "Content-Type":
      status >= 400 ? "application/problem+json" : "application/json",
    ...headers,
  });
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: responseHeaders,
  });
}

test("HttpTrashService covers Document / FAQ / API preflight, delete, restore, purge, variant & trash endpoints with If-Match", async () => {
  const calls: {
    url: string;
    method: string;
    ifMatch: string | null;
    body: unknown;
  }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const bodyText =
      req.method === "GET" || req.method === "HEAD"
        ? ""
        : await req.clone().text();
    const parsedBody = bodyText ? JSON.parse(bodyText) : undefined;
    calls.push({
      url: req.url,
      method: req.method,
      ifMatch: req.headers.get("If-Match"),
      body: parsedBody,
    });

    const u = new URL(req.url);
    if (u.pathname === "/documents/doc-1/delete-preflight") {
      return jsonResponse(200, {
        documentId: "doc-1",
        childrenStrategy: u.searchParams.get("childrenStrategy") ?? "promote",
        directChildCount: 2,
        descendantCount: 3,
        hasHiddenOrUnauthorizedDescendants: false,
        referencingDocumentCount: 1,
        activeSiteBindings: [
          {
            siteId: "site-1",
            siteName: "Public Docs",
            bindingKind: "site_navigation_page",
          },
        ],
        canForceUnbindSites: true,
      });
    }
    if (u.pathname === "/documents/doc-1" && req.method === "DELETE") {
      return jsonResponse(200, {
        documentId: "doc-1",
        trashedCount: 1,
        promotedChildCount: 2,
        unboundSiteIds: ["site-1"],
        deletedAt: "2026-11-26T10:00:00Z",
      });
    }
    if (u.pathname === "/documents/doc-1/restore" && req.method === "POST") {
      return jsonResponse(
        200,
        {
          documentId: "doc-1",
          projectId: "proj-1",
          spaceId: "space-1",
          slug: "guide-restored",
          parentNodeId: null,
          restoredParentNodeId: null,
          position: 1,
          ancestorPath: [],
          variants: [],
          slugReallocated: false,
          authorization: {
            principalId: "u-1",
            permissions: ["document:read", "document:write"],
          },
        },
        { ETag: '"doc-etag-2"' },
      );
    }
    if (u.pathname === "/documents/doc-1/purge" && req.method === "DELETE") {
      return jsonResponse(204, null);
    }
    if (
      u.pathname === "/documents/doc-1/variants/en-US" &&
      req.method === "DELETE"
    ) {
      return jsonResponse(
        200,
        {
          documentId: "doc-1",
          projectId: "proj-1",
          spaceId: "space-1",
          slug: "guide",
          parentNodeId: null,
          position: 1,
          ancestorPath: [],
          variants: [],
          authorization: { principalId: "u-1", permissions: ["document:read"] },
        },
        { ETag: '"doc-etag-3"' },
      );
    }
    if (
      u.pathname === "/documents/doc-1/variants/en-US/restore" &&
      req.method === "POST"
    ) {
      return jsonResponse(
        200,
        {
          documentId: "doc-1",
          projectId: "proj-1",
          spaceId: "space-1",
          slug: "guide",
          parentNodeId: null,
          position: 1,
          ancestorPath: [],
          variants: [],
          authorization: { principalId: "u-1", permissions: ["document:read"] },
        },
        { ETag: '"doc-etag-4"' },
      );
    }
    if (
      u.pathname === "/documents/doc-1/variants/en-US/purge" &&
      req.method === "DELETE"
    ) {
      return jsonResponse(204, null);
    }
    if (u.pathname === "/spaces/space-1/trash" && req.method === "GET") {
      return jsonResponse(200, {
        spaceId: "space-1",
        projectId: "proj-1",
        documents: [],
        variants: [],
      });
    }
    if (u.pathname === "/spaces/space-1/trash/empty" && req.method === "POST") {
      return jsonResponse(200, {
        spaceId: "space-1",
        purgedDocuments: 2,
        purgedVariants: 1,
        skippedCount: 1,
      });
    }
    if (u.pathname === "/faqs/faq-1" && req.method === "DELETE") {
      return jsonResponse(200, {
        faqId: "faq-1",
        deletedAt: "2026-11-26T10:00:00Z",
      });
    }
    if (u.pathname === "/faqs/faq-1/restore" && req.method === "POST") {
      return jsonResponse(
        200,
        {
          faqId: "faq-1",
          projectId: "proj-1",
          locales: ["zh-CN"],
          variants: [],
          deletedVariants: [],
          createdAt: "2026-11-26T00:00:00Z",
          updatedAt: "2026-11-26T10:00:00Z",
        },
        { ETag: '"faq-etag-2"' },
      );
    }
    if (u.pathname === "/faqs/faq-1/purge" && req.method === "DELETE") {
      return jsonResponse(204, null);
    }
    if (
      u.pathname === "/faqs/faq-1/variants/en-US" &&
      req.method === "DELETE"
    ) {
      return jsonResponse(
        200,
        {
          faqId: "faq-1",
          projectId: "proj-1",
          locales: ["zh-CN"],
          variants: [],
          deletedVariants: [],
          createdAt: "2026-11-26T00:00:00Z",
          updatedAt: "2026-11-26T10:00:00Z",
        },
        { ETag: '"faq-etag-3"' },
      );
    }
    if (
      u.pathname === "/faqs/faq-1/variants/en-US/restore" &&
      req.method === "POST"
    ) {
      return jsonResponse(
        200,
        {
          faqId: "faq-1",
          projectId: "proj-1",
          locales: ["zh-CN", "en-US"],
          variants: [],
          deletedVariants: [],
          createdAt: "2026-11-26T00:00:00Z",
          updatedAt: "2026-11-26T10:00:00Z",
        },
        { ETag: '"faq-etag-4"' },
      );
    }
    if (
      u.pathname === "/faqs/faq-1/variants/en-US/purge" &&
      req.method === "DELETE"
    ) {
      return jsonResponse(204, null);
    }
    if (u.pathname === "/projects/proj-1/faqs/trash" && req.method === "GET") {
      return jsonResponse(200, {
        projectId: "proj-1",
        faqs: [],
        variants: [],
      });
    }
    if (
      u.pathname === "/projects/proj-1/faqs/trash/empty" &&
      req.method === "POST"
    ) {
      return jsonResponse(200, {
        projectId: "proj-1",
        purgedFaqs: 1,
        purgedVariants: 2,
      });
    }
    if (
      u.pathname === "/api-definitions/api-1/delete-preflight" &&
      req.method === "GET"
    ) {
      return jsonResponse(200, {
        apiDefinitionId: "api-1",
        revisionCount: 4,
        referencingDocumentCount: 2,
        activeSiteBindings: [],
        canForceUnbindSites: true,
      });
    }
    if (u.pathname === "/api-definitions/api-1" && req.method === "DELETE") {
      return jsonResponse(200, {
        apiDefinitionId: "api-1",
        unboundSiteIds: [],
        deletedAt: "2026-11-26T10:00:00Z",
      });
    }
    if (
      u.pathname === "/api-definitions/api-1/restore" &&
      req.method === "POST"
    ) {
      return jsonResponse(
        200,
        {
          apiDefinitionId: "api-1",
          projectId: "proj-1",
          slug: "orders-restored-1",
          name: "Orders API",
          description: "",
          lifecycle: "active",
          revisionCount: 4,
          latestRevision: null,
          ownerUserId: null,
          ownerTeamId: null,
          updatedAt: "2026-11-26T10:00:00Z",
          slugReallocated: true,
        },
        { ETag: '"api-etag-2"' },
      );
    }
    if (
      u.pathname === "/api-definitions/api-1/purge" &&
      req.method === "DELETE"
    ) {
      return jsonResponse(204, null);
    }
    if (
      u.pathname === "/projects/proj-1/api-definitions/trash" &&
      req.method === "GET"
    ) {
      return jsonResponse(200, { projectId: "proj-1", items: [] });
    }
    if (
      u.pathname === "/projects/proj-1/api-definitions/trash/empty" &&
      req.method === "POST"
    ) {
      return jsonResponse(200, { projectId: "proj-1", purgedCount: 3 });
    }
    return jsonResponse(404, { code: "NOT_FOUND" });
  }) as typeof fetch;

  try {
    const svc = new HttpTrashService("http://localhost:8080");
    const pf = await svc.getDocumentDeletePreflight("doc-1", "promote");
    assert.equal(pf.activeSiteBindings.length, 1);
    assert.equal(pf.canForceUnbindSites, true);

    const delDoc = await svc.deleteDocument("doc-1", '"etag-1"', {
      childrenStrategy: "promote",
      force: true,
    });
    assert.deepEqual(delDoc.unboundSiteIds, ["site-1"]);

    const restDoc = await svc.restoreDocument("doc-1", '"doc-etag-1"');
    assert.equal(restDoc.etag, '"doc-etag-2"');
    assert.equal(restDoc.value.restoredParentNodeId, null);

    await svc.purgeDocument("doc-1", '"doc-etag-2"');
    await svc.deleteDocumentVariant("doc-1", "en-US", '"doc-etag-2"');
    await svc.restoreDocumentVariant("doc-1", "en-US", '"doc-etag-3"');
    await svc.purgeDocumentVariant("doc-1", "en-US", '"doc-etag-4"');
    await svc.listSpaceTrash("space-1");
    const emptySpace = await svc.emptySpaceTrash("space-1");
    assert.equal(emptySpace.skippedCount, 1);

    await svc.deleteFaq("faq-1", '"faq-etag-1"');
    await svc.restoreFaq("faq-1", '"faq-etag-1"');
    await svc.purgeFaq("faq-1", '"faq-etag-2"');
    await svc.deleteFaqVariant("faq-1", "en-US", '"faq-etag-2"');
    await svc.restoreFaqVariant("faq-1", "en-US", '"faq-etag-3"');
    await svc.purgeFaqVariant("faq-1", "en-US", '"faq-etag-4"');
    await svc.listProjectFaqTrash("proj-1");
    const emptyFaq = await svc.emptyProjectFaqTrash("proj-1");
    assert.equal(emptyFaq.purgedFaqs, 1);

    const apiPf = await svc.getApiDefinitionDeletePreflight("api-1");
    assert.equal(apiPf.referencingDocumentCount, 2);
    await svc.deleteApiDefinition("api-1", '"api-etag-1"', { force: false });
    const restApi = await svc.restoreApiDefinition("api-1", '"api-etag-1"');
    assert.equal(restApi.value.slugReallocated, true);
    await svc.purgeApiDefinition("api-1", '"api-etag-2"');
    await svc.listProjectApiDefinitionTrash("proj-1");
    const emptyApi = await svc.emptyProjectApiDefinitionTrash("proj-1");
    assert.equal(emptyApi.purgedCount, 3);

    const purgeCalls = calls.filter((c) => c.url.endsWith("/purge"));
    assert.equal(purgeCalls.length, 5);
    for (const c of purgeCalls) {
      assert.deepEqual(c.body, { confirm: true });
      assert.ok(c.ifMatch);
    }
    const emptyCalls = calls.filter((c) => c.url.endsWith("/empty"));
    assert.equal(emptyCalls.length, 3);
    for (const c of emptyCalls) {
      assert.deepEqual(c.body, { confirm: true });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("trashHttpError accurately maps NODE_IN_USE, LAST_ACTIVE_VARIANT, ARCHIVED, 412 and 403", () => {
  const inUse = trashHttpError(409, {
    code: "NODE_IN_USE",
    bindings: [
      {
        siteId: "s-1",
        siteName: "Main Site",
        bindingKind: "site_navigation_page",
      },
    ],
    canForceUnbindSites: false,
  });
  assert.ok(inUse instanceof TrashServiceError);
  assert.equal(inUse.status, 409);
  assert.equal(inUse.code, "NODE_IN_USE");
  assert.equal(inUse.canForceUnbindSites, false);
  assert.equal(inUse.bindings?.length, 1);
  assert.match(inUse.message, /1 个活跃站点/);

  assert.equal(
    describeSiteBindingKind("site_source_subtree"),
    "内容来源 subtree",
  );
  assert.equal(
    describeSiteBindingKind("site_navigation_subtree"),
    "站点导航 subtree",
  );
  assert.equal(
    describeSiteBindingKind("site_navigation_page"),
    "站点导航 page",
  );
  assert.equal(
    describeSiteBindingKind("site_source_api_definition"),
    "API 来源",
  );

  const lastVar = trashHttpError(409, { code: "LAST_ACTIVE_VARIANT" });
  assert.equal(lastVar.code, "LAST_ACTIVE_VARIANT");
  assert.match(lastVar.message, /至少需保留 1 个活跃语言变体/);

  const archived = trashHttpError(409, { code: "ARCHIVED" });
  assert.match(archived.message, /已归档冻结/);

  const conflict = trashHttpError(412, { code: "RESOURCE_CONFLICT" });
  assert.equal(conflict.status, 412);
  assert.match(conflict.message, /412/);

  const forbidden = trashHttpError(403, { code: "FORBIDDEN" });
  assert.equal(forbidden.status, 403);
  assert.match(forbidden.message, /403/);
});

test("HttpApiDefinitionService.deleteApiDefinition sends If-Match & force and HttpFaqService.createFaqVariant posts to /variants", async () => {
  const seen: {
    url: string;
    method: string;
    ifMatch: string | null;
    body: unknown;
  }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const txt = req.method === "GET" ? "" : await req.clone().text();
    seen.push({
      url: req.url,
      method: req.method,
      ifMatch: req.headers.get("If-Match"),
      body: txt ? JSON.parse(txt) : undefined,
    });
    const u = new URL(req.url);
    if (u.pathname === "/api-definitions/api-1" && req.method === "DELETE") {
      return jsonResponse(200, {
        apiDefinitionId: "api-1",
        unboundSiteIds: ["site-1"],
        deletedAt: "2026-11-26T10:00:00Z",
      });
    }
    if (u.pathname === "/faqs/faq-1/variants" && req.method === "POST") {
      return jsonResponse(
        201,
        {
          faqId: "faq-1",
          projectId: "proj-1",
          locales: ["zh-CN", "en-US"],
          variants: [],
          deletedVariants: [],
          createdAt: "2026-11-26T00:00:00Z",
          updatedAt: "2026-11-26T10:00:00Z",
        },
        { ETag: '"faq-v2"' },
      );
    }
    return jsonResponse(404, {});
  }) as typeof fetch;

  try {
    const apiSvc = new HttpApiDefinitionService("http://localhost:8080");
    await apiSvc.deleteApiDefinition("api-1", {
      etag: '"etag-a"',
      force: true,
    });
    assert.equal(seen[0].ifMatch, '"etag-a"');
    assert.deepEqual(seen[0].body, { force: true });

    const faqSvc = new HttpFaqService("http://localhost:8080");
    const created = await faqSvc.createFaqVariant("faq-1", {
      locale: "en-US",
      question: "How?",
      audience: "Customer",
      answer: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "p1",
            content: [{ type: "text", text: "Hello" }],
          },
        ],
      },
    });
    assert.equal(seen[1].method, "POST");
    assert.ok(seen[1].url.endsWith("/faqs/faq-1/variants"));
    assert.equal(created.etag, '"faq-v2"');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("FixtureTrashService supports seeding, restore, purge and empty trash across Space, FAQ and API", async () => {
  const trashSvc = new FixtureTrashService();
  trashSvc.seedSpaceTrash({
    spaceId: "space-1",
    projectId: "proj-1",
    documents: [
      {
        documentId: "doc-del-1",
        spaceId: "space-1",
        projectId: "proj-1",
        slug: "old-doc",
        title: "Old Doc",
        parentNodeId: null,
        deletedFromParentNodeId: "folder-missing",
        variantCount: 1,
        locales: ["zh-CN"],
        deletedAt: "2026-11-26T08:00:00Z",
        deletedBy: "user-1",
        etag: '"d-etag-1"',
        authorization: {
          principalId: "user-1",
          organizationId: "org-1",
          projectId: "proj-1",
          spaceId: "space-1",
          role: "administrator",
        },
      },
    ],
    variants: [],
  });

  const restoredDoc = await trashSvc.restoreDocument("doc-del-1", '"d-etag-1"');
  assert.equal(restoredDoc.value.documentId, "doc-del-1");
  const afterDoc = await trashSvc.listSpaceTrash("space-1");
  assert.equal(afterDoc.documents.length, 0);

  trashSvc.seedApiTrash({
    projectId: "proj-1",
    items: [
      {
        apiDefinitionId: "api-del-1",
        projectId: "proj-1",
        slug: "orders",
        name: "Orders API",
        lifecycle: "active",
        revisionCount: 2,
        deletedAt: "2026-11-26T09:00:00Z",
        deletedBy: "user-1",
        etag: '"a-etag-1"',
        authorization: {
          principalId: "user-1",
          organizationId: "org-1",
          projectId: "proj-1",
          spaceId: null,
          role: "administrator",
        },
      },
    ],
  });
  const emptyApi = await trashSvc.emptyProjectApiDefinitionTrash("proj-1");
  assert.equal(emptyApi.purgedCount, 1);
  const apiAfter = await trashSvc.listProjectApiDefinitionTrash("proj-1");
  assert.equal(apiAfter.items.length, 0);
});

test("trash formatters & project routes handle promote/cascade adjacent selection, fallback locale, slugReallocated and space trash URLs", () => {
  const spaceRoute = parseProjectHash("#/projects/p1/spaces/s1/trash");
  assert.equal(spaceRoute.projectKey, "p1");
  assert.equal(spaceRoute.route, "spaces");
  assert.equal(spaceRoute.spaceId, "s1");
  assert.equal(spaceRoute.spaceTab, "trash");
  assert.equal(
    buildSpaceWorkspaceHash("p1", "s1", { tab: "trash" }),
    "/projects/p1/spaces/s1/trash",
  );

  const nodes = [
    {
      nodeId: "n1",
      kind: "document",
      documentId: "d1",
      parentNodeId: null,
      position: 1,
      title: "Intro",
      variants: [
        {
          locale: "zh-CN",
          title: "Intro",
          editorialState: "draft",
          approvedRevision: null,
          reviewRevision: null,
        },
      ],
    },
    {
      nodeId: "n2",
      kind: "document",
      documentId: "d2",
      parentNodeId: "n1",
      position: 2,
      title: "Child",
      variants: [
        {
          locale: "zh-CN",
          title: "Child",
          editorialState: "draft",
          approvedRevision: null,
          reviewRevision: null,
        },
      ],
    },
    {
      nodeId: "n3",
      kind: "document",
      documentId: "d3",
      parentNodeId: "n2",
      position: 3,
      title: "Grandchild",
      variants: [
        {
          locale: "zh-CN",
          title: "Grandchild",
          editorialState: "draft",
          approvedRevision: null,
          reviewRevision: null,
        },
      ],
    },
    {
      nodeId: "n4",
      kind: "document",
      documentId: "d4",
      parentNodeId: null,
      position: 4,
      title: "Next Root",
      variants: [
        {
          locale: "zh-CN",
          title: "Next Root",
          editorialState: "draft",
          approvedRevision: null,
          reviewRevision: null,
        },
      ],
    },
  ] as unknown as SpaceTreeNodeItem[];
  const descendants = collectDescendantDocumentIds(nodes, "n1");
  assert.deepEqual([...descendants].sort(), ["d1", "d2", "d3"]);

  // Promote keeps d2/d3 as valid remaining targets; cascade removes them and picks sibling d4.
  assert.equal(
    computeNextDocumentAfterDelete(nodes, "d1", "promote")?.documentId,
    "d4",
  );
  assert.equal(
    computeNextDocumentAfterDelete(nodes, "d1", "cascade")?.documentId,
    "d4",
  );

  assert.equal(
    pickFallbackLocaleAfterDelete(["zh-CN", "ja-JP"], "zh-CN"),
    "zh-CN",
  );
  assert.equal(pickFallbackLocaleAfterDelete([], "zh-CN"), null);

  assert.match(
    restoreDocumentFeedbackMessage(
      {
        documentId: "d1",
        projectId: "p1",
        spaceId: "s1",
        slug: "guide-2",
        parentNodeId: null,
        restoredParentNodeId: null,
        position: 1,
        ancestorPath: [],
        variants: [],
        slugReallocated: true,
        authorization: {
          principalId: "u1",
          organizationId: "org-1",
          projectId: "p1",
          spaceId: "s1",
          role: "editor",
        },
      },
      { title: "Guide", deletedFromParentNodeId: "folder-1" },
    ),
    /根目录/,
  );
  assert.match(
    restoreApiFeedbackMessage({
      apiDefinitionId: "a1",
      projectId: "p1",
      slug: "orders-2",
      name: "Orders API",
      description: "",
      lifecycle: "active",
      revisionCount: 1,
      latestRevision: null,
      ownerUserId: null,
      ownerTeamId: null,
      createdAt: "2026-11-26T00:00:00Z",
      updatedAt: "2026-11-26T10:00:00Z",
      slugReallocated: true,
      authorization: {
        principalId: "u1",
        organizationId: "org-1",
        projectId: "p1",
        spaceId: null,
        role: "administrator",
      },
    }),
    /orders-2/,
  );
  assert.equal(
    spaceTrashCount({
      spaceId: "s1",
      projectId: "p1",
      documents: [{} as never],
      variants: [{} as never, {} as never],
    }),
    3,
  );
  assert.equal(
    faqTrashCount({
      projectId: "p1",
      faqs: [{} as never],
      variants: [],
    }),
    1,
  );
  assert.equal(
    apiTrashCount({
      projectId: "p1",
      items: [{} as never, {} as never],
    }),
    2,
  );
});

test("EmptyTrashDialog, DeleteVariantModal & SpaceTrashTab enforce permission hiding, phrase confirmation & default-locale warning", () => {
  const spaceTrashSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/spaces/SpaceTrashTab.tsx",
    ),
    "utf8",
  );
  assert.match(spaceTrashSrc, /已删除文档（/);
  assert.match(spaceTrashSrc, /已删除语种（/);
  assert.match(spaceTrashSrc, /清空回收站/);
  assert.match(spaceTrashSrc, /canWrite/);
  assert.match(spaceTrashSrc, /skippedCount/);
  assert.match(spaceTrashSrc, /restoreDocumentFeedbackMessage/);

  const confirmDialogsSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/trash/TrashConfirmDialogs.tsx",
    ),
    "utf8",
  );
  assert.match(confirmDialogsSrc, /const CONFIRM_PHRASE = "清空回收站"/);
  assert.match(confirmDialogsSrc, /confirmInput\.trim\(\) === CONFIRM_PHRASE/);
  assert.match(confirmDialogsSrc, /ConfirmAction/);
  assert.match(confirmDialogsSrc, /fallbackFocusElement/);

  const deleteVariantSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/trash/DeleteVariantModal.tsx",
    ),
    "utf8",
  );
  assert.match(deleteVariantSrc, /isDefaultLocale/);
  assert.match(deleteVariantSrc, /这是默认语言/);
  assert.match(deleteVariantSrc, /approvedRevision/);

  const docEditorSrc = documentEditorSource(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/DocumentEditor.tsx",
    ),
  );
  assert.match(docEditorSrc, /至少保留 1 个活跃语种/);
  assert.match(docEditorSrc, /已删除语言（/);
  assert.match(docEditorSrc, /DeleteDocumentModal/);
  assert.match(docEditorSrc, /DeleteVariantModal/);

  const faqEditorSrc = fs.readFileSync(
    path.join(repoRoot, "apps/admin-web/src/components/faqs/FaqEditorView.tsx"),
    "utf8",
  );
  assert.match(faqEditorSrc, /最后一个语言版本不可删除/);
  assert.match(faqEditorSrc, /已删除语言（/);
  assert.match(faqEditorSrc, /DeleteFaqModal/);
  assert.match(faqEditorSrc, /DeleteVariantModal/);
});

test("deletion UI views obey safety invariants: zero window.confirm, focus restorer, promote/cascade, force checkbox & slugReallocated", () => {
  const files = [
    "apps/admin-web/src/components/trash/DeleteDocumentModal.tsx",
    "apps/admin-web/src/components/trash/DeleteVariantModal.tsx",
    "apps/admin-web/src/components/trash/TrashConfirmDialogs.tsx",
    "apps/admin-web/src/components/spaces/SpaceTrashTab.tsx",
    "apps/admin-web/src/components/spaces/SpaceTreePanel.tsx",
    "apps/admin-web/src/components/editor/DocumentEditor.tsx",
    "apps/admin-web/src/components/documents/DocumentTable.tsx",
    "apps/admin-web/src/components/documents/DocumentManagementView.tsx",
    "apps/admin-web/src/components/shell/DocumentDeepLinkResolver.tsx",
    "apps/admin-web/src/components/faqs/FaqManagementView.tsx",
    "apps/admin-web/src/components/faqs/FaqEditorView.tsx",
    "apps/admin-web/src/components/api/ApiDefinitionManagementView.tsx",
    "apps/admin-web/src/components/api/ApiDefinitionDetailView.tsx",
  ];
  for (const rel of files) {
    const src = documentEditorSource(path.join(repoRoot, rel));
    assert.equal(
      src.includes("window.confirm"),
      false,
      `${rel} must not call window.confirm`,
    );
  }
  const spaceWorkspaceSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/spaces/SpaceWorkspaceView.tsx",
    ),
    "utf8",
  );
  assert.match(spaceWorkspaceSrc, /DeleteDocumentModal/);
  assert.match(spaceWorkspaceSrc, /SpaceTrashTab/);
  assert.equal(
    spaceWorkspaceSrc.includes("etag={deleteDocTarget.etag}"),
    false,
    "SpaceWorkspaceView must not pass space_nodes etag as the document etag to DeleteDocumentModal",
  );

  const deleteModalSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/trash/DeleteDocumentModal.tsx",
    ),
    "utf8",
  );
  assert.match(deleteModalSrc, /promote/);
  assert.match(deleteModalSrc, /cascade/);
  assert.match(deleteModalSrc, /force-unbind-checkbox/);
  assert.match(deleteModalSrc, /fallbackFocusElement/);

  const deepLinkSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/shell/DocumentDeepLinkResolver.tsx",
    ),
    "utf8",
  );
  assert.match(deepLinkSrc, /该文档已移入回收站/);
  assert.match(deepLinkSrc, /立即还原/);
  assert.match(deepLinkSrc, /前往空间回收站/);

  const apiMgmtSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/api/ApiDefinitionManagementView.tsx",
    ),
    "utf8",
  );
  assert.match(apiMgmtSrc, /restoreApiFeedbackMessage/);
  assert.match(apiMgmtSrc, /slugReallocated/);
  assert.match(apiMgmtSrc, /EmptyTrashDialog/);
  assert.equal(
    apiMgmtSrc.includes("<TabsTrigger"),
    false,
    "ApiDefinitionManagementView view switcher must not leave dangling aria-controls without TabsContent",
  );
  const faqMgmtSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/faqs/FaqManagementView.tsx",
    ),
    "utf8",
  );
  assert.equal(
    faqMgmtSrc.includes('ariaLabel: "FAQ 视图切换"') &&
      faqMgmtSrc.includes("viewTabs={"),
    true,
    "FaqManagementView view switcher must use ViewTabs with accessible ariaLabel and no dangling aria-controls",
  );
});
