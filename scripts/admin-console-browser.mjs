// P3-T028: disposable real stack (PostgreSQL + RustFS + Core binary with the
// embedded admin-web build) and browser closure for the same-origin /admin
// console. Proves: redirect/deep-link/fallback routing, immutable asset caching
// with 304 revalidation, the unauthenticated API staying 401, same-origin
// cookie writes passing the Origin check even when DOCFABRIC_CONSOLE_ORIGINS
// names only an external console, and the login -> organization -> project ->
// document-list journey in a real browser.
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

const root = process.cwd();
const container = `docfabric-console-${process.pid}`;
const storageContainer = `${container}-storage`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-console-"));
const screenshotDir = path.join(
  root,
  "docs/issues/evidence/screenshots/P3-T028",
);
const manifest = JSON.parse(
  fs.readFileSync(path.join(root, "backend/migrations/manifest.json"), "utf8"),
);
const consoleDist = path.join(root, "backend/internal/console/dist");

/** @type {import("node:child_process").ChildProcess | undefined} */
let server;
/** @type {import("playwright").Browser | undefined} */
let browser;
let captured = 0;

/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `${bin} failed: ${result.stderr}`);
  return result.stdout.trim();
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
      "console_test",
    ],
    { input: sql },
  );

/** @param {string} message */
function pass(message) {
  console.log(`PASS: ${message}`);
}

/** @param {import("playwright").Page} page @param {string} name */
async function screenshot(page, name) {
  fs.mkdirSync(screenshotDir, { recursive: true });
  captured += 1;
  const file = path.join(
    screenshotDir,
    `${String(captured).padStart(2, "0")}-${name}.png`,
  );
  await page.screenshot({ path: file });
  console.log(
    `screenshot: ${path.relative(root, file)} (${await page.title()})`,
  );
}

