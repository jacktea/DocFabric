// P9-T007: Real stack E2E for Dual-End Chunk Vector Projection (Meilisearch v1.55),
// Migration 0064 (`ai_chunk_embedding_cache` + `ai_chunk_projection_inbox`), Worker
// non-blocking delivery, atomic KDoc semantic chunking, multi-org dimension
// isolation (vec_d1024 / vec_d1536), model switch convergence, soft-delete
// removal, and 100% unblocked non-AI baseline.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { createSearchProjectionValidator } from "./search-projection-contract.mjs";

const root = process.cwd();
const container = `docfabric-p9t007-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p9t007-"));
const database = "p9_t007_chunk_e2e";
const meiliKey = "p9t007-" + crypto.randomBytes(12).toString("hex");
const oidcSecret =
  "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

const migrationManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
assert.equal(
  migrationManifest.files.length,
  64,
  "P9-T007 expects 64 migrations including 0064_ai_embedding_chunks.sql",
);

const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin Meilisearch by sha256 digest");
  return match[1];
})();

const validator = createSearchProjectionValidator();
/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
/** @type {import("node:child_process").ChildProcess | null} */
let serverChild = null;
/** @type {import("node:child_process").ChildProcess | null} */
let workerChild = null;
/** @type {http.Server | null} */
let mockEmbeddingServer = null;
let serverLog = "";
let workerLog = "";
let meiliBase = "";

function goBinary() {
  if (fs.existsSync("/Users/xiaogang/sdk/go1.25.5/bin/go")) {
    return "/Users/xiaogang/sdk/go1.25.5/bin/go";
  }
  return "go";
}

/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding, "encoding">} [options] */
function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")}: ${result.stderr || result.stdout || String(result.error)}`,
  );
  return result.stdout.trim();
}

/** Non-blocking subprocess execution so local HTTP mocks remain responsive.
 * @param {string} bin @param {string[]} args @param {import("node:child_process").SpawnOptions} [options] */
async function asyncCommand(bin, args, options = {}) {
  const child = spawn(bin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (d) => (stdout += d.toString()));
  child.stderr?.on("data", (d) => (stderr += d.toString()));
  const [code] = await once(child, "exit");
  assert.equal(
    code,
    0,
    `${bin} ${args.join(" ")}: ${stderr || stdout || `exit ${code}`}`,
  );
  return stdout.trim();
}

/** @param {...string} args */
const docker = (...args) => command("docker", args);
/** @param {...string} args */
const dockerOk = (...args) =>
  spawnSync("docker", args, { encoding: "utf8" }).status === 0;

/** @param {string} statement */
function sql(statement) {
  return command(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: statement },
  );
}

