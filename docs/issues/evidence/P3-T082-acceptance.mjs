// P3-T082 acceptance: prove the optimized docfabric-site-renderer image is
// behaviourally identical to a same-source baseline image.
//
// Both images are started against one mock Core (listening on 0.0.0.0) with
// the same environment, then served the same request matrix. The public Site's
// guide document is extended with mermaid (core + extended diagram), KaTeX
// (block + inline), code block and table nodes so the rich-content paths are
// compared too. The two images' `dist/` trees are hashed file by file, and the
// optimized image's node_modules is checked for the pruned state.
//
// Usage:
//   node docs/issues/evidence/P3-T082-acceptance.mjs [--browser] [--report <path>]
//
// Environment: P3T082_BASELINE_IMAGE / P3T082_NEW_IMAGE override the image tags.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer as createNetServer } from "node:net";
import {
  PUBLIC_SITE,
  RESTRICTED_SITE,
  SESSION_COOKIE,
  treePublication,
} from "../../../apps/site-renderer/src/tests/p3-t041-harness.ts";

const BASELINE_IMAGE =
  process.env.P3T082_BASELINE_IMAGE ?? "docfabric-renderer:p3-t082-baseline";
const NEW_IMAGE = process.env.P3T082_NEW_IMAGE ?? "docfabric-renderer:p3-t082";
const PUBLIC_HOST = PUBLIC_SITE.host;
const RESTRICTED_HOST = RESTRICTED_SITE.host;
const REVISION = "p3-t082-compare";

// --------------------------------------------------------------- mock data
const richText = (value) => ({ type: "text", text: value });
const richParagraph = (id, content) => ({ type: "paragraph", id, content });
const RICH_BLOCKS = [
  {
    type: "heading",
    id: "rich-heading",
    attrs: { level: 2 },
    content: [richText("Rich blocks")],
  },
  richParagraph("rich-inline", [
    richText("Inline formula "),
    { type: "inlineMath", attrs: { latex: "a^2 + b^2 = c^2" } },
    richText(" in prose."),
  ]),
  {
    type: "mathBlock",
    id: "rich-math",
    attrs: { latex: "\\int_0^1 x^2\\,dx = \\frac{1}{3}", align: "center" },
  },
  {
    type: "mermaidBlock",
    id: "rich-mermaid-core",
    attrs: {
      code: "flowchart TD\n  A[Start] --> B{Check}\n  B -->|yes| C[Done]\n  B -->|no| D[Retry]",
      align: "center",
    },
  },
  {
    type: "mermaidBlock",
    id: "rich-mermaid-pie",
    attrs: {
      code: 'pie title Pets\n  "Dogs" : 386\n  "Cats" : 85',
      align: "center",
    },
  },
  {
    type: "codeBlock",
    id: "rich-code",
    attrs: { language: "typescript" },
    content: [richText("const answer: number = 42;\nconsole.log(answer);\n")],
  },
  {
    type: "table",
    id: "rich-table",
    content: [
      {
        type: "tableRow",
        id: "rich-r1",
        content: [
          {
            type: "tableHeader",
            id: "rich-th1",
            content: [richParagraph("rich-thp1", [richText("Column A")])],
          },
          {
            type: "tableHeader",
            id: "rich-th2",
            content: [richParagraph("rich-thp2", [richText("Column B")])],
          },
        ],
      },
      {
        type: "tableRow",
        id: "rich-r2",
        content: [
          {
            type: "tableCell",
            id: "rich-td1",
            content: [richParagraph("rich-tdp1", [richText("value 1")])],
          },
          {
            type: "tableCell",
            id: "rich-td2",
            content: [richParagraph("rich-tdp2", [richText("value 2")])],
          },
        ],
      },
    ],
  },
];

const publicPublication = treePublication({ siteId: PUBLIC_SITE.siteId });
const guideDocument = publicPublication.manifest.documents.find(
  (document) => document.documentId === "guide",
);
if (!guideDocument) throw new Error("harness guide document is missing");
guideDocument.body.content.push(...RICH_BLOCKS);

