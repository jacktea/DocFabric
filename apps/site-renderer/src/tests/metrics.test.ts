import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RendererMetrics,
  assertNoMetricsPortConflict,
  createRendererMetricsRequestHandler,
  escapePrometheusLabelValue,
  formatPrometheusExposition,
  formatPrometheusNumber,
  maybeStartRendererMetricsServer,
  normalizeRendererMethod,
  normalizeRendererMode,
  parseMetricsAddress,
  rendererStatusClass,
  startRendererMetricsServer,
  startRendererMetricsServerFromEnv,
} from "../lib/metrics.ts";
import { RuntimeResolver } from "../lib/multiSiteCache.ts";

test("Prometheus exposition formatter escapes labels, emits histogram buckets and both values", () => {
  const text = formatPrometheusExposition([
    {
      kind: "counter",
      name: "test_counter_total",
      help: "line1\nline2\\x",
      labels: ["label"],
      series: new Map([
        [
          "k",
          {
            labels: { label: 'back\\slash "quote"\nnewline' },
            value: 3,
          },
        ],
      ]),
    },
    {
      kind: "histogram",
      name: "test_duration_seconds",
      help: "duration",
      labels: ["mode"],
      buckets: [0.1, 1],
      series: new Map([
        [
          "k",
          {
            labels: { mode: "public" },
            bucketCounts: [1, 2],
            sum: 0.3,
            count: 2,
          },
        ],
      ]),
    },
    {
      kind: "gauge",
      name: "test_gauge",
      help: "gauge",
      labels: [],
      series: new Map([["k", { labels: {}, value: 7 }]]),
    },
  ]);
  assert.match(
    text,
    /# HELP test_counter_total line1\\nline2\\\\x\n# TYPE test_counter_total counter\n/,
  );
  assert.match(
    text,
    /test_counter_total\{label="back\\\\slash \\"quote\\"\\nnewline"\} 3/,
  );
  assert.match(
    text,
    /test_duration_seconds_bucket\{mode="public",le="0.1"\} 1/,
  );
  assert.match(text, /test_duration_seconds_bucket\{mode="public",le="1"\} 2/);
  assert.match(
    text,
    /test_duration_seconds_bucket\{mode="public",le="\+Inf"\} 2/,
  );
  assert.match(text, /test_duration_seconds_sum\{mode="public"\} 0.3/);
  assert.match(text, /test_duration_seconds_count\{mode="public"\} 2/);
  assert.match(text, /test_gauge 7/);
  assert.equal(escapePrometheusLabelValue('a\\b"c\nd'), 'a\\\\b\\"c\\nd');
  assert.equal(formatPrometheusNumber(Infinity), "+Inf");
});

test("RendererMetrics exposes every Spec §4.2 core family with closed low-cardinality labels", () => {
  const metrics = new RendererMetrics();
  metrics.observeHttp("public", "get", "2xx", 0.04);
  metrics.observeHttp("https://secret.example/path", "WEIRD", "nope", 0.01);
  metrics.recordMaterializerCache("hit");
  metrics.recordMaterializerCache("not-a-result");
  metrics.observeMaterializerDuration(0.2);
  metrics.recordResolverCache("miss");
  metrics.recordResolverCache("bogus");
  metrics.recordCoreProxyError("search");
  metrics.recordCoreProxyError("https://evil.example");
  const text = metrics.render({ rssBytes: 12345, uptimeSeconds: 7.5 });
  for (const name of [
    "docfabric_renderer_http_requests_total",
    "docfabric_renderer_http_request_duration_seconds",
    "docfabric_renderer_materializer_cache_total",
    "docfabric_renderer_materializer_duration_seconds",
    "docfabric_renderer_resolver_cache_total",
    "docfabric_renderer_core_proxy_errors_total",
    "docfabric_renderer_process_resident_memory_bytes",
    "docfabric_renderer_process_uptime_seconds",
  ]) {
    assert.ok(text.includes(`# TYPE ${name} `), `missing ${name}`);
  }
  assert.ok(text.includes('mode="other",method="OTHER",status_class="other"'));
  assert.ok(text.includes('result="error"'));
  assert.ok(text.includes('target="resolve"'));
  assert.ok(
    text.includes("docfabric_renderer_process_resident_memory_bytes 12345"),
  );
  assert.ok(text.includes("docfabric_renderer_process_uptime_seconds 7.5"));
  assert.ok(!text.includes("secret.example"));
  assert.ok(!text.includes("evil.example"));
  assert.equal(normalizeRendererMode("control"), "control");
  assert.equal(normalizeRendererMethod("post"), "POST");
  assert.equal(normalizeRendererMethod("TRACE"), "OTHER");
  assert.equal(rendererStatusClass(404), "4xx");
  assert.equal(rendererStatusClass(0), "other");
});