async function main() {
  // 1. Embedded console build: /admin/ base, synced into the Go embed tree.
  command("node", [path.join(root, "scripts/console-embed.mjs"), "--skip-go"], {
    cwd: root,
    env: process.env,
  });
  const builtIndex = fs.readFileSync(
    path.join(consoleDist, "index.html"),
    "utf8",
  );
  assert.ok(
    builtIndex.includes("/admin/assets/"),
    "console embed tree must carry the /admin/ base build",
  );

  // 2. Disposable infrastructure and schema.
  docker(
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=console_test",
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  );
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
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
          "console_test",
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0
    ) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, "disposable PostgreSQL did not become ready");
  query(migrationSQL(loadMigrations()));
  pass("disposable PostgreSQL played every versioned migration");

  const storage = await startObjectStorage(storageContainer);
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker("port", container, "5432/tcp").split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: "console_test",
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "console-test",
    DOCFABRIC_S3_PREFIX: "console-test/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    // Fixed development identity key (hex-encoded 32 bytes); never a secret.
    DOCFABRIC_OIDC_SECRET_KEY:
      "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    // Deliberately external-only allowlist: the embedded same-origin console
    // must not depend on it (P3-T028 Origin rule).
    DOCFABRIC_CONSOLE_ORIGINS: "http://127.0.0.1:5173",
  };
  command(
    "go",
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "console-admin",
      "--organization-id",
      "console-org",
      "--display-name",
      "Console Admin",
      "--organization-name",
      "Console Org",
      "--email",
      "console-admin@docfabric.test",
      "--username",
      "console.admin",
      "--password",
      "console password 1",
    ],
    { cwd: path.join(root, "backend"), env },
  );
  query(
    `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
       VALUES('console-project','console-org','Console Closure','zh-CN','console-v1');
     INSERT INTO project_memberships VALUES('console-project','console-admin','administrator');`,
  );
  pass(
    "identity bootstrap + seeded project (forced first-password change kept)",
  );

  // 3. Free port, binary compile with the embedded build, real server.
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise((resolve) => reserve.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env,
  });
  server = spawn(path.join(temp, "server"), [], {
    env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  for (const stream of [server.stdout, server.stderr]) {
    assert.ok(stream);
    stream.on("data", (chunk) => {
      serverLog += chunk;
    });
  }
  ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${origin}/readyz`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    if (server.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, `Core not ready: ${serverLog}`);
  assert.match(
    serverLog,
    /"msg":"admin console mounted".*"embedded_build":true/,
    "server log must report the embedded console build",
  );
  pass(`real Core binary on ${origin} reports embedded_build=true`);

  // 4. Route, cache and Origin probes over real HTTP.
  const redirect = await fetch(`${origin}/admin`, { redirect: "manual" });
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get("location"), "/admin/");
  pass("GET /admin -> 303 /admin/");

  const index = await fetch(`${origin}/admin/`);
  assert.equal(index.status, 200);
  assert.equal(index.headers.get("cache-control"), "no-store");
  assert.match(index.headers.get("content-type") ?? "", /^text\/html/);
  const indexBody = await index.text();
  const assetPath = indexBody.match(/src="(\/admin\/assets\/[^"]+)"/)?.[1];
  assert.ok(assetPath, "built index must reference /admin/assets/");
  pass("GET /admin/ serves the built entry document with no-store");

  const asset = await fetch(`${origin}${assetPath}`);
  assert.equal(asset.status, 200);
  assert.equal(
    asset.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
  );
  const etag = asset.headers.get("etag");
  assert.ok(etag, "hashed asset must carry a content ETag");
  await asset.arrayBuffer();
  const revalidated = await fetch(`${origin}${assetPath}`, {
    headers: { "If-None-Match": etag },
  });
  assert.equal(revalidated.status, 304);
  pass(`hashed asset ${assetPath} is immutable and revalidates with 304`);

  const fallback = await fetch(
    `${origin}/admin/projects/console-project/documents`,
  );
  assert.equal(fallback.status, 200);
  assert.equal(fallback.headers.get("cache-control"), "no-store");
  assert.ok((await fallback.text()).includes('id="root"'));
  pass("unknown /admin deep link falls back to index.html with no-store");

  assert.equal((await fetch(`${origin}/healthz`)).status, 200);
  assert.equal((await fetch(`${origin}/readyz`)).status, 200);
  const siteRoot = await fetch(`${origin}/s/unregistered-site/page`);
  assert.equal(siteRoot.status, 404);
  pass(
    "/healthz, /readyz and the cross-site root catch-all keep their semantics",
  );

  const anonymous = await fetch(
    `${origin}/api/v1/projects?organizationId=console-org`,
  );
  assert.equal(anonymous.status, 401);
  pass("unauthenticated /api/v1 read stays 401");

  const evilLogin = await fetch(`${origin}/api/v1/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example",
    },
    body: JSON.stringify({
      email: "console-admin@docfabric.test",
      password: "console password 1",
    }),
  });
  assert.equal(evilLogin.status, 403);
  pass("non-allowlisted external Origin is still rejected (403)");

  // 5. Real browser journey through the same-origin console.
  browser = await chromium.launch({
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  /** @type {string[]} */
  const pageErrors = [];
  page.on("pageerror", (error) =>
    pageErrors.push(error.stack ?? error.message),
  );

  await page.goto(`${origin}/admin/`);
  // Anonymous sessions render the login page in place; the hash is set only
  // once a session exists (#/org), so wait for the form, not the URL.
  await page.locator("#login-identifier").waitFor();
  assert.equal(new URL(page.url()).pathname, "/admin/");
  await page.locator("#login-identifier").fill("console-admin@docfabric.test");
  await page.locator("#login-password").fill("console password 1");
  await screenshot(page, "console-login");

  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("heading", { name: "修改临时密码" }).waitFor();
  await page.locator("#force-current-password").fill("console password 1");
  await page.locator("#force-new-password").fill("console password 2");
  await page.locator("#force-confirm-password").fill("console password 2");
  await screenshot(page, "console-forced-password-change");
  await page.getByRole("button", { name: "保存并进入控制台" }).click();
  await page.waitForURL(/#\/org/);
  await page.getByText("Console Closure").first().waitFor();
  await screenshot(page, "console-organization-hub");
  pass(
    "browser login + forced password change reach the organization hub via /admin/",
  );

  await page
    .getByRole("button", { name: /进入项目/ })
    .first()
    .click();
  await page.waitForURL(/#\/project\//);
  const navigation = page.getByRole("navigation", { name: "项目导航" }).first();
  await navigation.getByRole("button", { name: /^文档/ }).first().click();
  await page.waitForURL(/\/documents/);
  await page
    .getByRole("heading", { name: "文档", exact: true })
    .first()
    .waitFor();
  await screenshot(page, "console-project-document-list");
  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("\n")}`);
  pass(
    "browser project entry + document list render through the embedded console",
  );

  // 6. Same-origin cookie writes from the live session, positive and negative.
  const session = (await context.cookies()).find(
    (cookie) => cookie.name === "docfabric_session",
  );
  assert.ok(session, "login must issue the docfabric_session cookie");
  const cookieHeader = `docfabric_session=${session.value}`;
  const createProject = () =>
    fetch(`${origin}/api/v1/projects`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader,
        Origin: origin,
        "Idempotency-Key": "console-origin-write-0001",
      },
      body: JSON.stringify({
        organizationId: "console-org",
        name: "Origin Write Probe",
        defaultLocale: "zh-CN",
      }),
    });
  const created = await createProject();
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  const replayed = await createProject();
  assert.equal(replayed.status, 201);
  assert.equal((await replayed.json()).projectId, createdBody.projectId);
  pass(
    "same-origin cookie write passes the Origin check; idempotent replay returns the same project",
  );

  const evilWrite = await fetch(`${origin}/api/v1/projects`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookieHeader,
      Origin: "https://evil.example",
      "Idempotency-Key": "console-origin-write-0002",
    },
    body: JSON.stringify({
      organizationId: "console-org",
      name: "Evil Probe",
      defaultLocale: "zh-CN",
    }),
  });
  assert.equal(evilWrite.status, 403);
  pass("the same cookie write from an external Origin is rejected (403)");
}

try {
  await main();
  console.log(
    `P3-T028 console closure PASS (${captured} screenshots, evidence docs/issues/evidence/screenshots/P3-T028)`,
  );
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) {
    const child = server;
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve(undefined);
      child.once("exit", resolve);
      setTimeout(() => {
        child.kill("SIGKILL");
        resolve(undefined);
      }, 5000);
    });
  }
  for (const name of [storageContainer, container]) {
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  }
  fs.rmSync(temp, { recursive: true, force: true });
}
