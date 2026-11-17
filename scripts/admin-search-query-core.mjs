// P4-T003: real admin search query API & permission synthesis integration.
// Disposable PostgreSQL + RustFS + Meilisearch + Core server + Worker.
// Validates:
// 1. Real-time permission synthesis inside Core transaction (dynamic Space grants & Doc exceptions).
// 2. Exact zero-leakage: unpermitted documents and spaces never appear in items, total or facets.
// 3. Denial isomorphism: unpermitted project or space returns 404 NOT_FOUND.
// 4. Chinese full-text search with Meilisearch: <mark> highlight tags and snippet crop.
// 5. All four editorial states (draft, in_review, approved, archived) retrievable in admin scope.
// 6. Filtering and facets consistency across kind, editorialState, locale, spaceId.
// 7. Pagination limit & offset consistency.
// 8. Dynamic revocation instant effect without index re-write.
// 9. Fault isolation: honest HTTP 503 SEARCH_UNAVAILABLE when Meilisearch is down.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const verifyBrowser = process.argv.includes("--browser");
const verifyReferences = process.argv.includes("--document-references");
const verifyPublicationLinks = process.argv.includes("--publication-links");
const verifySpaceSettings = process.argv.includes("--space-settings");
const verifyOrganizationSettings = process.argv.includes(
  "--organization-settings",
);
const adminBrowserEmail = "settings-admin@example.test";
const needsSession =
  verifyBrowser ||
  verifyReferences ||
  verifyPublicationLinks ||
  verifySpaceSettings ||
  verifyOrganizationSettings;
const browserEmail = "search-member@example.test";
const browserPassword = crypto.randomBytes(18).toString("hex");
const root = process.cwd();
const container = `docfabric-search-query-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-query-"));
const database = "admin_search_query_test";
const meiliKey = "query-test-" + crypto.randomBytes(12).toString("hex");
const projectId = "search-proj-q";
const migrationManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);

/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
let meiliBase = "";
let dumpDiagnosticsOuter;
/** @type {net.Server | undefined} */
let searchTransport;
/** @type {Set<net.Socket>} */
const searchSockets = new Set();
let searchEngineReachable = true;

/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")}: ${result.stderr || result.stdout || String(result.error)}`,
  );
  return result.stdout.trim();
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

