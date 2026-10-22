// P2-T015 — HttpDocumentService: the T003 document management aggregate list
// reads the real Core aggregate through the formal OpenAPI 0.11.0 operations
// (listProjectDocuments / listSpaces / listCollections / listProjectVersions /
// createDocument). No new contract operation, no fabricated calibers: fields
// the contract does not provide (summary, owner display name, timestamps) stay
// empty and are rendered as explicit unavailable states by the view.
import test from "node:test";
import assert from "node:assert/strict";
import {
  HttpDocumentService,
  documentHttpError,
  adaptCoreDocumentToItem,
} from "../services/documentService.ts";
import type { CoreDocument } from "../services/coreApiTypes.ts";

const AUTH = {
  principalId: "user-admin",
  organizationId: "org-1",
  projectId: "project-airplm",
  spaceId: null,
  role: "administrator" as const,
};

function coreDocument(overrides: Partial<CoreDocument> = {}): CoreDocument {
  return {
    documentId: "doc-1",
    projectId: "project-airplm",
    spaceId: "space-guide",
    ownerUserId: "user-admin",
    membership: {
      collectionIds: ["col-guide", "col-ops"],
      primaryCollectionId: "col-guide",
    },
    variants: [
      {
        locale: "zh-CN",
        title: "接入与鉴权说明",
        editorialState: "in_review",
        approvedRevision: null,
        reviewRevision: 3,
        audience: "Customer",
        applicableProductVersionIds: ["pv-2"],
      },
      {
        locale: "en-US",
        title: "Access & Auth Guide",
        editorialState: "draft",
        approvedRevision: null,
        reviewRevision: null,
        audience: "Partner",
        applicableProductVersionIds: [],
      },
    ],
    authorization: AUTH,
    ...overrides,
  };
}

const SPACES = [
  {
    spaceId: "space-guide",
    projectId: "project-airplm",
    name: "用户指南",
    lifecycle: "active" as const,
    authorization: AUTH,
  },
];

const COLLECTIONS = [
  {
    collectionId: "col-guide",
    spaceId: "space-guide",
    projectId: "project-airplm",
    parentId: null,
    name: "快速指南",
  },
  {
    collectionId: "col-ops",
    spaceId: "space-guide",
    projectId: "project-airplm",
    parentId: null,
    name: "运维手册",
  },
];

const VERSIONS = [
  { versionId: "pv-1", key: "v2.1", name: "LTS" },
  { versionId: "pv-2", key: "v3.0", name: "Current" },
];

interface RecordedCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  // deno-lint-ignore no-explicit-any
  body?: any;
}

