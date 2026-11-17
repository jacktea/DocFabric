// @ts-nocheck
// P2-T062: acceptance harness for the migrated API definition & contract UI.
//
// Disposable PostgreSQL + RustFS + Meilisearch + Core with the real console
// dist in Chromium. All API definition management journeys run through the
// migrated @docfabric/ui / components/patterns UI against real Core HTTP:
//  1. Empty state → UI create dialog (409 duplicate slug preserved, Esc focus).
//  2. Import dialog: valid (3.1), warning (3.0 non-blocking), blocked
//     (swagger 2.0 → no revision written) and invalid-but-normalizable
//     (retained, unusable for publication) documents.
//  3. Exact DefinitionRevision contract reading: revision switch changes the
//     visible operations, deprecated flags, security:[] semantics, 3.1
//     nullable pills, schema cycle folding and ref navigation.
//  4. Settings: ETag conditional save, background 412 conflict with input
//     preserved, archive (ConfirmAction) and delete-only-when-no-revisions.
//  5. Permissions: real viewer login (read-only surface, no write controls,
//     masked 404 without existence leak) and cross-org masked 404.
//  6. U02/U03/U05/U06: async loading/error/retry with route injection, axe
//     scans on representative states, pine/midnight theme pairing and
//     1440/390 responsive overflow checks.
//  7. U08: revision immutability (sha256 stable) and zero publication-table
//     writes from imports/archives.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID, createHash } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd(),
  container = `docfabric-p2t062-${process.pid}`,
  storageContainer = `${container}-storage`,
  meiliContainer = `${container}-meili`;
const database = "api_definition_test";
const projectId = "project-airplm";
const projectIdB = "project-standalone";
const adminEmail = "admin@example.com";
const viewerEmail = "viewer@example.com";
const outsiderEmail = "outsider@example.com";
const password = "DocFabric-ApiDef-2026";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t062-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_P2T062_EVIDENCE_DIR ?? "logs/P2-T062/acceptance",
);
const consoleDist =
  process.env.DOCFABRIC_P2T062_CONSOLE_DIST ?? "apps/admin-web/dist";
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

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

// ---- Seeded OpenAPI documents (deterministic, no network fetches) ----
// Rev 1: valid OpenAPI 3.1 with security schemes, an explicit anonymous
// operation (security: []), a deprecated operation, a 3.1 [string,null]
// property and a User↔Profile reference cycle.
const DOCUMENT_V1 = `openapi: 3.1.0
info:
  title: Federated Platform API
  version: 1.4.0
  description: 平台联合登录与用户只读接口。
servers:
  - url: https://api.federated.example.com/v1
tags:
  - name: health
  - name: users
security:
  - bearerAuth: []
  - oauth2:
      - users.read
paths:
  /v1/health:
    get:
      operationId: getHealth
      tags:
        - health
      summary: 健康探针
      security: []
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  status:
                    type: string
  /v1/users:
    get:
      operationId: listUsers
      tags:
        - users
      summary: 列出用户
      parameters:
        - name: page
          in: query
          required: false
          schema:
            type: integer
        - name: email
          in: query
          required: false
          schema:
            type: string
            format: email
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: "#/components/schemas/User"
    post:
      operationId: createUser
      tags:
        - users
      summary: 创建用户
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/NewUser"
      responses:
        "201":
          description: Created
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/User"
  /v1/users/{id}:
    get:
      operationId: getUser
      tags:
        - users
      summary: 读取用户
      deprecated: true
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/User"
  /v1/bulk-users/{id}:
    delete:
      operationId: deleteBulkUser
      tags:
        - users
      summary: 批量删除用户
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
      responses:
        "204":
          description: Deleted
  /v1/legacy-users/{id}:
    get:
      operationId: getLegacyUser
      tags:
        - users
      summary: 旧版读取用户
      deprecated: true
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/User"
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      bearerFormat: JWT
    oauth2:
      type: oauth2
      description: OAuth2 授权码
      flows:
        authorizationCode:
          authorizationUrl: https://auth.example.com/authorize
          tokenUrl: https://auth.example.com/token
          scopes:
            users.read: 读取用户
            users.write: 写入用户
  schemas:
    User:
      type: object
      properties:
        id:
          type:
            - string
            - "null"
        email:
          type: string
          format: email
        profile:
          $ref: "#/components/schemas/Profile"
    Profile:
      type: object
      properties:
        displayName:
          type: string
        avatar:
          type:
            - string
            - "null"
        friend:
          $ref: "#/components/schemas/User"
        friends:
          type: array
          items:
            $ref: "#/components/schemas/User"
    NewUser:
      type: object
      required:
        - email
      properties:
        email:
          type: string
          format: email
        profile:
          $ref: "#/components/schemas/Profile"
`;

// Rev 2: warning state — removes DELETE /v1/bulk-users/{id} (prototype
// correction keeps the legacy path deprecated instead), adds /v2/reports and
// leaves one operation without operationId (non-blocking warning).
const DOCUMENT_V2 = `openapi: 3.1.0
info:
  title: Federated Platform API
  version: 1.5.0
tags:
  - name: health
  - name: users
  - name: reports
security:
  - bearerAuth: []
paths:
  /v1/health:
    get:
      operationId: getHealth
      tags:
        - health
      summary: 健康探针
      security: []
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  status:
                    type: string
  /v1/users:
    get:
      operationId: listUsers
      tags:
        - users
      summary: 列出用户
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: "#/components/schemas/User"
  /v1/legacy-users/{id}:
    get:
      operationId: getLegacyUser
      tags:
        - users
      summary: 旧版读取用户
      deprecated: true
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
      responses:
        "200":
          description: OK
  /v2/reports:
    get:
      tags:
        - reports
      summary: 导出报表
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      bearerFormat: JWT
  schemas:
    User:
      type: object
      properties:
        email:
          type: string
          format: email
`;

