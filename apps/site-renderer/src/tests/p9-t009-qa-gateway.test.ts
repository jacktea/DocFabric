// P9-T009 tests: same-origin `/_gateway/ai/ask` SSE proxy, runtime `readerQaEnabled`
// gating (zero AI entry when disabled or in offline/static modes), Cmd/Ctrl+K
// fusion, `#blockId` citations, and the right-hand multi-turn QA drawer.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Window } from "happy-dom";
import { ensureSiteRendererBuild } from "./_build-cache.ts";
import { getRepositoryRoot, loadReaderSource } from "../lib/loader.ts";
import {
  itemsFromSearchResponse,
  searchResponseMode,
  type QuickSearchConfig,
} from "../lib/quickSearch.ts";
import { readerQuickSearchConfig } from "../lib/quickSearchServer.ts";
import {
  citationHref,
  loadQaSession,
  parseReaderQaSseStream,
  readerQaStorageKey,
  saveQaSession,
  trimQaMessages,
  type ReaderQaConfig,
  type ReaderQaMessage,
} from "../lib/readerQa.ts";
import {
  mountQuickSearch,
  mountReaderQaDrawer,
} from "../lib/readerInteractions.ts";
import { gatewayAiAskEndpoint } from "../lib/sameOriginGateway.ts";

const THEME = {
  brandPrimary: "#1A5E48",
  pageBackground: "#FFFFFF",
  bodyText: "#1A2821",
  bodyLink: "#1A5E48",
  sidebarBackground: "#EAEFEC",
  mutedText: "#516459",
  borderDivider: "#DBE2DD",
  containerBackground: "#F4F6F4",
};

const PUBLIC_QA_SITE = "site_qa_pub";
const PUBLIC_NO_AI_SITE = "site_no_ai";
const RESTRICTED_QA_SITE = "site_qa_sec";

function manifestFor(
  siteId: string,
  publicationId: string,
  name: string,
  mode: "public" | "restricted",
  template = "help-center",
) {
  return {
    schema: "publication",
    version: 3,
    publicationId,
    site: { siteId, projectId: "prj_1", name, access: { mode } },
    theme: {
      name: "default",
      presetKey: template,
      appearance: { colorMode: "light", brandSubtitle: name },
      tokens: { brandPrimary: "#1A5E48" },
    },
    locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
    navigation: [
      {
        targetLocale: "en",
        items: [
          {
            kind: "document",
            label: "Guide",
            target: { documentId: "doc_1" },
          },
        ],
      },
    ],
    documents: [
      {
        documentId: "doc_1",
        spaceId: "spc_1",
        revision: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: mode === "public" ? "Public" : "Internal",
        title: "Guide",
        route: "/en/v1/guide",
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "blk_intro",
              content: [{ type: "text", text: "Hello QA" }],
            },
          ],
        },
        bindings: { assets: [], snippets: [], documents: [], apis: [] },
      },
    ],
    snippets: [],
    faqs: [],
    apis: [],
    assets: [],
    excerpts: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
}

