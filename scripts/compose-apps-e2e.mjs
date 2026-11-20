// P3-T029 deployment orchestration joint acceptance.
//
// One command brings up the six-service stack from deploy/compose.yaml with
// `--profile apps` (three infrastructure containers + docfabric-server with
// the embedded /admin console, docfabric-worker and the multi-site
// site-renderer), then exercises the real user loop against the containers:
//
//   1. all six services reach `healthy` and the three images run non-root;
//   2. migrations + the trusted identity bootstrap create the first org admin;
//   3. Chromium logs in at http://<server>/admin/, the org SiteRuntime health
//      probe succeeds through the container network, and 「访问真实站点 ↗」
//      opens the renderer's primary entrypoint;
//   4. activation and rollback reach the reader in 2..5s without restarting
//      the server or renderer containers;
//   5. a restricted Site returns generic 401 -> local login -> no-store, private
//      + Vary -> generic 403 after the Project role is revoked;
//   6. with DOCFABRIC_RENDERER_ALLOW_LOOPBACK=false, writing a loopback or
//      metadata internalUrl is rejected by the SSRF guard (positive case).
//
// The script uses an isolated compose project name and free host ports, so it
// never touches the default `docfabric-dev` volumes or the developer's running
// stack. `down` (never `down -v`) releases the containers and keeps volumes.
//
// Usage: node scripts/compose-apps-e2e.mjs
// Keep containers for debugging: DOCFABRIC_E2E_KEEP=1
// @ts-nocheck -- end-to-end harness with ad-hoc docker/browser shapes.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";

const root = process.cwd();
const composeFile = "deploy/compose.yaml";
const project = process.env.DOCFABRIC_E2E_PROJECT ?? "docfabric-p3t029";
const runSuffix = Date.now().toString(36).slice(-6);
const logDir = path.join(root, "docs/issues/evidence/logs/P3-T029");
const screenshotDir = path.join(
  root,
  "docs/issues/evidence/screenshots/P3-T029",
);
fs.mkdirSync(logDir, { recursive: true });
fs.mkdirSync(screenshotDir, { recursive: true });

const report = {
  startedAt: new Date().toISOString(),
  project,
  baseline: "P3-T029",
  composeFile,
  ports: {},
  images: {},
  passes: [],
  unverified: [],
  screenshots: [],
};

const markPass = (label) => {
  report.passes.push(label);
  console.log(`PASS: ${label}`);
};

function writeLog(name, text) {
  fs.writeFileSync(path.join(logDir, name), text);
}

const composeEnv = () => ({
  ...process.env,
  POSTGRES_HOST_PORT: String(report.ports.postgres),
  RUSTFS_HOST_PORT: String(report.ports.rustfs),
  MEILISEARCH_HOST_PORT: String(report.ports.meilisearch),
  DOCFABRIC_SERVER_HOST_PORT: String(report.ports.server),
  DOCFABRIC_RENDERER_HOST_PORT: String(report.ports.renderer),
  DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
  DOCFABRIC_RENDERER_ALLOW_LOOPBACK:
    process.env.DOCFABRIC_RENDERER_ALLOW_LOOPBACK ?? "false",
  DOCFABRIC_IMAGE_TAG: "p3t029-e2e",
  DOCFABRIC_APPS_BIND: "127.0.0.1",
});

let rendererBase = "";
let serverBase = "";

