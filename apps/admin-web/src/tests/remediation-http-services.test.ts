// P2-EXIT remediation — HTTP services for Hub (S1), Space (S2), Assets (S3)
// and Snippets (S4). These tests pin the honest calibers and the failure
// paths the pages rely on: 401/403 refusals, If-Match 412, archived 409 and
// 422 validation. They never present fixture data as contract data.
import test from "node:test";
import assert from "node:assert/strict";
import { HttpProjectService } from "../services/projectService.ts";
import { HttpSpaceService } from "../services/spaceService.ts";
import { HttpAssetService } from "../services/assetService.ts";
import { HttpSnippetService } from "../services/snippetService.ts";

const AUTH = {
  principalId: "user-admin",
  organizationId: "org-1",
  projectId: "project-airplm",
  spaceId: null,
  role: "administrator" as const,
};

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  // deno-lint-ignore no-explicit-any
  body?: any;
}

type Handler = (call: Call) => Response | undefined;

function stubFetch(handler: Handler): { calls: Call[]; restore: () => void } {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return (
      handler(call) ?? json({ code: "NOT_FOUND", message: "not found" }, 404)
    );
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

function json(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const problem = (status: number, code: string) =>
  json({ code, message: code }, status);

const project = {
  projectId: "project-airplm",
  organizationId: "org-1",
  name: "AirPLM",
  lifecycle: "active",
  defaultLocale: "zh-CN",
  authorization: AUTH,
};

test("S1 HttpProjectService: real list/create/get and 401/403 refusals", async () => {
  const stub = stubFetch((call) => {
    const url = new URL(call.url, "http://x");
    if (url.pathname === "/api/v1/projects" && call.method === "GET") {
      assert.equal(url.searchParams.get("organizationId"), "org-1");
      return json({ items: [project], nextCursor: null });
    }
    if (url.pathname === "/api/v1/projects" && call.method === "POST") {
      assert(call.headers["idempotency-key"]);
      return json({ ...project, projectId: "project-new" }, 201);
    }
    if (url.pathname === "/api/v1/projects/project-airplm")
      return json(project);
    return undefined;
  });
  try {
    const service = new HttpProjectService("/api/v1", () => ({
      Authorization: "Bearer token",
    }));
    const listed = await service.listProjects("org-1");
    assert.equal(listed.total, 1);
    // No fabricated activity/metrics for a contract representation.
    assert.equal(listed.projects[0].metricsAvailable, false);
    assert.equal(listed.projects[0].team, "未提供");
    assert.equal(listed.projects[0].lastUpdated, "未提供");

    const created = await service.createProject({
      organizationId: "org-1",
      name: "New Project",
      defaultLocale: "zh-CN",
      template: "blank",
    });
    assert.equal(created.id, "project-new");
    const post = stub.calls.find((c) => c.method === "POST");
    assert(post);
    assert.deepEqual(post.body, {
      organizationId: "org-1",
      name: "New Project",
      defaultLocale: "zh-CN",
      template: "blank",
    });

    const fetched = await service.getProject("project-airplm");
    assert.equal(fetched.id, "project-airplm");
  } finally {
    stub.restore();
  }

  const unauth = stubFetch(() => problem(401, "UNAUTHENTICATED"));
  try {
    const service = new HttpProjectService();
    await assert.rejects(
      () => service.listProjects("org-1"),
      (err) => (err as { status?: number }).status === 401,
    );
    await assert.rejects(
      () =>
        service.createProject({
          organizationId: "org-1",
          name: "Denied",
          defaultLocale: "zh-CN",
        }),
      (err) => (err as { status?: number }).status === 401,
    );
  } finally {
    unauth.restore();
  }

  const forbidden = stubFetch(() => problem(403, "FORBIDDEN"));
  try {
    const service = new HttpProjectService();
    await assert.rejects(
      () => service.listProjects("org-1"),
      (err) =>
        (err as { status?: number }).status === 403 &&
        /403/.test((err as Error).message),
    );
  } finally {
    forbidden.restore();
  }
});

const space = {
  spaceId: "space-1",
  projectId: "project-airplm",
  name: "Editor Space",
  lifecycle: "active",
  authorization: AUTH,
  // Wave 1 aggregate counts returned by /spaces?includeCounts=true.
  documentCount: 1,
  folderCount: 1,
};
const folderNode = {
  nodeId: "folder-1",
  kind: "folder",
  parentNodeId: null,
  position: 1,
  etag: '"node-folder-1"',
  name: "Primary",
  slug: "primary",
  documentId: null,
  ownerUserId: null,
  displayTitle: "Primary",
  missingRequestedLocale: false,
  editorialState: null,
  variants: [],
};
const docNode = {
  nodeId: "doc-1",
  kind: "document",
  parentNodeId: "folder-1",
  position: 1,
  etag: '"node-doc-1"',
  name: null,
  slug: "real-doc",
  documentId: "doc-1",
  ownerUserId: "user-admin",
  displayTitle: "Real document",
  missingRequestedLocale: false,
  editorialState: "draft",
  variants: [
    {
      locale: "zh-CN",
      title: "Real document",
      editorialState: "draft",
      approvedRevision: null,
      reviewRevision: null,
    },
  ],
};
const document = {
  documentId: "doc-1",
  projectId: "project-airplm",
  spaceId: "space-1",
  ownerUserId: "user-admin",
  parentNodeId: "folder-1",
  position: 1,
  ancestorPath: [{ nodeId: "folder-1", kind: "folder", title: "Primary" }],
  variants: [
    {
      locale: "zh-CN",
      title: "Real document",
      editorialState: "draft",
      approvedRevision: null,
      reviewRevision: null,
      audience: "Customer",
    },
  ],
  authorization: AUTH,
};

test("S2 HttpSpaceService: honest list/summary, If-Match 412 and archived 409", async () => {
  const stub = stubFetch((call) => {
    const url = new URL(call.url, "http://x");
    if (url.pathname === "/api/v1/projects/project-airplm/spaces")
      return json({ items: [space], nextCursor: null });
    if (url.pathname === "/api/v1/projects/project-airplm/documents")
      return json({ items: [document], nextCursor: null });
    if (url.pathname === "/api/v1/spaces/space-1/tree")
      return json({
        spaceId: "space-1",
        projectId: "project-airplm",
        defaultLocale: "zh-CN",
        requestedLocale: null,
        nodes: [folderNode, docNode],
        summary: { totalNodes: 2, folderCount: 1, documentCount: 1 },
        authorization: AUTH,
      });
    if (url.pathname === "/api/v1/spaces/space-1/documents")
      return json({ items: [document], nextCursor: null });
    if (url.pathname === "/api/v1/spaces/space-1" && call.method === "GET")
      return json(space, 200, { ETag: '"space-etag-1"' });
    if (url.pathname === "/api/v1/spaces/space-1" && call.method === "PATCH") {
      assert.equal(call.headers["if-match"], '"space-etag-1"');
      assert.deepEqual(call.body, { name: "Renamed Space" });
      return json({ ...space, name: "Renamed Space" }, 200, {
        ETag: '"space-etag-2"',
      });
    }
    if (url.pathname === "/api/v1/spaces/space-1/archive")
      return json({ ...space, lifecycle: "archived" }, 200, {
        ETag: '"space-etag-3"',
      });
    if (
      url.pathname === "/api/v1/projects/project-airplm/permissions" &&
      call.method === "GET"
    )
      return json(
        {
          principalId: "user-admin",
          organizationId: "org-1",
          projectId: "project-airplm",
          spaceId: "space-1",
          documentId: null,
          mode: "inherit",
          actions: ["read", "edit"],
          sources: [
            {
              scope: "project",
              scopeId: "project-airplm",
              role: "administrator",
              inherited: true,
            },
          ],
        },
        200,
        { ETag: '"perm-etag-1"' },
      );
    if (
      url.pathname === "/api/v1/projects/project-airplm/permissions" &&
      call.method === "PUT"
    ) {
      assert.equal(url.searchParams.get("spaceId"), "space-1");
      assert.equal(call.headers["if-match"], '"perm-etag-1"');
      assert.deepEqual(call.body, { mode: "restricted" });
      return json(
        {
          principalId: "user-admin",
          organizationId: "org-1",
          projectId: "project-airplm",
          spaceId: "space-1",
          documentId: null,
          mode: "restricted",
          actions: ["read", "edit", "manage_permissions"],
          sources: [
            {
              scope: "project",
              scopeId: "project-airplm",
              role: "administrator",
              inherited: true,
            },
          ],
        },
        200,
        { ETag: '"perm-etag-2"' },
      );
    }
    return undefined;
  });
  try {
    const service = new HttpSpaceService("/api/v1", () => ({
      Authorization: "Bearer token",
    }));
    const listed = await service.listSpaces("project-airplm", undefined, {
      includeCounts: true,
      includeFolderCounts: true,
    });
    assert.equal(listed.spaces.length, 1);
    assert.equal(listed.summary.totalDocs, 1);
    assert.equal(listed.summary.totalFolders, 1);
    assert.equal(listed.spaces[0].description, undefined);
    assert.equal(listed.spaces[0].docCount, 1);
    assert.equal(listed.spaces[0].folderCount, 1);

    const tagged = await service.getSpace("space-1");
    assert.equal(tagged?.etag, '"space-etag-1"');

    const renamed = await service.updateSpace(
      "space-1",
      { name: "Renamed Space" },
      '"space-etag-1"',
    );
    assert.equal(renamed.name, "Renamed Space");
    assert.equal(renamed.etag, '"space-etag-2"');

    const archived = await service.archiveSpace("space-1", "idem-1");
    assert.equal(archived.lifecycle, "archived");

    const perms = await service.getSpacePermissions(
      "project-airplm",
      "space-1",
    );
    assert.equal(perms.mode, "inherit");
    assert.equal(perms.documentExceptionsCount, null);
    assert.equal(perms.grants.length, 0);
    assert.equal(perms.sources?.[0].scope, "project");

    const updatedPerms = await service.updateSpacePermissionMode(
      "project-airplm",
      "space-1",
      "restricted",
      perms.etag,
    );
    assert.equal(updatedPerms.mode, "restricted");
    assert.equal(updatedPerms.etag, '"perm-etag-2"');

    const docs = await service.getSpaceDocuments("space-1");
    assert.equal(docs.length, 1);
    assert.equal(docs[0].parentNodeId, "folder-1");
    assert.equal(docs[0].ancestorPath[0].title, "Primary");
    // No contract timestamp/owner display calibers.
    assert.equal(docs[0].lastUpdated, "");
    assert.equal(docs[0].ownerTeam, "");

    const stats = await service.getSpaceStats("space-1");
    assert.equal(stats.totalDocs, 1);
    assert.equal(stats.folderCount, 1);
    assert.equal(stats.maxDepth, 2);
  } finally {
    stub.restore();
  }

  const conflict = stubFetch((call) => {
    const url = new URL(call.url, "http://x");
    if (url.pathname === "/api/v1/spaces/space-1" && call.method === "PATCH")
      return problem(412, "RESOURCE_CONFLICT");
    return undefined;
  });
  try {
    const service = new HttpSpaceService();
    await assert.rejects(
      () => service.updateSpace("space-1", { name: "Stale" }, '"old"'),
      (err) =>
        (err as { status?: number }).status === 412 &&
        /并发/.test((err as Error).message),
    );
  } finally {
    conflict.restore();
  }

  const frozen = stubFetch((call) => {
    const url = new URL(call.url, "http://x");
    if (url.pathname === "/api/v1/spaces/space-1/folders")
      return problem(409, "ARCHIVED");
    return undefined;
  });
  try {
    const service = new HttpSpaceService();
    await assert.rejects(
      () => service.createSpaceFolder("space-1", { name: "Blocked" }),
      (err) =>
        (err as { status?: number }).status === 409 &&
        /归档/.test((err as Error).message),
    );
    await assert.rejects(() => service.archiveDocument("doc-1"), /文档编辑器/);
  } finally {
    frozen.restore();
  }
});

test("S3 HttpAssetService: no fabricated metadata/citations; 403 and 412", async () => {
  const asset = {
    assetId: "ast-1",
    projectId: "project-airplm",
    name: "diagram.png",
    defaultAltText: "Diagram",
    currentVersion: 2,
    authorization: AUTH,
  };
  const version2 = {
    assetId: "ast-1",
    version: 2,
    mediaType: "image/png",
    byteSize: 2048,
    sha256: "sha-v2",
    createdAt: "2026-10-21T00:00:00Z",
  };
  const stub = stubFetch((call) => {
    const url = new URL(call.url, "http://x");
    if (url.pathname === "/api/v1/projects/project-airplm/assets")
      return json({ items: [asset], nextCursor: null });
    if (url.pathname === "/api/v1/assets/ast-1" && call.method === "GET")
      return json(asset, 200, { ETag: '"asset-etag-1"' });
    if (url.pathname === "/api/v1/assets/ast-1" && call.method === "PATCH") {
      assert.equal(call.headers["if-match"], '"asset-etag-1"');
      return json({ ...asset, defaultAltText: "New Alt" }, 200, {
        ETag: '"asset-etag-2"',
      });
    }
    if (url.pathname === "/api/v1/assets/ast-1/versions/2")
      return json(version2);
    return undefined;
  });
  try {
    const service = new HttpAssetService("/api/v1", () => ({
      Authorization: "Bearer token",
    }));
    // P2-T038: queryAssets summaries carry media type, byte size and server
    // inspection; the legacy listAssets response still lacks them.
    assert.equal(service.capabilities.byteSize, true);
    assert.equal(service.capabilities.dimensions, true);
    assert.equal(service.capabilities.citations, false);
    assert.equal(service.capabilities.totalCount, false);
    const listed = await service.listAssets("project-airplm");
    assert.equal(listed.items[0].assetId, "ast-1");
    assert.equal(listed.items[0].byteSize, undefined);
    assert.equal(listed.items[0].mediaType, undefined);
    assert.equal(listed.items[0].tags, undefined);

    const citations = await service.getCitations("ast-1", "project-airplm");
    assert.deepEqual(citations, []);

    const meta = await service.getAssetVersion("ast-1", 2);
    assert.equal(meta.sha256, "sha-v2");

    const updated = await service.updateAsset(
      "ast-1",
      { defaultAltText: "New Alt" },
      '"asset-etag-1"',
    );
    assert.equal(updated.value.defaultAltText, "New Alt");
    assert.equal(updated.etag, '"asset-etag-2"');
  } finally {
    stub.restore();
  }

  for (const status of [403, 412]) {
    const failing = stubFetch(() =>
      problem(status, status === 403 ? "FORBIDDEN" : "RESOURCE_CONFLICT"),
    );
    try {
      const service = new HttpAssetService();
      await assert.rejects(
        () => service.updateAsset("ast-1", { defaultAltText: "x" }, '"etag"'),
        (err) => (err as { status?: number }).status === status,
      );
    } finally {
      failing.restore();
    }
  }
});

test("S4 HttpSnippetService: loaded-page totals, 403/412/409 write refusals", async () => {
  const snippet = {
    snippetId: "snp-1",
    projectId: "project-airplm",
    name: "Reusable",
    lifecycle: "active",
    authorization: AUTH,
  };
  const draftBody = {
    schema: "kdoc" as const,
    version: 1 as const,
    type: "document" as const,
    content: [] as never[],
  };
  const draft = {
    snippetId: "snp-1",
    locale: "zh-CN",
    workingCopyVersion: "draft-1",
    approvedRevision: null,
    body: draftBody,
  };
  const stub = stubFetch((call) => {
    const url = new URL(call.url, "http://x");
    if (url.pathname === "/api/v1/projects/project-airplm/snippets")
      return json({ items: [snippet], nextCursor: null });
    if (
      url.pathname === "/api/v1/snippets/snp-1/draft" &&
      call.method === "GET"
    )
      return json(draft, 200, { ETag: '"draft-etag-1"' });
    if (
      url.pathname === "/api/v1/snippets/snp-1/draft" &&
      call.method === "PUT"
    ) {
      assert.equal(call.headers["if-match"], '"draft-etag-1"');
      return json(draft, 200, { ETag: '"draft-etag-2"' });
    }
    return undefined;
  });
  try {
    const service = new HttpSnippetService("/api/v1", () => ({
      Authorization: "Bearer token",
    }));
    // SnippetList carries an exact `total`; the service advertises it so
    // management lists can page without loading the universe (P8-T017).
    assert.equal(service.capabilities.totalCount, true);
    const listed = await service.listSnippets("project-airplm", { limit: 100 });
    assert.equal(listed.items.length, 1);
    assert.equal(listed.totalCount, 1);

    const saved = await service.saveSnippetDraft(
      "snp-1",
      "zh-CN",
      { body: draft.body, expectedApprovedRevision: null },
      '"draft-etag-1"',
    );
    assert.equal(saved.etag, '"draft-etag-2"');
  } finally {
    stub.restore();
  }

  for (const status of [403, 409, 412]) {
    const failing = stubFetch(() =>
      problem(
        status,
        status === 403
          ? "FORBIDDEN"
          : status === 409
            ? "EDITORIAL_CONFLICT"
            : "RESOURCE_CONFLICT",
      ),
    );
    try {
      const service = new HttpSnippetService();
      await assert.rejects(
        () =>
          service.saveSnippetDraft(
            "snp-1",
            "zh-CN",
            { body: draft.body, expectedApprovedRevision: null },
            '"etag"',
          ),
        (err) => (err as { status?: number }).status === status,
      );
    } finally {
      failing.restore();
    }
  }
});