/** @param {() => Promise<any>} probe @param {string} label @param {number} [timeoutMs] */
async function until(probe, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** @param {string} pathAndQuery @param {RequestInit} [init] */
async function meili(pathAndQuery, init = {}) {
  const response = await fetch(meiliBase + pathAndQuery, {
    ...init,
    headers: {
      Authorization: `Bearer ${meiliKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  return response;
}

/** @param {string} key */
function engineKey(key) {
  const [namespace, project, document, locale] = key.split(":");
  return `${namespace}-${project.length}-${project}-${document.length}-${document}-${locale}`;
}

/** @param {string} key */
async function meiliDoc(key) {
  const response = await meili(
    `/indexes/docfabric_admin_v1/documents/${encodeURIComponent(engineKey(key))}`,
  );
  if (!response.ok) return null;
  return await response.json();
}

/** @param {string} key @param {(doc: any) => boolean} predicate @param {string} label */
async function waitForDoc(key, predicate, label) {
  return await until(
    async () => {
      const doc = await meiliDoc(key);
      return doc && predicate(doc) ? doc : null;
    },
    label,
    30000,
  );
}

async function workerIdle(maxAttempts = 5) {
  return await until(
    async () =>
      sql(
        `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL AND attempts < ${maxAttempts};`,
      ) === "0",
    "worker queue drained",
    30000,
  );
}

const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();

try {
  console.log(
    `Admin search query integration: cwd=${root}; containers=${container}; db=${database}`,
  );

  // 1. Build server and worker with local Go toolchain
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });

  // 2. Start PostgreSQL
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
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    ready = dockerOk(
      "exec",
      container,
      "pg_isready",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
    );
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(ready, "PostgreSQL readiness timeout");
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
  console.log(
    `PostgreSQL ready (127.0.0.1:${pgPort}); migrations applied: ${migrations.length}`,
  );

  // 3. Start Object Storage & Meilisearch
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
  }, "Meilisearch health");
  console.log(`Meilisearch ready on ${meiliBase}`);

  let coreMeiliBase = meiliBase;
  if (verifyBrowser) {
    // Cut Core's real engine connection without relying on Docker to restore a
    // published port when restarting a container.
    searchTransport = net.createServer((client) => {
      if (!searchEngineReachable) {
        client.destroy();
        return;
      }
      const engine = net.connect(Number(meiliPort), "127.0.0.1");
      searchSockets.add(client);
      client.on("error", () => engine.destroy());
      client.on("close", () => {
        engine.destroy();
        searchSockets.delete(client);
      });
      engine.on("error", () => client.destroy());
      engine.on("close", () => client.destroy());
      client.pipe(engine).pipe(client);
    });
    searchTransport.listen(0, "127.0.0.1");
    await once(searchTransport, "listening");
    const address = searchTransport.address();
    assert(address && typeof address !== "string");
    coreMeiliBase = `http://127.0.0.1:${address.port}`;
  }

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "admin-query-test",
    DOCFABRIC_S3_PREFIX: "admin-query-test/",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
  };

  // 4. Identity Bootstrap
  /** @param {string} userId @param {string} displayName */
  const bootstrap = (userId, displayName) =>
    JSON.parse(
      command(
        "go",
        [
          "run",
          "./cmd/identity-bootstrap",
          "--user-id",
          userId,
          "--organization-id",
          "query-org",
          "--display-name",
          displayName,
          "--organization-name",
          "Query Org",
          ...(needsSession && userId === "member-user"
            ? ["--email", browserEmail, "--password", browserPassword]
            : []),
          ...((verifySpaceSettings || verifyOrganizationSettings) &&
          userId === "admin-user"
            ? ["--email", adminBrowserEmail, "--password", browserPassword]
            : []),
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );

  const admin = bootstrap("admin-user", "Search Admin");
  const member = bootstrap("member-user", "Search Member");
  const external = bootstrap("external-user", "External User");
  if (needsSession) {
    sql("UPDATE users SET must_change_password=false WHERE id='member-user';");
  }

  if (verifySpaceSettings || verifyOrganizationSettings)
    sql("UPDATE users SET must_change_password=false WHERE id='admin-user';");

  // Project setup: admin is administrator; member is editor; external is not a member of this project
  sql(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','query-org','Search Query PLM','zh','v1');
       INSERT INTO project_memberships VALUES('${projectId}','admin-user','administrator');
       INSERT INTO project_memberships VALUES('${projectId}','member-user','editor');`);

  // 5. Reserve Core port and spawn Server & Worker
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise((resolve) => reserve.close(resolve));
  const base = `http://127.0.0.1:${port}/api/v1`;

  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}`,
      DOCFABRIC_MEILISEARCH_URL: coreMeiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      ...(needsSession ? { DOCFABRIC_SESSION_COOKIE_SECURE: "false" } : {}),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(server);
  let serverError = "";
  server.stderr.on("data", (chunk) => {
    serverError += chunk;
  });
  await until(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${port}/readyz`)).ok;
    } catch {
      return false;
    }
  }, "Core server ready: " + serverError);

  const worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "5",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "300ms",
      DOCFABRIC_LOG_LEVEL: "info",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(worker);

  /** @param {string} method @param {string} route @param {string} token @param {any} [body] @param {Record<string,string>} [headers] */
  const op = async (method, route, token, body, headers = {}) => {
    const response = await fetch(base + route, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return {
      status: response.status,
      body: parsed,
      etag: response.headers.get("etag"),
    };
  };

  const idem = () => ({ "Idempotency-Key": `query-${crypto.randomUUID()}` });
  /** @param {{status: number, body: any, etag: string | null}} res */
  const etagOf = (res) => {
    assert(res.etag, `missing ETag: ${JSON.stringify(res.body)}`);
    return res.etag;
  };

  /** @param {string} h1 @param {string} text */
  const kdoc = (h1, text) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "h1",
        attrs: { level: 2 },
        content: [{ type: "text", text: h1 }],
      },
      { type: "paragraph", id: "p1", content: [{ type: "text", text }] },
    ],
  });

  // 6. Create Spaces & Collections:
  // spacePublic: inherit permission (all project members have access)
  // spacePrivate: restricted permission (only admin-user has explicit role grant)
  const spPubRes = await op(
    "POST",
    `/projects/${projectId}/spaces`,
    admin.bearerToken,
    { name: "公开空间" },
    idem(),
  );
  assert.equal(spPubRes.status, 201);
  const spacePublic = spPubRes.body.spaceId;

  const colPubRes = await op(
    "POST",
    `/spaces/${spacePublic}/collections`,
    admin.bearerToken,
    { name: "公开集合" },
    idem(),
  );
  assert.equal(colPubRes.status, 201);
  const colPub = colPubRes.body.collectionId;

  const spPrivRes = await op(
    "POST",
    `/projects/${projectId}/spaces`,
    admin.bearerToken,
    { name: "保密空间" },
    idem(),
  );
  assert.equal(spPrivRes.status, 201);
  const spacePrivate = spPrivRes.body.spaceId;

  const colPrivRes = await op(
    "POST",
    `/spaces/${spacePrivate}/collections`,
    admin.bearerToken,
    { name: "保密集合" },
    idem(),
  );
  assert.equal(colPrivRes.status, 201);
  const colPriv = colPrivRes.body.collectionId;

  // Make spacePrivate restricted and grant only to admin-user
  sql(`UPDATE spaces SET permission_mode='restricted' WHERE id='${spacePrivate}';
       INSERT INTO space_role_grants(space_id, user_id, role) VALUES('${spacePrivate}', 'admin-user', 'editor');`);

  // Helper to approve a document
  /** @param {string} docId @param {string} [locale] */
  const approveDoc = async (docId, locale = "zh") => {
    const draft = await op(
      "GET",
      `/documents/${docId}/draft?locale=${locale}`,
      admin.bearerToken,
    );
    assert.equal(draft.status, 200, `get draft: ${JSON.stringify(draft.body)}`);
    const rev = await op(
      "POST",
      `/documents/${docId}/revisions?locale=${locale}`,
      admin.bearerToken,
      {
        expectedWorkingCopyVersion: draft.body.workingCopyVersion,
        expectedApprovedRevision: draft.body.approvedRevision,
      },
      idem(),
    );
    assert.equal(rev.status, 201, `create rev: ${JSON.stringify(rev.body)}`);
    const revisionNo = rev.body.revision;

    let editorial = await op(
      "GET",
      `/documents/${docId}/editorial?locale=${locale}`,
      admin.bearerToken,
    );
    assert.equal(editorial.status, 200);
    const submit = await op(
      "POST",
      `/documents/${docId}/editorial?locale=${locale}`,
      admin.bearerToken,
      {
        action: "submit",
        revision: revisionNo,
        expectedApprovedRevision: draft.body.approvedRevision,
      },
      { ...idem(), "If-Match": etagOf(editorial) },
    );
    assert.equal(
      submit.status,
      200,
      `submit rev: ${JSON.stringify(submit.body)}`,
    );

    editorial = await op(
      "GET",
      `/documents/${docId}/editorial?locale=${locale}`,
      admin.bearerToken,
    );
    assert.equal(editorial.status, 200);
    const approve = await op(
      "POST",
      `/documents/${docId}/editorial?locale=${locale}`,
      admin.bearerToken,
      {
        action: "approve",
        revision: revisionNo,
        expectedApprovedRevision: draft.body.approvedRevision,
      },
      { ...idem(), "If-Match": etagOf(editorial) },
    );
    assert.equal(
      approve.status,
      200,
      `approve rev: ${JSON.stringify(approve.body)}`,
    );
    return revisionNo;
  };

  // Helper to put doc in_review
  /** @param {string} docId @param {string} [locale] */
  const reviewDoc = async (docId, locale = "zh") => {
    const draft = await op(
      "GET",
      `/documents/${docId}/draft?locale=${locale}`,
      admin.bearerToken,
    );
    assert.equal(draft.status, 200, `get draft: ${JSON.stringify(draft.body)}`);
    const rev = await op(
      "POST",
      `/documents/${docId}/revisions?locale=${locale}`,
      admin.bearerToken,
      {
        expectedWorkingCopyVersion: draft.body.workingCopyVersion,
        expectedApprovedRevision: null,
      },
      idem(),
    );
    assert.equal(rev.status, 201, `create rev: ${JSON.stringify(rev.body)}`);
    const revisionNo = rev.body.revision;

    const editorial = await op(
      "GET",
      `/documents/${docId}/editorial?locale=${locale}`,
      admin.bearerToken,
    );
    assert.equal(editorial.status, 200);
    const submit = await op(
      "POST",
      `/documents/${docId}/editorial?locale=${locale}`,
      admin.bearerToken,
      {
        action: "submit",
        revision: revisionNo,
        expectedApprovedRevision: null,
      },
      { ...idem(), "If-Match": etagOf(editorial) },
    );
    assert.equal(
      submit.status,
      200,
      `submit rev: ${JSON.stringify(submit.body)}`,
    );
    return revisionNo;
  };

  // Helper to archive doc
  /** @param {string} docId @param {string} [locale] */
  const archiveDoc = async (docId, locale = "zh") => {
    const editorial = await op(
      "GET",
      `/documents/${docId}/editorial?locale=${locale}`,
      admin.bearerToken,
    );
    assert.equal(editorial.status, 200);
    const archived = await op(
      "POST",
      `/documents/${docId}/editorial?locale=${locale}`,
      admin.bearerToken,
      {
        action: "archive",
        revision: null,
        expectedApprovedRevision: editorial.body.approvedRevision,
      },
      { ...idem(), "If-Match": etagOf(editorial) },
    );
    assert.equal(
      archived.status,
      200,
      `archive doc: ${JSON.stringify(archived.body)}`,
    );
  };

  // 7. Create Documents:
  // Doc 1: spacePublic, approved, Chinese SSO
  const d1Res = await op(
    "POST",
    `/spaces/${spacePublic}/documents`,
    admin.bearerToken,
    {
      locale: "zh",
      title: "统一身份认证与单点登录规范指南",
      audience: "Public",
      membership: {
        collectionIds: [colPub],
        primaryCollectionId: colPub,
      },
      body: kdoc(
        "单点登录接入协议",
        "DocFabric 平台支持基于 SAML 与 OIDC 的单点登录协议，确保全企业无缝身份认证。",
      ),
      applicableProductVersionIds: [],
    },
    idem(),
  );
  assert.equal(d1Res.status, 201, `d1Res: ${JSON.stringify(d1Res.body)}`);
  const doc1 = d1Res.body.documentId;
  await approveDoc(doc1, "zh");

  // Doc 2: spacePublic, draft, Chinese SSO
  const d2Res = await op(
    "POST",
    `/spaces/${spacePublic}/documents`,
    admin.bearerToken,
    {
      locale: "zh",
      title: "单点登录常见故障排查手册",
      audience: "Public",
      membership: {
        collectionIds: [colPub],
        primaryCollectionId: colPub,
      },
      body: kdoc(
        "排查故障",
        "单点登录常见问题包括证书过期、回跳地址不匹配以及令牌签名失败。",
      ),
      applicableProductVersionIds: [],
    },
    idem(),
  );
  assert.equal(d2Res.status, 201);
  const doc2 = d2Res.body.documentId;

  // Doc 3: spacePublic, in_review, Chinese SSO
  const d3Res = await op(
    "POST",
    `/spaces/${spacePublic}/documents`,
    admin.bearerToken,
    {
      locale: "zh",
      title: "单点登录安全审计流程规范",
      audience: "Internal",
      membership: {
        collectionIds: [colPub],
        primaryCollectionId: colPub,
      },
      body: kdoc(
        "安全审计",
        "严格记录单点登录的会话生命周期与敏感操作访问日志。",
      ),
      applicableProductVersionIds: [],
    },
    idem(),
  );
  assert.equal(d3Res.status, 201);
  const doc3 = d3Res.body.documentId;
  await reviewDoc(doc3, "zh");

  // Doc 4: spacePublic, archived, Chinese SSO
  const d4Res = await op(
    "POST",
    `/spaces/${spacePublic}/documents`,
    admin.bearerToken,
    {
      locale: "zh",
      title: "老旧单点登录方案废弃归档通知",
      audience: "Internal",
      membership: {
        collectionIds: [colPub],
        primaryCollectionId: colPub,
      },
      body: kdoc(
        "废弃归档",
        "旧版单点登录系统已停止维护，所有文档已归档，请迁移到新版架构。",
      ),
      applicableProductVersionIds: [],
    },
    idem(),
  );
  assert.equal(d4Res.status, 201);
  const doc4 = d4Res.body.documentId;
  await archiveDoc(doc4, "zh");

  // Doc 5: spacePrivate (only admin), draft, Chinese SSO
  const d5Res = await op(
    "POST",
    `/spaces/${spacePrivate}/documents`,
    admin.bearerToken,
    {
      locale: "zh",
      title: "机密保密空间内部单点登录密钥",
      audience: "Private",
      membership: {
        collectionIds: [colPriv],
        primaryCollectionId: colPriv,
      },
      body: kdoc(
        "绝密单点登录",
        "此文档存放于保密空间，仅超级管理员可阅览的私密单点登录密钥配置。",
      ),
      applicableProductVersionIds: [],
    },
    idem(),
  );
  assert.equal(d5Res.status, 201, `d5Res: ${JSON.stringify(d5Res.body)}`);
  const doc5 = d5Res.body.documentId;

  // Doc 6: spacePublic, custom permission (explicitly excluded for member-user)
  const d6Res = await op(
    "POST",
    `/spaces/${spacePublic}/documents`,
    admin.bearerToken,
    {
      locale: "zh",
      title: "单点登录特权例外安全文档",
      audience: "Internal",
      membership: {
        collectionIds: [colPub],
        primaryCollectionId: colPub,
      },
      body: kdoc(
        "例外文档",
        "虽然位于公开空间，但设置了自定义权限，普通成员不可见单点登录核心配置。",
      ),
      applicableProductVersionIds: [],
    },
    idem(),
  );
  assert.equal(d6Res.status, 201, `d6Res: ${JSON.stringify(d6Res.body)}`);
  const doc6 = d6Res.body.documentId;
  sql(`UPDATE documents SET permission_mode='custom' WHERE id='${doc6}';
       INSERT INTO document_role_grants(document_id, user_id, role) VALUES('${doc6}', 'admin-user', 'editor');`);

  // Doc 7: spacePublic, locale=en, English
  const d7Res = await op(
    "POST",
    `/spaces/${spacePublic}/documents`,
    admin.bearerToken,
    {
      locale: "en",
      title: "Single Sign On Enterprise Overview",
      audience: "Public",
      membership: {
        collectionIds: [colPub],
        primaryCollectionId: colPub,
      },
      body: kdoc(
        "Enterprise SSO",
        "Enterprise single sign on overview and authentication federation details.",
      ),
      applicableProductVersionIds: [],
    },
    idem(),
  );
  assert.equal(d7Res.status, 201, `d7Res: ${JSON.stringify(d7Res.body)}`);
  assert.equal(d7Res.status, 201);
  const doc7 = d7Res.body.documentId;

  // Wait for worker to finish processing all documents
  await workerIdle(5);
  await waitForDoc(
    `adm:${projectId}:${doc1}:zh`,
    (/** @type {any} */ d) => d.editorialState === "approved",
    "doc1 approved",
  );
  await waitForDoc(
    `adm:${projectId}:${doc2}:zh`,
    (/** @type {any} */ d) => d.editorialState === "draft",
    "doc2 draft",
  );
  await waitForDoc(
    `adm:${projectId}:${doc3}:zh`,
    (/** @type {any} */ d) => d.editorialState === "in_review",
    "doc3 in_review",
  );
  await waitForDoc(
    `adm:${projectId}:${doc4}:zh`,
    (/** @type {any} */ d) => d.editorialState === "archived",
    "doc4 archived",
  );
  await waitForDoc(
    `adm:${projectId}:${doc5}:zh`,
    (/** @type {any} */ d) => d.editorialState === "draft",
    "doc5 draft",
  );
  await waitForDoc(
    `adm:${projectId}:${doc6}:zh`,
    (/** @type {any} */ d) => d.editorialState === "draft",
    "doc6 draft",
  );
  await waitForDoc(
    `adm:${projectId}:${doc7}:en`,
    (/** @type {any} */ d) => d.editorialState === "draft",
    "doc7 draft",
  );
  console.log("All 7 documents indexed into Meilisearch docfabric_admin_v1");

  // =========================================================================
  // Verification Scenarios
  // =========================================================================

  console.log("\n--- Scenario 1: Admin full search & Chinese highlight ---");
  const s1 = await op(
    "GET",
    `/projects/${projectId}/search?q=${encodeURIComponent("单点登录")}`,
    admin.bearerToken,
  );
  assert.equal(s1.status, 200);
  assert.equal(
    s1.body.total,
    6,
    "Admin should see all 6 Chinese documents matching '单点登录'",
  );
  assert.equal(s1.body.items.length, 6);

  // Check highlight tags
  const hitWithHighlight = s1.body.items.find((/** @type {any} */ it) =>
    it.title.includes("单点登录"),
  );
  assert.ok(hitWithHighlight, "Found hit matching title");
  assert.ok(hitWithHighlight.highlights, "Highlights present");
  const titleHighlight = hitWithHighlight.highlights.title;
  assert.ok(
    titleHighlight && titleHighlight.includes("<mark>"),
    "Title highlight contains <mark> tag",
  );
  console.log(
    "PASS: Chinese full-text query hit with <mark> highlights verified:",
    titleHighlight,
  );

  // Check all four editorial states retrieved
  const foundStates = new Set(
    s1.body.items.map((/** @type {any} */ it) => it.editorialState),
  );
  assert.ok(foundStates.has("draft"), "draft retrieved");
  assert.ok(foundStates.has("in_review"), "in_review retrieved");
  assert.ok(foundStates.has("approved"), "approved retrieved");
  assert.ok(foundStates.has("archived"), "archived retrieved");
  console.log(
    "PASS: All four editorial states present in admin query results:",
    Array.from(foundStates),
  );

  console.log("\n--- Scenario 2: Filtering and Facets consistency ---");
  // Filter by editorialState=approved
  const s2Approved = await op(
    "GET",
    `/projects/${projectId}/search?q=${encodeURIComponent("单点登录")}&editorialState=approved`,
    admin.bearerToken,
  );
  assert.equal(s2Approved.status, 200);
  assert.equal(s2Approved.body.total, 1);
  assert.equal(s2Approved.body.items[0].documentId, doc1);

  // Filter by locale=en
  const s2En = await op(
    "GET",
    `/projects/${projectId}/search?q=${encodeURIComponent("Enterprise")}&locale=en`,
    admin.bearerToken,
  );
  assert.equal(s2En.status, 200);
  assert.equal(s2En.body.total, 1);
  assert.equal(s2En.body.items[0].documentId, doc7);

  // Facets check on broad query
  const s2All = await op(
    "GET",
    `/projects/${projectId}/search`,
    admin.bearerToken,
  );
  assert.equal(s2All.status, 200);
  assert.equal(
    s2All.body.total,
    7,
    "Total 7 docs across all locales and states",
  );
  assert.equal(s2All.body.facets.kinds.document, 7);
  assert.equal(s2All.body.facets.locales.zh, 6);
  assert.equal(s2All.body.facets.locales.en, 1);
  console.log(
    "PASS: Filters and Facets match truth exactly:",
    s2All.body.facets,
  );

  console.log("\n--- Scenario 3: Pagination ---");
  const p1 = await op(
    "GET",
    `/projects/${projectId}/search?q=${encodeURIComponent("单点登录")}&limit=2&offset=0`,
    admin.bearerToken,
  );
  assert.equal(p1.status, 200);
  assert.equal(p1.body.limit, 2);
  assert.equal(p1.body.offset, 0);
  assert.equal(p1.body.total, 6);
  assert.equal(p1.body.items.length, 2);

  const p2 = await op(
    "GET",
    `/projects/${projectId}/search?q=${encodeURIComponent("单点登录")}&limit=2&offset=2`,
    admin.bearerToken,
  );
  assert.equal(p2.status, 200);
  assert.equal(p2.body.offset, 2);
  assert.equal(p2.body.total, 6);
  assert.equal(p2.body.items.length, 2);
  // Ensure disjoint page contents
  const ids1 = new Set(
    p1.body.items.map((/** @type {any} */ i) => i.documentId),
  );
  const ids2 = new Set(
    p2.body.items.map((/** @type {any} */ i) => i.documentId),
  );
  for (const id of ids2) {
    assert.ok(!ids1.has(id), `Page 2 item ${id} should not be in page 1`);
  }
  console.log("PASS: Pagination offset and limit operate cleanly");

  console.log(
    "\n--- Scenario 4: Real-time permission trimming & Zero Leakage ---",
  );
  // Member query: member-user is not granted spacePrivate, and not granted doc6 custom permission!
  const mSearch = await op(
    "GET",
    `/projects/${projectId}/search?q=${encodeURIComponent("单点登录")}`,
    member.bearerToken,
  );
  assert.equal(mSearch.status, 200);
  // Should see Doc 1, Doc 2, Doc 3, Doc 4 only (4 documents). Doc 5 and Doc 6 MUST NOT appear.
  assert.equal(
    mSearch.body.total,
    4,
    "Total count must only reflect permitted documents (zero leakage)",
  );
  assert.equal(mSearch.body.items.length, 4);
  const memberDocIds = mSearch.body.items.map(
    (/** @type {any} */ i) => i.documentId,
  );
  assert.ok(
    !memberDocIds.includes(doc5),
    "doc5 in private space must NOT appear to member-user",
  );
  assert.ok(
    !memberDocIds.includes(doc6),
    "doc6 with custom exception must NOT appear to member-user",
  );
  // Facets in member query must NOT include spacePrivate
  assert.equal(
    mSearch.body.facets.spaces[spacePrivate] || 0,
    0,
    "spacePrivate must NOT leak into facets",
  );
  console.log(
    "PASS: Member search accurately trims forbidden space and forbidden document; total & facets zero-leakage verified",
  );

  // Query specifying spacePrivate directly with member token -> 404 NOT_FOUND (denial isomorphism)
  const mPrivateSpaceQuery = await op(
    "GET",
    `/projects/${projectId}/search?spaceId=${spacePrivate}`,
    member.bearerToken,
  );
  assert.equal(
    mPrivateSpaceQuery.status,
    404,
    "Querying forbidden spaceId returns identical 404 NOT_FOUND",
  );
  console.log("PASS: Forbidden space query returns 404 denial isomorphism");

  console.log(
    "\n--- Scenario 5: Dynamic Revocation instant effect without index re-write ---",
  );
  // Revoke member-user's access to spacePublic by changing spacePublic to restricted without grant
  sql(
    `UPDATE spaces SET permission_mode='restricted' WHERE id='${spacePublic}';`,
  );
  // DO NOT touch Meilisearch index!
  const mRevokedSearch = await op(
    "GET",
    `/projects/${projectId}/search?q=${encodeURIComponent("单点登录")}`,
    member.bearerToken,
  );
  assert.equal(mRevokedSearch.status, 200);
  assert.equal(
    mRevokedSearch.body.total,
    0,
    "Instant zero results upon space revocation without index rebuild",
  );
  assert.equal(mRevokedSearch.body.items.length, 0);
  console.log(
    "PASS: Space permission revocation takes effect instantly on query time with zero index modification",
  );

  // Restore spacePublic permission mode
  sql(`UPDATE spaces SET permission_mode='inherit' WHERE id='${spacePublic}';`);

  console.log(
    "\n--- Scenario 5b: Permission revocation with a stale, worker-frozen index ---",
  );
  // The index still holds every document; the worker is stopped, so no
  // permission event can reindex anything. Revocation must nonetheless be
  // effective immediately and may not leak titles, snippets, highlights,
  // facets or counts; regrant must restore visibility from the same index.
  const projectDocs = async () => {
    const filter = encodeURIComponent(`projectId = "${projectId}"`);
    const response = await meili(
      `/indexes/docfabric_admin_v1/documents?filter=${filter}&limit=100`,
    );
    assert.equal(response.status, 200, `list project docs: ${response.status}`);
    return (await response.json()).results;
  };
  const metricRows = () =>
    Number(
      sql(
        `SELECT count(*) FROM search_query_metrics WHERE surface='admin' AND project_id='${projectId}';`,
      ),
    );
  const indexBeforeRevocation = JSON.stringify(await projectDocs());
  // Stop the query worker: revocation cannot rely on any reindexing pass.
  if (worker.exitCode === null) {
    worker.kill("SIGTERM");
    await Promise.race([
      once(worker, "exit"),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
    if (worker.exitCode === null) worker.kill("SIGKILL");
    assert(worker.exitCode !== null, "query worker did not exit");
  }
  const restrictedView = await op(
    "GET",
    `/projects/${projectId}/permissions?spaceId=${spacePublic}`,
    admin.bearerToken,
  );
  assert.equal(restrictedView.status, 200);
  // First grant the member a direct role and restrict the space: the direct
  // grant keeps them inside while the space mode flips. Then remove the grant
  // with the mode still restricted — that delete is a real permission event
  // that would reindex if permission were projection content.
  const granted = await op(
    "PUT",
    `/projects/${projectId}/permissions?spaceId=${spacePublic}`,
    admin.bearerToken,
    { userId: "member-user", role: "viewer", mode: "restricted" },
    { "If-Match": etagOf(restrictedView) },
  );
  assert.equal(granted.status, 200, JSON.stringify(granted.body));
  const beforeRevoke = await op(
    "GET",
    `/projects/${projectId}/search?spaceId=${spacePublic}`,
    member.bearerToken,
  );
  assert.equal(beforeRevoke.status, 200);
  assert(
    beforeRevoke.body.total > 0,
    "the direct grant is visible before revocation",
  );
  const afterGrantView = await op(
    "GET",
    `/projects/${projectId}/permissions?spaceId=${spacePublic}`,
    admin.bearerToken,
  );
  assert.equal(afterGrantView.status, 200);
  const restricted = await op(
    "PUT",
    `/projects/${projectId}/permissions?spaceId=${spacePublic}`,
    admin.bearerToken,
    { userId: "member-user", role: null, mode: "restricted" },
    { "If-Match": etagOf(afterGrantView) },
  );
  assert.equal(restricted.status, 200, JSON.stringify(restricted.body));
  // An empty-q browse is not a counted search (ADR-031) and writes no metric
  // row; it still shows the authorized-but-empty scope with zero facets.
  const trimmed = await op(
    "GET",
    `/projects/${projectId}/search`,
    member.bearerToken,
  );
  assert.equal(trimmed.status, 200);
  assert.equal(trimmed.body.total, 0, "revocation trims results immediately");
  assert.equal(trimmed.body.items.length, 0);
  for (const facet of ["kinds", "editorialStates", "locales", "spaces"]) {
    const counts = Object.values(trimmed.body.facets[facet]);
    assert(
      counts.every((count) => count === 0),
      `revocation leaked ${facet} counts: ${JSON.stringify(trimmed.body.facets[facet])}`,
    );
  }
  const metricsBeforeDenial = metricRows();
  const spaceDenied = await op(
    "GET",
    `/projects/${projectId}/search?spaceId=${spacePublic}`,
    member.bearerToken,
  );
  assert.equal(
    spaceDenied.status,
    404,
    "a revoked space must be isomorphic to an unknown space",
  );
  assert.deepEqual(
    Object.keys(spaceDenied.body).sort(),
    ["code", "status", "title", "traceId", "type"],
    "denial body must carry exactly the problem fields",
  );
  assert.equal(
    metricRows(),
    metricsBeforeDenial,
    "a denied search must not write metric detail",
  );
  assert.equal(
    Number(
      sql(
        `SELECT count(*) FROM outbox_events WHERE project_id='${projectId}' AND processed_at IS NULL
         AND payload->'target'->>'kind' IN ('space_grant','document_grant','project_membership');`,
      ),
    ) >= 1,
    true,
    "permission events stay pending while the worker is frozen",
  );
  assert.equal(
    JSON.stringify(await projectDocs()),
    indexBeforeRevocation,
    "revocation must never touch the index",
  );
  const regrantView = await op(
    "GET",
    `/projects/${projectId}/permissions?spaceId=${spacePublic}`,
    admin.bearerToken,
  );
  assert.equal(regrantView.status, 200);
  const regranted = await op(
    "PUT",
    `/projects/${projectId}/permissions?spaceId=${spacePublic}`,
    admin.bearerToken,
    { userId: "member-user", role: "viewer", mode: "inherit" },
    { "If-Match": etagOf(regrantView) },
  );
  assert.equal(regranted.status, 200, JSON.stringify(regranted.body));
  const restoredSearch = await op(
    "GET",
    `/projects/${projectId}/search?spaceId=${spacePublic}`,
    member.bearerToken,
  );
  assert.equal(restoredSearch.status, 200);
  assert(
    restoredSearch.body.total > 0,
    "regrant restores visibility at query time before any worker runs",
  );
  assert.equal(
    metricRows(),
    metricsBeforeDenial,
    "revocation, denial and regrant write no metric detail",
  );
  assert.equal(
    JSON.stringify(await projectDocs()),
    indexBeforeRevocation,
    "regrant must never touch the index either",
  );
  const catchUpWorker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "5",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "300ms",
      DOCFABRIC_LOG_LEVEL: "info",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(catchUpWorker);
  await workerIdle(5);
  const permissionInbox = sql(
    `SELECT count(*) FROM search_projection_inbox i JOIN outbox_events e ON e.id=i.event_id
     WHERE e.project_id='${projectId}'
       AND e.payload->'target'->>'kind' IN ('space_grant','document_grant','project_membership');`,
  );
  assert.equal(
    permissionInbox,
    "0",
    "permission events are acknowledged without projection writes",
  );
  assert.equal(
    JSON.stringify(await projectDocs()),
    indexBeforeRevocation,
    "the permission events leave the index byte-identical",
  );
  console.log(
    "PASS: permission revocation with the worker stopped denied instantly with zero index writes, facet leaks and denied-path metric rows",
  );

  console.log("\n--- Scenario 6: Non-member Project Access Denial ---");
  const extSearch = await op(
    "GET",
    `/projects/${projectId}/search`,
    external.bearerToken,
  );
  assert.equal(
    extSearch.status,
    404,
    "User without project membership receives 404 NOT_FOUND",
  );
  console.log(
    "PASS: Project access denial is isomorphic to non-existent project (404)",
  );

  console.log("\n--- Scenario 7: Meilisearch Fault Isolation & Honest 503 ---");
  // Spawn a core server instance configured with unreachable Meilisearch URL
  const reserveBad = http.createServer();
  reserveBad.listen(0, "127.0.0.1");
  await once(reserveBad, "listening");
  const badAddr = reserveBad.address();
  assert(badAddr && typeof badAddr !== "string");
  const badPort = badAddr.port;
  await new Promise((resolve) => reserveBad.close(resolve));

  const badServer = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${badPort}`,
      DOCFABRIC_MEILISEARCH_URL: "http://127.0.0.1:19999", // Unreachable port
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(badServer);
  await until(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${badPort}/readyz`)).ok;
    } catch {
      return false;
    }
  }, "Bad Meili Core server ready");

  const unavailableRes = await fetch(
    `http://127.0.0.1:${badPort}/api/v1/projects/${projectId}/search?q=${encodeURIComponent("单点登录")}`,
    {
      headers: { Authorization: `Bearer ${admin.bearerToken}` },
    },
  );
  assert.equal(
    unavailableRes.status,
    503,
    "Search returns 503 when Meilisearch is unreachable",
  );
  assert.equal(
    unavailableRes.headers.get("content-type"),
    "application/problem+json",
  );
  const unavailableBody = await unavailableRes.json();
  assert.equal(
    unavailableBody.code,
    "SEARCH_UNAVAILABLE",
    "ProblemDetails code is SEARCH_UNAVAILABLE",
  );
  console.log(
    "PASS: Honest 503 SEARCH_UNAVAILABLE returned when search engine is unreachable:",
    unavailableBody,
  );

  // Main server with valid Meilisearch remains healthy and returns 200
  const normalRes = await op(
    "GET",
    `/projects/${projectId}/search?q=${encodeURIComponent("单点登录")}`,
    admin.bearerToken,
  );
  assert.equal(normalRes.status, 200);
  console.log("PASS: Normal server continues serving requests successfully");

  // ==========================================================================
  // Scenario 8: P4-T006 raw search metrics (ADR-031)
  // ==========================================================================
  // Eight non-empty-query 200 answers above: the first hit, the approved
  // filter, the English locale query, the two pagination pages, the member
  // query, the revoked zero-result query and the recovery query. The filter-
  // only browse, the forbidden-space denial, the non-member denial and the
  // 503 must add nothing.
  /** @param {string} where */
  const metricCount = (where) =>
    Number(
      sql(
        `SELECT count(*) FROM search_query_metrics WHERE surface='admin' AND project_id='${projectId}' AND ${where};`,
      ),
    );
  assert.equal(metricCount("true"), 8, "exactly eight answered searches");
  assert.equal(
    metricCount("zero_result"),
    1,
    "the revoked search is the one zero-result row",
  );
  assert.equal(
    metricCount("query_text='单点登录' AND zero_result"),
    1,
    "zero-result numerator is the real zero-total answer",
  );
  assert.equal(
    metricCount("query_text='Enterprise' AND locale_filter='en'"),
    1,
    "locale filter recorded with the query",
  );
  assert.equal(
    metricCount("editorial_state_filter='approved'"),
    1,
    "editorial filter recorded with the query",
  );
  assert.equal(
    metricCount("query_text='' OR query_text IS NULL"),
    0,
    "filter-only browsing is not a search",
  );
  assert.equal(
    metricCount("site_id IS NOT NULL OR publication_id IS NOT NULL"),
    0,
    "admin detail never carries reader scope",
  );
  assert.equal(
    metricCount("result_total < 0 OR zero_result IS NULL"),
    0,
    "totals and the generated zero flag are consistent",
  );
  console.log(
    "PASS: admin search metrics recorded only executed queries with zero-result truth",
  );
  console.log(
    "PASS: admin search metrics carried the project and requested filters",
  );
  console.log(
    "PASS: admin search metrics stayed empty for denied, unavailable and filter-only requests",
  );

  if (verifySpaceSettings && verifyOrganizationSettings) {
    const { verifyJointSettings } = await import("./settings-joint-core.mjs");
    await verifyJointSettings({
      base,
      projectId,
      spacePublic,
      spacePrivate,
      publishedDocument: doc1,
      adminEmail: adminBrowserEmail,
      memberEmail: browserEmail,
      password: browserPassword,
      sql,
      admin: (method, route, body, headers) =>
        op(method, route, admin.bearerToken, body, headers),
      member: (method, route, body, headers) =>
        op(method, route, member.bearerToken, body, headers),
      faqAnswer: kdoc("Settings FAQ", "This approved answer is pinned."),
    });
  } else if (verifyOrganizationSettings) {
    const { verifyOrganizationSettingsBrowser } = await import(
      "./organization-settings-browser.mjs"
    );
    await verifyOrganizationSettingsBrowser({
      base,
      projectId,
      spaceId: spacePublic,
      documentId: doc1,
      adminEmail: adminBrowserEmail,
      memberEmail: browserEmail,
      password: browserPassword,
      sql,
      admin: (method, route, body, headers) =>
        op(method, route, admin.bearerToken, body, headers),
    });
  } else if (verifySpaceSettings) {
    const { verifySpaceSettingsBrowser } = await import(
      "./space-settings-browser.mjs"
    );
    await verifySpaceSettingsBrowser({
      base,
      projectId,
      spacePublic,
      spacePrivate,
      publishedDocument: doc1,
      adminEmail: adminBrowserEmail,
      memberEmail: browserEmail,
      password: browserPassword,
      sql,
      admin: (method, route, body, headers) =>
        op(method, route, admin.bearerToken, body, headers),
    });
  }
  if (verifyPublicationLinks) {
    const { verifyPublicationReferences } = await import(
      "./publication-references-browser.mjs"
    );
    await verifyPublicationReferences({
      base,
      projectId,
      temp,
      sql,
      email: browserEmail,
      password: browserPassword,
      admin: (method, route, body, headers) =>
        op(method, route, admin.bearerToken, body, headers),
      member: (method, route, body, headers) =>
        op(method, route, member.bearerToken, body, headers),
      outsiderToken: external.bearerToken,
      approveDoc,
      inline: process.argv.includes("--inline-document-links"),
    });
  }
  if (verifyReferences) {
    const { verifyDocumentReferences } = await import(
      "./admin-document-references-browser.mjs"
    );
    await verifyDocumentReferences({
      base,
      projectId,
      spacePublic,
      spacePrivate,
      email: browserEmail,
      password: browserPassword,
      admin: (method, route, body, headers) =>
        op(method, route, admin.bearerToken, body, headers),
      member: (method, route, body, headers) =>
        op(method, route, member.bearerToken, body, headers),
      approveDoc,
    });
  }
  if (verifyBrowser) {
    const { verifyAdminSearchNavigation } = await import(
      "./admin-search-navigation-browser.mjs"
    );
    /** @param {string} method @param {string} route @param {unknown} body @param {Record<string,string>} [headers] @param {number} [status] */
    const checked = async (method, route, body, headers = {}, status = 201) => {
      const response = await op(
        method,
        route,
        admin.bearerToken,
        body,
        headers,
      );
      assert.equal(response.status, status, JSON.stringify(response.body));
      return response;
    };
    const faq = (
      await checked(
        "POST",
        `/projects/${projectId}/faqs`,
        {
          locale: "zh-CN",
          question: "单点登录常见问题",
          audience: "Public",
          answer: kdoc("FAQ", "单点登录配置请参阅操作指南。"),
        },
        idem(),
      )
    ).body;
    await checked(
      "POST",
      `/faqs/${faq.faqId}/locales`,
      {
        locale: "en",
        question: "Federated login questions",
        audience: "Public",
        answer: kdoc(
          "FAQ",
          "See the guide for signing in with your identity provider.",
        ),
        applicableProductVersionIds: [],
      },
      idem(),
    );
    const definition = (
      await checked(
        "POST",
        `/projects/${projectId}/api-definitions`,
        {
          slug: "navigation-users",
          name: "Navigation Users API",
          description: "Search navigation acceptance",
          applicableProductVersionIds: [],
        },
        idem(),
      )
    ).body;
    const apiFixture = JSON.parse(
      fs.readFileSync(
        "packages/publication-schema/fixtures/airplm/api/airplm-users-r9-en.json",
        "utf8",
      ),
    );
    await checked(
      "POST",
      `/api-definitions/${definition.apiDefinitionId}/revisions`,
      {
        document: apiFixture.document,
      },
      idem(),
    );
    await workerIdle(5);
    await waitForDoc(
      `admf:${projectId}:${faq.faqId}:zh-CN`,
      (doc) => doc.kind === "faq",
      "FAQ indexed",
    );
    await waitForDoc(
      `admf:${projectId}:${faq.faqId}:en`,
      (doc) => doc.kind === "faq",
      "English FAQ indexed",
    );
    await until(
      async () =>
        (await projectDocs()).some(
          (/** @type {{apiDefinitionId?: string}} */ doc) =>
            doc.apiDefinitionId === definition.apiDefinitionId,
        ),
      "API definition indexed",
    );

    const permissionPath = `/projects/${projectId}/permissions?spaceId=${spacePublic}`;
    /** @param {"editor" | null} role */
    const setMemberSpaceAccess = async (role) => {
      const permissions = await checked(
        "GET",
        permissionPath,
        undefined,
        {},
        200,
      );
      await checked(
        "PUT",
        permissionPath,
        { userId: "member-user", role, mode: "restricted" },
        {
          "If-Match": etagOf(permissions),
        },
        200,
      );
    };
    await setMemberSpaceAccess("editor");
    await verifyAdminSearchNavigation({
      base,
      projectId,
      docId: doc7,
      faqId: faq.faqId,
      apiId: definition.apiDefinitionId,
      email: browserEmail,
      password: browserPassword,
      setSearchEngineReachable: (reachable) => {
        searchEngineReachable = reachable;
        if (!reachable) {
          for (const socket of searchSockets) socket.destroy();
        }
      },
      revoke: async () => {
        await setMemberSpaceAccess(null);
        assert(
          await meiliDoc(`adm:${projectId}:${doc7}:en`),
          "English document remains indexed",
        );
      },
    });
  }

  console.log("\n=== ALL REAL SEARCH QUERY INTEGRATION SCENARIOS PASSED ===");
} catch (error) {
  if (dumpDiagnosticsOuter) await dumpDiagnosticsOuter(error);
  throw error;
} finally {
  for (const socket of searchSockets) socket.destroy();
  searchTransport?.close();
  for (const child of processes) {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  docker("rm", "--force", "--volumes", container);
  docker("rm", "--force", "--volumes", storageContainer);
  docker("rm", "--force", "--volumes", meiliContainer);
  fs.rmSync(temp, { recursive: true, force: true });
  console.log("Disposable test containers and temp directory removed.");
}