function run(
  bin,
  args,
  { cwd = root, env = {}, timeout = 120000, label } = {},
) {
  const started = Date.now();
  const result = spawnSync(bin, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  });
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  writeLog(
    `${label ?? bin}.log`,
    `$ ${bin} ${args.join(" ")}\nexit=${result.status} elapsed=${elapsed}s\n${output}`,
  );
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} exited ${result.status}\n${output.slice(-4000)}`,
  );
  return result;
}

const compose = (args, options = {}) =>
  run(
    "docker",
    ["compose", "-p", project, "-f", composeFile, "--profile", "apps", ...args],
    {
      env: composeEnv(),
      timeout: options.timeout ?? 120000,
      label: `compose-${args[0]}`,
    },
  );

const docker = (args, options = {}) =>
  run("docker", args, {
    timeout: options.timeout ?? 60000,
    label: `docker-${args[0]}`,
  });

const freePort = async () => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(label, fn, timeoutMs = 30000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await wait(intervalMs);
  }
  throw new Error(
    `${label} did not settle within ${timeoutMs}ms${
      lastError ? `: ${lastError.message}` : ""
    }`,
  );
}

// ------------------------------------------------------------------ HTTP API
let adminToken = "";
let organizationId = "";
let projectId = "";
let adminUserId = "";
const idempotencyKey = () => crypto.randomBytes(16).toString("hex");

async function api(method, route, body, options = {}) {
  const headers = { accept: "application/json", ...(options.headers ?? {}) };
  const token = options.token ?? adminToken;
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method === "POST" || method === "PUT" || method === "PATCH") {
    if (!headers["idempotency-key"])
      headers["idempotency-key"] = idempotencyKey();
  }
  const response = await fetch(`${serverBase}/api/v1${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let decoded = {};
  if (raw) {
    try {
      decoded = JSON.parse(raw);
    } catch {
      decoded = { raw };
    }
  }
  return {
    status: response.status,
    body: decoded,
    raw,
    etag: response.headers.get("etag"),
    headers: response.headers,
  };
}