test("parseMetricsAddress accepts host:port and rejects invalid addresses", () => {
  assert.deepEqual(parseMetricsAddress(":9464"), {
    host: "0.0.0.0",
    port: 9464,
  });
  assert.deepEqual(parseMetricsAddress("127.0.0.1:0"), {
    host: "127.0.0.1",
    port: 0,
  });
  assert.deepEqual(parseMetricsAddress("[::1]:9464"), {
    host: "::1",
    port: 9464,
  });
  for (const bad of ["", "localhost", ":99999", "host:abc"]) {
    assert.throws(() => parseMetricsAddress(bad));
  }
});

test("isolated renderer metrics listener enforces path, method, auth and no-store", async () => {
  const metrics = new RendererMetrics();
  metrics.recordResolverCache("hit");
  const server = await startRendererMetricsServer({
    addr: "127.0.0.1:0",
    token: "renderer-token",
    metrics,
  });
  try {
    const base = `http://${server.address()}`;
    let response = await fetch(`${base}/metrics`);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), "Bearer");
    assert.equal(response.headers.get("cache-control"), "no-store");

    response = await fetch(`${base}/metrics`, {
      headers: { authorization: "Bearer wrong" },
    });
    assert.equal(response.status, 401);

    response = await fetch(`${base}/metrics`, {
      headers: { authorization: "Bearer renderer-token" },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(
      response.headers.get("content-type") ?? "",
      /^text\/plain; version=0\.0\.4/,
    );
    const body = await response.text();
    assert.match(
      body,
      /docfabric_renderer_resolver_cache_total\{result="hit"\} 1/,
    );
    assert.match(body, /# TYPE docfabric_renderer_http_requests_total counter/);

    response = await fetch(`${base}/metrics`, {
      method: "HEAD",
      headers: { authorization: "Bearer renderer-token" },
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "");

    response = await fetch(`${base}/metrics`, {
      method: "POST",
      headers: { authorization: "Bearer renderer-token" },
    });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET, HEAD");

    response = await fetch(`${base}/other`, {
      headers: { authorization: "Bearer renderer-token" },
    });
    assert.equal(response.status, 404);
  } finally {
    await server.close();
  }
});

test("disabled metrics address starts no listener", async () => {
  const server = await startRendererMetricsServerFromEnv(
    new RendererMetrics(),
    {},
  );
  assert.equal(server, null);
  const handler = createRendererMetricsRequestHandler({
    metrics: new RendererMetrics(),
  });
  assert.equal(typeof handler, "function");
});

test("resolver cache instrumentation records hit/miss/error labels", async () => {
  const resolver = new RuntimeResolver({
    coreBaseUrl: "http://core.invalid",
    rendererSecret: "secret",
    ttlMs: 5_000,
    fetchImpl: (async () => {
      throw new Error("unreachable");
    }) as typeof fetch,
  });
  const before = new RendererMetrics();
  before.recordResolverCache("hit");
  const result = await resolver.resolve("docs.example.test", "/guide");
  assert.deepEqual(result, { available: false });
  // The global registry is shared; assert the counter family renders valid
  // rows after exercising the real resolver path.
  const { getRendererMetrics } = await import("../lib/metrics.ts");
  const text = getRendererMetrics().render({
    rssBytes: 1,
    uptimeSeconds: 1,
  });
  assert.match(
    text,
    /docfabric_renderer_resolver_cache_total\{result="error"\} \d+/,
  );
  assert.match(
    text,
    /docfabric_renderer_core_proxy_errors_total\{target="resolve"\} \d+/,
  );
});

test("metrics listener rejects port reuse with default 4321 or PORT and reports startup errors", async () => {
  const metrics = new RendererMetrics();
  assert.throws(
    () => assertNoMetricsPortConflict("0.0.0.0:4321", {}),
    /must not reuse/,
  );
  assert.throws(
    () => assertNoMetricsPortConflict(":8080", { PORT: "8080" }),
    /must not reuse/,
  );
  await assert.rejects(
    () =>
      startRendererMetricsServerFromEnv(metrics, {
        DOCFABRIC_METRICS_ADDR: "127.0.0.1:4321",
      }),
    /must not reuse/,
  );
  await assert.rejects(
    () =>
      startRendererMetricsServerFromEnv(metrics, {
        PORT: "9900",
        DOCFABRIC_METRICS_ADDR: "127.0.0.1:9900",
      }),
    /must not reuse/,
  );

  // Bind an ephemeral port first so the second start fails and invokes onStartError.
  const blocker = await startRendererMetricsServer({
    addr: "127.0.0.1:0",
    metrics,
  });
  try {
    const reported = await new Promise<unknown>((resolve) => {
      maybeStartRendererMetricsServer(
        metrics,
        { DOCFABRIC_METRICS_ADDR: blocker.address() },
        resolve,
      );
    });
    assert.ok(reported instanceof Error);
  } finally {
    await blocker.close();
  }
});

test("OIDC authorize and callback 5xx responses increment core_proxy_errors_total{target=auth}", async () => {
  const { handleAuthGateway } = await import("../lib/authGateway.ts");
  const { getRendererMetrics } = await import("../lib/metrics.ts");
  const readAuthErrorCount = (): number => {
    const text = getRendererMetrics().render({
      rssBytes: 1,
      uptimeSeconds: 1,
    });
    const match = text.match(
      /docfabric_renderer_core_proxy_errors_total\{target="auth"\}\s+(\d+)/,
    );
    return match ? Number(match[1]) : 0;
  };
  const before = readAuthErrorCount();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        type: "about:blank",
        title: "Unavailable",
        status: 503,
      }),
      { status: 503, headers: { "content-type": "application/problem+json" } },
    )) as typeof fetch;
  try {
    const baseCtx = {
      coreBaseUrl: "http://core.invalid",
      rendererSecret: "secret",
      siteId: "site-1",
      accessMode: "restricted" as const,
      organizationId: "org-1",
      mountPrefix: "",
    };
    const authorizeRes = await handleAuthGateway(
      {
        ...baseCtx,
        request: new Request(
          "http://docs.example.test/_auth/oidc/authorize?returnTo=/guide",
        ),
        requestUrl: new URL(
          "http://docs.example.test/_auth/oidc/authorize?returnTo=/guide",
        ),
      },
      "/_auth/oidc/authorize",
    );
    assert.equal(authorizeRes.status, 503);
    const callbackRes = await handleAuthGateway(
      {
        ...baseCtx,
        request: new Request(
          "http://docs.example.test/_auth/oidc/callback?code=x&state=y",
        ),
        requestUrl: new URL(
          "http://docs.example.test/_auth/oidc/callback?code=x&state=y",
        ),
      },
      "/_auth/oidc/callback",
    );
    assert.equal(callbackRes.status, 503);
    assert.equal(readAuthErrorCount(), before + 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