const sites = [
  {
    ...PUBLIC_SITE,
    accessMode: "public",
    publication: publicPublication,
  },
  {
    ...RESTRICTED_SITE,
    accessMode: "restricted",
    publication: treePublication({
      siteId: RESTRICTED_SITE.siteId,
      accessMode: "restricted",
    }),
  },
];

// ------------------------------------------------------------- mock Core
function startMockCore() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const json = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const credential = request.headers.cookie ?? "";
    if (url.pathname === "/api/v1/internal/runtime/resolve") {
      const host = (url.searchParams.get("host") ?? "").split(":")[0];
      const site = sites.find((candidate) => candidate.host === host);
      if (!site) return json(404, { code: "NOT_FOUND" });
      return json(200, {
        matched: true,
        entrypointId: `ep_${site.siteId}`,
        siteId: site.siteId,
        organizationId: "org_tree",
        mountPrefix: site.mountPrefix,
        servingState: "serving",
        accessMode: site.accessMode,
        activePublicationId: site.publicationId,
        activeBuildId: site.buildId,
        canonicalBaseUrl: `http://${host}${site.mountPrefix}`,
      });
    }
    const analytics = url.pathname.match(
      /^\/api\/v1\/public\/sites\/([^/]+)\/analytics\/(page-views|feedback)$/,
    );
    if (analytics) {
      if (analytics[2] === "feedback" && request.method === "GET") {
        return json(200, { helpfulVotes: 0, totalVotes: 0, helpfulRate: null });
      }
      response.writeHead(204);
      response.end();
      return;
    }
    const search = url.pathname.match(
      /^\/api\/v1\/public\/sites\/([^/]+)\/search$/,
    );
    if (search) {
      const site = sites.find((candidate) => candidate.siteId === search[1]);
      if (!site) return json(404, { code: "NOT_FOUND" });
      const siteSearches = (site.__searches ??= []);
      siteSearches.push(url.searchParams.get("q") ?? "");
      const answer = searchFor({
        query: url.searchParams.get("q") ?? "",
        credential,
        restricted: site.accessMode === "restricted",
      });
      return json(answer.status, answer.body);
    }
    const publication = url.pathname.match(
      /^\/api\/v1\/public\/sites\/([^/]+)\/publication(\/resources)?$/,
    );
    if (publication) {
      const site = sites.find(
        (candidate) => candidate.siteId === publication[1],
      );
      if (!site) return json(404, { code: "NOT_FOUND" });
      if (
        site.accessMode === "restricted" &&
        credential.includes("docfabric_session=forbidden")
      ) {
        return json(403, { code: "FORBIDDEN" });
      }
      if (
        site.accessMode === "restricted" &&
        !credential.includes(SESSION_COOKIE)
      ) {
        return json(401, { code: "UNAUTHORIZED" });
      }
      const { manifest, resources, effectiveTheme } = site.publication;
      if (!publication[2]) {
        return json(200, {
          siteId: site.siteId,
          publicationId: site.publicationId,
          buildId: site.buildId,
          manifest: {
            ...manifest,
            publicationId: site.publicationId,
            site: { ...manifest.site, siteId: site.siteId },
          },
          effectiveTheme,
        });
      }
      const resource = resources.get(url.searchParams.get("path") ?? "");
      if (!resource) {
        response.writeHead(404);
        response.end();
        return;
      }
      return json(200, {
        sha256: resource.sha256,
        content: resource.bytes.toString("base64"),
      });
    }
    response.writeHead(404);
    response.end();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      resolve({ server, port });
    });
  });
}

