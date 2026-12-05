// Shared isolated full-stack acceptance harness for DocFabric Epics.
// Centralizes disposable PG / RustFS / Meilisearch lifecycle, 0001->latest
// byte-exact md5(row_to_json) upgrade verification, Playwright diagnostics /
// axe / viewport probing, and guaranteed resource teardown (closeAllConnections).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** @param {number} ms */
export const wait = (ms) =>
  new Promise((resolveWait) => setTimeout(resolveWait, ms));

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {{cwd?: string, env?: Record<string, string | undefined>, input?: string, timeout?: number}} [options]
 */
export function runCommand(bin, args, options = {}) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
    env: {
      ...process.env,
      GOTOOLCHAIN: "local",
      ...(options.env ?? {}),
    },
  });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
  );
  return (result.stdout ?? "").trim();
}

/**
 * @template T
 * @param {string} label
 * @param {() => Promise<T> | T} condition
 * @param {number} [timeoutMs]
 * @param {number} [intervalMs]
 * @returns {Promise<T>}
 */
export async function waitFor(
  label,
  condition,
  timeoutMs = 30000,
  intervalMs = 150,
) {
  const deadline = Date.now() + timeoutMs;
  /** @type {unknown} */
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await condition();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await wait(intervalMs);
  }
  const suffix =
    lastError instanceof Error
      ? `: ${lastError.message}`
      : lastError
        ? `: ${String(lastError)}`
        : "";
  throw new Error(`timeout waiting for ${label}${suffix}`);
}

/** @returns {Promise<number>} */
export async function freePort() {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

/**
 * Track disposable containers, child processes, auxiliary HTTP servers,
 * Playwright browsers, and temp directories so `finally` always releases all
 * handles cleanly (calling `closeAllConnections()` on Node HTTP servers so the
 * event loop never hangs).
 */
export function createResourceTracker() {
  /** @type {{label: string, child: import("node:child_process").ChildProcess, log: string}[]} */
  const children = [];
  /** @type {string[]} */
  const containers = [];
  /** @type {http.Server[]} */
  const servers = [];
  /** @type {string[]} */
  const tempDirs = [];
  /** @type {{close: () => Promise<void>}[]} */
  const closables = [];

  return {
    /** @param {string} name */
    trackContainer(name) {
      containers.push(name);
      return name;
    },
    /** @param {http.Server} server */
    trackServer(server) {
      servers.push(server);
      return server;
    },
    /** @param {string} prefix */
    makeTempDir(prefix = "docfabric-acceptance-") {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
      tempDirs.push(dir);
      return dir;
    },
    /** @param {{close: () => Promise<void>}} resource */
    trackClosable(resource) {
      closables.push(resource);
      return resource;
    },
    /**
     * @param {string} label
     * @param {string} bin
     * @param {string[]} args
     * @param {{cwd?: string, env?: Record<string, string | undefined>}} [options]
     */
    startProcess(label, bin, args, options = {}) {
      const child = spawn(bin, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const state = { label, child, log: "" };
      /** @param {Buffer | string} chunk */
      const capture = (chunk) => {
        state.log = (state.log + String(chunk)).slice(-200000);
      };
      child.stdout?.on("data", capture);
      child.stderr?.on("data", capture);
      children.push(state);
      return state;
    },
    /** @param {{child: import("node:child_process").ChildProcess}} state */
    async stopProcess(state) {
      if (!state || state.child.exitCode !== null) return;
      await new Promise((resolveStop) => {
        const timer = setTimeout(() => {
          state.child.kill("SIGKILL");
          resolveStop(undefined);
        }, 5000);
        timer.unref();
        state.child.once("exit", () => {
          clearTimeout(timer);
          resolveStop(undefined);
        });
        state.child.kill("SIGTERM");
      });
    },
    /** @param {{keepContainers?: boolean}} [options] */
    async dispose(options = {}) {
      for (const server of servers.reverse()) {
        try {
          server.closeAllConnections?.();
          await new Promise((resolveClose) =>
            server.close(() => resolveClose(undefined)),
          );
        } catch {
          // Best-effort cleanup in finally.
        }
      }
      for (const closable of closables.reverse()) {
        try {
          await closable.close();
        } catch {
          // Best-effort cleanup in finally.
        }
      }
      for (const state of [...children].reverse()) {
        try {
          await this.stopProcess(state);
        } catch {
          // Best-effort cleanup in finally.
        }
      }
      if (!options.keepContainers) {
        for (const container of [...containers].reverse()) {
          spawnSync("docker", ["rm", "--force", "--volumes", container], {
            stdio: "ignore",
          });
        }
      }
      for (const dir of [...tempDirs].reverse()) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup in finally.
        }
      }
    },
  };
}

