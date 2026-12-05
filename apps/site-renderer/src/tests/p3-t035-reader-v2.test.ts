// P3-T035 acceptance: a real multi-site reader process serves Publication V1
// and V2 from a behaviour-real mock Core. V2 pages render frozen excerpt
// markers/popovers, unavailable excerpts stay neutral, document links follow
// their bindings, missing anchors degrade to text, restricted Sites keep their
// credential gate, and the retired `_docfabric` follow/arrive routes are gone.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ensureSiteRendererBuild } from "./_build-cache.ts";
import { getRepositoryRoot } from "../lib/loader.ts";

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

const V2_SITE = "site_v2";
const V2_PUBLICATION = "pub_v2";
const V2_BUILD = "bld_v2";
const RESTRICTED_SITE = "site_sec";
const RESTRICTED_PUBLICATION = "pub_sec";
const RESTRICTED_BUILD = "bld_sec";
const V1_SITE = "site_v1";
const V1_PUBLICATION = "pub_v1";
const V1_BUILD = "bld_v1";

const kdoc = (content: unknown[]) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

const paragraph = (id: string, content: unknown[]) => ({
  type: "paragraph",
  id,
  content,
});

const textNode = (text: string, marks?: unknown[]) => ({
  type: "text",
  text,
  ...(marks ? { marks } : {}),
});