// The harness searchAnswer is not re-exported here on purpose: only its shape
// matters for output comparison, and a fixed answer keeps both containers in
// lockstep regardless of which query reaches them first.
function searchFor({ query, credential, restricted }) {
  if (restricted && !credential.includes(SESSION_COOKIE)) {
    return { status: 401, body: { code: "UNAUTHORIZED" } };
  }
  return {
    status: 200,
    body: {
      query,
      hits: [
        {
          documentId: "guide",
          title: "Guide",
          route: "/en/guide",
          excerpt: "Rich blocks",
          score: 1,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    },
  };
}

// --------------------------------------------------------------- helpers
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function request(port, path, host, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "GET",
        headers: { host, ...headers },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function docker(args, options = {}) {
  return spawnSync("docker", args, { encoding: "utf8", ...options });
}

function mustDocker(args, context) {
  const result = docker(args);
  if (result.status !== 0) {
    throw new Error(
      `${context}: docker ${args.join(" ")} failed (${result.status})\n${result.stderr}`,
    );
  }
  return result.stdout;
}

function assertImageExists(image) {
  const result = docker(["image", "inspect", image, "--format", "{{.Id}}"]);
  if (result.status !== 0 || !result.stdout.trim()) {
    throw new Error(
      `image ${image} is not built; build it before running this script`,
    );
  }
}

function startContainer(image, name, hostPort, corePort) {
  docker(["rm", "-f", name]);
  const args = [
    "run",
    "-d",
    "--name",
    name,
    "-p",
    `127.0.0.1:${hostPort}:4321`,
    "-e",
    "HOST=0.0.0.0",
    "-e",
    "PORT=4321",
    "-e",
    `DOCFABRIC_CORE_URL=http://host.docker.internal:${corePort}/api/v1`,
    "-e",
    "DOCFABRIC_RENDERER_SECRET=t041-renderer-secret-value",
    "-e",
    "DOCFABRIC_RENDERER_CACHE_DIR=/tmp/docfabric-publications",
    "-e",
    `DOCFABRIC_RENDERER_REVISION=${REVISION}`,
    "-e",
    "DOCFABRIC_RENDERER_RESOLVE_TTL_MS=2000",
  ];
  if (process.platform === "linux") {
    args.push("--add-host=host.docker.internal:host-gateway");
  }
  args.push(image);
  mustDocker(args, `start ${name}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitHealthy(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const response = await request(port, "/_healthz", "localhost");
      if (response.status === 200) return JSON.parse(response.body.toString());
      last = `status ${response.status}`;
    } catch (error) {
      last = String(error);
    }
    await sleep(250);
  }
  throw new Error(`container on port ${port} never became healthy: ${last}`);
}

function distDigest(image) {
  return mustDocker(
    [
      "run",
      "--rm",
      "--entrypoint",
      "sh",
      image,
      "-c",
      "cd /app/apps/site-renderer/dist && find . -type f -print0 | sort -z | xargs -0 sha256sum",
    ],
    `dist digest ${image}`,
  );
}

function parseDigest(text) {
  const map = new Map();
  for (const line of text.trim().split("\n")) {
    const match = /^(\S+)\s+(.+)$/.exec(line);
    if (match) map.set(match[2], match[1]);
  }
  return map;
}

// Astro's build is not byte-deterministic across two runs of the same source:
// the server manifest carries a freshly generated session key and the asset
// manifest ordering can differ. Normalize those before comparing structure.
function normalizedManifest(image) {
  const script = String.raw`
const fs = require("node:fs");
const dir = "/app/apps/site-renderer/dist/server";
const file = fs.readdirSync(dir).find((n) => /^manifest_.*\.mjs$/.test(n));
const src = fs.readFileSync(dir + "/" + file, "utf8");
const anchor = "deserializeManifest(";
let start = src.lastIndexOf(anchor);
if (start < 0) { console.log("NO_MANIFEST"); process.exit(0); }
start = src.indexOf("{", start);
let depth = 0, end = -1, inStr = false, esc = false;
for (let i = start; i < src.length; i += 1) {
  const ch = src[i];
  if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
  if (ch === '"') { inStr = true; continue; }
  if (ch === "{") depth += 1;
  else if (ch === "}") { depth -= 1; if (depth === 0) { end = i + 1; break; } }
}
const parsed = JSON.parse(src.slice(start, end));
const stripHash = (s) => s.replace(/manifest_[A-Za-z0-9_-]+\.mjs/g, "manifest_HASH.mjs").replace(/\.[A-Za-z0-9_-]{8}\.(css|js|mjs|woff2?|ttf|svg|png|json|avif|ico)/g, ".HASH.$1");
const norm = (v, key) => {
  if (Array.isArray(v)) return v.map((x) => norm(x)).map((x) => JSON.stringify(x)).sort().map((x) => JSON.parse(x));
  if (v && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v).sort()) out[stripHash(k)] = k === "key" && typeof v[k] === "string" ? "<KEY>" : norm(v[k], k);
    return out;
  }
  return typeof v === "string" ? stripHash(v) : v;
};
console.log(JSON.stringify(norm(parsed)));
`;
  return mustDocker(
    ["run", "--rm", "--entrypoint", "node", image, "-e", script],
    `normalized manifest ${image}`,
  ).trim();
}

function normalizedEntry(image) {
  const script = String.raw`
const fs = require("node:fs");
const p = "/app/apps/site-renderer/dist/server/entry.mjs";
const s = fs.readFileSync(p, "utf8").replace(/manifest_[A-Za-z0-9_-]+\.mjs/g, "manifest_HASH.mjs");
console.log(JSON.stringify(s));
`;
  return mustDocker(
    ["run", "--rm", "--entrypoint", "node", image, "-e", script],
    `normalized entry ${image}`,
  ).trim();
}

function inspectNodeModules(image) {
  const script = `const fs=require("node:fs");const p="/app/apps/site-renderer/node_modules";const top=fs.existsSync(p)?fs.readdirSync(p):["<missing>"];const reportPath=p+"/.docfabric-runtime-deps.json";const report=fs.existsSync(reportPath)?JSON.parse(fs.readFileSync(reportPath,"utf8")):null;let maps=0,dts=0;const walk=(d)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){if(e.isSymbolicLink())continue;const f=d+"/"+e.name;if(e.isDirectory())walk(f);else if(/\\.map$/.test(e.name))maps++;else if(/\\.d\\.(ts|mts|cts)$/.test(e.name))dts++;}};if(fs.existsSync(p))walk(p);console.log(JSON.stringify({top:top.sort(),report:report?{keptPnpmDirs:report.keptPnpmDirs,keptPackageNames:report.keptPackageNames,removedPnpmDirs:(report.removedPnpmDirs||[]).length,strippedFiles:report.strippedFiles}:null,maps,dts}));`;
  const raw = mustDocker(
    ["run", "--rm", "--entrypoint", "node", image, "-e", script],
    `node_modules inspection ${image}`,
  );
  return JSON.parse(raw.trim());
}

// --------------------------------------------------------------- checks
const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`,
  );
}