interface CapturedRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function httpRequest(
  port: number,
  requestPath: string,
  options: {
    method?: string;
    host?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const body = options.body;
    const headers: Record<string, string> = {
      host: options.host ?? "qa.example.test",
      ...options.headers,
    };
    if (body !== undefined) {
      headers["content-length"] = String(Buffer.byteLength(body));
    }
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: requestPath,
        method: options.method ?? "GET",
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

let activeTemplate = "help-center";
let core: http.Server;
let corePort = 0;
let renderer: ChildProcess | null = null;
let rendererPort = 0;
let cacheRoot = "";
const captured: CapturedRequest[] = [];

function startMockCore(): Promise<number> {
  return new Promise((resolve) => {
    core = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const url = new URL(
          req.url ?? "/",
          `http://${req.headers.host ?? "127.0.0.1"}`,
        );
        captured.push({
          method: req.method ?? "GET",
          path: `${url.pathname}${url.search}`,
          headers: req.headers,
          body,
        });

        const json = (
          status: number,
          payload: unknown,
          extraHeaders: Record<string, string> = {},
        ) => {
          res.writeHead(status, {
            "content-type": "application/json",
            ...extraHeaders,
          });
          res.end(JSON.stringify(payload));
        };

        if (url.pathname === "/api/v1/internal/runtime/resolve") {
          const p = url.searchParams.get("path") ?? "";
          if (p.startsWith("/s/noai")) {
            json(200, {
              matched: true,
              entrypointId: "ept_noai",
              siteId: PUBLIC_NO_AI_SITE,
              organizationId: "org_1",
              mountPrefix: "/s/noai",
              servingState: "serving",
              accessMode: "public",
              readerQaEnabled: false,
              activePublicationId: "pub_noai",
              activeBuildId: "bld_noai",
              canonicalBaseUrl: "http://qa.example.test/s/noai",
            });
            return;
          }
          if (p.startsWith("/s/secret")) {
            json(200, {
              matched: true,
              entrypointId: "ept_sec",
              siteId: RESTRICTED_QA_SITE,
              organizationId: "org_1",
              mountPrefix: "/s/secret",
              servingState: "serving",
              accessMode: "restricted",
              readerQaEnabled: true,
              activePublicationId: "pub_sec",
              activeBuildId: "bld_sec",
              canonicalBaseUrl: "http://qa.example.test/s/secret",
            });
            return;
          }
          if (p.startsWith("/s/help")) {
            json(200, {
              matched: true,
              entrypointId: "ept_pub",
              siteId: PUBLIC_QA_SITE,
              organizationId: "org_1",
              mountPrefix: "/s/help",
              servingState: "serving",
              accessMode: "public",
              readerQaEnabled: true,
              activePublicationId: "pub_pub",
              activeBuildId: "bld_pub",
              canonicalBaseUrl: "http://qa.example.test/s/help",
            });
            return;
          }
          if (p.startsWith("/s/tpl-")) {
            const tpl =
              p.slice("/s/tpl-".length).split("/")[0] || "help-center";
            const siteId = `site_tpl_${tpl}`;
            json(200, {
              matched: true,
              entrypointId: `ept_${tpl}`,
              siteId,
              organizationId: "org_1",
              mountPrefix: `/s/tpl-${tpl}`,
              servingState: "serving",
              accessMode: "public",
              readerQaEnabled: true,
              activePublicationId: `pub_${tpl}`,
              activeBuildId: `bld_${tpl}`,
              canonicalBaseUrl: `http://qa.example.test/s/tpl-${tpl}`,
            });
            return;
          }
          json(404, { code: "NOT_FOUND" });
          return;
        }

        const tplMatch = url.pathname.match(
          /^\/api\/v1\/public\/sites\/site_tpl_([^/]+)\/publication$/,
        );
        if (tplMatch) {
          const tpl = tplMatch[1];
          const siteId = `site_tpl_${tpl}`;
          json(200, {
            siteId,
            publicationId: `pub_${tpl}`,
            buildId: `bld_${tpl}`,
            manifest: manifestFor(
              siteId,
              `pub_${tpl}`,
              `Template ${tpl}`,
              "public",
              tpl,
            ),
            effectiveTheme: THEME,
          });
          return;
        }

        if (
          url.pathname === `/api/v1/public/sites/${PUBLIC_QA_SITE}/publication`
        ) {
          json(200, {
            siteId: PUBLIC_QA_SITE,
            publicationId: "pub_pub",
            buildId: "bld_pub",
            manifest: manifestFor(
              PUBLIC_QA_SITE,
              "pub_pub",
              "Help QA",
              "public",
              activeTemplate,
            ),
            effectiveTheme: THEME,
          });
          return;
        }

        if (
          url.pathname ===
          `/api/v1/public/sites/${PUBLIC_NO_AI_SITE}/publication`
        ) {
          json(200, {
            siteId: PUBLIC_NO_AI_SITE,
            publicationId: "pub_noai",
            buildId: "bld_noai",
            manifest: manifestFor(
              PUBLIC_NO_AI_SITE,
              "pub_noai",
              "No AI Site",
              "public",
              "help-center",
            ),
            effectiveTheme: THEME,
          });
          return;
        }

        if (
          url.pathname ===
          `/api/v1/public/sites/${RESTRICTED_QA_SITE}/publication`
        ) {
          const cookie = req.headers.cookie ?? "";
          if (!cookie.includes("docfabric_session=valid")) {
            json(401, { code: "UNAUTHENTICATED" });
            return;
          }
          json(200, {
            siteId: RESTRICTED_QA_SITE,
            publicationId: "pub_sec",
            buildId: "bld_sec",
            manifest: manifestFor(
              RESTRICTED_QA_SITE,
              "pub_sec",
              "Restricted QA",
              "restricted",
              "internal-knowledge",
            ),
            effectiveTheme: THEME,
          });
          return;
        }

        if (url.pathname.endsWith("/ai/ask")) {
          const siteId = url.pathname.split("/")[5];
          const parsed = JSON.parse(body || "{}") as { query?: string };

          if (siteId === RESTRICTED_QA_SITE) {
            const cookie = req.headers.cookie ?? "";
            const auth = req.headers.authorization ?? "";
            if (cookie.includes("docfabric_session=forbidden")) {
              json(403, { code: "FORBIDDEN", message: "forbidden secret" });
              return;
            }
            if (
              !cookie.includes("docfabric_session=valid") &&
              !auth.startsWith("Bearer ")
            ) {
              json(401, { code: "UNAUTHENTICATED", message: "login required" });
              return;
            }
          }

          if (siteId === PUBLIC_NO_AI_SITE) {
            json(403, { code: "AI_FEATURE_DISABLED", message: "disabled" });
            return;
          }

          if (parsed.query === "rate-limit") {
            json(
              429,
              { code: "AI_RATE_LIMITED", message: "slow down" },
              { "retry-after": "17", "x-ratelimit-remaining": "0" },
            );
            return;
          }

          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
          });
          res.write(
            `event: citations\ndata: ${JSON.stringify({
              citations: [
                {
                  index: 1,
                  kind: "document",
                  id: "doc_1",
                  title: "Guide",
                  headingPath: ["Overview", "Quick Start"],
                  blockId: "blk_intro",
                  route: "/en/v1/guide",
                  snippet: "Hello QA snippet",
                },
              ],
            })}\n\n`,
          );
          setTimeout(() => {
            res.write(
              `event: delta\ndata: ${JSON.stringify({ text: "根据文档 [1]，" })}\n\n`,
            );
            res.write(
              `event: delta\ndata: ${JSON.stringify({ text: "问答已启用。" })}\n\n`,
            );
            res.write(
              `event: done\ndata: ${JSON.stringify({ finishReason: "stop" })}\n\n`,
            );
            res.end();
          }, 15);
          return;
        }

        if (url.pathname.endsWith("/analytics/feedback")) {
          json(200, { helpfulCount: 3, notHelpfulCount: 0 });
          return;
        }

        json(404, { code: "NOT_FOUND" });
      });
    });
    core.listen(0, "127.0.0.1", () => {
      const addr = core.address();
      resolve(addr && typeof addr === "object" ? addr.port : 0);
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = http.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForRenderer(port: number): Promise<void> {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await httpRequest(port, "/_healthz");
      if (res.status === 200) return;
    } catch {
      // Waiting for startup.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("site-renderer did not become healthy");
}

before(async () => {
  corePort = await startMockCore();
  rendererPort = await freePort();
  const appDir = path.join(getRepositoryRoot(), "apps/site-renderer");
  cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p9-t009-"));
  const env = {
    ...process.env,
    DOCFABRIC_RENDERER_MODE: "multi-site",
    DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
    DOCFABRIC_RENDERER_SECRET: "p9-t009-renderer-secret",
    DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
    DOCFABRIC_RENDERER_CACHE_DIR: cacheRoot,
  };
  const outDir = ensureSiteRendererBuild({ mode: "multi-site" });
  renderer = spawn(process.execPath, [path.join(outDir, "server/entry.mjs")], {
    cwd: appDir,
    env: {
      ...env,
      PORT: String(rendererPort),
      HOST: "127.0.0.1",
    },
    stdio: "ignore",
  });
  renderer.on("error", () => {});
  await waitForRenderer(rendererPort);
});

after(async () => {
  renderer?.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 100));
  core?.close();
  if (cacheRoot) fs.rmSync(cacheRoot, { recursive: true, force: true });
});