// Blocked: OpenAPI 2.0 (swagger) — parse-level blocking, no revision written.
const DOCUMENT_BLOCKED = `swagger: "2.0"
info:
  title: Legacy Gateway API
  version: 9.9.9
paths:
  /legacy:
    get:
      responses:
        "200":
          description: OK
`;

// Invalid but normalizable — operation without responses (non-blocking
// error); imports and is retained as an invalid revision.
const DOCUMENT_INVALID = `openapi: 3.1.0
info:
  title: Reporting Legacy API
  version: 0.9.0
paths:
  /v0/ingest:
    post:
      operationId: ingestReport
      tags:
        - reports
      summary: 上报数据
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
`;

/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
/** @type {import("playwright").Browser | undefined} */
let browser;
/** @type {import("node:http").Server | undefined} */
let frontend;
const passLines = [];
/** @param {string} line */
function markPass(line) {
  passLines.push(line);
  console.log(line);
}
/** @param {string} bin @param {string[]} args @param {object} [options] */
function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}
/** @type {(...args: string[]) => string} */
const docker = (...args) => command("docker", args);
/** @param {...string} args */
function dockerOk(...args) {
  return spawnSync("docker", args, { stdio: "ignore" }).status === 0;
}
/** @param {string} sql */
const query = (sql) =>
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
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: sql },
  );
/** @param {() => Promise<boolean>} probe @param {string} label @param {number} [ms] */
async function until(probe, label, ms = 20000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      if (await probe()) return;
    } catch {
      // not ready
    }
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