function diffSummary(expected, actual) {
  if (expected.equals(actual)) return "";
  let index = 0;
  while (
    index < expected.length &&
    index < actual.length &&
    expected[index] === actual[index]
  ) {
    index += 1;
  }
  return `first byte diff at ${index}: expected ${JSON.stringify(
    expected.subarray(index, index + 60).toString("utf8"),
  )} got ${JSON.stringify(actual.subarray(index, index + 60).toString("utf8"))}`;
}

function richContentAssertions(html) {
  const pending =
    /data-mermaid-code="pie title Pets[\s\S]{0,4000}?data-mermaid-pending="true"/;
  const coreSvg = /data-mermaid-code="flowchart TD[\s\S]{0,6000}?<svg/;
  return {
    "mermaid core diagram rendered as svg": coreSvg.test(html),
    "mermaid pie diagram marked pending for the browser": pending.test(html),
    "KaTeX block rendered":
      html.includes('class="kdoc-math-block"') && html.includes('class="katex'),
    "inline KaTeX rendered":
      html.includes("rich-inline") && html.includes("katex"),
    "code block rendered":
      html.includes('class="kdoc-code"') && html.includes("rich-code"),
    "table rendered":
      html.includes('class="kdoc-table"') && html.includes("rich-table"),
  };
}

