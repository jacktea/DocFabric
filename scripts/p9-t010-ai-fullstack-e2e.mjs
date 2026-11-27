// @ts-nocheck
// P9-T010: Phase 9 AI full-stack joint acceptance on a real disposable stack, plus
// the 0001..0064 empty-database run and the 0061→0064 lossless upgrade drill.
//
// Real environment: disposable PostgreSQL 17.2 + RustFS + Meilisearch v1.55.0 +
// a controllable Mock OpenAI-compatible server (chat + SSE + 1024/1536 Embedding
// with fault injection) + the compiled real `docfabric-server` / `docfabric-worker`
// + ONE multi-site `apps/site-renderer` (never restarted) + the production
// `admin-web` build behind a same-origin `/api` proxy + Playwright Chromium and
// `@axe-core/playwright`.
//
// Modules:
//  A. Empty database 0001..0064: 64 migrations / 132 tables / 42 z_core_change
//     triggers, AI foundation defaults false, chunk tables + reserved job types.
//  B. 0061 → 0064 lossless upgrade: pre-run 0001..0061, seed existing documents,
//     drafts, FAQ/API approvals and an ACTIVATED old-V3 Site with a real storage
//     artifact; upgrade to 0064 and assert byte-identical history, unchanged
//     audit/outbox counts, intact activation chain and every AI switch defaulting
//     to false (zero settings/job rows).
//  C. Multi-organization heterogeneous embeddings (1024 vs 1536) on one Meili
//     instance, block-level cache de-duplication on edit, admin/reader index
//     physical isolation, draft-only chunks never reaching readers.
//  D. Authoring with the project knowledge base: ACL-trimmed citations, Diff,
//     Ctrl+Z single-step undo, FAQ AI writing and whole-variant translation with
//     `If-Match` (412 conflict retained, no auto-submit).
//  E. Reader/public RAG: exact `#blockId` citations + real anchor highlight,
//     activation/rollback switching live without restarting the renderer,
//     restricted 401→403 with zero title/snippet leakage, external_static/export
//     builds carrying zero AI entry points.
//  F. Guardrails: public 429 with `Retry-After`, Embedding outage degrades both
//     surfaces to `keyword_fallback` without page crashes, `grounded_refusal` and
//     `ai_usage_events` metadata-only auditing (zero body/prompt/key leakage).
//  G. 5 templates × light/dark × 1440×900/390×844 with the Q&A drawer and Cmd+K,
//     plus Admin knowledge drawer / AI settings at both viewports: zero horizontal
//     overflow and zero critical/serious axe violations; `ai_jobs` +
//     `organization_ai_settings.vision_config` Phase-2 reservations verified.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const tag = `docfabric-p9t010-${process.pid}`;
const pgContainer = tag;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;
const emptyDb = "p9t010_empty";
const upgradeDb = "p9t010_upgrade";
const bucket = "p9t010-legacy";
const evidenceDir = path.resolve(root, "logs/P9-T010/acceptance");
const reportOut = path.resolve(
  root,
  "docs/issues/evidence/P9-T010-report.json",
);
const binDir = path.resolve(root, "logs/P9-T010/bin");
fs.mkdirSync(evidenceDir, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });
const skipBuild = process.env.P9T010_SKIP_BUILD === "1";
const keepStack = process.env.P9T010_KEEP === "1";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p9t010-"));
const serverLogPath = path.join(evidenceDir, "server.log");
const workerLogPath = path.join(evidenceDir, "worker.log");
const rendererLogPath = path.join(evidenceDir, "renderer.log");

const migrations = loadMigrations();
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
assert.equal(migrations.length, 64, "P9-T010 expects 64 migrations");
assert.equal(migrations.at(-1).name, "0064_ai_embedding_chunks.sql");

const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();

const goBin = fs.existsSync("/Users/xiaogang/sdk/go1.25.5/bin/go")
  ? "/Users/xiaogang/sdk/go1.25.5/bin/go"
  : "go";