test("same-origin /_gateway/ai/ask proxies public SSE, strips credentials, and hides internal ids", async () => {
  captured.length = 0;
  const res = await httpRequest(rendererPort, "/s/help/_gateway/ai/ask", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: "docfabric_session=should_strip",
      authorization: "Bearer should_strip",
    },
    body: JSON.stringify({ query: "如何接入？", locale: "en" }),
  });

  assert.equal(res.status, 200);
  assert.match(String(res.headers["content-type"]), /^text\/event-stream/i);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.match(res.body, /event: citations/);
  assert.match(res.body, /"blockId":"blk_intro"/);
  assert.match(res.body, /根据文档 \[1\]，/);
  assert.doesNotMatch(res.body, new RegExp(PUBLIC_QA_SITE));

  const upstream = captured.find((c) => c.path.includes("/ai/ask"));
  assert.ok(upstream);
  assert.equal(upstream.path, `/api/v1/public/sites/${PUBLIC_QA_SITE}/ai/ask`);
  assert.equal(upstream.headers.cookie, undefined);
  assert.equal(upstream.headers.authorization, undefined);
});

test("restricted /_gateway/ai/ask forwards credentials, sets private no-store + Vary, and enforces 401/403 zero leakage", async () => {
  captured.length = 0;

  // Unauthenticated 401
  const unauth = await httpRequest(rendererPort, "/s/secret/_gateway/ai/ask", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "secret?" }),
  });
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers["cache-control"], "no-store, private");
  assert.equal(unauth.headers["vary"], "Cookie, Authorization");
  assert.doesNotMatch(unauth.body, new RegExp(RESTRICTED_QA_SITE));
  assert.doesNotMatch(unauth.body, /login required/);

  // Forbidden 403
  const forbidden = await httpRequest(
    rendererPort,
    "/s/secret/_gateway/ai/ask",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "docfabric_session=forbidden",
      },
      body: JSON.stringify({ query: "secret?" }),
    },
  );
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.headers["cache-control"], "no-store, private");
  assert.doesNotMatch(forbidden.body, /forbidden secret/);

  // Authenticated Bearer 200
  const authed = await httpRequest(rendererPort, "/s/secret/_gateway/ai/ask", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer ok-token",
    },
    body: JSON.stringify({ query: "secret?" }),
  });
  assert.equal(authed.status, 200);
  assert.equal(authed.headers["cache-control"], "no-store, private");
  assert.equal(authed.headers["vary"], "Cookie, Authorization");
  assert.match(authed.body, /问答已启用/);

  const last = captured.at(-1);
  assert.equal(last?.headers.authorization, "Bearer ok-token");
});