function baseManifest(
  siteId: string,
  publicationId: string,
  name: string,
  mode: "public" | "restricted",
  version: 1 | 2,
  documents: unknown[],
) {
  return {
    schema: "publication",
    version,
    publicationId,
    site: { siteId, projectId: "prj_1", name, access: { mode } },
    theme: { name: "default", tokens: {} },
    locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
    productVersion: null,
    navigation: [{ targetLocale: "en", items: [] }],
    documents,
    snippets: [],
    faqs: [],
    apis: [],
    assets: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
}

const emptyBindings = { assets: [], snippets: [], documents: [], apis: [] };

const PUBLIC_MANIFEST = {
  ...baseManifest(V2_SITE, V2_PUBLICATION, "V2 Site", "public", 2, [
    {
      documentId: "guide",
      spaceId: "space_1",
      revision: 4,
      locale: { target: "en", actual: "en", fallback: false },
      audience: "Public",
      title: "Guide",
      route: "/en/v1/guide",
      body: kdoc([
        paragraph("p-1", [textNode("Guide body")]),
        paragraph("p-link", [
          textNode("Target guide", [
            {
              type: "documentLink",
              attrs: {
                occurrenceId: "occ-visible",
                documentId: "target",
                blockId: "anchor-1",
              },
            },
          ]),
        ]),
        paragraph("p-dangling", [
          textNode("Hidden target", [
            {
              type: "documentLink",
              attrs: { occurrenceId: "occ-hidden", documentId: "doc_hidden" },
            },
          ]),
        ]),
        paragraph("p-anchors", [
          textNode("Jump to intro", [
            { type: "link", attrs: { href: "#p-1" } },
          ]),
          textNode(" "),
          textNode("Jump to missing", [
            { type: "link", attrs: { href: "#missing-block" } },
          ]),
        ]),
        {
          type: "documentRef",
          id: "ref-ok",
          attrs: { documentId: "target", blockId: "anchor-1" },
        },
        {
          type: "documentRef",
          id: "ref-hidden",
          attrs: { documentId: "doc_hidden", blockId: "secret-block" },
        },
        {
          type: "documentRef",
          id: "ref-outside",
          attrs: { documentId: "elsewhere", blockId: "else-block" },
        },
      ]),
      bindings: {
        ...emptyBindings,
        documents: [
          {
            blockId: "p-link",
            occurrenceId: "occ-visible",
            documentId: "target",
            targetLocale: "en",
          },
          {
            blockId: "ref-ok",
            documentId: "target",
            targetLocale: "en",
          },
        ],
      },
    },
    {
      documentId: "target",
      spaceId: "space_1",
      revision: 2,
      locale: { target: "en", actual: "en", fallback: false },
      audience: "Public",
      title: "Target guide",
      route: "/en/v1/target",
      body: kdoc([paragraph("anchor-1", [textNode("Target anchor body")])]),
      bindings: emptyBindings,
    },
  ]),
  excerpts: [
    {
      sourceBlockId: "ref-ok",
      sourceLocale: "en",
      available: true,
      target: {
        documentId: "target",
        revision: 2,
        locale: { target: "en", actual: "en", fallback: false },
        title: "Target guide",
        blockId: "anchor-1",
        content: [paragraph("anchor-1", [textNode("Frozen target excerpt")])],
      },
    },
    {
      sourceBlockId: "ref-hidden",
      sourceLocale: "en",
      available: false,
    },
    {
      sourceBlockId: "ref-outside",
      sourceLocale: "en",
      available: true,
      target: {
        documentId: "elsewhere",
        revision: 7,
        locale: { target: "en", actual: "en", fallback: false },
        title: "Outside title",
        blockId: "else-block",
        content: [paragraph("else-block", [textNode("Outside frozen body")])],
      },
    },
  ],
};

const RESTRICTED_MANIFEST = {
  ...baseManifest(
    RESTRICTED_SITE,
    RESTRICTED_PUBLICATION,
    "Secret Site",
    "restricted",
    2,
    [
      {
        documentId: "secure-doc",
        spaceId: "space_sec",
        revision: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Internal",
        title: "Secure guide",
        route: "/en/v1/secure",
        body: kdoc([
          {
            type: "documentRef",
            id: "ref-sec",
            attrs: { documentId: "secret-target", blockId: "secret-block" },
          },
        ]),
        bindings: emptyBindings,
      },
    ],
  ),
  excerpts: [
    {
      sourceBlockId: "ref-sec",
      sourceLocale: "en",
      available: true,
      target: {
        documentId: "secret-target",
        revision: 5,
        locale: { target: "en", actual: "en", fallback: false },
        title: "Confidential excerpt",
        blockId: "secret-block",
        content: [
          paragraph("secret-block", [textNode("Restricted frozen body")]),
        ],
      },
    },
  ],
};

const LEGACY_MANIFEST = baseManifest(
  V1_SITE,
  V1_PUBLICATION,
  "Legacy Site",
  "public",
  1,
  [
    {
      documentId: "legacy-doc",
      spaceId: "space_1",
      revision: 1,
      locale: { target: "en", actual: "en", fallback: false },
      audience: "Public",
      title: "Legacy guide",
      route: "/en/v1/legacy",
      body: kdoc([
        {
          type: "documentRef",
          id: "ref-legacy",
          attrs: { documentId: "legacy-target" },
        },
      ]),
      bindings: {
        ...emptyBindings,
        documents: [
          {
            blockId: "ref-legacy",
            documentId: "legacy-target",
            targetLocale: "en",
          },
        ],
      },
    },
    {
      documentId: "legacy-target",
      spaceId: "space_1",
      revision: 1,
      locale: { target: "en", actual: "en", fallback: false },
      audience: "Public",
      title: "Legacy target",
      route: "/en/v1/legacy-target",
      body: kdoc([paragraph("legacy-p", [textNode("Legacy target body")])]),
      bindings: emptyBindings,
    },
  ],
);

const MANIFESTS: Record<
  string,
  { manifest: unknown; publicationId: string; buildId: string }
> = {
  [V2_SITE]: {
    manifest: PUBLIC_MANIFEST,
    publicationId: V2_PUBLICATION,
    buildId: V2_BUILD,
  },
  [RESTRICTED_SITE]: {
    manifest: RESTRICTED_MANIFEST,
    publicationId: RESTRICTED_PUBLICATION,
    buildId: RESTRICTED_BUILD,
  },
  [V1_SITE]: {
    manifest: LEGACY_MANIFEST,
    publicationId: V1_PUBLICATION,
    buildId: V1_BUILD,
  },
};

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function httpRequest(
  port: number,
  requestPath: string,
  options: { host?: string; headers?: Record<string, string> } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: requestPath,
        method: "GET",
        headers: {
          host: options.host ?? "help.example.test",
          ...options.headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end();
  });
}