/** @template T @param {() => Promise<T>} probe @param {string} label @param {number} [timeoutMs] @returns {Promise<NonNullable<T>>} */
async function until(probe, label, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  for (;;) {
    try {
      const value = await probe();
      if (value) return /** @type {NonNullable<T>} */ (value);
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timeout: ${label}${lastError ? ` (last: ${String(lastError)})` : ""}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

/** Deterministic unit vector generator aligned with Mock Embedding Server
 * @param {string} text @param {number} dimensions @returns {number[]} */
function deterministicVector(text, dimensions) {
  const vec = new Array(dimensions).fill(0);
  const digest = crypto.createHash("sha256").update(text).digest();
  for (let i = 0; i < Math.min(16, dimensions); i++) {
    vec[i] = ((digest[i] % 200) - 100) / 100;
  }
  if (text.includes("Kubernetes") || text.includes("容器部署")) {
    vec[0] += 3.0;
  }
  if (text.includes("PostgreSQL") || text.includes("备份")) {
    vec[1] += 3.0;
  }
  let norm = 0;
  for (let i = 0; i < dimensions; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

/** @param {string} pathAndQuery @param {RequestInit} [init] */
async function meili(pathAndQuery, init = {}) {
  return await fetch(meiliBase + pathAndQuery, {
    ...init,
    headers: {
      Authorization: `Bearer ${meiliKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

/** Normalize Meilisearch v1.55 retrieved `_vectors` ({ vec_dX: { embeddings: [[...]], regenerate: false } })
 * into DocFabric contract map ({ vec_dX: [...] }) while preserving raw check metadata.
 * @param {any} raw @returns {Record<string, number[]> | undefined} */
function normalizeChunkVectors(raw) {
  if (!raw || typeof raw !== "object") return raw;
  /** @type {Record<string, number[]>} */
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    if (Array.isArray(val)) {
      out[key] = val;
    } else if (
      val &&
      typeof val === "object" &&
      Array.isArray(val.embeddings)
    ) {
      if (val.embeddings.length > 0 && Array.isArray(val.embeddings[0])) {
        out[key] = val.embeddings[0];
      }
    }
  }
  return out;
}

/** @param {string} uid @param {string} filterExpr @returns {Promise<Record<string, any>[]>} */
async function listMeiliDocs(uid, filterExpr) {
  const qs = new URLSearchParams({ limit: "200", retrieveVectors: "true" });
  if (filterExpr) qs.set("filter", filterExpr);
  const res = await meili(`/indexes/${uid}/documents?${qs.toString()}`);
  if (res.status === 404) return [];
  assert.equal(
    res.status,
    200,
    `listMeiliDocs(${uid}): ${res.status} ${await res.clone().text()}`,
  );
  const body = await res.json();
  return (body.results ?? []).map((/** @type {Record<string, any>} */ doc) => ({
    ...doc,
    _vectors: normalizeChunkVectors(doc._vectors),
  }));
}

/** @param {import("node:child_process").ChildProcess | null} child @param {string} name */
async function stopProcess(child, name) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await /** @type {Promise<void>} */ (
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 8000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    })
  );
  console.log(`Stopped ${name}`);
}

/** @param {...any} content */
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
/** @param {string} id @param {number} level @param {string} text */
const heading = (id, level, text) => ({
  type: "heading",
  id,
  attrs: { level },
  content: [{ type: "text", text }],
});
/** @param {string} id @param {string} text */
const paragraph = (id, text) => ({
  type: "paragraph",
  id,
  content: [{ type: "text", text }],
});
/** @param {string} id @param {string} language @param {string} code */
const codeBlock = (id, language, code) => ({
  type: "codeBlock",
  id,
  attrs: { language },
  content: [{ type: "text", text: code }],
});
/** @param {string} id @param {"info"|"tip"|"warning"|"danger"} kind @param {string} title @param {string} text */
const callout = (id, kind, title, text) => ({
  type: "callout",
  id,
  attrs: { kind },
  content: [paragraph(`${id}-p`, `${title}: ${text}`)],
});
/** @param {string} id @param {string[]} headers @param {string[][]} rows */
const simpleTable = (id, headers, rows) => ({
  type: "table",
  id,
  content: [
    {
      type: "tableRow",
      id: `${id}-rh`,
      content: headers.map((h, i) => ({
        type: "tableHeader",
        id: `${id}-th-${i}`,
        content: [paragraph(`${id}-thp-${i}`, h)],
      })),
    },
    ...rows.map((r, ri) => ({
      type: "tableRow",
      id: `${id}-r-${ri}`,
      content: r.map((c, ci) => ({
        type: "tableCell",
        id: `${id}-td-${ri}-${ci}`,
        content: [paragraph(`${id}-tdp-${ri}-${ci}`, c)],
      })),
    })),
  ],
});
/** @param {string} id @param {{title: string, body: string}[]} items */
const stepsBlock = (id, items) => ({
  type: "steps",
  id,
  content: items.map((item, idx) => ({
    type: "step",
    id: `${id}-s-${idx}`,
    content: [paragraph(`${id}-sp-${idx}`, `${item.title}: ${item.body}`)],
  })),
});

try {
  const goBin = goBinary();
  console.log(
    `P9-T007 Chunk Vector Projection E2E: cwd=${root}; containers=${container}/-storage/-meili`,
  );

  for (const [name, target] of [
    ["server", "./cmd/server"],
    ["worker", "./cmd/worker"],
    ["admin-chunk-rebuild", "./cmd/admin-chunk-rebuild"],
    ["reader-chunk-rebuild", "./cmd/reader-chunk-rebuild"],
    ["identity-bootstrap", "./cmd/identity-bootstrap"],
  ]) {
    command(goBin, ["build", "-o", path.join(temp, name), target], {
      cwd: path.join(root, "backend"),
      env: { ...process.env, GOTOOLCHAIN: "local" },
    });
  }

  // ---- 1. Start Mock OpenAI-Compatible Embedding Server ----
  const embMetrics = {
    requests: 0,
    force503: false,
    inputsByModel: /** @type {Record<string, string[]>} */ ({}),
    lastRequests:
      /** @type {{model: string, dimensions?: number, count: number}[]} */ ([]),
  };
  mockEmbeddingServer = http.createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/v1/embeddings")) {
      res.writeHead(404).end();
      return;
    }
    const rawChunks = [];
    for await (const ch of req) rawChunks.push(ch);
    const body = JSON.parse(Buffer.concat(rawChunks).toString("utf8"));

    if (embMetrics.force503) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "mock embedding 503", code: "unavailable" },
        }),
      );
      return;
    }

    const model = String(body.model ?? "emb-1024");
    const dim = Number(
      body.dimensions || (model.includes("1536") ? 1536 : 1024),
    );
    const inputs = Array.isArray(body.input)
      ? body.input.map(String)
      : [String(body.input ?? "")];
    embMetrics.requests += 1;
    if (!embMetrics.inputsByModel[model]) embMetrics.inputsByModel[model] = [];
    embMetrics.inputsByModel[model].push(...inputs);
    embMetrics.lastRequests.push({
      model,
      dimensions: dim,
      count: inputs.length,
    });

    const data = inputs.map(
      (/** @type {string} */ text, /** @type {number} */ index) => ({
        object: "embedding",
        index,
        embedding: deterministicVector(text, dim),
      }),
    );
    const tokens = inputs.reduce(
      (/** @type {number} */ acc, /** @type {string} */ text) =>
        acc + Math.max(4, Math.ceil(text.length / 4)),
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
  });
  mockEmbeddingServer.listen(0, "127.0.0.1");
  await once(mockEmbeddingServer, "listening");
  const mockAddr = /** @type {import("node:net").AddressInfo} */ (
    mockEmbeddingServer.address()
  );
  const mockBase = `http://127.0.0.1:${mockAddr.port}/v1`;
  console.log(`Mock Embedding Server listening at ${mockBase}`);

  // ---- 2. Start PostgreSQL + Migrations + RustFS + Meilisearch v1.55.0 ----
  docker(
    "run",
    "--detach",
    "--name",
    container,
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "--env",
    `POSTGRES_DB=${database}`,
    migrationManifest.image,
  );
  let pgReady = false;
  for (let i = 0; i < 60 && !pgReady; i++) {
    pgReady = dockerOk(
      "exec",
      container,
      "pg_isready",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
    );
    if (!pgReady) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(pgReady, "PostgreSQL readiness timeout");
  const pgPort = docker("port", container, "5432/tcp").split(":").at(-1);
  const migrations = loadMigrations();
  command(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: migrationSQL(migrations) },
  );
  assert.equal(migrations.length, 64, "applied all 64 migrations");

  const storage = await startObjectStorage(storageContainer);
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
  meiliBase = `http://127.0.0.1:${meiliPort}`;
  await until(async () => {
    try {
      return (await fetch(`${meiliBase}/health`)).ok;
    } catch {
      return false;
    }
  }, "Meilisearch v1.55 readiness");
  const meiliVer = await (await meili("/version")).json();
  console.log(
    `Meilisearch ready at ${meiliBase}: version=${meiliVer.pkgVersion}`,
  );

  const baseEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "p9t007-test",
    DOCFABRIC_S3_PREFIX: "p9t007-test/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY: oidcSecret,
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
    DOCFABRIC_WORKER_RETRY_BACKOFF: "200ms",
    DOCFABRIC_WORKER_MAX_ATTEMPTS: "5",
  };

  // Seed Org A / Proj A / Admin A + Org B / Proj B / Admin B
  const orgA = "org-p9t007-a";
  const orgB = "org-p9t007-b";
  const projA = "proj-p9t007-a";
  const projB = "proj-p9t007-b";
  const password = "P9T007!Password123";
  const emailA = "admin-a@p9t007.test";
  const emailB = "admin-b@p9t007.test";

  command(
    path.join(temp, "identity-bootstrap"),
    [
      "--user-id",
      "user-a",
      "--organization-id",
      orgA,
      "--display-name",
      "Org A Admin",
      "--organization-name",
      "Org A",
      "--email",
      emailA,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: baseEnv },
  );
  command(
    path.join(temp, "identity-bootstrap"),
    [
      "--user-id",
      "user-b",
      "--organization-id",
      orgB,
      "--display-name",
      "Org B Admin",
      "--organization-name",
      "Org B",
      "--email",
      emailB,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: baseEnv },
  );
  sql(`
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projA}','${orgA}','Project Alpha','zh-CN','mv-proj-a-1'),
      ('${projB}','${orgB}','Project Beta','zh-CN','mv-proj-b-1');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projA}','user-a','administrator'),
      ('${projB}','user-b','administrator');
    UPDATE users SET must_change_password=false WHERE id IN ('user-a','user-b');
  `);

  const reservePort = async () => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1");
    await once(srv, "listening");
    const port = /** @type {import("node:net").AddressInfo} */ (srv.address())
      .port;
    await /** @type {Promise<void>} */ (
      new Promise((r) => srv.close(() => r()))
    );
    return port;
  };
  const corePort = await reservePort();
  const coreBase = `http://127.0.0.1:${corePort}/api/v1`;

  serverChild = spawn(path.join(temp, "server"), [], {
    cwd: path.join(root, "backend"),
    env: { ...baseEnv, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverChild.stdout?.on("data", (d) => (serverLog += d.toString()));
  serverChild.stderr?.on("data", (d) => (serverLog += d.toString()));
  processes.push(serverChild);

  workerChild = spawn(path.join(temp, "worker"), [], {
    cwd: path.join(root, "backend"),
    env: baseEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  workerChild.stdout?.on("data", (d) => (workerLog += d.toString()));
  workerChild.stderr?.on("data", (d) => (workerLog += d.toString()));
  processes.push(workerChild);

  await until(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${corePort}/healthz`)).ok;
    } catch {
      return false;
    }
  }, "Core server healthz");

  let idemSeq = 0;
  const idem = (tag = "k") => ({
    "Idempotency-Key": `p9t007-idem-${tag}-${String(++idemSeq).padStart(6, "0")}-${crypto.randomBytes(4).toString("hex")}`,
  });

  /** @typedef {(method: string, endpoint: string, payload?: any, headers?: Record<string, string | null | undefined>) => Promise<{status: number, headers: Headers, body: any}>} ApiClient */
  /** @param {string} email @returns {Promise<ApiClient>} */
  async function loginAs(email) {
    const res = await fetch(`${coreBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200, `login ${email} failed`);
    const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
    assert(cookie, "missing session cookie");
    return async (method, endpoint, payload, headers = {}) => {
      /** @type {Record<string, string>} */
      const reqHeaders = { Cookie: cookie };
      if (payload !== undefined) {
        reqHeaders["Content-Type"] = "application/json";
      }
      for (const [k, v] of Object.entries(headers)) {
        if (v !== undefined && v !== null) reqHeaders[k] = v;
      }
      const r = await fetch(`${coreBase}${endpoint}`, {
        method,
        headers: reqHeaders,
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
      });
      const text = await r.text();
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      return { status: r.status, headers: r.headers, body };
    };
  }

  const opA = await loginAs(emailA);
  const opB = await loginAs(emailB);

  /** @param {{status: number, headers: Headers, body: any}} res @param {string} label */
  const must = (res, label) => {
    assert(
      res.status >= 200 && res.status < 300,
      `${label}: expected 2xx, got ${res.status} ${JSON.stringify(res.body)}`,
    );
    return res;
  };
  const workerIdle = () =>
    until(
      async () =>
        sql(
          `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL AND attempts < 5;`,
        ) === "0",
      "outbox worker idle",
    );

  /** @param {ApiClient} op @param {string} docId */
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
      "freeze rev",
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
      "submit doc",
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
          reason: "p9-t007 e2e",
        },
        { ...idem("app"), "If-Match": ed1.headers.get("etag") ?? "" },
      ),
      "approve doc",
    );
    return rev;
  }

  /** @param {ApiClient} op @param {string} faqId */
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
      "freeze faq rev",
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
      "get faq ed 2",
    );
    must(
      await op(
        "POST",
        `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
        {
          action: "approve",
          revision: rev,
          expectedApprovedRevision: ed1.body.approvedRevision,
          reason: "p9-t007 faq approve",
        },
        { ...idem("faqapp"), "If-Match": ed1.headers.get("etag") ?? "" },
      ),
      "approve faq",
    );
  }

  /** @param {ApiClient} op @param {string} projectId @param {string} spaceId @param {string} ownerId @param {{label: string, route: string, documentId: string}[]} docs */
  async function createAndActivateSite(op, projectId, spaceId, ownerId, docs) {
    const siteId = must(
      await op(
        "POST",
        `/projects/${projectId}/sites`,
        {
          name: `Site ${projectId}`,
          template: "help-center",
          ownerUserId: ownerId,
        },
        idem("site"),
      ),
      "create site",
    ).body.siteId;
    const siteRead = must(await op("GET", `/sites/${siteId}`), "read site");
    must(
      await op(
        "PUT",
        `/sites/${siteId}/draft`,
        {
          ...siteRead.body.draft,
          enabledLocales: ["zh-CN"],
          defaultLocale: "zh-CN",
          missingLocalePolicy: "hide",
          fallbackLocale: null,
          themePreset: "help-center",
        },
        { ...idem("sdraft"), "If-Match": siteRead.headers.get("etag") },
      ),
      "update site draft",
    );
    const srcRead = must(
      await op("GET", `/sites/${siteId}/sources`),
      "read sources",
    );
    must(
      await op(
        "PUT",
        `/sites/${siteId}/sources`,
        {
          sources: [
            {
              kind: "space",
              label: "Primary Docs",
              spaceId,
              rootNodeId: null,
              categoryId: null,
              apiDefinitionId: null,
            },
          ],
        },
        { ...idem("ssrc"), "If-Match": srcRead.headers.get("etag") },
      ),
      "update sources",
    );
    const navRead = must(
      await op("GET", `/sites/${siteId}/navigation`),
      "read nav",
    );
    must(
      await op(
        "PUT",
        `/sites/${siteId}/navigation`,
        {
          nodes: docs.map((d, idx) => ({
            kind: "page",
            nodeId: `nav-pg-${idx}`,
            label: d.label,
            route: d.route,
            documentId: d.documentId,
            spaceId: null,
            rootNodeId: null,
            children: null,
          })),
        },
        { ...idem("snav"), "If-Match": navRead.headers.get("etag") },
      ),
      "update nav",
    );
    const pubId = must(
      await op("POST", `/sites/${siteId}/publications`, {}, idem("pub")),
      "snapshot pub",
    ).body.publicationId;
    const buildId = must(
      await op(
        "POST",
        `/sites/${siteId}/publications/${pubId}/builds`,
        { retryOf: null },
        idem("bld"),
      ),
      "create build",
    ).body.buildId;
    await until(async () => {
      const b = must(
        await op("GET", `/sites/${siteId}/builds/${buildId}`),
        "poll build",
      ).body;
      if (b.state === "failed")
        throw new Error(`build failed: ${JSON.stringify(b)}`);
      return b.state === "succeeded";
    }, `build succeeded for ${siteId}`);
    const comp = must(
      await op("GET", `/sites/${siteId}/builds/${buildId}/activation`),
      "activation compare",
    ).body;
    must(
      await op(
        "POST",
        `/sites/${siteId}/builds/${buildId}/activation`,
        { confirmed: true, comparisonToken: comp.comparisonToken },
        idem("act"),
      ),
      "activate build",
    );
    return { siteId, publicationId: pubId, buildId };
  }

  // ---- 3. Scenario 1: Unconfigured Embedding Baseline ----
  const spaceA = must(
    await opA(
      "POST",
      `/projects/${projA}/spaces`,
      { name: "核心文档", slug: "core-docs" },
      idem("spa"),
    ),
    "create spaceA",
  ).body.spaceId;

  /** @param {string} sec2Text */
  const docAKdoc = (sec2Text) =>
    kdoc(
      heading("h1", 1, "容器部署架构"),
      paragraph(
        "p1",
        "Kubernetes 容器部署采用无状态 API 服务与独立 PostgreSQL 数据库集群，确保零停机升级。",
      ),
      callout(
        "c1",
        "info",
        "生产基线提醒",
        "启用 TLS 与严格健康检查前不得切换公网流量。",
      ),
      heading("h2", 2, "配置与命令清单"),
      paragraph("p2", sec2Text),
      codeBlock(
        "cb1",
        "bash",
        "kubectl apply -f deploy/prod.yaml\n" +
          "kubectl rollout status deployment/docfabric-server\n" +
          "curl -fsS https://docs.example.com/healthz",
      ),
      simpleTable(
        "tbl1",
        ["组件", "副本数", "说明"],
        [
          ["server", "3", "Core API HTTP"],
          ["worker", "2", "Outbox & Chunk Delivery"],
        ],
      ),
      heading("h3", 2, "灾备恢复步骤"),
      paragraph(
        "p3",
        "PostgreSQL 每日增量备份配合 WAL 归档，可在十五分钟内完成全量时间点恢复。",
      ),
      stepsBlock("st1", [
        {
          title: "核对备份点",
          body: "确认目标 PostgreSQL WAL LSN 与对象存储快照对齐。",
        },
        { title: "验证连接串", body: "执行只读演练查询确认数据完整性。" },
      ]),
    );

  const docA = must(
    await opA(
      "POST",
      `/spaces/${spaceA}/documents`,
      {
        locale: "zh-CN",
        title: "Kubernetes 部署与灾备指南",
        slug: "k8s-deploy",
        audience: "Public",
        body: docAKdoc(
          "SectionTwoInitialMarker: 配置 Helm values 与资源配额限制。",
        ),
      },
      idem("doca"),
    ),
    "create docA",
  ).body.documentId;
  await approveDoc(opA, docA, "zh-CN");

  const faqA = must(
    await opA(
      "POST",
      `/projects/${projA}/faqs`,
      {
        locale: "zh-CN",
        question: "如何配置 Kubernetes 零停机滚动升级？",
        audience: "Public",
        answer: kdoc(
          paragraph(
            "faqa-p",
            "在 Deployment 中设置 maxUnavailable=0 与 readinessProbe 即可实现零停机切换。",
          ),
        ),
      },
      idem("faqa"),
    ),
    "create faqA",
  ).body.faqId;
  await approveFaq(opA, faqA, "zh-CN");

  const apiA = must(
    await opA(
      "POST",
      `/projects/${projA}/api-definitions`,
      {
        slug: "billing-v1",
        name: "Billing API v1",
        description: "Kubernetes billing metering endpoints",
      },
      idem("apia"),
    ),
    "create apiA",
  ).body.apiDefinitionId;
  must(
    await opA(
      "POST",
      `/api-definitions/${apiA}/revisions`,
      {
        document: JSON.stringify({
          openapi: "3.0.3",
          info: { title: "Billing API", version: "1.2.0" },
          paths: {
            "/invoices": {
              get: {
                summary: "List billing invoices",
                responses: { 200: { description: "OK" } },
              },
            },
          },
        }),
      },
      idem("apirev"),
    ),
    "import apiA rev",
  );

  const { siteId: siteA, publicationId: pubA } = await createAndActivateSite(
    opA,
    projA,
    spaceA,
    "user-a",
    [{ label: "部署指南", route: "/k8s-deploy", documentId: docA }],
  );
  await workerIdle();

  assert.equal(
    embMetrics.requests,
    0,
    "zero Embedding calls when Embedding is unconfigured",
  );
  assert.equal(
    Number(sql(`SELECT count(*) FROM ai_chunk_projection_inbox;`)),
    0,
    "inbox has zero rows when unconfigured",
  );
  assert.equal(
    Number(sql(`SELECT count(*) FROM ai_chunk_embedding_cache;`)),
    0,
    "cache has zero rows when unconfigured",
  );
  // Existing P4 admin search continues to work
  const p4Admin = must(
    await opA("GET", `/projects/${projA}/search?q=Kubernetes`),
    "P4 admin search unaffected",
  );
  assert(
    (p4Admin.body.items ?? []).some(
      (/** @type {Record<string, any>} */ i) => i.documentId === docA,
    ),
    "P4 admin search finds docA cleanly without AI",
  );
  // CLI chunk rebuild gracefully skips when unconfigured
  const skipAdminRebuild = command(
    path.join(temp, "admin-chunk-rebuild"),
    ["--project", projA],
    { cwd: root, env: baseEnv },
  );
  assert.match(skipAdminRebuild, /skipped=true/);
  const skipReaderRebuild = command(
    path.join(temp, "reader-chunk-rebuild"),
    ["--site", siteA],
    { cwd: root, env: baseEnv },
  );
  assert.match(skipReaderRebuild, /skipped=true/);
  assert.equal(embMetrics.requests, 0);
  console.log(
    "PASS [Scenario 1]: Unconfigured Embedding — zero Embedding requests, CLI skipped=true cleanly, existing edit/publish/P4 search 100% unblocked.",
  );

  // ---- 4. Scenario 2: Multi-Org Parallel 1024 vs 1536, Dual-Index Isolation & Atomic Blocks ----
  /** @param {ApiClient} op @param {string} orgId @param {string} model @param {number} dimensions */
  const setOrgAi = async (op, orgId, model, dimensions) => {
    const cur = must(
      await op("GET", `/organizations/${orgId}/ai/settings`),
      `get ai settings ${orgId}`,
    );
    must(
      await op(
        "PUT",
        `/organizations/${orgId}/ai/settings`,
        {
          enabled: true,
          chat: null,
          vision: null,
          embedding: {
            providerType: "openai_compatible",
            baseUrl: mockBase,
            model,
            dimensions,
            apiKey: "sk-mock-p9t007",
          },
        },
        { ...idem("ais"), "If-Match": cur.headers.get("etag") },
      ),
      `put ai settings ${orgId}`,
    );
  };

  await setOrgAi(opA, orgA, "emb-1024", 1024);
  await setOrgAi(opB, orgB, "emb-1536", 1536);

  // Seed Org B / Proj B with approved Doc B1 + draft-only Doc B2 + Site B
  const spaceB = must(
    await opB(
      "POST",
      `/projects/${projB}/spaces`,
      { name: "Beta Docs", slug: "beta-docs" },
      idem("spb"),
    ),
    "create spaceB",
  ).body.spaceId;
  const docB1 = must(
    await opB(
      "POST",
      `/spaces/${spaceB}/documents`,
      {
        locale: "zh-CN",
        title: "Beta PostgreSQL 存储调优",
        slug: "beta-pg",
        audience: "Public",
        body: kdoc(
          heading("hb1", 1, "共享缓冲区与备份"),
          paragraph(
            "pb1",
            "Org B 使用 1536 维向量检索 PostgreSQL 备份与存储内核参数。",
          ),
        ),
      },
      idem("docb1"),
    ),
    "create docB1",
  ).body.documentId;
  await approveDoc(opB, docB1, "zh-CN");
  const docB2Draft = must(
    await opB(
      "POST",
      `/spaces/${spaceB}/documents`,
      {
        locale: "zh-CN",
        title: "机密未审批草稿 SecretDraftOnly",
        slug: "beta-draft",
        audience: "Public",
        body: kdoc(
          paragraph(
            "pbd2",
            "这篇草稿从未提交或发布，只能出现在 admin chunk 索引。",
          ),
        ),
      },
      idem("docb2"),
    ),
    "create docB2Draft",
  ).body.documentId;

  const { siteId: siteB, publicationId: pubB } = await createAndActivateSite(
    opB,
    projB,
    spaceB,
    "user-b",
    [{ label: "PG 调优", route: "/beta-pg", documentId: docB1 }],
  );
  await workerIdle();

  // Trigger full idempotent rebuild for both orgs (projA was created before Org A enabled Embedding)
  await asyncCommand(
    path.join(temp, "admin-chunk-rebuild"),
    ["--project", projA],
    { cwd: root, env: baseEnv },
  );
  await asyncCommand(
    path.join(temp, "reader-chunk-rebuild"),
    ["--site", siteA],
    {
      cwd: root,
      env: baseEnv,
    },
  );
  await asyncCommand(
    path.join(temp, "admin-chunk-rebuild"),
    ["--project", projB],
    { cwd: root, env: baseEnv },
  );
  await asyncCommand(
    path.join(temp, "reader-chunk-rebuild"),
    ["--site", siteB],
    {
      cwd: root,
      env: baseEnv,
    },
  );

  // Validate all Meilisearch docs in docfabric_admin_chunks_v1 and docfabric_reader_chunks_v1
  const adminChunksAll = await until(async () => {
    const docs = await listMeiliDocs("docfabric_admin_chunks_v1", "");
    const hasA = docs.some(
      (d) => d.projectId === projA && d.documentId === docA,
    );
    const hasFaqA = docs.some((d) => d.projectId === projA && d.faqId === faqA);
    const hasApiA = docs.some(
      (d) => d.projectId === projA && d.apiDefinitionId === apiA,
    );
    const hasB2 = docs.some(
      (d) => d.projectId === projB && d.documentId === docB2Draft,
    );
    return hasA && hasFaqA && hasApiA && hasB2 ? docs : null;
  }, "admin chunks populated across projA & projB");

  for (const chunk of adminChunksAll) {
    assert(
      chunk.chunkKey.startsWith("admc:"),
      `admin chunk key must start with admc: got ${chunk.chunkKey}`,
    );
    const okAdmin = validator.validate(chunk, "admin_chunk");
    assert.equal(
      okAdmin.verdict,
      "valid",
      `admin_chunk contract invalid (${chunk.chunkKey}): ${JSON.stringify(okAdmin.issues)}`,
    );
    const crossReader = validator.validate(chunk, "reader_chunk");
    assert.equal(
      crossReader.verdict,
      "invalid",
      `admin chunk must NEVER validate as reader_chunk (${chunk.chunkKey})`,
    );
  }

  // Verify atomic preservation on docA chunks (no codeBlock/table/callout/steps split across chunk boundaries)
  const docAChunks = adminChunksAll
    .filter((d) => d.documentId === docA && d.locale === "zh-CN")
    .sort((a, b) => a.chunkIndex - b.chunkIndex);
  assert(
    docAChunks.length >= 2,
    `docA should yield >=2 semantic chunks by H2 headings, got ${docAChunks.length}`,
  );
  assert(
    docAChunks.some(
      (c) =>
        c.blockIds.includes("cb1") &&
        c.bodyText.includes("kubectl apply -f deploy/prod.yaml"),
    ),
    "docA chunks preserve complete atomic codeBlock cb1",
  );
  assert(
    docAChunks.some(
      (c) =>
        c.blockIds.includes("tbl1") &&
        c.bodyText.includes("Outbox & Chunk Delivery"),
    ),
    "docA chunks preserve complete atomic table tbl1",
  );
  assert(
    docAChunks.some(
      (c) => c.blockIds.includes("c1") && c.bodyText.includes("生产基线提醒"),
    ),
    "docA chunks preserve complete atomic callout c1",
  );
  assert(
    docAChunks.some(
      (c) => c.blockIds.includes("st1") && c.bodyText.includes("核对备份点"),
    ),
    "docA chunks preserve complete atomic steps st1",
  );

  // Verify Org A chunks use vec_d1024 only and Org B chunks use vec_d1536 only
  const orgAAdminChunks = adminChunksAll.filter((d) => d.projectId === projA);
  const orgBAdminChunks = adminChunksAll.filter((d) => d.projectId === projB);
  assert(orgAAdminChunks.length > 0 && orgBAdminChunks.length > 0);
  for (const c of orgAAdminChunks) {
    assert(
      c.embeddingModelKey.includes(":d1024:"),
      `unexpected Org A modelKey ${c.embeddingModelKey}`,
    );
    assert(
      Array.isArray(c._vectors?.vec_d1024) &&
        c._vectors.vec_d1024.length === 1024,
    );
    assert.equal(c._vectors?.vec_d1536, undefined);
  }
  for (const c of orgBAdminChunks) {
    assert(
      c.embeddingModelKey.includes(":d1536:"),
      `unexpected Org B modelKey ${c.embeddingModelKey}`,
    );
    assert(
      Array.isArray(c._vectors?.vec_d1536) &&
        c._vectors.vec_d1536.length === 1536,
    );
    assert.equal(c._vectors?.vec_d1024, undefined);
  }

  // Validate reader chunks
  const readerChunksAll = await until(async () => {
    const docs = await listMeiliDocs("docfabric_reader_chunks_v1", "");
    const hasA = docs.some(
      (d) =>
        d.siteId === siteA && d.publicationId === pubA && d.documentId === docA,
    );
    const hasB = docs.some(
      (d) =>
        d.siteId === siteB &&
        d.publicationId === pubB &&
        d.documentId === docB1,
    );
    return hasA && hasB ? docs : null;
  }, "reader chunks populated for siteA & siteB");

  assert.equal(
    readerChunksAll.some((d) => d.documentId === docB2Draft),
    false,
    "unpublished draft docB2Draft must NEVER enter reader_chunks",
  );
  for (const chunk of readerChunksAll) {
    assert(chunk.chunkKey.startsWith("rdrc:"));
    const okReader = validator.validate(chunk, "reader_chunk");
    assert.equal(
      okReader.verdict,
      "valid",
      `reader_chunk contract invalid (${chunk.chunkKey}): ${JSON.stringify(okReader.issues)}`,
    );
    const crossAdmin = validator.validate(chunk, "admin_chunk");
    assert.equal(
      crossAdmin.verdict,
      "invalid",
      `reader chunk must NEVER validate as admin_chunk (${chunk.chunkKey})`,
    );
  }

  // Test real Meilisearch v1.55 hybrid search on vec_d1024 (Org A) & vec_d1536 (Org B) without collision
  const hybridA = await meili("/indexes/docfabric_reader_chunks_v1/search", {
    method: "POST",
    body: JSON.stringify({
      q: "Kubernetes",
      filter: `siteId = "${siteA}"`,
      hybrid: { embedder: "vec_d1024", semanticRatio: 0.7 },
      vector: deterministicVector("Kubernetes 容器部署", 1024),
      limit: 5,
    }),
  });
  assert.equal(
    hybridA.status,
    200,
    `Meili v1.55 vec_d1024 hybrid search failed: ${await hybridA.clone().text()}`,
  );
  const hybridABody = await hybridA.json();
  assert(
    hybridABody.hits.some(
      (/** @type {Record<string, any>} */ h) => h.documentId === docA,
    ),
    "Meilisearch v1.55 vec_d1024 hybrid search hit docA",
  );

  const hybridB = await meili("/indexes/docfabric_admin_chunks_v1/search", {
    method: "POST",
    body: JSON.stringify({
      q: "PostgreSQL",
      filter: `projectId = "${projB}"`,
      hybrid: { embedder: "vec_d1536", semanticRatio: 0.7 },
      vector: deterministicVector("PostgreSQL 备份", 1536),
      limit: 5,
    }),
  });
  assert.equal(
    hybridB.status,
    200,
    `Meilisearch v1.55 vec_d1536 hybrid search failed: ${await hybridB.clone().text()}`,
  );
  const hybridBBody = await hybridB.json();
  assert(
    hybridBBody.hits.some(
      (/** @type {Record<string, any>} */ h) => h.documentId === docB1,
    ),
    "Meilisearch v1.55 vec_d1536 hybrid search hit docB1",
  );
  console.log(
    "PASS [Scenario 2]: Multi-org vec_d1024 vs vec_d1536 parallel hybrid search, key/source isolation, schema cross-rejection, and atomic block preservation.",
  );

  // ---- 5. Scenario 3: Cache Dedup (ai_chunk_embedding_cache) & Idempotent Rebuild ----
  const callsBeforeIdempotent = embMetrics.requests;
  const secondAdminRebuild = await asyncCommand(
    path.join(temp, "admin-chunk-rebuild"),
    ["--project", projA],
    { cwd: root, env: baseEnv },
  );
  const secondReaderRebuild = await asyncCommand(
    path.join(temp, "reader-chunk-rebuild"),
    ["--site", siteA],
    { cwd: root, env: baseEnv },
  );
  assert.match(secondAdminRebuild, /deleted=0/);
  assert.match(secondReaderRebuild, /deleted=0/);
  assert.equal(
    embMetrics.requests,
    callsBeforeIdempotent,
    "idempotent rebuild must make ZERO new Embedding API calls due to ai_chunk_embedding_cache",
  );

  // Edit ONLY Section 2 of Doc A (keep Section 1 & Section 3 unchanged)
  const embeddedInputsBeforeEdit = (embMetrics.inputsByModel["emb-1024"] ?? [])
    .length;
  const draftA = must(
    await opA("GET", `/documents/${docA}/draft?locale=zh-CN`),
    "read draftA",
  );
  must(
    await opA(
      "PUT",
      `/documents/${docA}/draft?locale=zh-CN`,
      {
        expectedApprovedRevision: draftA.body.approvedRevision,
        title: "Kubernetes 部署与灾备指南",
        audience: "Public",
        body: docAKdoc(
          "SectionTwoUpdatedMarker: 全新灰度发布资源配额与自动扩缩容阈值。",
        ),
      },
      { ...idem("editA"), "If-Match": draftA.headers.get("etag") },
    ),
    "save draftA section 2 edit",
  );
  await workerIdle();
  await until(async () => {
    const docs = await listMeiliDocs(
      "docfabric_admin_chunks_v1",
      `documentId = "${docA}"`,
    );
    return docs.some((d) => d.bodyText.includes("SectionTwoUpdatedMarker"))
      ? docs
      : null;
  }, "edited section 2 projected to admin chunks");

  const newInputsAfterEdit = (embMetrics.inputsByModel["emb-1024"] ?? []).slice(
    embeddedInputsBeforeEdit,
  );
  assert(
    newInputsAfterEdit.length > 0 &&
      newInputsAfterEdit.length < docAChunks.length,
    `only edited section(s) should be re-embedded (${newInputsAfterEdit.length} of ${docAChunks.length} chunks)`,
  );
  assert(
    newInputsAfterEdit.every((txt) => txt.includes("SectionTwoUpdatedMarker")),
    "unchanged sections must hit ai_chunk_embedding_cache and never be sent to Embedding server",
  );
  console.log(
    `PASS [Scenario 3]: Cache dedup verified — idempotent rebuild used 0 API calls; editing 1 of ${docAChunks.length} sections embedded only ${newInputsAfterEdit.length} chunk(s).`,
  );

  // ---- 6. Scenario 4: Single-Locale Variant Delete & Entity Soft-Delete Convergence ----
  // Add en variant on docA, wait for worker, then soft-delete en variant only
  const enDocRead = must(await opA("GET", `/documents/${docA}`), "get docA");
  must(
    await opA(
      "POST",
      `/documents/${docA}/variants`,
      {
        locale: "en",
        title: "Kubernetes Deployment Guide",
        audience: "Public",
        body: kdoc(
          paragraph("p-en-1", "English Kubernetes deployment guide text."),
        ),
      },
      { ...idem("addEn"), "If-Match": enDocRead.headers.get("etag") },
    ),
    "add en variant",
  );
  await workerIdle();
  await until(async () => {
    const docs = await listMeiliDocs(
      "docfabric_admin_chunks_v1",
      `documentId = "${docA}"`,
    );
    return docs.some((d) => d.locale === "en") ? docs : null;
  }, "en variant chunks indexed");

  const docAfterEn = must(
    await opA("GET", `/documents/${docA}`),
    "get docA v2",
  );
  must(
    await opA("DELETE", `/documents/${docA}/variants/en`, undefined, {
      ...idem("delEn"),
      "If-Match": docAfterEn.headers.get("etag"),
    }),
    "soft-delete en variant",
  );
  await workerIdle();
  await until(async () => {
    const docs = await listMeiliDocs(
      "docfabric_admin_chunks_v1",
      `documentId = "${docA}"`,
    );
    return !docs.some((d) => d.locale === "en") &&
      docs.some((d) => d.locale === "zh-CN")
      ? docs
      : null;
  }, "en variant chunks deleted while zh-CN preserved");

  // Create disposable docTemp + soft-delete docTemp and faqA -> verify removal
  const docTemp = must(
    await opA(
      "POST",
      `/spaces/${spaceA}/documents`,
      {
        locale: "zh-CN",
        title: "临时待删除文档",
        slug: "temp-delete-doc",
        audience: "Public",
        body: kdoc(
          paragraph("ptmp", "即将在 Scenario 4 中被移入回收站的文档。"),
        ),
      },
      idem("doctmp"),
    ),
    "create docTemp",
  ).body.documentId;
  await workerIdle();
  await until(async () => {
    const docs = await listMeiliDocs(
      "docfabric_admin_chunks_v1",
      `documentId = "${docTemp}"`,
    );
    return docs.length > 0 ? docs : null;
  }, "docTemp chunks indexed before delete");

  const docTempGet = must(
    await opA("GET", `/documents/${docTemp}`),
    "get docTemp",
  );
  must(
    await opA(
      "DELETE",
      `/documents/${docTemp}`,
      {},
      { ...idem("delTmp"), "If-Match": docTempGet.headers.get("etag") },
    ),
    "soft-delete docTemp",
  );
  const faqAGet = must(await opA("GET", `/faqs/${faqA}`), "get faqA");
  must(
    await opA("DELETE", `/faqs/${faqA}`, undefined, {
      ...idem("delFaq"),
      "If-Match": faqAGet.headers.get("etag"),
    }),
    "soft-delete faqA",
  );
  await workerIdle();

  await until(async () => {
    const tDocs = await listMeiliDocs(
      "docfabric_admin_chunks_v1",
      `documentId = "${docTemp}"`,
    );
    const fDocs = await listMeiliDocs(
      "docfabric_admin_chunks_v1",
      `faqId = "${faqA}"`,
    );
    return tDocs.length === 0 && fDocs.length === 0;
  }, "soft-deleted docTemp & faqA removed from admin chunks");
  console.log(
    "PASS [Scenario 4]: Single-variant delete (en) and soft-deletes (document + FAQ) cleanly removed chunks from docfabric_admin_chunks_v1.",
  );

  // ---- 7. Scenario 5: Non-Blocking 503 Fault Tolerance + Async Inbox Retry ----
  embMetrics.force503 = true;
  const draftA2 = must(
    await opA("GET", `/documents/${docA}/draft?locale=zh-CN`),
    "read draftA2",
  );
  must(
    await opA(
      "PUT",
      `/documents/${docA}/draft?locale=zh-CN`,
      {
        expectedApprovedRevision: draftA2.body.approvedRevision,
        title: "Kubernetes 部署与灾备指南",
        audience: "Public",
        body: docAKdoc(
          "NonBlockingRetryMarker: Embedding 上游 503 期间 P4 搜索仍立即可查。",
        ),
      },
      { ...idem("edit503"), "If-Match": draftA2.headers.get("etag") },
    ),
    "save draftA during 503",
  );

  // outbox_events drains quickly AND P4 admin search finds NonBlockingRetryMarker
  await workerIdle();
  await until(async () => {
    const r = await opA(
      "GET",
      `/projects/${projA}/search?q=NonBlockingRetryMarker`,
    );
    return (
      r.status === 200 &&
      (r.body.items ?? []).some(
        (/** @type {Record<string, any>} */ i) => i.documentId === docA,
      )
    );
  }, "P4 admin search unblocked during Embedding 503");

  await until(
    async () =>
      Number(
        sql(
          `SELECT count(*) FROM ai_chunk_projection_inbox WHERE project_id='${projA}' AND consumer='admin-chunk-projection-v1' AND processed_at IS NULL AND last_error IS NOT NULL;`,
        ),
      ) >= 1,
    "inbox recorded failed chunk projection without blocking outbox",
  );

  // Restore Mock Embedding Server & let Worker retry loop converge
  embMetrics.force503 = false;
  await until(async () => {
    const docs = await listMeiliDocs(
      "docfabric_admin_chunks_v1",
      `documentId = "${docA}"`,
    );
    const failedLeft = Number(
      sql(
        `SELECT count(*) FROM ai_chunk_projection_inbox WHERE project_id='${projA}' AND consumer='admin-chunk-projection-v1' AND processed_at IS NULL;`,
      ),
    );
    return (
      failedLeft === 0 &&
      docs.some((d) => d.bodyText.includes("NonBlockingRetryMarker"))
    );
  }, "chunk projection inbox retried and converged after 503 recovery");
  console.log(
    "PASS [Scenario 5]: Embedding 503 non-blocking outbox & P4 search + inbox async retry convergence verified.",
  );

  // ---- 8. Scenario 6: Model Switch (1024 -> 1536) Rebuild Convergence + Site Deactivation ----
  await setOrgAi(opA, orgA, "emb-1536", 1536);
  await asyncCommand(
    path.join(temp, "admin-chunk-rebuild"),
    ["--project", projA],
    { cwd: root, env: baseEnv },
  );
  await asyncCommand(
    path.join(temp, "reader-chunk-rebuild"),
    ["--site", siteA],
    {
      cwd: root,
      env: baseEnv,
    },
  );

  const switchedAdmin = await listMeiliDocs(
    "docfabric_admin_chunks_v1",
    `projectId = "${projA}"`,
  );
  const switchedReader = await listMeiliDocs(
    "docfabric_reader_chunks_v1",
    `siteId = "${siteA}"`,
  );
  assert(switchedAdmin.length > 0 && switchedReader.length > 0);
  for (const c of [...switchedAdmin, ...switchedReader]) {
    assert(
      c.embeddingModelKey.includes(":d1536:"),
      `chunk ${c.chunkKey} expected :d1536: modelKey, got ${c.embeddingModelKey}`,
    );
    assert(
      Array.isArray(c._vectors?.vec_d1536) &&
        c._vectors.vec_d1536.length === 1536,
      `chunk ${c.chunkKey} must converge to vec_d1536`,
    );
    assert.equal(
      c._vectors?.vec_d1024,
      undefined,
      `chunk ${c.chunkKey} must not retain old vec_d1024`,
    );
  }

  // Site A deactivation removes all siteA reader chunks while keeping siteB chunks intact
  must(
    await opA(
      "POST",
      `/sites/${siteA}/deactivate`,
      { confirmed: true, reason: "p9-t007 deactivation cleanup" },
      idem("deactA"),
    ),
    "deactivate siteA",
  );
  await workerIdle();
  await until(async () => {
    const leftA = await listMeiliDocs(
      "docfabric_reader_chunks_v1",
      `siteId = "${siteA}"`,
    );
    const keepB = await listMeiliDocs(
      "docfabric_reader_chunks_v1",
      `siteId = "${siteB}"`,
    );
    return leftA.length === 0 && keepB.length > 0;
  }, "deactivated siteA reader chunks deleted and siteB preserved");

  console.log(
    "PASS [Scenario 6]: Model switch 1024->1536 converged both admin & reader indexes, and site deactivation removed siteA chunks.",
  );
  console.log("ALL P9-T007 E2E CHECKS PASSED.");
} catch (err) {
  console.error("E2E FAILURE:", err);
  console.error("--- SERVER LOG TAIL ---\n" + serverLog.slice(-4000));
  console.error("--- WORKER LOG TAIL ---\n" + workerLog.slice(-4000));
  throw err;
} finally {
  await Promise.all([
    stopProcess(workerChild, "worker"),
    stopProcess(serverChild, "server"),
  ]).catch(() => {});
  if (mockEmbeddingServer) {
    const srv = mockEmbeddingServer;
    await /** @type {Promise<void>} */ (
      new Promise((r) => srv.close(() => r()))
    ).catch(() => {});
  }
  dockerOk("rm", "-f", container, storageContainer, meiliContainer);
  fs.rmSync(temp, { recursive: true, force: true });
}