test("429 forwards Retry-After and GET /_gateway/ai/ask returns 405", async () => {
  const rate = await httpRequest(rendererPort, "/s/help/_gateway/ai/ask", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "rate-limit" }),
  });
  assert.equal(rate.status, 429);
  assert.equal(rate.headers["retry-after"], "17");
  assert.equal(JSON.parse(rate.body).code, "AI_RATE_LIMITED");

  const getRes = await httpRequest(rendererPort, "/s/help/_gateway/ai/ask", {
    method: "GET",
  });
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.allow, "POST");
});

test("chunked /_gateway/ai/ask exceeding 64 KiB returns 413 and strips spoofed X-Forwarded-For", async () => {
  captured.length = 0;
  const smallRes = await httpRequest(rendererPort, "/s/help/_gateway/ai/ask", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.99",
    },
    body: JSON.stringify({ query: "hello", locale: "en" }),
  });
  assert.equal(smallRes.status, 200);
  const upstream = captured.find((c) => c.path.includes("/ai/ask"));
  assert.ok(upstream);
  assert.notEqual(
    upstream.headers["x-forwarded-for"],
    "203.0.113.99",
    "spoofed x-forwarded-for must not be forwarded",
  );

  const chunkedOversize = await new Promise<{ status: number; body: string }>(
    (resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: rendererPort,
          path: "/s/help/_gateway/ai/ask",
          method: "POST",
          headers: {
            host: "qa.example.test",
            "content-type": "application/json",
            "transfer-encoding": "chunked",
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      const piece = Buffer.alloc(8192, "x");
      for (let i = 0; i < 9; i += 1) {
        req.write(piece);
      }
      req.end();
    },
  );
  assert.equal(chunkedOversize.status, 413);
  assert.equal(JSON.parse(chunkedOversize.body).code, "PAYLOAD_TOO_LARGE");
});

