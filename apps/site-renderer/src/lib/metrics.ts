// Pure TypeScript Prometheus Exposition 0.0.4 formatter and isolated internal
// /metrics listener for site-renderer. Zero third-party runtime dependencies:
// only Node built-ins (`node:crypto`, `node:http`) are used. The listener is
// never mounted on the public/administrative Astro port (4321) and is disabled
// by default unless DOCFABRIC_METRICS_ADDR is configured.

import crypto from "node:crypto";
import http from "node:http";

export type RendererRequestMode = "public" | "restricted" | "control" | "other";

type LabelValues = Record<string, string>;

interface CounterSeries {
  labels: LabelValues;
  value: number;
}

interface CounterFamily {
  kind: "counter";
  name: string;
  help: string;
  labels: string[];
  series: Map<string, CounterSeries>;
}

interface GaugeSeries {
  labels: LabelValues;
  value: number;
}

interface GaugeFamily {
  kind: "gauge";
  name: string;
  help: string;
  labels: string[];
  series: Map<string, GaugeSeries>;
}

interface HistogramSeries {
  labels: LabelValues;
  bucketCounts: number[];
  sum: number;
  count: number;
}

interface HistogramFamily {
  kind: "histogram";
  name: string;
  help: string;
  labels: string[];
  buckets: number[];
  series: Map<string, HistogramSeries>;
}

type MetricFamily = CounterFamily | GaugeFamily | HistogramFamily;

const DEFAULT_HTTP_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];
const DEFAULT_WORK_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30,
];

const METRIC_NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const LABEL_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function formatPrometheusNumber(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "+Inf";
  if (value === -Infinity) return "-Inf";
  return String(value);
}

export function escapePrometheusLabelValue(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll('"', '\\"');
}

export function escapePrometheusHelp(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n");
}

export function normalizeRendererMode(value: unknown): RendererRequestMode {
  switch (value) {
    case "public":
    case "restricted":
    case "control":
    case "other":
      return value;
    default:
      return "other";
  }
}

export function normalizeRendererMethod(value: unknown): string {
  const method = String(value ?? "")
    .trim()
    .toUpperCase();
  switch (method) {
    case "GET":
    case "POST":
    case "PUT":
    case "PATCH":
    case "DELETE":
    case "HEAD":
    case "OPTIONS":
      return method;
    default:
      return "OTHER";
  }
}

export function rendererStatusClass(status: number): string {
  if (status >= 100 && status <= 199) return "1xx";
  if (status >= 200 && status <= 299) return "2xx";
  if (status >= 300 && status <= 399) return "3xx";
  if (status >= 400 && status <= 499) return "4xx";
  if (status >= 500 && status <= 599) return "5xx";
  return "other";
}

function normalizeResult(value: string, allowed: readonly string[]): string {
  return allowed.includes(value) ? value : "error";
}

function serializeLabels(labels: LabelValues): string {
  const entries = Object.entries(labels);
  if (entries.length === 0) return "";
  const body = entries
    .map(
      ([name, value]) =>
        `${name}="${escapePrometheusLabelValue(String(value))}"`,
    )
    .join(",");
  return `{${body}}`;
}

function ensureValidMetricName(name: string): void {
  if (!METRIC_NAME_RE.test(name)) {
    throw new Error(`invalid Prometheus metric name ${JSON.stringify(name)}`);
  }
}

function ensureValidLabelNames(labels: readonly string[]): void {
  for (const label of labels) {
    if (!LABEL_NAME_RE.test(label)) {
      throw new Error(`invalid Prometheus label name ${JSON.stringify(label)}`);
    }
  }
}

function labelKey(labels: LabelValues): string {
  return JSON.stringify(
    Object.keys(labels)
      .sort()
      .map((name) => [name, labels[name]]),
  );
}

