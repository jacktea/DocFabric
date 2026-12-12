// P8-T016 — shared HTTP layer regressions:
// 1) same (principal, scope, url) GET is fetched once and shared in flight;
// 2) switching Project or principal never reads another scope's cache;
// 3) HttpDocumentService.loadSpacesFor recovers after a failed read and keeps a
//    per-Project promise map;
// 4) mutations / NAV_COUNTS_CHANGED_EVENT invalidate the exact resource keys.
import test from "node:test";
import assert from "node:assert/strict";
import {
  clearHttpCache,
  invalidateHttpCache,
  requestJson,
  setHttpPrincipal,
} from "../services/http.ts";
import { HttpProjectService } from "../services/projectService.ts";
import { HttpDocumentService } from "../services/documentService.ts";

const AUTH = {
  principalId: "user-admin",
  organizationId: "org-1",
  projectId: "project-airplm",
  spaceId: null,
  role: "administrator" as const,
};

function project(projectId: string) {
  return {
    projectId,
    organizationId: "org-1",
    name: projectId,
    lifecycle: "active",
    defaultLocale: "zh-CN",
    authorization: {
      ...AUTH,
      projectId,
      organizationId: projectId === "p2" ? "org-2" : "org-1",
    },
  };
}

interface Call {
  method: string;
  url: string;
}