test("HTML omits all AI hooks when readerQaEnabled=false or in external static / fixture mode", async () => {
  const noAiHtml = await httpRequest(rendererPort, "/s/noai/en/v1/guide");
  assert.equal(noAiHtml.status, 200);
  assert.doesNotMatch(noAiHtml.body, /data-qa-open/);
  assert.doesNotMatch(noAiHtml.body, /id="reader-qa-drawer"/);
  assert.doesNotMatch(noAiHtml.body, /data-quick-ask-ai/);
  assert.doesNotMatch(noAiHtml.body, /data-reader-qa-config/);
  assert.doesNotMatch(noAiHtml.body, new RegExp(PUBLIC_NO_AI_SITE));

  // External static / fixture mode never renders AI gateway endpoints
  const fixtureSource = loadReaderSource();
  const staticCfg = readerQuickSearchConfig(
    {
      ...fixtureSource,
      managed: false,
      readerQaEnabled: true,
    },
    "en",
  );
  assert.notEqual(staticCfg.qaEnabled, true);
});

test("HTML renders QA hooks with zero internal id leakage across templates when readerQaEnabled=true", async () => {
  for (const template of [
    "help-center",
    "developer-portal",
    "internal-knowledge",
    "partner-portal",
    "blank",
  ]) {
    const mount = `/s/tpl-${template}`;
    const htmlRes = await httpRequest(rendererPort, `${mount}/en/v1/guide`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.body, new RegExp(`data-template="${template}"`));
    assert.match(htmlRes.body, /data-qa-open/);
    assert.match(htmlRes.body, /id="reader-qa-drawer"/);
    assert.match(htmlRes.body, /data-quick-ask-ai/);
    assert.match(htmlRes.body, /data-reader-qa-config/);
    assert.doesNotMatch(htmlRes.body, new RegExp(`site_tpl_${template}`));
    assert.doesNotMatch(htmlRes.body, /coreBaseUrl/);
    assert.doesNotMatch(htmlRes.body, /127\.0\.0\.1/);
    const cfgMatch = htmlRes.body.match(
      /data-reader-qa-config>([^<]+)<\/script>/,
    );
    assert.ok(cfgMatch);
    const parsedCfg = JSON.parse(cfgMatch[1]) as ReaderQaConfig;
    assert.equal(parsedCfg.askEndpoint, gatewayAiAskEndpoint(mount));
    assert.equal(parsedCfg.scope, mount);
  }
});

test("pure QA & quick-search helpers map blockId anchors, headingPath, 5-turn retention, and SSE", async () => {
  // Search response -> QuickSearchItem includes #blockId and headingPath subtitle
  const hitItems = itemsFromSearchResponse({
    searchMode: "hybrid",
    items: [
      {
        kind: "document",
        title: "快速开始",
        headingPath: ["安装指南", "CLI 初始化"],
        blockId: "blk_cli",
        route: "/en/v1/guide",
        bodySnippet: "run init",
      },
    ],
  });
  assert.equal(hitItems.length, 1);
  assert.equal(hitItems[0].route, "/en/v1/guide#blk_cli");
  assert.equal(hitItems[0].subtitle, "安装指南 › CLI 初始化 · run init");
  assert.equal(
    searchResponseMode({ searchMode: "keyword_fallback" }),
    "keyword_fallback",
  );

  // Citation href safety
  assert.equal(
    citationHref("/s/docs", { route: "/en/guide", blockId: "blk_1" }),
    "/s/docs/en/guide#blk_1",
  );
  assert.equal(
    citationHref("/s/docs", { route: "https://evil.test/x", blockId: "blk_1" }),
    null,
  );

  // 5-round session retention (10 messages max) + scope isolation
  const turns: ReaderQaMessage[] = [];
  for (let i = 1; i <= 7; i += 1) {
    turns.push({ id: `u${i}`, role: "user", content: `Q${i}` });
    turns.push({ id: `a${i}`, role: "assistant", content: `A${i}` });
  }
  assert.equal(trimQaMessages(turns).length, 10);
  assert.equal(trimQaMessages(turns)[0].id, "u3");
  assert.equal(readerQaStorageKey("/s/a") !== readerQaStorageKey("/s/b"), true);

  // SSE stream parser handles chunk boundaries, citations, grounded_refusal
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(enc.encode('event: delta\ndata: {"text":"第一段"}\n\n'));
      ctrl.enqueue(
        enc.encode(
          'event: citations\ndata: {"citations":[{"index":1,"kind":"faq","id":"faq_1","title":"常见问答","headingPath":[],"route":"/en/faq","snippet":"说明"}]}\n\n',
        ),
      );
      ctrl.enqueue(
        enc.encode(
          'event: done\ndata: {"finishReason":"grounded_refusal"}\n\n',
        ),
      );
      ctrl.close();
    },
  });
  let deltaText = "";
  let refusalReason = "";
  let citeCount = 0;
  await parseReaderQaSseStream(stream, {
    onDelta: (t: string) => {
      deltaText += t;
    },
    onCitations: (c) => {
      citeCount = c.length;
    },
    onDone: (reason) => {
      refusalReason = reason;
    },
    onError: () => assert.fail("unexpected SSE error"),
  });
  assert.equal(deltaText, "第一段");
  assert.equal(citeCount, 1);
  assert.equal(refusalReason, "grounded_refusal");
});