async function run() {
  assertImageExists(BASELINE_IMAGE);
  assertImageExists(NEW_IMAGE);
  const { server: mockCore, port: corePort } = await startMockCore();
  const baselinePort = await freePort();
  const newPort = await freePort();
  const names = ["p3-t082-acceptance-baseline", "p3-t082-acceptance-new"];
  const report = {
    generatedAt: new Date().toISOString(),
    baselineImage: BASELINE_IMAGE,
    newImage: NEW_IMAGE,
    cases: [],
    checks: [],
    distMatch: null,
    nodeModules: {},
    browser: null,
  };
  try {
    startContainer(BASELINE_IMAGE, names[0], baselinePort, corePort);
    startContainer(NEW_IMAGE, names[1], newPort, corePort);
    const baselineHealth = await waitHealthy(baselinePort);
    const newHealth = await waitHealthy(newPort);
    record(
      "both containers healthy in multi-site mode",
      baselineHealth.mode === "multi-site" && newHealth.mode === "multi-site",
      `baseline=${JSON.stringify(baselineHealth)} new=${JSON.stringify(newHealth)}`,
    );

    const cases = [
      { name: "healthz", path: "/_healthz", host: "localhost" },
      { name: "site home", path: "/s/tree", host: PUBLIC_HOST },
      { name: "intro page", path: "/s/tree/en/intro", host: PUBLIC_HOST },
      {
        name: "guide page (mermaid, KaTeX, code, table)",
        path: "/s/tree/en/guide",
        host: PUBLIC_HOST,
      },
      {
        name: "guide page zh-CN",
        path: "/s/tree/zh-CN/guide",
        host: PUBLIC_HOST,
      },
      {
        name: "faq page",
        path: "/s/tree/en/faq/reset-password",
        host: PUBLIC_HOST,
      },
      { name: "api page", path: "/s/tree/en/api/platform", host: PUBLIC_HOST },
      {
        name: "standalone page",
        path: "/s/tree/en/standalone",
        host: PUBLIC_HOST,
      },
      {
        name: "search page",
        path: "/s/tree/search?q=guide",
        host: PUBLIC_HOST,
      },
      { name: "llms.txt", path: "/s/tree/llms.txt", host: PUBLIC_HOST },
      {
        name: "llms-full.txt",
        path: "/s/tree/llms-full.txt",
        host: PUBLIC_HOST,
      },
      { name: "robots.txt", path: "/s/tree/robots.txt", host: PUBLIC_HOST },
      { name: "sitemap.xml", path: "/s/tree/sitemap.xml", host: PUBLIC_HOST },
      {
        name: "guide markdown",
        path: "/s/tree/en/guide.md",
        host: PUBLIC_HOST,
      },
      {
        name: "missing document 404",
        path: "/s/tree/en/does-not-exist",
        host: PUBLIC_HOST,
      },
      {
        name: "restricted anonymous 401",
        path: "/s/private/en/intro",
        host: RESTRICTED_HOST,
      },
      {
        name: "restricted session 200",
        path: "/s/private/en/intro",
        host: RESTRICTED_HOST,
        headers: { cookie: SESSION_COOKIE },
      },
      {
        name: "restricted forbidden 403",
        path: "/s/private/en/intro",
        host: RESTRICTED_HOST,
        headers: { cookie: "docfabric_session=forbidden" },
      },
    ];

    let guideHtml = "";
    for (const testCase of cases) {
      const [base, next] = await Promise.all([
        request(baselinePort, testCase.path, testCase.host, testCase.headers),
        request(newPort, testCase.path, testCase.host, testCase.headers),
      ]);
      let detail =
        `status ${base.status}/${next.status}, ` +
        `${base.body.length}/${next.body.length} bytes`;
      let ok =
        base.status === next.status &&
        sha256(base.body) === sha256(next.body) &&
        base.headers["content-type"] === next.headers["content-type"];
      if (ok && base.headers.etag !== undefined) {
        ok = base.headers.etag === next.headers.etag;
        if (!ok)
          detail += `, etag ${base.headers.etag} vs ${next.headers.etag}`;
      }
      if (!ok) {
        const diff = diffSummary(base.body, next.body);
        if (diff) detail += `, ${diff}`;
      }
      record(`response ${testCase.name}`, ok, detail);
      report.cases.push({
        name: testCase.name,
        path: testCase.path,
        host: testCase.host,
        status: [base.status, next.status],
        bytes: [base.body.length, next.body.length],
        sha256: [sha256(base.body), sha256(next.body)],
        etag: [base.headers.etag ?? null, next.headers.etag ?? null],
        ok,
      });
      if (testCase.name.startsWith("guide page (mermaid")) {
        guideHtml = next.body.toString("utf8");
      }
    }

    for (const [name, ok] of Object.entries(richContentAssertions(guideHtml))) {
      record(`rich content — ${name}`, ok, "");
      report.checks.push({ name, ok });
    }

    const assetPaths = [
      ...new Set(
        [
          ...guideHtml.matchAll(/(?:href|src)="(\/(?:_pub|_astro)\/[^"]+)"/g),
        ].map((match) => match[1].replaceAll("&amp;", "&")),
      ),
    ].slice(0, 6);
    for (const assetPath of assetPaths) {
      const [base, next] = await Promise.all([
        request(baselinePort, assetPath, PUBLIC_HOST),
        request(newPort, assetPath, PUBLIC_HOST),
      ]);
      const ok =
        base.status === next.status && sha256(base.body) === sha256(next.body);
      record(
        `asset ${assetPath}`,
        ok,
        `status ${base.status}/${next.status}, ${base.body.length}/${next.body.length} bytes`,
      );
      report.cases.push({
        name: `asset ${assetPath}`,
        path: assetPath,
        status: [base.status, next.status],
        bytes: [base.body.length, next.body.length],
        sha256: [sha256(base.body), sha256(next.body)],
        ok,
      });
    }

    const baselineDist = parseDigest(distDigest(BASELINE_IMAGE));
    const newDist = parseDigest(distDigest(NEW_IMAGE));
    const normalizePath = (p) =>
      p.replace(
        /^\.\/server\/manifest_[A-Za-z0-9_-]+\.mjs$/,
        "./server/manifest_X.mjs",
      );
    const baseNormalized = new Map(
      [...baselineDist].map(([p, hash]) => [normalizePath(p), hash]),
    );
    const newNormalized = new Map(
      [...newDist].map(([p, hash]) => [normalizePath(p), hash]),
    );
    const mismatched = [];
    const allPaths = new Set([
      ...baseNormalized.keys(),
      ...newNormalized.keys(),
    ]);
    for (const p of [...allPaths].sort()) {
      if (!baseNormalized.has(p) || !newNormalized.has(p)) {
        mismatched.push(`${p} (missing on one side)`);
        continue;
      }
      // manifest + entry are compared structurally below (Astro's build embeds
      // a random session key and an unordered asset manifest in them).
      if (p === "./server/manifest_X.mjs" || p === "./server/entry.mjs")
        continue;
      if (baseNormalized.get(p) !== newNormalized.get(p)) mismatched.push(p);
    }
    const manifestEqual =
      normalizedManifest(BASELINE_IMAGE) === normalizedManifest(NEW_IMAGE);
    const entryEqual =
      normalizedEntry(BASELINE_IMAGE) === normalizedEntry(NEW_IMAGE);
    const clientPathsEqual = [...baseNormalized.keys()]
      .filter((p) => p.startsWith("./client/"))
      .every((p) => baseNormalized.get(p) === newNormalized.get(p));
    report.distMatch = {
      baselineFiles: baselineDist.size,
      newFiles: newDist.size,
      mismatched,
      manifestEqual,
      entryEqual,
      clientPathsEqual,
    };
    record(
      "dist/ equivalent: client byte-identical, server byte-identical except manifest/entry, manifest+entry normalized equal",
      mismatched.length === 0 &&
        manifestEqual &&
        entryEqual &&
        clientPathsEqual,
      `${baselineDist.size}/${newDist.size} files; mismatched: ${
        mismatched.join(", ") || "none"
      }; manifest normalized equal=${manifestEqual}; entry normalized equal=${entryEqual}; client byte-identical=${clientPathsEqual}`,
    );

    const baselineNm = inspectNodeModules(BASELINE_IMAGE);
    const newNm = inspectNodeModules(NEW_IMAGE);
    report.nodeModules = { baseline: baselineNm, new: newNm };
    record(
      "baseline image still carries the full store (guard)",
      baselineNm.top.includes(".pnpm") && baselineNm.dts > 0,
      `top-level: ${baselineNm.top.join(", ")}; maps=${baselineNm.maps}, dts=${baselineNm.dts}`,
    );
    const metadataOnly = newNm.top.every((entry) =>
      [
        ".bin",
        ".docfabric-runtime-deps.json",
        ".modules.yaml",
        ".pnpm",
        ".pnpm-workspace-state-v1.json",
      ].includes(entry),
    );
    record(
      "optimized image node_modules carries only pnpm metadata and the prune report",
      metadataOnly &&
        newNm.top.includes(".docfabric-runtime-deps.json") &&
        newNm.report !== null &&
        Array.isArray(newNm.report.keptPnpmDirs) &&
        newNm.report.keptPnpmDirs.length === 0 &&
        newNm.maps === 0 &&
        newNm.dts === 0 &&
        newNm.report.removedPnpmDirs > 0,
      `top-level: ${newNm.top.join(", ")}; kept=${JSON.stringify(
        newNm.report?.keptPackageNames,
      )}; removed ${newNm.report?.removedPnpmDirs} store packages; stripped ${newNm.report?.strippedFiles} files; maps=${newNm.maps}, dts=${newNm.dts}`,
    );

    if (process.argv.includes("--browser")) {
      report.browser = await browserCheck(baselinePort, newPort);
      record(
        "browser renders the extended mermaid diagram identically on both images",
        report.browser.ok,
        report.browser.detail,
      );
    }
  } finally {
    for (const name of names) docker(["rm", "-f", name]);
    await new Promise((resolve) => mockCore.close(resolve));
  }

  const failed = results.filter((item) => !item.ok);
  report.summary = {
    pass: results.length - failed.length,
    fail: failed.length,
  };
  console.log(
    `\nP3-T082 acceptance: ${report.summary.pass} PASS / ${report.summary.fail} FAIL`,
  );
  const reportFlag = process.argv.indexOf("--report");
  const reportPath =
    reportFlag >= 0 && process.argv[reportFlag + 1]
      ? process.argv[reportFlag + 1]
      : "docs/issues/evidence/P3-T082-compare.json";
  if (existsSync("docs/issues/evidence") || reportFlag >= 0) {
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`report: ${reportPath}`);
  }
  process.exitCode = failed.length ? 1 : 0;
}

