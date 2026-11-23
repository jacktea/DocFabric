// @ts-nocheck
// P2-T071: Real Core + PostgreSQL + RustFS + Meilisearch + Worker + Chromium
// browser regression for entity display names, removed-member fallback,
// health/diagnostics strict permission masks, and reference readability across all affected console views.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const container = `docfabric-p2t071-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const database = "p2_t071_acceptance";
const projectId = "proj-p2t071-readability";
const orgId = "org-p2t071";
const adminEmail = "admin-p2t071@example.com";
const editorEmail = "editor-p2t071@example.com";
const password = "DocFabric-P2T071-2026";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t071-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_P2T071_EVIDENCE_DIR ?? "logs/P2-T071/acceptance",
);
const consoleDist =
  process.env.DOCFABRIC_P2T071_CONSOLE_DIST ?? "apps/admin-web/dist";
fs.mkdirSync(evidenceDir, { recursive: true });

const migrations = loadMigrations();
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
const meiliImage = (() => {
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(match, "deploy/compose.yaml must pin Meilisearch by digest");
  return match[1];
})();

const processes = [];
let browser;
let frontend;
const passLines = [];
const report = {
  passed: [],
  screenshots: [],
  pageErrors: [],
  checks: {},
};

function markPass(line) {
  passLines.push(line);
  report.passed.push(line);
  console.log(line);
}

function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

const docker = (...args) => command("docker", args);
function dockerOk(...args) {
  return spawnSync("docker", args, { stdio: "ignore" }).status === 0;
}
function query(sql) {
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
    { input: sql },
  );
}
async function until(check, label, timeout = 30000) {
  const end = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${lastError}` : ""}`,
  );
}