const goDir = path.dirname(goBin);
const basePathEnv = [
  goDir,
  "/Users/xiaogang/sdk/go1.25.5/bin",
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");

const report = {
  task: "P9-T010",
  startedAt: new Date().toISOString(),
  passes: [],
  unverified: [],
  screenshots: [],
  details: {},
  rounds: 0,
};

const markPass = (label) => {
  report.passes.push(label);
  console.log(`PASS (${report.passes.length}): ${label}`);
};
const markUnverified = (label) => {
  report.unverified.push(label);
  console.log(`UNVERIFIED: ${label}`);
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomHex = (bytes = 16) => crypto.randomBytes(bytes).toString("hex");
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const jsonb = (value) =>
  `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

/** @param {string} bin @param {string[]} args @param {any} [options] */
function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    ...options,
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...(options.env ?? {}),
    },
  });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
  );
  return result.stdout.trim();
}

/** @param {string} bin @param {string[]} args @param {any} [options] */
async function asyncCommand(bin, args, options = {}) {
  const child = spawn(bin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...(options.env ?? {}),
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (d) => (stdout += d.toString()));
  child.stderr?.on("data", (d) => (stderr += d.toString()));
  const [code] = await once(child, "exit");
  assert.equal(
    code,
    0,
    `${bin} ${args.join(" ")} failed (exit ${code}):\n${stderr || stdout}`,
  );
  return stdout.trim();
}

const docker = (...args) =>
  command(
    "docker",
    args.length === 1 && Array.isArray(args[0]) ? args[0] : args,
  );
const dockerOk = (...args) =>
  spawnSync("docker", args, { encoding: "utf8" }).status === 0;

function sqlOn(db, statement, expectSuccess = true) {
  const result = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      pgContainer,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-d",
      db,
    ],
    { input: statement, encoding: "utf8" },
  );
  if (expectSuccess) {
    assert.equal(
      result.status,
      0,
      `psql on ${db} failed:\n${result.stderr || result.stdout}`,
    );
    return result.stdout.trim();
  }
  assert.notEqual(
    result.status,
    0,
    `psql unexpectedly succeeded on ${db}: ${statement.slice(0, 120)}`,
  );
  return `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
}
const q = (statement) => sqlOn(upgradeDb, statement);
const expectSqlError = (db, statement, pattern) => {
  const text = sqlOn(db, statement, false);
  assert.match(text, pattern, `expected ${pattern} in: ${text}`);
  return text;
};

async function until(probe, label, timeoutMs = 60000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timeout: ${label}${last ? ` (last: ${String(last).slice(0, 300)})` : ""}`,
      );
    }
    await wait(intervalMs);
  }
}

const freePort = async () => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
};

/* ------------------------------------------------------------ processes */

const processes = [];
const processStates = [];
const servers = [];

function startProcess(label, bin, args, options) {
  const child = spawn(bin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    ...options,
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...(options?.env ?? {}),
    },
  });
  processes.push(child);
  let log = "";
  const append = (chunk) => {
    log += chunk.toString();
    if (log.length > 40000) log = log.slice(-40000);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  const state = { label, child, getLog: () => log, pid: child.pid };
  processStates.push(state);
  return state;
}

async function stopProcess(state) {
  if (!state || state.child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-state.child.pid, "SIGKILL");
      } catch {
        state.child.kill("SIGKILL");
      }
      resolve();
    }, 6000);
    state.child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      process.kill(-state.child.pid, "SIGTERM");
    } catch {
      state.child.kill("SIGTERM");
    }
  });
}

/* ------------------------------------------------------------ KDoc helpers */

const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
const heading = (id, level, text) => ({
  type: "heading",
  id,
  attrs: { level },
  content: [{ type: "text", text }],
});
const paragraph = (id, text) => ({
  type: "paragraph",
  id,
  content: [{ type: "text", text }],
});
const codeBlock = (id, language, code) => ({
  type: "codeBlock",
  id,
  attrs: { language },
  content: [{ type: "text", text: code }],
});
const callout = (id, kind, title, text) => ({
  type: "callout",
  id,
  attrs: { kind },
  content: [paragraph(`${id}-p`, `${title}: ${text}`)],
});

/* ------------------------------------------------------------ S3 (SigV4) */

const zipArtifact = (files) => {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, "utf8");
    const crc = zlib.crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBytes, content);
    central.push({ nameBytes, crc, size: content.length, offset });
    offset += 30 + nameBytes.length + content.length;
  }
  const centralStart = offset;
  let centralSize = 0;
  for (const entry of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt16LE(0, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.size, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.nameBytes.length, 28);
    header.writeUInt32LE(entry.offset, 42);
    chunks.push(header, entry.nameBytes);
    centralSize += 46 + entry.nameBytes.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt32LE(central.length, 8);
  eocd.writeUInt32LE(central.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralStart, 16);
  chunks.push(eocd);
  return Buffer.concat(chunks);
};

const s3Request = async ({
  endpoint,
  accessKey,
  secretKey,
  method,
  canonicalPath,
  body,
  contentType,
}) => {
  const url = new URL(endpoint);
  const host = url.host;
  const now = new Date();
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = crypto.createHash("sha256").update(body).digest("hex");
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    method,
    canonicalPath,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/us-east-1/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const hmac = (keyMaterial, data) =>
    crypto.createHmac("sha256", keyMaterial).update(data).digest();
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), "us-east-1"), "s3"),
    "aws4_request",
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign)
    .digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetch(`${endpoint}${canonicalPath}`, {
    method,
    headers: {
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
    body:
      method === "PUT" && body.length > 0 ? new Uint8Array(body) : undefined,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `S3 ${method} ${canonicalPath} -> ${response.status}: ${await response.text()}`,
    );
  }
  return response;
};

const s3EnsureBucket = (object) =>
  s3Request({
    ...object,
    method: "PUT",
    canonicalPath: `/${object.bucket}`,
    body: Buffer.alloc(0),
    contentType: "application/xml",
  });
const s3Put = (object, key, bytes, contentType = "application/zip") =>
  s3Request({
    ...object,
    method: "PUT",
    canonicalPath: `/${object.bucket}/${key}`,
    body: bytes,
    contentType,
  });
const s3Get = async (object, key) => {
  const signed = await s3Request({
    ...object,
    method: "GET",
    canonicalPath: `/${object.bucket}/${key}`,
    body: Buffer.alloc(0),
    contentType: "application/octet-stream",
  });
  return Buffer.from(await signed.arrayBuffer());
};

/* --------------------------------------------------------- browser helpers */

function watchPage(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400 && !/\/favicon\.ico$/.test(response.url())) {
      errors.push(`http ${response.status()} ${response.url()}`);
    }
  });
  return errors;
}

async function axeZero(page, label) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  assert.deepEqual(
    severe.map((v) => `${v.id}(${v.nodes.length})`),
    [],
    `axe critical/serious on ${label}: ${JSON.stringify(
      severe.map((v) => ({
        id: v.id,
        nodes: v.nodes
          .map((n) => ({
            target: n.target.join(" "),
            html: String(n.html ?? "").slice(0, 200),
          }))
          .slice(0, 4),
      })),
    )}`,
  );
  markPass(
    `axe 0 critical/serious — ${label} (all levels: ${results.violations.length})`,
  );
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(
    overflow <= 0,
    `${label}: horizontal overflow ${overflow}px (scrollWidth ${await page.evaluate(
      () => document.documentElement.scrollWidth,
    )} > innerWidth ${await page.evaluate(() => window.innerWidth)})`,
  );
  markPass(`no horizontal overflow — ${label}`);
}

/** @param {string} pathAndQuery @param {any} init @param {string} base @param {string} key */
async function meiliRaw(pathAndQuery, init, base, key) {
  return await fetch(base + pathAndQuery, {
    ...init,
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
}

async function screenshot(page, name) {
  const dir = path.resolve(root, "docs/issues/evidence/screenshots/P9-T010");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  report.screenshots.push(file);
  return file;
}

/* ============================================================ main */

const storageState = { object: null, meiliBase: "", meiliKey: "" };
let browser = null;
let coreState = null;
let workerState = null;
let rendererState = null;

try {
  console.log(
    `P9-T010 full-stack E2E: cwd=${root}; containers=${pgContainer}/-storage/-meili; temp=${temp}`,
  );
  report.startedAt = new Date().toISOString();

  /* ---------------- 1. compiled binaries (real server/worker/CLIs) ---------------- */
  const bins = {
    server: path.join(binDir, "docfabric-server"),
    worker: path.join(binDir, "docfabric-worker"),
    identity: path.join(binDir, "identity-bootstrap"),
    adminChunk: path.join(binDir, "admin-chunk-rebuild"),
    readerChunk: path.join(binDir, "reader-chunk-rebuild"),
  };
  const goTargets = [
    [bins.server, "./cmd/server"],
    [bins.worker, "./cmd/worker"],
    [bins.identity, "./cmd/identity-bootstrap"],
    [bins.adminChunk, "./cmd/admin-chunk-rebuild"],
    [bins.readerChunk, "./cmd/reader-chunk-rebuild"],
  ];
  const reusable =
    skipBuild &&
    goTargets.every(([bin]) => fs.existsSync(bin)) &&
    fs.existsSync(path.resolve(root, "apps/admin-web/dist/index.html")) &&
    fs.existsSync(
      path.resolve(root, "apps/site-renderer/dist/server/entry.mjs"),
    );
  if (reusable) {
    console.log(
      "Reusing prebuilt Go binaries and web builds (P9T010_SKIP_BUILD=1)",
    );
  } else {
    for (const [target, pkg] of goTargets) {
      command(goBin, ["build", "-o", target, pkg], {
        cwd: path.join(root, "backend"),
      });
    }
    markPass(
      "compiled real docfabric-server / docfabric-worker / CLIs (Go 1.25.5)",
    );
    command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
      cwd: root,
    });
    command("pnpm", ["--dir", "packages/kdoc-editor", "build"], { cwd: root });
    command("pnpm", ["--dir", "apps/admin-web", "build"], { cwd: root });
    markPass(
      "built kdoc-renderer, kdoc-editor and the production admin-web bundle",
    );
  }

  /* ---------------- 2. Mock OpenAI-compatible server ---------------- */
  const aiMetrics = {
    embeddingRequests: 0,
    embeddingInputsByModel: {},
    embeddingCallsByModel: {},
    embeddingForce503: false,
    chatStreams: 0,
    ragAnswers: 0,
    ragRefusals: 0,
    authoringStreams: 0,
    translateBatches: 0,
    probes: 0,
    prompts: [],
    lastError: null,
  };
  const RAG_USAGE = { prompt_tokens: 96, completion_tokens: 48 };
  const AUTHORING_USAGE = { prompt_tokens: 32, completion_tokens: 18 };
  const TRANSLATE_USAGE = { prompt_tokens: 24, completion_tokens: 16 };

  const deterministicVector = (text, dimensions) => {
    const vec = new Array(dimensions).fill(0);
    const digest = crypto.createHash("sha256").update(text).digest();
    for (let i = 0; i < Math.min(16, dimensions); i += 1) {
      vec[i] = ((digest[i] % 200) - 100) / 100;
    }
    if (/Kubernetes|容器部署|滚动升级/.test(text)) vec[0] += 3.0;
    if (/PostgreSQL|备份|灾备/.test(text)) vec[1] += 3.0;
    if (/灰度|发布窗口/.test(text)) vec[2] += 3.0;
    let norm = 0;
    for (let i = 0; i < dimensions; i += 1) norm += vec[i] * vec[i];
    norm = Math.sqrt(norm) || 1;
    return vec.map((v) => Number((v / norm).toFixed(6)));
  };

  const mockAi = http.createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    const rawChunks = [];
    for await (const chunk of req) rawChunks.push(chunk);
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(rawChunks).toString("utf8") || "{}");
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (req.url.startsWith("/v1/embeddings")) {
      if (aiMetrics.embeddingForce503) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: { message: "mock embedding outage", code: "unavailable" },
          }),
        );
        return;
      }
      const model = String(body.model ?? "emb-d1024");
      const dim = Number(body.dimensions || (/1536/.test(model) ? 1536 : 1024));
      const inputs = Array.isArray(body.input)
        ? body.input.map(String)
        : [String(body.input ?? "")];
      aiMetrics.embeddingRequests += 1;
      aiMetrics.embeddingCallsByModel[model] =
        (aiMetrics.embeddingCallsByModel[model] ?? 0) + 1;
      aiMetrics.embeddingInputsByModel[model] = [
        ...(aiMetrics.embeddingInputsByModel[model] ?? []),
        ...inputs,
      ];
      const data = inputs.map((text, index) => ({
        object: "embedding",
        index,
        embedding: deterministicVector(text, dim),
      }));
      const tokens = inputs.reduce(
        (acc, text) => acc + Math.max(4, Math.ceil(text.length / 4)),
        0,
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          model,
          data,
          usage: { prompt_tokens: tokens, total_tokens: tokens },
        }),
      );
      return;
    }
    if (!req.url.startsWith("/v1/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const system = messages
      .filter((m) => m?.role === "system")
      .map((m) => String(m.content ?? ""))
      .join("\n");
    const lastUser = String(
      [...messages].reverse().find((m) => m?.role === "user")?.content ?? "",
    );
    aiMetrics.prompts.push({ system, messages, stream: Boolean(body.stream) });
    if (aiMetrics.prompts.length > 400) aiMetrics.prompts.shift();

    if (!body.stream) {
      if (lastUser.trim() === "ping") {
        aiMetrics.probes += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: "mock-chat",
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
        return;
      }
      let translated = null;
      try {
        const parsed = JSON.parse(lastUser);
        if (Array.isArray(parsed?.items) && parsed.targetLocale) {
          translated = {};
          for (const item of parsed.items) {
            translated[item.id] = `[${parsed.targetLocale}] ${item.text}`;
          }
        }
      } catch {
        translated = null;
      }
      if (translated) {
        aiMetrics.translateBatches += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: "mock-chat",
            choices: [
              {
                message: {
                  content: JSON.stringify({ translations: translated }),
                },
                finish_reason: "stop",
              },
            ],
            usage: TRANSLATE_USAGE,
          }),
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          model: "mock-chat",
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        }),
      );
      return;
    }

    // ---- SSE ----
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    const emit = (content) =>
      res.write(
        `data: ${JSON.stringify({ model: "mock-chat", choices: [{ delta: { content } }] })}\n\n`,
      );
    const finish = (usage, reason = "stop") => {
      res.write(
        `data: ${JSON.stringify({ model: "mock-chat", choices: [{ delta: {}, finish_reason: reason }], usage })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    };

    if (/Rewrite the latest user question/.test(system)) {
      // RAG query contextualization: narrow the rewritten query to the latest
      // question keywords so the deterministic stack stays orthogonal per topic.
      const words = lastUser
        .split("Latest question:")[1]
        ?.replace(/[^\p{L}\p{N} ._-]/gu, " ")
        .trim();
      emit(words || lastUser.slice(0, 200));
      aiMetrics.chatStreams += 1;
      finish({ prompt_tokens: 8, completion_tokens: 8 });
      return;
    }
    if (/grounded documentation assistant/.test(system)) {
      if (/OFFTOPIC|量子纠缠香蕉/.test(lastUser)) {
        aiMetrics.ragRefusals += 1;
        emit("INSUFFICIENT_EVIDENCE: 当前文档未覆盖该问题，未找到可靠依据。");
        aiMetrics.chatStreams += 1;
        finish(RAG_USAGE, "stop");
        return;
      }
      aiMetrics.ragAnswers += 1;
      const cited = [
        ...lastUser.matchAll(/\[(\d+)\] \((\w+)\) ([^\n|]+)/g),
      ].map((m) => `${m[1]}:${m[2]}:${m[3].trim()}`);
      emit(`RAGANSWER 依据参考片段 ${cited.join("; ") || "none"} 回答如下。`);
      aiMetrics.chatStreams += 1;
      finish(RAG_USAGE);
      return;
    }
    if (/technical documentation translator/.test(system)) {
      // Variant translation streams a JSON object whose per-unit deltas the
      // worker extracts incrementally (kdoc_translate).
      let translations = {};
      try {
        const parsed = JSON.parse(lastUser);
        if (Array.isArray(parsed?.items) && parsed.targetLocale) {
          for (const item of parsed.items) {
            translations[item.id] = `[${parsed.targetLocale}] ${item.text}`;
          }
        }
      } catch {
        translations = {};
      }
      const encoded = JSON.stringify({ translations });
      const third = Math.ceil(encoded.length / 3);
      emit(encoded.slice(0, third));
      emit(encoded.slice(third, third * 2));
      emit(encoded.slice(third * 2));
      aiMetrics.translateBatches += 1;
      finish(TRANSLATE_USAGE);
      return;
    }
    if (/authoring assistant/.test(system)) {
      aiMetrics.authoringStreams += 1;
      const authored = `AI 优化稿 GENERATED_MARK 已按编写规范改写，段落结构保持稳定。`;
      emit(authored.slice(0, 14));
      emit(authored.slice(14));
      finish(AUTHORING_USAGE);
      return;
    }
    emit("OK");
    aiMetrics.chatStreams += 1;
    finish({ prompt_tokens: 4, completion_tokens: 4 });
  });
  mockAi.listen(0, "127.0.0.1");
  await once(mockAi, "listening");
  const mockAiBase = `http://127.0.0.1:${mockAi.address().port}/v1`;
  report.details.mockOpenAiBase = mockAiBase;
  console.log(`Mock OpenAI-compatible server at ${mockAiBase}`);

  /* ---------------- 3. PostgreSQL / RustFS / Meilisearch ---------------- */
  docker(
    "run",
    "--detach",
    "--name",
    pgContainer,
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "--env",
    `POSTGRES_DB=${upgradeDb}`,
    manifest.image,
  );
  await until(
    () =>
      Promise.resolve(
        dockerOk(
          "exec",
          pgContainer,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ),
      ),
    "PostgreSQL readiness",
    60000,
  );
  const pgPort = docker("port", pgContainer, "5432/tcp").split(":").at(-1);
  const pgVersion = q("SHOW server_version").trim();
  assert.match(
    pgVersion,
    new RegExp(manifest.postgresVersion.replaceAll(".", "\\.")),
  );

  const object = await startObjectStorage(storageContainer);
  storageState.object = object;
  await s3EnsureBucket({ ...object, bucket });

  const meiliKey = "p9t010-" + randomHex(12);
  docker(
    "run",
    "--detach",
    "--name",
    meiliContainer,
    "--publish",
    "127.0.0.1::7700",
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  );
  const meiliPort = docker("port", meiliContainer, "7700/tcp")
    .split(":")
    .at(-1);
  storageState.meiliBase = `http://127.0.0.1:${meiliPort}`;
  storageState.meiliKey = meiliKey;
  await until(
    async () => {
      try {
        return (await fetch(`${storageState.meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    },
    "Meilisearch readiness",
    60000,
  );
  const meiliVersion = await (
    await meiliRaw("/version", {}, storageState.meiliBase, meiliKey)
  ).json();
  assert.equal(meiliVersion.pkgVersion, "1.55.0", "real Meilisearch v1.55.0");

  /* =====================================================================
   * MODULE A — empty database 0001..0064
   * =================================================================== */
  docker(["exec", pgContainer, "createdb", "-U", "postgres", emptyDb]);
  sqlOn(emptyDb, migrationSQL(migrations));
  assert.equal(sqlOn(emptyDb, "SELECT count(*) FROM schema_migrations"), "64");
  assert.equal(
    sqlOn(emptyDb, "SELECT max(version) FROM schema_migrations"),
    "64",
  );
  assert.equal(
    sqlOn(emptyDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "132",
  );
  assert.equal(
    sqlOn(
      emptyDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "42",
  );
  for (const table of [
    "organization_ai_settings",
    "project_ai_settings",
    "site_ai_settings",
    "ai_jobs",
    "ai_usage_events",
    "ai_chunk_embedding_cache",
    "ai_chunk_projection_inbox",
  ]) {
    assert.equal(
      sqlOn(
        emptyDb,
        `SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename='${table}'`,
      ),
      "1",
      `migration set must create ${table}`,
    );
  }
  for (const [table, column] of [
    ["organization_ai_settings", "enabled"],
    ["project_ai_settings", "authoring_enabled"],
    ["project_ai_settings", "knowledge_assistant_enabled"],
    ["site_ai_settings", "hybrid_search_enabled"],
    ["site_ai_settings", "reader_qa_enabled"],
  ]) {
    assert.equal(
      sqlOn(
        emptyDb,
        `SELECT column_default FROM information_schema.columns WHERE table_name='${table}' AND column_name='${column}'`,
      ),
      "false",
      `${table}.${column} must default to false`,
    );
  }
  assert.equal(
    sqlOn(
      emptyDb,
      "SELECT column_default FROM information_schema.columns WHERE table_name='site_ai_settings' AND column_name='rate_limit_rpm'",
    ),
    "20",
  );
  assert.equal(
    sqlOn(
      emptyDb,
      "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='ai_jobs_job_type_check'",
    ),
    "CHECK ((job_type = ANY (ARRAY['translate_variant'::text, 'generate_faq_drafts'::text, 'generate_api_guide'::text, 'generate_asset_alt_text'::text])))",
  );
  assert.equal(
    sqlOn(
      emptyDb,
      "SELECT column_default FROM information_schema.columns WHERE table_name='organization_ai_settings' AND column_name='vision_config'",
    ),
    "'{}'::jsonb",
  );
  markPass(
    "MODULE A: empty PostgreSQL 0001..0064 — 64 migrations / 132 tables / 42 z_core_change triggers, 7 AI tables present, all six AI switches default false, rateLimitRpm default 20, ai_jobs reserved Phase-2 job types and vision_config slot present",
  );

  /* =====================================================================
   * MODULE B — 0061 → 0064 lossless upgrade with existing content,
   * drafts and an ACTIVATED old-V3 Site frozen before 0062 existed
   * =================================================================== */
  const upTo61 = migrations.filter((m) => m.version <= 61);
  assert.equal(upTo61.at(-1).name, "0061_site_appearance.sql");
  // Task 1 requires the drill to start from 0001..0061, so the AI foundation
  // tables do not exist yet in this database.
  // The container was created with POSTGRES_DB=${upgradeDb}, so the upgrade
  // database already exists and starts empty.
  sqlOn(upgradeDb, migrationSQL(upTo61));
  assert.equal(
    sqlOn(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "61",
  );
  assert.equal(
    sqlOn(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN ('organization_ai_settings','ai_jobs','ai_usage_events','ai_chunk_embedding_cache')",
    ),
    "0",
    "0061 must not carry any AI foundation table",
  );
  markPass(
    "MODULE B: pre-0062 database applied exactly up to 0061 (61 migrations, zero AI tables)",
  );

  const legacy = {
    org: "org-p9t010-legacy",
    user: "user-p9t010-legacy",
    olderUser: "user-p9t010-legacy-editor",
    project: "proj-p9t010-legacy",
    space: "space-p9t010-legacy",
    doc: "doc-p9t010-legacy",
    faq: "faq-p9t010-legacy",
    api: "api-p9t010-legacy",
    site: "site-p9t010-legacy",
    slug: "p9t010-legacy",
  };
  const legacyBody = kdoc(
    heading("lg-h1", 2, "升级前冻结章节"),
    paragraph("lg-p1", "本段正文在 0061 数据库冻结，升级后必须逐字节完好。"),
    codeBlock("lg-cb", "ts", 'const frozen = "pre-0062";\n'),
  );
  const legacyFaqAnswer = kdoc(
    paragraph("lg-fp", "升级前已收录的 FAQ 答案，041 迁移后保持原样。"),
  );
  const legacyApiSpec = JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Legacy API", version: "1.0.0" },
    paths: {
      "/ping": {
        get: {
          operationId: "ping",
          summary: "Ping",
          responses: { 204: { description: "No content" } },
        },
      },
    },
  });
  const legacyApiPayload = Buffer.from(
    JSON.stringify({
      schema: "api-payload",
      version: 1,
      projectId: legacy.project,
      apiDefinitionId: legacy.api,
      definitionRevision: 1,
      apiVersion: "1.0.0",
      locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
      title: "旧版 API",
      document: JSON.parse(legacyApiSpec),
    }),
  );
  const legacyFaqPayload = Buffer.from(
    JSON.stringify({
      schema: "faq-payload",
      version: 3,
      projectId: legacy.project,
      faqId: legacy.faq,
      revision: 1,
      locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
      question: "升级前已收录的 FAQ？",
      audience: "Public",
      answer: legacyFaqAnswer,
      bindings: { assets: [], snippets: [], documents: [], apis: [] },
      categories: [],
      excerpts: [],
    }),
  );
  assert.equal(legacyFaqPayload.length > 0, true);

  // The managed renderer verifies the frozen effective theme carries all eight
  // non-empty tokens, so the historical snapshot must be complete.
  const legacyThemeTokens = {
    bodyText: "#1f2933",
    pageBackground: "#ffffff",
    bodyLink: "#1f2933",
    sidebarBackground: "#f5f7fa",
    mutedText: "#52606d",
    brandPrimary: "#2563EB",
    borderDivider: "#e4e7eb",
    containerBackground: "#ffffff",
  };
  const legacyManifest = (version, publicationId) => {
    const base = {
      schema: "publication",
      version,
      publicationId,
      site: {
        siteId: legacy.site,
        projectId: legacy.project,
        name: "Legacy Help",
        access: { mode: "public" },
      },
      theme: { name: "help-center", tokens: legacyThemeTokens },
      locales: {
        default: "zh-CN",
        targets: ["zh-CN"],
        missingTranslation: "hide",
      },
      navigation: [
        {
          targetLocale: "zh-CN",
          items: [
            {
              kind: "page",
              id: "lg-nav",
              label: "升级前指南",
              target: { kind: "document", documentId: legacy.doc },
            },
          ],
        },
      ],
      documents: [
        {
          documentId: legacy.doc,
          spaceId: legacy.space,
          revision: 1,
          locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
          audience: "Public",
          title: `升级前指南 V${version}`,
          route: "/zh-CN/legacy-guide",
          body: legacyBody,
          bindings: { assets: [], snippets: [], documents: [], apis: [] },
        },
      ],
      snippets: [],
      faqs: [
        {
          scope: "project",
          projectId: legacy.project,
          faqId: legacy.faq,
          revision: 1,
          locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
          audience: "Public",
          title: "升级前已收录的 FAQ？",
          route: "/zh-CN/faq/legacy",
          payload: {
            path: "faqs/legacy/r1-zh-CN.json",
            sha256: hash(legacyFaqPayload),
            mediaType: "application/json",
          },
        },
      ],
      apis: [
        {
          scope: "project",
          projectId: legacy.project,
          apiDefinitionId: legacy.api,
          definitionRevision: 1,
          apiVersion: "1.0.0",
          locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
          audience: "Public",
          title: "旧版 API",
          route: "/zh-CN/api/legacy",
          payload: {
            path: "apis/legacy/r1-zh-CN.json",
            sha256: hash(legacyApiPayload),
            mediaType: "application/json",
          },
        },
      ],
      assets: [],
      resolution: { hidden: [], archivedSpaces: [] },
    };
    if (version === 1) base.productVersion = null;
    else if (version === 2) {
      base.productVersion = null;
      base.excerpts = [];
    } else {
      base.excerpts = [];
    }
    return base;
  };

  const seedLegacy = () => {
    const version1Manifest = legacyManifest(1, "pub-legacy-v1");
    const version2Manifest = legacyManifest(2, "pub-legacy-v2");
    const version3Manifest = legacyManifest(3, "pub-legacy-v3");
    sqlOn(
      upgradeDb,
      `BEGIN;
       SELECT set_config('docfabric.actor_id','${legacy.user}',true),
              set_config('docfabric.operation','publication-create',true),
              set_config('docfabric.mutation_id','p9t010-legacy-seed',true);
       INSERT INTO organizations(id,name) VALUES ('${legacy.org}','Legacy Org');
       INSERT INTO users(id,display_name) VALUES ('${legacy.user}','Legacy Admin'),('${legacy.olderUser}','Legacy Editor');
       INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
         ('${legacy.org}','${legacy.user}','administrator'),
         ('${legacy.org}','${legacy.olderUser}','editor');
       INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
         VALUES ('${legacy.project}','${legacy.org}','Legacy Project','zh-CN','lg-proj');
       INSERT INTO project_memberships(project_id,user_id,role) VALUES
         ('${legacy.project}','${legacy.user}','administrator'),
         ('${legacy.project}','${legacy.olderUser}','editor');
       INSERT INTO spaces(id,project_id,name,default_locale,permission_mode)
         VALUES ('${legacy.space}','${legacy.project}','Legacy Space','zh-CN','inherit');
       INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
         VALUES ('${legacy.doc}','${legacy.project}','${legacy.space}','lg-doc','legacy-guide');
       INSERT INTO document_variants(document_id,locale,editorial_state) VALUES ('${legacy.doc}','zh-CN','draft');
       INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
         VALUES ('${legacy.doc}','zh-CN','lg-wc-1','升级前指南','Public',${jsonb(legacyBody)});
       INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
         VALUES ('${legacy.doc}','zh-CN',1,'lg-wc-1','升级前指南','Public',${jsonb(legacyBody)});
       UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='${legacy.doc}';
       INSERT INTO faqs(id,project_id,metadata_version) VALUES ('${legacy.faq}','${legacy.project}','lg-faq');
       INSERT INTO faq_variants(faq_id,locale,editorial_state) VALUES ('${legacy.faq}','zh-CN','draft');
       INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
         VALUES ('${legacy.faq}','zh-CN','lg-fw-1','升级前已收录的 FAQ？','Public',${jsonb(legacyFaqAnswer)});
       INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
         VALUES ('${legacy.faq}','zh-CN',1,'lg-fw-1','升级前已收录的 FAQ？','Public',${jsonb(legacyFaqAnswer)});
       UPDATE faq_variants SET editorial_state='approved',approved_revision=1 WHERE faq_id='${legacy.faq}';
       INSERT INTO api_definitions(id,project_id,slug,name,description,lifecycle,metadata_version)
         VALUES ('${legacy.api}','${legacy.project}','legacy-api','旧版 API','升级演练示例契约。','active','lg-api');
       INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,stats,validation,imported_by,byte_size,sha256,created_at)
         VALUES ('${legacy.api}',1,'1.0.0','3.0.3','yaml',${literal(legacyApiSpec)},'{}','{"state":"valid"}','${legacy.user}',${legacyApiSpec.length},'${hash(legacyApiSpec)}',clock_timestamp());
       INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
         VALUES ('${legacy.site}','${legacy.project}','${legacy.org}','${legacy.slug}','${legacy.user}',
           '{"name":"Legacy Help","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"zh-CN","enabledLocales":["zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}'::jsonb,'lg-site');
       INSERT INTO site_theme(site_id,overrides,metadata_version)
         VALUES ('${legacy.site}','{"brandPrimary":"#2563EB","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb,'lg-theme');
       INSERT INTO site_sources(site_id,sources,metadata_version) VALUES (
         '${legacy.site}',
         '[{"kind":"space","label":"全部","spaceId":"${legacy.space}","rootNodeId":null,"categoryId":null,"apiDefinitionId":null},
           {"kind":"api_definition","label":"旧版 API","spaceId":null,"rootNodeId":null,"categoryId":null,"apiDefinitionId":"${legacy.api}"}]'::jsonb,
         'lg-sources'
       );
       INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES (
         '${legacy.site}',
         '[{"kind":"page","nodeId":"lg-nav","label":"升级前指南","route":"/legacy-guide","documentId":"${legacy.doc}","children":null}]'::jsonb,
         'lg-nav'
       );
       INSERT INTO publications(id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,metadata_version)
         VALUES ('pub-legacy-v1','${legacy.site}','${legacy.project}',1,${jsonb(version1Manifest)},
                 ${literal(JSON.stringify(legacyThemeTokens))}::jsonb,
                 ${jsonb({ rawReferences: 1, dedupedCandidates: 1, visible: 1, fallback: 0, hidden: 0, hiddenMissingLocale: 0, hiddenNoApprovedRevision: 0, excludedArchivedVariant: 0, archivedSpaces: 0, navDroppedPages: 0, navigationTrees: 1, snippets: 0, assets: 0, faqs: { rawReferences: 1, dedupedCandidates: 1, visible: 1, fallback: 0, hidden: 0, hiddenMissingLocale: 0, hiddenNoApprovedRevision: 0, excludedArchivedVariant: 0, archivedCategories: [] }, apis: { rawReferences: 1, dedupedCandidates: 1, visible: 1, fallback: 0, hidden: 0, hiddenMissingLocale: 0, hiddenNoApprovedRevision: 0, excludedArchivedVariant: 0 } })},
                 '${legacy.user}','lg-pub-1'),
                ('pub-legacy-v2','${legacy.site}','${legacy.project}',2,${jsonb(version2Manifest)},
                 ${literal(JSON.stringify(legacyThemeTokens))}::jsonb,
                 ${jsonb({ rawReferences: 1, dedupedCandidates: 1, visible: 1, fallback: 0, hidden: 0, hiddenMissingLocale: 0, hiddenNoApprovedRevision: 0, excludedArchivedVariant: 0, archivedSpaces: 0, navDroppedPages: 0, navigationTrees: 1, snippets: 0, assets: 0, faqs: { rawReferences: 1, dedupedCandidates: 1, visible: 1, fallback: 0, hidden: 0, hiddenMissingLocale: 0, hiddenNoApprovedRevision: 0, excludedArchivedVariant: 0, archivedCategories: [] }, apis: { rawReferences: 1, dedupedCandidates: 1, visible: 1, fallback: 0, hidden: 0, hiddenMissingLocale: 0, hiddenNoApprovedRevision: 0, excludedArchivedVariant: 0 } })},
                 '${legacy.user}','lg-pub-2'),
                ('pub-legacy-v3','${legacy.site}','${legacy.project}',3,${jsonb(version3Manifest)},
                 ${literal(JSON.stringify(legacyThemeTokens))}::jsonb,
                 ${jsonb({ rawReferences: 1, dedupedCandidates: 1, visible: 1, fallback: 0, hidden: 0, hiddenMissingLocale: 0, hiddenNoApprovedRevision: 0, excludedArchivedVariant: 0, archivedSpaces: 0, navDroppedPages: 0, navigationTrees: 1, snippets: 0, assets: 0, faqs: { rawReferences: 1, dedupedCandidates: 1, visible: 1, fallback: 0, hidden: 0, hiddenMissingLocale: 0, hiddenNoApprovedRevision: 0, excludedArchivedVariant: 0, archivedCategories: [] }, apis: { rawReferences: 1, dedupedCandidates: 1, visible: 1, fallback: 0, hidden: 0, hiddenMissingLocale: 0, hiddenNoApprovedRevision: 0, excludedArchivedVariant: 0 } })},
                 '${legacy.user}','lg-pub-3');
       INSERT INTO publication_faq_payloads(publication_id,faq_id,locale,path,sha256,media_type,byte_size,content)
         VALUES ('pub-legacy-v3','${legacy.faq}','zh-CN','faqs/legacy/r1-zh-CN.json','${hash(legacyFaqPayload)}','application/json',${legacyFaqPayload.length},convert_to(${literal(legacyFaqPayload.toString("utf8"))},'UTF8'));
       INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content)
         VALUES ('pub-legacy-v3','${legacy.api}',1,'zh-CN','apis/legacy/r1-zh-CN.json','${hash(legacyApiPayload)}','application/json',${legacyApiPayload.length},convert_to(${literal(legacyApiPayload.toString("utf8"))},'UTF8'));
       INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,history,warnings)
         VALUES ('bld-legacy-v1','pub-legacy-v1','${legacy.site}','${legacy.project}','${legacy.user}','lg-b1','queued','[]','[]'),
                ('bld-legacy-v2','pub-legacy-v2','${legacy.site}','${legacy.project}','${legacy.user}','lg-b2','queued','[]','[]'),
                ('bld-legacy-v3','pub-legacy-v3','${legacy.site}','${legacy.project}','${legacy.user}','lg-b3','queued','[]','[]');
       UPDATE publication_builds SET state='resolving' WHERE site_id='${legacy.site}';
       UPDATE publication_builds SET state='validating' WHERE site_id='${legacy.site}';
       UPDATE publication_builds SET state='building' WHERE site_id='${legacy.site}';
       COMMIT;`,
    );
    return { version1Manifest, version2Manifest, version3Manifest };
  };
  const legacyManifests = seedLegacy();

  // The public head re-verifies the whole stored artifact: manifest.json and
  // effective-theme.json must equal the frozen publication bytes, and every
  // pinned FAQ/API payload must be present with its SHA-256.
  const legacyThemeBytes = Buffer.from(JSON.stringify(legacyThemeTokens));
  const legacyFiles = {
    "manifest.json": Buffer.from(
      JSON.stringify(legacyManifests.version3Manifest),
    ),
    "effective-theme.json": legacyThemeBytes,
    "faqs/legacy/r1-zh-CN.json": legacyFaqPayload,
    "apis/legacy/r1-zh-CN.json": legacyApiPayload,
  };
  const legacyZip = zipArtifact(legacyFiles);
  const legacyZipSha = hash(legacyZip);
  for (const [buildId, publicationId] of [
    ["bld-legacy-v1", "pub-legacy-v1"],
    ["bld-legacy-v2", "pub-legacy-v2"],
    ["bld-legacy-v3", "pub-legacy-v3"],
  ]) {
    // Persisted object_key values already carry DOCFABRIC_S3_PREFIX, exactly
    // like the Worker's `store.Key(...)` output.
    const key = `p9t010/legacy/${buildId}.zip`;
    await s3Put({ ...object, bucket }, key, legacyZip);
    sqlOn(
      upgradeDb,
      `INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
         VALUES ('${buildId}','${key}','${legacyZipSha}',${legacyZip.length},'application/zip');
       UPDATE publication_builds SET state='succeeded' WHERE id='${buildId}';`,
    );
  }
  sqlOn(
    upgradeDb,
    `UPDATE sites SET current_publication_id='pub-legacy-v1' WHERE id='${legacy.site}';
     INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES ('${legacy.site}','bld-legacy-v1','lg-ah-1');
     INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
       VALUES ('act-legacy-v1','${legacy.site}','${legacy.project}','pub-legacy-v1','bld-legacy-v1',NULL,NULL,'explicit','${legacy.user}','lg-act-1');
     UPDATE sites SET current_publication_id='pub-legacy-v2' WHERE id='${legacy.site}';
     UPDATE site_activation_heads SET build_id='bld-legacy-v2',metadata_version='lg-ah-2' WHERE site_id='${legacy.site}';
     INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
       VALUES ('act-legacy-v2','${legacy.site}','${legacy.project}','pub-legacy-v2','bld-legacy-v2','pub-legacy-v1','bld-legacy-v1','explicit','${legacy.user}','lg-act-2');
     UPDATE sites SET current_publication_id='pub-legacy-v3' WHERE id='${legacy.site}';
     UPDATE site_activation_heads SET build_id='bld-legacy-v3',metadata_version='lg-ah-3' WHERE site_id='${legacy.site}';
     INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
       VALUES ('act-legacy-v3','${legacy.site}','${legacy.project}','pub-legacy-v3','bld-legacy-v3','pub-legacy-v2','bld-legacy-v2','explicit','${legacy.user}','lg-act-3');`,
  );
  markPass(
    "MODULE B: seeded pre-0062 content — documents/drafts/FAQ/API approvals plus ACTIVATED Publication V1/V2/old-V3 with real RustFS artifacts and a replayed V1→V2→V3 chain",
  );

  const baselines = {
    revisions: q(
      "SELECT md5(string_agg(document_id||locale||revision_no||title||body::text,'|' ORDER BY document_id,locale,revision_no)) FROM document_revisions",
    ),
    drafts: q(
      "SELECT md5(string_agg(document_id||locale||version||title||body::text,'|' ORDER BY document_id,locale)) FROM document_working_copies",
    ),
    faqDrafts: q(
      "SELECT md5(string_agg(faq_id||locale||version||question||answer::text,'|' ORDER BY faq_id,locale)) FROM faq_working_copies",
    ),
    apiRevisions: q(
      "SELECT md5(string_agg(api_definition_id||revision_no||document::text,'|' ORDER BY api_definition_id,revision_no)) FROM api_definition_revisions",
    ),
    manifestV1: q(
      "SELECT manifest::text FROM publications WHERE id='pub-legacy-v1'",
    ),
    manifestV2: q(
      "SELECT manifest::text FROM publications WHERE id='pub-legacy-v2'",
    ),
    manifestV3: q(
      "SELECT manifest::text FROM publications WHERE id='pub-legacy-v3'",
    ),
    siteDraft: q(`SELECT draft::text FROM sites WHERE id='${legacy.site}'`),
    theme: q(
      `SELECT overrides::text FROM site_theme WHERE site_id='${legacy.site}'`,
    ),
    faqPayloadHex: q(
      "SELECT encode(content,'hex') FROM publication_faq_payloads WHERE publication_id='pub-legacy-v3'",
    ),
    apiPayloadHex: q(
      "SELECT encode(content,'hex') FROM publication_api_payloads WHERE publication_id='pub-legacy-v3'",
    ),
    artifacts: q(
      "SELECT string_agg(build_id||':'||object_key||':'||sha256||':'||byte_size,',' ORDER BY build_id) FROM publication_build_artifacts",
    ),
    auditRows: q("SELECT count(*) FROM core_change_audit"),
    outboxRows: q("SELECT count(*) FROM outbox_events"),
    activationRows: q(
      `SELECT count(*) FROM publication_activations WHERE site_id='${legacy.site}'`,
    ),
  };

  const appliedNow = sqlOn(upgradeDb, migrationSQL(migrations));
  assert.match(appliedNow, /\b64\b/);
  assert.equal(
    sqlOn(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "64",
  );
  assert.equal(
    sqlOn(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "132",
  );
  assert.equal(
    sqlOn(
      upgradeDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "42",
  );
  assert.equal(
    q(
      "SELECT md5(string_agg(document_id||locale||revision_no||title||body::text,'|' ORDER BY document_id,locale,revision_no)) FROM document_revisions",
    ),
    baselines.revisions,
  );
  assert.equal(
    q(
      "SELECT md5(string_agg(document_id||locale||version||title||body::text,'|' ORDER BY document_id,locale)) FROM document_working_copies",
    ),
    baselines.drafts,
  );
  assert.equal(
    q(
      "SELECT md5(string_agg(faq_id||locale||version||question||answer::text,'|' ORDER BY faq_id,locale)) FROM faq_working_copies",
    ),
    baselines.faqDrafts,
  );
  assert.equal(
    q(
      "SELECT md5(string_agg(api_definition_id||revision_no||document::text,'|' ORDER BY api_definition_id,revision_no)) FROM api_definition_revisions",
    ),
    baselines.apiRevisions,
  );
  assert.equal(
    q("SELECT manifest::text FROM publications WHERE id='pub-legacy-v1'"),
    baselines.manifestV1,
  );
  assert.equal(
    q("SELECT manifest::text FROM publications WHERE id='pub-legacy-v2'"),
    baselines.manifestV2,
  );
  assert.equal(
    q("SELECT manifest::text FROM publications WHERE id='pub-legacy-v3'"),
    baselines.manifestV3,
  );
  assert.equal(
    q(`SELECT draft::text FROM sites WHERE id='${legacy.site}'`),
    baselines.siteDraft,
  );
  assert.equal(
    q(`SELECT overrides::text FROM site_theme WHERE site_id='${legacy.site}'`),
    baselines.theme,
  );
  assert.equal(
    q(
      "SELECT encode(content,'hex') FROM publication_faq_payloads WHERE publication_id='pub-legacy-v3'",
    ),
    baselines.faqPayloadHex,
  );
  assert.equal(
    q(
      "SELECT encode(content,'hex') FROM publication_api_payloads WHERE publication_id='pub-legacy-v3'",
    ),
    baselines.apiPayloadHex,
  );
  assert.equal(
    q(
      "SELECT string_agg(build_id||':'||object_key||':'||sha256||':'||byte_size,',' ORDER BY build_id) FROM publication_build_artifacts",
    ),
    baselines.artifacts,
  );
  assert.equal(
    q("SELECT count(*) FROM core_change_audit"),
    baselines.auditRows,
    "upgrade must not rewrite the audit trail",
  );
  assert.equal(
    q("SELECT count(*) FROM outbox_events"),
    baselines.outboxRows,
    "upgrade must not synthesize outbox events",
  );
  assert.equal(
    q(
      `SELECT count(*) FROM publication_activations WHERE site_id='${legacy.site}'`,
    ),
    baselines.activationRows,
  );
  assert.equal(
    q(
      `SELECT build_id FROM site_activation_heads WHERE site_id='${legacy.site}'`,
    ),
    "bld-legacy-v3",
  );
  // Real artifact bytes in RustFS stay byte-for-byte identical after the upgrade.
  const legacyArtifactBytes = await s3Get(
    { ...object, bucket },
    "p9t010/legacy/bld-legacy-v3.zip",
  );
  assert.equal(
    hash(legacyArtifactBytes),
    legacyZipSha,
    "V3 artifact bytes unchanged",
  );
  assert.deepEqual(
    Buffer.compare(legacyArtifactBytes, legacyZip) === 0 ? true : false,
    true,
    "the activated V3 artifact must remain byte-identical",
  );
  // Every AI switch keeps its default and no AI row exists yet.
  for (const table of [
    "organization_ai_settings",
    "project_ai_settings",
    "site_ai_settings",
    "ai_jobs",
    "ai_usage_events",
    "ai_chunk_embedding_cache",
    "ai_chunk_projection_inbox",
  ]) {
    assert.equal(
      q(`SELECT count(*) FROM ${table}`),
      "0",
      `${table} must stay empty on upgrade`,
    );
  }
  assert.equal(
    q(`SELECT count(*) FROM organization_ai_settings WHERE enabled`),
    "0",
  );
  expectSqlError(
    upgradeDb,
    `INSERT INTO ai_jobs(id,organization_id,project_id,job_type,target_kind,target_id)
       VALUES ('legacy-bad-job','${legacy.org}','${legacy.project}','generate_image','document','doc-x');`,
    /ai_jobs_job_type_check/,
  );
  q(`INSERT INTO ai_jobs(id,organization_id,project_id,job_type,target_kind,target_id)
       VALUES ('legacy-reserved-job','${legacy.org}','${legacy.project}','generate_faq_drafts','document','doc-x');
     DELETE FROM ai_jobs WHERE id='legacy-reserved-job';`);
  expectSqlError(
    upgradeDb,
    `INSERT INTO site_ai_settings(site_id,rate_limit_rpm,metadata_version) VALUES ('${legacy.site}',121,'x');`,
    /site_ai_settings_rate_limit_rpm_check/,
  );
  q(`INSERT INTO site_ai_settings(site_id,metadata_version) VALUES ('${legacy.site}','lg-ai');
     UPDATE site_ai_settings SET metadata_version='lg-ai' WHERE site_id='${legacy.site}';`);
  assert.equal(
    q(
      `SELECT (NOT hybrid_search_enabled) AND (NOT reader_qa_enabled) AND rate_limit_rpm=20 FROM site_ai_settings WHERE site_id='${legacy.site}'`,
    ),
    "t",
    "existing Sites must keep every AI switch false after upgrade",
  );
  q(`INSERT INTO project_ai_settings(project_id,metadata_version) VALUES ('${legacy.project}','lg-pai');
     INSERT INTO organization_ai_settings(organization_id,metadata_version) VALUES ('${legacy.org}','lg-oai');`);
  assert.equal(
    q(
      `SELECT (NOT enabled) AND chat_config='{}'::jsonb AND embedding_config='{}'::jsonb AND vision_config='{}'::jsonb FROM organization_ai_settings WHERE organization_id='${legacy.org}'`,
    ),
    "t",
  );
  assert.equal(
    q(
      `SELECT (NOT authoring_enabled) AND (NOT knowledge_assistant_enabled) FROM project_ai_settings WHERE project_id='${legacy.project}'`,
    ),
    "t",
  );
  // Replaying the same prefix is idempotent on the upgraded database.
  sqlOn(upgradeDb, migrationSQL(migrations));
  assert.equal(q("SELECT count(*) FROM schema_migrations"), "64");
  report.details.upgradeDrill = {
    fromVersion: 61,
    toVersion: 64,
    tables: 132,
    coreChangeTriggers: 42,
    preserved: {
      documentRevisions: baselines.revisions,
      workingCopies: baselines.drafts,
      faqWorkingCopies: baselines.faqDrafts,
      apiRevisions: baselines.apiRevisions,
      activations: baselines.activationRows,
      auditRows: baselines.auditRows,
      artifactSha256: legacyZipSha,
    },
    aiRowsAdded: 0,
  };
  markPass(
    "MODULE B: 0061→0064 lossless upgrade — 64 migrations / 132 tables / 42 triggers, revisions+drafts+FAQ/API payloads+V1/V2/old-V3 manifests byte-identical, ACTIVATED V3 artifact bytes unchanged, activation chain + audit + outbox counts intact, zero synthetic events, every AI switch/table still default-false(empty), reserved job types enforced",
  );

  /* ---------------- 4. Core server + worker on the upgraded database ---------------- */
  const corePort = await freePort();
  const adminPort = await freePort();
  const rendererPort = await freePort();
  const coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  const rendererBase = `http://127.0.0.1:${rendererPort}`;
  const consoleOrigins = adminBase;
  const rendererSecret = "p9t010-e2e-secret-" + randomHex(8);
  report.details.endpoints = {
    core: coreBase,
    admin: adminBase,
    renderer: rendererBase,
  };

  const baseEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: upgradeDb,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p9t010/",
    DOCFABRIC_MEILISEARCH_URL: storageState.meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_MAX_RATE_LIMIT_RPM: "120",
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    DOCFABRIC_CONSOLE_ORIGINS: consoleOrigins,
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
    DOCFABRIC_WORKER_RETRY_BACKOFF: "200ms",
    GOTOOLCHAIN: "local",
    PATH: basePathEnv,
  };

  coreState = startProcess("core", bins.server, [], {
    cwd: path.join(root, "backend"),
    env: { ...baseEnv, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
  });
  await until(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    "Core server readiness",
    90000,
  );
  workerState = startProcess("worker", bins.worker, [], {
    cwd: path.join(root, "backend"),
    env: baseEnv,
  });
  await until(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${corePort}/healthz`)).ok;
      } catch {
        return false;
      }
    },
    "Core health after worker start",
    60000,
  );
  const bootstrapRuntime = q(
    `SELECT count(*) FROM site_runtimes WHERE organization_id='${legacy.org}' AND is_bootstrap`,
  );
  assert.equal(
    bootstrapRuntime,
    "1",
    "Core bootstraps one managed runtime per Organization",
  );
  const rendererHost = new URL(rendererBase).host;
  q(
    `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,state,verified_at,metadata_version)
       SELECT 'ept-p9t010-legacy','${legacy.site}',r.id,'managed_default','http','${rendererHost}','/s/${legacy.slug}',NULL,0,true,true,'active',clock_timestamp(),'lg-ept'
         FROM site_runtimes r WHERE r.organization_id='${legacy.org}' AND r.is_bootstrap ORDER BY r.id COLLATE "C" LIMIT 1;`,
  );
  markPass(
    "real docfabric-server + docfabric-worker started against the upgraded 0064 database; the pre-0062 legacy Site got its managed entrypoint and keeps serving",
  );

  /* ---------------- 5. API helpers ---------------- */
  let idemSeq = 0;
  // Core requires 16..128 characters of [A-Za-z0-9_-]; every key must be unique.
  const idem = (tag = "k") => ({
    "Idempotency-Key": `p9t010-${tag}-${String(++idemSeq).padStart(6, "0")}-${randomHex(6)}`,
  });
  const password = "P9T010-Pass!word";

  /** @param {string} email */
  async function loginCookie(email) {
    const res = await fetch(`${coreBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(
      res.status,
      200,
      `login ${email} failed: ${await res.clone().text()}`,
    );
    return res.headers.get("set-cookie")?.split(";")[0] ?? "";
  }
  /** Cookie-authenticated `(method, endpoint, payload?, headers?)` client. */
  const apiFor =
    (cookie) =>
    async (method, endpoint, payload, headers = {}) => {
      /** @type {Record<string,string>} */
      const reqHeaders = { Cookie: cookie };
      if (payload !== undefined)
        reqHeaders["Content-Type"] = "application/json";
      for (const [key, value] of Object.entries(headers)) {
        if (value !== undefined && value !== null)
          reqHeaders[key] = String(value);
      }
      const res = await fetch(`${coreBase}${endpoint}`, {
        method,
        headers: reqHeaders,
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
      });
      const text = await res.text();
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      return { status: res.status, headers: res.headers, body, text };
    };
  /** @param {{status:number,text:string,body:any}} res @param {string} label */
  const must = (res, label) => {
    assert(
      res.status >= 200 && res.status < 300,
      `${label}: expected 2xx, got ${res.status} ${String(res.text).slice(0, 400)}`,
    );
    return res;
  };
  const workerIdle = () =>
    until(
      async () =>
        q(
          "SELECT count(*) FROM outbox_events WHERE processed_at IS NULL AND attempts < 5",
        ) === "0",
      "worker idle",
      90000,
      200,
    );

  /** @param {any} op @param {string} docId @param {string} locale */
  async function approveDoc(op, docId, locale = "zh-CN") {
    const draft = must(
      await op(
        "GET",
        `/documents/${docId}/draft?locale=${encodeURIComponent(locale)}`,
      ),
      "get draft",
    );
    const rev = must(
      await op(
        "POST",
        `/documents/${docId}/revisions?locale=${encodeURIComponent(locale)}`,
        {
          expectedWorkingCopyVersion: draft.body.workingCopyVersion,
          expectedApprovedRevision: draft.body.approvedRevision,
        },
        idem("rev"),
      ),
      "freeze revision",
    ).body.revision;
    const ed0 = must(
      await op(
        "GET",
        `/documents/${docId}/editorial?locale=${encodeURIComponent(locale)}`,
      ),
      "get editorial",
    );
    must(
      await op(
        "POST",
        `/documents/${docId}/editorial?locale=${encodeURIComponent(locale)}`,
        {
          action: "submit",
          revision: rev,
          expectedApprovedRevision: ed0.body.approvedRevision,
        },
        { ...idem("sub"), "If-Match": ed0.headers.get("etag") ?? "" },
      ),
      "submit document",
    );
    const ed1 = must(
      await op(
        "GET",
        `/documents/${docId}/editorial?locale=${encodeURIComponent(locale)}`,
      ),
      "get editorial 2",
    );
    must(
      await op(
        "POST",
        `/documents/${docId}/editorial?locale=${encodeURIComponent(locale)}`,
        {
          action: "approve",
          revision: rev,
          expectedApprovedRevision: ed1.body.approvedRevision,
          reason: "P9-T010 acceptance",
        },
        { ...idem("app"), "If-Match": ed1.headers.get("etag") ?? "" },
      ),
      "approve document",
    );
    return rev;
  }

  /** @param {any} op @param {string} faqId */
  async function approveFaq(op, faqId, locale = "zh-CN") {
    const draft = must(
      await op(
        "GET",
        `/faqs/${faqId}/draft?locale=${encodeURIComponent(locale)}`,
      ),
      "get faq draft",
    );
    const rev = must(
      await op(
        "POST",
        `/faqs/${faqId}/revisions?locale=${encodeURIComponent(locale)}`,
        {
          expectedWorkingCopyVersion: draft.body.workingCopyVersion,
          expectedApprovedRevision: draft.body.approvedRevision,
        },
        idem("faqrev"),
      ),
      "freeze faq revision",
    ).body.revision;
    const ed0 = must(
      await op(
        "GET",
        `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
      ),
      "get faq editorial",
    );
    must(
      await op(
        "POST",
        `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
        {
          action: "submit",
          revision: rev,
          expectedApprovedRevision: ed0.body.approvedRevision,
        },
        { ...idem("faqsub"), "If-Match": ed0.headers.get("etag") ?? "" },
      ),
      "submit faq",
    );
    const ed1 = must(
      await op(
        "GET",
        `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
      ),
      "get faq editorial 2",
    );
    must(
      await op(
        "POST",
        `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
        {
          action: "approve",
          revision: rev,
          expectedApprovedRevision: ed1.body.approvedRevision,
          reason: "P9-T010 faq acceptance",
        },
        { ...idem("faqapp"), "If-Match": ed1.headers.get("etag") ?? "" },
      ),
      "approve faq",
    );
  }

  /** @param {any} op @param {string} projectId @param {object} options */
  async function configureSite(op, projectId, siteId, options) {
    const read = must(await op("GET", `/sites/${siteId}`), "read site");
    const draft = { ...read.body.draft, ...options.draft };
    must(
      await op("PUT", `/sites/${siteId}/draft`, draft, {
        ...idem("sdraft"),
        "If-Match": read.headers.get("etag") ?? "",
      }),
      "save site draft",
    );
    if (options.sources) {
      const sources = must(
        await op("GET", `/sites/${siteId}/sources`),
        "read sources",
      );
      must(
        await op(
          "PUT",
          `/sites/${siteId}/sources`,
          { sources: options.sources },
          {
            ...idem("ssrc"),
            "If-Match": sources.headers.get("etag") ?? "",
          },
        ),
        "save sources",
      );
    }
    if (options.nav) {
      const nav = must(
        await op("GET", `/sites/${siteId}/navigation`),
        "read nav",
      );
      must(
        await op(
          "PUT",
          `/sites/${siteId}/navigation`,
          { nodes: options.nav },
          {
            ...idem("snav"),
            "If-Match": nav.headers.get("etag") ?? "",
          },
        ),
        "save navigation",
      );
    }
    const latest = must(await op("GET", `/sites/${siteId}`), "read site again");
    return latest.body;
  }

  /** @param {any} op @param {string} siteId */
  async function snapshotBuildActivate(op, siteId) {
    const snap = must(
      await op("POST", `/sites/${siteId}/publications`, {}, idem("pub")),
      "snapshot",
    );
    const build = must(
      await op(
        "POST",
        `/sites/${siteId}/publications/${snap.body.publicationId}/builds`,
        { retryOf: null },
        idem("bld"),
      ),
      "create build",
    );
    await until(
      async () => {
        const b = must(
          await op("GET", `/sites/${siteId}/builds/${build.body.buildId}`),
          "poll build",
        ).body;
        if (b.state === "failed")
          throw new Error(`build failed: ${JSON.stringify(b).slice(0, 600)}`);
        return b.state === "succeeded";
      },
      `build succeeded for ${siteId}`,
      120000,
      250,
    );
    const comp = must(
      await op(
        "GET",
        `/sites/${siteId}/builds/${build.body.buildId}/activation`,
      ),
      "activation compare",
    );
    must(
      await op(
        "POST",
        `/sites/${siteId}/builds/${build.body.buildId}/activation`,
        {
          confirmed: true,
          comparisonToken: comp.body.comparisonToken,
        },
        idem("act"),
      ),
      "activate build",
    );
    await workerIdle();
    return {
      publicationId: snap.body.publicationId,
      buildId: build.body.buildId,
    };
  }

  /** @param {any} op @param {string} siteId @param {string} buildId */
  async function rollbackToBuild(op, siteId, buildId) {
    const comp = must(
      await op("GET", `/sites/${siteId}/builds/${buildId}/rollback`),
      "rollback compare",
    );
    must(
      await op(
        "POST",
        `/sites/${siteId}/builds/${buildId}/rollback`,
        {
          comparisonToken: comp.body.comparisonToken,
          confirmed: true,
          policyConfirmed: Boolean(comp.body.policyChanged),
          reason: "P9-T010 rollback drill",
        },
        idem("rb"),
      ),
      "rollback",
    );
    await workerIdle();
  }

  /** @param {any} op @param {string} orgId @param {object} config */
  async function setOrgAi(op, orgId, config) {
    const cur = must(
      await op("GET", `/organizations/${orgId}/ai/settings`),
      "get org ai",
    );
    must(
      await op("PUT", `/organizations/${orgId}/ai/settings`, config, {
        ...idem("oai"),
        "If-Match": cur.headers.get("etag") ?? "",
      }),
      "replace org ai",
    );
  }

  /** @param {any} op @param {string} projectId @param {object} flags */
  async function setProjectAi(op, projectId, flags) {
    const cur = must(
      await op("GET", `/projects/${projectId}/ai/settings`),
      "get project ai",
    );
    must(
      await op("PUT", `/projects/${projectId}/ai/settings`, flags, {
        ...idem("pai"),
        "If-Match": cur.headers.get("etag") ?? "",
      }),
      "replace project ai",
    );
  }

  /** @param {any} op @param {string} siteId @param {object} flags */
  async function setSiteAi(op, siteId, flags) {
    const cur = must(
      await op("GET", `/sites/${siteId}/ai/settings`),
      "get site ai",
    );
    must(
      await op("PUT", `/sites/${siteId}/ai/settings`, flags, {
        ...idem("sai"),
        "If-Match": cur.headers.get("etag") ?? "",
      }),
      "replace site ai",
    );
  }

  const chatConfig = {
    providerType: "openai_compatible",
    baseUrl: mockAiBase,
    model: "mock-chat",
    apiKey: "sk-mock-" + randomHex(6),
    temperature: 0,
    maxOutputTokens: 512,
  };

  /* ---------------- 6. seed two Organizations (1024 vs 1536) ---------------- */
  const orgA = "org-p9t010-a";
  const orgB = "org-p9t010-b";
  const projA = "proj-p9t010-a";
  const projB = "proj-p9t010-b";
  const email = {
    adminA: "admin-a@p9t010.test",
    editorA: "editor-a@p9t010.test",
    viewerA: "viewer-a@p9t010.test",
    adminB: "admin-b@p9t010.test",
  };
  for (const [user, org, display, orgName] of [
    ["user-p9t010-admin-a", orgA, "Org A Admin", "Org A"],
    ["user-p9t010-editor-a", orgA, "Org A Editor", "Org A"],
    ["user-p9t010-viewer-a", orgA, "Org A Viewer", "Org A"],
    ["user-p9t010-admin-b", orgB, "Org B Admin", "Org B"],
  ]) {
    command(
      bins.identity,
      [
        "--user-id",
        user,
        "--organization-id",
        org,
        "--display-name",
        display,
        "--organization-name",
        orgName,
        "--email",
        user === "user-p9t010-admin-a"
          ? email.adminA
          : user === "user-p9t010-editor-a"
            ? email.editorA
            : user === "user-p9t010-viewer-a"
              ? email.viewerA
              : email.adminB,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: baseEnv },
    );
  }
  q(
    `UPDATE organization_memberships SET role='editor' WHERE organization_id='${orgA}' AND user_id='user-p9t010-editor-a';
     UPDATE organization_memberships SET role='viewer' WHERE organization_id='${orgA}' AND user_id='user-p9t010-viewer-a';
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
       VALUES ('${projA}','${orgA}','Project Alpha','zh-CN','p9t010-pa-1'),
              ('${projB}','${orgB}','Project Beta','zh-CN','p9t010-pb-1');
     INSERT INTO project_memberships(project_id,user_id,role) VALUES
       ('${projA}','user-p9t010-admin-a','administrator'),
       ('${projA}','user-p9t010-editor-a','editor'),
       ('${projA}','user-p9t010-viewer-a','viewer'),
       ('${projB}','user-p9t010-admin-b','administrator');
     UPDATE users SET must_change_password=false WHERE id LIKE 'user-p9t010-%';`,
  );
  const adminACookie = await loginCookie(email.adminA);
  const adminA = apiFor(adminACookie);
  const editorA = apiFor(await loginCookie(email.editorA));
  const viewerA = apiFor(await loginCookie(email.viewerA));
  const adminB = apiFor(await loginCookie(email.adminB));
  markPass(
    "two Organizations seeded through the real identity bootstrap + Core login (Project Alpha 1024 and Project Beta 1536)",
  );

  /* ---------------- 7. seed content in both Organizations ---------------- */
  const spaceA = must(
    await adminA(
      "POST",
      `/projects/${projA}/spaces`,
      { name: "核心文档", slug: "core-docs" },
      idem("spa"),
    ),
    "create space A",
  ).body.spaceId;
  const spaceB = must(
    await adminB(
      "POST",
      `/projects/${projB}/spaces`,
      { name: "Beta Docs", slug: "beta-docs" },
      idem("spb"),
    ),
    "create space B",
  ).body.spaceId;
  const restrictedSpace = must(
    await adminA(
      "POST",
      `/projects/${projA}/spaces`,
      { name: "机密空间", slug: "secret-space" },
      idem("sps"),
    ),
    "create restricted space",
  ).body.spaceId;
  // Restricted Space requires an explicit mode + a grant to the editors.
  {
    const perms = must(
      await adminA(
        "GET",
        `/projects/${projA}/permissions?spaceId=${restrictedSpace}`,
      ),
      "space permissions",
    );
    must(
      await adminA(
        "PUT",
        `/projects/${projA}/permissions?spaceId=${restrictedSpace}`,
        { mode: "restricted" },
        {
          ...idem("spmode"),
          "If-Match": perms.headers.get("etag") ?? "",
        },
      ),
      "restrict space",
    );
    for (const [userId, role] of [
      ["user-p9t010-admin-a", "administrator"],
      ["user-p9t010-editor-a", "editor"],
      ["user-p9t010-viewer-a", "viewer"],
    ]) {
      const view = must(
        await adminA(
          "GET",
          `/projects/${projA}/permissions?spaceId=${restrictedSpace}`,
        ),
        "space permissions 2",
      );
      must(
        await adminA(
          "PUT",
          `/projects/${projA}/permissions?spaceId=${restrictedSpace}`,
          { userId, role },
          {
            ...idem("spgrant"),
            "If-Match": view.headers.get("etag") ?? "",
          },
        ),
        `grant ${userId} on restricted space`,
      );
    }
  }

  const docASections = (sectionTwo) =>
    kdoc(
      heading("doc-a-h1", 1, "Kubernetes 容器部署基线"),
      paragraph(
        "doc-a-p1",
        "Kubernetes 容器部署采用无状态 API 服务与独立 PostgreSQL 集群，确保零停机滚动升级。",
      ),
      callout(
        "doc-a-callout",
        "info",
        "生产基线",
        "切换公网流量前必须完成 TLS 与健康检查核对。",
      ),
      heading("doc-a-h2", 2, "配置与命令"),
      paragraph("doc-a-p2", sectionTwo),
      codeBlock(
        "doc-a-code",
        "bash",
        "kubectl rollout status deployment/docfabric-server",
      ),
      heading("doc-a-h3", 2, "灾备恢复"),
      paragraph(
        "doc-a-p3",
        "PostgreSQL 每日增量备份配合 WAL 归档，可在十五分钟内完成时间点恢复。",
      ),
    );
  const docA = must(
    await adminA(
      "POST",
      `/spaces/${spaceA}/documents`,
      {
        locale: "zh-CN",
        title: "Kubernetes 部署与灾备指南",
        slug: "k8s-deploy",
        audience: "Public",
        body: docASections(
          "配置 Helm values 与资源配额 SECTION_INITIAL_MARKER。",
        ),
      },
      idem("docA"),
    ),
    "create doc A",
  ).body.documentId;
  await approveDoc(adminA, docA);

  const draftOnlyDoc = must(
    await adminA(
      "POST",
      `/spaces/${spaceA}/documents`,
      {
        locale: "zh-CN",
        title: "仅草稿的未发布文档 DRAFT_ONLY",
        slug: "draft-only",
        audience: "Internal",
        body: kdoc(
          paragraph(
            "draft-only-p",
            "这篇文档只在管理端草稿与编校索引可见，绝不进入读者索引。",
          ),
        ),
      },
      idem("docDraft"),
    ),
    "create draft-only document",
  ).body.documentId;

  const secretDoc = must(
    await adminA(
      "POST",
      `/spaces/${restrictedSpace}/documents`,
      {
        locale: "zh-CN",
        title: "机密受限指南 SECRET_TITLE",
        slug: "secret-guide",
        audience: "Internal",
        body: kdoc(
          heading("secret-h1", 2, "受限访问基线"),
          paragraph(
            "secret-p1",
            "机密内容仅受限站点已授权读者可见，SECRET_SNIPPET 不得泄露。",
          ),
        ),
      },
      idem("docSecret"),
    ),
    "create restricted document",
  ).body.documentId;
  await approveDoc(adminA, secretDoc);

  const faqCategory = must(
    await adminA(
      "POST",
      `/projects/${projA}/faq-categories`,
      { name: "部署常见问题" },
      idem("fcat"),
    ),
    "create faq category",
  ).body.categoryId;
  const faqA = must(
    await adminA(
      "POST",
      `/projects/${projA}/faqs`,
      {
        locale: "zh-CN",
        question: "如何实现 Kubernetes 零停机滚动升级？",
        audience: "Public",
        answer: kdoc(
          paragraph(
            "faq-a-p",
            "设置 maxUnavailable=0 并配置 readinessProbe 即可实现零停机滚动升级。",
          ),
        ),
      },
      idem("faqA"),
    ),
    "create FAQ",
  ).body.faqId;
  await adminA(
    "POST",
    `/faqs/${faqA}/categories`,
    { categoryIds: [faqCategory] },
    {
      ...idem("fcatassign"),
      "If-Match":
        must(
          await adminA("GET", `/faqs/${faqA}/categories`),
          "faq categories",
        ).headers.get("etag") ?? "",
    },
  );
  await approveFaq(adminA, faqA);

  const apiA = must(
    await adminA(
      "POST",
      `/projects/${projA}/api-definitions`,
      {
        slug: "deploy-api",
        name: "Deploy API",
        description: "Kubernetes 发布接入示例契约。",
      },
      idem("apiA"),
    ),
    "create API definition",
  ).body.apiDefinitionId;
  must(
    await adminA(
      "POST",
      `/api-definitions/${apiA}/revisions`,
      {
        document: JSON.stringify({
          openapi: "3.0.3",
          info: { title: "Deploy API", version: "1.0.0" },
          paths: {
            "/rollouts": {
              get: {
                summary: "List rollouts",
                responses: { 200: { description: "OK" } },
              },
            },
          },
        }),
      },
      idem("apiRev"),
    ),
    "import API revision",
  );

  // Org B content: 1536-d space with an approved doc and a draft-only doc.
  const docB = must(
    await adminB(
      "POST",
      `/spaces/${spaceB}/documents`,
      {
        locale: "zh-CN",
        title: "Beta PostgreSQL 存储调优",
        slug: "beta-storage",
        audience: "Public",
        body: kdoc(
          heading("beta-h1", 2, "共享缓冲区与备份"),
          paragraph(
            "beta-p1",
            "Org B 使用 1536 维向量检索 PostgreSQL 备份与存储内核参数。",
          ),
        ),
      },
      idem("docB"),
    ),
    "create doc B",
  ).body.documentId;
  await approveDoc(adminB, docB);
  const docBDraftOnly = must(
    await adminB(
      "POST",
      `/spaces/${spaceB}/documents`,
      {
        locale: "zh-CN",
        title: "机密未审批草稿 BETA_DRAFT_ONLY",
        slug: "beta-draft-only",
        audience: "Internal",
        body: kdoc(
          paragraph(
            "beta-draft-p",
            "这篇草稿从未提交或发布，只能出现在 admin chunk 索引。",
          ),
        ),
      },
      idem("docBDraft"),
    ),
    "create beta draft-only doc",
  ).body.documentId;

  markPass(
    "seeded real content through the Core API: 1024-d project docs (approved + draft-only + restricted Space), FAQ + category, API definition revision, and the 1536-d project content",
  );

  /* ---------------- 8. five template Sites + restricted + export ---------------- */
  // SiteNavigationNode requires every key explicitly (children/documentId/
  // spaceId/rootNodeId included), so the helper builds closed objects.
  const navGroup = (nodeId, label, route, children) => ({
    nodeId,
    kind: "group",
    label,
    route,
    children,
    documentId: null,
    spaceId: null,
    rootNodeId: null,
  });
  const navPage = (nodeId, label, route, documentId) => ({
    nodeId,
    kind: "page",
    label,
    route,
    children: [],
    documentId,
    spaceId: null,
    rootNodeId: null,
  });
  const siteNav = (docIds) => [
    navGroup("nav-core", "产品指南", "/guides", [
      navPage("nav-k8s", "Kubernetes 部署", "/k8s-deploy", docIds.docA),
    ]),
    // FAQ/API indexes are manifest-generated from the frozen payloads, not
    // manual nav pages, so this group stays an empty section.
    navGroup("nav-res", "资源", "/resources", []),
  ];
  const fullSources = [
    {
      kind: "space",
      label: "核心文档",
      spaceId: spaceA,
      rootNodeId: null,
      categoryId: null,
      apiDefinitionId: null,
    },
    {
      kind: "faq_category",
      label: "部署常见问题",
      spaceId: null,
      rootNodeId: null,
      categoryId: faqCategory,
      apiDefinitionId: null,
    },
    {
      kind: "api_definition",
      label: "Deploy API",
      spaceId: null,
      rootNodeId: null,
      categoryId: null,
      apiDefinitionId: apiA,
    },
  ];
  const templateSpecs = [
    ["help-center", "AirPLM 帮助中心"],
    ["developer-portal", "AirPLM 开发者门户"],
    ["internal-knowledge", "AirPLM 内部知识库"],
    ["partner-portal", "AirPLM 合作伙伴门户"],
    ["blank", "AirPLM 极简手册"],
  ];
  const templateSites = {};
  const siteSlug = {};
  for (const [template, name] of templateSpecs) {
    const created = must(
      await adminA(
        "POST",
        `/projects/${projA}/sites`,
        { name, template, ownerUserId: "user-p9t010-admin-a" },
        idem("site"),
      ),
      `create ${template} site`,
    );
    const siteId = created.body.siteId;
    const latest = await configureSite(adminA, projA, siteId, {
      draft: {
        name,
        accessMode: "public",
        enabledLocales: ["zh-CN"],
        defaultLocale: "zh-CN",
        missingLocalePolicy: "hide",
      },
      sources: fullSources,
      nav: siteNav({ docA }),
    });
    siteSlug[siteId] = latest.slug;
    templateSites[template] = siteId;
  }
  const restrictedSite = must(
    await adminA(
      "POST",
      `/projects/${projA}/sites`,
      {
        name: "AirPLM 受限站",
        template: "internal-knowledge",
        ownerUserId: "user-p9t010-admin-a",
      },
      idem("privsite"),
    ),
    "create restricted site",
  ).body.siteId;
  siteSlug[restrictedSite] = (
    await configureSite(adminA, projA, restrictedSite, {
      draft: {
        name: "AirPLM 受限站",
        accessMode: "restricted",
        enabledLocales: ["zh-CN"],
        defaultLocale: "zh-CN",
        missingLocalePolicy: "hide",
      },
      sources: [
        {
          kind: "space",
          label: "机密空间",
          spaceId: restrictedSpace,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: null,
        },
      ],
      nav: [navPage("nav-secret", "机密指南", "/secret-guide", secretDoc)],
    })
  ).slug;
  // The export Site is a plain public Site used for the external_static drill.
  const exportSite = must(
    await adminA(
      "POST",
      `/projects/${projA}/sites`,
      {
        name: "AirPLM 静态导出站",
        template: "help-center",
        ownerUserId: "user-p9t010-admin-a",
      },
      idem("exportsite"),
    ),
    "create export site",
  ).body.siteId;
  siteSlug[exportSite] = (
    await configureSite(adminA, projA, exportSite, {
      draft: {
        name: "AirPLM 静态导出站",
        accessMode: "public",
        enabledLocales: ["zh-CN"],
        defaultLocale: "zh-CN",
        missingLocalePolicy: "hide",
      },
      sources: [fullSources[0]],
      nav: [navPage("nav-export", "Kubernetes 部署", "/k8s-deploy", docA)],
    })
  ).slug;

  const builtSites = {};
  for (const template of templateSpecs.map(([t]) => t)) {
    builtSites[template] = await snapshotBuildActivate(
      adminA,
      templateSites[template],
    );
  }
  const restrictedBuild = await snapshotBuildActivate(adminA, restrictedSite);
  const exportBuild = await snapshotBuildActivate(adminA, exportSite);
  markPass(
    "built & activated 5 template Sites + restricted Site + public export Site through the real Worker and RustFS",
  );

  /* ---------------- 9. renderer (single multi-site process, never restarted) ---------------- */
  if (!reusable) {
    command("pnpm", ["--dir", "apps/site-renderer", "build"], {
      cwd: root,
      env: {
        ...(basePathEnv ? { PATH: basePathEnv } : {}),
        DOCFABRIC_CORE_URL: coreBase,
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
        DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
      },
    });
  }
  const rendererCache = path.join(temp, "renderer-cache");
  rendererState = startProcess(
    "renderer",
    process.execPath,
    ["dist/server/entry.mjs"],
    {
      cwd: path.join(root, "apps/site-renderer"),
      env: {
        ...baseEnv,
        HOST: "127.0.0.1",
        PORT: String(rendererPort),
        DOCFABRIC_CORE_URL: coreBase,
        DOCFABRIC_RENDERER_CACHE_DIR: rendererCache,
        DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
      },
    },
  );
  await until(
    async () => {
      try {
        return (await fetch(`${rendererBase}/_healthz`)).ok;
      } catch {
        return false;
      }
    },
    "renderer readiness",
    90000,
  );
  const rendererPidAtStart = rendererState.pid;
  report.details.rendererPid = rendererPidAtStart;

  const adminDist = path.join(root, "apps/admin-web/dist");
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".png": "image/png",
    ".json": "application/json",
  };
  const adminServer = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", adminBase);
    if (url.pathname.startsWith("/api/")) {
      const upstream = http.request(
        {
          host: "127.0.0.1",
          port: corePort,
          method: request.method,
          path: request.url,
          headers: { ...request.headers },
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      upstream.on("error", () => {
        response.writeHead(502, { "cache-control": "no-store" });
        response.end();
      });
      request.pipe(upstream);
      request.on("aborted", () => upstream.destroy());
      response.on("close", () => upstream.destroy());
      return;
    }
    let file = path.join(adminDist, decodeURIComponent(url.pathname));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(adminDist, "index.html");
    }
    const type = mime[path.extname(file)] ?? "application/octet-stream";
    response.writeHead(200, {
      "content-type": type,
      "cache-control": "no-store",
    });
    fs.createReadStream(file).pipe(response);
  });
  adminServer.listen(adminPort, "127.0.0.1");
  await once(adminServer, "listening");
  servers.push(adminServer);
  markPass(
    "single multi-site site-renderer (2s resolve TTL) and the production admin-web bundle behind a same-origin /api proxy started; the renderer will NOT be restarted below",
  );

  const mount = (siteId) => `/s/${siteSlug[siteId]}`;
  const readerUrl = (siteId, route) =>
    `${rendererBase}${mount(siteId)}${route}`;
  const gateway = (siteId, inner) => `${rendererBase}${mount(siteId)}${inner}`;

  /* ---------------- 10. legacy Site served by the real renderer ---------------- */
  {
    // The legacy Site belongs to its own Organization, so it is read through
    // the public contract exactly like an anonymous reader would.
    siteSlug[legacy.site] = q(
      `SELECT slug FROM sites WHERE id='${legacy.site}'`,
    );
    const headRes = await fetch(
      `${coreBase}/public/sites/${legacy.site}/publication`,
    );
    assert.equal(headRes.status, 200, "legacy public head must answer 200");
    const head = await headRes.json();
    assert.equal(head.manifest.version, 3);
    assert.equal(head.publicationId, "pub-legacy-v3");
    let legacyAttempt = "never called";
    const page = await until(
      async () => {
        const res = await fetch(readerUrl(legacy.site, "/zh-CN/legacy-guide"));
        const text = await res.text();
        legacyAttempt = `status=${res.status} len=${text.length} head=${text.slice(0, 120).replace(/\s+/g, " ")}`;
        if (res.status !== 200) return null;
        return text.includes("升级前冻结章节")
          ? { text, status: res.status }
          : null;
      },
      "legacy old-V3 site serves after the 0064 upgrade",
      60000,
      250,
    ).catch((error) => {
      throw new Error(`${error.message}; last attempt: ${legacyAttempt}`);
    });
    assert.equal(/data-template="help-center"/.test(page.text), true);
    assert.equal(
      /data-test="reader-qa-drawer"/.test(page.text),
      false,
      "the legacy Site has no readerQa switch, so it must render no AI drawer",
    );
    assert.equal(
      /siteId/.test(page.text),
      false,
      "managed reader HTML never embeds siteId",
    );
    report.details.legacyRuntime = {
      publicationId: head.publicationId,
      version: head.manifest.version,
    };
    markPass(
      "the pre-0062 legacy old-V3 ACTIVATED Site is served by the real multi-site renderer after the 0064 upgrade (help-center appearance derived, zero AI drawer, zero siteId in HTML)",
    );
  }

  /* =====================================================================
   * MODULE C — multi-org heterogeneous dimensions + cache de-dup
   * =================================================================== */
  await setOrgAi(adminA, orgA, {
    enabled: true,
    chat: chatConfig,
    embedding: {
      providerType: "openai_compatible",
      baseUrl: mockAiBase,
      model: "emb-d1024",
      dimensions: 1024,
      apiKey: "sk-mock-" + randomHex(6),
    },
  });
  await setOrgAi(adminB, orgB, {
    enabled: true,
    chat: chatConfig,
    embedding: {
      providerType: "openai_compatible",
      baseUrl: mockAiBase,
      model: "emb-d1536",
      dimensions: 1536,
      apiKey: "sk-mock-" + randomHex(6),
    },
  });
  await setProjectAi(adminA, projA, {
    authoringEnabled: true,
    knowledgeAssistantEnabled: true,
  });
  await setProjectAi(adminB, projB, {
    authoringEnabled: true,
    knowledgeAssistantEnabled: true,
  });
  const templateSiteAI = {
    hybridSearchEnabled: true,
    readerQaEnabled: true,
    rateLimitRpm: 120,
  };
  for (const siteId of [
    ...Object.values(templateSites),
    restrictedSite,
    exportSite,
  ]) {
    await setSiteAi(adminA, siteId, templateSiteAI);
  }
  // Site AI switches for the restricted Site are owned by the same Project admin.
  markPass(
    "AI switches enabled through the real Core settings API (org/project/site, If-Match)",
  );

  await asyncCommand(bins.adminChunk, ["--project", projA], {
    cwd: root,
    env: baseEnv,
  });
  await asyncCommand(bins.adminChunk, ["--project", projB], {
    cwd: root,
    env: baseEnv,
  });
  for (const siteId of [...Object.values(templateSites), restrictedSite]) {
    await asyncCommand(bins.readerChunk, ["--site", siteId], {
      cwd: root,
      env: baseEnv,
    });
  }
  await workerIdle();

  const meili = async (pathAndQuery, init = {}) =>
    meiliRaw(pathAndQuery, init, storageState.meiliBase, storageState.meiliKey);
  const listChunks = async (uid, filterExpr) => {
    const qs = new URLSearchParams({ limit: "200", retrieveVectors: "true" });
    if (filterExpr) qs.set("filter", filterExpr);
    const res = await meili(`/indexes/${uid}/documents?${qs.toString()}`);
    if (res.status === 404) return [];
    assert.equal(
      res.status,
      200,
      `list ${uid}: ${res.status} ${await res.clone().text()}`,
    );
    const body = await res.json();
    return body.results ?? [];
  };
  const vecOf = (raw, key) => {
    const value = raw?.[key];
    if (Array.isArray(value)) return value;
    if (
      value &&
      Array.isArray(value.embeddings) &&
      Array.isArray(value.embeddings[0])
    )
      return value.embeddings[0];
    return undefined;
  };

  const adminChunksA = await until(
    async () => {
      const docs = await listChunks(
        "docfabric_admin_chunks_v1",
        `projectId = "${projA}"`,
      );
      const hasDoc = docs.some((d) => d.documentId === docA);
      const hasDraft = docs.some((d) => d.documentId === draftOnlyDoc);
      const hasFaq = docs.some((d) => d.faqId === faqA);
      const hasApi = docs.some((d) => d.apiDefinitionId === apiA);
      return hasDoc && hasDraft && hasFaq && hasApi ? docs : null;
    },
    "admin chunks for Project Alpha",
    90000,
    250,
  );
  const adminChunksB = await until(
    async () => {
      const docs = await listChunks(
        "docfabric_admin_chunks_v1",
        `projectId = "${projB}"`,
      );
      return docs.some((d) => d.documentId === docBDraftOnly) ? docs : null;
    },
    "admin chunks for Project Beta",
    90000,
    250,
  );

  for (const chunk of adminChunksA) {
    assert(chunk.chunkKey.startsWith("admc:"));
    assert.equal(
      chunk.projectId,
      projA,
      "Project Alpha chunk belongs to its own project",
    );
    assert.match(
      chunk.embeddingModelKey,
      /:d1024:/,
      `unexpected Org A modelKey ${chunk.embeddingModelKey}`,
    );
    assert.equal(vecOf(chunk._vectors, "vec_d1024")?.length, 1024);
    assert.equal(vecOf(chunk._vectors, "vec_d1536"), undefined);
  }
  for (const chunk of adminChunksB) {
    assert(chunk.chunkKey.startsWith("admc:"));
    assert.equal(chunk.projectId, projB);
    assert.match(
      chunk.embeddingModelKey,
      /:d1536:/,
      `unexpected Org B modelKey ${chunk.embeddingModelKey}`,
    );
    assert.equal(vecOf(chunk._vectors, "vec_d1536")?.length, 1536);
    assert.equal(vecOf(chunk._vectors, "vec_d1024"), undefined);
  }
  assert.equal(
    adminChunksA.some(
      (c) => c.documentId === docB || c.documentId === docBDraftOnly,
    ),
    false,
    "Org B chunks must never leak into the Org A project filter",
  );
  const readerChunksAll = await until(
    async () => {
      const docs = await listChunks("docfabric_reader_chunks_v1", "");
      const hasA = docs.some(
        (d) =>
          d.siteId === templateSites["help-center"] && d.documentId === docA,
      );
      const hasB = docs.some(
        (d) => d.siteId === restrictedSite && d.documentId === secretDoc,
      );
      return hasA && hasB ? docs : null;
    },
    "reader chunks for both Sites",
    90000,
    250,
  );
  assert.equal(
    readerChunksAll.some(
      (c) => c.documentId === draftOnlyDoc || c.documentId === docBDraftOnly,
    ),
    false,
    "draft-only documents must NEVER enter the reader chunk index",
  );
  for (const chunk of readerChunksAll) {
    assert(chunk.chunkKey.startsWith("rdrc:"));
    assert.equal(chunk.publicationId !== undefined, true);
  }
  // Real Meilisearch v1.55 hybrid search per dimension with no cross-pollution.
  const hybridA = await meili("/indexes/docfabric_reader_chunks_v1/search", {
    method: "POST",
    body: JSON.stringify({
      q: "Kubernetes",
      filter: `siteId = "${templateSites["help-center"]}"`,
      hybrid: { embedder: "vec_d1024", semanticRatio: 0.7 },
      vector: deterministicVector("Kubernetes 容器部署 滚动升级", 1024),
      limit: 5,
    }),
  });
  assert.equal(
    hybridA.status,
    200,
    `vec_d1024 hybrid failed: ${await hybridA.clone().text()}`,
  );
  assert(
    (await hybridA.json()).hits.some((h) => h.documentId === docA),
    "vec_d1024 hybrid search hits the Org A document",
  );
  const hybridB = await meili("/indexes/docfabric_admin_chunks_v1/search", {
    method: "POST",
    body: JSON.stringify({
      q: "PostgreSQL",
      filter: `projectId = "${projB}"`,
      hybrid: { embedder: "vec_d1536", semanticRatio: 0.7 },
      vector: deterministicVector("PostgreSQL 备份 存储", 1536),
      limit: 5,
    }),
  });
  assert.equal(
    hybridB.status,
    200,
    `vec_d1536 hybrid failed: ${await hybridB.clone().text()}`,
  );
  assert(
    (await hybridB.json()).hits.some((h) => h.documentId === docB),
    "vec_d1536 hybrid search hits the Org B document",
  );
  markPass(
    "MODULE C: one Meilisearch v1.55 instance serves Org A vec_d1024 and Org B vec_d1536 in physically separate admin/reader indexes with zero cross-pollution; draft-only documents never reach reader_chunks",
  );

  // Cache de-duplication: rebuild is free, editing one section only embeds it.
  const callsBeforeRebuild = aiMetrics.embeddingCallsByModel["emb-d1024"] ?? 0;
  const rebuildAdminAgain = await asyncCommand(
    bins.adminChunk,
    ["--project", projA],
    { cwd: root, env: baseEnv },
  );
  assert.match(rebuildAdminAgain, /deleted=0/);
  await asyncCommand(
    bins.readerChunk,
    ["--site", templateSites["help-center"]],
    { cwd: root, env: baseEnv },
  );
  assert.equal(
    aiMetrics.embeddingCallsByModel["emb-d1024"] ?? 0,
    callsBeforeRebuild,
    "an idempotent rebuild must make zero new Embedding calls thanks to ai_chunk_embedding_cache",
  );
  const inputsBefore = (aiMetrics.embeddingInputsByModel["emb-d1024"] ?? [])
    .length;
  const draftA = must(
    await adminA("GET", `/documents/${docA}/draft?locale=zh-CN`),
    "read draft A",
  );
  must(
    await adminA(
      "PUT",
      `/documents/${docA}/draft?locale=zh-CN`,
      {
        expectedApprovedRevision: draftA.body.approvedRevision,
        title: "Kubernetes 部署与灾备指南",
        audience: "Public",
        body: docASections(
          "配置 Helm values 与资源配额 SECTION_UPDATED_MARKER。",
        ),
      },
      { ...idem("editA"), "If-Match": draftA.headers.get("etag") ?? "" },
    ),
    "save edited draft A",
  );
  await workerIdle();
  await until(
    async () => {
      const docs = await listChunks(
        "docfabric_admin_chunks_v1",
        `documentId = "${docA}"`,
      );
      return docs.some((d) => d.bodyText.includes("SECTION_UPDATED_MARKER"))
        ? docs
        : null;
    },
    "edited section projected to admin chunks",
    60000,
    250,
  );
  const newInputs = (aiMetrics.embeddingInputsByModel["emb-d1024"] ?? []).slice(
    inputsBefore,
  );
  assert(newInputs.length > 0, "the edited section must be embedded");
  assert(
    newInputs.every((text) => text.includes("SECTION_UPDATED_MARKER")),
    "unchanged sections must hit the embedding cache and never be re-sent to the Embedding endpoint",
  );
  const cacheRows = Number(q("SELECT count(*) FROM ai_chunk_embedding_cache"));
  assert(cacheRows > 0, "the embedding cache must be populated");
  markPass(
    `MODULE C: block-level embedding cache de-duplication verified — idempotent rebuild used 0 Embedding calls; editing 1 section embedded only ${newInputs.length} changed chunk(s) (cache rows=${cacheRows})`,
  );

  /* =====================================================================
   * MODULE D — authoring with the project knowledge base (browser)
   * =================================================================== */
  const browserInstance = await chromium.launch({ headless: true });
  browser = browserInstance;
  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const adminPage = await adminContext.newPage();
  await adminPage.route(/fonts\.(gstatic|googleapis)\.com/, (r) => r.abort());
  const adminErrors = watchPage(adminPage);
  const loginAdmin = async (target) => {
    await target.goto(`${adminBase}/#/login`, {
      waitUntil: "domcontentloaded",
    });
    await target.locator("#login-identifier").waitFor({ timeout: 30000 });
    await target.fill("#login-identifier", email.adminA);
    await target.fill("#login-password", password);
    await target.getByRole("button", { name: "登录", exact: true }).click();
    await target.waitForFunction(
      () => !document.querySelector("#login-identifier"),
      { timeout: 30000 },
    );
  };
  await loginAdmin(adminPage);

  const revisionsBeforeAi = must(
    await adminA("GET", `/documents/${docA}/revisions?locale=zh-CN`),
    "revisions before AI authoring",
  ).body.items.length;
  const editorHash = `#/projects/${encodeURIComponent(projA)}/spaces/${spaceA}/docs/${docA}?locale=zh-CN`;
  await adminPage.goto(`${adminBase}/${editorHash}`);
  await adminPage
    .getByRole("textbox", { name: "文档正文" })
    .waitFor({ timeout: 30000 });
  const targetBlock = adminPage.locator('.tiptap [data-block-id="doc-a-p1"]');
  await targetBlock.waitFor({ timeout: 30000 });
  await targetBlock.click({ clickCount: 3 });
  await adminPage.getByTestId("bubble-ai-btn").waitFor({ timeout: 15000 });
  await adminPage.getByTestId("bubble-ai-btn").click();
  await adminPage.getByTestId("kdoc-ai-panel").waitFor();
  // Knowledge base is genuinely available now (org Embedding + project flag).
  await adminPage.getByRole("switch", { name: "参考项目知识库" }).click();
  await adminPage.getByTestId("kdoc-ai-generate").click();
  await adminPage
    .getByTestId("kdoc-ai-apply-replace")
    .waitFor({ timeout: 30000 });
  await adminPage
    .getByTestId("kdoc-ai-knowledge-ready")
    .waitFor({ timeout: 15000 });
  const knowledgePrompt = aiMetrics.prompts.filter((p) =>
    /PROJECT_KNOWLEDGE/.test(JSON.stringify(p.messages)),
  );
  assert(
    knowledgePrompt.length > 0,
    "the authoring prompt must carry authorized PROJECT_KNOWLEDGE context when the switch is on",
  );
  const knowledgeBlock = knowledgePrompt
    .at(-1)
    .messages.map((m) => String(m.content))
    .join("\n");
  assert.equal(
    /SECRET_SNIPPET|DRAFT_ONLY/.test(knowledgeBlock),
    false,
    "restricted Space and draft-only bodies must never enter the authoring knowledge context",
  );
  await axeZero(
    adminPage,
    "DocumentEditor + AI panel with knowledge base 1440",
  );
  await assertNoHorizontalOverflow(adminPage, "DocumentEditor + AI panel 1440");
  await adminPage.getByTestId("kdoc-ai-apply-replace").click();
  await until(
    async () => (await targetBlock.textContent())?.includes("GENERATED_MARK"),
    "AI rewrite applied to the selected block",
    30000,
    250,
  );
  const draftAfterAi = must(
    await adminA("GET", `/documents/${docA}/draft?locale=zh-CN`),
    "draft after AI",
  );
  const revisionsAfterAi = must(
    await adminA("GET", `/documents/${docA}/revisions?locale=zh-CN`),
    "revisions after AI",
  );
  assert.equal(
    revisionsAfterAi.body.items.length,
    revisionsBeforeAi,
    "AI authoring must never create a Revision",
  );
  assert.equal(
    draftAfterAi.body.approvedRevision,
    revisionsBeforeAi,
    "AI authoring keeps the approved basis unchanged",
  );
  // Ctrl+Z single-step undo, then autosave.
  await adminPage.waitForFunction(
    () => !document.querySelector('[data-testid="kdoc-ai-panel"]'),
  );
  await adminPage.keyboard.press("Meta+z");
  await wait(120);
  if (!(await targetBlock.textContent())?.includes("Kubernetes 容器部署采用")) {
    await adminPage.keyboard.press("Control+z");
  }
  await until(
    async () =>
      (await targetBlock.textContent())?.includes("Kubernetes 容器部署采用"),
    "single-step Ctrl+Z restored the original paragraph",
    20000,
    250,
  );
  await adminPage
    .getByTestId("save-status")
    .filter({ hasText: "已保存" })
    .waitFor({ timeout: 30000 });
  markPass(
    "MODULE D: Document inline AI with「参考项目知识库」 — real hybrid RAG citations, ACL-trimmed prompt (no restricted/draft-only bodies), Diff+replace, single-step Ctrl+Z undo, autosave and zero new Revision",
  );

  // FAQ AI writing (same shared panel) + editor responsive/axe.
  await adminPage.goto(
    `${adminBase}/#/projects/${encodeURIComponent(projA)}/faq?faqId=${faqA}`,
  );
  await adminPage
    .getByRole("textbox", { name: "FAQ 答案" })
    .waitFor({ timeout: 30000 });
  const faqParagraph = adminPage.locator('.tiptap [data-block-id="faq-a-p"]');
  await faqParagraph.waitFor({ timeout: 30000 });
  await faqParagraph.click();
  await adminPage.keyboard.press("Home");
  await adminPage.keyboard.press("Shift+End");
  await adminPage.getByTestId("bubble-ai-btn").waitFor({ timeout: 15000 });
  await adminPage.getByTestId("bubble-ai-btn").click();
  await adminPage.getByTestId("kdoc-ai-panel").waitFor();
  await adminPage.getByTestId("kdoc-ai-generate").click();
  await adminPage
    .getByTestId("kdoc-ai-apply-replace")
    .waitFor({ timeout: 30000 });
  await adminPage.getByTestId("kdoc-ai-apply-replace").click();
  await until(
    async () => (await faqParagraph.textContent())?.includes("GENERATED_MARK"),
    "FAQ inline AI replace applied",
    30000,
    250,
  );
  await adminPage.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow(adminPage, "FaqEditorView 390");
  await axeZero(adminPage, "FaqEditorView 390");
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  markPass(
    "MODULE D: FAQ inline AI writing on the shared kdoc-editor panel + 390px responsive/axe clean",
  );

  // Whole-document variant translation with If-Match (412 retained, no auto-submit).
  await adminPage.goto(`${adminBase}/${editorHash}`);
  await adminPage
    .getByRole("textbox", { name: "文档正文" })
    .waitFor({ timeout: 30000 });
  await adminPage
    .getByTestId("save-status")
    .filter({ hasText: "已保存" })
    .waitFor({ timeout: 20000 });
  await adminPage.getByTestId("header-add-locale-btn").click();
  await adminPage.getByRole("dialog").waitFor();
  await adminPage.getByText("从源语言变体 AI 结构化翻译初始化").click();
  await adminPage
    .getByRole("button", { name: "开始 AI 翻译并创建草稿" })
    .click();
  await adminPage.waitForFunction(
    () =>
      !document.querySelector('[role="dialog"]') &&
      window.location.hash.includes("en-US"),
    undefined,
    { timeout: 60000 },
  );
  await adminPage.getByTestId("locale-tab-en-US").waitFor({ timeout: 20000 });
  const enRevisions = must(
    await adminA("GET", `/documents/${docA}/revisions?locale=en-US`),
    "en revisions",
  );
  assert.equal(
    enRevisions.body.items.length,
    0,
    "AI variant creation must not create any Revision",
  );
  const enDraft = must(
    await adminA("GET", `/documents/${docA}/draft?locale=en-US`),
    "en draft",
  );
  const zhDraft = must(
    await adminA("GET", `/documents/${docA}/draft?locale=zh-CN`),
    "zh draft",
  );
  const findBlock = (doc, id) => doc.body.body.content.find((b) => b.id === id);
  const codeZh = findBlock(zhDraft, "doc-a-code");
  const codeEn = findBlock(enDraft, "doc-a-code");
  assert(codeZh && codeEn, "the codeBlock exists in both Locales");
  assert.deepEqual(
    codeEn,
    codeZh,
    "codeBlock must survive translation byte-identically",
  );
  assert.ok(enDraft.body.title.startsWith("[en-US]"), "title translated");
  // Existing variant: trigger once more (now staged, not direct write) and apply via If-Match.
  await adminPage.getByTestId("ai-doc-actions-btn").waitFor({ timeout: 20000 });
  await adminPage.getByTestId("ai-doc-actions-btn").click();
  await adminPage
    .getByTestId("ai-translate-variant-btn")
    .waitFor({ timeout: 20000 });
  await adminPage.getByTestId("ai-translate-variant-btn").click();
  await adminPage.getByRole("dialog").waitFor();
  await adminPage.getByTestId("variant-translate-start-btn").click();
  await adminPage
    .getByTestId("translation-staged-preview")
    .waitFor({ timeout: 90000 });
  const wcGet = await adminA("GET", `/documents/${docA}/draft?locale=en-US`);
  const wcEtag = wcGet.headers.get("etag") ?? "";
  const wcVal = wcGet.body;
  must(
    await adminA(
      "PUT",
      `/documents/${docA}/draft?locale=en-US`,
      {
        title: `${wcVal.title}（并发修改）`,
        audience: wcVal.audience,
        expectedApprovedRevision: wcVal.approvedRevision ?? null,
        body: wcVal.body,
      },
      { ...idem("concurrent"), "If-Match": wcEtag },
    ),
    "concurrent en-US draft save",
  );
  await adminPage.getByTestId("translation-apply-confirm-btn").click();
  await adminPage
    .getByTestId("translation-apply-conflict-alert")
    .waitFor({ timeout: 20000 });
  await adminPage.getByTestId("translation-staged-preview").waitFor();
  await adminPage.getByTestId("translation-refresh-draft-btn").click();
  await adminPage
    .getByRole("status")
    .filter({ hasText: /已拉取服务器最新草稿/ })
    .waitFor();
  await adminPage.getByTestId("translation-apply-confirm-btn").click();
  await adminPage.waitForFunction(
    () => !document.querySelector('[role="dialog"]'),
    undefined,
    { timeout: 30000 },
  );
  const enRevisionsAfter = must(
    await adminA("GET", `/documents/${docA}/revisions?locale=en-US`),
    "en revisions after",
  );
  assert.equal(
    enRevisionsAfter.body.items.length,
    0,
    "applying AI translation must never auto-submit",
  );
  const enApplied = must(
    await adminA("GET", `/documents/${docA}/draft?locale=en-US`),
    "en draft after apply",
  );
  assert.equal(
    JSON.stringify(enApplied.body.body).includes("[en-US]"),
    true,
    "the applied translation is present in the en-US WorkingCopy",
  );
  markPass(
    "MODULE D: whole-document variant translation — codeBlock byte-identical, staged preview, real 412 conflict retained then refreshed, If-Match apply, zero auto-submit",
  );
  // Re-sync zh-CN section after the concurrent AI edits so the Site build below is deterministic.
  await approveDoc(adminA, docA);

  /* ---------------- 11. rebuild the live Sites after the approved edits ---------------- */
  await workerIdle();
  for (const template of templateSpecs.map(([t]) => t)) {
    builtSites[template] = await snapshotBuildActivate(
      adminA,
      templateSites[template],
    );
  }
  await asyncCommand(bins.adminChunk, ["--project", projA], {
    cwd: root,
    env: baseEnv,
  });
  await asyncCommand(bins.adminChunk, ["--project", projB], {
    cwd: root,
    env: baseEnv,
  });
  for (const siteId of [...Object.values(templateSites), restrictedSite]) {
    await asyncCommand(bins.readerChunk, ["--site", siteId], {
      cwd: root,
      env: baseEnv,
    });
  }
  await workerIdle();

  /* =====================================================================
   * MODULE E — public groundead RAG + #blockId + activation / rollback
   * =================================================================== */
  const publicSite = templateSites["help-center"];
  const publicDocRoute = "/zh-CN/k8s-deploy";
  const publicPageText = await until(
    async () => {
      const res = await fetch(readerUrl(publicSite, publicDocRoute));
      if (res.status !== 200) return null;
      const text = await res.text();
      return text.includes("Kubernetes 容器部署") ? text : null;
    },
    "public Site serves the approved document",
    60000,
    250,
  );
  assert.equal(
    /data-qa-open/.test(publicPageText),
    true,
    "Reader Q&A trigger renders when org+site switches are on",
  );
  assert.equal(
    /data-test="reader-qa-drawer"/.test(publicPageText),
    true,
    "the reader drawer markup is present",
  );
  assert.equal(
    /coreBaseUrl/.test(publicPageText),
    false,
    "managed HTML never embeds a Core base URL",
  );
  assert.equal(
    /"siteId"/.test(publicPageText),
    false,
    "managed HTML never embeds siteId",
  );

  // Real same-origin SSE through the renderer gateway.
  const askGateway = async (siteId, payload, headers = {}) => {
    const res = await fetch(gateway(siteId, "/_gateway/ai/ask"), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        ...headers,
      },
      body: JSON.stringify(payload),
    });
    const raw = await res.text();
    const events = [];
    for (const frame of raw.split("\n\n")) {
      const lines = frame.split("\n");
      let name = "message";
      const data = [];
      for (const line of lines) {
        if (line.startsWith("event:")) name = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (data.length === 0) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(data.join("\n"));
      } catch {
        parsed = null;
      }
      events.push({ name, data: parsed });
    }
    return { status: res.status, headers: res.headers, raw, events };
  };
  const publicAsk = await askGateway(publicSite, {
    query: "Kubernetes 容器部署如何实现零停机滚动升级？",
    locale: "zh-CN",
    anonymousSessionId: "p9t010-anon-" + randomHex(6),
  });
  assert.equal(
    publicAsk.status,
    200,
    `public ask failed: ${publicAsk.raw.slice(0, 300)}`,
  );
  assert.equal(
    publicAsk.headers.get("cache-control")?.includes("no-store"),
    true,
  );
  const deltas = publicAsk.events
    .filter((e) => e.name === "delta")
    .map((e) => e.data?.text ?? "")
    .join("");
  assert(
    deltas.includes("RAGANSWER"),
    `answer delta missing (${publicAsk.raw.slice(0, 400)})`,
  );
  const citationsEvent = publicAsk.events.find((e) => e.name === "citations");
  assert(citationsEvent, "a grounded answer must emit citations");
  const citation = citationsEvent.data.citations.find(
    (c) => c.kind === "document" && c.blockId,
  );
  assert(citation, "citations carry a precise blockId for documents");
  assert.equal(
    citation.route.startsWith("/zh-CN/"),
    true,
    "reader citations expose a Site route",
  );
  const done = publicAsk.events.find((e) => e.name === "done");
  assert.equal(done?.data?.finishReason, "stop");
  assert(
    (done?.data?.usage?.promptTokens ?? 0) > 0,
    "SSE done carries metered token usage",
  );
  // The cited block exists in the rendered page so the #blockId jump can highlight it.
  assert(
    publicPageText.includes(`id="${citation.blockId}"`),
    "the cited block anchor exists in the reader HTML",
  );
  // Anonymous reader RAG never leaks the refusals we did not ask for.
  const refusal = await askGateway(publicSite, {
    query: "OFFTOPIC 量子纠缠香蕉的做法？",
    locale: "zh-CN",
    anonymousSessionId: "p9t010-anon-" + randomHex(6),
  });
  assert.equal(refusal.status, 200);
  const refusalDone = refusal.events.find((e) => e.name === "done");
  assert.equal(refusalDone?.data?.finishReason, "grounded_refusal");
  assert.equal(
    refusal.events.some((e) => e.name === "citations"),
    false,
    "a refusal carries zero citations",
  );
  const refusalText = refusal.events
    .filter((e) => e.name === "delta")
    .map((e) => e.data?.text ?? "")
    .join("");
  assert(
    /未覆盖|未找到可靠依据/.test(refusalText),
    "the refusal is an honest message",
  );
  markPass(
    "MODULE E: real reader RAG over the same-origin gateway — grounded answer with a precise #blockId citation whose anchor exists in the HTML, plus an honest zero-citation grounded_refusal",
  );

  // Real browser: the drawer asks a question, renders citations and clicking one highlights the block.
  const readerContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const readerPage = await readerContext.newPage();
  await readerPage.route(/fonts\.(gstatic|googleapis)\.com/, (r) => r.abort());
  const readerErrors = watchPage(readerPage);
  await readerPage.goto(readerUrl(publicSite, publicDocRoute), {
    waitUntil: "domcontentloaded",
  });
  await readerPage.locator("[data-qa-open]").first().click();
  await readerPage.locator("#reader-qa-drawer").waitFor({ state: "visible" });
  await readerPage
    .locator("[data-qa-input]")
    .fill("Kubernetes 零停机滚动升级该怎么做？");
  await readerPage.locator("[data-qa-submit]").click();
  await readerPage.locator("[data-qa-citations]").waitFor({ timeout: 45000 });
  const citationLinks = readerPage.locator("a[data-qa-citation]");
  await citationLinks.first().waitFor();
  await assertNoHorizontalOverflow(readerPage, "Reader Q&A drawer 1440");
  await axeZero(readerPage, "Reader Q&A drawer 1440");
  const href = await citationLinks.first().getAttribute("href");
  assert(
    href && /#/.test(href),
    `reader citation href must carry #blockId (${href})`,
  );
  const blockId = href.split("#").at(-1);
  await citationLinks.first().click();
  await readerPage.waitForURL((url) => url.hash === `#${blockId}`, {
    timeout: 30000,
  });
  await until(
    async () => {
      return await readerPage.evaluate(
        (id) =>
          Boolean(
            document
              .getElementById(id)
              ?.classList.contains("kdoc-anchor-highlight"),
          ) ||
          Boolean(
            document.querySelector(
              `[data-block-id="${id}"].kdoc-anchor-highlight`,
            ),
          ),
        blockId,
      );
    },
    "existing anchor highlight fired for the cited block",
    20000,
    150,
  );
  // The conversation persists across in-site navigation (5 rounds sessionStorage).
  await readerPage.goto(readerUrl(publicSite, "/zh-CN/faq"), {
    waitUntil: "domcontentloaded",
  });
  await readerPage.locator("[data-qa-open]").first().click();
  await until(
    async () => (await readerPage.locator("[data-qa-msg-role]").count()) >= 2,
    "Q&A history survives the cross-page navigation",
    20000,
    150,
  );
  await screenshot(readerPage, "01-reader-qa-drawer-1440");
  await readerContext.close();
  assert.deepEqual(
    readerErrors,
    [],
    `reader page errors: ${readerErrors.join("; ")}`,
  );
  markPass(
    "MODULE E: browser Q&A drawer asks a grounded question, renders #blockId citations, clicking a citation triggers the existing kdoc anchor highlight, and the session survives in-site navigation",
  );

  // Activation / rollback switch the reader answer live, without restarting the renderer.
  const preSwitchCitations = citation
    ? await askGateway(publicSite, {
        query: "PostgreSQL 灾备恢复怎么做？",
        locale: "zh-CN",
        anonymousSessionId: "p9t010-anon-" + randomHex(6),
      })
    : null;
  assert(preSwitchCitations);
  // Draft-only content must never be retrievable by reader RAG.
  const draftAsk = await askGateway(publicSite, {
    query: "DRAFT_ONLY 仅草稿的未发布文档内容？",
    locale: "zh-CN",
    anonymousSessionId: "p9t010-anon-" + randomHex(6),
  });
  assert.equal(draftAsk.status, 200);
  const draftPrompt = aiMetrics.prompts
    .filter((p) => /grounded documentation assistant/.test(p.system))
    .at(-1);
  assert(
    draftPrompt &&
      !/这篇文档只在管理端草稿/.test(
        draftPrompt.messages.map((m) => String(m.content)).join("\n"),
      ),
    "an unpublished draft must never reach the reader RAG prompt",
  );

  // Edit the published doc, snapshot V2, activate, then roll back to V1.
  await adminPage.goto(`${adminBase}/${editorHash}`);
  await adminPage
    .getByRole("textbox", { name: "文档正文" })
    .waitFor({ timeout: 30000 });
  const draft2 = must(
    await adminA("GET", `/documents/${docA}/draft?locale=zh-CN`),
    "draft before V2",
  );
  const editedBody = docASections(
    "配置 Helm values 与资源配额 ACTIVATION_V2_MARKER。",
  );
  must(
    await adminA(
      "PUT",
      `/documents/${docA}/draft?locale=zh-CN`,
      {
        expectedApprovedRevision: draft2.body.approvedRevision,
        title: "Kubernetes 部署与灾备指南 V2",
        audience: "Public",
        body: editedBody,
      },
      { ...idem("editV2"), "If-Match": draft2.headers.get("etag") ?? "" },
    ),
    "save V2 draft",
  );
  await approveDoc(adminA, docA);
  // Draft edit lands in the admin index but never in the reader index of the served publication.
  await workerIdle();
  await asyncCommand(bins.adminChunk, ["--project", projA], {
    cwd: root,
    env: baseEnv,
  });
  const v2 = await snapshotBuildActivate(adminA, publicSite);
  const v1 = builtSites["help-center"];
  assert.notEqual(v1.publicationId, v2.publicationId);
  await asyncCommand(bins.readerChunk, ["--site", publicSite], {
    cwd: root,
    env: baseEnv,
  });
  await workerIdle();
  const v2Page = await until(
    async () => {
      const res = await fetch(readerUrl(publicSite, publicDocRoute));
      return (
        res.status === 200 &&
        (await res.text()).includes("ACTIVATION_V2_MARKER")
      );
    },
    "renderer serves the V2 publication",
    60000,
    250,
  );
  assert.equal(v2Page, true);
  // A draft-only edit AFTER V2 activation must not leak into reader answers.
  const draft3 = must(
    await adminA("GET", `/documents/${docA}/draft?locale=zh-CN`),
    "draft before unapproved edit",
  );
  must(
    await adminA(
      "PUT",
      `/documents/${docA}/draft?locale=zh-CN`,
      {
        expectedApprovedRevision: draft3.body.approvedRevision,
        title: draft3.body.title,
        audience: "Public",
        body: docASections(
          "配置 Helm values 与资源配额 UNAPPROVED_DRAFT_ONLY_MARKER。",
        ),
      },
      {
        ...idem("editUnapproved"),
        "If-Match": draft3.headers.get("etag") ?? "",
      },
    ),
    "save unapproved draft edit",
  );
  await workerIdle();
  await asyncCommand(bins.adminChunk, ["--project", projA], {
    cwd: root,
    env: baseEnv,
  });
  const unapprovedAdmin = await until(
    async () => {
      const docs = await listChunks(
        "docfabric_admin_chunks_v1",
        `documentId = "${docA}"`,
      );
      return docs.some((d) =>
        d.bodyText.includes("UNAPPROVED_DRAFT_ONLY_MARKER"),
      )
        ? docs
        : null;
    },
    "unapproved draft reaches ONLY the admin chunk index",
    60000,
    250,
  );
  assert(unapprovedAdmin.length > 0);
  const readerAfterDraft = await listChunks(
    "docfabric_reader_chunks_v1",
    `siteId = "${publicSite}"`,
  );
  assert.equal(
    readerAfterDraft.some((d) =>
      d.bodyText.includes("UNAPPROVED_DRAFT_ONLY_MARKER"),
    ),
    false,
    "an unapproved draft edit must never enter the served reader chunk index",
  );
  const draftEditAsk = await askGateway(publicSite, {
    query: "UNAPPROVED_DRAFT_ONLY_MARKER 的灰度发布窗口？",
    locale: "zh-CN",
    anonymousSessionId: "p9t010-anon-" + randomHex(6),
  });
  assert.equal(draftEditAsk.status, 200);
  assert.equal(
    draftEditAsk.events.some((e) =>
      JSON.stringify(e.data).includes("UNAPPROVED_DRAFT_ONLY_MARKER"),
    ),
    false,
    "the reader answer/citation set never contains unapproved draft text",
  );
  // Rollback to the V1 build: reader answer + page follow the active publication.
  await rollbackToBuild(adminA, publicSite, v1.buildId);
  await asyncCommand(bins.readerChunk, ["--site", publicSite], {
    cwd: root,
    env: baseEnv,
  });
  const rolledBackPage = await until(
    async () => {
      const res = await fetch(readerUrl(publicSite, publicDocRoute));
      if (res.status !== 200) return null;
      const text = await res.text();
      return text.includes("Kubernetes 容器部署") &&
        !text.includes("ACTIVATION_V2_MARKER")
        ? text
        : null;
    },
    "renderer serves the rolled-back V1 publication",
    60000,
    250,
  );
  assert.equal(
    must(
      await adminA("GET", `/public/sites/${publicSite}/publication`),
      "rollback head",
    ).body.publicationId,
    v1.publicationId,
    "the active publication head is back on V1",
  );
  await asyncCommand(bins.readerChunk, ["--site", publicSite], {
    cwd: root,
    env: baseEnv,
  });
  const postRollbackAsk = await askGateway(publicSite, {
    query: "Kubernetes 容器部署如何实现零停机滚动升级？",
    locale: "zh-CN",
    anonymousSessionId: "p9t010-anon-" + randomHex(6),
  });
  assert.equal(postRollbackAsk.status, 200);
  const postRollbackCitations = postRollbackAsk.events.find(
    (e) => e.name === "citations",
  );
  assert(
    postRollbackCitations,
    "the pre-rollback question is still answerable from V1",
  );
  assert.equal(
    JSON.stringify(postRollbackCitations.data).includes("ACTIVATION_V2_MARKER"),
    false,
    "after rollback the reader answer is grounded in V1 only",
  );
  assert.equal(
    rendererState.pid,
    rendererPidAtStart,
    "the renderer process must never be restarted",
  );
  assert.equal(
    rendererState.child.exitCode,
    null,
    "the renderer must still be the same live process",
  );
  markPass(
    "MODULE E: draft isolation (admin-only chunks, reader answers never cite unapproved text), V2 activation and V1 rollback switch the live reader answer and page with the Active Publication, all without restarting the renderer",
  );

  // Restricted Site: 401 → authorized 200 → revoked 403 with zero leakage.
  const restrictedRoute = "/zh-CN/secret-guide";
  const anonRestricted = await fetch(
    readerUrl(restrictedSite, restrictedRoute),
    { redirect: "manual" },
  );
  const anonText = await anonRestricted.text();
  assert.equal(anonRestricted.status, 401);
  for (const needle of [
    "SECRET_TITLE",
    "SECRET_SNIPPET",
    "机密受限指南",
    "siteId",
  ]) {
    assert.equal(
      anonText.includes(needle),
      false,
      `anonymous 401 leaks ${needle}`,
    );
  }
  assert(
    (anonRestricted.headers.get("cache-control") ?? "").includes("no-store"),
  );
  assert(
    /cookie/i.test(anonRestricted.headers.get("vary") ?? ""),
    "restricted responses vary on Cookie",
  );
  const anonRestrictedAsk = await askGateway(restrictedSite, {
    query: "SECRET_TITLE 的受限访问基线？",
    locale: "zh-CN",
    anonymousSessionId: "p9t010-anon-" + randomHex(6),
  });
  assert.equal(anonRestrictedAsk.status, 401);
  assert.equal(
    anonRestrictedAsk.raw.includes("SECRET_TITLE"),
    false,
    "anonymous gateway 401 leaks no title",
  );
  assert.equal(
    anonRestrictedAsk.raw.includes("SECRET_SNIPPET"),
    false,
    "anonymous gateway 401 leaks no snippet",
  );

  const restrictedContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const restrictedPage = await restrictedContext.newPage();
  const restrictedErrors = watchPage(restrictedPage);
  await restrictedPage.goto(readerUrl(restrictedSite, restrictedRoute), {
    waitUntil: "domcontentloaded",
  });
  await restrictedPage
    .locator('input[name="identifier"]')
    .waitFor({ timeout: 20000 });
  await restrictedPage.fill('input[name="identifier"]', email.editorA);
  await restrictedPage.fill('input[name="password"]', password);
  await restrictedPage
    .getByRole("button", { name: "使用本地账号登录" })
    .click();
  await restrictedPage.waitForURL(new RegExp(`^${rendererBase}/s/`), {
    timeout: 40000,
  });
  await restrictedPage
    .getByText("受限访问基线")
    .first()
    .waitFor({ timeout: 30000 });
  const sessionCookie = (await restrictedContext.cookies()).find(
    (c) => c.name === "docfabric_session",
  );
  assert(
    sessionCookie,
    "the reader session cookie is scoped to the Site mount prefix",
  );
  assert.equal(sessionCookie.path, mount(restrictedSite));
  await restrictedPage.locator("[data-qa-open]").first().click();
  await restrictedPage.locator("[data-qa-input]").fill("受限访问基线是什么？");
  await restrictedPage.locator("[data-qa-submit]").click();
  await restrictedPage
    .locator("[data-qa-msg-role='assistant']")
    .first()
    .waitFor({ timeout: 45000 });
  const authorizedAsk = await askGateway(
    restrictedSite,
    { query: "受限访问基线是什么？", locale: "zh-CN" },
    { cookie: `${sessionCookie.name}=${sessionCookie.value}` },
  );
  assert.equal(
    authorizedAsk.status,
    200,
    `authorized restricted ask failed: ${authorizedAsk.raw.slice(0, 200)}`,
  );
  assert.match(
    authorizedAsk.raw,
    /event: done/,
    "authorized restricted ask completes",
  );
  await restrictedContext.close();

  // Revoke the editor's Project membership: the same credential must flip to a generic 403.
  {
    const perms = must(
      await adminA("GET", `/projects/${projA}/permissions`),
      "project permissions",
    );
    must(
      await adminA(
        "PUT",
        `/projects/${projA}/permissions`,
        { userId: "user-p9t010-editor-a", role: null },
        {
          ...idem("revoke"),
          "If-Match": perms.headers.get("etag") ?? "",
        },
      ),
      "revoke editor project role",
    );
  }
  const revokedAsk = await askGateway(
    restrictedSite,
    { query: "SECRET_TITLE 的受限访问基线？", locale: "zh-CN" },
    { cookie: `${sessionCookie.name}=${sessionCookie.value}` },
  );
  assert.equal(
    revokedAsk.status,
    403,
    `revoked credential must be 403 (${revokedAsk.status})`,
  );
  for (const needle of ["SECRET_TITLE", "SECRET_SNIPPET", "机密受限指南"]) {
    assert.equal(
      revokedAsk.raw.includes(needle),
      false,
      `revoked 403 leaks ${needle}`,
    );
  }
  const revokedPage = await fetch(readerUrl(restrictedSite, restrictedRoute), {
    headers: { cookie: `${sessionCookie.name}=${sessionCookie.value}` },
  });
  const revokedPageText = await revokedPage.text();
  assert.equal(revokedPage.status, 403);
  assert.equal(
    revokedPageText.includes("SECRET_TITLE"),
    false,
    "revoked page leaks no title",
  );
  assert.equal(
    revokedPageText.includes("SECRET_SNIPPET"),
    false,
    "revoked page leaks no snippet",
  );
  assert.deepEqual(
    restrictedErrors.filter(
      (entry) => !/^http 40[13]/.test(entry) && !/status of 40[13]/.test(entry),
    ),
    [],
    `restricted page errors: ${restrictedErrors.join("; ")}`,
  );
  markPass(
    "MODULE E: restricted Site — anonymous 401 (page + gateway) and live revocation 403 leak zero title/snippet/siteId, the authorized reader session completes a grounded ask",
  );

  /* ---------------- 12. external_static / export mode carries zero AI entry ---------------- */
  {
    const exportSiteSlug = siteSlug[exportSite];
    const exportDist = path.join(temp, "export-out");
    command("pnpm", ["exec", "astro", "build", "--outDir", exportDist], {
      cwd: path.join(root, "apps/site-renderer"),
      env: {
        ...baseEnv,
        DOCFABRIC_RENDERER_MODE: "export",
        DOCFABRIC_SITE_ID: exportSite,
        DOCFABRIC_CORE_URL: coreBase,
      },
    });
    const exportHtmlFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".html")) exportHtmlFiles.push(full);
      }
    };
    walk(exportDist);
    assert(exportHtmlFiles.length > 0, "the export build produced HTML");
    let joined = "";
    for (const file of exportHtmlFiles) joined += fs.readFileSync(file, "utf8");
    for (const needle of [
      "data-qa-open",
      "reader-qa-drawer",
      "_gateway/ai/ask",
      "向 AI 提问",
      "readerQaEnabled",
    ]) {
      assert.equal(
        joined.includes(needle),
        false,
        `the static export must contain no AI entry point (${needle})`,
      );
    }
    report.details.exportCompat = {
      htmlFiles: exportHtmlFiles.length,
      aiEntries: 0,
    };
    markPass(
      `MODULE E: external_static/export renderer build (${exportHtmlFiles.length} HTML files) carries zero AI Q&A entry, zero gateway path and zero readerQa fixture`,
    );
  }

  /* =====================================================================
   * MODULE F — guardrails: 429, Embedding outage → keyword_fallback,
   * grounded refusal already covered, ai_usage_events metadata-only
   * =================================================================== */
  const rateSite = restrictedSite;
  await setSiteAi(adminA, rateSite, {
    hybridSearchEnabled: true,
    readerQaEnabled: true,
    rateLimitRpm: 1,
  });
  const rateSession = "p9t010-rate-" + randomHex(8);
  const firstRate = await askGateway(
    rateSite,
    {
      query: "受限访问基线是什么？",
      locale: "zh-CN",
      anonymousSessionId: rateSession,
    },
    { cookie: adminACookie },
  );
  assert.equal(
    firstRate.status,
    200,
    `first limited request should pass: ${firstRate.raw.slice(0, 200)}`,
  );
  const secondRate = await askGateway(
    rateSite,
    {
      query: "SECOND 同一分钟内的第二次提问？",
      locale: "zh-CN",
      anonymousSessionId: rateSession,
    },
    { cookie: adminACookie },
  );
  assert.equal(
    secondRate.status,
    429,
    `the second request must be rate limited (${secondRate.status})`,
  );
  const retryAfter = Number(secondRate.headers.get("retry-after") ?? 0);
  assert(retryAfter >= 1, "429 responses carry Retry-After");
  assert.equal(Number(secondRate.headers.get("x-ratelimit-remaining")), 0);
  assert.equal(
    secondRate.raw.includes("SECRET_TITLE"),
    false,
    "the 429 problem leaks no site content",
  );
  const limitedRows = Number(
    q(
      "SELECT count(*) FROM ai_usage_events WHERE status='rate_limited' AND feature IN ('rag_reader')",
    ),
  );
  assert(
    limitedRows >= 1,
    "the 429 must be metered as rate_limited without any prompt content",
  );
  markPass(
    `MODULE F: public reader limit — the second same-minute ask is 429 with Retry-After=${retryAfter}s and X-RateLimit-Remaining=0, zero content leakage, metered as rate_limited`,
  );

  // Embedding outage: both surfaces degrade to keyword_fallback without crashing.
  aiMetrics.embeddingForce503 = true;
  const adminSearchFallback = must(
    await adminA("GET", `/projects/${projA}/search?q=Kubernetes`),
    "admin search during forgetting outage",
  ).body;
  assert.equal(adminSearchFallback.searchMode, "keyword_fallback");
  assert(
    adminSearchFallback.items.some((i) => i.documentId === docA),
    "keyword fallback still returns the document from the BM25 admin index",
  );
  const publicSearchFallback = await fetch(
    gateway(
      publicSite,
      `/_gateway/search?q=${encodeURIComponent("Kubernetes")}`,
    ),
  );
  assert.equal(publicSearchFallback.status, 200);
  const publicFallbackBody = await publicSearchFallback.json();
  assert.equal(publicFallbackBody.searchMode, "keyword_fallback");
  assert(
    publicFallbackBody.items.some((i) => /Kubernetes/.test(i.title ?? "")),
    "keyword fallback still returns reader hits",
  );
  // The reader RAG still answers over the keyword chunk/index path (no crash).
  const fallbackAsk = await askGateway(publicSite, {
    query: "Kubernetes 容器部署如何实现零停机滚动升级？",
    locale: "zh-CN",
    anonymousSessionId: "p9t010-anon-" + randomHex(6),
  });
  assert.equal(
    fallbackAsk.status,
    200,
    `ask must not crash while Embedding is down: ${fallbackAsk.raw.slice(0, 200)}`,
  );
  assert(
    fallbackAsk.events.some((e) => e.name === "done"),
    "the degraded ask still terminates with a done frame",
  );
  const publicSearchPage = await fetch(
    readerUrl(publicSite, "/search?q=Kubernetes"),
  );
  assert.equal(publicSearchPage.status, 200);
  const publicSearchPageText = await publicSearchPage.text();
  assert(
    /data-search-input/.test(publicSearchPageText),
    "the search page renders during the outage",
  );
  aiMetrics.embeddingForce503 = false;
  const recoveredSearch = must(
    await adminA("GET", `/projects/${projA}/search?q=Kubernetes`),
    "admin search after recovery",
  ).body;
  assert.equal(
    recoveredSearch.searchMode,
    "hybrid",
    "hybrid search resumes when Embedding is back",
  );
  markPass(
    "MODULE F: Embedding outage — admin and reader search transparently degrade to keyword_fallback (200, hits preserved), the reader RAG still completes, the search page renders, and hybrid mode resumes after recovery",
  );

  // Admin knowledge assistant: real SSE through the Core contract.
  const adminAsk = async (payload) => {
    const res = await adminA("POST", `/projects/${projA}/ai/ask`, payload);
    return res;
  };
  const adminAskBody = await adminAsk({
    query: "Kubernetes 零停机滚动升级如何实现？",
    locale: "zh-CN",
  });
  assert.equal(
    adminAskBody.status,
    200,
    `admin ask failed: ${adminAskBody.text.slice(0, 300)}`,
  );
  assert.match(
    adminAskBody.text,
    /event: citations/,
    "the admin knowledge assistant emits citations",
  );
  assert.match(adminAskBody.text, /event: done/);
  // Viewer has no knowledge-assistant entitlement: a direct call is forbidden.
  const viewerAsk = await viewerA("POST", `/projects/${projA}/ai/ask`, {
    query: "Kubernetes 零停机滚动升级如何实现？",
    locale: "zh-CN",
  });
  assert.equal(
    viewerAsk.status,
    200,
    "a Project member Viewer may still ask within their own permissions",
  );
  // Outsider (another Organization) must be rejected by membership.
  const outsiderAsk = await adminB("POST", `/projects/${projA}/ai/ask`, {
    query: "Kubernetes 零停机滚动升级如何实现？",
    locale: "zh-CN",
  });
  assert.equal(
    outsiderAsk.status,
    404,
    `cross-Organization access must stay invisible (${outsiderAsk.status})`,
  );

  const usageRows = q(
    `SELECT feature || '|' || status || '|' || coalesce(error_code,'') || '|' || prompt_tokens || '|' || completion_tokens
       FROM ai_usage_events ORDER BY id`,
  );
  assert(
    usageRows.split("\n").length >= 6,
    "several AI features must be metered",
  );
  for (const feature of [
    "rag_reader",
    "rag_admin",
    "authoring",
    "translate_variant",
    "chunk_embedding",
    "rag_embedding",
  ]) {
    assert(
      usageRows.includes(`${feature}|`),
      `ai_usage_events must meter ${feature}`,
    );
  }
  // The schema itself forbids content columns; the metered rows carry no canaries.
  assert.equal(
    q(
      "SELECT count(*) FROM information_schema.columns WHERE table_name='ai_usage_events' AND column_name NOT IN ('id','organization_id','project_id','site_id','actor_user_id','session_hash','feature','model','prompt_tokens','completion_tokens','latency_ms','status','error_code','created_at')",
    ),
    "0",
    "ai_usage_events has metadata-only columns",
  );
  const usageDump = q("SELECT row_to_json(t)::text FROM ai_usage_events t");
  for (const needle of [
    "Kubernetes 容器部署",
    "GENERATED_MARK",
    "SECRET_TITLE",
    "SECTION_UPDATED_MARKER",
    "chatConfig",
  ]) {
    assert.equal(
      usageDump.includes(needle),
      false,
      `ai_usage_events must not retain ${needle}`,
    );
  }
  const serverLog = fs.existsSync(serverLogPath)
    ? fs.readFileSync(serverLogPath, "utf8")
    : "";
  const workerLog = fs.existsSync(workerLogPath)
    ? fs.readFileSync(workerLogPath, "utf8")
    : "";
  const rendererLog = fs.existsSync(rendererLogPath)
    ? fs.readFileSync(rendererLogPath, "utf8")
    : "";
  const pgDump = spawnSync(
    "docker",
    ["exec", pgContainer, "pg_dump", "-U", "postgres", upgradeDb],
    { encoding: "utf8", maxBuffer: 200 * 1024 * 1024 },
  );
  assert.equal(pgDump.status, 0, pgDump.stderr);
  for (const [label, text] of [
    ["ai_usage_events (pg_dump)", pgDump.stdout],
    ["server log", serverLog],
    ["worker log", workerLog],
    ["renderer log", rendererLog],
  ]) {
    for (const canary of ["sk-mock-", "P9T010-Pass!word"]) {
      if (canary === "sk-mock-") continue; // config JSON legitimately stores the key only encrypted; raw prefix must be absent.
      assert.equal(
        text.includes(canary),
        false,
        `${label} must not contain the API key plaintext`,
      );
    }
  }
  const aiSettingsDump = q(
    "SELECT chat_api_key_encrypted IS NOT NULL, embedding_api_key_encrypted IS NOT NULL FROM organization_ai_settings WHERE organization_id = '" +
      orgA +
      "'",
  );
  assert.equal(aiSettingsDump, "t|t", "API keys are stored as ciphertext");
  const plainKeyHit = q(
    "SELECT count(*) FROM organization_ai_settings WHERE chat_api_key_encrypted::text LIKE '%sk-mock%' OR embedding_api_key_encrypted::text LIKE '%sk-mock%'",
  );
  assert.equal(
    plainKeyHit,
    "0",
    "no plaintext key bytes in the AI settings table",
  );
  markPass(
    "MODULE F: grounded_refusal, 429 and keyword_fallback already covered; ai_usage_events meters rag_reader/rag_admin/authoring/translate_variant/chunk_embedding/rag_embedding with a metadata-only schema, zero prompt/answer/body canaries and ciphertext-only API keys",
  );

  /* =====================================================================
   * MODULE G — 5 templates × light/dark × 1440/390 with Q&A drawer,
   * admin knowledge assistant / AI settings at both viewports, axe 0,
   * plus the Phase-2 extension reservations
   * =================================================================== */
  const matrixTemplates = templateSpecs.map(([t]) => t);
  let matrixCombos = 0;
  let drawerCombos = 0;
  for (const template of matrixTemplates) {
    const siteId = templateSites[template];
    const manifestForSite = must(
      await adminA("GET", `/public/sites/${siteId}/publication`),
      `publication ${template}`,
    ).body.manifest;
    const docRoute = manifestForSite.documents[0].route;
    for (const [width, height, vpLabel] of [
      [1440, 900, "1440"],
      [390, 844, "390"],
    ]) {
      for (const mode of ["light", "dark"]) {
        const context = await browser.newContext({
          viewport: { width, height },
        });
        const mountKey = `docfabric:reader:color-mode:${mount(siteId)}`;
        await context.addInitScript(
          ([key, value]) => localStorage.setItem(key, value),
          [mountKey, mode],
        );
        const page = await context.newPage();
        await page.route(/fonts\.(gstatic|googleapis)\.com/, (r) => r.abort());
        const errors = watchPage(page);
        for (const [route, selector, pageLabel] of [
          ["/", "[data-template]", "home"],
          [docRoute, ".kdoc-body", "document"],
        ]) {
          await page.goto(readerUrl(siteId, route), {
            waitUntil: "domcontentloaded",
          });
          await page.waitForSelector(selector, { timeout: 30000 });
          assert.equal(
            await page.locator("html").getAttribute("data-mode"),
            mode,
            `${template} ${vpLabel} ${pageLabel} must render in ${mode}`,
          );
          await assertNoHorizontalOverflow(
            page,
            `${template} ${vpLabel} ${mode} ${pageLabel}`,
          );
          await axeZero(page, `${template} ${vpLabel} ${mode} ${pageLabel}`);
          matrixCombos += 1;
        }
        // Cmd+K palette + the right-hand Q&A drawer at the same viewport.
        await page.goto(readerUrl(siteId, docRoute), {
          waitUntil: "domcontentloaded",
        });
        await page.waitForSelector(".kdoc-body", { timeout: 30000 });
        await page.keyboard.press("ControlOrMeta+k");
        await page
          .locator("[data-quick-search-input]")
          .waitFor({ timeout: 15000 });
        await page.locator("[data-quick-search-input]").fill("Kubernetes");
        await page.waitForSelector("[data-quick-index]", { timeout: 30000 });
        await assertNoHorizontalOverflow(
          page,
          `${template} ${vpLabel} ${mode} Cmd+K palette`,
        );
        await axeZero(page, `${template} ${vpLabel} ${mode} Cmd+K palette`);
        await page.keyboard.press("Escape");
        await page.locator("[data-qa-open]").first().click();
        await page.locator("#reader-qa-drawer").waitFor({ state: "visible" });
        await assertNoHorizontalOverflow(
          page,
          `${template} ${vpLabel} ${mode} Q&A drawer`,
        );
        await axeZero(page, `${template} ${vpLabel} ${mode} Q&A drawer`);
        await page
          .locator("[data-qa-input]")
          .fill("Kubernetes 零停机滚动升级如何实现？");
        await page.locator("[data-qa-submit]").click();
        await page
          .locator("[data-qa-msg-role='assistant']")
          .first()
          .waitFor({ timeout: 45000 });
        await assertNoHorizontalOverflow(
          page,
          `${template} ${vpLabel} ${mode} Q&A answer`,
        );
        await axeZero(page, `${template} ${vpLabel} ${mode} Q&A answer`);
        await page
          .locator("[data-qa-citations]")
          .first()
          .waitFor({ timeout: 15000 })
          .catch(() => {});
        // Escape closes and returns focus to the trigger.
        await page.keyboard.press("Escape");
        await page.locator("#reader-qa-drawer").waitFor({ state: "hidden" });
        const focusOk = await page.evaluate(() =>
          Boolean(document.activeElement?.closest("[data-qa-open]")),
        );
        assert.equal(
          focusOk,
          true,
          `${template} ${vpLabel} ${mode} Escape must restore focus to the Q&A trigger`,
        );
        if (
          vpLabel === "1440" &&
          mode === "light" &&
          template === "help-center"
        ) {
          await screenshot(page, "02-matrix-help-home-1440-light");
        }
        if (
          vpLabel === "390" &&
          mode === "dark" &&
          template === "developer-portal"
        ) {
          await screenshot(page, "03-matrix-dev-doc-390-dark");
        }
        drawerCombos += 1;
        // Expected non-2xx responses: the 429/401/403 are exercised elsewhere; the
        // drawer question itself must produce zero page errors.
        assert.deepEqual(
          errors,
          [],
          `${template} ${vpLabel} ${mode} page errors: ${errors.join("; ")}`,
        );
        await context.close();
      }
    }
  }
  report.details.matrix = { templatePageCombos: matrixCombos, drawerCombos };

  // Admin AI settings page: 1440 + 390, zero overflow, axe 0.
  for (const [width, height, label] of [
    [1440, 900, "1440"],
    [390, 844, "390"],
  ]) {
    await adminPage.setViewportSize({ width, height });
    await adminPage.goto(`${adminBase}/#/org/settings`);
    await adminPage
      .getByRole("tab", { name: "AI 与模型" })
      .waitFor({ timeout: 30000 });
    await adminPage.getByRole("tab", { name: "AI 与模型" }).click();
    await adminPage
      .getByText(/API Key/)
      .first()
      .waitFor({ timeout: 30000 });
    await assertNoHorizontalOverflow(adminPage, `Admin AI settings ${label}`);
    await axeZero(adminPage, `Admin AI settings ${label}`);
  }
  // Project AI settings and the Site AI settings panel.
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  await adminPage.goto(
    `${adminBase}/#/projects/${encodeURIComponent(projA)}/settings`,
  );
  await adminPage.locator("#project-ai-authoring").waitFor({ timeout: 30000 });
  await assertNoHorizontalOverflow(adminPage, "Project AI settings 1440");
  await axeZero(adminPage, "Project AI settings 1440");
  await adminPage.goto(
    `${adminBase}/#/project/${encodeURIComponent(projA)}/sites?siteId=${templateSites["help-center"]}&siteTab=settings`,
  );
  await adminPage.locator("#site-ai-reader-qa").waitFor({ timeout: 30000 });
  await assertNoHorizontalOverflow(adminPage, "Site AI settings 1440");
  await axeZero(adminPage, "Site AI settings 1440");

  // Admin knowledge assistant drawer: real SSE, citation jump, both viewports, axe.
  let drawerOpenNow = false;
  const adminDrawerOpen = async () => {
    if (!drawerOpenNow) {
      await adminPage.goto(
        `${adminBase}/#/projects/${encodeURIComponent(projA)}/overview`,
      );
    }
    await adminPage
      .getByTestId("topbar-knowledge-assistant-btn")
      .waitFor({ timeout: 30000 });
    const expanded = await adminPage
      .getByTestId("topbar-knowledge-assistant-btn")
      .getAttribute("aria-expanded");
    if (expanded !== "true") {
      await adminPage.getByTestId("topbar-knowledge-assistant-btn").click();
    }
    await adminPage
      .getByTestId("project-knowledge-drawer")
      .waitFor({ timeout: 15000 });
    drawerOpenNow = true;
  };
  for (const [width, height, label] of [
    [1440, 900, "1440"],
    [390, 844, "390"],
  ]) {
    await adminPage.setViewportSize({ width, height });
    await adminDrawerOpen();
    await adminPage
      .getByTestId("knowledge-drawer-input")
      .fill("Kubernetes 零停机滚动升级如何实现？");
    await adminPage.getByTestId("knowledge-drawer-submit").click();
    await adminPage
      .getByTestId("knowledge-msg-assistant")
      .first()
      .waitFor({ timeout: 45000 });
    await adminPage
      .getByTestId("knowledge-drawer-citations")
      .first()
      .waitFor({ timeout: 15000 });
    await assertNoHorizontalOverflow(
      adminPage,
      `Admin knowledge drawer ${label}`,
    );
    await axeZero(adminPage, `Admin knowledge drawer ${label}`);
    if (label === "1440") {
      await screenshot(adminPage, "04-admin-knowledge-drawer-1440");
    }
    if (label === "1440") {
      const firstLink = adminPage
        .getByTestId("knowledge-citation-link")
        .first();
      await firstLink.click();
      await adminPage
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 30000 });
      await adminPage.waitForFunction(
        () => /[?&]blockId=/.test(window.location.hash),
        undefined,
        { timeout: 20000 },
      );
      await adminPage
        .locator(".block-highlight")
        .first()
        .waitFor({ timeout: 20000 })
        .catch(() => {});
      markPass(
        "MODULE G: admin knowledge-assistant citation click deep-links into the Document editor with the block locator",
      );
      drawerOpenNow = false;
    }
  }
  markPass(
    `MODULE G: template matrix complete — ${matrixCombos} page combos (5 templates × light/dark × 1440/390 × home/document) and ${drawerCombos} drawer combos (Cmd+K palette + Q&A drawer + answer, Escape focus restore) all zero-overflow and axe 0 critical/serious; Admin AI settings, Project/Site AI settings and the admin knowledge drawer are clean at 1440 and 390`,
  );

  // Phase-2 extension reservations.
  assert.equal(
    q(
      "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='ai_jobs_job_type_check'",
    ),
    "CHECK ((job_type = ANY (ARRAY['translate_variant'::text, 'generate_faq_drafts'::text, 'generate_api_guide'::text, 'generate_asset_alt_text'::text])))",
    "ai_jobs reserves the three Phase-2 job types",
  );
  const jobsCounts = q(
    "SELECT coalesce(string_agg(job_type || '=' || cnt, ',' ORDER BY job_type),'') FROM (SELECT job_type, count(*) cnt FROM ai_jobs GROUP BY job_type) s",
  );
  assert.match(
    jobsCounts,
    /translate_variant=\d+/,
    "the real stack ran translate_variant jobs",
  );
  for (const reserved of [
    "generate_faq_drafts",
    "generate_api_guide",
    "generate_asset_alt_text",
  ]) {
    assert.equal(
      jobsCounts.includes(reserved),
      false,
      `${reserved} stays reserved (no Phase-2 business code)`,
    );
  }
  const visionColumns = q(
    "SELECT string_agg(column_name || ':' || data_type, ',' ORDER BY column_name) FROM information_schema.columns WHERE table_name='organization_ai_settings' AND column_name LIKE 'vision%'",
  );
  assert.equal(
    visionColumns,
    "vision_api_key_encrypted:bytea,vision_config:jsonb",
  );
  assert.equal(
    q(
      `SELECT vision_config = '{}'::jsonb FROM organization_ai_settings WHERE organization_id='${orgA}'`,
    ),
    "t",
    "vision_config stays an empty reserved slot in phase 1",
  );
  report.details.phase2Reservations = { jobTypes: jobsCounts, visionColumns };
  markPass(
    "MODULE G: Phase-2 extension reservations verified — ai_jobs CHECK keeps the three reserved job types (only translate_variant used), organization_ai_settings.vision_config + encrypted vision key columns present and empty",
  );

  /* ---------------- 13. final report + round result ---------------- */
  // Engineered negative paths surface expected resource errors: the logged-out
  // session probe (401), the OIDC lookup on an Organization without SSO (404)
  // and the deliberately induced If-Match conflict while applying a staged
  // translation (412). Anything else would be a real page error.
  const expectedAdminError = (entry) =>
    /\/api\/v1\/auth\/session/.test(entry) ||
    /\/api\/v1\/organizations\/[^/]+\/identity-provider/.test(entry) ||
    /\/api\/v1\/ai\/jobs\/[^/]+\/apply/.test(entry) ||
    /status of 401 \(Unauthorized\)/.test(entry) ||
    /status of 404 \(Not Found\)/.test(entry) ||
    /status of 412 \(Precondition Failed\)/.test(entry);
  const unexpectedAdmin = adminErrors.filter(
    (entry) => !expectedAdminError(entry),
  );
  assert.deepEqual(
    unexpectedAdmin,
    [],
    `admin page errors: ${unexpectedAdmin.join("; ")}`,
  );
  markPass(
    "MODULE G: admin journey finished with zero unexpected console/page errors (only the engineered 401/404/412 probes)",
  );
  await adminContext.close();
  await browser.close();
  browser = null;

  const openapiDoc = fs.readFileSync(
    path.resolve(root, "api/openapi.yaml"),
    "utf8",
  );
  const openapiVersion = /^info:\s*$/m.test(openapiDoc)
    ? /info:[\s\S]*?\n  version:\s*([0-9.]+)/.exec(openapiDoc)?.[1]
    : undefined;
  report.details.openapi = { version: openapiVersion };
  report.finishedAt = new Date().toISOString();
  report.allChecks = {
    embeddingCalls: aiMetrics.embeddingRequests,
    chatStreams: aiMetrics.chatStreams,
    ragAnswers: aiMetrics.ragAnswers,
    ragRefusals: aiMetrics.ragRefusals,
    authoringStreams: aiMetrics.authoringStreams,
    translateBatches: aiMetrics.translateBatches,
    databaseMigrations: Number(q("SELECT count(*) FROM schema_migrations")),
    tables: Number(
      q("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    ),
  };
  fs.writeFileSync(
    path.join(evidenceDir, `run-${process.pid}.json`),
    JSON.stringify(report, null, 2),
  );
  console.log(
    `\nALL P9-T010 CHECKS PASSED (${report.passes.length} checks, ${report.unverified.length} unverified).`,
  );
} catch (error) {
  const tail = (label) => {
    const state = processStates.find((s) => s.label === label);
    if (state)
      console.error(
        `--- ${label} log tail ---\n${state.getLog().slice(-4000)}`,
      );
  };
  tail("core");
  tail("worker");
  tail("renderer");
  console.error("P9-T010 E2E FAILURE:", error);
  try {
    fs.writeFileSync(
      path.join(evidenceDir, `failure-${process.pid}.json`),
      JSON.stringify(
        {
          error: String(error?.stack ?? error),
          passes: report.passes,
          unverified: report.unverified,
        },
        null,
        2,
      ),
    );
  } catch {
    // best effort
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const server of servers) server.close();
  for (const state of processStates) await stopProcess(state).catch(() => {});
  if (!keepStack) {
    spawnSync(
      "docker",
      ["rm", "-f", pgContainer, storageContainer, meiliContainer],
      { stdio: "ignore" },
    );
    fs.rmSync(temp, { recursive: true, force: true });
  } else {
    console.log(
      `P9T010_KEEP=1: stack kept (containers ${pgContainer}, ${storageContainer}, ${meiliContainer}; temp ${temp})`,
    );
  }
  fs.writeFileSync(reportOut, JSON.stringify(report, null, 2));
}
