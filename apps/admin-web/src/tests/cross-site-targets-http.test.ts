// P3-T019 — HttpEditorService.listCrossSiteDocumentTargets reads the formal
// OpenAPI 0.64.0 jointly filtered target operation: locale is required, the
// optional filters and cursor are bound to the caller, and the response is an
// opaque page with no hidden counts. An invalid/expired cursor surfaces as a
// 400 so the picker can clear the page stack instead of mislabelling rows.
import test from "node:test";
import assert from "node:assert/strict";
import {
  EditorError,
  HttpEditorService,
  type CrossSiteDocumentTargetPage,
} from "../services/editorService.ts";

test("cross-site target read uses the formal operation and returns the opaque page", async () => {
  const calls: {
    url: string;
    headers: Record<string, string>;
    cache?: RequestCache;
    signal?: AbortSignal | null;
  }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
    calls.push({
      url: String(input),
      headers,
      cache: init?.cache,
      signal: init?.signal ?? null,
    });
    const page: CrossSiteDocumentTargetPage = {
      items: [
        {
          siteId: "site-1",
          siteName: "XA 帮助中心",
          documentId: "doc-1",
          documentTitle: "目标指南",
          spaceId: "space-1",
          spaceName: "Target",
          published: true,
        },
      ],
      nextCursor: null,
    };
    return new Response(JSON.stringify(page), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const service = new HttpEditorService("/api/v1");
    const signal = new AbortController().signal;
    const page = await service.listCrossSiteDocumentTargets(
      "project-airplm",
      {
        locale: "zh-CN",
        query: "目标",
        consumingSiteId: "site-2",
        cursor: "cursor-1",
      },
      signal,
    );
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].documentTitle, "目标指南");
    assert.equal(calls.length, 1);
    const url = new URL(calls[0].url, "http://x");
    assert.equal(
      url.pathname,
      "/api/v1/projects/project-airplm/cross-site-document-targets",
    );
    assert.equal(url.searchParams.get("locale"), "zh-CN");
    assert.equal(url.searchParams.get("query"), "目标");
    assert.equal(url.searchParams.get("consumingSiteId"), "site-2");
    assert.equal(url.searchParams.get("cursor"), "cursor-1");
    assert.equal(url.searchParams.get("limit"), "50");
    assert.equal(calls[0].cache, "no-store");
    assert(calls[0].signal, "reads carry an abort signal");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an invalid cursor surfaces as a 400 the picker can reset", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        type: "urn:docfabric:problem:invalid-cursor",
        title: "Cursor unavailable",
        status: 400,
        code: "INVALID_CURSOR",
        traceId: "trace-1",
      }),
      { status: 400, headers: { "Content-Type": "application/problem+json" } },
    )) as typeof fetch;
  try {
    const service = new HttpEditorService("/api/v1");
    await assert.rejects(
      () =>
        service.listCrossSiteDocumentTargets(
          "project-airplm",
          { locale: "zh-CN", query: "", cursor: "stale" },
          new AbortController().signal,
        ),
      (error: unknown) => error instanceof EditorError && error.status === 400,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
