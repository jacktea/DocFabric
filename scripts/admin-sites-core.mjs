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
    env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}` },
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
      path: path.join(output, `P3-T001-${name}.png`),
      fullPage: true,
    });
  };
  /** @param {string} route @param {string} [token] */
  const openAs = async (route, token = credential.bearerToken) => {
    await page.goto(frontendBase + "/#/project/airplm/" + route);
    await page
      .getByRole("button", { name: "连接 Core API", exact: true })
      .first()
      .click();
    await page.getByLabel("Bearer 凭证").fill(token);
    await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  };
  await page.goto(frontendBase + "/#/project/airplm/sites");
  await page.getByText("需要登录以继续访问", { exact: true }).waitFor();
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
  await page.getByRole("button", { name: "＋ 新建站点", exact: true }).click();
  await page.getByRole("dialog", { name: "新建站点" }).waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute("name")),
    "name",
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page
      .getByRole("button", { name: "＋ 新建站点", exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page.getByRole("button", { name: "＋ 新建站点", exact: true }).click();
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
    .getByRole("button", { name: "← 返回发布站点列表", exact: true })
    .click();
  await page
    .getByRole("button", { name: "固定到总览 P3 真实帮助中心", exact: true })
    .click();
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
    .getByRole("button", { name: "固定到总览 额外站点 0", exact: true })
    .click();
  await page.getByText("总览固定项已保存。", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "固定到总览 额外站点 1", exact: true })
    .click();
  await page.getByText("总览固定项已保存。", { exact: true }).waitFor();
  assert(
    await page
      .getByRole("button", { name: "固定到总览 额外站点 2", exact: true })
      .isDisabled(),
  );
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
      .getByRole("button", { name: "＋ 新建站点", exact: true })
      .isDisabled(),
  );
  await screenshot("archived");
  assert.deepEqual(errors, []);
  console.log(
    `PASS: P3-T001 real browser create/template/save, owner and revoked-owner 403, retained 412, pins capped at three, Project Overview/deep link, auth/empty/loading/no-results/404/network/archive, focus restore, three responsive widths; ${captures} formal request/response exchanges; credentials omitted.`,
  );
} catch (error) {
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
} finally {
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
