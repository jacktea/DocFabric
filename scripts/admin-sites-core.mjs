// P3-T001: disposable PostgreSQL/Core, formal HTTP captures and real Site UI journeys.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { loadOpenAPI, compileAPI } from "./openapi-contract.mjs";
import { createHash } from "node:crypto";
const root = process.cwd(),
  container = `docfabric-sites-${process.pid}`,
  storageContainer = `${container}-storage`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-editor-"));
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const api = await loadOpenAPI(),
  validator = compileAPI(api);
/** @type {import("node:child_process").ChildProcess | undefined} */
let server;
/** @type {import("node:child_process").ChildProcess | undefined} */
let buildWorker;
/** @type {import("node:http").Server | undefined} */
let frontend;
/** @type {import("playwright").Browser | undefined} */
let browser;
let captures = 0;
/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr}`);
  return r.stdout.trim();
}
/** @param {...string} args */
const docker = (...args) => command("docker", args);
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
      "editor_test",
    ],
    { input: sql },
  );
/** @param {any} value @returns {any} */
const deref = (value) =>
  value?.$ref
    ? value.$ref
        .split("/")
        .slice(1)
        .reduce((/** @type {any} */ v, /** @type {string} */ k) => v[k], api)
    : value;
/** @param {Parameters<typeof fetch>[0]} input @param {RequestInit} [init] */
async function contractFetch(input, init = {}) {
  const url = new URL(String(input)),
    method = (init.method ?? "GET").toLowerCase();
  const route = Object.entries(api.paths)
    .map(([pattern, item]) => ({
      pattern,
      item,
      match: url.pathname
        .replace(/^\/api\/v1/, "")
        .match(new RegExp(`^${pattern.replace(/\{[^}]+\}/g, "([^/]+)")}$`)),
    }))
    .find((r) => r.match && r.item[method]);
  assert(route, "unknown API path");
  assert(route.match);
  const match = route.match;
  const op = route.item[method];
  const parameters = [
    ...(route.item.parameters ?? []),
    ...(op.parameters ?? []),
  ].map(deref);
  /** @type {Record<string,any>} */
  const req = {};
  const headers = new Headers(init.headers);
  for (const location of ["path", "query", "header"]) {
    const selected = parameters.filter((p) => p.in === location);
    if (!selected.length) continue;
    req[location === "header" ? "headers" : location] = Object.fromEntries(
      selected.flatMap((p) => {
        const index =
          [...route.pattern.matchAll(/\{([^}]+)\}/g)].findIndex(
            (m) => m[1] === p.name,
          ) + 1;
        /** @type {string | number | null} */
        let value =
          location === "path"
            ? decodeURIComponent(match[index])
            : location === "query"
              ? url.searchParams.get(p.name)
              : headers.get(p.name);
        if (value === null) return [];
        if (deref(p.schema)?.type === "integer") value = Number(value);
        return [[location === "header" ? p.name.toLowerCase() : p.name, value]];
      }),
    );
  }
  if (init.body) req.body = JSON.parse(String(init.body));
  const validRequest = validator.validateOperation(
    op.operationId,
    "request",
    req,
  );
  assert(
    validRequest.valid,
    `${op.operationId} request: ${JSON.stringify(validRequest.errors)}`,
  );
  const response = await fetch(input, init);
  const body = await response.clone().json();
  const definition = deref(op.responses[String(response.status)]);
  assert(definition, `${op.operationId} unexpected status ${response.status}`);
  const expectedHeaders = [
    "content-type",
    "cache-control",
    ...Object.keys(definition.headers ?? {}).map((k) => k.toLowerCase()),
  ];
  const actualHeaders = Object.fromEntries(
    expectedHeaders.map((k) => [k, response.headers.get(k)]),
  );
  const valid = validator.validateOperation(
    op.operationId,
    "response",
    { body, headers: actualHeaders },
    response.status,
  );
  assert(
    valid.valid,
    `${op.operationId} response: ${JSON.stringify(valid.errors)}`,
  );
  captures++;
  return response;
}
let p6uiPassed = false;
try {
  docker(
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=editor_test",
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  );
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (
      spawnSync(
        "docker",
        [
          "exec",
          container,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          "editor_test",
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0
    ) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ready);
  query(migrationSQL(loadMigrations()));
  const storage = await startObjectStorage(storageContainer);
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker("port", container, "5432/tcp").split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: "editor_test",
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "editor-test",
    DOCFABRIC_S3_PREFIX: "editor-test/",
    // The Worker rejects an empty search configuration; this journey does not
    // exercise reader search, so a local unreachable endpoint is sufficient.
    DOCFABRIC_MEILISEARCH_URL:
      process.env.DOCFABRIC_MEILISEARCH_URL ?? "http://127.0.0.1:1",
    DOCFABRIC_MEILISEARCH_API_KEY:
      process.env.DOCFABRIC_MEILISEARCH_API_KEY ?? "browser-harness",
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "editor-user",
        "--organization-id",
        "editor-org",
        "--display-name",
        "Editor Test",
        "--organization-name",
        "Editor Test",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  query(
    "INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('project-airplm','editor-org','AirPLM','zh-CN','editor-project-v1'); INSERT INTO project_memberships VALUES('project-airplm','editor-user','administrator');",
  );
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise((r) => reserve.close(r));
  const base = `http://127.0.0.1:${port}/api/v1`;
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env,
  });
  server = spawn(path.join(temp, "server"), [], {
    env: {
      ...env,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}`,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let serverError = "";
  assert(server.stderr);
  server.stderr.on("data", (chunk) => {
    serverError += chunk;
  });
  ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/readyz`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    if (server.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ready, "Core not ready: " + serverError);
  const auth = {
    Authorization: `Bearer ${credential.bearerToken}`,
    "Content-Type": "application/json",
  };
  // Same-origin local static server forwards API requests to the actual Core, preserving bearer auth.
  frontend = http.createServer(async (req, res) => {
    try {
      assert(req.url);
      if (req.url.startsWith("/api/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const upstream = await contractFetch(
          `http://127.0.0.1:${port}` + req.url,
          {
            method: req.method,
            headers: Object.fromEntries(
              Object.entries(req.headers).flatMap(([key, value]) =>
                value === undefined
                  ? []
                  : [[key, Array.isArray(value) ? value.join(",") : value]],
              ),
            ),
            ...(chunks.length
              ? { body: Buffer.concat(chunks).toString() }
              : {}),
          },
        );
        res.writeHead(upstream.status, Object.fromEntries(upstream.headers));
        res.end(Buffer.from(await upstream.arrayBuffer()));
        return;
      }
      const pathname = new URL(req.url, "http://local").pathname;
      const file = path.join(
        root,
        "apps/admin-web/dist",
        pathname === "/" ? "index.html" : pathname,
      );
      if (!fs.existsSync(file)) {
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
            : "text/html",
      );
      res.end(fs.readFileSync(file));
    } catch (e) {
      res.writeHead(500);
      res.end("Local integration failure");
      console.error(e instanceof Error ? e.message : String(e));
    }
  });
  frontend.listen(0, "127.0.0.1");
  await once(frontend, "listening");
  browser = await chromium.launch({
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  const frontendAddress = frontend.address();
  assert(frontendAddress && typeof frontendAddress !== "string");

  const frontendBase = `http://127.0.0.1:${frontendAddress.port}`;
  const output = path.join(root, "docs/issues/evidence/screenshots");
  fs.mkdirSync(output, { recursive: true });
  /** @param {string} name */
  const screenshot = async (name) => {
    await page.screenshot({
      path: path.join(
        output,
        `${name.startsWith("api-") ? "P6-T005" : name.startsWith("onboard-") ? "P3-T013" : name.startsWith("rollback-") ? "P3-T009" : name.startsWith("activate-") ? "P3-T008" : name.startsWith("preview-") ? "P3-T007" : name.startsWith("build-") ? "P3-T006" : name.startsWith("sources-") ? "P3-T002" : name.startsWith("nav-") ? "P3-T003" : name.startsWith("theme-") ? "P3-T004" : name.startsWith("snap-") ? "P3-T005" : name.startsWith("access-") ? "P3-T011" : "P3-T001"}-${name}.png`,
      ),
      fullPage: true,
    });
  };
  /** P3-T012 deactivation journeys keep their own evidence prefix.
   * @param {string} name */
  const shot12 = async (name) => {
    await page.screenshot({
      path: path.join(output, `P3-T012-${name}.png`),
      fullPage: true,
    });
  };
  /** @param {string} route @param {string} [token] */
  const openAs = async (route, token = credential.bearerToken) => {
    await page.goto(frontendBase + "/#/project/airplm/" + route);
    // Credentials live in page memory on the app-wide connection context, so
    // a full reload is the identity switch the pre-P2-E05 hash navigation was.
    await page.reload();
    await page
      .getByRole("button", { name: "连接 Core API", exact: true })
      .first()
      .click();
    await page.getByLabel("Bearer 凭证").fill(token);
    await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  };
  await page.goto(frontendBase + "/#/project/airplm/sites");
  // P2-T056 appended a trailing period to the AsyncState auth-required copy.
  await page.getByText("需要登录以继续访问。", { exact: true }).waitFor();
  await screenshot("auth-required");
  // Observe actual pending HTTP before allowing the real upstream response.
  await page.route(
    "**/api/v1/projects/project-airplm/sites?*",
    async (route) => {
      await new Promise((r) => setTimeout(r, 500));
      await route.continue();
    },
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  await page.getByLabel("正在加载发布站点…").waitFor();
  await screenshot("loading");
  await page.getByText("还没有发布站点", { exact: true }).waitFor();
  await screenshot("empty");
  await page.unroute("**/api/v1/projects/project-airplm/sites?*");
  await page.getByRole("button", { name: "新建站点", exact: true }).click();
  await page.getByRole("dialog", { name: "新建站点" }).waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute("name")),
    "name",
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page
      .getByRole("button", { name: "新建站点", exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page.getByRole("button", { name: "新建站点", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByLabel("站点名称", { exact: true })
    .fill("P3 真实帮助中心");
  await screenshot("create-dialog");
  await page.route("**/api/v1/projects/project-airplm/sites", async (route) => {
    if (route.request().method() === "POST")
      await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await page.getByRole("button", { name: "创建站点", exact: true }).click();
  assert(
    await page
      .getByRole("dialog")
      .getByLabel("站点名称", { exact: true })
      .isDisabled(),
  );
  assert(
    await page
      .getByRole("dialog")
      .getByLabel("负责人 User ID", { exact: true })
      .isDisabled(),
  );
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await screenshot("overview");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .getByLabel("站点说明", { exact: true })
    .fill("真实浏览器保存的站点草稿");
  await page
    .getByLabel("规范 URL", { exact: true })
    .fill("https://help.example.com");
  await page
    .getByLabel("主题初始预设", { exact: true })
    .fill("developer-portal");
  await page.route("**/api/v1/sites/*/draft", async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await page.getByRole("button", { name: "保存站点草稿", exact: true }).click();
  assert(
    await page
      .getByRole("button", { name: "连接 Core API", exact: true })
      .isDisabled(),
  );
  await page
    .getByText("已保存到站点草稿；当前 Publication 保持不变。", { exact: true })
    .waitFor();
  const siteList = await contractFetch(
    base + "/projects/project-airplm/sites",
    { headers: auth },
  );
  const sites = (await siteList.json()).items;
  assert.equal(sites.length, 1);
  const site = sites[0];
  assert.equal(site.draft.description, "真实浏览器保存的站点草稿");
  assert.equal(site.draft.themePreset, "developer-portal");
  assert.equal(site.currentPublicationId, null);
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await screenshot("settings-" + width);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Save a competing real configuration and prove local text survives 412.
  await page
    .getByLabel("站点说明", { exact: true })
    .fill("本地冲突输入必须保留");
  const latest = await contractFetch(base + "/sites/" + site.siteId, {
    headers: auth,
  });
  const remote = await latest.json();
  remote.draft.description = "其他页面保存";
  const competing = await contractFetch(
    base + "/sites/" + site.siteId + "/draft",
    {
      method: "PUT",
      headers: { ...auth, "If-Match": latest.headers.get("etag") ?? "" },
      body: JSON.stringify(remote.draft),
    },
  );
  assert.equal(competing.status, 200);
  await page.getByRole("button", { name: "保存站点草稿", exact: true }).click();
  await page
    .getByText("服务器内容已变化，本地输入已保留。请重新加载后核对，再保存。", {
      exact: false,
    })
    .first()
    .waitFor();
  assert.equal(
    await page.getByLabel("站点说明", { exact: true }).inputValue(),
    "本地冲突输入必须保留",
  );
  await screenshot("conflict-retained");
  await page
    .getByRole("button", {
      name: "重新加载服务器内容（丢弃本地输入）",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByLabel("站点说明", { exact: true }).waitFor();
  assert.equal(
    await page.getByLabel("站点说明", { exact: true }).inputValue(),
    "其他页面保存",
  );
  // Admin assigns a current Project viewer as owner; owner can edit, other viewers cannot.
  query(
    "INSERT INTO users(id,display_name) VALUES('site-viewer','Site Viewer'),('site-outsider','Outsider'); INSERT INTO organization_memberships VALUES('editor-org','site-viewer','viewer'); INSERT INTO project_memberships VALUES('project-airplm','site-viewer','viewer');",
  );
  const viewer = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "site-viewer",
        "--organization-id",
        "editor-org",
        "--display-name",
        "Site Viewer",
        "--organization-name",
        "Editor Test",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  const outsider = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "site-outsider",
        "--organization-id",
        "site-outsider-org",
        "--display-name",
        "Outsider",
        "--organization-name",
        "Other",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  await page.getByLabel("负责人 User ID", { exact: true }).fill("site-viewer");
  await page.getByRole("button", { name: "更新负责人", exact: true }).click();
  await page
    .getByText("已保存到站点草稿；当前 Publication 保持不变。", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "返回发布站点列表", exact: true })
    .click();
  await page
    .getByRole("button", { name: "更多操作：P3 真实帮助中心", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "固定到总览", exact: true }).click();
  await page.getByText("总览固定项已保存。", { exact: true }).waitFor();
  await page.getByLabel("搜索站点").fill("unmatched");
  await page.getByText("没有匹配的站点", { exact: false }).waitFor();
  await screenshot("no-results");
  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  for (let i = 0; i < 3; i++) {
    const response = await contractFetch(
      base + "/projects/project-airplm/sites",
      {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          name: "额外站点 " + i,
          template: "blank",
          ownerUserId: "editor-user",
        }),
      },
    );
    assert.equal(response.status, 201);
  }
  await page.getByRole("button", { name: "刷新站点", exact: true }).click();
  await page
    .getByRole("button", { name: "更多操作：额外站点 0", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "固定到总览", exact: true }).click();
  await page.getByText("总览固定项已保存。", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "更多操作：额外站点 1", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "固定到总览", exact: true }).click();
  await page.getByText("总览固定项已保存。", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "更多操作：额外站点 2", exact: true })
    .click();
  assert.equal(
    await page
      .getByRole("menuitem", { name: "固定到总览", exact: true })
      .getAttribute("aria-disabled"),
    "true",
  );
  await page.keyboard.press("Escape");
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    await screenshot("list-" + width);
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  await openAs("overview");
  await page.getByTestId("overview-site").first().waitFor();
  assert.equal(await page.getByTestId("overview-site").count(), 3);
  assert(
    (await page.getByTestId("overview-site").allTextContents())
      .join()
      .includes("P3 真实帮助中心"),
  );
  await screenshot("project-overview-three-sites");
  await page
    .getByTestId("overview-site")
    .first()
    .getByRole("button", { name: "管理站点 →", exact: true })
    .click();
  // Navigation uses a new view whose credential memory must be connected explicitly.
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .first()
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await openAs("sites?siteId=" + site.siteId, viewer.bearerToken);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  assert(await page.getByLabel("站点说明", { exact: true }).isEnabled());
  assert(await page.getByLabel("负责人 User ID", { exact: true }).isDisabled());
  // Remove ownership through the real admin API; the open viewer UI receives a real 403.
  const ownerRead = await contractFetch(base + "/sites/" + site.siteId, {
    headers: auth,
  });
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId, {
        method: "PATCH",
        headers: { ...auth, "If-Match": ownerRead.headers.get("etag") ?? "" },
        body: JSON.stringify({ ownerUserId: "editor-user" }),
      })
    ).status,
    200,
  );
  await page
    .getByLabel("站点说明", { exact: true })
    .fill("撤销负责人之后不能保存");
  await page.getByRole("button", { name: "保存站点草稿", exact: true }).click();
  await page.getByText("当前账号无权执行此操作。", { exact: true }).waitFor();
  await screenshot("forbidden");
  await openAs("sites?siteId=" + site.siteId, viewer.bearerToken);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  assert(await page.getByLabel("站点说明", { exact: true }).isDisabled());
  await screenshot("viewer-readonly");
  // P3-T002: draft content sources — identity dedup, archived-Space exclusion
  // and the hide/fallback Locale funnel in the real UI against the real Core.
  const kdoc = JSON.stringify({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [],
  });
  query(
    `INSERT INTO spaces(id,project_id,name) VALUES('p3s1','project-airplm','用户指南空间'),('p3s2','project-airplm','归档候选空间');
     INSERT INTO collections(id,space_id,name) VALUES('p3c1','p3s1','管理员指南');
     INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('q1','project-airplm','p3s1','m1'),('q2','project-airplm','p3s1','m2'),('q3','project-airplm','p3s1','m3'),('q4','project-airplm','p3s2','m4');
     INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES('p3s1','p3c1','q2',true);
     INSERT INTO document_variants(document_id,locale) VALUES('q1','zh-CN'),('q1','en'),('q2','zh-CN'),('q3','zh-CN'),('q4','zh-CN');
     INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
       ('q1','zh-CN',1,'w1','指南','Public','[]','${kdoc}'),('q1','en',1,'w1','Guide','Public','[]','${kdoc}'),('q2','zh-CN',1,'w2','快速上手','Public','[]','${kdoc}'),('q4','zh-CN',1,'w4','归档空间内容','Public','[]','${kdoc}');
     UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE (document_id,locale) IN (('q1','zh-CN'),('q1','en'),('q2','zh-CN'),('q4','zh-CN'));`,
  );
  // Widen the draft to two Locales with an explicit fallback for the funnel.
  const siteForSources = await contractFetch(base + "/sites/" + site.siteId, {
    headers: auth,
  });
  const sourcesDraft = (await siteForSources.json()).draft;
  sourcesDraft.enabledLocales = ["zh-CN", "en"];
  sourcesDraft.missingLocalePolicy = "fallback";
  sourcesDraft.fallbackLocale = "zh-CN";
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId + "/draft", {
        method: "PUT",
        headers: {
          ...auth,
          "If-Match": siteForSources.headers.get("etag") ?? "",
        },
        body: JSON.stringify(sourcesDraft),
      })
    ).status,
    200,
  );
  await openAs("sites?siteId=" + site.siteId, viewer.bearerToken);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "内容来源", exact: true }).click();
  await page.getByText("当前账号无访问权限", { exact: true }).waitFor();
  await screenshot("sources-forbidden");
  await openAs("sites?siteId=" + site.siteId);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "内容来源", exact: true }).click();
  await page.getByText("尚未配置内容来源", { exact: false }).first().waitFor();
  await screenshot("sources-empty");
  await page
    .getByRole("button", { name: "＋ 添加内容来源", exact: true })
    .click();
  await page.locator("#source-label-0").fill("全部指南");
  await page
    .getByRole("button", { name: "＋ 添加内容来源", exact: true })
    .click();
  await page.locator("#source-label-1").fill("管理员指南");
  await page.locator("#source-kind-1").selectOption("collection");
  await page.locator("#source-collection-1").selectOption({
    label: "管理员指南",
  });
  await page
    .getByRole("button", { name: "＋ 添加内容来源", exact: true })
    .click();
  await page.locator("#source-label-2").fill("归档候选");
  await page.locator("#source-space-2").selectOption({ label: "归档候选空间" });
  await page.getByRole("button", { name: "保存来源草稿", exact: true }).click();
  await page
    .getByText("内容来源已保存到站点草稿；当前 Publication 保持不变。", {
      exact: true,
    })
    .waitFor();
  await page.getByText("原始引用 5", { exact: true }).waitFor();
  await page.getByText("去重后的候选 4", { exact: true }).waitFor();
  await page.getByText("2（标注未翻译）", { exact: true }).waitFor();
  await screenshot("sources-configured");
  const resolved = await (
    await contractFetch(
      base + "/sites/" + site.siteId + "/sources/resolution",
      {
        headers: auth,
      },
    )
  ).json();
  assert.equal(resolved.rawReferences, 5);
  assert.equal(resolved.dedupedCandidates, 4);
  const byLocale = Object.fromEntries(
    resolved.locales.map((/** @type {any} */ l) => [l.target, l]),
  );
  assert.equal(byLocale["zh-CN"].usable, 3);
  assert.equal(byLocale["zh-CN"].hiddenNoApprovedRevision, 1);
  assert.equal(byLocale.en.usable, 3);
  assert.equal(byLocale.en.fallback, 2);
  assert.equal(byLocale.en.hiddenMissingLocale, 1);
  // Local edits survive a real 412; recovery requires an explicit reload.
  await page.locator("#source-label-0").fill("本地冲突来源");
  const sourcesNow = await contractFetch(
    base + "/sites/" + site.siteId + "/sources",
    { headers: auth },
  );
  const remoteSources = (await sourcesNow.json()).sources;
  remoteSources[0].label = "其他页面保存";
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId + "/sources", {
        method: "PUT",
        headers: {
          ...auth,
          "If-Match": sourcesNow.headers.get("etag") ?? "",
        },
        body: JSON.stringify({ sources: remoteSources }),
      })
    ).status,
    200,
  );
  await page.getByRole("button", { name: "保存来源草稿", exact: true }).click();
  await page
    .getByText("服务器上的来源配置已变化，本地输入已保留。", {
      exact: false,
    })
    .waitFor();
  assert.equal(
    await page.locator("#source-label-0").inputValue(),
    "本地冲突来源",
  );
  await screenshot("sources-conflict");
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await page
    .getByRole("button", { name: "内容来源", exact: true })
    .click({ trial: true });
  await page.locator("#source-label-0").waitFor();
  // Archived Spaces drop out of resolution entirely, loudly.
  assert.equal(
    (
      await contractFetch(base + "/spaces/p3s2/archive", {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      })
    ).status,
    200,
  );
  await page.getByRole("button", { name: "概览", exact: true }).click();
  await page.getByRole("button", { name: "内容来源", exact: true }).click();
  await page.getByText("归档空间 · 已从解析排除", { exact: true }).waitFor();
  await page
    .getByText("已归档知识空间默认从解析排除：", { exact: false })
    .waitFor();
  await page.getByText("原始引用 4", { exact: true }).waitFor();
  await page.getByText("去重后的候选 3", { exact: true }).waitFor();
  await screenshot("sources-archived-space");
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await screenshot("sources-" + width);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  // P6-T005: the API definition is an independent Project-level Site source.
  // UI_ONLY=1 runs just this check after the shared sources journey so it does
  // not depend on later P3 segments; the full journey is left P3-ordered.
  async function apiSourceCheck() {
    const apiDocument =
      "openapi: 3.0.3\ninfo:\n  title: Accounts API\n  version: 1.0.0\npaths: {}\n";
    const apiSha = createHash("sha256").update(apiDocument).digest("hex");
    query(
      `INSERT INTO api_definitions(id,project_id,slug,name,description,applicable_product_version_ids,lifecycle,metadata_version)
       VALUES('p6api','project-airplm','accounts-api','账户 API','账户与余额接口。','[]','active','p6api-ad1');
       INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,stats,validation,imported_by,byte_size,sha256,created_at)
       VALUES('p6api',1,'1.0.0','3.0.3','yaml','${apiDocument}','{}','{"state":"valid"}','editor-user',${apiDocument.length},'${apiSha}',clock_timestamp())`,
    );
    await openAs("sites?siteId=" + site.siteId);
    await page
      .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "内容来源", exact: true }).click();
    const newRow = await page.locator('[id^="source-kind-"]').count();
    await page
      .getByRole("button", { name: "＋ 添加内容来源", exact: true })
      .click();
    await page.locator(`#source-label-${newRow}`).fill("账户 API");
    await page.locator(`#source-kind-${newRow}`).selectOption("api_definition");
    await page.locator(`#source-api-${newRow}`).selectOption({
      label: "账户 API",
    });
    await page
      .getByText("项目级独立来源；固定最新可发布修订", { exact: false })
      .waitFor();
    await page
      .getByRole("button", { name: "保存来源草稿", exact: true })
      .click();
    await page
      .getByText("内容来源已保存到站点草稿；当前 Publication 保持不变。", {
        exact: true,
      })
      .waitFor();
    await page.getByText("API 草稿解析", { exact: true }).waitFor();
    await page.getByText("选中的定义 1", { exact: true }).waitFor();
    await page.getByText("可发布 1", { exact: true }).waitFor();
    await page.getByText("固定条目 2", { exact: true }).waitFor();
    await screenshot("api-sources");
    // A real 412 keeps the local label and requires an explicit reload.
    await page.locator(`#source-label-${newRow}`).fill("本地冲突 API 来源");
    const apiSourcesNow = await contractFetch(
      base + "/sites/" + site.siteId + "/sources",
      { headers: auth },
    );
    const apiRemote = (await apiSourcesNow.json()).sources;
    const apiRemoteRow = apiRemote.find(
      (/** @type {any} */ row) => row.kind === "api_definition",
    );
    apiRemoteRow.label = "其他页面保存 API";
    assert.equal(
      (
        await contractFetch(base + "/sites/" + site.siteId + "/sources", {
          method: "PUT",
          headers: {
            ...auth,
            "If-Match": apiSourcesNow.headers.get("etag") ?? "",
          },
          body: JSON.stringify({ sources: apiRemote }),
        })
      ).status,
      200,
    );
    await page
      .getByRole("button", { name: "保存来源草稿", exact: true })
      .click();
    await page
      .getByText("服务器上的来源配置已变化，本地输入已保留。", {
        exact: false,
      })
      .waitFor();
    assert.equal(
      await page.locator(`#source-label-${newRow}`).inputValue(),
      "本地冲突 API 来源",
    );
    await screenshot("api-conflict");
    await page.getByRole("button", { name: "重新加载", exact: true }).click();
    await page.locator(`#source-api-${newRow}`).waitFor();
    assert.equal(
      await page.locator(`#source-api-${newRow}`).inputValue(),
      "p6api",
    );
    await page.locator(`#source-kind-${newRow}`).focus();
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      `source-api-${newRow}`,
    );
    for (const width of [1024, 768]) {
      await page.setViewportSize({ width, height: 1000 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await screenshot("api-" + width);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  if (process.env.DOCFABRIC_P6_T005_UI_ONLY === "1") {
    await apiSourceCheck();
    console.log("PASS: P6-T005 API source UI-only journey");
    p6uiPassed = true;
    throw new Error("P6-T005 UI-only stop");
  }
  // P3-T003: draft navigation builder — manual nodes, read-only generated
  // children, write-time route blocking, convert-to-manual, 412 retention,
  // lost-source states and zero Space-structure mutation, all on real Core.
  query(
    "INSERT INTO collections(id,space_id,name) VALUES('p3c2','p3s1','集合B');",
  );
  // Recomputed after the P3-T011 segment seeds its exposure documents, so the
  // navigation invariant below keeps asserting nav-only zero mutation.
  let beforeNav = query(
    `SELECT (SELECT count(*) FROM spaces)||'|'||(SELECT count(*) FROM collections)||'|'||
            (SELECT count(*) FROM documents)||'|'||(SELECT count(*) FROM collection_documents)`,
  );
  await page.getByRole("button", { name: "导航", exact: true }).click();
  await page
    .getByText("导航为空。从可用内容添加文档链接或集合引用开始。", {
      exact: true,
    })
    .waitFor();
  await page
    .getByText("生成页面 · 站点主页面 · 只读", { exact: true })
    .waitFor();
  await screenshot("nav-empty");
  // Palette mirrors the site sources: the archived Space is excluded loudly.
  await page.getByText("归档候选（已归档 · 排除）", { exact: true }).waitFor();
  await page.getByRole("button", { name: "＋ 添加分组", exact: true }).click();
  await page
    .locator("[role=tree] button", { hasText: "新分组" })
    .first()
    .click();
  await page.getByLabel("导航显示标题", { exact: true }).fill("快速开始");
  await page
    .getByLabel("访问路径（Route / Slug）", { exact: true })
    .fill("/getting-started");
  await page
    .getByLabel("选择要链接的文档", { exact: true })
    .selectOption({ label: "指南" });
  await page.locator("[role=tree] button", { hasText: "指南" }).first().click();
  await page
    .getByLabel("访问路径（Route / Slug）", { exact: true })
    .fill("/guide");
  await page
    .getByLabel("选择要链接的文档", { exact: true })
    .selectOption({ label: "q3（不可发布）" });
  await page.getByText("尚无已批准修订", { exact: true }).first().waitFor();
  await page.getByLabel("选择要引用的集合", { exact: true }).selectOption({
    label: "其他页面保存 / 管理员指南",
  });
  // Duplicate stored routes are blocked client-side and would be a 422 server-side.
  await page.locator("[role=tree] button", { hasText: "q3" }).first().click();
  await page
    .getByLabel("访问路径（Route / Slug）", { exact: true })
    .fill("/getting-started");
  await page
    .getByText(/路由与 .+ 重复/)
    .first()
    .waitFor();
  assert(
    await page
      .getByRole("button", { name: "保存导航草稿", exact: true })
      .isDisabled(),
  );
  await screenshot("nav-conflict-draft");
  await page
    .getByLabel("访问路径（Route / Slug）", { exact: true })
    .fill("/reference");
  // Save the draft navigation; the follow-up resolution preview is a server
  // recompute, so the freshly saved reference gains its generated counts now.
  await page.getByRole("button", { name: "保存导航草稿", exact: true }).click();
  await page
    .getByText("按集合动态解析 1 篇 · 可发布 1", { exact: true })
    .waitFor();
  await page.getByText("只读生成", { exact: true }).waitFor();
  await screenshot("nav-dynamic");
  await page
    .getByText("导航已保存到站点草稿；当前 Publication 保持不变。", {
      exact: true,
    })
    .waitFor();
  await screenshot("nav-configured");
  const savedNav = await (
    await contractFetch(base + "/sites/" + site.siteId + "/navigation", {
      headers: auth,
    })
  ).json();
  assert.equal(savedNav.nodes.length, 4, "group + three top-level entries");
  assert.equal(
    query(
      "SELECT count(*) FROM outbox_events e JOIN core_change_audit a ON a.event_id=e.id WHERE e.project_id='project-airplm' AND e.payload->>'operation'='site-navigation-replace' AND e.payload->'target'->>'kind'='site_navigation'",
    ),
    "1",
  );
  assert.equal(
    query(
      "SELECT count(*) FROM site_navigation WHERE metadata_version IS NOT NULL",
    ),
    "1",
  );
  // Generated children are read-only; editing means converting the reference.
  await page
    .locator("[role=tree] button", { hasText: "快速上手" })
    .first()
    .click();
  await page
    .getByText(
      "当前节点由集合引用动态生成，不可直接修改标题、路由或排序；如需自定义，请转换上级集合引用为手动导航。",
      { exact: false },
    )
    .first()
    .waitFor();
  await page
    .locator("[role=tree] button", { hasText: "管理员指南" })
    .first()
    .click();
  await page
    .getByRole("button", { name: "转换为手动导航", exact: true })
    .click();
  await page
    .getByText("按集合动态解析", { exact: false })
    .waitFor({ state: "detached" });
  await screenshot("nav-converted");
  await page.getByRole("button", { name: "保存导航草稿", exact: true }).click();
  await page
    .getByText("导航已保存到站点草稿；当前 Publication 保持不变。", {
      exact: true,
    })
    .waitFor();
  const manualNav = await (
    await contractFetch(base + "/sites/" + site.siteId + "/navigation", {
      headers: auth,
    })
  ).json();
  const converted = manualNav.nodes.find(
    (/** @type {any} */ n) => n.collectionId !== null,
  );
  assert.equal(converted, undefined, "the reference became a manual subtree");
  // Local edits survive a real 412; recovery requires an explicit reload.
  await page.getByRole("button", { name: "导航", exact: true }).click();
  await page
    .locator("[role=tree] button", { hasText: "快速开始" })
    .first()
    .click();
  await page.getByLabel("导航显示标题", { exact: true }).fill("本地冲突导航");
  const navNow = await contractFetch(
    base + "/sites/" + site.siteId + "/navigation",
    { headers: auth },
  );
  const remoteNav = (await navNow.json()).nodes;
  remoteNav[0].label = "其他页面保存";
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId + "/navigation", {
        method: "PUT",
        headers: { ...auth, "If-Match": navNow.headers.get("etag") ?? "" },
        body: JSON.stringify({ nodes: remoteNav }),
      })
    ).status,
    200,
  );
  await page.getByRole("button", { name: "保存导航草稿", exact: true }).click();
  await page
    .getByText("服务器上的导航草稿已变化，本地输入已保留。", { exact: false })
    .waitFor();
  assert.equal(
    await page.getByLabel("导航显示标题", { exact: true }).inputValue(),
    "本地冲突导航",
  );
  await screenshot("nav-conflict");
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await page
    .locator("[role=tree] button", { hasText: "其他页面保存" })
    .first()
    .waitFor();
  // A reference the current sources cover resolves fine; dropping the Space
  // source will strand it — a lost source the builder must surface loudly
  // instead of silently resolving to nothing.
  await page.getByLabel("选择要引用的集合", { exact: true }).selectOption({
    label: "其他页面保存 / 集合B",
  });
  await page.getByRole("button", { name: "保存导航草稿", exact: true }).click();
  await page
    .getByText("导航已保存到站点草稿；当前 Publication 保持不变。", {
      exact: true,
    })
    .waitFor();
  const sourcesForStrand = await contractFetch(
    base + "/sites/" + site.siteId + "/sources",
    { headers: auth },
  );
  const strandSources = (await sourcesForStrand.json()).sources.filter(
    (/** @type {any} */ s) => s.kind === "collection",
  );
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId + "/sources", {
        method: "PUT",
        headers: {
          ...auth,
          "If-Match": sourcesForStrand.headers.get("etag") ?? "",
        },
        body: JSON.stringify({ sources: strandSources }),
      })
    ).status,
    200,
  );
  await page.getByRole("button", { name: "概览", exact: true }).click();
  await page.getByRole("button", { name: "导航", exact: true }).click();
  await page
    .getByText("来源已不在站点内容来源范围 · 来源丢失", { exact: true })
    .first()
    .waitFor();
  await screenshot("nav-lost-source");
  const strandResolution = await (
    await contractFetch(
      base + "/sites/" + site.siteId + "/navigation/resolution",
      { headers: auth },
    )
  ).json();
  assert.equal(strandResolution.lostSources.length, 1);
  assert.equal(strandResolution.lostSources[0].reason, "outside_sources");
  assert.equal(strandResolution.conflicts.length, 0);
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await screenshot("nav-" + width);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  // P3-T004: draft presentation theme — closed color-token overrides with
  // the follow-brand link rule, advisory contrast, fixed-width previews,
  // retained 412 input and the explicit unpublished-diff placeholder, all on
  // real Core with zero Site-draft/Publication mutation.
  const beforeTheme = query(
    `SELECT (SELECT draft::text FROM sites WHERE id='${site.siteId}')||'|'||
            (SELECT coalesce(current_publication_id,'none') FROM sites WHERE id='${site.siteId}')`,
  );
  await page.getByRole("button", { name: "主题", exact: true }).click();
  await page.getByText("主题属于站点草稿", { exact: false }).waitFor();
  await page.getByText("草稿预览", { exact: true }).waitFor();
  await page.getByText("预设：Developer Portal", { exact: true }).waitFor();
  await page.getByPlaceholder("跟随品牌主色", { exact: true }).waitFor();
  await screenshot("theme-empty");
  await page.getByText("尚无已激活 Publication", { exact: false }).waitFor();
  assert(
    await page
      .getByRole("button", { name: "撤销未发布更改", exact: true })
      .isDisabled(),
    "unpublished diff stays an explicit placeholder before activation exists",
  );
  // Overrides resolve live: the brand change recolors the follow-brand link
  // token and the preview immediately; the muted-gray change breaks two
  // contrast pairs and the hint turns loud without blocking the save.
  await page.getByLabel("品牌主色十六进制值", { exact: true }).fill("#7C3AED");
  await page.getByLabel("弱化文字十六进制值", { exact: true }).fill("#CBD5E1");
  await page.getByText("对比度提示：2 项不足", { exact: true }).waitFor();
  await page.getByTestId("theme-preview-desktop").waitFor();
  await page.getByRole("button", { name: "移动", exact: true }).click();
  await page.getByTestId("theme-preview-mobile").waitFor();
  await screenshot("theme-mobile");
  await page.getByRole("button", { name: "桌面", exact: true }).click();
  await page.getByRole("button", { name: "保存主题草稿", exact: true }).click();
  await page
    .getByText("主题已保存到站点草稿；当前 Publication 保持不变。", {
      exact: true,
    })
    .waitFor();
  await screenshot("theme-configured");
  assert.equal(
    query(
      "SELECT count(*) FROM outbox_events e JOIN core_change_audit a ON a.event_id=e.id WHERE e.project_id='project-airplm' AND e.payload->>'operation'='site-theme-replace' AND e.payload->'target'->>'kind'='site_theme'",
    ),
    "1",
  );
  assert.equal(
    query("SELECT count(*) FROM site_theme WHERE metadata_version IS NOT NULL"),
    "1",
  );
  assert.equal(
    query(
      `SELECT (SELECT draft::text FROM sites WHERE id='${site.siteId}')||'|'||
              (SELECT coalesce(current_publication_id,'none') FROM sites WHERE id='${site.siteId}')`,
    ),
    beforeTheme,
    "theme replacement must never mutate the Site draft row or Publication pointer",
  );
  // Local edits survive a real 412; recovery requires an explicit reload.
  await page.getByLabel("弱化文字十六进制值", { exact: true }).fill("#94A3B8");
  const themeNow = await contractFetch(
    base + "/sites/" + site.siteId + "/theme",
    { headers: auth },
  );
  const remoteTheme = (await themeNow.json()).overrides;
  remoteTheme.mutedText = "#7C8CA0";
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId + "/theme", {
        method: "PUT",
        headers: { ...auth, "If-Match": themeNow.headers.get("etag") ?? "" },
        body: JSON.stringify({ overrides: remoteTheme }),
      })
    ).status,
    200,
  );
  await page.getByRole("button", { name: "保存主题草稿", exact: true }).click();
  await page
    .getByText("服务器上的主题草稿已变化，本地输入已保留。", { exact: false })
    .waitFor();
  assert.equal(
    await page.getByLabel("弱化文字十六进制值", { exact: true }).inputValue(),
    "#94A3B8",
  );
  await screenshot("theme-conflict");
  await page
    .getByRole("button", { name: "重新加载", exact: true })
    .first()
    .click();
  await page.getByText("已自定义 2 / 8 项", { exact: true }).waitFor();
  assert.equal(
    await page.getByLabel("弱化文字十六进制值", { exact: true }).inputValue(),
    "#7C8CA0",
    "reload restores the server theme, not the stale local input",
  );
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await screenshot("theme-" + width);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  // P3-T005: immutable Publication snapshot generation — the seed publishing
  // tab drives the real contract: generate from the current draft under exact
  // approved revisions, validate the fetched manifest with the frozen Ajv
  // Publication validator and prove the Site row, pointer and event pairing.
  const beforeSnap = query(
    `SELECT (SELECT draft::text FROM sites WHERE id='${site.siteId}')||'|'||
            (SELECT coalesce(current_publication_id,'none') FROM sites WHERE id='${site.siteId}')`,
  );
  const { createPublicationValidator } =
    await import("./publication-contract.mjs");
  await page.getByRole("button", { name: "发布", exact: true }).click();
  await page.getByText("生成不激活", { exact: false }).waitFor();
  await page.getByText("尚无快照", { exact: false }).waitFor();
  await screenshot("snap-empty");
  // A restricted draft is an explicit pre-generation rejection with the
  // closed pointer vocabulary surfaced verbatim in the UI.
  const siteForSnap = await contractFetch(base + "/sites/" + site.siteId, {
    headers: auth,
  });
  const snapDraft = (await siteForSnap.json()).draft;
  snapDraft.accessMode = "restricted";
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId + "/draft", {
        method: "PUT",
        headers: {
          ...auth,
          "If-Match": siteForSnap.headers.get("etag") ?? "",
        },
        body: JSON.stringify(snapDraft),
      })
    ).status,
    200,
  );
  await page.getByRole("button", { name: "生成快照", exact: true }).click();
  await page.getByRole("button", { name: "确认生成", exact: true }).click();
  await page.getByText("访问模式受限", { exact: false }).waitFor();
  await screenshot("snap-rejected");
  assert.equal(
    query(`SELECT count(*) FROM publications WHERE site_id='${site.siteId}'`),
    "0",
    "rejected generation must store nothing",
  );
  snapDraft.accessMode = "public";
  const siteAfterReject = await contractFetch(base + "/sites/" + site.siteId, {
    headers: auth,
  });
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId + "/draft", {
        method: "PUT",
        headers: {
          ...auth,
          "If-Match": siteAfterReject.headers.get("etag") ?? "",
        },
        body: JSON.stringify(snapDraft),
      })
    ).status,
    200,
  );
  await page.getByRole("button", { name: "生成快照", exact: true }).click();
  await page.getByRole("button", { name: "确认生成", exact: true }).click();
  await page.getByText("快照摘要（不可变）", { exact: true }).waitFor();
  await page.getByText("冻结的有效主题令牌", { exact: false }).waitFor();
  await screenshot("snap-generated");
  assert.equal(
    query(`SELECT count(*) FROM publications WHERE site_id='${site.siteId}'`),
    "1",
  );
  const snapRow = JSON.parse(
    query(
      `SELECT json_build_object('id',id,'manifest',manifest)::text FROM publications WHERE site_id='${site.siteId}'`,
    ),
  );
  const snapDetail = await contractFetch(
    base + "/sites/" + site.siteId + "/publications/" + snapRow.id,
    { headers: auth },
  );
  assert.equal(snapDetail.status, 200);
  const detailBody = await snapDetail.json();
  const verdict = createPublicationValidator().validate(detailBody.manifest);
  assert.equal(
    verdict.verdict,
    "valid",
    JSON.stringify(verdict.issues.slice(0, 5)),
  );
  assert.equal(
    detailBody.manifest.publicationId,
    snapRow.id,
    "stored and served manifests agree",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM outbox_events e JOIN core_change_audit a ON a.event_id=e.id WHERE e.project_id='project-airplm' AND e.payload->>'operation'='publication-snapshot-create' AND e.payload->'target'->>'kind'='publication_snapshot'`,
    ),
    "1",
  );
  assert.equal(
    query(
      `SELECT (SELECT draft::text FROM sites WHERE id='${site.siteId}')||'|'||
              (SELECT coalesce(current_publication_id,'none') FROM sites WHERE id='${site.siteId}')`,
    ),
    beforeSnap,
    "generation must never mutate the Site draft row or Publication pointer",
  );
  // P3-T006: real binary Worker consumes the queued business event. Hold the
  // binary until the queued UI is captured, then verify terminal stages and ZIP.
  const buildPanel = page.getByRole("region", {
    name: "候选构建",
    exact: true,
  });
  // Delay the actual collection GET to observe loading, then release it.
  let releaseBuildLoad = () => {};
  const buildGate = new Promise((resolve) => {
    releaseBuildLoad = () => resolve(undefined);
  });
  const buildPattern = "**/api/v1/sites/*/publications/*/builds*";
  await page.route(buildPattern, async (route) => {
    await buildGate;
    await route.continue();
  });
  await page.getByRole("button", { name: "概览", exact: true }).click();
  await page.getByRole("button", { name: "发布", exact: true }).click();
  await buildPanel.getByText("正在加载构建…", { exact: true }).waitFor();
  await screenshot("build-loading");
  releaseBuildLoad();
  await page.unroute(buildPattern);
  await buildPanel.getByText("尚无构建。", { exact: false }).waitFor();
  await screenshot("build-empty");
  await buildPanel
    .getByRole("button", { name: "构建此快照", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await buildPanel.getByRole("status").filter({ hasText: "排队中" }).waitFor();
  await page.waitForFunction(
    () => document.activeElement?.textContent === "刷新构建",
  );
  await screenshot("build-queued");
  const buildId = query(
    `SELECT id FROM publication_builds WHERE site_id='${site.siteId}'`,
  );
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env,
  });
  buildWorker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...env,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "3",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let workerError = "";
  buildWorker.stderr?.on("data", (chunk) => {
    workerError += chunk;
  });
  const buildOutcome = await Promise.race([
    buildPanel
      .getByRole("status")
      .filter({ hasText: "构建成功 · 请核对激活状态" })
      .waitFor({ timeout: 30000 })
      .then(() => "built"),
    once(buildWorker, "exit").then(([code]) => "worker exit " + code),
  ]);
  assert.equal(buildOutcome, "built", workerError);
  await screenshot("build-success");
  await page.route(buildPattern, (route) => route.abort(), { times: 1 });
  await buildPanel
    .getByRole("button", { name: "刷新构建", exact: true })
    .click();
  await buildPanel
    .getByText("无法连接服务，请检查网络后重试。", { exact: false })
    .waitFor();
  await screenshot("build-network-error");
  await buildPanel
    .getByRole("button", { name: "重新加载构建", exact: true })
    .click();
  await buildPanel
    .getByText("无法连接服务，请检查网络后重试。", { exact: false })
    .waitFor({ state: "hidden" });

  const built = await contractFetch(
    base + `/sites/${site.siteId}/builds/${buildId}`,
    { headers: auth },
  );
  const builtBody = await built.json();
  assert.equal(builtBody.state, "succeeded");
  assert.deepEqual(
    builtBody.history.map((/** @type {{state:string}} */ step) => step.state),
    ["queued", "resolving", "validating", "building", "succeeded"],
  );
  assert.equal(
    query(
      `SELECT count(*) FROM publication_build_artifacts WHERE build_id='${buildId}'`,
    ),
    "1",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM publication_build_inbox WHERE build_id='${buildId}'`,
    ),
    "1",
  );
  const downloadEvent = page.waitForEvent("download");
  await buildPanel
    .getByRole("button", { name: "下载候选制品", exact: true })
    .click();
  const download = await downloadEvent;
  await download.saveAs(path.join(temp, "candidate.zip"));
  assert(fs.statSync(path.join(temp, "candidate.zip")).size > 0);
  // Inject an unreadable object-store endpoint for a second real Worker process;
  // the admitted build must expose a failed candidate and offer explicit retry.
  buildWorker.kill("SIGTERM");
  await once(buildWorker, "exit");
  await buildPanel
    .getByRole("button", { name: "构建此快照", exact: true })
    .click();
  await buildPanel.getByRole("status").filter({ hasText: "排队中" }).waitFor();
  buildWorker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...env,
      AWS_ENDPOINT_URL_S3: "http://127.0.0.1:1",
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "3",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  buildWorker.stderr?.on("data", () => {});
  // Empty-resource snapshots reach artifact storage, which now fails honestly.
  await buildPanel
    .getByRole("status")
    .filter({ hasText: "构建失败" })
    .waitFor({ timeout: 30000 });
  await screenshot("build-failed");
  buildWorker.kill("SIGTERM");
  await once(buildWorker, "exit");
  buildWorker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...env,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "3",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  buildWorker.stderr?.on("data", () => {});
  await buildPanel
    .getByRole("button", { name: "重试此构建", exact: true })
    .click();
  await buildPanel
    .getByRole("status")
    .filter({ hasText: "构建成功 · 请核对激活状态" })
    .waitFor({ timeout: 30000 });
  await buildPanel.getByText("重试来源：", { exact: false }).waitFor();
  await screenshot("build-retried");
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await screenshot("build-" + width);
  }
  await page.setViewportSize({ width: 768, height: 1000 });
  await buildPanel
    .getByRole("button", { name: "下载候选制品", exact: true })
    .scrollIntoViewIfNeeded();
  await screenshot("build-mobile-artifact");
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(
    query(
      `SELECT (SELECT draft::text FROM sites WHERE id='${site.siteId}')||'|'||(SELECT coalesce(current_publication_id,'none') FROM sites WHERE id='${site.siteId}')`,
    ),
    beforeSnap,
    "build failure/retry/success never changes draft or current pointer",
  );
  console.log(
    "PASS: P3-T006 actual Worker binary + browser queue, visible stages, success pending activation, failed storage, explicit retry, download, keyboard focus and 3 responsive widths; exact snapshot and active pointer preserved.",
  );
  // The frozen manifest survives a later approval byte-for-byte.
  query(
    `INSERT INTO document_variants(document_id,locale) VALUES('q2','en');
     INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
     VALUES('q2','en',1,'w2e','Quick start','Public','[]','${kdoc}');
     UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='q2' AND locale='en';`,
  );
  assert.equal(
    query(
      `SELECT count(*) FROM publications WHERE site_id='${site.siteId}' AND manifest IS NOT DISTINCT FROM '${JSON.stringify(snapRow.manifest).replaceAll("'", "''")}'::jsonb`,
    ),
    "1",
    "later approvals must not rewrite the snapshot",
  );
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await screenshot("snap-" + width);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  // P3-T007: restricted draft reader and live expiry; all data comes from Core.
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDTkAAAAASUVORK5CYII=";
  const previewAsset = await contractFetch(
    base + "/projects/project-airplm/assets",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": "preview-browser-asset-123" },
      body: JSON.stringify({
        name: "预览素材",
        defaultAltText: "素材库说明",
        mediaType: "image/png",
        content: png,
      }),
    },
  );
  assert.equal(previewAsset.status, 201);
  const previewAssetId = (await previewAsset.json()).assetId;
  const previewBody = JSON.stringify({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "documentRef",
        id: "preview-self",
        attrs: { documentId: "q2", blockId: "preview-heading" },
      },
      {
        type: "heading",
        id: "preview-heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "固定内容与依赖" }],
      },
      {
        type: "paragraph",
        id: "preview-intro",
        content: [
          { type: "text", text: "预览固定正文与素材；保存草稿不会改变此页。" },
        ],
      },
      {
        type: "paragraph",
        id: "preview-escaped",
        content: [
          {
            type: "text",
            text: "<script>window.previewInjected=true</script>",
          },
        ],
      },
      {
        type: "callout",
        id: "preview-callout",
        attrs: { kind: "info" },
        content: [
          {
            type: "paragraph",
            id: "preview-note",
            content: [{ type: "text", text: "当前阅读已批准的精确修订。" }],
          },
        ],
      },
      {
        type: "image",
        id: "preview-image",
        attrs: { assetId: previewAssetId, altText: "预览引用覆写说明" },
      },
      {
        type: "snippetRef",
        id: "preview-snippet",
        attrs: { snippetId: "preview-snippet", revision: 1 },
      },
    ],
  });
  query(`INSERT INTO snippets(id,project_id,name) VALUES('preview-snippet','project-airplm','预览固定引用');
    INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES
    ('preview-snippet',1,'zh-CN','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"preview-snippet-text","content":[{"type":"text","text":"固定 Snippet 的批准正文"}]}]}',clock_timestamp(),'${credential.principalId}');
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
    VALUES('q2','zh-CN',2,'preview-w2','指南','Public','[]','${previewBody.replaceAll("'", "''")}');
    UPDATE document_variants SET editorial_state='approved',approved_revision=2 WHERE document_id='q2' AND locale='zh-CN';`);
  await page.getByRole("button", { name: "预览与解析", exact: true }).click();
  const previewPanel = page.getByRole("region", {
    name: "草稿预览与解析",
    exact: true,
  });
  await previewPanel.getByText("还没有草稿预览", { exact: true }).waitFor();
  assert(
    await previewPanel
      .getByRole("button", { name: "创建此预览的构建", exact: true })
      .isDisabled(),
  );
  await screenshot("preview-empty");
  const previewDraftResponse = await contractFetch(
    base + "/sites/" + site.siteId,
    { headers: auth },
  );
  const previewDraft = (await previewDraftResponse.json()).draft;
  previewDraft.accessMode = "restricted";
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId + "/draft", {
        method: "PUT",
        headers: {
          ...auth,
          "If-Match": previewDraftResponse.headers.get("etag") ?? "",
        },
        body: JSON.stringify(previewDraft),
      })
    ).status,
    200,
  );
  await previewPanel
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .click();
  await previewPanel.getByText("访问模式受限", { exact: false }).waitFor();
  await screenshot("preview-blocked");
  previewDraft.accessMode = "public";
  const restoreDraftResponse = await contractFetch(
    base + "/sites/" + site.siteId,
    { headers: auth },
  );
  assert.equal(
    (
      await contractFetch(base + "/sites/" + site.siteId + "/draft", {
        method: "PUT",
        headers: {
          ...auth,
          "If-Match": restoreDraftResponse.headers.get("etag") ?? "",
        },
        body: JSON.stringify(previewDraft),
      })
    ).status,
    200,
  );
  let releasePreview = () => {};
  const previewGate = new Promise((resolve) => {
    releasePreview = () => resolve(undefined);
  });
  const previewCreatePattern = "**/api/v1/sites/*/previews";
  await page.route(previewCreatePattern, async (route) => {
    await previewGate;
    await route.continue();
  });
  await previewPanel
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .click();
  await previewPanel.getByText("正在处理预览请求…", { exact: true }).waitFor();
  await screenshot("preview-loading");
  releasePreview();
  await previewPanel
    .getByText("解析有效 · 预览就绪", { exact: true })
    .waitFor();
  await page.unroute(previewCreatePattern);
  await previewPanel
    .getByText("预览固定正文与素材；保存草稿不会改变此页。", { exact: true })
    .waitFor();
  await previewPanel
    .getByText("固定 Snippet 的批准正文", { exact: true })
    .waitFor();
  await previewPanel
    .getByRole("img", { name: "预览引用覆写说明", exact: true })
    .waitFor();
  await page.waitForFunction(() => {
    const image = document.querySelector('img[alt="预览引用覆写说明"]');
    return (
      image instanceof HTMLImageElement &&
      image.complete &&
      image.naturalWidth > 0
    );
  });
  assert.equal(
    await page.evaluate(() => Object.hasOwn(window, "previewInjected")),
    false,
    "KDoc text must remain escaped",
  );
  await previewPanel
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .focus();
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    "重新解析并预览",
  );
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    "检查预览状态",
  );
  const reparseButton = previewPanel.getByRole("button", {
    name: "重新解析并预览",
    exact: true,
  });
  assert(await reparseButton.isEnabled());
  await reparseButton.hover();
  assert.notEqual(
    await reparseButton.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
    "rgb(248, 250, 252)",
    "primary hover must retain contrast",
  );
  await previewPanel
    .getByRole("article", { name: "快照正文" })
    .getByRole("button", { name: "指南", exact: true })
    .click();
  assert(await page.locator("#preview-block-preview-heading").isVisible());
  await screenshot("preview-ready");
  const previewRow = JSON.parse(
    query(
      `SELECT json_build_object('id',id,'publication',publication_id)::text FROM site_previews WHERE site_id='${site.siteId}' ORDER BY created_at DESC LIMIT 1`,
    ),
  );
  const previewURL =
    base + "/sites/" + site.siteId + "/previews/" + previewRow.id;
  const previewResponse = await contractFetch(previewURL, { headers: auth });
  assert.equal(previewResponse.status, 200);
  const previewJSON = await previewResponse.json();
  assert.equal(
    createPublicationValidator().validate(previewJSON.snapshot.manifest)
      .verdict,
    "valid",
  );
  await previewPanel
    .getByRole("button", { name: "创建此预览的构建", exact: true })
    .click();
  await previewPanel.getByText("已创建构建", { exact: false }).waitFor();
  assert.equal(
    query(
      `SELECT publication_id FROM publication_builds WHERE publication_id='${previewRow.publication}'`,
    ),
    previewRow.publication,
  );
  const previewReadPattern = "**/api/v1/sites/*/previews/" + previewRow.id;
  await page.route(previewReadPattern, (route) => route.abort());
  await previewPanel
    .getByRole("button", { name: "检查预览状态", exact: true })
    .click();
  await previewPanel
    .getByText("当前预览尚未重新验证", { exact: false })
    .waitFor();
  assert(
    await previewPanel
      .getByRole("button", { name: "创建此预览的构建", exact: true })
      .isDisabled(),
  );
  await screenshot("preview-network-error");
  await page.unroute(previewReadPattern);
  await previewPanel
    .getByRole("button", { name: "检查预览状态", exact: true })
    .click();
  await previewPanel
    .getByText("解析有效 · 预览就绪", { exact: true })
    .waitFor();
  const assetMeta = await contractFetch(base + "/assets/" + previewAssetId, {
    headers: auth,
  });
  assert.equal(
    (
      await contractFetch(base + "/assets/" + previewAssetId, {
        method: "PATCH",
        headers: { ...auth, "If-Match": assetMeta.headers.get("etag") ?? "" },
        body: JSON.stringify({ defaultAltText: "素材说明已更新" }),
      })
    ).status,
    200,
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await previewPanel
    .getByText("草稿预览已过期，请重新解析", { exact: true })
    .waitFor();
  assert(
    await previewPanel
      .getByRole("button", { name: "创建此预览的构建", exact: true })
      .isDisabled(),
  );
  assert.equal(
    (
      await contractFetch(previewURL + "/builds", {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": "preview-browser-stale-123" },
        body: "{}",
      })
    ).status,
    409,
  );
  await screenshot("preview-stale");
  await previewPanel
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .click();
  await previewPanel
    .getByText("解析有效 · 预览就绪", { exact: true })
    .waitFor();
  assert.notEqual(
    query(
      `SELECT id FROM site_previews WHERE site_id='${site.siteId}' ORDER BY created_at DESC LIMIT 1`,
    ),
    previewRow.id,
  );
  // Reparse failure must retain the old read-only view without build eligibility.
  const forBlocked = await contractFetch(base + "/sites/" + site.siteId, {
    headers: auth,
  });
  previewDraft.accessMode = "restricted";
  await contractFetch(base + "/sites/" + site.siteId + "/draft", {
    method: "PUT",
    headers: { ...auth, "If-Match": forBlocked.headers.get("etag") ?? "" },
    body: JSON.stringify(previewDraft),
  });
  await previewPanel
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .click();
  await previewPanel.getByText("访问模式受限", { exact: false }).waitFor();
  assert(
    await previewPanel
      .getByRole("button", { name: "创建此预览的构建", exact: true })
      .isDisabled(),
  );
  await previewPanel
    .getByText("预览固定正文与素材；保存草稿不会改变此页。", { exact: true })
    .waitFor();
  await screenshot("preview-failed-refresh");
  const forUnblocked = await contractFetch(base + "/sites/" + site.siteId, {
    headers: auth,
  });
  previewDraft.accessMode = "public";
  await contractFetch(base + "/sites/" + site.siteId + "/draft", {
    method: "PUT",
    headers: { ...auth, "If-Match": forUnblocked.headers.get("etag") ?? "" },
    body: JSON.stringify(previewDraft),
  });
  await previewPanel
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .click();
  await previewPanel
    .getByText("解析有效 · 预览就绪", { exact: true })
    .waitFor();
  await previewPanel.getByLabel("预览语言", { exact: true }).selectOption("en");
  await screenshot("preview-locale");
  await previewPanel
    .getByLabel("预览语言", { exact: true })
    .selectOption("zh-CN");
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await screenshot("preview-" + width);
  }
  await previewPanel
    .getByRole("button", { name: "切换移动预览", exact: true })
    .click();
  await screenshot("preview-mobile");
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(
    query(
      `SELECT coalesce(current_publication_id,'none') FROM sites WHERE id='${site.siteId}'`,
    ),
    "none",
  );
  console.log(
    "PASS: P3-T007 real preview reader, fixed Snippet/PNG and AltText, escaped text, empty/loading/blocking/error/expiry/reparse, guarded exact build, language/keyboard/mobile and 3 widths; current pointer unchanged.",
  );
  // P3-T011: public-access Audience risk confirmation. The frozen rule keeps
  // Audience a label: the exposure report derives from the same funnel as the
  // snapshot gate, only a Project administrator confirms, and any scope growth
  // outdates the stored attestation before the next generation.
  query(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('access-doc1','project-airplm','p3s1','a1'),('access-doc2','project-airplm','p3s1','a2');
   INSERT INTO document_variants(document_id,locale) VALUES('access-doc1','zh-CN'),('access-doc2','zh-CN');
   INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
    ('access-doc1','zh-CN',1,'aw1','客户专属指南','Customer','[]','${kdoc}'),
    ('access-doc2','zh-CN',1,'aw2','合作伙伴指南','Partner','[]','${kdoc}');
   UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('access-doc1','access-doc2');
   -- The Site's saved scope is the 管理员指南 Collection, so the exposure
   -- documents must join it to enter the resolution identity set.
   INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES('p3s1','p3c1','access-doc1',false),('p3s1','p3c1','access-doc2',false);`);
  await openAs("sites?siteId=" + site.siteId);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "访问与鉴权", exact: true }).click();
  await page.getByText("待确认的匿名可读范围", { exact: true }).waitFor();
  await page.getByText("客户专属指南", { exact: true }).waitFor();
  await page.getByText("合作伙伴指南", { exact: true }).first().waitFor();
  await screenshot("access-risk");
  await page
    .getByRole("button", { name: "确认公开风险", exact: true })
    .first()
    .click();
  const accessDialog = page.getByRole("dialog", {
    name: "确认公开访问风险",
  });
  await accessDialog.waitFor();
  await screenshot("access-confirm-dialog");
  await accessDialog.getByRole("checkbox").check();
  await accessDialog
    .getByRole("button", { name: "确认公开风险", exact: true })
    .click();
  await page
    .getByText("公开风险确认已记录", { exact: false })
    .first()
    .waitFor();
  await screenshot("access-confirmed");
  // The relaxed gate is observable live: the same sources now snapshot.
  const relaxed = await contractFetch(
    base + "/sites/" + site.siteId + "/publications",
    {
      method: "POST",
      headers: {
        ...auth,
        "Idempotency-Key": "access-browser-snap-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    },
  );
  assert.equal(relaxed.status, 201);
  assert.equal(
    query(
      `SELECT coalesce(current_publication_id,'none') FROM sites WHERE id='${site.siteId}'`,
    ),
    "none",
  );
  // A later approved non-Public document outdates the stored confirmation.
  query(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('access-doc3','project-airplm','p3s1','a3');
   INSERT INTO document_variants(document_id,locale) VALUES('access-doc3','zh-CN');
   INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
    ('access-doc3','zh-CN',1,'aw3','内部运维手册','Internal','[]','${kdoc}');
   UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='access-doc3';
   INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES('p3s1','p3c1','access-doc3',false);`);
  // The detail view has no refresh control; switching tabs remounts the
  // access panel and re-derives the exposure from current Core state.
  await page.getByRole("button", { name: "概览", exact: true }).click();
  await page.getByRole("button", { name: "访问与鉴权", exact: true }).click();
  await page
    .getByText("受众范围已变化，原确认不再适用", { exact: true })
    .waitFor();
  await page.getByText("内部运维手册", { exact: true }).waitFor();
  await screenshot("access-stale");
  const staleGate = await contractFetch(
    base + "/sites/" + site.siteId + "/publications",
    {
      method: "POST",
      headers: {
        ...auth,
        "Idempotency-Key": "access-browser-snap-02",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    },
  );
  assert.equal(staleGate.status, 422);
  await page
    .getByRole("button", { name: "重新确认公开风险", exact: true })
    .click();
  await accessDialog.waitFor();
  await accessDialog.getByRole("checkbox").check();
  await accessDialog
    .getByRole("button", { name: "确认公开风险", exact: true })
    .click();
  await page.getByText("已确认当前匿名可读范围", { exact: true }).waitFor();
  assert.equal(
    query(
      `SELECT jsonb_array_length(covered) FROM site_audience_confirmations WHERE site_id='${site.siteId}'`,
    ),
    "3",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM site_audience_confirmations WHERE site_id='${site.siteId}'`,
    ),
    "1",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM core_change_audit a JOIN outbox_events e ON e.id=a.event_id
       WHERE e.payload->'target'->>'kind'='site_audience_confirmation' AND e.project_id='project-airplm'`,
    ),
    "2",
  );
  // A non-administrator owner reads the risk but can never confirm it.
  const accessSite = await contractFetch(
    base + "/projects/project-airplm/sites",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": "access-browser-site-01" },
      body: JSON.stringify({
        name: "访问确认站点",
        template: "help-center",
        ownerUserId: "site-viewer",
      }),
    },
  );
  assert.equal(accessSite.status, 201);
  const accessSiteId = (await accessSite.json()).siteId;
  const ownerSourceEtag = (
    await contractFetch(base + "/sites/" + accessSiteId + "/sources", {
      headers: { ...auth },
    })
  ).headers.get("etag");
  assert.equal(
    (
      await contractFetch(base + "/sites/" + accessSiteId + "/sources", {
        method: "PUT",
        headers: { ...auth, "If-Match": ownerSourceEtag ?? "" },
        body: JSON.stringify({
          sources: [
            {
              kind: "space",
              label: "全部指南",
              spaceId: "p3s1",
              collectionId: null,
            },
          ],
        }),
      })
    ).status,
    200,
  );
  await openAs("sites?siteId=" + accessSiteId, viewer.bearerToken);
  await page
    .getByRole("heading", { name: "访问确认站点", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "访问与鉴权", exact: true }).click();
  await page.getByText("待确认的匿名可读范围", { exact: true }).waitFor();
  await page
    .getByText("公开风险确认仅限项目管理员；站点负责人身份不能替代此确认。", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "确认公开风险", exact: true })
      .count(),
    0,
  );
  await screenshot("access-owner-readonly");
  await openAs("sites?siteId=" + site.siteId, viewer.bearerToken);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "访问与鉴权", exact: true }).click();
  await page.getByText("当前账号无访问权限", { exact: true }).waitFor();
  await screenshot("access-forbidden");
  await openAs("sites?siteId=" + site.siteId);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "访问与鉴权", exact: true }).click();
  await page.getByText("已确认当前匿名可读范围", { exact: true }).waitFor();
  for (const width of [1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(150);
    await screenshot("access-" + width);
  }
  await page.setViewportSize({ width: 375, height: 800 });
  await page.waitForTimeout(150);
  await screenshot("access-mobile");
  await page.setViewportSize({ width: 1440, height: 1000 });
  beforeNav = query(
    `SELECT (SELECT count(*) FROM spaces)||'|'||(SELECT count(*) FROM collections)||'|'||
            (SELECT count(*) FROM documents)||'|'||(SELECT count(*) FROM collection_documents)`,
  );
  console.log(
    "PASS: P3-T011 exposure report with titles and classifications, explicit acknowledgment dialog, administrator-only confirmation, live gate relaxation (201) and staleness re-422, derived re-confirmation with one row/two events, non-admin owner read-only and viewer 403; screenshots cannot prove admission or transaction atomicity.",
  );
  // P3-T008: exact candidate comparison, explicit confirmation, concurrency
  // refusal, queue-time auto intent, warnings and the actual binary Worker.
  await openAs("sites?siteId=" + site.siteId);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "发布", exact: true }).click();
  await page.getByRole("button").filter({ hasText: snapRow.id }).click();
  await buildPanel.getByRole("button").filter({ hasText: buildId }).click();
  const activationPanel = page.getByRole("region", {
    name: "发布详情与激活",
    exact: true,
  });
  await activationPanel
    .getByText("加载比较后核对差异，再确认激活。", { exact: true })
    .waitFor();
  await screenshot("activate-empty");
  let releaseActivation = () => {};
  const activationGate = new Promise((resolve) => {
    releaseActivation = () => resolve(undefined);
  });
  const activationPattern = "**/api/v1/sites/*/builds/*/activation";
  await page.route(
    activationPattern,
    async (route) => {
      await activationGate;
      await route.continue();
    },
    { times: 1 },
  );
  await activationPanel
    .getByRole("button", { name: "比较当前与候选", exact: true })
    .click();
  await activationPanel
    .getByRole("button", { name: "正在比较…", exact: true })
    .waitFor();
  await screenshot("activate-loading");
  releaseActivation();
  await activationPanel
    .getByText("尚无线上 Publication", { exact: true })
    .waitFor();
  await screenshot("activate-comparison");
  const activationTrigger = activationPanel.getByRole("button", {
    name: "激活此候选",
    exact: true,
  });
  await activationTrigger.focus();
  await page.keyboard.press("Enter");
  const activationDialog = page.getByRole("dialog", {
    name: "确认激活 Publication",
    exact: true,
  });
  await activationDialog.waitFor();
  await screenshot("activate-confirm-dialog");
  await page.keyboard.press("Escape");
  await activationDialog.waitFor({ state: "hidden" });
  assert(
    await activationTrigger.evaluate((el) => el === document.activeElement),
  );
  // A competing successful activation invalidates the displayed comparison.
  const otherBuild = query(
    `SELECT id FROM publication_builds WHERE site_id='${site.siteId}' AND state='succeeded' AND id<>'${buildId}' ORDER BY id LIMIT 1`,
  );
  const otherComparison = await contractFetch(
    base + `/sites/${site.siteId}/builds/${otherBuild}/activation`,
    { headers: auth },
  );
  assert.equal(otherComparison.status, 200);
  const otherBody = await otherComparison.json();
  const otherActivation = await contractFetch(
    base + `/sites/${site.siteId}/builds/${otherBuild}/activation`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        comparisonToken: otherBody.comparisonToken,
        confirmed: true,
      }),
    },
  );
  assert.equal(otherActivation.status, 201);
  await activationTrigger.click();
  await activationDialog
    .getByRole("button", { name: "确认激活", exact: true })
    .click();
  await activationPanel.getByRole("alert").waitFor();
  await screenshot("activate-stale-failure");
  assert.equal(
    query(
      `SELECT build_id FROM site_activation_heads WHERE site_id='${site.siteId}'`,
    ),
    otherBuild,
  );
  await activationPanel
    .getByRole("button", { name: "比较当前与候选", exact: true })
    .click();
  await activationPanel.getByText("当前线上", { exact: true }).waitFor();
  for (const width of [1024, 768, 375]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await activationPanel.scrollIntoViewIfNeeded();
    await screenshot("activate-" + width);
    if (width === 375) {
      await activationPanel
        .getByRole("button", { name: "激活此候选", exact: true })
        .scrollIntoViewIfNeeded();
      await screenshot("activate-375-action");
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await activationPanel
    .getByRole("button", { name: "激活此候选", exact: true })
    .click();
  await activationDialog
    .getByRole("button", { name: "确认激活", exact: true })
    .click();
  await activationPanel
    .getByText("激活成功，线上指针已切换至精确成功候选。", { exact: true })
    .waitFor();
  await screenshot("activate-success");
  assert.equal(
    query(
      `SELECT build_id FROM site_activation_heads WHERE site_id='${site.siteId}'`,
    ),
    buildId,
  );
  // Old immutable snapshot contains warnings: explicit queue intent may not hide them.
  assert(
    Number(
      query(
        `SELECT jsonb_array_length(warnings) FROM publication_builds WHERE id='${buildId}'`,
      ),
    ) > 0,
  );
  await buildPanel.getByRole("checkbox").check();
  await screenshot("activate-auto-selected");
  await buildPanel
    .getByRole("button", { name: "构建此快照", exact: true })
    .click();
  for (let i = 0; i < 100; i++) {
    if (
      query(
        `SELECT count(*) FROM publication_build_intents WHERE site_id='${site.siteId}' AND auto_activate AND status='warnings'`,
      ) === "1"
    )
      break;
    await page.waitForTimeout(100);
  }
  assert.equal(
    query(
      `SELECT count(*) FROM publication_build_intents WHERE site_id='${site.siteId}' AND auto_activate AND status='warnings'`,
    ),
    "1",
  );
  await buildPanel
    .getByRole("button", { name: "刷新构建", exact: true })
    .click();
  const warningBuild = query(
    `SELECT id FROM publication_build_intents WHERE site_id='${site.siteId}' AND auto_activate AND status='warnings'`,
  );
  await buildPanel
    .getByRole("button")
    .filter({ hasText: warningBuild })
    .click();
  await activationPanel
    .getByRole("button", { name: "比较当前与候选", exact: true })
    .click();
  await activationPanel
    .getByText("存在告警，保留候选等待显式确认", { exact: true })
    .waitFor();
  await screenshot("activate-auto-warnings");
  assert.equal(
    query(
      `SELECT build_id FROM site_activation_heads WHERE site_id='${site.siteId}'`,
    ),
    buildId,
  );
  // A new empty Site is a real zero-warning publication, with opt-in captured
  // before the binary Worker processes it. No mock response authorizes activation.
  const autoSiteResponse = await contractFetch(
    base + "/projects/project-airplm/sites",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        name: "自动激活验收站点",
        template: "blank",
        ownerUserId: credential.principalId,
      }),
    },
  );
  assert.equal(autoSiteResponse.status, 201);
  const autoSite = await autoSiteResponse.json();
  await openAs("sites?siteId=" + autoSite.siteId);
  await page
    .getByRole("heading", { name: "自动激活验收站点", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "发布", exact: true }).click();
  await page.getByRole("button", { name: "生成快照", exact: true }).click();
  await page.getByRole("button", { name: "确认生成", exact: true }).click();
  await buildPanel.getByRole("checkbox").check();
  await buildPanel
    .getByRole("button", { name: "构建此快照", exact: true })
    .click();
  for (let i = 0; i < 100; i++) {
    if (
      query(
        `SELECT count(*) FROM publication_build_intents WHERE site_id='${autoSite.siteId}' AND status='activated'`,
      ) === "1"
    )
      break;
    await page.waitForTimeout(100);
  }
  assert.equal(
    query(
      `SELECT count(*) FROM publication_build_intents WHERE site_id='${autoSite.siteId}' AND status='activated'`,
    ),
    "1",
  );
  await buildPanel
    .getByRole("button", { name: "刷新构建", exact: true })
    .click();
  await activationPanel
    .getByRole("button", { name: "比较当前与候选", exact: true })
    .click();
  await activationPanel.getByText("已自动激活", { exact: true }).waitFor();
  await screenshot("activate-auto-success");
  await page.getByRole("button", { name: "主题", exact: true }).click();
  await page.getByText("与线上 Publication", { exact: false }).waitFor();
  await page
    .getByText("与线上 Publication", { exact: false })
    .scrollIntoViewIfNeeded();
  await screenshot("activate-theme-baseline");

  console.log(
    "PASS: P3-T008 actual Core/Worker/browser candidate comparison, loading/empty, keyboard modal focus, stale confirmation refusal, explicit switch, auto opt-in, warning block, zero-warning auto success and responsive 1024/768/375.",
  );

  // P3-T009: history is a separate workflow over exact retained artifacts.
  const retainedRiskSnapshot = await relaxed.json();
  const retainedBuildResponse = await contractFetch(
    base +
      `/sites/${site.siteId}/publications/${retainedRiskSnapshot.publicationId}/builds`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ retryOf: null }),
    },
  );
  assert.equal(retainedBuildResponse.status, 201);
  const rollbackBuild = (await retainedBuildResponse.json()).buildId;
  for (let i = 0; i < 100; i++) {
    if (
      query(
        `SELECT state FROM publication_builds WHERE id='${rollbackBuild}'`,
      ) === "succeeded"
    )
      break;
    await page.waitForTimeout(100);
  }
  assert.equal(
    query(`SELECT state FROM publication_builds WHERE id='${rollbackBuild}'`),
    "succeeded",
  );
  await openAs("sites?siteId=" + accessSiteId);
  await page
    .getByRole("heading", { name: "访问确认站点", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "发布", exact: true }).click();
  const historyPanel = page.getByRole("region", {
    name: "发布历史与回滚",
    exact: true,
  });
  await historyPanel.getByText("尚无构建发布历史。", { exact: true }).waitFor();
  await screenshot("rollback-empty");
  await openAs("sites?siteId=" + site.siteId);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  let releaseHistory = () => {};
  const historyGate = new Promise((resolve) => {
    releaseHistory = () => resolve(undefined);
  });
  await page.route(
    "**/api/v1/sites/*/history",
    async (route) => {
      await historyGate;
      await route.continue();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "发布", exact: true }).click();
  await historyPanel.getByText("正在加载发布历史…", { exact: true }).waitFor();
  await screenshot("rollback-loading");
  releaseHistory();
  const historyTarget = historyPanel.getByRole("article", {
    name: `历史制品 ${rollbackBuild}`,
    exact: true,
  });
  await historyTarget.waitFor();
  await screenshot("rollback-history");
  const rollbackCompareTrigger = historyTarget.getByRole("button", {
    name: "比较并回滚此制品",
    exact: true,
  });
  await rollbackCompareTrigger.click();
  await historyPanel
    .getByRole("heading", { name: "回滚快照差异审查", exact: true })
    .waitFor();
  await historyPanel
    .getByText("访问配置或内容分类有变化，回滚前必须额外确认。", {
      exact: false,
    })
    .waitFor();
  await screenshot("rollback-comparison");
  const rollbackTrigger = historyPanel.getByRole("button", {
    name: "重新激活历史制品",
    exact: true,
  });
  await rollbackTrigger.focus();
  await page.keyboard.press("Enter");
  const rollbackDialog = page.getByRole("dialog", {
    name: "确认回滚历史制品",
    exact: true,
  });
  await rollbackDialog.waitFor();
  assert(
    await rollbackDialog
      .getByRole("button", { name: "确认回滚", exact: true })
      .isDisabled(),
  );
  await page.keyboard.press("Shift+Tab");
  assert(
    await rollbackDialog.evaluate((el) => el.contains(document.activeElement)),
  );
  await screenshot("rollback-confirm-policy");
  await page.keyboard.press("Escape");
  await rollbackDialog.waitFor({ state: "hidden" });
  assert(await rollbackTrigger.evaluate((el) => el === document.activeElement));
  // Actual competing activation invalidates the exact displayed rollback token.
  const competitorComparison = await contractFetch(
    base + `/sites/${site.siteId}/builds/${otherBuild}/activation`,
    { headers: auth },
  );
  assert.equal(competitorComparison.status, 200);
  const competitorBody = await competitorComparison.json();
  const competitor = await contractFetch(
    base + `/sites/${site.siteId}/builds/${otherBuild}/activation`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        comparisonToken: competitorBody.comparisonToken,
        confirmed: true,
      }),
    },
  );
  assert.equal(competitor.status, 201);
  await rollbackTrigger.click();
  await rollbackDialog.getByRole("checkbox").check();
  await rollbackDialog
    .getByRole("button", { name: "确认回滚", exact: true })
    .click();
  await historyPanel.getByRole("alert").waitFor();
  await screenshot("rollback-conflict");
  assert.equal(
    query(
      `SELECT build_id FROM site_activation_heads WHERE site_id='${site.siteId}'`,
    ),
    otherBuild,
  );
  await rollbackCompareTrigger.click();
  await rollbackTrigger.waitFor();
  for (const width of [1440, 900, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await historyPanel.scrollIntoViewIfNeeded();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    await screenshot(`rollback-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await rollbackTrigger.click();
  await rollbackDialog.getByRole("checkbox").check();
  await rollbackDialog
    .getByLabel("回滚原因（选填，最多 500 字）")
    .fill("浏览器历史回滚验收");
  // Lose the HTTP success after the real transaction commits; retry must replay
  // the same key/body, freeze optional input and append no duplicate history.
  await page.route(
    "**/api/v1/sites/*/builds/*/rollback",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      await route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "urn:docfabric:problem:storage-unavailable",
          title: "Object storage unavailable",
          status: 503,
          code: "STORAGE_UNAVAILABLE",
          traceId: "lost-response-test",
        }),
      });
    },
    { times: 1 },
  );
  await rollbackDialog
    .getByRole("button", { name: "确认回滚", exact: true })
    .click();
  await historyPanel.getByRole("alert").waitFor();
  assert.equal(
    query(
      `SELECT count(*) FROM publication_rollbacks WHERE site_id='${site.siteId}'`,
    ),
    "1",
  );
  await screenshot("rollback-uncertain-response");
  await rollbackTrigger.click();
  assert(await rollbackDialog.getByRole("textbox").isDisabled());
  // A post-commit Site refresh failure must be handled separately from the
  // successful rollback, with no unhandled rejection or second transaction.
  await page.route(`**/api/v1/sites/${site.siteId}`, (route) => route.abort(), {
    times: 1,
  });
  await rollbackDialog
    .getByRole("button", { name: "确认回滚", exact: true })
    .click();
  await page
    .getByText("回滚已完成，但无法刷新快照区的线上指针；请重新加载。", {
      exact: true,
    })
    .waitFor();
  await screenshot("rollback-refresh-failure");
  await historyPanel
    .getByText("回滚成功，已复用历史制品并追加切换记录。", { exact: true })
    .waitFor();
  assert.equal(
    query(
      `SELECT build_id FROM site_activation_heads WHERE site_id='${site.siteId}'`,
    ),
    rollbackBuild,
  );
  assert.equal(
    query(
      `SELECT count(*) FROM publication_rollbacks WHERE site_id='${site.siteId}'`,
    ),
    "1",
  );
  await screenshot("rollback-success");
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await historyPanel.waitFor();
  await page.waitForFunction(
    (expected) =>
      Array.from(document.querySelectorAll("p")).some(
        (el) =>
          el.textContent?.includes("生成不激活") &&
          el.textContent.includes(expected),
      ),
    retainedRiskSnapshot.publicationId,
  );
  await page
    .getByText("回滚已完成，但无法刷新快照区的线上指针；请重新加载。", {
      exact: true,
    })
    .waitFor({ state: "hidden" });
  await screenshot("rollback-refresh-recovered");
  // Network error UI uses a transport failure; authorization and missing physical
  // artifacts are separately proven against live Core/storage in integration.
  await page.route("**/api/v1/sites/*/history", (route) => route.abort(), {
    times: 1,
  });
  await historyPanel
    .getByRole("button", { name: "刷新发布历史", exact: true })
    .click();
  await historyPanel.getByRole("alert").waitFor();
  await screenshot("rollback-network-error");
  await historyPanel
    .getByRole("button", { name: "刷新发布历史", exact: true })
    .click();
  await historyTarget.waitFor();
  console.log(
    "PASS: P3-T009 live history empty/loading, exact comparison, Audience secondary confirmation, keyboard focus trap/restore, actual stale-head refusal, rollback success/append-only record, transport error recovery and 1440/900/390 widths.",
  );

  // Viewer admission matches the sources read: the whole tab is refused.
  await openAs("sites?siteId=" + site.siteId, viewer.bearerToken);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "导航", exact: true }).click();
  await page.getByText("当前账号无访问权限", { exact: true }).waitFor();
  await screenshot("nav-forbidden");
  await page.getByRole("button", { name: "主题", exact: true }).click();
  await page.getByText("当前账号无访问权限", { exact: true }).waitFor();
  await screenshot("theme-forbidden");
  await page.getByRole("button", { name: "发布", exact: true }).click();
  await page.getByText("当前账号无访问权限", { exact: true }).waitFor();
  await screenshot("snap-forbidden");
  await screenshot("build-forbidden");
  await screenshot("activate-forbidden");
  await screenshot("rollback-forbidden");
  await page.getByRole("button", { name: "预览与解析", exact: true }).click();
  await page.getByText("当前账号无权执行此操作。", { exact: true }).waitFor();
  assert.equal(
    await page.getByRole("article", { name: "快照正文" }).count(),
    0,
  );
  await screenshot("preview-forbidden");
  await openAs("sites?siteId=" + site.siteId);
  await page
    .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "导航", exact: true }).click();
  await page.getByText("其他页面保存", { exact: true }).first().waitFor();
  assert.equal(
    query(
      `SELECT (SELECT count(*) FROM spaces)||'|'||(SELECT count(*) FROM collections)||'|'||
              (SELECT count(*) FROM documents)||'|'||(SELECT count(*) FROM collection_documents)`,
    ),
    beforeNav,
    "navigation editing must never mutate Space structure or content",
  );
  await openAs("sites", outsider.bearerToken);
  await page.getByText("无法打开发布站点", { exact: true }).waitFor();
  await screenshot("masked-404");
  await page.goto(frontendBase + "/#/project/airplm/sites");
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .first()
    .click();
  await page.getByLabel("API 地址").fill("http://127.0.0.1:1/api/v1");
  await page.getByLabel("Bearer 凭证").fill("unreachable-site-probe");
  await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  await page.getByText("无法打开发布站点", { exact: true }).waitFor();
  await screenshot("network-error");
  // P3-T012: only explicit deactivation changes accessibility. The settings
  // tab presents the lifecycle card, the danger-zone dialog demands an exact
  // acknowledgment, and the state flips without touching any other row.
  {
    await openAs("sites?siteId=" + site.siteId);
    await page
      .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page
      .getByRole("region", { name: "站点生命周期与在线状态" })
      .waitFor();
    await page.getByText("正常 (Active)", { exact: true }).waitFor();
    await page.getByText("● 已启用 (Serving)", { exact: true }).waitFor();
    await page
      .getByText("边界说明：停用线上服务仅暂停线上访问", { exact: false })
      .waitFor();
    const deactivateEntry = page.getByRole("button", {
      name: "停用线上服务…",
    });
    assert(await deactivateEntry.isEnabled());
    await shot12("settings-serving");
    // The dialog contains focus and Esc leaves everything unchanged.
    await deactivateEntry.click();
    const deactivationDialog = page.getByRole("dialog", {
      name: "停用线上服务",
    });
    await deactivationDialog.waitFor();
    await shot12("deactivate-dialog");
    await page.keyboard.press("Escape");
    await deactivationDialog.waitFor({ state: "hidden" });
    await page.getByText("● 已启用 (Serving)", { exact: true }).waitFor();
    assert.equal(
      query(`SELECT serving_state FROM sites WHERE id='${site.siteId}'`),
      "serving",
    );
    // A viewer without admission never sees an enabled entry.
    await openAs("sites?siteId=" + site.siteId, viewer.bearerToken);
    await page
      .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page
      .getByRole("region", { name: "站点生命周期与在线状态" })
      .waitFor();
    assert(
      await page.getByRole("button", { name: "停用线上服务…" }).isDisabled(),
    );
    await shot12("settings-viewer-disabled");
    // The administrator confirms with an optional reason; the record is the
    // only state change and the entry collapses after one deactivation.
    await openAs("sites?siteId=" + site.siteId);
    await page
      .getByRole("heading", { name: "P3 真实帮助中心", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page
      .getByRole("region", { name: "站点生命周期与在线状态" })
      .waitFor();
    await page.getByRole("button", { name: "停用线上服务…" }).click();
    await deactivationDialog.waitFor();
    await deactivationDialog.getByRole("checkbox").check();
    await deactivationDialog.getByLabel(/停用原因/).fill("浏览器验收显式停用");
    await deactivationDialog
      .getByRole("button", { name: "确认停用", exact: true })
      .click();
    await page.getByText("● 已停用 (Deactivated)", { exact: true }).waitFor();
    await page
      .getByText(
        "线上访问服务已停用；历史 Publication 记录与编校数据保持不变。",
      )
      .waitFor();
    await page.getByText("原因：浏览器验收显式停用").waitFor();
    assert(
      await page.getByRole("button", { name: "停用线上服务…" }).isDisabled(),
    );
    await shot12("settings-deactivated");
    await page.setViewportSize({ width: 768, height: 1000 });
    await page
      .getByRole("region", { name: "站点生命周期与在线状态" })
      .waitFor();
    await shot12("settings-deactivated-768");
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.equal(
      query(`SELECT serving_state FROM sites WHERE id='${site.siteId}'`),
      "deactivated",
    );
    assert.equal(
      query(
        `SELECT count(*) FROM site_deactivations WHERE site_id='${site.siteId}'`,
      ),
      "1",
    );
    assert.equal(
      query(
        `SELECT count(*) FROM outbox_events WHERE payload->>'operation'='site-deactivate' AND payload->>'projectId'='project-airplm'`,
      ),
      "2",
    );
  }
  // P3-T013: the first-use onboarding derives every step from real Core
  // resources. On the established project the script independently mirrors the
  // frozen derivation from the same contract reads and asserts the UI matches
  // whatever Core actually reports; a fresh project then drives the takeover,
  // skip persistence, pause/resume, deep links and the deactivated-site and
  // partial-activation honest states.
  {
    // Bootstrap repair (necessary associated change, reason recorded in the
    // T013 evidence): the SQL seeds at :678/:1445/:1835/:1892 created document
    // variants without WorkingCopy rows, so listProjectDocuments (whose
    // representation joins working copies) answered variants:[] and violated
    // the Document schema minItems on every full-list read. No earlier segment
    // reads that list after seeding; the onboarding derivation is the first
    // legitimate reader. Seeding API-equivalent WorkingCopy rows (title equal
    // to the document id, Public audience, empty KDoc body) restores contract
    // validity without changing any frozen assertion: navigation labels fall
    // back to WorkingCopy titles that equal the identity, and the pinned
    // funnel reads revisions only.
    query(
      `INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body)
       SELECT v.document_id,v.locale,'onboard-wc-'||v.document_id||'-'||v.locale,v.document_id,'Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb
       FROM document_variants v
       ON CONFLICT (document_id,locale) DO NOTHING`,
    );
    /** @param {unknown} node @returns {boolean} */
    const hasAssetRef = (node) => {
      if (Array.isArray(node)) return node.some((n) => hasAssetRef(n));
      if (node && typeof node === "object") {
        const shape =
          /** @type {{type?: string; attrs?: {assetId?: unknown}; content?: unknown}} */ (
            node
          );
        if (
          (shape.type === "image" || shape.type === "attachment") &&
          shape.attrs &&
          typeof shape.attrs.assetId === "string" &&
          shape.attrs.assetId !== ""
        )
          return true;
        return hasAssetRef(shape.content);
      }
      return false;
    };
    const listAll = async (/** @type {string} */ p) => {
      const res = await contractFetch(base + p, { headers: auth });
      assert.equal(res.status, 200, p);
      return (await res.json()).items;
    };
    const spaces = await listAll("/projects/project-airplm/spaces?limit=100");
    const docs = await listAll("/projects/project-airplm/documents?limit=100");
    const sites = await listAll("/projects/project-airplm/sites?limit=100");
    let assetFound = false;
    for (const d of docs.slice(0, 10)) {
      const draft = await contractFetch(
        base +
          `/documents/${d.documentId}/draft?locale=${encodeURIComponent("zh-CN")}`,
        { headers: auth },
      );
      if (!draft.ok) continue;
      if (hasAssetRef((await draft.json()).body)) {
        assetFound = true;
        break;
      }
    }
    const approved = docs.some((/** @type {any} */ d) =>
      d.variants.some((/** @type {any} */ v) => v.approvedRevision !== null),
    );
    const mainSite = sites[0];
    const config = await Promise.all([
      contractFetch(base + `/sites/${mainSite.siteId}/sources`, {
        headers: auth,
      }),
      contractFetch(base + `/sites/${mainSite.siteId}/navigation`, {
        headers: auth,
      }),
      contractFetch(base + `/sites/${mainSite.siteId}/theme`, {
        headers: auth,
      }),
      contractFetch(base + `/sites/${mainSite.siteId}/previews`, {
        headers: auth,
      }),
      listAll(`/sites/${mainSite.siteId}/publications?limit=100`),
    ]);
    const themeTokens = config[2].ok
      ? Object.values((await config[2].json()).overrides).filter(
          (v) => v !== null,
        ).length
      : 0;
    const sourceCount = config[0].ok
      ? (await config[0].json()).sources.length
      : 0;
    const navCount = config[1].ok ? (await config[1].json()).nodes.length : 0;
    const previewCount = config[3].ok
      ? (await config[3].json()).items.length
      : 0;
    const expectedDone =
      1 +
      (spaces.length > 0 ? 1 : 0) +
      (docs.length > 0 ? 1 : 0) +
      (assetFound ? 1 : 0) +
      (approved ? 1 : 0) +
      (sites.length > 0 ? 1 : 0) +
      (sourceCount > 0 && navCount > 0 ? 1 : 0) +
      (themeTokens > 0 ? 1 : 0) +
      (previewCount > 0 ? 1 : 0) +
      (mainSite.currentPublicationId !== null ? 1 : 0);
    await openAs("overview");
    await page.getByTestId("overview-stat-documents").waitFor();
    // The derivation settles the entry decision; the hidden settled marker
    // only renders once the aggregate has been computed from real reads.
    await page.getByTestId("onboarding-settled").waitFor({ state: "attached" });
    const entry = page.getByTestId("onboarding-entry");
    if (expectedDone === 10) {
      assert.equal(
        await entry.count(),
        0,
        "a fully derived onboarding must hide the overview entry",
      );
      await screenshot("onboard-main-complete");
    } else {
      await entry.waitFor();
      assert(
        (await entry.innerText()).includes(`已完成 ${expectedDone} / 10 步`),
        "overview entry must report exactly the derived done count",
      );
      await screenshot("onboard-main-incomplete");
    }
    // Fresh project: deterministic brand-new state drives the takeover.
    const createProject = await contractFetch(base + "/projects", {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": "onboard-project-0001" },
      body: JSON.stringify({
        organizationId: "editor-org",
        name: "OnboardDemo",
        defaultLocale: "zh-CN",
      }),
    });
    assert.equal(createProject.status, 201);
    const freshProject = (await createProject.json()).projectId;
    const createSpace = await contractFetch(
      base + `/projects/${freshProject}/spaces`,
      {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": "onboard-space-000001" },
        body: JSON.stringify({ name: "引导空间" }),
      },
    );
    assert.equal(createSpace.status, 201);
    const freshSpace = (await createSpace.json()).spaceId;
    const createDoc = await contractFetch(
      base + `/spaces/${freshSpace}/documents`,
      {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": "onboard-doc-00000001" },
        body: JSON.stringify({
          locale: "zh-CN",
          title: "引导文档",
          audience: "Public",
          body: { schema: "kdoc", version: 1, type: "document", content: [] },
          membership: { collectionIds: [], primaryCollectionId: null },
        }),
      },
    );
    assert.equal(createDoc.status, 201);
    /** @param {string} route */
    const openProject = async (route) => {
      // The real shell matches the current project from the explicit
      // organization list; without the org param the fixture default stays.
      await page.goto(
        frontendBase +
          "/#/project/OnboardDemo/" +
          route +
          "?organizationId=editor-org",
      );
      await page.reload();
      await page
        .getByRole("button", { name: "连接 Core API", exact: true })
        .first()
        .click();
      await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
      await page
        .getByRole("button", { name: "连接并加载", exact: true })
        .click();
    };
    await openProject("overview");
    await page.getByTestId("onboarding-progress").waitFor();
    assert.equal(
      await page.getByTestId("onboarding-progress").innerText(),
      "3 / 10 步（30%）",
    );
    const statusOf = async (/** @type {string} */ id) =>
      (
        await page
          .locator(`[data-testid="onboarding-step-${id}"]`)
          .locator("..")
          .innerText()
      ).replace(/\n/g, " ");
    assert.match(await statusOf("project"), /已完成/);
    assert.match(await statusOf("space"), /已完成/);
    assert.match(await statusOf("document"), /已完成/);
    assert.match(await statusOf("asset-content"), /未开始/);
    assert.match(await statusOf("review"), /未开始/);
    assert.match(await statusOf("site"), /未开始/);
    // The current step is the first incomplete one and its CTA links out.
    assert.equal(
      await page
        .locator('[data-testid="onboarding-step-asset-content"]')
        .getAttribute("aria-current"),
      "step",
    );
    assert.match(
      await page.getByTestId("onboarding-current-status").innerText(),
      /未开始/,
    );
    assert.match(
      await page.getByTestId("onboarding-cta").innerText(),
      /打开编辑器编写内容/,
    );
    // No Git or deployment vocabulary anywhere in the guided surface.
    const panelText = await page.locator("main").innerText();
    assert.doesNotMatch(panelText, /\bgit\b|deploy|部署|commit|push/i);
    await page.setViewportSize({ width: 768, height: 1100 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await screenshot("onboard-takeover-768");
    await page.setViewportSize({ width: 1440, height: 900 });
    await screenshot("onboard-takeover");
    // Skip is honest: marked, not counted, and says so.
    await page.getByTestId("onboarding-skip-asset-content").click();
    assert.match(await statusOf("asset-content"), /已跳过/);
    assert.equal(
      await page.getByTestId("onboarding-progress").innerText(),
      "3 / 10 步（30%）",
    );
    assert(
      (await page.locator("main").innerText()).includes(
        "跳过不代表该步骤已完成",
      ),
    );
    await screenshot("onboard-skipped");
    // The skip survives a full reload as a local UI preference.
    await openProject("overview");
    await page.getByTestId("onboarding-progress").waitFor();
    assert.match(await statusOf("asset-content"), /已跳过/);
    await page.getByTestId("onboarding-unskip-asset-content").click();
    assert.match(await statusOf("asset-content"), /未开始/);
    // Pause returns to the overview with the resume entry; resuming reopens.
    await page.getByTestId("onboarding-pause").click();
    await page.getByTestId("onboarding-entry").waitFor();
    assert(
      (await page.getByTestId("onboarding-entry").innerText()).includes(
        "已完成 3 / 10 步",
      ),
    );
    await screenshot("onboard-paused-entry");
    await page.getByTestId("onboarding-resume").click();
    await page.getByTestId("onboarding-progress").waitFor();
    // Keyboard: focusing a step button and pressing Enter selects it.
    await page.getByTestId("onboarding-step-site").focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page
        .locator('[data-testid="onboarding-step-site"]')
        .getAttribute("aria-current"),
      "step",
    );
    assert.match(
      await page.getByTestId("onboarding-cta").innerText(),
      /前往发布站点/,
    );
    // The site CTA deep-links straight into the create dialog.
    await page.getByTestId("onboarding-cta").click();
    await page.getByRole("dialog", { name: "新建站点" }).waitFor();
    await page.keyboard.press("Escape");
    // A deactivated site must be reflected verbatim, including the absence of
    // any recovery entry (ADR-029).
    const createSite = await contractFetch(
      base + `/projects/${freshProject}/sites`,
      {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": "onboard-site-000001" },
        body: JSON.stringify({
          name: "引导演示站",
          template: "help-center",
          ownerUserId: credential.principalId,
        }),
      },
    );
    assert.equal(createSite.status, 201);
    const freshSite = (await createSite.json()).siteId;
    const deactivate = await contractFetch(
      base + `/sites/${freshSite}/deactivate`,
      {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": "onboard-deactivate-01" },
        body: JSON.stringify({ confirmed: true, reason: "引导停用核验" }),
      },
    );
    assert.equal(deactivate.status, 201);
    await openProject("overview");
    await page.getByTestId("onboarding-settled").waitFor({ state: "attached" });
    await page.getByTestId("onboarding-entry").waitFor();
    assert(
      (await page.getByTestId("onboarding-entry").innerText()).includes(
        "已完成 4 / 10 步",
      ),
    );
    // Established (no longer brand-new) projects open the panel from the card.
    await page.getByTestId("onboarding-resume").click();
    await page.getByTestId("onboarding-progress").waitFor();
    // The deactivation note lives in the step detail (right panel), while the
    // list row only shows the derived status badge.
    await page.getByTestId("onboarding-step-site").click();
    const siteDetail = await page
      .locator("section[aria-label='当前步骤详情']")
      .innerText();
    assert.match(siteDetail, /已完成/);
    assert.match(siteDetail, /已停用/);
    await page.getByTestId("onboarding-step-activate").click();
    assert.match(
      await page.getByTestId("onboarding-current-status").innerText(),
      /未开始/,
    );
    const detail = await page
      .locator("section[aria-label='当前步骤详情']")
      .innerText();
    assert.match(detail, /尚未生成 Publication 快照/);
    assert.match(detail, /已停用/);
    assert.match(detail, /无恢复入口/);
    await screenshot("onboard-deactivated");
    // One generated snapshot without a build derives the in-progress wording.
    const createPub = await contractFetch(
      base + `/sites/${freshSite}/publications`,
      {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": "onboard-pub-00000001" },
        body: JSON.stringify({}),
      },
    );
    assert.equal(createPub.status, 201);
    await openProject("overview");
    await page.getByTestId("onboarding-settled").waitFor({ state: "attached" });
    await page.getByTestId("onboarding-entry").waitFor();
    await page.getByTestId("onboarding-resume").click();
    await page.getByTestId("onboarding-progress").waitFor();
    await page.getByTestId("onboarding-step-activate").click();
    assert.match(
      await page.getByTestId("onboarding-current-status").innerText(),
      /进行中/,
    );
    const partialDetail = await page
      .locator("section[aria-label='当前步骤详情']")
      .innerText();
    assert.match(partialDetail, /尚无成功构建/);
    assert.match(partialDetail, /显式激活/);
    await screenshot("onboard-partial-activation");
    // Activation stays explicitly visible: the CTA lands on the publication
    // tab of the exact site, where explicit activation lives.
    await page.getByTestId("onboarding-cta").click();
    await page
      .getByRole("heading", { name: "引导演示站", exact: true })
      .waitFor();
    await screenshot("onboard-publications-tab");
    await openAs("overview");
  }
  await openAs("sites");
  await page.getByTestId("site-row").first().waitFor();
  const archive = await contractFetch(
    base + "/projects/project-airplm/archive",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
    },
  );
  assert.equal(archive.status, 200);
  await page.getByRole("button", { name: "刷新站点", exact: true }).click();
  await page
    .getByText("项目已归档：站点保持可读，新建及配置修改已冻结。", {
      exact: true,
    })
    .waitFor();
  assert(
    await page
      .getByRole("button", { name: "新建站点", exact: true })
      .isDisabled(),
  );
  await screenshot("archived");
  assert.deepEqual(errors, []);
  console.log(
    `PASS: P3-T001+P3-T002 real browser create/template/save, owner and revoked-owner 403, retained 412, pins capped at three, Project Overview/deep link, auth/empty/loading/no-results/404/network/archive, focus restore, three responsive widths; P3-T002 sources configure/save, dedup 5→4 vs archived 4→3, zh hide/no-approval and en explicit fallback 2, sources 412 retention, viewer sources 403; P3-T003 navigation build/save, dynamic read-only children, convert-to-manual, draft route-conflict blocking, 412 retention, lost-source state on uncovered references, viewer 403 and zero Space-structure mutation; P3-T004 theme token overrides with follow-brand link resolution, advisory contrast hints, desktop/mobile previews, saved with zero Site-draft/Publication mutation, 412 retention, unpublished null baseline before activation and viewer 403; P3-T005 snapshot generation with restricted-draft rejection, immutable storage (Ajv-validated manifest), zero Site-draft/pointer mutation, byte-stable under later approvals and viewer 403; P3-T011 audience risk confirmation with exposure report, exact acknowledgment dialog, administrator-only confirm, live gate relaxation and staleness re-422, non-admin owner read-only and viewer 403; P3-T013 onboarding derived step statuses cross-checked against an independent same-contract re-derivation on the established project (entry hidden exactly when ten real steps are done), fresh-project takeover with 3/10 derived progress, honest skip (marked, not counted, survives reload, unskippable back), pause to the overview entry and resume, keyboard step selection, git/deploy-free copy scan, 768 responsive, deactivated-site reflection without any recovery entry, partial activation wording after one snapshot, and the exact publication-tab deep link; ${captures} formal request/response exchanges; credentials omitted.`,
  );
} catch (error) {
  if (p6uiPassed) {
    // Expected stop after the P6-T005 UI-only check; the finally block still
    // closes the browser, server, Worker and containers.
  } else {
    const failedPage = browser?.contexts()[0]?.pages()[0];
    if (failedPage) {
      console.error("PAGE URL", failedPage.url());
      console.error(
        "PAGE TEXT",
        (await failedPage.locator("body").innerText()).slice(-4500),
      );
      await failedPage.screenshot({
        path: path.join(
          root,
          "node_modules/.cache/docfabric-p3/browser-failure.png",
        ),
        fullPage: true,
      });
    }
    throw error;
  }
} finally {
  if (buildWorker && buildWorker.exitCode === null) {
    buildWorker.kill("SIGTERM");
    await once(buildWorker, "exit");
  }
  await browser?.close();
  if (frontend) {
    const closingFrontend = frontend;
    await new Promise((r) => closingFrontend.close(r));
  }
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await once(server, "exit");
  }
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
