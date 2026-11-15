// P8-T004 reader analytics UI acceptance. Disposable PostgreSQL + RustFS +
// real Core server + real Outbox Worker + real Astro private-SSR reader +
// headless Chromium. Proves the reader page-view event, the helpful-vote
// widget (initial, selected, changed, keyboard, error) and the 390px layout
// against real Core rows. Screenshots are supporting evidence, never a
// substitute for the DB assertions.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const root = process.cwd();
const container = `docfabric-p8t004-${process.pid}`;
const storageContainer = `${container}-storage`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p8t004-ui-"));
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const migrationsManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
let server;
let worker;
let frontend;
let browser;

function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `${bin} failed: ${result.stderr}`);
  return result.stdout.trim();
}
const docker = (...args) => command("docker", args);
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
      "analytics_test",
    ],
    { input: sql },
  );
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  docker(
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=analytics_test",
    "-p",
    "127.0.0.1::5432",
    migrationsManifest.image,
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
          "analytics_test",
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0
    ) {
      ready = true;
      break;
    }
    await sleep(100);
  }
  assert(ready, "PostgreSQL did not become ready");
  query(migrationSQL(loadMigrations()));
  const storage = await startObjectStorage(storageContainer);
  console.log("PASS: disposable PostgreSQL + RustFS ready.");

  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker("port", container, "5432/tcp").split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: "analytics_test",
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "analytics-test",
    DOCFABRIC_S3_PREFIX: "analytics-test/",
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    DOCFABRIC_MEILISEARCH_URL: "http://127.0.0.1:1",
    DOCFABRIC_MEILISEARCH_API_KEY: "analytics-dummy-key",
    DOCFABRIC_ANALYTICS_RETENTION_INTERVAL: "24h",
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "p8t004-admin",
        "--organization-id",
        "p8t004-org",
        "--display-name",
        "Analytics Admin",
        "--organization-name",
        "Analytics Org",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  query(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
VALUES('p8t004p','p8t004-org','Analytics','en','p8t004m0');
INSERT INTO project_memberships VALUES('p8t004p','p8t004-admin','administrator');
INSERT INTO spaces(id,project_id,name) VALUES('p8t004space','p8t004p','Guides');
INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('p8t004doc','p8t004p','p8t004space','p8t004m1');
INSERT INTO document_variants(document_id,locale) VALUES('p8t004doc','en');
INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
VALUES('p8t004doc','en',1,'p8t004wc1','Analytics Guide','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p8t004p1","content":[{"type":"text","text":"This guide explains reader analytics and feedback."}]}]}');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body)
VALUES('p8t004doc','en','p8t004wc1','Analytics Guide','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p8t004p1","content":[{"type":"text","text":"This guide explains reader analytics and feedback."}]}]}');
UPDATE document_variants SET editorial_state='approved', approved_revision=1 WHERE document_id='p8t004doc' AND locale='en';`);

  const port = await freePort();
  const base = `http://127.0.0.1:${port}/api/v1`;
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env,
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env,
  });
  server = spawn(path.join(temp, "server"), [], {
    env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}` },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let serverError = "";
  assert(server.stderr);
  server.stderr.on("data", (chunk) => (serverError += chunk));
  let up = false;
  for (let i = 0; i < 150; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/readyz`);
      if (response.ok) {
        up = true;
        break;
      }
    } catch {}
    if (server.exitCode !== null) break;
    await sleep(100);
  }
  assert(up, `Core not ready: ${serverError}`);
  worker = spawn(path.join(temp, "worker"), [], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let workerError = "";
  assert(worker.stderr);
  worker.stderr.on("data", (chunk) => (workerError += chunk));
  await sleep(600);
  assert.equal(worker.exitCode, null, `worker exited: ${workerError}`);
  console.log("PASS: real Core server and Outbox Worker running.");

  const auth = {
    Authorization: `Bearer ${credential.bearerToken}`,
    "Content-Type": "application/json",
  };
  const idempotent = (suffix) => ({
    ...auth,
    "Idempotency-Key": `p8t004-${suffix}-${crypto.randomUUID()}`,
  });
  const call = async (method, route, body, headers = auth) => {
    const response = await fetch(base + route, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    const decoded = raw ? JSON.parse(raw) : {};
    assert(response.ok, `${method} ${route}: ${response.status} ${raw}`);
    return {
      status: response.status,
      body: decoded,
      headers: response.headers,
    };
  };

  const site = (
    await call(
      "POST",
      "/projects/p8t004p/sites",
      {
        name: "Analytics Reader",
        template: "help-center",
        ownerUserId: "p8t004-admin",
      },
      idempotent("site"),
    )
  ).body.siteId;
  const sources = await call("GET", `/sites/${site}/sources`);
  await call(
    "PUT",
    `/sites/${site}/sources`,
    {
      sources: [
        {
          kind: "space",
          label: "Guides",
          spaceId: "p8t004space",
          collectionId: null,
        },
      ],
    },
    { ...auth, "If-Match": sources.headers.get("ETag") },
  );
  const publication = (
    await call(
      "POST",
      `/sites/${site}/publications`,
      {},
      idempotent("snapshot"),
    )
  ).body.publicationId;
  const build = (
    await call(
      "POST",
      `/sites/${site}/publications/${publication}/builds`,
      { retryOf: null },
      idempotent("build"),
    )
  ).body.buildId;
  let built = false;
  for (let i = 0; i < 200; i++) {
    const detail = await call("GET", `/sites/${site}/builds/${build}`);
    if (detail.body.state === "succeeded") {
      built = true;
      break;
    }
    if (detail.body.state === "failed" || detail.body.state === "cancelled") {
      assert.fail(`build failed: ${JSON.stringify(detail.body)}`);
    }
    await sleep(150);
  }
  assert(built, "build did not succeed");
  const comparison = await call(
    "GET",
    `/sites/${site}/builds/${build}/activation`,
  );
  await call(
    "POST",
    `/sites/${site}/builds/${build}/activation`,
    {
      confirmed: true,
      comparisonToken: comparison.body.comparisonToken,
    },
    idempotent("activate"),
  );
  const manifest = (
    await call("GET", `/public/sites/${site}/publication`, undefined, {})
  ).body.manifest;
  const route = manifest.documents[0].route;
  assert(route, "published document route missing");
  console.log(
    `PASS: official publication ${publication} built and activated at ${route}.`,
  );

  const astroPort = await freePort();
  frontend = spawn(
    "pnpm",
    [
      "--dir",
      "apps/site-renderer",
      "dev",
      "--host",
      "127.0.0.1",
      "--port",
      String(astroPort),
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        DOCFABRIC_SITE_MODE: "private",
        DOCFABRIC_SITE_ID: site,
        DOCFABRIC_CORE_URL: base,
        DOCFABRIC_ORGANIZATION_ID: "p8t004-org",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let frontendOutput = "";
  assert(frontend.stdout && frontend.stderr);
  frontend.stdout.on("data", (chunk) => (frontendOutput += chunk));
  frontend.stderr.on("data", (chunk) => (frontendOutput += chunk));
  const reader = `http://127.0.0.1:${astroPort}`;
  let served = false;
  for (let i = 0; i < 200; i++) {
    try {
      const response = await fetch(reader + "/");
      if (response.ok) {
        served = true;
        break;
      }
    } catch {}
    if (frontend.exitCode !== null) break;
    await sleep(150);
  }
  assert(served, `Astro reader not ready: ${frontendOutput}`);

  const views = () =>
    Number(
      query(
        `SELECT count(*) FROM analytics_page_views WHERE site_id='${site}'`,
      ),
    );
  const visitors = () =>
    Number(
      query(
        `SELECT count(DISTINCT visitor_day_key) FROM analytics_page_views WHERE site_id='${site}'`,
      ),
    );
  const votes = () =>
    query(
      `SELECT count(*)||'|'||count(*) FILTER (WHERE helpful) FROM analytics_feedback_votes WHERE site_id='${site}' AND route='${route}'`,
    ).split("|");
  const waitFor = async (predicate, label, timeout = 15000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await predicate()) return;
      await sleep(100);
    }
    assert.fail(`timeout waiting for ${label}`);
  };

  browser = await chromium.launch();
  const consoleErrors = [];
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await page.goto(reader + route);
  await page
    .getByText("This guide explains reader analytics and feedback.")
    .waitFor();
  const helpful = page.locator("[data-feedback-helpful]");
  const notHelpful = page.locator("[data-feedback-not-helpful]");
  const status = page.locator("[data-feedback-status]");
  await page.waitForFunction(
    () => {
      const button = document.querySelector("[data-feedback-helpful]");
      return button instanceof HTMLButtonElement && !button.disabled;
    },
    undefined,
    { timeout: 15000 },
  );
  await waitFor(async () => views() >= 1, "page-view row");
  assert.equal(await helpful.getAttribute("aria-pressed"), "false");
  assert.equal(
    await page.locator("[data-feedback-helpful-count]").textContent(),
    "(0)",
  );
  assert.equal(
    await page.locator("[data-feedback-not-helpful-count]").textContent(),
    "(0)",
  );
  // The Astro dev toolbar is a development-only overlay; hide it so the
  // product screenshots reflect the reader UI.
  await page.addStyleTag({
    content: "astro-dev-toolbar{display:none!important}",
  });
  await page.screenshot({
    path: path.join(screenshots, "P8-T004-reader-feedback.png"),
  });

  await helpful.click();
  await status.filter({ hasText: "感谢反馈" }).waitFor();
  assert.equal(await helpful.getAttribute("aria-pressed"), "true");
  assert.equal(
    await page.locator("[data-feedback-helpful-count]").textContent(),
    "(1)",
  );
  await waitFor(
    async () => votes()[0] === "1" && votes()[1] === "1",
    "helpful vote row",
  );
  await page.screenshot({
    path: path.join(screenshots, "P8-T004-reader-feedback-selected.png"),
  });

  await page.reload();
  await page
    .getByText("This guide explains reader analytics and feedback.")
    .waitFor();
  await page.waitForFunction(
    () => {
      const button = document.querySelector("[data-feedback-helpful]");
      return button instanceof HTMLButtonElement && !button.disabled;
    },
    undefined,
    { timeout: 15000 },
  );
  await waitFor(async () => views() >= 2, "second page-view row");
  assert.equal(
    await helpful.getAttribute("aria-pressed"),
    "true",
    "stored vote restored",
  );
  assert.equal(
    await visitors(),
    1,
    "one UV for the same anonymous session/day",
  );
  assert.equal(
    await page.locator("[data-feedback-helpful-count]").textContent(),
    "(1)",
  );

  await notHelpful.click();
  await status.filter({ hasText: "感谢反馈" }).waitFor();
  assert.equal(await helpful.getAttribute("aria-pressed"), "false");
  assert.equal(await notHelpful.getAttribute("aria-pressed"), "true");
  assert.equal(
    await page.locator("[data-feedback-helpful-count]").textContent(),
    "(0)",
  );
  assert.equal(
    await page.locator("[data-feedback-not-helpful-count]").textContent(),
    "(1)",
  );
  await waitFor(
    async () => votes()[0] === "1" && votes()[1] === "0",
    "changed vote row",
  );

  // Keyboard activation: focus the helpful button and press Enter.
  await helpful.focus();
  assert.equal(
    await page.evaluate(
      () =>
        document.activeElement?.getAttribute("data-feedback-helpful") !== null,
    ),
    true,
  );
  await page.keyboard.press("Enter");
  await status.filter({ hasText: "感谢反馈" }).waitFor();
  assert.equal(await helpful.getAttribute("aria-pressed"), "true");
  await waitFor(
    async () => votes()[0] === "1" && votes()[1] === "1",
    "keyboard vote row",
  );
  console.log(
    "PASS: PV/UV, helpful vote, change and keyboard activation against real Core rows.",
  );

  // Error state: intercept the browser's feedback calls, not the SSR page.
  await page.route("**/analytics/feedback*", (route) =>
    route.fulfill({ status: 503, body: "" }),
  );
  await page.reload();
  await page
    .getByText("This guide explains reader analytics and feedback.")
    .waitFor();
  await status.filter({ hasText: "反馈统计暂不可用" }).waitFor();
  await helpful.click();
  await status.filter({ hasText: "反馈暂时无法记录" }).waitFor();
  await page.unroute("**/analytics/feedback*");
  console.log("PASS: analytics GET/POST failure is non-blocking and honest.");
  await context.close();

  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const mobilePage = await mobile.newPage();
  await mobilePage.goto(reader + route);
  await mobilePage
    .getByText("This guide explains reader analytics and feedback.")
    .waitFor();
  await mobilePage.waitForFunction(
    () => {
      const button = document.querySelector("[data-feedback-helpful]");
      return button instanceof HTMLButtonElement && !button.disabled;
    },
    undefined,
    { timeout: 15000 },
  );
  const overflow = await mobilePage.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(overflow <= 0, `390px horizontal overflow: ${overflow}`);
  await mobilePage.addStyleTag({
    content: "astro-dev-toolbar{display:none!important}",
  });
  const box = await mobilePage.locator("[data-feedback-helpful]").boundingBox();
  assert(box && box.height >= 36, "helpful button touch target too small");
  await mobilePage.screenshot({
    path: path.join(screenshots, "P8-T004-reader-feedback-390.png"),
  });
  await mobile.close();
  // The error-state block intentionally intercepts the feedback GET/POST with
  // 503; Chromium logs those two resource failures. Every other console error
  // is a real failure.
  const unexpected = consoleErrors.filter((text) => !text.includes("503"));
  assert.deepEqual(unexpected, [], `console errors: ${unexpected.join("; ")}`);
  console.log(
    "PASS: 390px layout, touch target, keyboard and console are clean.",
  );
} finally {
  await browser?.close().catch(() => {});
  frontend?.kill("SIGTERM");
  worker?.kill("SIGTERM");
  server?.kill("SIGTERM");
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}

async function freePort() {
  const server = await import("node:net").then((net) => net.createServer());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  await new Promise((resolve) => server.close(resolve));
  return address.port;
}