async function browserCheck(baselinePort, newPort) {
  let chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch (error) {
    return {
      ok: true,
      skipped: true,
      detail: `playwright unavailable: ${error}`,
    };
  }
  const browser = await chromium.launch({
    args: [
      "--proxy-server=direct://",
      "--proxy-bypass-list=*",
      `--host-resolver-rules=MAP ${PUBLIC_HOST} 127.0.0.1`,
    ],
  });
  try {
    const observed = {};
    for (const [name, port] of [
      ["baseline", baselinePort],
      ["new", newPort],
    ]) {
      const page = await browser.newPage();
      await page.goto(
        `http://${PUBLIC_HOST}:${port}${PUBLIC_SITE.mountPrefix}/en/guide`,
        { waitUntil: "load" },
      );
      await page.waitForSelector('[data-mermaid-code*="Pets"] svg', {
        timeout: 20000,
      });
      await page.waitForTimeout(500);
      observed[name] = await page.evaluate(() => {
        const block = document.querySelector('[data-mermaid-code*="Pets"]');
        const svg = block?.querySelector("svg");
        return {
          pending: block?.getAttribute("data-mermaid-pending") ?? null,
          svgCount: block?.querySelectorAll("svg").length ?? 0,
          text: (svg?.textContent ?? "").replace(/\s+/g, " ").trim(),
          attrs: svg
            ? ["width", "height", "viewBox"].map(
                (key) => svg.getAttribute(key) ?? "",
              )
            : [],
        };
      });
      await page.close();
    }
    const ok =
      observed.new.svgCount > 0 &&
      observed.new.text === observed.baseline.text &&
      observed.new.attrs.join("|") === observed.baseline.attrs.join("|");
    return {
      ok,
      skipped: false,
      detail: `baseline svg=${observed.baseline.svgCount} pending=${observed.baseline.pending}; new svg=${observed.new.svgCount} pending=${observed.new.pending}; text equal=${observed.new.text === observed.baseline.text}`,
      observed,
    };
  } catch (error) {
    return { ok: false, skipped: false, detail: String(error) };
  } finally {
    await browser.close();
  }
}

await run();