function stubFetch(
  handler: (url: URL, method: string) => Response | Promise<Response>,
) {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = new URL(String(input), "http://console.test");
    calls.push({ method, url: `${url.pathname}${url.search}` });
    return handler(url, method);
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

function countedResponse(url: URL, projectId: string): Response {
  if (url.pathname === `/api/v1/projects/${projectId}/counts`) {
    return Response.json({
      projectId,
      spaces: projectId === "p1" ? 3 : 4,
      documents: projectId === "p1" ? 10 : 20,
      pendingReviewDocuments: 0,
      faqs: 0,
      snippets: 0,
      assets: 0,
      apiDefinitions: 0,
      sites: 0,
      members: 0,
    });
  }
  if (url.pathname === `/api/v1/projects/${projectId}`)
    return Response.json(project(projectId));
  return new Response("not found", { status: 404 });
}

test("P8-T016: concurrent GETs with the same principal/scope/url share one fetch", async () => {
  clearHttpCache();
  setHttpPrincipal("user-admin");
  const stub = stubFetch((url) => countedResponse(url, "p1"));
  try {
    const a = new HttpProjectService("/api/v1");
    const b = new HttpProjectService("/api/v1");
    const [first, second] = await Promise.all([
      a.getProject("p1"),
      b.getProject("p1"),
    ]);
    assert.equal(first.id, "p1");
    assert.equal(second.id, "p1");
    assert.equal(stub.calls.length, 1, stub.calls.map((c) => c.url).join(","));
  } finally {
    stub.restore();
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

test("P8-T016: a short TTL read is reused, then a Project-scoped mutation invalidates it", async () => {
  clearHttpCache();
  setHttpPrincipal("user-admin");
  const stub = stubFetch((url, method) => {
    if (method === "POST" && url.pathname.endsWith("/documents"))
      return Response.json({ documentId: "doc-1" }, { status: 201 });
    return countedResponse(url, "p1");
  });
  try {
    const service = new HttpProjectService("/api/v1");
    const first = await service.getProjectCounts("p1");
    assert.equal(first.documents, 10);
    await service.getProjectCounts("p1");
    // TTL cache: the second read does not hit the network.
    assert.equal(
      stub.calls.filter((c) => c.url.includes("/counts")).length,
      1,
      stub.calls.map((c) => c.url).join(","),
    );

    // A mutation inside the Project scope clears the cached counts.
    await requestJson("/api/v1/projects/p1/documents", {
      method: "POST",
      body: JSON.stringify({ name: "new" }),
    });
    const afterMutation = await service.getProjectCounts("p1");
    assert.equal(afterMutation.documents, 10);
    assert.equal(
      stub.calls.filter((c) => c.url.includes("/counts")).length,
      2,
      "counts must be refetched after a scoped mutation",
    );

    // NAV_COUNTS_CHANGED_EVENT uses the same exact-key invalidation.
    invalidateHttpCache({ projectId: "p1" }, "/counts");
    await service.getProjectCounts("p1");
    assert.equal(
      stub.calls.filter((c) => c.url.includes("/counts")).length,
      3,
      "targeted badge refresh must invalidate /counts only",
    );
  } finally {
    stub.restore();
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

test("P8-T016: switching Project or principal never reuses the other scope's cache", async () => {
  clearHttpCache();
  setHttpPrincipal("user-a");
  const stub = stubFetch((url) => countedResponse(url, "p1"));
  try {
    const p1 = await requestJson<{ documents: number }>(
      "/api/v1/projects/p1/counts",
      { cacheTtlMs: 5_000 },
    );
    assert.equal(p1.data.documents, 10);

    // Different Project: a different cache key and a different response.
    stub.restore();
    const stubP2 = stubFetch((url) => countedResponse(url, "p2"));
    try {
      const p2 = await requestJson<{ documents: number }>(
        "/api/v1/projects/p2/counts",
        { cacheTtlMs: 5_000 },
      );
      assert.equal(p2.data.documents, 20);
      assert.equal(stubP2.calls.length, 1, "p2 must be a real read");
    } finally {
      stubP2.restore();
    }

    setHttpPrincipal("user-b");
    const again = stubFetch((url) => countedResponse(url, "p1"));
    try {
      const p1AsB = await requestJson<{ documents: number }>(
        "/api/v1/projects/p1/counts",
        { cacheTtlMs: 5_000 },
      );
      assert.equal(p1AsB.data.documents, 10);
      assert.equal(
        again.calls.length,
        1,
        "a new principal must never reuse another principal's cache",
      );
    } finally {
      again.restore();
    }
  } finally {
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

test("P8-T016: loadSpacesFor recovers after failure and stays isolated per Project", async () => {
  clearHttpCache();
  setHttpPrincipal("user-admin");
  let spacesFail = true;
  let activeSpace = "";
  const stub = stubFetch((url) => {
    const projectId = url.pathname.match(/projects\/([^/]+)\/spaces/)?.[1];
    if (!projectId) return new Response("not found", { status: 404 });
    if (projectId === "p1" && spacesFail)
      return new Response(JSON.stringify({ code: "INTERNAL" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    activeSpace = projectId;
    return Response.json({
      items: [
        {
          spaceId: `space-${projectId}`,
          projectId,
          name: `Space ${projectId}`,
          slug: `space-${projectId}`,
          description: "",
          defaultAudience: "Customer",
          defaultLocale: null,
          ownerTeamId: null,
          ownerUserId: null,
          lifecycle: "active",
          authorization: AUTH,
        },
      ],
      nextCursor: null,
    });
  });
  try {
    const service = new HttpDocumentService("/api/v1");
    await assert.rejects(
      () => service.listSpaces("p1"),
      /HTTP 500|请求失败/,
      "the first read fails",
    );
    // The rejected promise must not be cached forever.
    spacesFail = false;
    const recovered = await service.listSpaces("p1");
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].id, "space-p1");

    const p2 = await service.listSpaces("p2");
    assert.equal(activeSpace, "p2");
    assert.equal(p2[0].id, "space-p2");
    // Switching back to p1 still serves p1's own (now successful) read.
    const p1Again = await service.listSpaces("p1");
    assert.equal(p1Again[0].id, "space-p1");

    // An already-aborted caller rejects without poisoning the shared result.
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      () => service.listSpaces("p1", aborted.signal),
      (err) => (err as Error).name === "AbortError",
    );
    const afterAbort = await service.listSpaces("p1");
    assert.equal(afterAbort[0].id, "space-p1");
  } finally {
    stub.restore();
    clearHttpCache();
    setHttpPrincipal(null);
  }
});
