import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import {
  adaptCoreSpaceTreeNode,
  adaptCoreVariantSummary,
} from "../services/coreAdapters.ts";
import {
  clearHttpCache,
  createManagedCoreClient,
  managedFetch,
  requestJson,
  setHttpPrincipal,
  UNAUTHORIZED_EVENT,
} from "../services/http.ts";
import type * as ConsoleServicesModule from "../services/consoleServices.ts";
import type * as SearchServiceModule from "../services/searchService.ts";

const adminRoot = path.resolve(import.meta.dirname, "../..");

let viteServer: ViteDevServer | null = null;
let ssrDemoServices: {
  loadDemoServices(): Promise<unknown>;
};
let ssrConsoleServices: typeof ConsoleServicesModule;
let ssrSearchService: typeof SearchServiceModule;

before(async () => {
  viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  ssrDemoServices = (await viteServer.ssrLoadModule(
    "/src/services/demoServices.ts",
  )) as { loadDemoServices(): Promise<unknown> };
  ssrConsoleServices = (await viteServer.ssrLoadModule(
    "/src/services/consoleServices.ts",
  )) as typeof ConsoleServicesModule;
  ssrSearchService = (await viteServer.ssrLoadModule(
    "/src/services/searchService.ts",
  )) as typeof SearchServiceModule;
});

after(async () => {
  clearHttpCache();
  setHttpPrincipal(null);
  await viteServer?.close();
});

test("managedFetch enforces short timeout and disables timeout when timeoutMs is 0", async () => {
  const slowFetch: typeof fetch = (_input, init) =>
    new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        resolve(Response.json({ ok: true }));
      }, 45);
      init?.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(
            init.signal?.reason ?? new DOMException("Aborted", "AbortError"),
          );
        },
        { once: true },
      );
    });

  await assert.rejects(
    managedFetch(
      "https://example.test/api/v1/projects/p1/slow",
      {},
      { timeoutMs: 10, fetchImpl: slowFetch },
    ),
    (error: Error) => error.name === "TimeoutError",
  );

  const okRes = await managedFetch(
    "https://example.test/api/v1/projects/p1/slow-stream",
    {},
    { timeoutMs: 0, fetchImpl: slowFetch },
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { ok: true });
});