/** @param {string} composePath */
export function readComposeDigests(
  composePath = path.join(repoRoot, "deploy/compose.yaml"),
) {
  const compose = fs.readFileSync(composePath, "utf8");
  const pgMatch = compose.match(/image:\s*(postgres@sha256:[0-9a-f]{64})/);
  const meiliMatch = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(pgMatch, "deploy/compose.yaml must pin PostgreSQL by digest");
  assert(meiliMatch, "deploy/compose.yaml must pin Meilisearch by digest");
  return { postgresImage: pgMatch[1], meilisearchImage: meiliMatch[1] };
}

/**
 * Start a disposable PostgreSQL container bound to loopback and expose SQL helpers.
 * @param {ReturnType<typeof createResourceTracker>} tracker
 * @param {string} containerName
 * @param {{image?: string}} [options]
 */
export async function startPostgres(tracker, containerName, options = {}) {
  const image = options.image ?? readComposeDigests().postgresImage;
  tracker.trackContainer(containerName);
  runCommand("docker", [
    "run",
    "-d",
    "--name",
    containerName,
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    image,
  ]);
  const mapping = runCommand("docker", ["port", containerName, "5432/tcp"]);
  const port = Number(mapping.split(":").at(-1));
  assert(Number.isInteger(port) && port > 0, `bad postgres port: ${mapping}`);

  /** @param {string} db */
  const psqlArgs = (db) => [
    "exec",
    "-i",
    containerName,
    "psql",
    "-h",
    "127.0.0.1",
    "-U",
    "postgres",
    "-XAt",
    "-v",
    "ON_ERROR_STOP=on",
    "-d",
    db,
  ];

  /** @param {string} db @param {string} sql */
  const queryDb = (db, sql) =>
    runCommand("docker", [...psqlArgs(db), "-c", sql]);

  /** @param {string} db @param {string} sql */
  const applySQL = (db, sql) =>
    runCommand("docker", psqlArgs(db), { input: sql });

  /** @param {string} db */
  const createDb = (db) =>
    runCommand("docker", [
      "exec",
      containerName,
      "createdb",
      "-U",
      "postgres",
      db,
    ]);

  await waitFor(
    "postgres ready",
    () => queryDb("postgres", "SELECT 1") === "1",
    90000,
  );

  return { container: containerName, image, port, queryDb, applySQL, createDb };
}

/**
 * Start disposable RustFS and create the target bucket using AWS4-HMAC-SHA256.
 * @param {ReturnType<typeof createResourceTracker>} tracker
 * @param {string} containerName
 * @param {string} bucket
 */