test("HttpDocumentService: aggregate list reads the real contract operations with permission-safe payloads", async () => {
  const calls: RecordedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    calls.push({
      method,
      url,
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    const path = new URL(url, "http://x").pathname;
    if (path === "/api/v1/projects/project-airplm")
      return json({
        projectId: "project-airplm",
        organizationId: "org-1",
        name: "AirPLM",
        lifecycle: "active",
        defaultLocale: "zh-CN",
        defaultProductVersionId: "pv-2",
        authorization: AUTH,
      });
    if (path === "/api/v1/projects/project-airplm/documents")
      return json({ items: [coreDocument()], nextCursor: null });
    if (path === "/api/v1/projects/project-airplm/spaces")
      return json({ items: SPACES, nextCursor: null });
    if (path === "/api/v1/projects/project-airplm/versions")
      return json({ items: VERSIONS, nextCursor: null });
    if (path === "/api/v1/spaces/space-guide/collections")
      return json({ items: COLLECTIONS, nextCursor: null });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  try {
    const http = new HttpDocumentService("/api/v1", () => ({
      Authorization: "Bearer list-token",
    }));
    const result = await http.listDocuments("project-airplm");

    // 单行一标识 + 多语言聚合 + 集合归属（Primary 标识）
    assert.equal(result.documents.length, 1);
    const row = result.documents[0];
    assert.equal(row.id, "doc-1");
    assert.equal(row.spaceName, "用户指南");
    assert.deepEqual(row.locales, ["zh-CN", "en-US"]);
    assert.equal(row.collections.length, 2);
    assert.equal(row.collections.find((c) => c.isPrimary)?.name, "快速指南");
    // 行内首要 variant 取 Project defaultLocale（zh-CN），版本 id 映射为展示 key
    assert.equal(row.title, "接入与鉴权说明");
    assert.equal(row.editorialState, "in_review");
    assert.deepEqual(row.applicableVersions, ["v3.0"]);
    // 不发明统计：摘要 / 负责人显示名与团队 / 更新时间戳如实留空
    assert.equal(row.summary, "");
    assert.equal(row.ownerName, "user-admin");
    assert.equal(row.ownerTeam, "");
    assert.equal(row.lastUpdated, "");
    assert.equal(row.lastUpdatedBy, "");
    // 态势统计覆盖授权可见全集，不受临时筛选影响（T003 冻结口径）
    assert.equal(result.summary.total, 1);
    assert.equal(result.summary.inReview, 1);

    const listCall = calls.find(
      (c) => c.method === "GET" && c.url.includes("/documents?"),
    );
    assert(listCall, "listProjectDocuments must be called");
    assert.equal(listCall.headers.authorization, "Bearer list-token");
    assert(listCall.url.includes("limit=100"), "pagination uses limit=100");
    const versionCall = calls.find((c) =>
      c.url.includes("/projects/project-airplm/versions"),
    );
    assert(versionCall, "listProjectVersions feeds the version key mapping");
    const collectionCall = calls.find((c) =>
      c.url.includes("/spaces/space-guide/collections"),
    );
    assert(collectionCall, "collection names resolve via listCollections");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HttpDocumentService: my-documents caliber is ownerUserId === requesting principal", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://x").pathname;
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    if (path === "/api/v1/projects/project-airplm")
      return json({
        projectId: "project-airplm",
        organizationId: "org-1",
        name: "AirPLM",
        lifecycle: "active",
        defaultLocale: "zh-CN",
        defaultProductVersionId: null,
        authorization: AUTH,
      });
    if (path.endsWith("/documents"))
      return json({
        items: [
          coreDocument(),
          coreDocument({
            documentId: "doc-2",
            ownerUserId: null,
            variants: [
              {
                locale: "zh-CN",
                title: "未指定负责人的文档",
                editorialState: "draft",
                approvedRevision: null,
                reviewRevision: null,
              },
            ],
          }),
        ],
        nextCursor: null,
      });
    if (path.endsWith("/spaces"))
      return json({ items: SPACES, nextCursor: null });
    if (path.endsWith("/versions"))
      return json({ items: VERSIONS, nextCursor: null });
    if (path.includes("/collections"))
      return json({ items: COLLECTIONS, nextCursor: null });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  try {
    const http = new HttpDocumentService("/api/v1");
    const mine = await http.listDocuments("project-airplm", { view: "my" });
    assert.deepEqual(
      mine.documents.map((d) => d.id),
      ["doc-1"],
      "documents without an ownerUserId are not 'mine' (no fabricated ownership)",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HttpDocumentService: collection filter strictly requires a Space filter and timestamp views are honestly unavailable", async () => {
  const http = new HttpDocumentService("/api/v1");
  await assert.rejects(
    () =>
      http.listDocuments("project-airplm", {
        spaceId: "all",
        collectionId: "col-guide",
      }),
    /collectionId filter requires a specific spaceId/,
    "ADR-014: collection filter depends on a specific Space filter",
  );
  await assert.rejects(
    () => http.listDocuments("project-airplm", { view: "recent" }),
    /UNAVAILABLE_VIEW/,
    "the contract has no timestamp caliber: recent/stale_draft views must not fake data",
  );
});

test("HttpDocumentService: createDocument posts the formal CreateDocument body with Idempotency-Key", async () => {
  const calls: RecordedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    calls.push({
      method,
      url,
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    const path = new URL(url, "http://x").pathname;
    if (path === "/api/v1/projects/project-airplm")
      return json({
        projectId: "project-airplm",
        organizationId: "org-1",
        name: "AirPLM",
        lifecycle: "active",
        defaultLocale: "zh-CN",
        defaultProductVersionId: "pv-2",
        authorization: AUTH,
      });
    if (path === "/api/v1/spaces/space-guide/documents" && method === "POST")
      return json(
        coreDocument({
          documentId: "doc-new",
          variants: [
            {
              locale: "zh-CN",
              title: "闭环验收文档",
              editorialState: "draft",
              approvedRevision: null,
              reviewRevision: null,
              audience: "Customer",
              applicableProductVersionIds: ["pv-2"],
            },
          ],
        }),
        201,
      );
    if (path === "/api/v1/projects/project-airplm/spaces")
      return json({ items: SPACES, nextCursor: null });
    if (path === "/api/v1/projects/project-airplm/versions")
      return json({ items: VERSIONS, nextCursor: null });
    if (path === "/api/v1/spaces/space-guide/collections")
      return json({ items: COLLECTIONS, nextCursor: null });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  try {
    const http = new HttpDocumentService("/api/v1");
    const created = await http.createDocument({
      projectId: "project-airplm",
      spaceId: "space-guide",
      title: "闭环验收文档",
      locale: "zh-CN",
      audience: "customer",
    });
    assert.equal(created.id, "doc-new");
    assert.equal(created.editorialState, "draft");
    assert.equal(
      created.approvedRevision,
      null,
      "creation never creates a Revision",
    );

    const post = calls.find(
      (c) =>
        c.method === "POST" && c.url.includes("/spaces/space-guide/documents"),
    );
    assert(
      post,
      "createDocument must POST to the formal space-scoped operation",
    );
    const idem = post.headers["idempotency-key"];
    assert(
      idem && idem.length >= 16,
      "Idempotency-Key is required by contract",
    );
    assert.equal(
      post.body.audience,
      "Customer",
      "audience uses contract casing",
    );
    assert.deepEqual(post.body.membership, {
      collectionIds: [],
      primaryCollectionId: null,
    });
    assert.equal(post.body.body.schema, "kdoc");
    assert.equal(post.body.body.version, 1);
    assert(
      !("applicableProductVersionIds" in post.body),
      "omitting applicableProductVersionIds inherits the Project default (AGENTS 冻结规则)",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("documentHttpError: safe read semantics per status without leaking resources", () => {
  assert.equal(
    documentHttpError(401, null, "u").message.includes("连接 Core API"),
    true,
  );
  const forbidden = documentHttpError(403, { code: "FORBIDDEN" }, "u");
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.code, "FORBIDDEN");
  assert.equal(
    documentHttpError(404, null, "u").message.includes("同形 404"),
    true,
  );
  assert.equal(
    documentHttpError(422, null, "u").message.includes("集合筛选"),
    true,
  );
});

test("adaptCoreDocumentToItem: single row per identity, primary collection marked, honest unavailable calibers", () => {
  const item = adaptCoreDocumentToItem(
    coreDocument(),
    SPACES,
    COLLECTIONS,
    new Map(VERSIONS.map((v) => [v.versionId, v.key])),
    "zh-CN",
  );
  assert.equal(item.id, "doc-1");
  assert.equal(item.spaceName, "用户指南");
  assert.equal(item.collections.find((c) => c.isPrimary)?.id, "col-guide");
  assert.deepEqual(item.locales, ["zh-CN", "en-US"]);
  assert.equal(item.variants.length, 2);
  // Unknown version ids are kept as-is, never guessed into fixture keys
  const unknown = adaptCoreDocumentToItem(
    coreDocument({
      variants: [
        {
          locale: "zh-CN",
          title: "t",
          editorialState: "draft",
          approvedRevision: null,
          reviewRevision: null,
          applicableProductVersionIds: ["pv-unknown"],
        },
      ],
    }),
    SPACES,
    COLLECTIONS,
    new Map([["pv-2", "v3.0"]]),
    "zh-CN",
  );
  assert.deepEqual(unknown.applicableVersions, ["pv-unknown"]);
});
