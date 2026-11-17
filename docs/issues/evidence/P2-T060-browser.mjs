import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const AxeBuilder = require("@axe-core/playwright").default;
const { chromium } = require("playwright");
import { serveConsole } from "../../../scripts/admin-search-navigation-browser.mjs";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import {
  setupActivePublication,
  verifySpaceSettingsBrowser,
} from "../../../scripts/space-settings-browser.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const root = process.cwd();
const container = `docfabric-p2-t060-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2-t060-"));
const database = "p2_t060_verify";
const meiliKey = "p2-t060-" + crypto.randomBytes(12).toString("hex");
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_T060_EVIDENCE_DIR ?? path.join(root, "logs/P2-T060"),
);
const screenshotsDir = path.join(evidenceDir, "screenshots");
fs.mkdirSync(screenshotsDir, { recursive: true });
fs.mkdirSync(path.join(evidenceDir, "logs"), { recursive: true });

const migrationManifest = JSON.parse(
  fs.readFileSync(path.join(root, "backend/migrations/manifest.json"), "utf8"),
);
const meiliImage = (() => {
  const compose = fs.readFileSync(
    path.join(root, "deploy/compose.yaml"),
    "utf8",
  );
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin Meilisearch image digest");
  return match[1];
})();

function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")}: ${result.stderr || result.stdout || String(result.error)}`,
  );
  return result.stdout.trim();
}

const docker = (...args) => command("docker", args);
const dockerOk = (...args) =>
  spawnSync("docker", args, { encoding: "utf8" }).status === 0;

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

async function until(probe, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch {
      // retry
    }
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function stopProcess(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    once(child, "exit"),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
}

async function runAxe(page, label) {
  await page.evaluate(async () => {
    const running = [
      ...document.querySelectorAll(
        '[data-slot$="-content"], [data-slot$="-overlay"]',
      ),
    ].flatMap((node) => node.getAnimations());
    await Promise.allSettled(running.map((animation) => animation.finished));
  });
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  assert.equal(
    result.violations.length,
    0,
    `${label} axe violations: ${JSON.stringify(
      result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.map((n) => ({ html: n.html, reason: n.failureSummary })),
      })),
      null,
      2,
    )}`,
  );
}

async function assertZeroOverflow(page, label) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  assert.equal(overflow, 0, `${label} horizontal overflow: ${overflow}px`);
}

async function capture(page, name) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await page.screenshot({
    path: path.join(screenshotsDir, name),
    animations: "disabled",
  });
}

const processes = [];
let browser;
let frontend;