test("happy-dom QA drawer & Cmd+K integration: 5-turn storage, abort, citations reveal, feedback, 401/429 & Esc", async () => {
  const win = new Window({ url: "https://docs.example.test/s/docs/en/guide" });
  const doc = win.document as unknown as Document;
  doc.body.innerHTML = `
    <header>
      <button type="button" data-quick-search-open>搜索</button>
      <button type="button" data-qa-open aria-controls="reader-qa-drawer" aria-expanded="false">向 AI 提问</button>
    </header>
    <main>
      <p id="blk_intro">目标段落</p>
    </main>
    <dialog id="quick-search">
      <input data-quick-search-input />
      <button type="button" data-quick-search-close>Esc</button>
      <div data-quick-search-results></div>
      <p data-quick-search-status></p>
      <span data-quick-search-mode hidden></span>
      <button type="button" data-quick-ask-ai>向 AI 提问</button>
      <a href="/s/docs/search" data-quick-search-full>完整检索</a>
    </dialog>
    <div class="reader-qa-backdrop" data-qa-backdrop hidden></div>
    <aside id="reader-qa-drawer" role="dialog" aria-labelledby="reader-qa-title" hidden>
      <h2 id="reader-qa-title">AI 知识问答</h2>
      <button type="button" data-qa-clear disabled>清空</button>
      <button type="button" data-qa-close>关闭</button>
      <div data-qa-messages></div>
      <p data-qa-status></p>
      <form data-qa-form>
        <textarea data-qa-input></textarea>
        <button type="button" data-qa-stop hidden>停止</button>
        <button type="submit" data-qa-submit>发送</button>
      </form>
    </aside>
    <p id="reader-toast" role="status"></p>
  `;

  // Polyfill showModal/close for happy-dom <dialog>
  const dialog = doc.getElementById(
    "quick-search",
  ) as unknown as HTMLDialogElement & {
    showModal: () => void;
    close: () => void;
  };
  dialog.showModal = () => dialog.setAttribute("open", "");
  dialog.close = () => dialog.removeAttribute("open");
  Object.defineProperty(win, "innerWidth", { value: 390, configurable: true });

  const revealedIds: string[] = [];
  let mode: "ok" | "401" | "429" | "hang" = "ok";
  const feedbackBodies: string[] = [];
  const fetchMock: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/analytics/feedback")) {
      feedbackBodies.push(String(init?.body ?? ""));
      return new Response(
        JSON.stringify({ helpfulVotes: 1, totalVotes: 1, helpfulRate: 1 }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (url.endsWith("/ai/ask")) {
      if (mode === "401") {
        return new Response(JSON.stringify({ code: "UNAUTHENTICATED" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      if (mode === "429") {
        return new Response(JSON.stringify({ code: "AI_RATE_LIMITED" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "9" },
        });
      }
      if (mode === "hang") {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        });
      }
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(
            enc.encode(
              'event: citations\ndata: {"citations":[{"index":1,"kind":"document","id":"doc_1","title":"指南","headingPath":["入门"],"blockId":"blk_intro","route":"/en/guide","snippet":"摘要"}]}\n\n',
            ),
          );
          c.enqueue(enc.encode('event: delta\ndata: {"text":"完整答案"}\n\n'));
          c.enqueue(
            enc.encode('event: done\ndata: {"finishReason":"stop"}\n\n'),
          );
          c.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }
    return new Response(
      JSON.stringify({
        total: 0,
        searchMode: "hybrid",
        items: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const qaCfg: ReaderQaConfig = {
    askEndpoint: "/s/docs/_gateway/ai/ask",
    feedbackEndpoint: "/s/docs/_gateway/analytics",
    mountPrefix: "/s/docs",
    locale: "en",
    scope: "/s/docs",
  };
  const qaHandle = mountReaderQaDrawer(doc, qaCfg, {
    locale: "zh-CN",
    fetchImpl: fetchMock,
    reveal: (el) => {
      if (el.id) revealedIds.push(el.id);
    },
  });
  assert.ok(qaHandle);

  const searchCfg: QuickSearchConfig = {
    mode: "gateway",
    endpoint: "/s/docs/_gateway/search",
    indexUrl: "",
    searchUrl: "/s/docs/search",
    mountPrefix: "/s/docs",
    locale: "en",
    qaEnabled: true,
    suggestions: [],
  };
  mountQuickSearch(doc, searchCfg, {
    locale: "zh-CN",
    fetchImpl: fetchMock,
    onAskAi: (q) => qaHandle.openWithQuery(q),
  });

  // Trigger "向 AI 提问" from Cmd+K palette
  const searchOpen = doc.querySelector<HTMLButtonElement>(
    "[data-quick-search-open]",
  )!;
  searchOpen.click();
  const qInput = doc.querySelector<HTMLInputElement>(
    "[data-quick-search-input]",
  )!;
  qInput.value = "安装步骤";
  doc.querySelector<HTMLButtonElement>("[data-quick-ask-ai]")!.click();

  const drawer = doc.getElementById("reader-qa-drawer")!;
  assert.equal(drawer.hasAttribute("hidden"), false);
  await new Promise((r) => setTimeout(r, 40));

  assert.match(doc.body.textContent ?? "", /安装步骤/);
  assert.match(doc.body.textContent ?? "", /完整答案/);
  const qaInput = doc.querySelector<HTMLTextAreaElement>("[data-qa-input]")!;
  const qaForm = doc.querySelector<HTMLFormElement>("[data-qa-form]")!;
  const citeLink = doc.querySelector<HTMLAnchorElement>("a[data-qa-citation]")!;
  assert.equal(citeLink.getAttribute("href"), "/s/docs/en/guide#blk_intro");
  citeLink.click();
  assert.deepEqual(revealedIds, ["blk_intro"]);
  // Mobile innerWidth 390 auto-closes drawer after same-page citation jump
  assert.equal(drawer.hasAttribute("hidden"), true);

  // Reopen via header button, click helpful feedback
  const qaOpener = doc.querySelector<HTMLButtonElement>("[data-qa-open]")!;
  qaOpener.click();
  doc.querySelector<HTMLButtonElement>('[data-qa-feedback="helpful"]')!.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(feedbackBodies.length, 1);
  assert.equal(
    doc
      .querySelector<HTMLButtonElement>('[data-qa-feedback="helpful"]')!
      .getAttribute("aria-pressed"),
    "true",
  );

  // Verify sessionStorage persistence for /s/docs
  assert.equal(
    loadQaSession(win.sessionStorage as unknown as Storage, "/s/docs").length,
    2,
  );

  // 429 Retry-After state
  mode = "429";
  qaInput.value = "再问一次";
  qaForm.dispatchEvent(
    new win.Event("submit", { cancelable: true }) as unknown as Event,
  );
  await new Promise((r) => setTimeout(r, 30));
  assert.match(doc.body.textContent ?? "", /9 秒后再试/);

  // 401 login button
  mode = "401";
  qaInput.value = "受限问题";
  qaForm.dispatchEvent(
    new win.Event("submit", { cancelable: true }) as unknown as Event,
  );
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(doc.querySelector("[data-qa-login]"));

  // Streaming abort preserves cancelled state
  mode = "hang";
  qaInput.value = "中止测试";
  qaForm.dispatchEvent(
    new win.Event("submit", { cancelable: true }) as unknown as Event,
  );
  await new Promise((r) => setTimeout(r, 15));
  doc.querySelector<HTMLButtonElement>("[data-qa-stop]")!.click();
  assert.match(doc.body.textContent ?? "", /已停止生成/);

  // Escape closes drawer
  doc.dispatchEvent(
    new win.KeyboardEvent("keydown", { key: "Escape" }) as unknown as Event,
  );
  assert.equal(drawer.hasAttribute("hidden"), true);
  saveQaSession(win.sessionStorage as unknown as Storage, "/s/other", []);
});