function headerOf(result: HttpResult, name: string): string[] {
  const value = result.headers[name];
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function entrypointFor(pathname: string, siteId: string) {
  const publish = MANIFESTS[siteId];
  const prefix =
    siteId === V2_SITE
      ? "/s/v2"
      : siteId === RESTRICTED_SITE
        ? "/s/secure"
        : "/s/legacy";
  if (!pathname.startsWith(prefix)) return null;
  return {
    matched: true,
    entrypointId: `ept_${siteId}`,
    siteId,
    organizationId: "org_1",
    mountPrefix: prefix,
    servingState: "serving",
    accessMode: siteId === RESTRICTED_SITE ? "restricted" : "public",
    activePublicationId: publish.publicationId,
    activeBuildId: publish.buildId,
    canonicalBaseUrl: `http://${siteId === RESTRICTED_SITE ? "secret" : "help"}.example.test${prefix}`,
  };
}

let core: http.Server;
let corePort = 0;
let renderer: ChildProcess | null = null;
let rendererPort = 0;
let cacheRoot = "";

function startMockCore(): Promise<number> {
  return new Promise((resolve) => {
    core = http.createServer((request, response) => {
      const url = new URL(
        request.url ?? "/",
        `http://${request.headers.host ?? "127.0.0.1"}`,
      );
      const json = (status: number, body: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (url.pathname === "/api/v1/internal/runtime/resolve") {
        const resolvedPath = url.searchParams.get("path") ?? "";
        const siteId = resolvedPath.startsWith("/s/v2")
          ? V2_SITE
          : resolvedPath.startsWith("/s/secure")
            ? RESTRICTED_SITE
            : resolvedPath.startsWith("/s/legacy")
              ? V1_SITE
              : "";
        const entrypoint = siteId ? entrypointFor(resolvedPath, siteId) : null;
        if (!entrypoint) {
          json(404, { code: "NOT_FOUND" });
          return;
        }
        json(200, entrypoint);
        return;
      }
      const match = url.pathname.match(
        /^\/api\/v1\/public\/sites\/([^/]+)\/publication$/,
      );
      if (match) {
        const siteId = match[1];
        const published = MANIFESTS[siteId];
        if (!published) {
          json(404, { code: "NOT_FOUND" });
          return;
        }
        if (siteId === RESTRICTED_SITE) {
          const cookie = request.headers.cookie ?? "";
          if (!cookie.includes("docfabric_session=")) {
            json(401, { code: "UNAUTHENTICATED" });
            return;
          }
        }
        json(200, {
          siteId,
          publicationId: published.publicationId,
          buildId: published.buildId,
          manifest: published.manifest,
          effectiveTheme: THEME,
        });
        return;
      }
      json(404, { code: "NOT_FOUND" });
    });
    core.listen(0, "127.0.0.1", () => {
      const address = core.address();
      resolve(address && typeof address === "object" ? address.port : 0);
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = http.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForRenderer(port: number): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const result = await httpRequest(port, "/_healthz");
      if (result.status === 200) return;
    } catch {
      // The server process is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("site-renderer did not become healthy");
}

before(async () => {
  corePort = await startMockCore();
  rendererPort = await freePort();
  const root = getRepositoryRoot();
  const appDir = path.join(root, "apps/site-renderer");
  cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3-t035-"));
  const env = {
    ...process.env,
    DOCFABRIC_RENDERER_MODE: "multi-site",
    DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
    DOCFABRIC_RENDERER_SECRET: "p3-t035-renderer-secret",
    DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
    DOCFABRIC_RENDERER_CACHE_DIR: cacheRoot,
  };
  const outDir = ensureSiteRendererBuild({ mode: "multi-site" });
  renderer = spawn(process.execPath, [path.join(outDir, "server/entry.mjs")], {
    cwd: appDir,
    env: { ...env, PORT: String(rendererPort), HOST: "127.0.0.1" },
    stdio: "ignore",
  });
  renderer.on("error", () => {});
  await waitForRenderer(rendererPort);
});

after(() => {
  renderer?.kill("SIGTERM");
  core?.close();
  if (cacheRoot) fs.rmSync(cacheRoot, { recursive: true, force: true });
});

test("a public V2 page renders frozen excerpts, links and neutral placeholders", async () => {
  const page = await httpRequest(rendererPort, "/s/v2/en/v1/guide", {
    host: "help.example.test",
  });
  assert.equal(page.status, 200);
  const html = page.body.toString("utf8");

  // Available excerpt: marker + popover with the frozen title/content.
  assert.match(html, /class="kdoc-ref-wrapper"/);
  assert.match(html, /class="kdoc-ref-marker"[^>]*aria-expanded="false"/);
  assert.match(html, /aria-controls="kdoc-ref-popover-ref-ok"/);
  assert.match(html, /id="kdoc-ref-popover-ref-ok"/);
  assert.match(html, /Frozen target excerpt/);
  // Excerpt chrome follows the shell Locale (this Site's default is en).
  assert.match(html, /Approved revision #2 · en/);
  assert.match(html, /Open original/);
  // The frozen route already carries the target anchor; appending it again
  // would produce `...#anchor-1#anchor-1`.
  assert.ok(!html.includes("#anchor-1#anchor-1"));

  // The excerpt target block id never joins the page's DOM id space.
  assert.ok(!html.includes('id="anchor-1"'));
  assert.ok(!html.includes('data-block-id="anchor-1"'));

  // Unavailable excerpt: neutral, no target identity or title.
  assert.match(html, /class="kdoc-missing">The excerpt is unavailable.</);
  assert.ok(!html.includes("doc_hidden"));
  assert.ok(!html.includes("secret-block"));

  // An available excerpt whose target is outside this Publication keeps the
  // content but has no "open original" link.
  assert.match(html, /Outside frozen body/);
  assert.ok(
    !html.slice(html.indexOf('id="ref-outside"')).includes("Open original"),
    "a target outside this Publication has no open-original link",
  );

  // documentLink: a bound occurrence becomes a route + anchor, a dangling one
  // stays the author text.
  assert.match(
    html,
    /<a class="kdoc-link" href="\/s\/v2\/en\/v1\/target#anchor-1"/,
  );
  assert.match(html, /Hidden target/);
  assert.ok(!html.includes("doc_hidden"));

  // Plain link: an existing block stays an anchor, a missing one is text.
  assert.match(html, /href="#p-1"/);
  assert.ok(!html.includes('href="#missing-block"'));
  assert.match(html, /Jump to missing/);
});

test("restricted V2 keeps the credential gate and renders excerpts only when authorized", async () => {
  const denied = await httpRequest(rendererPort, "/s/secure/en/v1/secure", {
    host: "secret.example.test",
  });
  assert.equal(denied.status, 401);
  const deniedHtml = denied.body.toString("utf8");
  assert.ok(!deniedHtml.includes("Restricted frozen body"));
  assert.ok(!deniedHtml.includes("Confidential excerpt"));
  assert.ok(!deniedHtml.includes(RESTRICTED_SITE));

  const allowed = await httpRequest(rendererPort, "/s/secure/en/v1/secure", {
    host: "secret.example.test",
    headers: { cookie: `docfabric_session=${"a".repeat(56)}` },
  });
  assert.equal(allowed.status, 200);
  const html = allowed.body.toString("utf8");
  assert.match(html, /class="kdoc-ref-marker"/);
  assert.match(html, /Restricted frozen body/);
  assert.match(html, /Confidential excerpt/);
  assert.match(headerOf(allowed, "cache-control")[0], /no-store, private/);
  assert.equal(headerOf(allowed, "vary")[0], "Cookie, Authorization");
});

test("a V1 Publication still renders the historical related-document card", async () => {
  const page = await httpRequest(rendererPort, "/s/legacy/en/v1/legacy", {
    host: "help.example.test",
  });
  assert.equal(page.status, 200);
  const html = page.body.toString("utf8");
  assert.match(html, /class="kdoc-ref-card"/);
  assert.match(html, /<span class="kdoc-ref-badge">Related document<\/span>/);
  assert.match(html, /Legacy target/);
  assert.ok(!html.includes("kdoc-ref-marker"));
});

test("retired _docfabric follow/arrive routes answer 404", async () => {
  for (const requestPath of [
    "/s/v2/_docfabric/follow/" + "a".repeat(64),
    "/s/v2/_docfabric/arrive/ticket",
    "/s/legacy/_docfabric/follow/" + "a".repeat(64),
  ]) {
    const result = await httpRequest(rendererPort, requestPath, {
      host: "help.example.test",
    });
    assert.equal(result.status, 404, requestPath);
  }
  const restricted = await httpRequest(
    rendererPort,
    "/s/secure/_docfabric/follow/" + "a".repeat(64),
    {
      host: "secret.example.test",
      headers: { cookie: `docfabric_session=${"b".repeat(56)}` },
    },
  );
  assert.equal(restricted.status, 404);
});