try {
  console.log(`P2-T060 real Core/PostgreSQL/Chromium verify: cwd=${root}`);
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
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
    migrationManifest.image,
  );
  await until(
    async () =>
      dockerOk(
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
      ),
    "postgres ready",
  );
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
    "PostgreSQL " +
      sql("SHOW server_version") +
      "; migrations=" +
      migrations.length,
  );
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  const storage = await startObjectStorage(storageContainer);

  const meiliReserve = http.createServer();
  meiliReserve.listen(0, "127.0.0.1");
  await once(meiliReserve, "listening");
  const meiliPortFixed = meiliReserve.address().port;
  await new Promise((resolve) => meiliReserve.close(resolve));
  docker(
    "run",
    "--detach",
    "--name",
    meiliContainer,
    "--publish",
    `127.0.0.1:${meiliPortFixed}:7700`,
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  );
  const meiliBase = `http://127.0.0.1:${meiliPortFixed}`;
  await until(
    async () => (await fetch(`${meiliBase}/health`)).ok,
    "meili ready",
  );

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "p2-t060-test",
    DOCFABRIC_S3_PREFIX: "p2-t060-test/",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
  };

  const password = crypto.randomBytes(18).toString("hex");
  const adminEmail = "settings-admin@example.test";
  const memberEmail = "settings-member@example.test";
  const projectId = "t060-project";
  const project = `/projects/${projectId}`;
  function bootstrap(id, name, email) {
    return JSON.parse(
      command(
        "go",
        [
          "run",
          "./cmd/identity-bootstrap",
          "--user-id",
          id,
          "--organization-id",
          "query-org",
          "--organization-name",
          "Settings Org",
          "--display-name",
          name,
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    ).bearerToken;
  }
  const adminToken = bootstrap("admin-user", "Settings Admin", adminEmail);
  const memberToken = bootstrap("member-user", "Search Member", memberEmail);
  sql(`
    UPDATE users SET must_change_password=false WHERE id IN ('admin-user','member-user');
    UPDATE organization_memberships SET role='viewer' WHERE user_id='member-user';
    INSERT INTO projects(id, organization_id, name, default_locale, metadata_version)
      VALUES ('${projectId}', 'query-org', 'Settings Product', 'zh', 'v1'),
             ('t060-empty', 'query-org', 'Empty Project', 'zh', 'v1');
    INSERT INTO project_memberships(project_id,user_id,role)
      VALUES ('${projectId}', 'admin-user', 'administrator'),
             ('${projectId}', 'member-user', 'editor'),
             ('t060-empty', 'admin-user', 'administrator');
  `);
  const reserved = http.createServer();
  reserved.listen(0, "127.0.0.1");
  await once(reserved, "listening");
  const corePort = reserved.address().port;
  await new Promise((resolve) => reserved.close(resolve));
  const base = `http://127.0.0.1:${corePort}`;
  const serviceEnv = {
    ...dbEnv,
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
  };
  function service(name, env) {
    const logFd = fs.openSync(
      path.join(evidenceDir, "logs", name + ".log"),
      "w",
    );
    try {
      const child = spawn(path.join(temp, name), [], {
        env: { ...serviceEnv, ...env },
        stdio: ["ignore", logFd, logFd],
      });
      processes.push(child);
    } finally {
      fs.closeSync(logFd);
    }
  }
  service("server", {
    DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_SESSION_TTL: "8h",
  });
  await until(async () => (await fetch(base + "/readyz")).ok, "Core ready");
  service("worker", {
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
    DOCFABRIC_WORKER_MAX_ATTEMPTS: "5",
    DOCFABRIC_WORKER_RETRY_BACKOFF: "300ms",
  });
  function requester(token) {
    return async (method, route, body, headers) => {
      const response = await fetch(base + "/api/v1" + route, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const raw = await response.text();
      return {
        status: response.status,
        etag: response.headers.get("ETag"),
        body: raw ? JSON.parse(raw) : null,
      };
    };
  }
  const admin = requester(adminToken);
  const member = requester(memberToken);
  const anonymous = requester();
  const key = () => ({ "Idempotency-Key": crypto.randomUUID() });
  function checked(result, status, label) {
    assert.equal(
      result.status,
      status,
      `${label}: ${JSON.stringify(result.body)}`,
    );
    return result;
  }
  async function get(route) {
    return checked(await admin("GET", route), 200, route);
  }
  async function post(route, body, status = 201) {
    return checked(await admin("POST", route, body, key()), status, route).body;
  }
  const body = (value) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "intro",
        content: [{ type: "text", text: value }],
      },
    ],
  });
  const { spaceId: spacePublic } = await post(project + "/spaces", {
    name: "Serving Space",
  });
  const { spaceId: spacePrivate } = await post(project + "/spaces", {
    name: "Restricted Space",
  });
  const serving = `/spaces/${spacePublic}`;
  const hidden = `/spaces/${spacePrivate}`;
  async function createDoc(space, title) {
    return (
      await post(space + "/documents", {
        title,
        locale: "zh",
        audience: "Public",
        body: body(title),
        membership: { collectionIds: [], primaryCollectionId: null },
      })
    ).documentId;
  }
  const publishedDocument = await createDoc(serving, "Frozen reference");
  const hiddenDocument = await createDoc(hidden, "Hidden governance title");
  sql(
    `UPDATE spaces SET permission_mode='restricted' WHERE id='${spacePrivate}'`,
  );
  const document = `/documents/${publishedDocument}`;
  const draft = (await get(document + "/draft?locale=zh")).body;
  const { revision } = await post(document + "/revisions?locale=zh", {
    expectedWorkingCopyVersion: draft.workingCopyVersion,
    expectedApprovedRevision: draft.approvedRevision,
  });
  const editorial = document + "/editorial?locale=zh";
  let state = await get(editorial);
  for (const action of ["submit", "approve"]) {
    state = checked(
      await admin(
        "POST",
        editorial,
        {
          action,
          revision,
          expectedApprovedRevision: state.body.approvedRevision,
        },
        { ...key(), "If-Match": state.etag },
      ),
      200,
      editorial,
    );
  }
  const head = await setupActivePublication(
    admin,
    project,
    spacePublic,
    publishedDocument,
  );
  const publicPath = `/public/sites/${head.siteId}/publication`;
  const sitePath = `/sites/${head.siteId}`;
  const digest = (bytes) =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  async function snapshot(phase) {
    const { body: active } = await get(publicPath);
    assert.equal(active.publicationId, head.publicationId);
    assert.equal(active.buildId, head.buildId);
    const entry = active.manifest.documents.find(
      (item) => item.documentId === publishedDocument,
    );
    assert(entry, "approved document served in exact manifest");
    assert.equal(entry.revision, revision);
    assert.equal(entry.body.schema, "kdoc");
    const payloadSha256 = digest(JSON.stringify(entry.body));
    const db = JSON.parse(
      sql(`SELECT jsonb_build_object(
      'activation', (SELECT to_jsonb(h) FROM site_activation_heads h WHERE site_id='${head.siteId}'),
      'artifact', (SELECT jsonb_build_object('sha256', sha256, 'byteSize', byte_size)
        FROM publication_build_artifacts WHERE build_id='${head.buildId}'))::text;`),
    );
    assert.equal(db.activation.build_id, head.buildId);
    assert.match(db.artifact.sha256, /^[a-f\d]{64}$/);
    const evidence = {
      ...head,
      manifestSha256: digest(JSON.stringify(active.manifest)),
      payloadSha256,
      ...db,
    };
    console.log("ACTIVE " + phase + " " + JSON.stringify(evidence));
    return evidence;
  }
  const before = await snapshot("before");
  const governanceMeta = await get(document + "/governance");
  const updatedGovernance = checked(
    await admin(
      "PUT",
      document + "/governance",
      {
        ownerUserId: null,
        reviewDate: "2020-01-01",
        expirationDate: "2020-01-02",
      },
      { "If-Match": governanceMeta.etag },
    ),
    200,
    "set governance metadata",
  );
  assert.equal(updatedGovernance.body.needsReview, true);
  assert.equal(updatedGovernance.body.expired, true);
  assert.deepEqual((await get(editorial)).body, state.body);
  assert.deepEqual(await snapshot("after-governance"), before);

  // Exact contract paths. The reader decides the Publication, route and day attribution.
  const anonymousSessionId = crypto.randomBytes(16).toString("hex");
  const telemetry = `/public/sites/${head.siteId}/analytics`;
  const reportedRoute = (await get(publicPath)).body.manifest.documents.find(
    (entry) => entry.documentId === publishedDocument,
  ).route;
  const utcDay = new Date().toISOString().slice(0, 10);
  for (let index = 0; index < 2; index++) {
    await post(
      telemetry + "/page-views",
      { route: reportedRoute, anonymousSessionId },
      204,
    );
  }
  await post(
    telemetry + "/feedback",
    { route: reportedRoute, anonymousSessionId, vote: "helpful" },
    200,
  );
  const query = "t060-no-matching-publication-content";
  const search = await until(async () => {
    const result = await admin(
      "GET",
      `/public/sites/${head.siteId}/search?locale=zh&q=${query}`,
    );
    return result.status === 200 ? result.body : null;
  }, "live restricted reader search");
  assert.equal(search.total, 0);
  const analytics = project + "/analytics";
  const report = (
    await get(
      analytics +
        `?siteId=${head.siteId}&startDate=${utcDay}&endDate=${utcDay}`,
    )
  ).body.report;
  assert.equal(report.totals.pageViews, 2);
  assert.equal(report.totals.visitorDays, 1);
  assert.equal(report.totals.helpfulRate, 1);
  assert.equal(report.totals.zeroResultRate, 1);
  assert.equal(report.failedQueries[0].query, query);
  console.log(
    "ANALYTICS UTC " + JSON.stringify({ utcDay, totals: report.totals }),
  );

  process.env.DOCFABRIC_SPACE_SETTINGS_SCREENSHOTS = path.join(
    evidenceDir,
    "space-journey",
  );
  await verifySpaceSettingsBrowser({
    base,
    projectId,
    publishedDocument,
    spacePublic,
    spacePrivate,
    adminEmail,
    memberEmail,
    password,
    sql,
    admin,
    activePublication: head,
  });
  assert.deepEqual(await snapshot("after-space-settings"), before);

  const consoleServer = await serveConsole(base);
  frontend = consoleServer.server;
  const { origin } = consoleServer;
  browser = await chromium.launch();
  console.log("P2-T060 Chromium " + browser.version());
  const routes = `${origin}/#/project/${projectId}`;
  const pageErrors = [];
  const unscopedReads = [];
  const timezoneId =
    new Date().getUTCHours() >= 10 ? "Pacific/Kiritimati" : "Pacific/Honolulu";
  async function login(email, route, width, theme) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: "reduce",
      timezoneId,
    });
    await context.addInitScript(
      (name) => localStorage.setItem("docfabric:console-theme", name),
      theme,
    );
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("request", (request) => {
      if (
        /^\/api\/v1\/projects\/(spaces|permissions|governance|analytics)$/.test(
          new URL(request.url()).pathname,
        )
      ) {
        unscopedReads.push(new URL(request.url()).pathname);
      }
    });
    await page.goto(routes + route);
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page
      .getByRole("button", { name: "登录", exact: true })
      .waitFor({ state: "hidden" });
    return page;
  }
  let navigation = 0;
  async function go(page, route, heading) {
    await page.goto(
      routes.replace("/#/", `/?verify=${++navigation}#/`) + route,
    );
    if (heading)
      await page
        .getByRole("heading", { name: heading, exact: true, level: 1 })
        .waitFor();
  }
  function network(page, route, method = "GET") {
    return page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1" + route &&
        response.request().method() === method,
    );
  }
  async function select(page, label, option) {
    await page.getByRole("combobox", { name: label, exact: true }).click();
    await page
      .getByRole("option", { name: option, exact: typeof option === "string" })
      .click();
  }
  async function waitFocus(page, locator) {
    const target = await locator.elementHandle();
    assert(target);
    await page.waitForFunction(
      (node) => node === document.activeElement,
      target,
    );
  }
  async function audit(page, name) {
    const expectedTheme =
      (await page.viewportSize()).width === 390 ? "midnight" : "pine";
    assert.equal(
      await page.locator("html").getAttribute("data-console-theme"),
      expectedTheme,
    );
    await assertZeroOverflow(page, name);
    await runAxe(page, name);
    await capture(page, name + ".png");
    console.log(`PASS axe/overflow ${name} (${expectedTheme})`);
  }

  const page = await login(adminEmail, "/overview", 1440, "pine");
  const narrow = await login(adminEmail, "/overview", 390, "midnight");
  const limited = await login(memberEmail, "/overview", 1440, "pine");
  await page.getByRole("heading", { name: "Settings Product" }).waitFor();
  await narrow.getByRole("heading", { name: "Settings Product" }).waitFor();
  await audit(page, "overview-pine-1440");
  await audit(narrow, "overview-midnight-390");
  await go(page, "/spaces", "知识空间");
  await go(narrow, "/spaces", "知识空间");
  for (const view of [page, narrow]) {
    try {
      await view.getByRole("region", { name: "知识空间表格" }).waitFor();
    } catch (error) {
      console.error(
        "Space list failure",
        await view.locator("main").innerText(),
      );
      throw error;
    }
  }
  await audit(page, "spaces-pine-1440");
  await audit(narrow, "spaces-midnight-390");
  const openSpace = (tab) => `/spaces?spaceId=${spacePublic}&tab=${tab}`;
  await go(page, openSpace("permissions"), "Serving Space");
  await page.getByRole("button", { name: /前往.*成员与权限/ }).waitFor();
  await audit(page, "space-permissions-pine-1440");
  await go(narrow, openSpace("settings"), "Serving Space");
  await audit(narrow, "space-settings-midnight-390");
  const spaceCreator = page.getByRole("button", {
    name: "新建知识空间",
    exact: true,
  });
  await go(page, "/spaces", "知识空间");
  await spaceCreator.click();
  await audit(page, "space-create-pine-1440");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await waitFocus(page, spaceCreator);

  const { collectionId: foreignCollection } = await post(
    hidden + "/collections",
    { name: "Alien Collection" },
  );
  await go(page, openSpace("structure"), "Serving Space");
  const createCollection = page.getByRole("button", {
    name: "新建集合",
    exact: true,
  });
  await createCollection.click();
  const collectionDialog = page.getByRole("dialog", { name: "新建顶级集合" });
  await collectionDialog
    .getByRole("textbox", { name: /集合名称/ })
    .fill("T060 Collection");
  const collectionWrite = network(page, serving + "/collections", "POST");
  await collectionDialog
    .getByRole("button", { name: "确认创建", exact: true })
    .click();
  const collectionResponse = await collectionWrite;
  assert.equal(collectionResponse.status(), 201);
  const { collectionId } = await collectionResponse.json();
  await collectionDialog.waitFor({ state: "hidden" });
  await waitFocus(page, createCollection);
  const collectionNode = page.getByRole("button", {
    name: "T060 Collection",
    exact: true,
  });
  await collectionNode.focus();
  await page.keyboard.press("Enter");
  await page
    .getByRole("button", { name: "添加已有文档到此集合", exact: true })
    .click();
  const membership = page.getByRole("dialog", { name: "添加已有文档到集合" });
  await select(page, "选择本空间内的已有文档 *", /Frozen reference/);
  const membershipWrite = network(page, document, "PATCH");
  await membership
    .getByRole("button", { name: /确认添加|添加已选文档/ })
    .click();
  assert.equal((await membershipWrite).status(), 200);
  const joined = await get(document);
  assert(joined.body.membership.collectionIds.includes(collectionId));
  assert.equal(joined.body.membership.primaryCollectionId, null);
  const primary = checked(
    await admin(
      "PATCH",
      document,
      {
        collectionIds: joined.body.membership.collectionIds,
        primaryCollectionId: collectionId,
      },
      { "If-Match": joined.etag },
    ),
    200,
    "set one primary",
  );
  checked(
    await admin(
      "PATCH",
      document,
      {
        collectionIds: [foreignCollection],
        primaryCollectionId: foreignCollection,
      },
      { "If-Match": primary.etag },
    ),
    422,
    "reject cross-Space membership",
  );
  assert.deepEqual((await get(document)).body, primary.body);
  assert.deepEqual(await snapshot("after-collection"), before);
  console.log(
    "PASS Collection: actual Chromium membership, optional/one Primary, cross-Space rejection, exact Document and Active Publication preserved",
  );

  await go(page, "/governance", "内容治理");
  const row = page.getByTestId(`governance-row-${publishedDocument}`);
  await row.waitFor();
  const issue = page.getByTestId("governance-summary-expired");
  const governanceFilter = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/v1" + project + "/governance" &&
      url.searchParams.get("issueType") === "expired"
    );
  });
  await issue.focus();
  await page.keyboard.press("Enter");
  assert.equal((await governanceFilter).status(), 200);
  await row.waitFor();
  const detail = row.getByRole("button", { name: "隐患详情" });
  const healthResponse = network(page, document + "/health");
  await detail.focus();
  await page.keyboard.press("Enter");
  assert.equal((await healthResponse).status(), 200);
  assert.equal(await detail.getAttribute("aria-expanded"), "true");
  await audit(page, "governance-pine-1440");
  await go(narrow, "/governance", "内容治理");
  await audit(narrow, "governance-midnight-390");
  await go(limited, "/governance", "内容治理");
  assert.equal(
    await limited.getByTestId(`governance-row-${hiddenDocument}`).count(),
    0,
  );
  assert.equal(await limited.getByText("Hidden governance title").count(), 0);
  const authorizedSummary = (await get(project + "/governance")).body.summary;
  const limitedSummary = checked(
    await member("GET", project + "/governance"),
    200,
    "scoped governance list",
  ).body.summary;
  assert(authorizedSummary.documents > limitedSummary.documents);
  checked(
    await member("GET", `/documents/${hiddenDocument}/health`),
    404,
    "masked health",
  );
  checked(
    await member("GET", project + `/governance?spaceId=${spacePrivate}`),
    404,
    "masked governance filter",
  );
  checked(
    await member("GET", "/projects/t060-empty/governance"),
    404,
    "masked project",
  );
  checked(
    await anonymous("GET", project + "/governance"),
    401,
    "anonymous governance",
  );
  for (const role of ["editor", "reviewer", "viewer"]) {
    sql(
      `UPDATE project_memberships SET role='${role}' WHERE project_id='${projectId}' AND user_id='member-user'`,
    );
    checked(await member("GET", analytics), 404, `${role} Analytics refusal`);
  }
  sql(
    "UPDATE organization_memberships SET role='administrator' WHERE user_id='member-user'",
  );
  checked(
    await member("GET", analytics),
    404,
    "organization administrator without direct Project administrator grant",
  );
  await go(limited, "/analytics", "访问分析");
  await limited
    .getByText("没有权限访问此分析数据，或所选资源不可用。")
    .waitFor();
  assert.equal(
    await limited.getByText("页面浏览量（PV）", { exact: true }).count(),
    0,
  );
  checked(await anonymous("GET", analytics), 401, "anonymous Analytics");

  await go(page, "/analytics", "访问分析");
  await page.getByText("页面浏览量（PV）", { exact: true }).waitFor();
  const localDay = await page.evaluate(() =>
    new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date()),
  );
  assert.notEqual(localDay, utcDay);
  console.log(
    `ANALYTICS browser timezone=${timezoneId}; browser day=${localDay}; report day=${utcDay}`,
  );
  const endDate = page.getByRole("button", { name: "结束日期（UTC）" });
  assert.equal((await endDate.innerText()).trim(), utcDay);
  await endDate.focus();
  await page.keyboard.press("Enter");
  await page.locator('[data-slot="date-picker-content"]').waitFor();
  await page.keyboard.press("Escape");
  await page
    .locator('[data-slot="date-picker-content"]')
    .waitFor({ state: "hidden" });
  await waitFocus(page, endDate);
  await page.getByRole("button", { name: "开始日期（UTC）" }).click();
  await page.getByRole("button", { name: "今天", exact: true }).click();
  const filtered = network(page, analytics);
  await page.getByRole("button", { name: "应用筛选" }).click();
  const filteredResponse = await filtered;
  assert.equal(filteredResponse.status(), 200);
  const args = new URL(filteredResponse.url()).searchParams;
  assert.equal(args.get("startDate"), utcDay);
  assert.equal(args.get("endDate"), utcDay);
  assert.deepEqual(
    (await filteredResponse.json()).report.totals,
    report.totals,
  );
  await page.getByText("页面浏览量（PV）", { exact: true }).waitFor();
  await page.getByRole("heading", { name: "访问与检索趋势" }).waitFor();
  await page.getByText("查看每日数据（UTC）", { exact: true }).click();
  await page.getByRole("columnheader", { name: "日期（UTC）" }).waitFor();
  await page.getByText(query, { exact: true }).waitFor();
  await audit(page, "analytics-pine-1440");
  await go(narrow, "/analytics", "访问分析");
  await narrow.getByText("页面浏览量（PV）", { exact: true }).waitFor();
  await audit(narrow, "analytics-midnight-390");
  await page.route(`**/api/v1${analytics}*`, (route) => route.abort(), {
    times: 1,
  });
  await page.getByRole("button", { name: "应用筛选" }).click();
  await page.getByRole("alert").getByText("访问分析加载失败。").waitFor();
  await page.getByRole("button", { name: "重试加载" }).click();
  assert(
    await page
      .getByRole("heading", { name: "访问分析" })
      .evaluate((node) => node === document.activeElement),
  );
  await page.getByText("页面浏览量（PV）", { exact: true }).waitFor();
  const emptySite = await post(project + "/sites", {
    name: "Empty Analytics Site",
    template: "internal-knowledge",
    ownerUserId: "admin-user",
  });
  await page.reload();
  await select(page, "目标站点", "Empty Analytics Site");
  await page.getByRole("button", { name: "应用筛选" }).click();
  await page.getByText("这个时段暂无统计数据").waitFor();
  const emptyTotals = (await get(analytics + `?siteId=${emptySite.siteId}`))
    .body.report.totals;
  assert.equal(emptyTotals.helpfulRate, null);
  assert.equal(emptyTotals.zeroResultRate, null);
  console.log(
    "PASS Analytics: direct authority, denied/anonymous/masked, UTC date pick/filter, timezone, exact real PV/UV/feedback, zero denominator, retry focus, empty Site",
  );

  await go(page, "/settings", "项目设置");
  const defaultLocale = (await get(project)).body.defaultLocale;
  const localeControl = page.getByRole("combobox", {
    name: "默认语言",
    exact: true,
  });
  assert((await localeControl.innerText()).includes(defaultLocale));
  console.log(`PASS stored Project default locale displayed: ${defaultLocale}`);
  await audit(page, "project-settings-pine-1440");
  await go(narrow, "/settings", "项目设置");
  await audit(narrow, "project-settings-midnight-390");
  const projectName = page.getByRole("textbox", { name: /项目名称/ });
  await projectName.fill("Draft must survive");
  const projectBefore = await get(project);
  checked(
    await admin(
      "PATCH",
      project,
      { name: "Concurrent Project" },
      { "If-Match": projectBefore.etag },
    ),
    200,
    project,
  );
  const conflict = network(page, project, "PATCH");
  await page.getByRole("button", { name: "保存更改" }).click();
  assert.equal((await conflict).status(), 412);
  assert.equal(await projectName.inputValue(), "Draft must survive");
  const reload = page.getByRole("button", { name: "重新载入最新设置" });
  await reload.click();
  const confirmReload = page.getByRole("alertdialog", {
    name: "重新载入项目设置？",
  });
  await confirmReload.waitFor();
  await page.keyboard.press("Escape");
  await confirmReload.waitFor({ state: "hidden" });
  await waitFocus(page, reload);
  await reload.click();
  await confirmReload.getByRole("button", { name: "载入并丢弃输入" }).click();
  await page.waitForFunction(
    () =>
      document.querySelector("#settings-project-name")?.value ===
      "Concurrent Project",
  );
  await projectName.fill("Verified Project");
  await page.getByRole("button", { name: "保存更改" }).click();
  await page.getByText(/项目设置已保存/).waitFor();
  assert.equal((await get(project)).body.name, "Verified Project");
  await page
    .getByRole("button", { name: "前往版本管理配置更多产品版本" })
    .click();
  await page
    .getByRole("heading", { name: "产品版本管理", exact: true })
    .waitFor();
  assert.deepEqual(await snapshot("after-project-settings"), before);

  await go(page, openSpace("settings"), "Serving Space");
  const archiveSpace = page.getByRole("button", { name: /归档.*空间/ });
  await archiveSpace.click();
  const spaceConfirmation = page.getByRole("alertdialog", {
    name: "归档知识空间",
  });
  await spaceConfirmation.waitFor();
  await page.keyboard.press("Escape");
  await spaceConfirmation.waitFor({ state: "hidden" });
  await waitFocus(page, archiveSpace);
  await archiveSpace.click();
  await spaceConfirmation
    .getByRole("button", { name: "确认归档此空间" })
    .click();
  await page.getByText("此空间已冻结，设置只读。").waitFor();
  const archiveState = await get(serving);
  checked(
    await admin(
      "PATCH",
      serving,
      { name: "Should fail" },
      { "If-Match": archiveState.etag },
    ),
    409,
    "archived Space PATCH",
  );
  const sourceResolution = (await get(sitePath + "/sources/resolution")).body;
  assert(sourceResolution.archivedSpaces.includes(spacePublic));
  assert.deepEqual(await snapshot("after-space-archive"), before);

  await go(page, "/settings", "项目设置");
  await page.getByRole("button", { name: /归档此项目/ }).click();
  const projectConfirmation = page.getByRole("alertdialog", {
    name: "归档项目 Verified Project",
  });
  const confirmArchive = projectConfirmation.getByRole("button", {
    name: "确认归档",
  });
  assert(await confirmArchive.isDisabled());
  await projectConfirmation
    .getByRole("textbox", { name: /输入项目名称/ })
    .fill("Verified Project");
  await confirmArchive.click();
  await page.getByText("当前项目已归档（只读状态）").waitFor();
  const privateState = await get(hidden);
  assert.equal(privateState.body.lifecycle, "active");
  checked(
    await admin(
      "PATCH",
      hidden,
      { name: "Should fail" },
      { "If-Match": privateState.etag },
    ),
    409,
    "archived Project PATCH through active Space",
  );
  checked(
    await admin("POST", sitePath + "/publications", {}, key()),
    409,
    "archived Project new Publication",
  );
  checked(
    await admin(
      "POST",
      sitePath + `/publications/${head.publicationId}/builds`,
      { retryOf: null },
      key(),
    ),
    409,
    "archived Project queue build",
  );
  assert.deepEqual(await snapshot("after-project-archive"), before);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(unscopedReads, []);
  console.log(
    "PASS project settings 412/focus/retry; project version navigation; Project/Space archive refusal and exact live publication ahead/after",
  );
} finally {
  if (browser) await browser.close();
  if (frontend) await new Promise((resolve) => frontend.close(resolve));
  for (const process of processes) await stopProcess(process);
  for (const name of [container, storageContainer, meiliContainer])
    spawnSync("docker", ["rm", "-fv", name], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
