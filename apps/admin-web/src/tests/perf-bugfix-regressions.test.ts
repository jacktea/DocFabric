import assert from "node:assert/strict";
import test from "node:test";
import { startAdaptivePoll } from "../utils/adaptivePoll.ts";
import { HttpSpaceService } from "../services/spaceService.ts";
import { HttpDocumentService } from "../services/documentService.ts";
import { clearHttpCache } from "../services/http.ts";

const AUTH = {
  principalId: "user-admin",
  organizationId: "org-1",
  projectId: "project-airplm",
  spaceId: null,
  role: "administrator" as const,
};

test("startAdaptivePoll: slow responses exceeding initialDelayMs never stall the timer chain", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = globalThis;
  try {
    const controller = new AbortController();
    let calls = 0;
    let stop: () => void = () => {};
    await new Promise<void>((resolve, reject) => {
      const guard = setTimeout(
        () => reject(new Error(`polling stalled after ${calls} calls`)),
        1500,
      );
      stop = startAdaptivePoll({
        signal: controller.signal,
        initialDelayMs: 10,
        maxDelayMs: 40,
        poll: async () => {
          calls += 1;
          // 故意让单次请求耗时 (35ms) 大于 initialDelayMs (10ms)
          await new Promise((r) => setTimeout(r, 35));
          if (calls >= 3) {
            clearTimeout(guard);
            resolve();
            return false;
          }
          return true;
        },
      });
    });
    stop();
    assert.equal(calls, 3);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test("HttpSpaceService.listSpaces: aggregate counts come from /spaces, never /tree or /documents", async () => {
  clearHttpCache();
  const paths: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    paths.push(url.pathname + url.search);
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    if (url.pathname === "/api/v1/projects/project-airplm/spaces") {
      return json({
        items: [
          {
            spaceId: "space-1",
            projectId: "project-airplm",
            name: "Guide",
            lifecycle: "active",
            authorization: AUTH,
          },
        ],
        nextCursor: null,
      });
    }
    if (url.pathname === "/api/v1/projects/project-airplm/documents") {
      return json({ items: [], nextCursor: null });
    }
    if (url.pathname === "/api/v1/spaces/space-1/tree") {
      throw new Error("unexpected /tree call when folder counts are disabled");
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  try {
    const svc = new HttpSpaceService("/api/v1");
    const shellRes = await svc.listSpaces("project-airplm", undefined, {
      includeCounts: false,
    });
    assert.equal(shellRes.spaces.length, 1);
    assert.equal(shellRes.summary.docsAvailable, false);
    assert.equal(shellRes.summary.foldersAvailable, false);
    assert.equal(
      paths.some((p) => p.includes("/documents") || p.includes("/tree")),
      false,
    );

    paths.length = 0;
    const gridRes = await svc.listSpaces("project-airplm", undefined, {
      includeCounts: true,
      includeFolderCounts: false,
    });
    assert.equal(gridRes.summary.docsAvailable, true);
    // Wave 1 `includeCounts=true` returns documentCount and folderCount in the
    // same /spaces response, so both aggregates are available without /tree.
    assert.equal(gridRes.summary.foldersAvailable, true);
    assert.equal(
      paths.some((p) => p.includes("/tree")),
      false,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HttpDocumentService.listDocuments: forwards spaceId and subtreeRootNodeId query parameters", async () => {
  const docRequests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    if (url.pathname === "/api/v1/projects/project-airplm") {
      return json({
        projectId: "project-airplm",
        organizationId: "org-1",
        name: "AirPLM",
        lifecycle: "active",
        defaultLocale: "zh-CN",
        authorization: AUTH,
      });
    }
    if (url.pathname === "/api/v1/projects/project-airplm/documents") {
      docRequests.push(url.search);
      return json({ items: [], nextCursor: null });
    }
    if (url.pathname === "/api/v1/projects/project-airplm/spaces") {
      return json({ items: [], nextCursor: null });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  try {
    const svc = new HttpDocumentService("/api/v1");
    await svc.listDocuments("project-airplm", {
      spaceId: "space-1",
      subtreeRootNodeId: "folder-1",
    });
    assert.equal(docRequests.length, 1);
    const sp = new URLSearchParams(docRequests[0]);
    assert.equal(sp.get("spaceId"), "space-1");
    assert.equal(sp.get("subtreeRootNodeId"), "folder-1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P8-T012 HttpSpaceService.listSpaces defaults to includeCounts=false and includeFolderCounts=false", async () => {
  clearHttpCache();
  const paths: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    paths.push(url.pathname);
    if (url.pathname === "/api/v1/projects/project-airplm/spaces") {
      return new Response(
        JSON.stringify({
          items: [
            {
              spaceId: "space-1",
              projectId: "project-airplm",
              name: "Guide",
              lifecycle: "active",
              authorization: AUTH,
            },
          ],
          nextCursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    throw new Error(
      `unexpected default listSpaces fanout call: ${url.pathname}`,
    );
  }) as typeof fetch;

  try {
    const svc = new HttpSpaceService("/api/v1");
    const res = await svc.listSpaces("project-airplm");
    assert.equal(res.spaces.length, 1);
    assert.deepEqual(paths, ["/api/v1/projects/project-airplm/spaces"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P8-T012 HttpDocumentService isolates space list cache per projectId and clears failures", async () => {
  const requestedProjects: string[] = [];
  let failP1Once = true;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    const m = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)(?:\/(.*))?$/);
    if (!m) return json({}, 404);
    const projectId = m[1];
    const sub = m[2] ?? "";
    if (sub === "") {
      return json({
        projectId,
        organizationId: "org-1",
        name: projectId,
        lifecycle: "active",
        defaultLocale: "zh-CN",
        authorization: AUTH,
      });
    }
    if (sub === "spaces") {
      requestedProjects.push(projectId);
      if (projectId === "p1" && failP1Once) {
        failP1Once = false;
        return new Response("boom", { status: 503 });
      }
      return json({
        items: [
          {
            spaceId: `spc-${projectId}`,
            projectId,
            name: `Space ${projectId}`,
            lifecycle: "active",
            authorization: AUTH,
          },
        ],
        nextCursor: null,
      });
    }
    if (sub === "documents") {
      return json({ items: [], nextCursor: null });
    }
    return json({}, 404);
  }) as typeof fetch;

  try {
    const svc = new HttpDocumentService("/api/v1");
    await assert.rejects(() => svc.listDocuments("p1"));
    // Failed first attempt must evict the failed promise so retrying p1 succeeds,
    // and p2 must resolve its own spaces instead of reusing p1's cache.
    const r1 = await svc.listDocuments("p1");
    const r2 = await svc.listDocuments("p2");
    assert.equal(r1.summary.total, 0);
    assert.equal(r2.summary.total, 0);
    assert.deepEqual(requestedProjects, ["p1", "p1", "p2"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P8-T012 startAdaptivePoll halts immediately on 401/403/404 and pauses while document.hidden", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { window?: unknown }).window = globalThis;

  const listeners = new Map<string, Set<() => void>>();
  let hidden = true;
  (globalThis as { document?: unknown }).document = {
    get hidden() {
      return hidden;
    },
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
  };

  try {
    let attempts = 0;
    let capturedError: unknown = null;
    const controller = new AbortController();
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: 10,
      maxDelayMs: 20,
      onError: (err) => {
        capturedError = err;
      },
      poll: async () => {
        attempts += 1;
        const err = Object.assign(new Error("HTTP 403 Forbidden"), {
          status: 403,
        });
        throw err;
      },
    });
    // While hidden, tick must not run immediately.
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(attempts, 0);

    // Becoming visible triggers one poll, catches 403, fires onError, and halts forever.
    hidden = false;
    for (const fn of listeners.get("visibilitychange") ?? []) fn();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(attempts, 1);
    assert.ok(capturedError instanceof Error);
    assert.equal((capturedError as { status?: number }).status, 403);
    stop();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
    if (prevDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = prevDocument;
    }
  }
});