test("managedFetch deduplicates concurrent GET requests and clones responses independently", async () => {
  clearHttpCache();
  setHttpPrincipal("u-dedupe");
  let fetchCount = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const slowGet: typeof fetch = async () => {
    fetchCount += 1;
    await gate;
    return Response.json({ count: fetchCount, items: ["a", "b"] });
  };

  try {
    const p1 = managedFetch(
      "https://example.test/api/v1/projects/p1/spaces",
      {},
      { fetchImpl: slowGet },
    );
    const p2 = managedFetch(
      "https://example.test/api/v1/projects/p1/spaces",
      {},
      { fetchImpl: slowGet },
    );
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(fetchCount, 1);
    assert.notEqual(r1, r2);
    assert.deepEqual(await r1.json(), { count: 1, items: ["a", "b"] });
    assert.deepEqual(await r2.json(), { count: 1, items: ["a", "b"] });
  } finally {
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

test("managedFetch write invalidates requestJson TTL cache for the same scope", async () => {
  clearHttpCache();
  setHttpPrincipal("u-cache");
  let getCalls = 0;
  const calls: Array<{ method: string; url: string }> = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    calls.push({ method, url });
    if (method === "GET") {
      getCalls += 1;
      return Response.json({ version: getCalls });
    }
    return Response.json({ updated: true }, { status: 200 });
  }) as typeof fetch;

  try {
    const url = "https://example.test/api/v1/projects/p1/documents";
    const first = await requestJson<{ version: number }>(url, {
      cacheTtlMs: 30_000,
    });
    const second = await requestJson<{ version: number }>(url, {
      cacheTtlMs: 30_000,
    });
    assert.equal(first.data.version, 1);
    assert.equal(second.data.version, 1);
    assert.equal(getCalls, 1);

    await managedFetch(url, {
      method: "POST",
      body: JSON.stringify({ title: "New" }),
      headers: { "Content-Type": "application/json" },
    });

    const third = await requestJson<{ version: number }>(url, {
      cacheTtlMs: 30_000,
    });
    assert.equal(third.data.version, 2);
    assert.equal(getCalls, 2);
    assert.deepEqual(
      calls.map((c) => c.method),
      ["GET", "POST", "GET"],
    );
  } finally {
    globalThis.fetch = originalFetch;
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

test("createManagedCoreClient injects missing default headers without clobbering If-Match, Idempotency-Key, or body", async () => {
  let capturedRequest: Request | null = null;
  let capturedBody = "";

  const client = createManagedCoreClient({
    baseUrl: "https://example.test/api/v1",
    getHeaders: () => ({
      Authorization: "Bearer default-token",
      "X-Default-Header": "default-value",
      "If-Match": '"stale-default-etag"',
      "Idempotency-Key": "stale-default-key",
    }),
    fetchImpl: async (input) => {
      assert.ok(input instanceof Request);
      capturedRequest = input;
      capturedBody = await input.clone().text();
      return Response.json(
        { id: "wh-1", enabled: false },
        { status: 200, headers: { ETag: '"etag-2"' } },
      );
    },
  });

  const { response: patchResponse } = await client.PATCH(
    "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
    {
      params: {
        path: { projectId: "p1", subscriptionId: "wh-1" },
        header: { "If-Match": '"caller-etag-1"' },
      },
      headers: {
        "X-Custom-Header": "caller-custom",
      },
      body: { enabled: false },
    },
  );

  assert.equal(patchResponse.status, 200);
  assert.ok(capturedRequest);
  const patchReq = capturedRequest as Request;
  assert.equal(patchReq.headers.get("Authorization"), "Bearer default-token");
  assert.equal(patchReq.headers.get("X-Default-Header"), "default-value");
  assert.equal(patchReq.headers.get("X-Custom-Header"), "caller-custom");
  assert.equal(patchReq.headers.get("If-Match"), '"caller-etag-1"');
  assert.deepEqual(JSON.parse(capturedBody), { enabled: false });

  const { response: postResponse } = await client.POST(
    "/projects/{projectId}/webhook-subscriptions",
    {
      params: {
        path: { projectId: "p1" },
        header: { "Idempotency-Key": "caller-key-1" },
      },
      body: {
        name: "Release hook",
        channel: "webhook",
        targetUrl: "https://hooks.example.com/events",
        enabled: true,
      },
    },
  );

  assert.equal(postResponse.status, 200);
  const postReq = capturedRequest as Request;
  assert.equal(postReq.headers.get("Authorization"), "Bearer default-token");
  assert.equal(postReq.headers.get("Idempotency-Key"), "caller-key-1");
  assert.deepEqual(JSON.parse(capturedBody), {
    name: "Release hook",
    channel: "webhook",
    targetUrl: "https://hooks.example.com/events",
    enabled: true,
  });
});

test("managedFetch emits UNAUTHORIZED_EVENT on non-auth 401 responses", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const fakeWindow = new EventTarget() as unknown as Window & typeof globalThis;
  let unauthorizedCount = 0;
  fakeWindow.addEventListener(UNAUTHORIZED_EVENT, () => {
    unauthorizedCount += 1;
  });
  Object.defineProperty(globalThis, "window", {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });

  globalThis.fetch = (async () =>
    Response.json({ code: "UNAUTHORIZED" }, { status: 401 })) as typeof fetch;

  try {
    const res = await managedFetch("https://example.test/api/v1/projects/p1");
    assert.equal(res.status, 401);
    assert.equal(unauthorizedCount, 1);

    const requestNonAuthRes = await managedFetch(
      new Request("https://example.test/api/v1/projects/p1"),
    );
    assert.equal(requestNonAuthRes.status, 401);
    assert.equal(unauthorizedCount, 2);

    const requestAuthRes = await managedFetch(
      new Request("https://example.test/api/v1/auth/login", { method: "POST" }),
    );
    assert.equal(requestAuthRes.status, 401);
    assert.equal(unauthorizedCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  }
});

test("coreAdapters preserve hasUnapprovedChanges on variants and space tree nodes", () => {
  const adaptedVariant = adaptCoreVariantSummary({
    locale: "zh-CN",
    title: "指南",
    editorialState: "in_review",
    approvedRevision: 2,
    reviewRevision: 3,
    audience: "Public",
    hasUnapprovedChanges: true,
  });
  assert.equal(adaptedVariant.hasUnapprovedChanges, true);
  assert.equal(adaptedVariant.editorialState, "in_review");

  const withoutFlag = adaptCoreVariantSummary({
    locale: "en-US",
    title: "Guide",
    editorialState: "approved",
    approvedRevision: 1,
    reviewRevision: 1,
    audience: "Public",
  });
  assert.equal("hasUnapprovedChanges" in withoutFlag, false);

  const node = adaptCoreSpaceTreeNode({
    nodeId: "n-1",
    kind: "document",
    parentNodeId: "root",
    position: 1,
    etag: '"v1"',
    name: "guide",
    labels: { env: "guide" },
    slug: "guide",
    documentId: "doc-1",
    ownerUserId: "u-1",
    displayTitle: "指南",
    missingRequestedLocale: false,
    editorialState: "in_review",
    variants: [
      {
        locale: "zh-CN",
        title: "指南",
        editorialState: "in_review",
        approvedRevision: 1,
        reviewRevision: 2,
        audience: "Public",
        hasUnapprovedChanges: true,
      },
      {
        locale: "en-US",
        title: "Guide",
        editorialState: "approved",
        approvedRevision: 1,
        reviewRevision: 1,
        audience: "Internal",
        hasUnapprovedChanges: false,
      },
    ],
  });

  assert.equal(node.variants?.[0]?.hasUnapprovedChanges, true);
  assert.equal(node.variants?.[1]?.hasUnapprovedChanges, false);
});

test("projectSearchService returns fixture search in demo mode and HttpSearchService in live mode", async () => {
  await ssrDemoServices.loadDemoServices();
  const demoSearch = ssrSearchService.projectSearchService(true);
  const liveSearch = ssrSearchService.projectSearchService(false);
  assert.equal(demoSearch.demo, true);
  assert.equal(liveSearch.demo, false);
  assert.ok(liveSearch instanceof ssrSearchService.HttpSearchService);
});

test("ConsoleServicesProvider and useConsoleServices handle demo, live, override, and fallback modes", async () => {
  await ssrDemoServices.loadDemoServices();
  const { ConsoleServicesProvider, useConsoleServices } = ssrConsoleServices;

  function Probe({
    testId,
    demoOverride,
  }: {
    testId: string;
    demoOverride?: boolean;
  }) {
    const services = useConsoleServices(demoOverride);
    return React.createElement("span", {
      "data-probe": testId,
      "data-demo": String(services.demo),
      "data-doc-demo": String(services.document.demo),
      "data-search-demo": String(services.search.demo),
    });
  }

  const demoMarkup = renderToStaticMarkup(
    React.createElement(
      ConsoleServicesProvider,
      { demo: true },
      React.createElement(Probe, { testId: "in-demo" }),
      React.createElement(Probe, {
        testId: "override-live",
        demoOverride: false,
      }),
    ),
  );
  assert.match(
    demoMarkup,
    /data-probe="in-demo"[^>]*data-demo="true"[^>]*data-doc-demo="true"[^>]*data-search-demo="true"/,
  );
  assert.match(
    demoMarkup,
    /data-probe="override-live"[^>]*data-demo="false"[^>]*data-doc-demo="false"[^>]*data-search-demo="false"/,
  );

  const liveMarkup = renderToStaticMarkup(
    React.createElement(
      ConsoleServicesProvider,
      { demo: false },
      React.createElement(Probe, { testId: "in-live" }),
      React.createElement(Probe, {
        testId: "override-demo",
        demoOverride: true,
      }),
    ),
  );
  assert.match(
    liveMarkup,
    /data-probe="in-live"[^>]*data-demo="false"[^>]*data-doc-demo="false"[^>]*data-search-demo="false"/,
  );
  assert.match(
    liveMarkup,
    /data-probe="override-demo"[^>]*data-demo="true"[^>]*data-doc-demo="true"[^>]*data-search-demo="true"/,
  );

  const fallbackMarkup = renderToStaticMarkup(
    React.createElement(Probe, { testId: "no-provider" }),
  );
  assert.match(
    fallbackMarkup,
    /data-probe="no-provider"[^>]*data-demo="false"[^>]*data-doc-demo="false"[^>]*data-search-demo="false"/,
  );
});