export async function startRustfsWithBucket(tracker, containerName, bucket) {
  tracker.trackContainer(containerName);
  const storage = await startObjectStorage(containerName);
  const now = new Date();
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = crypto
    .createHash("sha256")
    .update(Buffer.alloc(0))
    .digest("hex");
  const canonicalPath = "/" + encodeURIComponent(bucket);
  const host = new URL(storage.endpoint).host;
  const contentType = "application/xml";
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    "PUT",
    canonicalPath,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/us-east-1/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  /** @param {crypto.BinaryLike} key @param {crypto.BinaryLike} data */
  const hmac = (key, data) =>
    crypto.createHmac("sha256", key).update(data).digest();
  const signingKey = hmac(
    hmac(hmac(hmac("AWS4" + storage.secretKey, dateStamp), "us-east-1"), "s3"),
    "aws4_request",
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign)
    .digest("hex");
  const response = await fetch(`${storage.endpoint}${canonicalPath}`, {
    method: "PUT",
    headers: {
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${storage.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: Buffer.alloc(0),
  });
  assert.ok(
    (response.status >= 200 && response.status < 300) ||
      response.status === 409,
    `S3 bucket create -> ${response.status}`,
  );
  return { ...storage, bucket };
}

/**
 * Start a disposable Meilisearch container bound to loopback.
 * @param {ReturnType<typeof createResourceTracker>} tracker
 * @param {string} containerName
 * @param {{image?: string, masterKey?: string}} [options]
 */
export async function startMeilisearch(tracker, containerName, options = {}) {
  const image = options.image ?? readComposeDigests().meilisearchImage;
  const masterKey =
    options.masterKey ?? `acceptance-${crypto.randomBytes(12).toString("hex")}`;
  tracker.trackContainer(containerName);
  runCommand("docker", [
    "run",
    "-d",
    "--name",
    containerName,
    "--publish",
    "127.0.0.1::7700",
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${masterKey}`,
    image,
  ]);
  const port = Number(
    runCommand("docker", ["port", containerName, "7700/tcp"]).split(":").at(-1),
  );
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitFor(
    "meilisearch ready",
    async () => {
      try {
        return (await fetch(`${baseUrl}/health`)).ok;
      } catch {
        return false;
      }
    },
    90000,
  );
  return { container: containerName, image, port, baseUrl, masterKey };
}

/**
 * Build the deterministic per-table `count:md5(row_to_json)` digest SQL used to
 * prove forward migrations preserve every pre-existing row byte-for-byte.
 * @param {string} table
 */
export function buildTableDigestSql(table) {
  assert.match(table, /^[a-z_][a-z0-9_]*$/, `invalid table name: ${table}`);
  return `SELECT count(*)::text || ':' || COALESCE(md5(string_agg(h, '' ORDER BY h)), '') FROM (SELECT md5(row_to_json(t)::text) AS h FROM public.${table} t) s`;
}

/**
 * Execute an isolated `fromCount -> migrations.length` forward upgrade drill on
 * a fresh database, verifying zero byte drift across all existing tables,
 * unchanged historical checksums, zero synthetic outbox/audit rows, and
 * idempotent replay.
 * @param {{
 *   pg: Awaited<ReturnType<typeof startPostgres>>,
 *   database: string,
 *   migrations: ReturnType<import("./db-migrate.mjs").loadMigrations>,
 *   fromCount: number,
 *   seedSql: string,
 *   expectedNewTables?: string[]
 * }} params
 */
export function verifyForwardMigrationUpgrade({
  pg,
  database,
  migrations,
  fromCount,
  seedSql,
  expectedNewTables = [],
}) {
  assert(
    fromCount >= 1 && fromCount <= migrations.length,
    `invalid fromCount ${fromCount}`,
  );
  pg.createDb(database);
  pg.applySQL(database, migrationSQL(migrations.slice(0, fromCount)));
  assert.equal(
    pg.queryDb(database, "SELECT max(version) FROM schema_migrations"),
    String(fromCount),
  );
  const checksumBefore = pg.queryDb(
    database,
    `SELECT string_agg(version::text || ':' || checksum, ',' ORDER BY version) FROM schema_migrations`,
  );
  pg.applySQL(database, seedSql);

  const existingTables = pg
    .queryDb(
      database,
      `SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations' ORDER BY tablename`,
    )
    .split("\n")
    .filter(Boolean);
  const baselineDigests = Object.fromEntries(
    existingTables.map((table) => [
      table,
      pg.queryDb(database, buildTableDigestSql(table)),
    ]),
  );
  const outboxBefore = pg.queryDb(
    database,
    "SELECT count(*) FROM outbox_events",
  );
  const auditBefore = pg.queryDb(
    database,
    "SELECT count(*) FROM core_change_audit",
  );

  // Apply full migrations + idempotent replay.
  pg.applySQL(database, migrationSQL(migrations));
  pg.applySQL(database, migrationSQL(migrations));

  assert.equal(
    pg.queryDb(database, "SELECT max(version) FROM schema_migrations"),
    String(migrations.length),
  );
  assert.equal(
    pg.queryDb(database, "SELECT count(*) FROM schema_migrations"),
    String(migrations.length),
  );
  assert.equal(
    pg.queryDb(
      database,
      `SELECT string_agg(version::text || ':' || checksum, ',' ORDER BY version) FROM schema_migrations WHERE version <= ${fromCount}`,
    ),
    checksumBefore,
    "historical migration checksums must stay byte-identical",
  );
  assert.equal(
    pg.queryDb(database, "SELECT count(*) FROM outbox_events"),
    outboxBefore,
    "forward migration must not synthesize outbox_events",
  );
  assert.equal(
    pg.queryDb(database, "SELECT count(*) FROM core_change_audit"),
    auditBefore,
    "forward migration must not synthesize core_change_audit",
  );
  for (const table of expectedNewTables) {
    assert.equal(
      pg.queryDb(database, `SELECT count(*) FROM public.${table}`),
      "0",
      `new table ${table} must start empty`,
    );
  }
  /** @type {{table: string, before: string, after: string}[]} */
  const drift = [];
  for (const table of existingTables) {
    const after = pg.queryDb(database, buildTableDigestSql(table));
    if (after !== baselineDigests[table]) {
      drift.push({ table, before: baselineDigests[table], after });
    }
  }
  assert.deepEqual(drift, [], `existing table drift: ${JSON.stringify(drift)}`);

  return {
    database,
    from: fromCount,
    to: migrations.length,
    tablesBefore: existingTables.length,
    outboxEvents: Number(outboxBefore),
    auditRows: Number(auditBefore),
    idempotentReplay: true,
  };
}

/**
 * Attach standardized Playwright diagnostics (`pageerror`, `console.error`, >=500
 * HTTP responses), while honoring explicit scene-scoped expected absence rules.
 * @param {any} page
 * @param {{
 *   sceneName?: () => string,
 *   expectedAbsences?: {status: number, pattern: RegExp, scene?: string}[],
 *   onError?: (entry: {scene: string, kind: string, text: string, source?: string}) => void
 * }} [options]
 */
export function attachPageDiagnostics(page, options = {}) {
  /** @type {string[]} */
  const errors = [];
  const sceneName = options.sceneName ?? (() => "default");
  const expected = options.expectedAbsences ?? [];
  /** @type {{scene: string, status: number, source: string, text: string}[]} */
  const expectedHits = [];

  /** @param {string} text */
  const statusOfConsoleText = (text) => {
    const match = /status of (\d{3})/.exec(text);
    return match ? Number(match[1]) : null;
  };
  /** @param {number} status @param {string} url @param {string} scene */
  const isExpected = (status, url, scene) =>
    expected.some(
      (entry) =>
        entry.status === status &&
        entry.pattern.test(url) &&
        (!entry.scene || scene.startsWith(entry.scene)),
    );

  page.on("pageerror", (/** @type {unknown} */ error) => {
    const text = String(error);
    errors.push(`pageerror: ${text}`);
    options.onError?.({ scene: sceneName(), kind: "pageerror", text });
  });
  page.on("console", (/** @type {any} */ message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const source = message.location()?.url ?? "";
    if (/favicon\.ico/.test(text) || /favicon\.ico/.test(source)) return;
    const status = statusOfConsoleText(text);
    const scene = sceneName();
    if (status !== null && isExpected(status, source, scene)) {
      expectedHits.push({ scene, status, source, text });
      return;
    }
    errors.push(`console: ${text}${source ? ` @ ${source}` : ""}`);
    options.onError?.({
      scene,
      kind: "console.error",
      text,
      source,
    });
  });
  page.on("response", (/** @type {any} */ response) => {
    const status = response.status();
    if (status < 500) return;
    const text = `${status} ${response.url()}`;
    errors.push(`http ${text}`);
    options.onError?.({ scene: sceneName(), kind: "http", text });
  });

  return { errors, expectedHits };
}

/**
 * Run `@axe-core/playwright` WCAG 2.0/2.1 A/AA scan and assert zero
 * critical/serious violations.
 * @param {any} page
 * @param {string} label
 * @param {{AxeBuilder: any, includeSelector?: string | null}} options
 */
export async function assertAxeZero(page, label, options) {
  let builder = new options.AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
  ]);
  if (options.includeSelector)
    builder = builder.include(options.includeSelector);
  const results = await builder.analyze();
  const blocking = results.violations.filter(
    (/** @type {any} */ v) => v.impact === "critical" || v.impact === "serious",
  );
  assert.deepEqual(
    blocking.map(
      (/** @type {any} */ v) => `${v.id}:${v.impact}(${v.nodes.length})`,
    ),
    [],
    `${label}: axe critical/serious ${JSON.stringify(
      blocking.map((/** @type {any} */ v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes
          .slice(0, 3)
          .map((/** @type {any} */ n) => n.html.slice(0, 200)),
      })),
    )}`,
  );
  return {
    critical: results.violations.filter(
      (/** @type {any} */ v) => v.impact === "critical",
    ).length,
    serious: results.violations.filter(
      (/** @type {any} */ v) => v.impact === "serious",
    ).length,
    all: results.violations.length,
  };
}

/**
 * Measure horizontal overflow on `documentElement` and optionally a scoped root.
 * @param {any} page
 * @param {string | null} [rootSelector]
 */
export async function measureHorizontalOverflow(page, rootSelector = null) {
  return page.evaluate((/** @type {string | null} */ selector) => {
    const doc = document.documentElement;
    const root = selector ? document.querySelector(selector) : null;
    /** @type {{tag: string, cls: string, over: number}[]} */
    const offenders = [];
    if (root) {
      for (const el of root.querySelectorAll("*")) {
        const rect = el.getBoundingClientRect();
        const parent = el.parentElement?.getBoundingClientRect();
        if (!parent) continue;
        if (rect.width > 0 && rect.right > parent.right + 1.5) {
          offenders.push({
            tag: el.tagName.toLowerCase(),
            cls: String(el.className ?? "").slice(0, 80),
            over: Math.round(rect.right - parent.right),
          });
        }
      }
    }
    return {
      documentOverflowPx: doc.scrollWidth - doc.clientWidth,
      rootOverflowPx: root
        ? Math.max(0, root.scrollWidth - root.clientWidth)
        : 0,
      offenders: offenders.slice(0, 5),
    };
  }, rootSelector);
}

/**
 * Probe a page across viewports (default 1440x900 & 390x844) and light/dark
 * color schemes, asserting zero horizontal overflow and zero critical/serious axe.
 * @param {any} page
 * @param {{
 *   label: string,
 *   AxeBuilder: any,
 *   viewports?: {name: string, width: number, height: number}[],
 *   schemes?: ("light" | "dark")[],
 *   rootSelector?: string | null,
 *   afterTheme?: (page: any, scheme: "light" | "dark") => Promise<void>
 * }} options
 */
export async function probeResponsiveAndAxe(page, options) {
  const viewports = options.viewports ?? [
    { name: "desktop", width: 1440, height: 900 },
    { name: "mobile", width: 390, height: 844 },
  ];
  const schemes = options.schemes ?? ["light", "dark"];
  const results = [];
  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const scheme of schemes) {
      await page.emulateMedia({ colorScheme: scheme });
      if (options.afterTheme) await options.afterTheme(page, scheme);
      await wait(120);
      const overflow = await measureHorizontalOverflow(
        page,
        options.rootSelector ?? null,
      );
      assert.equal(
        overflow.documentOverflowPx,
        0,
        `${options.label} (${vp.name}/${scheme}) document overflow: ${JSON.stringify(overflow)}`,
      );
      const axe = await assertAxeZero(
        page,
        `${options.label} (${vp.name}/${scheme})`,
        { AxeBuilder: options.AxeBuilder },
      );
      results.push({ viewport: vp.name, scheme, overflow, axe });
    }
  }
  return results;
}

/**
 * Log in via Core `/api/v1/auth/login` and return the `docfabric_session` cookie.
 * @param {string} coreBase
 * @param {string} identifier
 * @param {string} password
 */
export async function loginCoreSession(coreBase, identifier, password) {
  const response = await fetch(`${coreBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier, password }),
  });
  assert.equal(
    response.status,
    200,
    `login failed for ${identifier}: ${response.status}`,
  );
  const rawCookies = response.headers.getSetCookie?.() ?? [];
  const sessionCookie = rawCookies
    .map((c) => c.split(";")[0])
    .find((pair) => pair.startsWith("docfabric_session="));
  assert(sessionCookie, `missing docfabric_session cookie for ${identifier}`);
  return sessionCookie;
}