export function formatPrometheusExposition(
  families: readonly MetricFamily[],
): string {
  const lines: string[] = [];
  for (const family of families) {
    ensureValidMetricName(family.name);
    ensureValidLabelNames(family.labels);
    lines.push(`# HELP ${family.name} ${escapePrometheusHelp(family.help)}`);
    lines.push(`# TYPE ${family.name} ${family.kind}`);
    if (family.kind === "histogram") {
      for (const series of family.series.values()) {
        const baseLabels = series.labels;
        for (let i = 0; i < family.buckets.length; i += 1) {
          const bucketLabels = {
            ...baseLabels,
            le: formatPrometheusNumber(family.buckets[i]),
          };
          lines.push(
            `${family.name}_bucket${serializeLabels(bucketLabels)} ${formatPrometheusNumber(
              series.bucketCounts[i] ?? 0,
            )}`,
          );
        }
        const infLabels = { ...baseLabels, le: "+Inf" };
        lines.push(
          `${family.name}_bucket${serializeLabels(infLabels)} ${formatPrometheusNumber(
            series.count,
          )}`,
        );
        lines.push(
          `${family.name}_sum${serializeLabels(baseLabels)} ${formatPrometheusNumber(
            series.sum,
          )}`,
        );
        lines.push(
          `${family.name}_count${serializeLabels(baseLabels)} ${formatPrometheusNumber(
            series.count,
          )}`,
        );
      }
      continue;
    }
    for (const series of family.series.values()) {
      lines.push(
        `${family.name}${serializeLabels(series.labels)} ${formatPrometheusNumber(
          series.value,
        )}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

export class RendererMetrics {
  private readonly families = new Map<string, MetricFamily>();

  constructor() {
    this.counter(
      "docfabric_renderer_http_requests_total",
      "HTTP requests by renderer mode, normalized method and status class.",
      ["mode", "method", "status_class"],
    );
    this.histogram(
      "docfabric_renderer_http_request_duration_seconds",
      "HTTP request duration in seconds by renderer mode.",
      ["mode"],
      DEFAULT_HTTP_BUCKETS,
    );
    this.counter(
      "docfabric_renderer_materializer_cache_total",
      "Publication materializer cache results.",
      ["result"],
    );
    this.histogram(
      "docfabric_renderer_materializer_duration_seconds",
      "Publication materialization duration in seconds.",
      [],
      DEFAULT_WORK_BUCKETS,
    );
    this.counter(
      "docfabric_renderer_resolver_cache_total",
      "Runtime resolver cache results.",
      ["result"],
    );
    this.counter(
      "docfabric_renderer_core_proxy_errors_total",
      "Core proxy errors by closed target enum.",
      ["target"],
    );
    this.gauge(
      "docfabric_renderer_process_resident_memory_bytes",
      "Resident memory bytes.",
    );
    this.gauge(
      "docfabric_renderer_process_uptime_seconds",
      "Process uptime seconds.",
    );

    const modes: RendererRequestMode[] = [
      "public",
      "restricted",
      "control",
      "other",
    ];
    for (const mode of modes) {
      this.addCounterSeries(
        "docfabric_renderer_http_requests_total",
        {
          mode,
          method: "GET",
          status_class: "2xx",
        },
        0,
      );
      this.addHistogramSeries(
        "docfabric_renderer_http_request_duration_seconds",
        { mode },
      );
    }
    for (const result of ["hit", "miss", "error"]) {
      this.addCounterSeries(
        "docfabric_renderer_materializer_cache_total",
        { result },
        0,
      );
    }
    this.addHistogramSeries(
      "docfabric_renderer_materializer_duration_seconds",
      {},
    );
    for (const result of ["hit", "miss", "stale", "error"]) {
      this.addCounterSeries(
        "docfabric_renderer_resolver_cache_total",
        { result },
        0,
      );
    }
    for (const target of [
      "resolve",
      "publication",
      "payload",
      "resource",
      "search",
      "analytics",
      "ai_ask",
      "auth",
    ]) {
      this.addCounterSeries(
        "docfabric_renderer_core_proxy_errors_total",
        {
          target,
        },
        0,
      );
    }
  }

  private counter(name: string, help: string, labels: string[]): void {
    if (this.families.has(name)) return;
    ensureValidMetricName(name);
    ensureValidLabelNames(labels);
    this.families.set(name, {
      kind: "counter",
      name,
      help,
      labels: [...labels],
      series: new Map(),
    });
  }

  private gauge(name: string, help: string, labels: string[] = []): void {
    if (this.families.has(name)) return;
    ensureValidMetricName(name);
    ensureValidLabelNames(labels);
    this.families.set(name, {
      kind: "gauge",
      name,
      help,
      labels: [...labels],
      series: new Map(),
    });
  }

  private histogram(
    name: string,
    help: string,
    labels: string[],
    buckets: number[],
  ): void {
    if (this.families.has(name)) return;
    ensureValidMetricName(name);
    ensureValidLabelNames(labels);
    this.families.set(name, {
      kind: "histogram",
      name,
      help,
      labels: [...labels],
      buckets: [...buckets].sort((a, b) => a - b),
      series: new Map(),
    });
  }

  private orderedLabels(
    family: MetricFamily,
    labels: LabelValues,
  ): LabelValues {
    const ordered: LabelValues = {};
    for (const label of family.labels) {
      ordered[label] = String(labels[label] ?? "");
    }
    return ordered;
  }

  private addCounterSeries(
    name: string,
    labels: LabelValues,
    delta: number,
  ): void {
    const family = this.families.get(name);
    if (!family || family.kind !== "counter") return;
    const ordered = this.orderedLabels(family, labels);
    const key = labelKey(ordered);
    const existing = family.series.get(key);
    if (existing) {
      existing.value += delta;
      return;
    }
    family.series.set(key, { labels: ordered, value: delta });
  }

  private addHistogramSeries(
    name: string,
    labels: LabelValues,
  ): HistogramFamily | null {
    const family = this.families.get(name);
    if (!family || family.kind !== "histogram") return null;
    const ordered = this.orderedLabels(family, labels);
    const key = labelKey(ordered);
    let series = family.series.get(key);
    if (!series) {
      series = {
        labels: ordered,
        bucketCounts: new Array(family.buckets.length).fill(0),
        sum: 0,
        count: 0,
      };
      family.series.set(key, series);
    }
    return family;
  }

  private observeHistogram(
    name: string,
    labels: LabelValues,
    value: number,
  ): void {
    const family = this.addHistogramSeries(name, labels);
    if (!family) return;
    const ordered = this.orderedLabels(family, labels);
    const series = family.series.get(labelKey(ordered));
    if (!series) return;
    if (!Number.isFinite(value) || value < 0) value = 0;
    let bucketIndex = family.buckets.findIndex((upper) => value <= upper);
    if (bucketIndex === -1) bucketIndex = family.buckets.length;
    for (let i = bucketIndex; i < family.buckets.length; i += 1) {
      series.bucketCounts[i] = (series.bucketCounts[i] ?? 0) + 1;
    }
    series.count += 1;
    series.sum += value;
  }

  observeHttp(
    mode: string,
    method: string,
    statusClass: string,
    durationSeconds: number,
  ): void {
    const normalizedMode = normalizeRendererMode(mode);
    const normalizedMethod = normalizeRendererMethod(method);
    const normalizedStatus =
      statusClass === "1xx" ||
      statusClass === "2xx" ||
      statusClass === "3xx" ||
      statusClass === "4xx" ||
      statusClass === "5xx"
        ? statusClass
        : "other";
    this.addCounterSeries(
      "docfabric_renderer_http_requests_total",
      {
        mode: normalizedMode,
        method: normalizedMethod,
        status_class: normalizedStatus,
      },
      1,
    );
    this.observeHistogram(
      "docfabric_renderer_http_request_duration_seconds",
      { mode: normalizedMode },
      durationSeconds,
    );
  }

  recordMaterializerCache(result: string): void {
    this.addCounterSeries(
      "docfabric_renderer_materializer_cache_total",
      { result: normalizeResult(result, ["hit", "miss", "error"]) },
      1,
    );
  }

  observeMaterializerDuration(durationSeconds: number): void {
    this.observeHistogram(
      "docfabric_renderer_materializer_duration_seconds",
      {},
      durationSeconds,
    );
  }

  recordResolverCache(result: string): void {
    this.addCounterSeries(
      "docfabric_renderer_resolver_cache_total",
      { result: normalizeResult(result, ["hit", "miss", "stale", "error"]) },
      1,
    );
  }

  recordCoreProxyError(target: string): void {
    const normalized = [
      "resolve",
      "publication",
      "payload",
      "resource",
      "search",
      "analytics",
      "ai_ask",
      "auth",
    ].includes(target)
      ? target
      : "resolve";
    this.addCounterSeries(
      "docfabric_renderer_core_proxy_errors_total",
      { target: normalized },
      1,
    );
  }

  render(options?: { rssBytes?: number; uptimeSeconds?: number }): string {
    const rss = options?.rssBytes ?? process.memoryUsage().rss;
    const uptime = options?.uptimeSeconds ?? process.uptime();
    const rssFamily = this.families.get(
      "docfabric_renderer_process_resident_memory_bytes",
    );
    if (rssFamily && rssFamily.kind === "gauge") {
      rssFamily.series.clear();
      rssFamily.series.set(labelKey({}), {
        labels: {},
        value: Number.isFinite(rss) ? rss : 0,
      });
    }
    const uptimeFamily = this.families.get(
      "docfabric_renderer_process_uptime_seconds",
    );
    if (uptimeFamily && uptimeFamily.kind === "gauge") {
      uptimeFamily.series.clear();
      uptimeFamily.series.set(labelKey({}), {
        labels: {},
        value: Number.isFinite(uptime) ? uptime : 0,
      });
    }
    return formatPrometheusExposition([...this.families.values()]);
  }
}

let singletonMetrics: RendererMetrics | null = null;

export function getRendererMetrics(): RendererMetrics {
  if (!singletonMetrics) singletonMetrics = new RendererMetrics();
  return singletonMetrics;
}

export function parseMetricsAddress(raw: string): {
  host: string;
  port: number;
} {
  const addr = raw.trim();
  if (!addr) throw new Error("DOCFABRIC_METRICS_ADDR is empty");
  let host = "0.0.0.0";
  let portText = "";
  if (addr.startsWith("[")) {
    const end = addr.indexOf("]");
    if (end === -1 || addr[end + 1] !== ":") {
      throw new Error(
        `DOCFABRIC_METRICS_ADDR ${JSON.stringify(raw)} must be host:port`,
      );
    }
    host = addr.slice(1, end);
    portText = addr.slice(end + 2);
  } else {
    const index = addr.lastIndexOf(":");
    if (index === -1) {
      throw new Error(
        `DOCFABRIC_METRICS_ADDR ${JSON.stringify(raw)} must be host:port`,
      );
    }
    host = addr.slice(0, index) || "0.0.0.0";
    portText = addr.slice(index + 1);
  }
  if (!/^[0-9]+$/.test(portText)) {
    throw new Error(
      `DOCFABRIC_METRICS_ADDR ${JSON.stringify(raw)} has an invalid port`,
    );
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(
      `DOCFABRIC_METRICS_ADDR ${JSON.stringify(raw)} port is outside 0..65535`,
    );
  }
  return { host, port };
}

function bearerAuthorized(header: string | undefined, token: string): boolean {
  const value = (header ?? "").trim();
  const space = value.indexOf(" ");
  if (space <= 0) return false;
  const scheme = value.slice(0, space);
  const supplied = value.slice(space + 1).trim();
  if (!scheme.toLowerCase().startsWith("bearer") || scheme.length !== 6) {
    return false;
  }
  if (!supplied) return false;
  const expectedDigest = crypto.createHash("sha256").update(token).digest();
  const suppliedDigest = crypto.createHash("sha256").update(supplied).digest();
  return crypto.timingSafeEqual(expectedDigest, suppliedDigest);
}

export function createRendererMetricsRequestHandler(options: {
  metrics: RendererMetrics;
  token?: string;
}): http.RequestListener {
  const token = (options.token ?? "").trim();
  return (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const pathname = (() => {
      try {
        return new URL(req.url ?? "/", "http://localhost").pathname;
      } catch {
        return "/";
      }
    })();
    if (pathname !== "/metrics") {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("not found\n");
      return;
    }
    const method = (req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.statusCode = 405;
      res.setHeader("Allow", "GET, HEAD");
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("method not allowed\n");
      return;
    }
    if (token && !bearerAuthorized(req.headers.authorization, token)) {
      res.statusCode = 401;
      res.setHeader("WWW-Authenticate", "Bearer");
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("unauthorized\n");
      return;
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    if (method === "HEAD") {
      res.end();
      return;
    }
    res.end(options.metrics.render());
  };
}

export interface RunningRendererMetricsServer {
  readonly host: string;
  readonly port: number;
  address(): string;
  close(): Promise<void>;
}

export function startRendererMetricsServer(options: {
  addr: string;
  token?: string;
  metrics: RendererMetrics;
}): Promise<RunningRendererMetricsServer> {
  const { host, port } = parseMetricsAddress(options.addr);
  const server = http.createServer(
    createRendererMetricsRequestHandler({
      metrics: options.metrics,
      token: options.token,
    }),
  );
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      const address = server.address();
      const actualPort =
        address && typeof address === "object" ? address.port : port;
      const actualHost =
        address && typeof address === "object" ? address.address : host;
      resolve({
        host: actualHost,
        port: actualPort,
        address: () =>
          actualHost.includes(":") && !actualHost.startsWith("[")
            ? `[${actualHost}]:${actualPort}`
            : `${actualHost}:${actualPort}`,
        close: () =>
          new Promise<void>((resolveClose, rejectClose) => {
            server.close((error) => {
              if (error) rejectClose(error);
              else resolveClose();
            });
          }),
      });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

export function resolveMainRendererPort(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = (env.PORT ?? "").trim();
  if (!raw) return 4321;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return 4321;
  }
  return parsed;
}

export function assertNoMetricsPortConflict(
  addr: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const { port } = parseMetricsAddress(addr);
  const mainPort = resolveMainRendererPort(env);
  if (port !== 0 && port === mainPort) {
    throw new Error(
      `DOCFABRIC_METRICS_ADDR "${addr}" must not reuse the main site-renderer port ${mainPort}`,
    );
  }
}

export async function startRendererMetricsServerFromEnv(
  metrics: RendererMetrics,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RunningRendererMetricsServer | null> {
  const addr = (env.DOCFABRIC_METRICS_ADDR ?? "").trim();
  if (!addr) return null;
  assertNoMetricsPortConflict(addr, env);
  const token = (env.DOCFABRIC_METRICS_TOKEN ?? "").trim();
  return startRendererMetricsServer({ addr, token, metrics });
}

const METRICS_SERVER_STARTED = Symbol.for(
  "docfabric.site-renderer.metrics-server-started",
);

/** Starts the independent internal listener once per process when configured. */
export function maybeStartRendererMetricsServer(
  metrics: RendererMetrics = getRendererMetrics(),
  env: NodeJS.ProcessEnv = process.env,
  onStartError?: (error: unknown) => void,
): void {
  const addr = (env.DOCFABRIC_METRICS_ADDR ?? "").trim();
  if (!addr) return;
  assertNoMetricsPortConflict(addr, env);
  const state = globalThis as Record<symbol, boolean>;
  if (state[METRICS_SERVER_STARTED]) return;
  state[METRICS_SERVER_STARTED] = true;
  const handleError =
    onStartError ??
    ((error: unknown) => {
      console.error(
        "site-renderer metrics listener failed to start",
        error instanceof Error ? error.message : String(error),
      );
      process.exit(1);
    });
  startRendererMetricsServerFromEnv(metrics, env).catch(handleError);
}