try {
  console.log(
    `P2-T062 acceptance: cwd=${root}; container=${container}; dist=${consoleDist}`,
  );

  // ---- 1. Build binaries, start disposable infrastructure ----
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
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
  await until(
    () =>
      Promise.resolve(
        dockerOk(
          "exec",
          container,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ),
      ),
    "PostgreSQL readiness",
    30000,
  );
  const pgPort = docker("port", container, "5432/tcp").split(":").at(-1);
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
  const meiliKey = `p2t062-${randomUUID()}`;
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
    async () => {
      try {
        return (await fetch(`${meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    },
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
    DOCFABRIC_S3_BUCKET: "api-definition-test",
    DOCFABRIC_S3_PREFIX: "api-definition-test/",
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  };
  const admin = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "p2t062-admin",
        "--organization-id",
        "apidef-org",
        "--display-name",
        "API 管理员",
        "--organization-name",
        "Federated Org",
        "--email",
        adminEmail,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  // Viewer: same organization, project-scoped read-only membership.
  command(
    "go",
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "p2t062-viewer",
      "--organization-id",
      "apidef-org",
      "--display-name",
      "只读成员",
      "--organization-name",
      "Federated Org",
      "--email",
      viewerEmail,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: dbEnv },
  );
  query(
    `UPDATE organization_memberships SET role='viewer' WHERE user_id='p2t062-viewer';`,
  );
  // Outsider: separate organization with its own standalone project.
  const outsider = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "p2t062-outsider",
        "--organization-id",
        "other-org",
        "--display-name",
        "外部管理员",
        "--organization-name",
        "Other Org",
        "--email",
        outsiderEmail,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  query(
    `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','apidef-org','AirPLM','zh-CN','v1');
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectIdB}','other-org','Standalone','zh-CN','v1');
     INSERT INTO project_memberships VALUES('${projectId}','p2t062-admin','administrator');
     INSERT INTO project_memberships VALUES('${projectId}','p2t062-viewer','viewer');
     INSERT INTO project_memberships VALUES('${projectIdB}','p2t062-outsider','administrator');
     UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}','${viewerEmail}','${outsiderEmail}');`,
  );
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const frontendPort = reserve.address().port;
  await new Promise((resolve) => reserve.close(resolve));
  const consoleOrigin = `http://127.0.0.1:${frontendPort}`;
  const coreReserve = http.createServer();
  coreReserve.listen(0, "127.0.0.1");
  await once(coreReserve, "listening");
  const corePort = coreReserve.address().port;
  await new Promise((resolve) => coreReserve.close(resolve));
  const coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_CONSOLE_ORIGINS: consoleOrigin,
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(server);
  let serverError = "";
  server.stderr.on("data", (chunk) => (serverError += chunk));
  await until(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    "Core readiness: " + serverError,
    30000,
  );
  console.log(`Stack ready: migrations=${migrations.length}; core=${coreBase}`);

  // ---- 2. Seed definitions over real Core HTTP (imports stay in the UI) ----
  const bearer = {
    Authorization: `Bearer ${admin.bearerToken}`,
    "Content-Type": "application/json",
  };
  /** @param {string} pathname @param {any} [body] @param {string} [method] @param {Record<string,string>} [extraHeaders] */
  async function call(pathname, body, method = "POST", extraHeaders = {}) {
    const response = await fetch(coreBase + pathname, {
      method,
      headers: { ...bearer, "Idempotency-Key": randomUUID(), ...extraHeaders },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    assert.ok(
      response.status === 200 || response.status === 201,
      `${pathname}: ${response.status} ${text}`,
    );
    return text ? JSON.parse(text) : undefined;
  }
  // ---- 3. Same-origin console: static dist + /api proxy ----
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
        /** @type {Record<string, string | string[]>} */
        const responseHeaders = {};
        upstream.headers.forEach((value, key) => {
          if (key === "set-cookie" || key === "content-encoding") return;
          responseHeaders[key] = value;
        });
        const cookies = upstream.headers.getSetCookie?.() ?? [];
        if (cookies.length) responseHeaders["set-cookie"] = cookies;
        res.writeHead(upstream.status, /** @type {any} */ (responseHeaders));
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
          ? "application/javascript"
          : extension === ".css"
            ? "text/css"
            : extension === ".woff2"
              ? "font/woff2"
              : extension === ".svg"
                ? "image/svg+xml"
                : "text/html",
      );
      res.end(fs.readFileSync(file));
    } catch (error) {
      res.writeHead(500);
      res.end("local proxy failure");
      console.error(error instanceof Error ? error.message : String(error));
    }
  });
  frontend.listen(frontendPort, "127.0.0.1");
  await once(frontend, "listening");

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  console.log(`Chromium ${browser.version()}, viewport 1440x1000`);

  /** @param {string} email */
  async function loginAs(browserPage, email) {
    await browserPage.goto(`${consoleOrigin}/#/login`);
    await browserPage.getByLabel("邮箱").fill(email);
    await browserPage.getByLabel("密码").fill(password);
    await browserPage
      .getByRole("button", { name: "登录", exact: true })
      .click();
    await until(
      () => Promise.resolve(!browserPage.url().includes("#/login")),
      `password login ${email}`,
      20000,
    );
  }
  await loginAs(page, adminEmail);
  markPass("PASS: real password login through the console UI");

  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );
  await page.reload();

  /** @param {string} label @param {string} [scope] */
  async function axeZero(label, scope) {
    await page.waitForTimeout(400);
    let builder = new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
    ]);
    if (scope) builder = builder.include(scope);
    const result = await builder.analyze();
    assert.deepEqual(
      result.violations,
      [],
      `Axe violations (${label}): ${JSON.stringify(result.violations)}`,
    );
  }

  const listUrl = `${consoleOrigin}/#/project/airplm/api`;
  // Both the page header and the empty state expose the same CTA; the header
  // one is the canonical opener used throughout the journeys.
  const createButton = page
    .locator("header")
    .getByRole("button", { name: "新建 API 定义" });
  const detailUrl = (apiDefinitionId, extra = "") =>
    `${consoleOrigin}/#/project/airplm/api?apiDefinitionId=${apiDefinitionId}${extra}`;

  // ---- S02: empty state before any definition exists ----
  await page.goto(listUrl);
  await page.getByText("还没有 API 定义").waitFor();
  markPass("PASS: empty state guides administrators to create a definition");

  // ---- S03: create dialog appends the definition and deep-links to it ----
  await createButton.click();
  const createDialog = page.getByRole("dialog", { name: "新建 API 定义" });
  await createDialog.waitFor();
  await axeZero("create dialog", '[role="dialog"]');
  await createDialog.getByLabel("名称").fill("Navigation Users API");
  await createDialog
    .getByLabel("内部标识（slug，创建后不可改）")
    .fill("navigation-users");
  const createPost = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api-definitions") &&
      response.request().method() === "POST" &&
      response.status() === 201,
  );
  await createDialog.getByRole("button", { name: "创建" }).click();
  const definitionB = await (await createPost).json();
  await page.getByRole("heading", { name: "Navigation Users API" }).waitFor();
  assert.equal(definitionB.slug, "navigation-users");
  markPass("PASS: create dialog opens the exact new definition detail");

  // ---- S04: server-side list, loaded-only counts and filters ----
  const seedDefinitionA = await call(`/projects/${projectId}/api-definitions`, {
    name: "Federated Platform API",
    slug: "federated-platform",
    description: "平台联合登录与用户只读接口。",
    applicableProductVersionIds: [],
  });
  const revisionA1 = await call(
    `/api-definitions/${seedDefinitionA.apiDefinitionId}/revisions`,
    { document: DOCUMENT_V1 },
  );
  assert.equal(revisionA1.validation.state, "valid");
  assert.equal(revisionA1.revision, 1);
  const definitionA = seedDefinitionA;

  const listRequest = page.waitForResponse(
    (response) =>
      response.url().includes("/api-definitions?") &&
      response.request().method() === "GET",
  );
  await page.goto(listUrl);
  const listResponse = await listRequest;
  assert.ok(
    listResponse.url().includes("lifecycle=all"),
    "list requests use the server lifecycle cursor",
  );
  await page.getByText("已载入 2 条").waitFor();
  await axeZero("api definition list pine/1440");
  markPass(
    "PASS: list renders loaded-only counts with server lifecycle cursor",
  );

  await page.getByRole("button", { name: /^有效 1$/ }).click();
  await page.getByText("已载入范围").waitFor();
  const rows = page
    .getByRole("region", { name: "API 定义表格" })
    .getByRole("row");
  await rows.first().waitFor();
  assert.equal(
    await rows.count(),
    2,
    "valid filter keeps header + definition A",
  );
  assert.match(await rows.nth(1).innerText(), /Federated Platform API/);
  await page.getByRole("button", { name: "清除筛选" }).click();
  await page.getByRole("button", { name: /^有效 1$/ }).waitFor();
  markPass("PASS: validation filter narrows rows and clear restores all");

  await page.getByLabel("搜索 API 定义").fill("navigation");
  await rows.nth(1).waitFor();
  assert.match(await rows.nth(1).innerText(), /Navigation Users API/);
  await page.getByRole("button", { name: "清除筛选" }).click();
  markPass("PASS: search narrows to the matching definition");

  // Duplicate slug 409 keeps the dialog open with input preserved (U04),
  // then Esc closes it and restores opener focus (U05).
  await createButton.click();
  const duplicateDialog = page.getByRole("dialog", { name: "新建 API 定义" });
  await duplicateDialog.waitFor();
  await duplicateDialog.getByLabel("名称").fill("Duplicate Probe");
  await duplicateDialog
    .getByLabel("内部标识（slug，创建后不可改）")
    .fill("federated-platform");
  const duplicatePost = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api-definitions") &&
      response.request().method() === "POST",
  );
  await duplicateDialog.getByRole("button", { name: "创建" }).click();
  assert.equal((await duplicatePost).status(), 409, "duplicate slug rejected");
  await duplicateDialog.getByRole("alert").first().waitFor();
  assert.equal(
    await duplicateDialog.getByLabel("名称").inputValue(),
    "Duplicate Probe",
    "409 keeps the dialog input",
  );
  markPass(
    "PASS: duplicate slug 409 keeps the create dialog with input preserved",
  );
  await page.keyboard.press("Escape");
  await duplicateDialog.waitFor({ state: "hidden" });
  assert.equal(
    await page
      .getByRole("button", { name: "新建 API 定义" })
      .evaluate((node) => node === document.activeElement),
    true,
    "Esc returns focus to the create button",
  );
  markPass("PASS: Esc closes the create dialog and restores opener focus");

  // ---- S05: import a valid OpenAPI 3.1 document through the dialog ----
  await page
    .getByRole("button", { name: /更多操作：Navigation Users API/ })
    .click();
  await page.getByRole("menuitem", { name: "打开详情" }).click();
  await page.getByRole("heading", { name: "Navigation Users API" }).waitFor();
  await page.getByRole("button", { name: "导入首个修订" }).click();
  const importDialog = page.getByRole("dialog", {
    name: "导入 API 定义新修订",
  });
  await importDialog.waitFor();
  await axeZero("import dialog (empty)", '[role="dialog"]');
  await importDialog.getByRole("button", { name: "粘贴内容" }).click();
  await importDialog.getByLabel("OpenAPI 文档内容").fill(DOCUMENT_V1);
  await importDialog.getByRole("button", { name: "预解析并验证" }).click();
  await importDialog.getByText("语法验证").waitFor();
  await importDialog.getByText("有效").first().waitFor();
  await importDialog.getByText("0 错误 · 0 告警").waitFor();
  await importDialog.getByText("定义修订 #1", { exact: true }).waitFor();
  await axeZero("import dialog with preflight", '[role="dialog"]');
  await importDialog.getByRole("button", { name: /导入为新修订 #1/ }).click();
  await page.getByText(/已创建定义修订 #1（有效）/).waitFor();
  markPass("PASS: valid import appends immutable revision #1 with feedback");

  // ---- S06: warning document imports as a warning revision ----
  await page.getByRole("button", { name: "修订记录" }).click();
  await page.getByText("修订 #1 详情").waitFor();
  assert.match(
    await page.getByRole("region", { name: "契约修订历史" }).innerText(),
    /共 1 次导入/,
  );
  await page.getByRole("button", { name: "+ 导入新修订" }).click();
  await importDialog.waitFor();
  await importDialog.getByRole("button", { name: "粘贴内容" }).click();
  await importDialog.getByLabel("OpenAPI 文档内容").fill(DOCUMENT_V2);
  await importDialog.getByRole("button", { name: "预解析并验证" }).click();
  await importDialog.getByText("告警").first().waitFor();
  await importDialog.getByText("定义修订 #2", { exact: true }).waitFor();
  await importDialog.getByRole("button", { name: /导入为新修订 #2/ }).click();
  await page.getByText(/已创建定义修订 #2（告警）/).waitFor();
  await page.getByText("修订 #2 详情").waitFor();
  await page.getByText("非阻塞无效修订", { exact: false }).waitFor({
    state: "hidden",
  });
  markPass("PASS: warning import appends revision #2 without blocking");

  // Revision list + stored-summary diff + raw document disclosure.
  const history = page.getByRole("region", { name: "契约修订历史" });
  assert.match(await history.innerText(), /#1/);
  assert.match(await history.innerText(), /#2/);
  // Latest revision (#2) is selected by default; its stored-summary diff
  // compares against revision #1 without re-parsing documents.
  await page.getByText("契约差异比对").waitFor();
  const diffRegion = page.getByRole("region", { name: "契约差异比对" });
  assert.match(await diffRegion.innerText(), /API 版本\s*1\.4\.0 → 1\.5\.0/);
  assert.match(await diffRegion.innerText(), /规模差异/);
  assert.doesNotMatch(await diffRegion.innerText(), /已停止差异计算/);
  // Selecting the earliest revision clears the baseline instead of faking one.
  await history.getByRole("button", { name: /#1/ }).first().click();
  await page.getByText("修订 #1 详情").waitFor();
  assert.match(
    await diffRegion.innerText(),
    /这是最早的修订，没有前序基线可比较。/,
  );
  await history.getByRole("button", { name: /#2/ }).first().click();
  await page.getByText("修订 #2 详情").waitFor();
  await page.getByText(/查看原始文档（/).click();
  assert.match(await page.locator("pre").innerText(), /openapi: 3\.1\.0/);
  await axeZero("revisions tab with diff", "main");
  markPass(
    "PASS: revision history selects exact revisions with stored-summary diff",
  );

  // ---- S07: blocked document writes nothing ----
  const revisionsBefore = Number(
    query(
      `SELECT count(*) FROM api_definition_revisions WHERE api_definition_id='${definitionB.apiDefinitionId}'`,
    ),
  );
  await page.getByRole("button", { name: "+ 导入新修订" }).click();
  await importDialog.waitFor();
  await importDialog.getByRole("button", { name: "粘贴内容" }).click();
  await importDialog.getByLabel("OpenAPI 文档内容").fill(DOCUMENT_BLOCKED);
  await importDialog.getByRole("button", { name: "预解析并验证" }).click();
  await importDialog.getByText(/项阻塞错误，不能生成可用快照/).waitFor();
  const importButton = importDialog.getByRole("button", {
    name: /导入为新修订/,
  });
  assert.equal(
    await importButton.isDisabled(),
    true,
    "blocked import disabled",
  );
  await importDialog.getByRole("button", { name: "取消" }).click();
  await importDialog.waitFor({ state: "hidden" });
  const revisionsAfter = Number(
    query(
      `SELECT count(*) FROM api_definition_revisions WHERE api_definition_id='${definitionB.apiDefinitionId}'`,
    ),
  );
  assert.equal(revisionsAfter, revisionsBefore, "cancel writes no revision");
  markPass("PASS: blocked preflight disables import and cancel writes nothing");

  // ---- S08: exact-revision contract reading ----
  await page.getByRole("button", { name: "接口", exact: true }).click();
  await page.getByText("只读契约快照 · OpenAPI 3.1.0").waitFor();
  const operationsPane = page.getByLabel("只读契约阅读");
  // Rev 2 selected by default (latest): bulk DELETE removed, legacy stays.
  assert.match(await operationsPane.innerText(), /\/v1\/legacy-users\/\{id\}/);
  assert.match(await operationsPane.innerText(), /已弃用/);
  assert.doesNotMatch(
    await operationsPane.innerText(),
    /\/v1\/bulk-users\/\{id\}/,
  );
  assert.match(await operationsPane.innerText(), /\/v2\/reports/);
  markPass("PASS: latest revision contract excludes the removed bulk DELETE");

  // Switch to revision #1: exact DefinitionRevision read brings it back.
  const revisionTrigger = page.getByRole("combobox", {
    name: "当前选定修订",
  });
  await revisionTrigger.click();
  await page.waitForTimeout(400);
  await page.getByRole("option", { name: /定义修订 #1 · 1\.4\.0/ }).click();
  // Radix commits the selection asynchronously; if the reader re-rendered
  // during the commit, click the option once more with the menu reopened.
  await until(
    async () =>
      (await revisionTrigger.innerText({ timeout: 2000 })).includes("#1"),
    "revision switch commits",
    4000,
  ).catch(async () => {
    await revisionTrigger.click();
    await page.waitForTimeout(400);
    await page.getByRole("option", { name: /定义修订 #1 · 1\.4\.0/ }).click();
    await until(
      async () =>
        (await revisionTrigger.innerText({ timeout: 2000 })).includes("#1"),
      "revision switch commits (retry)",
      4000,
    );
  });
  await operationsPane.getByText("/v1/bulk-users/{id}").first().waitFor();
  assert.doesNotMatch(await operationsPane.innerText(), /\/v2\/reports/);
  markPass(
    "PASS: revision switch #1→#2 changes the exact frozen contract content",
  );

  // Security semantics on rev #1: explicit anonymous operation + root OR.
  await operationsPane
    .getByRole("button", { name: /GET \/v1\/health/ })
    .click();
  await operationsPane
    .getByText("操作显式关闭鉴权（security: []）。")
    .waitFor();
  assert.match(
    await operationsPane.innerText(),
    /来源：操作显式声明（覆盖 root）。/,
  );
  await operationsPane
    .getByRole("button", { name: /GET \/v1\/users 列出用户/ })
    .click();
  await operationsPane.getByText("继承根级：").waitFor();
  assert.match(await operationsPane.innerText(), /bearerAuth 或/);
  assert.match(await operationsPane.innerText(), /oauth2/);
  markPass("PASS: operation security explains explicit anonymous and root OR");

  // Security tab on rev #1: schemes, flows table, root OR groups and rules.
  await page.getByRole("button", { name: "安全方案" }).click();
  const securityPane = page.getByLabel("只读契约阅读");
  await securityPane.getByText("bearerAuth").first().waitFor();
  // OAuth2 scheme carries the authorization-code flow table.
  await securityPane.getByRole("button", { name: /oauth2/ }).click();
  await securityPane.getByText("authorizationCode").waitFor();
  assert.match(await securityPane.innerText(), /root security（OR 组合）/);
  assert.match(await securityPane.innerText(), /第 2 组（AND）/);
  assert.match(await securityPane.innerText(), /安全组合逻辑规范/);
  assert.match(await securityPane.innerText(), /不提供 Try It、密钥输入/);
  await axeZero("security tab (rev #1)", "main");
  markPass("PASS: security tab renders schemes, flows and OR semantics");

  // Schemas: 3.1 nullable pill, cycle folding, ref navigation (rev #1).
  await page.getByRole("button", { name: "数据模型" }).click();
  const modelsPane = page.getByLabel("只读契约阅读");
  await modelsPane.getByText("User", { exact: true }).waitFor();
  await modelsPane
    .getByRole("button", { name: "Profile", exact: true })
    .click();
  await modelsPane.getByText("循环引用已折叠").first().waitFor();
  assert.match(await modelsPane.innerText(), /null/);
  await axeZero("schemas tab", "main");
  markPass("PASS: schema tab folds reference cycles and renders null pills");

  // ---- S09: operations search no-results recovery ----
  await page.getByRole("button", { name: "接口", exact: true }).click();
  await operationsPane.getByLabel("搜索接口").fill("nonexistent-endpoint");
  await operationsPane.getByText("没有匹配的接口").waitFor();
  await operationsPane.getByRole("button", { name: "清除筛选条件" }).click();
  await operationsPane
    .getByRole("button", { name: /GET \/v1\/users 列出用户/ })
    .waitFor();
  markPass("PASS: operations search no-results recovers via clear filters");

  // ---- S10: invalid-but-normalizable import is retained, unusable ----
  await page.goto(listUrl);
  await page.getByText("已载入 2 条").waitFor();
  await createButton.click();
  const secondCreate = page.getByRole("dialog", { name: "新建 API 定义" });
  await secondCreate.getByLabel("名称").fill("Reporting Legacy API");
  await secondCreate
    .getByLabel("内部标识（slug，创建后不可改）")
    .fill("reporting-legacy");
  await secondCreate.getByRole("button", { name: "创建" }).click();
  await page.getByRole("heading", { name: "Reporting Legacy API" }).waitFor();
  const definitionD = (page.url().match(/apiDefinitionId=([^&]+)/) ?? [])[1];
  assert.ok(definitionD, "created definition deep-links into the detail view");
  await page.getByRole("button", { name: "导入首个修订" }).click();
  await importDialog.waitFor();
  await importDialog.getByRole("button", { name: "粘贴内容" }).click();
  await importDialog.getByLabel("OpenAPI 文档内容").fill(DOCUMENT_INVALID);
  await importDialog.getByRole("button", { name: "预解析并验证" }).click();
  await importDialog.getByText("无效").first().waitFor();
  await importDialog
    .getByText(/但会保留为不可用于发布的 invalid 历史修订/)
    .waitFor();
  await importDialog.getByRole("button", { name: /导入为新修订 #1/ }).click();
  await page.getByText(/已创建定义修订 #1（无效）/).waitFor();
  await page.getByRole("button", { name: "修订记录" }).click();
  await page
    .getByText("非阻塞无效修订：保留为历史凭证，不可用于发布。")
    .waitFor();
  const invalidState = query(
    `SELECT validation->>'state' FROM api_definition_revisions WHERE api_definition_id='${definitionD}' AND revision_no=1`,
  );
  assert.equal(invalidState, "invalid", "invalid revision retained in history");
  markPass("PASS: invalid revision imports, is retained and marked unusable");

  // ---- S11: settings conditional save + 412 conflict keeps input ----
  await page.goto(detailUrl(definitionB.apiDefinitionId, "&apiTab=settings"));
  await page.getByRole("heading", { name: "基本设置" }).waitFor();
  const descriptionInput = page.getByLabel("描述");
  await descriptionInput.fill("导航与用户接口（已由设置页更新）。");
  await page.getByRole("button", { name: "保存设置" }).click();
  await page.getByText("定义已保存。").waitFor();
  markPass("PASS: settings save succeeds with strong ETag");

  // Background write bumps the ETag; UI save must 412 and keep the input.
  const look = await fetch(
    `${coreBase}/api-definitions/${definitionB.apiDefinitionId}`,
    { headers: { Authorization: `Bearer ${admin.bearerToken}` } },
  );
  assert.equal(look.status, 200, "definition GET for etag");
  const currentEtag = look.headers.get("etag");
  assert.ok(currentEtag && currentEtag.startsWith('"'), "quoted etag header");
  await call(
    `/api-definitions/${definitionB.apiDefinitionId}`,
    { description: "外部并发更新。" },
    "PATCH",
    { "If-Match": currentEtag },
  );
  await descriptionInput.fill("导航与用户接口（并发冲突保留输入）。");
  await page.getByRole("button", { name: "保存设置" }).click();
  await page.getByText("定义已在其他地方更新，保存被拒绝。").waitFor();
  assert.equal(
    await descriptionInput.inputValue(),
    "导航与用户接口（并发冲突保留输入）。",
    "412 keeps the edited input",
  );
  await axeZero("settings tab with conflict alert", "main");
  markPass("PASS: 412 conflict surfaces reload hint and preserves input");

  // ---- S12: archive freezes editing and importing ----
  await page.getByRole("button", { name: "归档定义" }).click();
  const archiveDialog = page.getByRole("alertdialog", {
    name: "归档 API 定义",
  });
  await archiveDialog.waitFor();
  await archiveDialog.getByRole("button", { name: "确认归档" }).click();
  await page.getByText("API 定义已归档；既有修订保留，操作不可逆。").waitFor();
  await page.getByText("该 API 定义已归档：不可编辑或导入新修订。").waitFor();
  assert.equal(
    await page.getByRole("button", { name: "导入新修订" }).count(),
    0,
    "archived definition hides the import action",
  );
  assert.match(await page.innerText("main"), /已归档/);
  markPass("PASS: archive freezes editing and importing with live feedback");

  // ---- S13: delete-only-when-no-revisions ----
  await page.goto(listUrl);
  await page.getByText("已载入 3 条").waitFor();
  // Blocked delete: definition B has revisions.
  await page
    .getByRole("button", { name: /更多操作：Navigation Users API/ })
    .click();
  const blockedDelete = page.getByRole("menuitem", { name: "删除空定义" });
  await blockedDelete.waitFor();
  assert.equal(await blockedDelete.isDisabled(), true);
  await page.keyboard.press("Escape");
  // Empty definition deletion: create then delete through the menu.
  await createButton.click();
  const thirdCreate = page.getByRole("dialog", { name: "新建 API 定义" });
  await thirdCreate.getByLabel("名称").fill("Disposable Empty API");
  await thirdCreate
    .getByLabel("内部标识（slug，创建后不可改）")
    .fill("disposable-empty");
  await thirdCreate.getByRole("button", { name: "创建" }).click();
  await page.getByRole("heading", { name: "Disposable Empty API" }).waitFor();
  const definitionC = (page.url().match(/apiDefinitionId=([^&]+)/) ?? [])[1];
  await page.goto(listUrl);
  await page.getByText("已载入 4 条").waitFor();
  await page
    .getByRole("button", { name: /更多操作：Disposable Empty API/ })
    .click();
  await page.getByRole("menuitem", { name: "删除空定义" }).click();
  const deleteDialog = page.getByRole("alertdialog", {
    name: "删除 API 定义",
  });
  await deleteDialog.waitFor();
  await deleteDialog.getByRole("button", { name: "确认删除" }).click();
  await page.getByText("已载入 3 条").waitFor();
  assert.equal(
    Number(
      query(`SELECT count(*) FROM api_definitions WHERE id='${definitionC}'`),
    ),
    0,
    "empty definition physically deleted",
  );
  markPass("PASS: delete menu blocked with revisions and works when empty");

  // ---- S14: viewer role reads, cannot write; masked 404 ----
  const viewerContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const viewerPage = await viewerContext.newPage();
  viewerPage.on("pageerror", (error) =>
    pageErrors.push(`viewer: ${error.message}`),
  );
  await loginAs(viewerPage, viewerEmail);
  await viewerPage.goto(listUrl);
  await viewerPage.getByText("已载入 3 条").waitFor();
  assert.equal(
    await viewerPage.getByRole("button", { name: "新建 API 定义" }).count(),
    0,
    "viewer has no create action",
  );
  assert.match(
    await viewerPage.innerText("main"),
    /当前角色为 viewer，只能查看 API 定义与修订。/,
  );
  await viewerPage.goto(detailUrl(definitionD));
  await viewerPage
    .getByRole("heading", { name: "Reporting Legacy API" })
    .waitFor();
  assert.match(
    await viewerPage.innerText("main"),
    /当前角色为 viewer，只能查看 API 定义、修订与验证结果。/,
  );
  assert.equal(
    await viewerPage.getByRole("button", { name: "导入新修订" }).count(),
    0,
    "viewer has no import action",
  );
  await viewerPage.getByRole("button", { name: "接口", exact: true }).click();
  await viewerPage.getByText("只读契约快照 · OpenAPI 3.1.0").waitFor();
  markPass(
    "PASS: viewer reads definitions and contracts without write actions",
  );

  // Masked 404: nonexistent id leaks nothing but the safe error copy.
  await viewerPage.goto(detailUrl("api-nonexistent-masked"));
  await viewerPage.getByText("API 定义加载失败").waitFor();
  const maskedText = await viewerPage.innerText("body");
  assert.doesNotMatch(
    maskedText,
    /Navigation Users API|Federated Platform API/,
  );
  markPass("PASS: masked 404 shows safe error copy without existence leak");

  // ---- S15: cross-org definition id is masked as well ----
  const outsiderContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const outsiderPage = await outsiderContext.newPage();
  outsiderPage.on("pageerror", (error) =>
    pageErrors.push(`outsider: ${error.message}`),
  );
  await loginAs(outsiderPage, outsiderEmail);
  await outsiderPage.goto(`${consoleOrigin}/#/project/standalone/api`);
  await outsiderPage.getByText("还没有 API 定义").waitFor();
  const directStatus = await fetch(
    `${coreBase}/api-definitions/${definitionA.apiDefinitionId}`,
    { headers: { Authorization: `Bearer ${outsider.bearerToken}` } },
  );
  assert.equal(directStatus.status, 404, "cross-org definition reads are 404");
  // The outsider navigates inside their own project with the foreign id.
  await outsiderPage.goto(
    `${consoleOrigin}/#/project/standalone/api?apiDefinitionId=${definitionA.apiDefinitionId}`,
  );
  await outsiderPage.getByText("API 定义加载失败").waitFor();
  const outsiderText = await outsiderPage.innerText("body");
  assert.doesNotMatch(outsiderText, /Federated Platform API/);
  markPass("PASS: cross-org definition access is 404-masked end to end");

  // ---- S16: loading / error / retry with route injection (U03) ----
  await page.goto(listUrl);
  await page.getByText("已载入 3 条").waitFor();
  let stallContracts = true;
  await page.route(/\/contract$/, async (route) => {
    if (stallContracts) {
      await route.abort("failed");
      return;
    }
    await route.continue().catch(() => {});
  });
  await page.goto(detailUrl(definitionB.apiDefinitionId, "&apiTab=interfaces"));
  await page.getByText("契约读取失败").waitFor();
  await page.getByRole("button", { name: "重试加载" }).click();
  await page.waitForTimeout(600);
  stallContracts = false;
  await page.getByRole("button", { name: "重试加载" }).click();
  await page.getByText("只读契约快照 · OpenAPI 3.1.0").waitFor();
  await page.unroute(/\/contract$/);
  markPass(
    "PASS: contract fetch failure shows retry and recovers after unroute",
  );

  // Loading state: deterministic delay before the list responds.
  await page.unroute(/\/contract$/);
  await page.route(/\/api-definitions\?/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue().catch(() => {});
  });
  // The page-variant loading skeleton exposes the label via aria-label only;
  // a full reload makes the mount window deterministic.
  await page.goto(listUrl);
  await page.getByText("已载入 3 条").waitFor();
  const reloadLoad = page.reload();
  try {
    await page
      .getByRole("status", { name: "正在加载 API 定义…" })
      .waitFor({ timeout: 15000 });
  } catch (error) {
    await page
      .screenshot({ path: path.join(evidenceDir, "loading-debug2.png") })
      .catch(() => {});
    console.log(
      "DEBUG url:",
      page.url(),
      "pageErrors:",
      JSON.stringify(pageErrors),
    );
    throw error;
  }
  await reloadLoad.then(() => {}).catch(() => {});
  await page.getByText("已载入 3 条").waitFor();
  await page.unroute(/\/api-definitions\?/);
  markPass("PASS: list loading skeleton renders before server cursor resolves");

  // ---- S17: import dialog Esc restores focus (U05) ----
  await page.goto(detailUrl(definitionD));
  await page.getByRole("button", { name: "导入新修订" }).click();
  await page.getByRole("dialog", { name: "导入 API 定义新修订" }).waitFor();
  await page.keyboard.press("Escape");
  await page
    .getByRole("dialog", { name: "导入 API 定义新修订" })
    .waitFor({ state: "hidden" });
  assert.equal(
    await page
      .getByRole("button", { name: "导入新修订" })
      .evaluate((node) => node === document.activeElement),
    true,
    "Esc returns focus to the import button",
  );
  markPass("PASS: import dialog Esc restores opener focus");

  // ---- S18: axe on remaining representative states (pine/1440) ----
  await page.goto(detailUrl(definitionB.apiDefinitionId));
  await page.getByText("契约与业务定义").waitFor();
  await axeZero("detail overview (archived)", "main");
  await page.getByRole("button", { name: "修订记录" }).click();
  await page.getByText("修订 #2 详情").waitFor();
  await axeZero("revisions tab", "main");
  await page.getByRole("button", { name: "安全方案" }).click();
  await page.getByText("安全组合逻辑规范").waitFor();
  await axeZero("security tab pine/1440", "main");
  markPass(
    "PASS: axe zero violations — overview, revisions, security (pine/1440)",
  );

  // ---- S19: midnight theme pairing + 1440/390 responsive ----
  const primaryOf = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--primary")
        .trim(),
    );
  const pinePrimary = await primaryOf();
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "midnight"),
  );
  await page.goto(listUrl);
  await page.reload();
  await page.getByText("已载入 3 条").waitFor();
  const midnightPrimary = await primaryOf();
  assert.notEqual(pinePrimary, midnightPrimary, "theme switch changes primary");
  const overflowAt = async (width) => {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(300);
    return page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
  };
  assert.equal(await overflowAt(1440), 0, "midnight 1440 no outer overflow");
  assert.equal(await overflowAt(390), 0, "midnight 390 no outer overflow");
  await axeZero("list midnight/390");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );
  markPass(
    `PASS: midnight pairing (pine ${pinePrimary} → midnight ${midnightPrimary}) and 1440/390 without overflow`,
  );

  // ---- S20: immutability + no publication writes (U08) ----
  const rev1Sha = query(
    `SELECT sha256 FROM api_definition_revisions WHERE api_definition_id='${definitionB.apiDefinitionId}' AND revision_no=1`,
  );
  assert.equal(rev1Sha, sha256(DOCUMENT_V1), "revision 1 bytes unchanged");
  const publicationCount = Number(query("SELECT count(*) FROM publications"));
  assert.equal(publicationCount, 0, "no publication rows in this stack");
  markPass(
    "PASS: revision bytes immutable across imports; zero publication writes",
  );

  // ---- S21: console health ----
  assert.deepEqual(
    pageErrors,
    [],
    `page errors: ${JSON.stringify(pageErrors)}`,
  );
  markPass("PASS: zero pageerror across all journeys");

  console.log(
    `\nP2-T062 acceptance: ${passLines.length} groups PASS; evidence dir=${evidenceDir}`,
  );
  fs.writeFileSync(
    path.join(evidenceDir, "pass-lines.json"),
    JSON.stringify({ date: new Date().toISOString(), passLines }, null, 2),
  );
} finally {
  try {
    await browser?.close();
  } catch {
    // already closed
  }
  try {
    frontend?.close();
  } catch {
    // never listened
  }
  for (const proc of processes) proc.kill("SIGTERM");
  spawnSync("docker", ["rm", "--force", "--volumes", container], {
    stdio: "ignore",
  });
  spawnSync("docker", ["rm", "--force", "--volumes", meiliContainer], {
    stdio: "ignore",
  });
  spawnSync("docker", ["rm", "--force", "--volumes", storageContainer], {
    stdio: "ignore",
  });
  fs.rmSync(temp, { recursive: true, force: true });
}