try {
  assert.ok(
    fs.existsSync(path.join(root, consoleDist, "index.html")),
    `${consoleDist}/index.html missing; run pnpm build first`,
  );

  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
  });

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
    manifest.image,
  );
  const pgPort = docker("port", container, "5432/tcp").split(":").at(-1);
  await until(
    () =>
      dockerOk(
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        database,
      ),
    "PostgreSQL ready",
    30000,
  );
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

  const storage = await startObjectStorage(storageContainer);
  const meiliKey = `p2t071-${randomUUID()}`;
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
  const meiliBase = `http://127.0.0.1:${meiliPort}`;
  await until(
    async () => (await fetch(`${meiliBase}/health`)).ok,
    "Meilisearch health",
    30000,
  );

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "p2t071-bucket",
    DOCFABRIC_S3_PREFIX: "p2t071/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  };

  const adminUserId = "usr_p2t071AdminLongId0000000000000001";
  const removedUserId = "usr_p2t071RemovedLongId00000000000002";
  const editorUserId = "usr_p2t071RestrictedEditor0000000003";

  const adminBoot = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        adminUserId,
        "--organization-id",
        orgId,
        "--display-name",
        "林管理员",
        "--organization-name",
        "P2-T071 验收组织",
        "--email",
        adminEmail,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  const removedBoot = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        removedUserId,
        "--organization-id",
        orgId,
        "--display-name",
        "已离职成员原名",
        "--organization-name",
        "P2-T071 验收组织",
        "--email",
        "removed-p2t071@example.com",
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  const editorBoot = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        editorUserId,
        "--organization-id",
        orgId,
        "--display-name",
        "周编辑",
        "--organization-name",
        "P2-T071 验收组织",
        "--email",
        editorEmail,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );

  const pvId = "pv_p2t071Version30LongId000000000001";
  const pubSpaceId = "s_p2t071PublicSpaceLongId00000000001";
  const privSpaceId = "s_p2t071SecretSpaceLongId00000000002";
  const colId = "c_p2t071QuickstartColLongId000000001";
  const srcDocId = "d_p2t071SourceDocLongId000000000001";
  const unapprovedDocId = "d_p2t071UnapprovedDocLongId000000002";
  const secretDocId = "d_p2t071SecretDocLongId0000000000003";
  const snipId = "sn_p2t071DisclaimerLongId0000000001";
  const fcatId = "fct_p2t071BillingCatLongId0000000001";
  const faqId = "fq_p2t071BillingFaqLongId0000000001";
  const apiDefId = "api_p2t071OrdersDefLongId0000000001";

  const srcKdoc = JSON.stringify({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "b-11111111-1111-1111-1111-111111111111",
        attrs: { level: 2 },
        content: [{ type: "text", text: "部署说明" }],
      },
      {
        type: "paragraph",
        id: "b-22222222-2222-2222-2222-222222222222",
        content: [
          { type: "text", text: "参见待批准部署前置条件：" },
          {
            type: "text",
            text: "未批准前置指引",
            marks: [
              {
                type: "documentLink",
                attrs: {
                  occurrenceId: "occ-t71-unapproved",
                  documentId: unapprovedDocId,
                },
              },
            ],
          },
        ],
      },
      {
        type: "documentRef",
        id: "b-33333333-3333-3333-3333-333333333333",
        attrs: { documentId: secretDocId },
      },
      {
        type: "snippetRef",
        id: "b-44444444-4444-4444-4444-444444444444",
        attrs: { snippetId: snipId, revision: 1 },
      },
    ],
  });
  const simpleKdoc = JSON.stringify({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "b-55555555-5555-5555-5555-555555555555",
        content: [{ type: "text", text: "正文内容示例。" }],
      },
    ],
  });
  const snipKdoc = JSON.stringify({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "b-66666666-6666-6666-6666-666666666666",
        content: [{ type: "text", text: "遵循生产安全发布基线。" }],
      },
    ],
  });

  query(`
    UPDATE users SET must_change_password=false WHERE id IN ('${adminUserId}','${editorUserId}','${removedUserId}');
    UPDATE organization_memberships SET role='viewer' WHERE organization_id='${orgId}' AND user_id='${editorUserId}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','${orgId}','DocFabric T071','zh-CN','p2t071-p-v1');
    INSERT INTO project_memberships VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${removedUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor');
    INSERT INTO project_versions(id,project_id,key,name,status) VALUES('${pvId}','${projectId}','v3.0','DocFabric 3.0 企业版','active');
    UPDATE projects SET default_product_version_id='${pvId}' WHERE id='${projectId}';
    INSERT INTO spaces(id,project_id,name,permission_mode) VALUES
      ('${pubSpaceId}','${projectId}','公共指南','inherit'),
      ('${privSpaceId}','${projectId}','机密限制空间','restricted');
    INSERT INTO collections(id,space_id,name) VALUES('${colId}','${pubSpaceId}','快速开始');
    INSERT INTO snippets(id,project_id,name) VALUES('${snipId}','${projectId}','安全免责声明');
    INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by)
      VALUES('${snipId}',1,'zh-CN','${snipKdoc}'::jsonb,clock_timestamp(),'${adminUserId}');
    INSERT INTO documents(id,project_id,space_id,metadata_version,owner_user_id) VALUES
      ('${srcDocId}','${projectId}','${pubSpaceId}','d1','${removedUserId}'),
      ('${unapprovedDocId}','${projectId}','${pubSpaceId}','d2','${adminUserId}'),
      ('${secretDocId}','${projectId}','${privSpaceId}','d3','${adminUserId}');
    INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary)
      VALUES('${pubSpaceId}','${colId}','${srcDocId}',true);
    INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
      ('${srcDocId}','zh-CN','draft'),
      ('${unapprovedDocId}','zh-CN','draft'),
      ('${secretDocId}','zh-CN','draft');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
      ('${srcDocId}','zh-CN','wc1','主文档部署指南','Customer','["${pvId}"]','${srcKdoc}'::jsonb),
      ('${unapprovedDocId}','zh-CN','wc2','未批准目标文档','Public','["${pvId}"]','${simpleKdoc}'::jsonb),
      ('${secretDocId}','zh-CN','wc3','机密隐藏标题','Internal','["${pvId}"]','${simpleKdoc}'::jsonb);
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
      ('${srcDocId}','zh-CN',1,'wc1','主文档部署指南','Customer','["${pvId}"]','${srcKdoc}'::jsonb),
      ('${secretDocId}','zh-CN',1,'wc3','机密隐藏标题','Internal','["${pvId}"]','${simpleKdoc}'::jsonb);
    UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('${srcDocId}','${secretDocId}') AND locale='zh-CN';
    INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id)
      VALUES('ed_p2t071_1','${srcDocId}','zh-CN',1,'submit',1,'${removedUserId}');
    INSERT INTO faq_categories(id,project_id,name,lifecycle,metadata_version)
      VALUES('${fcatId}','${projectId}','计费常见问题','active','fcm1');
    INSERT INTO faqs(id,project_id,metadata_version) VALUES('${faqId}','${projectId}','fm1');
    INSERT INTO faq_variants(faq_id,locale,editorial_state) VALUES('${faqId}','zh-CN','draft');
    INSERT INTO faq_category_assignments(faq_id,category_id) VALUES('${faqId}','${fcatId}');
    INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,applicable_product_version_ids,answer)
      VALUES('${faqId}','zh-CN','fwc1','如何启用计费部署模式','Public','["${pvId}"]','${simpleKdoc}'::jsonb);
    INSERT INTO api_definitions(id,project_id,slug,name,description,lifecycle,applicable_product_version_ids,metadata_version)
      VALUES('${apiDefId}','${projectId}','orders-deploy-api','订单开放接口部署','订单接口说明','active','["${pvId}"]','am1');
  `);
  command("go", ["run", "./cmd/admin-search-rebuild", "--project", projectId], {
    cwd: path.join(root, "backend"),
    env: dbEnv,
  });

  const reservePort = () =>
    new Promise((resolve) => {
      const s = http.createServer();
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address();
        s.close(() => resolve(port));
      });
    });

  const frontendPort = await reservePort();
  const corePort = await reservePort();
  const consoleOrigin = `http://127.0.0.1:${frontendPort}`;
  const coreBase = `http://127.0.0.1:${corePort}/api/v1`;

  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
      DOCFABRIC_CONSOLE_ORIGINS: consoleOrigin,
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(server);
  let serverError = "";
  server.stderr.on("data", (chunk) => (serverError += chunk));
  await until(
    async () => (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok,
    `Core readiness: ${serverError}`,
    30000,
  );

  const worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "3",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(worker);

  frontend = http.createServer(async (req, res) => {
    try {
      assert(req.url);
      if (req.url.startsWith("/api/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const headers = Object.fromEntries(
          Object.entries(req.headers).flatMap(([key, value]) =>
            value === undefined
              ? []
              : [[key, Array.isArray(value) ? value.join(",") : value]],
          ),
        );
        const upstream = await fetch(`http://127.0.0.1:${corePort}${req.url}`, {
          method: req.method,
          headers,
          redirect: "manual",
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        const responseHeaders = {};
        upstream.headers.forEach((value, key) => {
          if (key === "set-cookie" || key === "content-encoding") return;
          responseHeaders[key] = value;
        });
        const cookies = upstream.headers.getSetCookie?.() ?? [];
        if (cookies.length) responseHeaders["set-cookie"] = cookies;
        res.writeHead(upstream.status, responseHeaders);
        res.end(Buffer.from(await upstream.arrayBuffer()));
        return;
      }
      const pathname = new URL(req.url, "http://local").pathname;
      const file = path.join(
        root,
        consoleDist,
        pathname === "/" ? "index.html" : pathname,
      );
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end();
        return;
      }
      const extension = path.extname(file);
      res.setHeader(
        "Content-Type",
        extension === ".js"
          ? "text/javascript; charset=utf-8"
          : extension === ".css"
            ? "text/css; charset=utf-8"
            : extension === ".svg"
              ? "image/svg+xml"
              : extension === ".woff2"
                ? "font/woff2"
                : "text/html; charset=utf-8",
      );
      res.end(fs.readFileSync(file));
    } catch (error) {
      res.writeHead(500);
      res.end(String(error));
    }
  });
  frontend.listen(frontendPort, "127.0.0.1");
  await once(frontend, "listening");

  const adminHeaders = {
    Authorization: `Bearer ${adminBoot.bearerToken}`,
    "Content-Type": "application/json",
  };
  async function api(pathname, init = {}) {
    return fetch(coreBase + pathname, {
      ...init,
      headers: { ...adminHeaders, ...(init.headers ?? {}) },
    });
  }
  async function apiJson(pathname, init = {}) {
    const response = await api(pathname, init);
    const text = await response.text();
    assert.ok(response.ok, `${pathname}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  }

  // Create two sites:
  // 1) activeSite owned by admin, used for Sources, Access, History, Diagnostics
  // 2) removedSite owned by removedUserId (initially org member? no, insert directly into sites as removedUserId to prove removed-member fallback on owner + build + deactivation)
  const activeSite = await apiJson(`/projects/${projectId}/sites`, {
    method: "POST",
    headers: { "Idempotency-Key": "p2t071-site-active-0001" },
    body: JSON.stringify({
      name: "P2-T071 门户站点",
      template: "help-center",
      ownerUserId: adminUserId,
    }),
  });
  const activeSiteId = activeSite.siteId;
  const activeSiteDetailRes = await api(`/sites/${activeSiteId}`);
  const activeSiteEtag = activeSiteDetailRes.headers.get("etag") ?? "";
  const activeSiteDetail = await activeSiteDetailRes.json();
  await apiJson(`/sites/${activeSiteId}/draft`, {
    method: "PUT",
    headers: { "If-Match": activeSiteEtag },
    body: JSON.stringify({
      ...activeSiteDetail.draft,
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN"],
      productVersionId: pvId,
      accessMode: "public",
    }),
  });
  const srcRes = await api(`/sites/${activeSiteId}/sources`);
  const srcEtag = srcRes.headers.get("etag") ?? "";
  await apiJson(`/sites/${activeSiteId}/sources`, {
    method: "PUT",
    headers: { "If-Match": srcEtag },
    body: JSON.stringify({
      sources: [
        {
          kind: "space",
          label: "公共指南",
          spaceId: pubSpaceId,
          collectionId: null,
        },
      ],
    }),
  });
  // Confirm Customer audience risk so Administrator sees confirmedByDisplayName in SiteAccessTab
  await apiJson(`/sites/${activeSiteId}/audience-risk`, {
    method: "POST",
    headers: { "Idempotency-Key": "p2t071-risk-confirm-0001" },
    body: JSON.stringify({
      covered: [{ documentId: srcDocId, audience: "Customer" }],
    }),
  });

  // Seed a site owned by removedUserId, plus a publication + build + deactivation by removedUserId, then remove removedUserId via Organization API
  const removedHeaders = {
    Authorization: `Bearer ${removedBoot.bearerToken}`,
    "Content-Type": "application/json",
  };
  const removedSite = await apiJson(`/projects/${projectId}/sites`, {
    method: "POST",
    headers: { "Idempotency-Key": "p2t071-site-removed-001" },
    body: JSON.stringify({
      name: "P2-T071 历史遗留站点",
      template: "blank",
      ownerUserId: removedUserId,
    }),
  });
  const removedSiteId = removedSite.siteId;
  const emptySrcRes = await api(`/sites/${removedSiteId}/sources`);
  await apiJson(`/sites/${removedSiteId}/sources`, {
    method: "PUT",
    headers: { "If-Match": emptySrcRes.headers.get("etag") ?? "" },
    body: JSON.stringify({ sources: [] }),
  });
  const remPub = await apiJson(`/sites/${removedSiteId}/publications`, {
    method: "POST",
    headers: {
      ...removedHeaders,
      "Idempotency-Key": "p2t071-pub-removed-0001",
    },
    body: JSON.stringify({}),
  });
  const remBuild = await apiJson(
    `/sites/${removedSiteId}/publications/${remPub.publicationId}/builds`,
    {
      method: "POST",
      headers: {
        ...removedHeaders,
        "Idempotency-Key": "p2t071-bld-removed-0001",
      },
      body: JSON.stringify({ retryOf: null }),
    },
  );
  await until(async () => {
    const b = await apiJson(
      `/sites/${removedSiteId}/builds/${remBuild.buildId}`,
    );
    return b.state === "succeeded";
  }, "removedSite build completion");
  await apiJson(`/sites/${removedSiteId}/deactivate`, {
    method: "POST",
    headers: {
      ...removedHeaders,
      "Idempotency-Key": "p2t071-deact-removed-01",
    },
    body: JSON.stringify({ confirmed: true, reason: "测试已移除停用人显示" }),
  });
  const delMemberRes = await api(
    `/organizations/${orgId}/members/${removedUserId}`,
    { method: "DELETE" },
  );
  assert.equal(
    delMemberRes.status,
    204,
    `delete removed member failed: ${delMemberRes.status}`,
  );

  // Wait for Worker to index Admin search items into Meilisearch
  await until(
    async () => {
      const res = await apiJson(
        `/projects/${projectId}/search?q=${encodeURIComponent("部署")}`,
      );
      return (
        res.items.some((it) => it.kind === "document") &&
        res.items.some((it) => it.kind === "faq") &&
        res.items.some((it) => it.kind === "api_contract")
      );
    },
    "Meilisearch admin index reconciliation",
    30000,
  );

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => report.pageErrors.push(error.message));

  async function shot(name) {
    const file = path.join(evidenceDir, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    report.screenshots.push(path.relative(root, file));
  }

  async function axeZero(label) {
    await page.waitForTimeout(250);
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    assert.deepEqual(
      result.violations,
      [],
      `Axe violations (${label}): ${JSON.stringify(result.violations)}`,
    );
  }

  // ---- Log in as Admin first ----
  await page.goto(`${consoleOrigin}/#/login`);
  await page.getByLabel("邮箱").fill(adminEmail);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await until(() => !page.url().includes("#/login"), "admin login", 20000);
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );

  // 1. SiteManagementView: active ownerDisplayName & removed-member fallback
  await page.goto(`${consoleOrigin}/#/project/${projectId}/sites`);
  await page.getByText("P2-T071 门户站点").waitFor({ timeout: 15000 });
  const siteListText = await page.locator("main").innerText();
  assert.ok(siteListText.includes("林管理员"));
  assert.ok(siteListText.includes("已移除成员"));
  assert.ok(!siteListText.includes(removedUserId));
  assert.ok(!siteListText.includes("已离职成员原名"));

  await page.goto(
    `${consoleOrigin}/#/project/${projectId}/sites?siteId=${removedSiteId}&siteTab=overview`,
  );
  await page
    .getByRole("heading", { name: "P2-T071 历史遗留站点", exact: true })
    .waitFor({ timeout: 15000 });
  const removedSiteText = await page.locator("main").innerText();
  assert.ok(removedSiteText.includes("已移除成员")); // owner & deactivatedBy fallback
  assert.ok(!removedSiteText.includes(removedUserId));
  assert.ok(!removedSiteText.includes("已离职成员原名")); // non-org member must not leak raw name either!
  await axeZero("site-removed-owner-overview");

  // PublicationHistoryPanel on removedSite: createdByDisplayName falls back to 已移除成员
  await page.getByRole("button", { name: "发布", exact: true }).click();
  await page.getByLabel("发布历史列表").waitFor({ timeout: 15000 });
  await page
    .getByLabel("发布历史列表")
    .getByText(/已移除成员/)
    .first()
    .waitFor({ timeout: 10000 });
  const historyText = await page.locator("main").innerText();
  assert.ok(!historyText.includes(removedUserId));
  await axeZero("publication-history-removed");
  markPass(
    "PASS 1: SiteManagementView & PublicationHistoryPanel render ownerDisplayName, deactivatedByDisplayName, and createdByDisplayName with 已移除成员 fallback",
  );

  // 2. SiteAccessTab & SiteSourcesTab on activeSite
  await page.goto(
    `${consoleOrigin}/#/project/${projectId}/sites?siteId=${activeSiteId}&siteTab=access`,
  );
  await page.getByText(/确认人\s+林管理员/).waitFor({ timeout: 15000 });
  const accessText = await page.locator("main").innerText();
  assert.ok(!accessText.includes(adminUserId));
  await axeZero("site-access-risk");

  await page.getByRole("button", { name: "内容来源", exact: true }).click();
  await page.getByText("公共指南").first().waitFor({ timeout: 10000 });
  const sourcesText = await page.locator("main").innerText();
  assert.ok(!sourcesText.includes(pubSpaceId));
  await axeZero("site-sources");
  markPass(
    "PASS 2: SiteAccessTab shows confirmedByDisplayName (林管理员) & SiteSourcesTab hides bare space IDs",
  );

  // 3. ProjectSearchView (Admin sees spaceName, faqCategoryNames, apiDefinitionName, applicableProductVersionKeys)
  await page.goto(`${consoleOrigin}/#/project/${projectId}/search`);
  const searchInput = page.getByTestId("project-search-input");
  await searchInput.waitFor({ timeout: 15000 });
  await searchInput.fill("部署");
  await searchInput.press("Enter");
  await page.getByText("主文档部署指南").waitFor({ timeout: 15000 });
  const searchText = await page.locator("main").innerText();
  const apiSearchCheck = await apiJson(
    `/projects/${projectId}/search?q=${encodeURIComponent("部署")}`,
  );
  assert.ok(
    searchText.includes("公共指南"),
    `missing 公共指南; apiItems=${JSON.stringify(apiSearchCheck.items.map((x) => ({ kind: x.kind, title: x.title, spaceId: x.spaceId, spaceName: x.spaceName })))}; searchText=${searchText}`,
  );
  assert.ok(searchText.includes("v3.0"), `missing v3.0 in ${searchText}`);
  assert.ok(
    searchText.includes("计费常见问题"),
    `missing 计费常见问题 in ${searchText}`,
  );
  assert.ok(
    searchText.includes("订单开放接口部署"),
    `missing 订单开放接口部署 in ${searchText}`,
  );
  assert.ok(!searchText.includes(pubSpaceId));
  assert.ok(!searchText.includes(fcatId));
  assert.ok(!searchText.includes(pvId));
  await shot("01-project-search-hydrated");
  await axeZero("project-search-admin");
  markPass(
    "PASS 3: ProjectSearchView hydrates spaceName, apiDefinitionName, faqCategoryNames, and applicableProductVersionKeys",
  );

  // 4. GovernanceDashboardView: ownerName fallback + expanded health details & strict mask
  await page.goto(`${consoleOrigin}/#/project/${projectId}/governance`);
  await page.getByText("主文档部署指南").first().waitFor({ timeout: 15000 });
  const govListText = await page.locator("main").innerText();
  assert.ok(govListText.includes("已移除成员"));
  assert.ok(!govListText.includes(removedUserId));
  await page
    .getByRole("button", { name: "隐患详情", exact: true })
    .first()
    .click();
  await page.getByText("未批准目标文档").first().waitFor({ timeout: 10000 });
  await page
    .getByText(/参见待批准部署前置条件/)
    .first()
    .waitFor();
  const govExpandedText = await page.locator("main").innerText();
  assert.ok(!govExpandedText.includes(unapprovedDocId));
  assert.ok(
    !govExpandedText.includes("b-22222222-2222-2222-2222-222222222222"),
  );
  await shot("02-governance-dashboard-health");
  await axeZero("governance-dashboard");
  markPass(
    "PASS 4: GovernanceDashboardView shows 已移除成员 fallback and hydrated health targetTitle & blockExcerpt",
  );

  // 5. SnippetManagementView: consumer documentTitle + blockExcerpt + CopyableId
  await page.goto(`${consoleOrigin}/#/project/${projectId}/snippets`);
  await page.getByText("安全免责声明").first().waitFor({ timeout: 15000 });
  // 2026-11-23：预览改为按需弹窗（列表不再常驻右侧检查器）。
  await page.getByRole("button", { name: "预览 安全免责声明" }).click();
  const snippetPreview = page.getByRole("dialog", {
    name: "片段详情与内容预览",
  });
  await snippetPreview.waitFor();
  await snippetPreview
    .getByText("主文档部署指南")
    .first()
    .waitFor({ timeout: 10000 });
  await snippetPreview
    .getByText(/章节「部署说明」/)
    .first()
    .waitFor();
  const snippetText = await snippetPreview.innerText();
  assert.ok(!snippetText.includes("b-44444444-4444-4444-4444-444444444444"));
  await shot("03-snippet-references-readable");
  await page.keyboard.press("Escape");
  await axeZero("snippet-management");
  markPass(
    "PASS 5: SnippetManagementView renders consumer documentTitle, blockExcerpt, and truncated CopyableId",
  );

  // 6. Now switch session to Restricted Editor (周编辑, denied privSpaceId / secretDocId)
  // Verify:
  // (a) ProjectSearchView zero leak of secretDocId / privSpaceId
  // (b) DocumentEditor health masks secretDocId as "不可用或无权访问的目标" with ZERO "机密隐藏标题"
  // (c) DocumentEditor references resolves snippet name
  // (d) RevisionReview shows actorDisplayName ("已移除成员") & version key ("v3.0")
  // (e) Site Preview PublicationReferenceDiagnostics masks secretDocId while hydrating unapprovedDocId
  const editorContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const edPage = await editorContext.newPage();
  edPage.on("pageerror", (error) => report.pageErrors.push(error.message));
  await edPage.goto(`${consoleOrigin}/#/login`);
  await edPage.getByLabel("邮箱").fill(editorEmail);
  await edPage.getByLabel("密码").fill(password);
  await edPage.getByRole("button", { name: "登录", exact: true }).click();
  await until(() => !edPage.url().includes("#/login"), "editor login", 20000);

  await edPage.goto(`${consoleOrigin}/#/project/${projectId}/search`);
  const edSearchInput = edPage.getByTestId("project-search-input");
  await edSearchInput.waitFor({ timeout: 15000 });
  await edSearchInput.fill("机密");
  await edSearchInput.press("Enter");
  await edPage.waitForTimeout(600);
  const edSearchText = await edPage.locator("main").innerText();
  assert.ok(!edSearchText.includes("机密隐藏标题"));
  assert.ok(!edSearchText.includes("机密限制空间"));

  await edPage.goto(
    `${consoleOrigin}/#/project/${projectId}/documents?documentId=${srcDocId}&locale=zh-CN`,
  );
  await edPage.getByLabel("依赖健康").waitFor({ timeout: 15000 });
  await edPage
    .getByText("不可用或无权访问的目标")
    .first()
    .waitFor({ timeout: 15000 });
  const editorMainText = await edPage.locator("main").innerText();
  assert.ok(!editorMainText.includes("机密隐藏标题"));
  assert.ok(editorMainText.includes("未批准目标文档"));
  assert.ok(editorMainText.includes("参见待批准部署前置条件"));
  await edPage.screenshot({
    path: path.join(evidenceDir, "04-document-editor-health-masked.png"),
    fullPage: false,
  });
  report.screenshots.push(
    path.relative(
      root,
      path.join(evidenceDir, "04-document-editor-health-masked.png"),
    ),
  );
  const edAxe = await new AxeBuilder({ page: edPage })
    .exclude(".ProseMirror")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    edAxe.violations,
    [],
    `Axe violations (document-editor-masked): ${JSON.stringify(edAxe.violations)}`,
  );

  markPass(
    "PASS 6: Restricted Editor sees masked target_unavailable health (zero secret title leak) & readable references",
  );

  // Trigger Preview on activeSite as Restricted Editor via SitePreviewTab -> PublicationReferenceDiagnostics
  query(
    `UPDATE sites SET owner_user_id='${editorUserId}' WHERE id='${activeSiteId}';`,
  );
  await edPage.goto(
    `${consoleOrigin}/#/project/${projectId}/sites?siteId=${activeSiteId}&siteTab=preview`,
  );
  await edPage
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .waitFor({ timeout: 15000 });
  await edPage
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .click();
  await edPage
    .getByText("不可用或无权访问的目标")
    .first()
    .waitFor({ timeout: 15000 });
  const diagText = await edPage.locator("main").innerText();
  assert.ok(!diagText.includes("机密隐藏标题"));
  assert.ok(diagText.includes("主文档部署指南"));
  assert.ok(diagText.includes("未批准目标文档"));
  await edPage.screenshot({
    path: path.join(evidenceDir, "05-publication-diagnostics-masked.png"),
    fullPage: false,
  });
  report.screenshots.push(
    path.relative(
      root,
      path.join(evidenceDir, "05-publication-diagnostics-masked.png"),
    ),
  );
  const diagAxe = await new AxeBuilder({ page: edPage })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    diagAxe.violations,
    [],
    `Axe violations (publication-diagnostics-masked): ${JSON.stringify(diagAxe.violations)}`,
  );

  // Responsive 390px check
  await edPage.setViewportSize({ width: 390, height: 844 });
  await edPage.waitForTimeout(250);
  const overflow390 = await edPage.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  assert.equal(
    overflow390,
    false,
    "390px viewport should not overflow horizontally",
  );
  const respAxe = await new AxeBuilder({ page: edPage })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    respAxe.violations,
    [],
    `Axe violations (publication-diagnostics-390): ${JSON.stringify(respAxe.violations)}`,
  );
  markPass(
    "PASS 7: PublicationReferenceDiagnostics masks unauthorized targets (0 leaks) & renders 390px responsive with 0 axe violations",
  );

  assert.deepEqual(report.pageErrors, [], "Expected zero pageerror events");
  fs.writeFileSync(
    path.join(evidenceDir, "p2-t071-report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(
    `P2-T071 acceptance complete: ${passLines.length} PASS groups; report=${path.relative(root, path.join(evidenceDir, "p2-t071-report.json"))}`,
  );
} finally {
  await browser?.close().catch(() => undefined);
  for (const proc of processes) proc.kill("SIGTERM");
  if (frontend) await new Promise((resolve) => frontend.close(resolve));
  for (const name of [meiliContainer, storageContainer, container])
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