async function ok(method, route, body, options = {}) {
  const result = await api(method, route, body, options);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 800)}`,
  );
  return result;
}

const kdoc = (text) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "anchor-1",
      attrs: { level: 2 },
      content: [{ type: "text", text }],
    },
  ],
});

async function approveRevision(documentId, title, body, audience = "Public") {
  const draft = await ok("GET", `/documents/${documentId}/draft?locale=en`);
  const saved = await ok(
    "PUT",
    `/documents/${documentId}/draft?locale=en`,
    {
      expectedApprovedRevision: draft.body.approvedRevision,
      title,
      audience,
      applicableProductVersionIds: [],
      body,
    },
    { headers: { "if-match": draft.etag } },
  );
  const frozen = await ok(
    "POST",
    `/documents/${documentId}/revisions?locale=en`,
    {
      expectedWorkingCopyVersion: saved.body.workingCopyVersion,
      expectedApprovedRevision: saved.body.approvedRevision,
    },
  );
  const editorial = await ok(
    "GET",
    `/documents/${documentId}/editorial?locale=en`,
  );
  await ok(
    "POST",
    `/documents/${documentId}/editorial?locale=en`,
    {
      action: "submit",
      revision: frozen.body.revision,
      expectedApprovedRevision: editorial.body.approvedRevision,
    },
    { headers: { "if-match": editorial.etag } },
  );
  const review = await ok(
    "GET",
    `/documents/${documentId}/editorial?locale=en`,
  );
  await ok(
    "POST",
    `/documents/${documentId}/editorial?locale=en`,
    {
      action: "approve",
      revision: frozen.body.revision,
      expectedApprovedRevision: review.body.approvedRevision,
      reason: "P3-T029 container deployment acceptance",
    },
    { headers: { "if-match": review.etag } },
  );
  return frozen.body.revision;
}

async function publishDoc(spaceId, title, body, audience = "Public") {
  const created = await ok("POST", `/spaces/${spaceId}/documents`, {
    locale: "en",
    title,
    audience,
    body,
    membership: { collectionIds: [], primaryCollectionId: null },
  });
  const documentId = created.body.documentId;
  await approveRevision(documentId, title, body, audience);
  return documentId;
}

async function createSite(name, spaceId, accessMode) {
  const created = await ok("POST", `/projects/${projectId}/sites`, {
    name,
    template: "help-center",
    ownerUserId: adminUserId,
  });
  const siteId = created.body.siteId;
  const read = await ok("GET", `/sites/${siteId}`);
  const draft = read.body.draft;
  draft.accessMode = accessMode;
  draft.enabledLocales = ["en"];
  draft.missingLocalePolicy = "hide";
  await ok("PUT", `/sites/${siteId}/draft`, draft, {
    headers: { "if-match": read.etag },
  });
  const sources = await ok("GET", `/sites/${siteId}/sources`);
  await ok(
    "PUT",
    `/sites/${siteId}/sources`,
    {
      sources: [{ kind: "space", label: "Space", spaceId, collectionId: null }],
    },
    { headers: { "if-match": sources.etag } },
  );
  const site = await ok("GET", `/sites/${siteId}`);
  return { siteId, slug: site.body.slug };
}

async function buildSite(siteId) {
  const snapshot = await ok("POST", `/sites/${siteId}/publications`, {});
  const publicationId = snapshot.body.publicationId;
  const queued = await ok(
    "POST",
    `/sites/${siteId}/publications/${publicationId}/builds`,
    { retryOf: null },
  );
  const buildId = queued.body.buildId;
  const build = await waitFor(
    `build ${buildId}`,
    async () => {
      const detail = await ok("GET", `/sites/${siteId}/builds/${buildId}`);
      assert.notEqual(
        detail.body.state,
        "failed",
        `build failed: ${JSON.stringify(detail.body)}`,
      );
      return detail.body.state === "succeeded" ? detail.body : null;
    },
    90000,
    200,
  );
  return { publicationId, buildId, build };
}

async function activateBuild(siteId, buildId) {
  const comparison = await ok(
    "GET",
    `/sites/${siteId}/builds/${buildId}/activation`,
  );
  await ok("POST", `/sites/${siteId}/builds/${buildId}/activation`, {
    confirmed: true,
    comparisonToken: comparison.body.comparisonToken,
  });
}

async function rollbackBuild(siteId, buildId) {
  const comparison = await ok(
    "GET",
    `/sites/${siteId}/builds/${buildId}/rollback`,
  );
  await ok("POST", `/sites/${siteId}/builds/${buildId}/rollback`, {
    comparisonToken: comparison.body.comparisonToken,
    confirmed: true,
    policyConfirmed: comparison.body.policyChanged,
    reason: "P3-T029 container activation/rollback acceptance",
  });
}

async function fetchText(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  return {
    status: response.status,
    text,
    headers: response.headers,
    cacheControl: response.headers.get("cache-control"),
    vary: response.headers.get("vary"),
  };
}

async function waitForContent(url, pattern, timeoutMs = 8000) {
  const started = Date.now();
  let last = "";
  await waitFor(
    `content ${pattern} at ${url}`,
    async () => {
      const result = await fetchText(url);
      last = result.text.slice(0, 400);
      if (result.status !== 200) return false;
      if (pattern.test(result.text)) return true;
      return false;
    },
    timeoutMs,
    100,
  );
  return Date.now() - started;
}

// ------------------------------------------------------------------- browser
function newPage(context) {
  return context.newPage().then(async (page) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      // Expected network noise is not a page error: the pre-login session
      // probe answers 401 and the embedded SPA has no favicon asset.
      if (
        message.type() === "error" &&
        !/favicon/i.test(message.text()) &&
        !/Failed to load resource/i.test(message.text())
      ) {
        errors.push(message.text());
      }
    });
    return { page, errors };
  });
}

async function screenshot(page, name) {
  const target = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: target, fullPage: true });
  report.screenshots.push(path.relative(root, target));
}

// ------------------------------------------------------------------- steps
async function main() {
  report.ports = {
    postgres: await freePort(),
    rustfs: await freePort(),
    meilisearch: await freePort(),
    server: await freePort(),
    renderer: await freePort(),
  };
  serverBase = `http://127.0.0.1:${report.ports.server}`;
  rendererBase = `http://127.0.0.1:${report.ports.renderer}`;

  // 1) first boot: infrastructure -> schema -> one command for all six units.
  // The Core server validates the schema at startup (bootstrap SiteRuntime
  // sync), so the versioned migration must run on the empty database first.
  compose(["build"], { timeout: 900000 });
  compose(["up", "-d", "--wait", "postgres", "rustfs", "meilisearch"], {
    timeout: 300000,
  });
  run("pnpm", ["db:migrate"], {
    env: {
      DOCFABRIC_DB_CONTAINER: `${project}-postgres-1`,
      PGDATABASE: "docfabric",
    },
    timeout: 300000,
    label: "db-migrate",
  });
  compose(["up", "-d", "--wait"], { timeout: 300000 });
  const ps = compose(["ps", "--format", "json"]);
  const rows = ps.stdout
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, 6, `expected six services, got ${rows.length}`);
  for (const expected of [
    "postgres-1",
    "rustfs-1",
    "meilisearch-1",
    "server-1",
    "worker-1",
    "renderer-1",
  ]) {
    const row = rows.find(
      (candidate) => candidate.Name === `${project}-${expected}`,
    );
    assert.ok(row, `${expected} missing from docker compose ps`);
    assert.equal(row.State, "running", `${expected} is not running`);
    assert.equal(row.Health, "healthy", `${expected} is not healthy`);
  }
  markPass(
    "one `docker compose --profile apps up -d --wait` command brought up six services, all healthy (after the first-boot migration)",
  );

  // Image metadata and runtime users.
  for (const [key, image] of Object.entries({
    server: "docfabric/docfabric-server:p3t029-e2e",
    worker: "docfabric/docfabric-worker:p3t029-e2e",
    renderer: "docfabric/site-renderer:p3t029-e2e",
  })) {
    const inspected = docker([
      "image",
      "inspect",
      "--format",
      "{{.Id}}|{{.Size}}|{{.Config.User}}",
      image,
    ]).stdout.trim();
    const [id, size, user] = inspected.split("|");
    report.images[key] = { image, id, size: Number(size), user };
    assert.ok(
      user && !["root", "0", "0:0"].includes(user),
      `${image} runs as ${user}`,
    );
  }
  markPass("server/worker/renderer images run as non-root users");

  const workerLogs = docker(["logs", `${project}-worker-1`]).stdout;
  assert.match(workerLogs, /database connection established/);
  assert.match(workerLogs, /worker started/);
  markPass(
    "worker readiness is visible in logs (database connection established + poll loop started)",
  );

  // 2) first administrator (the schema was migrated in step 1)
  const adminEmail = `p3t029-admin-${runSuffix}@example.test`;
  let adminPassword = "p3t029-admin-password";
  const bootstrap = run(
    process.env.DOCFABRIC_GO_BIN ?? "go",
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      `p3t029-admin-${runSuffix}`,
      "--organization-id",
      `p3t029-org-${runSuffix}`,
      "--display-name",
      "P3-T029 Admin",
      "--organization-name",
      `P3-T029 ${runSuffix}`,
      "--email",
      adminEmail,
      "--password",
      adminPassword,
    ],
    {
      cwd: path.join(root, "backend"),
      env: {
        PGHOST: "127.0.0.1",
        PGPORT: String(report.ports.postgres),
        PGUSER: "docfabric_app",
        PGPASSWORD: "docfabric-dev-app",
        PGDATABASE: "docfabric",
      },
      timeout: 300000,
      label: "identity-bootstrap",
    },
  );
  const identity = JSON.parse(bootstrap.stdout.trim());
  adminToken = identity.bearerToken;
  organizationId = identity.organizationId;
  adminUserId = identity.principalId;
  markPass(
    "the trusted identity bootstrap created the first Organization administrator on the migrated database",
  );

  // 3) real content through the real Core API (bearer = operator credential)
  const createdProject = await ok("POST", "/projects", {
    organizationId,
    name: `Container Deployment ${runSuffix}`,
    defaultLocale: "en",
  });
  projectId = createdProject.body.projectId;
  const publicSpace = await ok("POST", `/projects/${projectId}/spaces`, {
    name: "Public Space",
  });
  const restrictedSpace = await ok("POST", `/projects/${projectId}/spaces`, {
    name: "Restricted Space",
  });
  const publicDoc = await publishDoc(
    publicSpace.body.spaceId,
    "Container guide v1",
    kdoc("Container guide v1"),
  );
  await publishDoc(
    restrictedSpace.body.spaceId,
    "Restricted runbook v1",
    kdoc("Restricted runbook v1"),
    "Internal",
  );
  const publicSite = await createSite(
    "Container Help Center",
    publicSpace.body.spaceId,
    "public",
  );
  const restrictedSite = await createSite(
    "Container Internal",
    restrictedSpace.body.spaceId,
    "restricted",
  );
  const publicBuild1 = await buildSite(publicSite.siteId);
  await activateBuild(publicSite.siteId, publicBuild1.buildId);
  const restrictedBuild = await buildSite(restrictedSite.siteId);
  await activateBuild(restrictedSite.siteId, restrictedBuild.buildId);
  const publicEnvelope = await ok(
    "GET",
    `/public/sites/${publicSite.siteId}/publication`,
  );
  const publicRoute = publicEnvelope.body.manifest.documents[0].route;
  const publicUrl = `${rendererBase}/s/${publicSite.slug}${publicRoute}`;
  const restrictedUrl = `${rendererBase}/s/${restrictedSite.slug}`;
  const firstPublic = await waitForContent(publicUrl, /Container guide v1/);
  assert.ok(firstPublic < 10000);
  markPass(
    "public and restricted Sites built, activated and served by the containerized renderer",
  );
  const workerAfterBuild = docker(["logs", `${project}-worker-1`]).stdout;
  assert.match(workerAfterBuild, /event processed/);
  markPass(
    "worker consumed real Core events (claim/build/projection) through the container network",
  );

  // 4) browser login -> org runtime probe -> direct-open the live Site
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const { page, errors } = await newPage(context);
    await page.goto(`${serverBase}/admin/`, { waitUntil: "domcontentloaded" });
    await page.locator("#login-identifier").waitFor({ timeout: 30000 });
    await page.fill("#login-identifier", adminEmail);
    await page.fill("#login-password", adminPassword);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.waitForFunction(() => !location.hash.includes("#/login"), {
      timeout: 30000,
    });
    // The bootstrap password is a one-time credential: complete the real
    // forced password change instead of clearing the flag in the database.
    const forced = page.locator("#force-current-password");
    const forcedVisible = await forced
      .waitFor({ timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (forcedVisible) {
      await page.fill("#force-current-password", adminPassword);
      await page.fill("#force-new-password", `${adminPassword}-v2`);
      await page.fill("#force-confirm-password", `${adminPassword}-v2`);
      await page.getByRole("button", { name: "保存并进入控制台" }).click();
      await page.locator("#force-current-password").waitFor({
        state: "hidden",
        timeout: 30000,
      });
      adminPassword = `${adminPassword}-v2`;
    }
    markPass(
      "Chromium logged in at http://<server>/admin/ against the embedded admin console (forced password change completed)",
    );

    // anonymous API still 401 (auth is never bypassed by the /admin mount)
    const anonymous = await api(
      "GET",
      `/projects?organizationId=${organizationId}`,
      undefined,
      {
        token: "",
      },
    );
    assert.equal(anonymous.status, 401);

    await page.goto(`${serverBase}/admin/#/org/runtimes`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByText("组织默认", { exact: true })
      .waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: "测试连通性" }).click();
    await page.getByText(/在线/).first().waitFor({ timeout: 30000 });
    const runtimeList = await ok(
      "GET",
      `/organizations/${organizationId}/site-runtimes`,
    );
    const bootstrapRuntime = runtimeList.body.items.find(
      (runtime) => runtime.isDefault,
    );
    assert.ok(bootstrapRuntime, "bootstrap SiteRuntime missing");
    assert.equal(bootstrapRuntime.internalUrl, "http://renderer:4321");
    markPass(
      "Core probed http://renderer:4321/_healthz through the container network (ALLOW_LOOPBACK=false) and the admin page reports 在线",
    );

    await page.goto(`${serverBase}/admin/#/project/${projectId}/sites`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator('[data-testid="site-management"]').waitFor({
      timeout: 30000,
    });
    const liveLink = page.locator(
      `a[data-testid="site-row-live-${publicSite.siteId}"]`,
    );
    await liveLink.waitFor({ timeout: 30000 });
    const [popup] = await Promise.all([
      context.waitForEvent("page"),
      liveLink.click(),
    ]);
    await popup.waitForLoadState("domcontentloaded");
    assert.equal(popup.url(), `${rendererBase}/s/${publicSite.slug}`);
    assert.match(await popup.content(), /Container Help Center/);
    await popup.close();
    await screenshot(page, "01-admin-sites-1440");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="site-management"]').waitFor({
      timeout: 30000,
    });
    await screenshot(page, "02-admin-sites-390");
    assert.deepEqual(errors, []);
    markPass(
      "「访问真实站点 ↗」 opened the renderer primaryEntrypoint /s/<slug> at 1440/390 without console errors",
    );
    await context.close();

    // 5) activation + rollback timing, containers never restart
    const serverStarted = docker([
      "inspect",
      "--format",
      "{{.State.StartedAt}}",
      `${project}-server-1`,
    ]).stdout.trim();
    const rendererStarted = docker([
      "inspect",
      "--format",
      "{{.State.StartedAt}}",
      `${project}-renderer-1`,
    ]).stdout.trim();
    await approveRevision(
      publicDoc,
      "Container guide v2",
      kdoc("Container guide v2"),
    );
    const publicBuild2 = await buildSite(publicSite.siteId);
    const activationStart = Date.now();
    await activateBuild(publicSite.siteId, publicBuild2.buildId);
    await waitForContent(publicUrl, /Container guide v2/, 8000);
    const activationMs = Date.now() - activationStart;
    assert.ok(
      activationMs >= 0 && activationMs <= 5500,
      `activation took ${activationMs}ms`,
    );
    const rollbackStart = Date.now();
    await rollbackBuild(publicSite.siteId, publicBuild1.buildId);
    await waitForContent(publicUrl, /Container guide v1/, 8000);
    const rollbackMs = Date.now() - rollbackStart;
    assert.ok(rollbackMs <= 5500, `rollback took ${rollbackMs}ms`);
    assert.equal(
      docker([
        "inspect",
        "--format",
        "{{.State.StartedAt}}",
        `${project}-server-1`,
      ]).stdout.trim(),
      serverStarted,
    );
    assert.equal(
      docker([
        "inspect",
        "--format",
        "{{.State.StartedAt}}",
        `${project}-renderer-1`,
      ]).stdout.trim(),
      rendererStarted,
    );
    report.activation = {
      activationMs,
      rollbackMs,
      activationStartedAt: activationStart,
      rollbackStartedAt: rollbackStart,
    };
    markPass(
      `activation reached the reader in ${activationMs}ms and rollback in ${rollbackMs}ms without restarting containers`,
    );

    // 6) restricted Site: 401 -> local login -> no-store/Vary -> 403
    const anonymousRestricted = await fetchText(restrictedUrl, {
      redirect: "manual",
    });
    assert.equal(anonymousRestricted.status, 401);
    assert.equal(anonymousRestricted.cacheControl, "no-store, private");
    assert.match(String(anonymousRestricted.vary), /Cookie/);
    assert.match(String(anonymousRestricted.vary), /Authorization/);
    assert.doesNotMatch(anonymousRestricted.text, /Restricted runbook/);
    markPass(
      "restricted Site answers generic 401 with Cache-Control: no-store, private and Vary: Cookie, Authorization",
    );

    const member = await ok(
      "POST",
      `/organizations/${organizationId}/members`,
      {
        email: `p3t029-reader-${runSuffix}@example.test`,
        username: `p3t029read${runSuffix}`,
        displayName: "P3-T029 Reader",
        initialPassword: "p3t029-reader-password",
        role: "viewer",
      },
    );
    const readerUserId = member.body.userId;
    const permissions = await ok("GET", `/projects/${projectId}/permissions`);
    await ok(
      "PUT",
      `/projects/${projectId}/permissions`,
      { userId: readerUserId, role: "viewer" },
      { headers: { "if-match": permissions.etag } },
    );
    // The member API forces a first password change; clear only that flag so
    // the reader journey stays on Site access (same fixture step as P3-T025).
    docker([
      "exec",
      `${project}-postgres-1`,
      "psql",
      "-U",
      "postgres",
      "-d",
      "docfabric",
      "-c",
      `UPDATE users SET must_change_password=false WHERE id='${readerUserId}'`,
    ]);

    const readerContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const reader = await newPage(readerContext);
    await reader.page.goto(restrictedUrl, { waitUntil: "domcontentloaded" });
    await reader.page.locator('input[name="identifier"]').waitFor({
      timeout: 30000,
    });
    await reader.page.fill(
      'input[name="identifier"]',
      `p3t029-reader-${runSuffix}@example.test`,
    );
    await reader.page.fill('input[name="password"]', "p3t029-reader-password");
    await reader.page.getByRole("button", { name: "使用本地账号登录" }).click();
    await reader.page.waitForURL(new RegExp(`^${restrictedUrl}`), {
      timeout: 30000,
    });
    await reader.page.waitForLoadState("domcontentloaded");
    const restrictedDocHref = await reader.page
      .locator(`a[href^="/s/${restrictedSite.slug}/"]`)
      .first()
      .getAttribute("href");
    assert.ok(restrictedDocHref, "restricted Site document link missing");
    await reader.page.goto(`${rendererBase}${restrictedDocHref}`, {
      waitUntil: "domcontentloaded",
    });
    assert.match(await reader.page.content(), /Restricted runbook v1/);
    const session = (await readerContext.cookies()).find(
      (cookie) => cookie.name === "docfabric_session",
    );
    assert.ok(session, "renderer session cookie missing");
    assert.equal(session.path, `/s/${restrictedSite.slug}`);
    const authorized = await fetchText(`${rendererBase}${restrictedDocHref}`, {
      headers: { cookie: `docfabric_session=${session.value}` },
    });
    assert.equal(authorized.status, 200);
    assert.equal(authorized.cacheControl, "no-store, private");
    assert.match(String(authorized.vary), /Cookie/);
    await screenshot(reader.page, "03-restricted-reader-1440");
    markPass(
      "restricted local-account login restores the Site page and keeps no-store, private + Vary on authorized responses",
    );

    const revokeView = await ok("GET", `/projects/${projectId}/permissions`);
    await ok(
      "PUT",
      `/projects/${projectId}/permissions`,
      { userId: readerUserId, role: null },
      { headers: { "if-match": revokeView.etag } },
    );
    const revoked = await fetchText(restrictedUrl, {
      headers: { cookie: `docfabric_session=${session.value}` },
    });
    assert.equal(revoked.status, 403);
    assert.doesNotMatch(revoked.text, /Restricted runbook/);
    assert.equal(revoked.cacheControl, "no-store, private");
    assert.match(String(revoked.vary), /Authorization/);
    await readerContext.close();
    markPass(
      "revoking the Project role flips the next request to a generic 403 with no Site content",
    );

    // 7) SSRF guard positive cases with ALLOW_LOOPBACK=false
    for (const [label, internalUrl] of [
      ["loopback", "http://127.0.0.1:4321"],
      ["metadata", "http://169.254.169.254"],
    ]) {
      const blocked = await api(
        "POST",
        `/organizations/${organizationId}/site-runtimes`,
        {
          name: `blocked-${label}`,
          kind: "managed_multi_site",
          publicBaseUrl: `https://blocked-${label}.example.test`,
          internalUrl,
        },
      );
      assert.equal(
        blocked.status,
        422,
        `${label} internalUrl was not rejected: ${blocked.status} ${blocked.raw}`,
      );
      assert.match(blocked.raw, /internalUrl/);
    }
    markPass(
      "ALLOW_LOOPBACK=false rejects loopback and metadata internalUrl targets with 422 (SSRF positive case)",
    );
  } finally {
    await browser.close();
  }

  // 8) gen-secret helper stays inside the contract and never repeats
  const secretRun = (index) => {
    const output = compose(
      ["run", "--rm", "--no-deps", "server", "gen-secret"],
      { timeout: 120000 },
    ).stdout;
    const secret = output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^[0-9a-f]{64}$/.test(line))
      .at(-1);
    assert.ok(
      secret,
      `gen-secret output missing a 64-char hex secret: ${output}`,
    );
    return secret;
  };
  const secretOne = secretRun(1);
  const secretTwo = secretRun(2);
  assert.notEqual(secretOne, secretTwo);
  report.genSecret = { length: secretOne.length, distinct: true };
  markPass(
    "`docfabric-server gen-secret` printed a 64-character hex secret twice without repeating",
  );
}

// -------------------------------------------------------------------- driver
async function driver() {
  let failure;
  try {
    await main();
  } catch (error) {
    failure = error;
    report.failure = { message: error.message, stack: error.stack };
    console.error(`FAIL: ${error.message}`);
    try {
      writeLog(
        "compose-logs-failure.log",
        compose(["logs", "--no-color", "--tail", "400"], {
          timeout: 120000,
        }).stdout,
      );
    } catch {
      // The stack may not exist yet; the original failure is what matters.
    }
  } finally {
    report.finishedAt = new Date().toISOString();
    report.passed = !failure;
    fs.writeFileSync(
      path.join(logDir, "compose-e2e-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    if (process.env.DOCFABRIC_E2E_KEEP !== "1") {
      try {
        compose(["down", "--remove-orphans"], { timeout: 180000 });
      } catch (error) {
        console.error(`cleanup warning: ${error.message}`);
      }
    } else {
      console.log(`kept containers for project ${project}`);
    }
  }
  if (failure) process.exit(1);
  console.log(
    `\nP3-T029 compose acceptance: ${report.passes.length} PASS, 0 unverified`,
  );
  for (const pass of report.passes) console.log(`  PASS ${pass}`);
  process.exit(0);
}

await driver();
