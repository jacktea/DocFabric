// @ts-nocheck
// P8-T040: P8-E11 (v1.2-A) full closed-loop acceptance on a disposable real
// isolated stack (PostgreSQL 17.2 + RustFS + Meilisearch v1.55.0 + compiled
// docfabric-server / docfabric-worker / identity-bootstrap + production
// site-renderer and admin-web builds + Playwright Chromium and
// @axe-core/playwright).
//
// Modules:
//   A. 0018 -> 0019 upgrade drill: seed active core_change_audit, expired
//      processed outbox events (audited + plain), dead projection/build rows and
//      webhook_deliveries (dead/succeeded/is_test); apply 0019 twice, prove 136
//      tables / 45 triggers, zero historical loss, ON DELETE SET NULL without
//      CHECK violations, and history_cleanup preserving audited outbox rows.
//   B. Isolated three-process /metrics: default-off verification, main ports
//      expose no /metrics, Bearer 401/200 on independent ports, Prometheus
//      exposition format, core metrics present, zero high-cardinality business
//      ID labels, and the 15s DB snapshot cache proven end-to-end.
//   C. Audit / DLQ / webhook replay API + Playwright Chromium + axe closed
//      loop: permission matrix 403/404, cursor tampering, CSV formula escaping
//      and JSON export, 10,000+ 422 AUDIT_EXPORT_LIMIT_EXCEEDED, export audit,
//      zero body/secret/URL leakage, webhook single/bulk replay + 409 states +
//      real Worker redelivery + partial-success selection retention, DLQ replay
//      consumed by Worker, non-replayable 409s, discard never claimed, Active
//      Publication zero drift, 1440x900 & 390x844 axe critical/serious = 0 and
//      zero pageerror.
//   D. Real disaster recovery drill: document/Asset/Drawing/Publication/active
//      Site plus both search indexes -> docfabric-backup.sh backup ->
//      verify --online-db -> wipe PG/RustFS/Meilisearch -> restore
//      --confirm-destructive -> 5 object table hashes identical and dual-index
//      search physical isolation with accurate results.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import {
  assertAxeZero,
  attachPageDiagnostics,
  createResourceTracker,
  freePort,
  measureHorizontalOverflow,
  repoRoot,
  runCommand,
  startMeilisearch,
  startPostgres,
  startRustfsWithBucket,
  wait,
  waitFor,
} from "./acceptance-harness.mjs";

const root = repoRoot;
const tracker = createResourceTracker();
// Harden the shared tracker's stop helper: a child killed by a signal has
// exitCode === null and signalCode set, so waiting only on exitCode can hang
// top-level cleanup after a graceful shutdown has already completed.
tracker.stopProcess = async (state) => {
  if (
    !state ||
    !state.child ||
    state.child.exitCode !== null ||
    state.child.signalCode !== null
  ) {
    return;
  }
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
};
const temp = tracker.makeTempDir("docfabric-p8-t040-");
const evidenceRoot = path.join(root, "docs/issues/evidence");
const screenshotDir = path.join(evidenceRoot, "screenshots", "P8-T040");
const reportPath =
  process.env.P8T040_REPORT ?? path.join(evidenceRoot, "P8-T040-report.json");
fs.mkdirSync(screenshotDir, { recursive: true });
fs.mkdirSync(path.dirname(reportPath), { recursive: true });

const skipBuild = process.env.P8T040_SKIP_BUILD === "1";
const onlyModules = new Set(
  (process.env.P8T040_ONLY ?? "A,B,C,D")
    .split(",")
    .map((v) => v.trim().toUpperCase())
    .filter(Boolean),
);
const runModule = (name) => onlyModules.has(name);

const pinnedGoVersion = fs
  .readFileSync(path.join(root, ".go-version"), "utf8")
  .trim();
const resolveGoBin = () => {
  const candidates = [
    path.join(process.env.HOME ?? "", `.go/go${pinnedGoVersion}/bin/go`),
    path.join(process.env.HOME ?? "", `sdk/go${pinnedGoVersion}/bin/go`),
    "go",
  ];
  for (const candidate of candidates) {
    if (candidate === "go" || fs.existsSync(candidate)) return candidate;
  }
  return "go";
};
const goBin = resolveGoBin();
const goBinDir = goBin === "go" ? "" : path.dirname(goBin);
const basePathEnv = [goBinDir, process.env.PATH ?? ""]
  .filter(Boolean)
  .join(":");

const report = {
  task: "P8-T040",
  epic: "P8-E11",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  baseline: "codex/v1.2a-observability-ops@dadd0100",
  modules: [...onlyModules],
  passes: [],
  unverified: [],
  screenshots: [],
  pageerrors: [],
  consoleErrors: [],
  axe: [],
  details: {},
};

const markPass = (label) => {
  report.passes.push(label);
  console.log(`PASS (${report.passes.length}): ${label}`);
};
const markUnverified = (label) => {
  report.unverified.push(label);
  console.log(`UNVERIFIED: ${label}`);
};

const randomHex = (bytes = 16) => crypto.randomBytes(bytes).toString("hex");
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const jsonb = (value) => {
  const raw = JSON.stringify(value);
  let tagName = "dfjson";
  while (raw.includes(`$${tagName}$`)) tagName += "x";
  return `$${tagName}$${raw}$${tagName}$::jsonb`;
};

const runMaybe = (bin, args, options = {}) =>
  spawnSync(bin, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...(options.env ?? {}),
    },
  });

const docker = (args, options = {}) =>
  runCommand("docker", args, { env: { PATH: basePathEnv }, ...options });

async function freePortStable() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
const heading = (id, level, text) => ({
  type: "heading",
  id,
  attrs: { level },
  content: [{ type: "text", text }],
});
const paragraph = (id, text) => ({
  type: "paragraph",
  id,
  content: [{ type: "text", text }],
});
const imageBlock = (id, assetId, altText = "架构示意图") => ({
  type: "image",
  id,
  attrs: { assetId, altText },
});
const drawingBlock = (id, drawingId, version = 1) => ({
  type: "drawingBlock",
  id,
  attrs: { drawingId, version, title: "架构画板" },
});

/* ---------------------------------------------------------- S3 SigV4 helper */

function hmacSha256(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}

async function s3Request(storage, method, keyPath, options = {}) {
  const { query = {}, body = Buffer.alloc(0), contentType } = options;
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const endpoint = new URL(storage.endpoint);
  const now = new Date();
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = crypto.createHash("sha256").update(raw).digest("hex");
  const encodedPath = `/${storage.bucket}${
    keyPath
      ? "/" +
        keyPath
          .split("/")
          .map((segment) => encodeURIComponent(segment))
          .join("/")
      : ""
  }`;
  const canonicalQuery = Object.keys(query)
    .sort()
    .map(
      (key) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(String(query[key]))}`,
    )
    .join("&");
  const headers = {
    host: endpoint.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (contentType) headers["content-type"] = contentType;
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((name) => `${name}:${headers[name]}\n`)
    .join("");
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalRequest = [
    method,
    encodedPath,
    canonicalQuery,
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
  const signingKey = hmacSha256(
    hmacSha256(
      hmacSha256(
        hmacSha256("AWS4" + storage.secretKey, dateStamp),
        "us-east-1",
      ),
      "s3",
    ),
    "aws4_request",
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign)
    .digest("hex");
  const requestHeaders = {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${storage.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  const requestInit = { method, headers: requestHeaders };
  if (method === "PUT" || method === "POST") requestInit.body = raw;
  const response = await fetch(
    `${storage.endpoint}${encodedPath}${canonicalQuery ? `?${canonicalQuery}` : ""}`,
    requestInit,
  );
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, bytes, text: bytes.toString("utf8") };
}

async function s3Put(
  storage,
  key,
  bytes,
  contentType = "application/octet-stream",
) {
  const res = await s3Request(storage, "PUT", key, {
    body: bytes,
    contentType,
  });
  assert.ok(
    res.status >= 200 && res.status < 300,
    `S3 PUT ${key} -> ${res.status} ${res.text}`,
  );
}

async function s3Get(storage, key) {
  return s3Request(storage, "GET", key);
}

async function s3ListAll(storage) {
  const keys = [];
  let continuationToken = "";
  for (;;) {
    const query = { "list-type": "2", "max-keys": "1000" };
    if (continuationToken) query["continuation-token"] = continuationToken;
    const res = await s3Request(storage, "GET", "", { query });
    if (res.status === 404) return [];
    assert.ok(res.status === 200, `S3 list -> ${res.status} ${res.text}`);
    for (const match of res.text.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) {
      const key = match[1]
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&apos;", "'");
      keys.push(key);
    }
    if (!/<IsTruncated>true<\/IsTruncated>/.test(res.text)) break;
    const tokenMatch =
      /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(
        res.text,
      );
    assert.ok(tokenMatch, "truncated S3 list without NextContinuationToken");
    continuationToken = tokenMatch[1];
  }
  return keys.sort();
}

async function s3WipeBucket(storage) {
  const keys = await s3ListAll(storage);
  for (const key of keys) {
    const res = await s3Request(storage, "DELETE", key);
    assert.ok(
      (res.status >= 200 && res.status < 300) || res.status === 404,
      `S3 DELETE ${key} -> ${res.status} ${res.text}`,
    );
  }
  const res = await s3Request(storage, "DELETE", "");
  assert.ok(
    (res.status >= 200 && res.status < 300) || res.status === 404,
    `S3 DELETE bucket -> ${res.status} ${res.text}`,
  );
  return keys;
}

async function s3ObjectHashMap(storage) {
  const keys = await s3ListAll(storage);
  const out = {};
  for (const key of keys) {
    const res = await s3Get(storage, key);
    assert.equal(res.status, 200, `S3 GET ${key} -> ${res.status}`);
    out[key] = hash(res.bytes);
  }
  return out;
}

/* ---------------------------------------------------------- Playwright */

async function screenshot(page, name) {
  const target = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: target, fullPage: false });
  report.screenshots.push(path.relative(root, target));
}

/* =============================================================== setup */

const migrations = loadMigrations();
assert.equal(migrations.length, 19, "P8-T040 expects 19 migrations");
const manifest = JSON.parse(
  fs.readFileSync(path.join(root, "backend/migrations/manifest.json"), "utf8"),
);

const binDir = process.env.P8T040_BIN_DIR
  ? path.resolve(process.env.P8T040_BIN_DIR)
  : path.join(temp, "bin");
fs.mkdirSync(binDir, { recursive: true });
const bins = {
  server: path.join(binDir, "docfabric-server"),
  worker: path.join(binDir, "docfabric-worker"),
  identity: path.join(binDir, "identity-bootstrap"),
};

const tag = `docfabric-p8t040-${process.pid}`;
const pgContainer = `${tag}-pg`;
const rustfsContainer = `${tag}-rustfs`;
const meiliContainer = `${tag}-meili`;
const drPgContainer = `${tag}-dr-pg`;
const drRustfsContainer = `${tag}-dr-rustfs`;
const drMeiliContainer = `${tag}-dr-meili`;

let pg = null;
let storage = null;
let meili = null;

/** @type {Record<string, any>} */
const runtime = {};

function buildArtifacts() {
  if (skipBuild) {
    for (const target of Object.values(bins)) assert(fs.existsSync(target));
    assert(fs.existsSync(path.join(root, "apps/admin-web/dist/index.html")));
    assert(
      fs.existsSync(
        path.join(root, "apps/site-renderer/dist/server/entry.mjs"),
      ),
    );
    return;
  }
  runCommand("pnpm", ["console:embed", "--skip-go"], { cwd: root });
  runCommand("pnpm", ["--dir", "apps/admin-web", "build"], { cwd: root });
  runCommand("pnpm", ["--dir", "apps/site-renderer", "build"], {
    cwd: root,
    env: { DOCFABRIC_RENDERER_MODE: "multi-site" },
  });
  for (const [target, pkg] of [
    [bins.server, "./cmd/server"],
    [bins.worker, "./cmd/worker"],
    [bins.identity, "./cmd/identity-bootstrap"],
  ]) {
    runCommand(goBin, ["build", "-o", target, pkg], {
      cwd: path.join(root, "backend"),
      env: { PATH: basePathEnv, GOTOOLCHAIN: "local" },
    });
  }
  markPass(
    "built fresh embedded admin console, production admin-web and multi-site site-renderer bundles, and compiled real docfabric-server / docfabric-worker / identity-bootstrap",
  );
}

function startProcess(label, bin, args, options = {}) {
  return tracker.startProcess(label, bin, args, {
    cwd: options.cwd ?? path.join(root, "backend"),
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...(options.env ?? {}),
    },
  });
}

async function waitForHttp(url, label, timeoutMs = 60000) {
  await waitFor(
    label,
    async () => {
      try {
        const res = await fetch(url);
        return res.ok;
      } catch {
        return false;
      }
    },
    timeoutMs,
    200,
  );
}

async function waitForLog(state, pattern, label, timeoutMs = 60000) {
  await waitFor(
    label,
    () => (pattern.test(state.log) ? true : false),
    timeoutMs,
    150,
  );
}

/* =============================================================== Module A */

async function runModuleA() {
  console.log("\n=== MODULE A: 0018 -> 0019 upgrade drill ===");
  const upgradeDb = "p8t040_upgrade";
  pg.createDb(upgradeDb);
  const queryU = (sql) => pg.queryDb(upgradeDb, sql);
  const applyU = (sql) => pg.applySQL(upgradeDb, sql);
  const expectSqlError = (sql, pattern) => {
    const result = spawnSync(
      "docker",
      [
        "exec",
        "-i",
        pg.container,
        "psql",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-XAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-d",
        upgradeDb,
      ],
      { input: sql, encoding: "utf8" },
    );
    assert.notEqual(result.status, 0, `expected SQL failure: ${sql}`);
    const text = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
    assert.match(text, pattern, `expected /${pattern}/ in: ${text}`);
  };

  const upTo18 = migrations.slice(0, 18);
  applyU(migrationSQL(upTo18));
  assert.equal(queryU("SELECT max(version) FROM schema_migrations"), "18");
  assert.equal(
    queryU("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "135",
  );
  assert.equal(
    queryU(
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "45",
  );
  const checksumBefore = queryU(
    "SELECT string_agg(version::text || ':' || checksum, ',' ORDER BY version) FROM schema_migrations",
  );
  const now = Date.now();
  const iso = (msAgo) => new Date(now - msAgo).toISOString();
  const oldEvtPayload = (id, targetId) =>
    jsonb({
      id,
      eventType: "core.change.v1",
      schemaVersion: 1,
      projectId: "proj40u",
      actorId: "u40uadmin",
      mutationId: `mut-${id}`,
      operation: "draft-save",
      occurredAt: iso(40 * 24 * 3600 * 1000),
      change: "updated",
      target: { kind: "document", id: targetId },
      versions: { metadataVersion: "v1" },
      body: "UPGRADE_TOPSECRET",
    });
  applyU(`
    INSERT INTO organizations(id,name,metadata_version) VALUES ('org40u','P8T040 Upgrade Org','ou1');
    INSERT INTO users(id,display_name,email,username) VALUES
      ('u40uadmin','Upgrade Admin','upgrade-admin@p8t040.test','u40uadmin'),
      ('u40urt','Removed Replay User','removed-replay@p8t040.test','u40urt');
    INSERT INTO organization_memberships(organization_id,user_id,role)
      VALUES ('org40u','u40uadmin','administrator');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('proj40u','org40u','P8T040 Upgrade Project','zh-CN','pm1');
    INSERT INTO project_memberships(project_id,user_id,role)
      VALUES ('proj40u','u40uadmin','administrator');
    INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at)
      VALUES
      ('up_active_ev','proj40u','core.change.v1','doc-upgrade',
        ${oldEvtPayload("up_active_ev", "doc-upgrade")},
        clock_timestamp() - interval '1 hour', clock_timestamp() - interval '50 minutes'),
      ('up_old_paired','proj40u','core.change.v1','doc-upgrade',
        ${oldEvtPayload("up_old_paired", "doc-upgrade")},
        clock_timestamp() - interval '45 days', clock_timestamp() - interval '44 days'),
      ('up_old_plain','proj40u','outbox.probe','probe-old','{}'::jsonb,
        clock_timestamp() - interval '45 days', clock_timestamp() - interval '44 days');
    INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
      VALUES
      ('up_active_ev','proj40u','u40uadmin','draft-save','mut-up_active_ev',clock_timestamp() - interval '1 hour'),
      ('up_old_paired','proj40u','u40uadmin','draft-save','mut-up_old_paired',clock_timestamp() - interval '45 days');
    INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,attempts,last_error)
      VALUES
      ('up_dead_projection','proj40u','core.change.v1','doc-upgrade',
        ${jsonb({
          id: "up_dead_projection",
          eventType: "core.change.v1",
          schemaVersion: 1,
          projectId: "proj40u",
          actorId: "u40uadmin",
          mutationId: "mut-dead-projection",
          operation: "draft-save",
          occurredAt: iso(1800 * 1000),
          change: "updated",
          target: { kind: "document", id: "doc-upgrade" },
          versions: { metadataVersion: "v2" },
        })},
        clock_timestamp() - interval '30 minutes', 5,
        'projection failed at https://hooks.example.test/upgrade for ops@example.test'),
      ('up_dead_build','proj40u','core.change.v1','pb-upgrade',
        ${jsonb({
          id: "up_dead_build",
          eventType: "core.change.v1",
          schemaVersion: 1,
          projectId: "proj40u",
          actorId: "u40uadmin",
          mutationId: "mut-dead-build",
          operation: "publication-build-create",
          occurredAt: iso(1750 * 1000),
          change: "created",
          target: { kind: "publication_build", id: "pb-upgrade" },
          versions: { metadataVersion: "b1" },
        })},
        clock_timestamp() - interval '29 minutes', 5, 'build failed');
    INSERT INTO webhook_subscriptions
      (id,organization_id,project_id,name,channel,target_url,event_filters,enabled,metadata_version,created_by_user_id)
      VALUES
      ('up_wh_sub','org40u',NULL,'Upgrade Hook','webhook','https://hooks.example.test/upgrade','{"business":[],"raw":false}'::jsonb,true,'whv1','u40uadmin');
    INSERT INTO webhook_deliveries
      (id,subscription_id,organization_id,project_id,event_type,event_kind,payload,state,attempts,max_attempts,
       available_at,last_attempt_at,completed_at,response_status,error_code,error_message,duration_ms,is_test,created_at)
      VALUES
      ('up_wh_dead','up_wh_sub','org40u',NULL,'core.change.v1',NULL,'{"secret":"UPGRADE_HOOK_LEAK"}'::jsonb,
       'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '2 hours',500,
       'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '3 hours'),
      ('up_wh_ok','up_wh_sub','org40u',NULL,'core.change.v1',NULL,'{}'::jsonb,
       'succeeded',1,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '1 hour',200,
       NULL,NULL,42,false,clock_timestamp()-interval '2 hours'),
      ('up_wh_test','up_wh_sub','org40u',NULL,'notification.event.v1','subscription.test','{}'::jsonb,
       'dead',1,1,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '30 minutes',500,
       'CHANNEL_UNAVAILABLE','test failure',10,true,clock_timestamp()-interval '1 hour');
  `);

  const legacyTables = queryU(
    "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations' ORDER BY tablename",
  )
    .split("\n")
    .filter(Boolean);
  const baselineDigests = {};
  const tableDigestSql = (table) =>
    `SELECT count(*)::text || ':' || COALESCE(md5(string_agg(h, '' ORDER BY h)), '') FROM (SELECT md5(row_to_json(t)::text) AS h FROM public.${table} t) s`;
  for (const table of legacyTables) {
    baselineDigests[table] = queryU(tableDigestSql(table));
  }
  const baseOutboxDigest = queryU(`
    SELECT count(*)::text || ':' || COALESCE(md5(string_agg(
      id||'|'||project_id||'|'||event_type||'|'||aggregate_id||'|'||payload::text||'|'||
      occurred_at::text||'|'||available_at::text||'|'||coalesce(processed_at::text,'')||'|'||
      attempts||'|'||coalesce(last_error,''), '' ORDER BY id)), '') FROM outbox_events`);
  const baseWebhookDigest = queryU(`
    SELECT count(*)::text || ':' || COALESCE(md5(string_agg(
      id||'|'||subscription_id||'|'||organization_id||'|'||coalesce(project_id,'')||'|'||
      event_type||'|'||payload::text||'|'||state||'|'||attempts||'|'||max_attempts||'|'||
      is_test::text, '' ORDER BY id)), '') FROM webhook_deliveries`);

  // Apply 0019 and replay the full migration set once more (idempotent).
  applyU(migrationSQL(migrations));
  applyU(migrationSQL(migrations));

  assert.equal(queryU("SELECT max(version) FROM schema_migrations"), "19");
  assert.equal(queryU("SELECT count(*) FROM schema_migrations"), "19");
  assert.equal(
    queryU("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "136",
  );
  assert.equal(
    queryU(
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "45",
  );
  assert.equal(
    queryU(
      "SELECT string_agg(version::text || ':' || checksum, ',' ORDER BY version) FROM schema_migrations WHERE version <= 18",
    ),
    checksumBefore,
    "historical migration checksums 0001..0018 must stay byte-identical",
  );
  assert.equal(
    queryU("SELECT count(*) FROM public.ops_replay_requests"),
    "0",
    "new ops_replay_requests table starts empty",
  );

  // Every existing table except the two altered tables stays byte-identical.
  const altered = new Set(["outbox_events", "webhook_deliveries"]);
  const drift = [];
  for (const table of legacyTables) {
    if (altered.has(table)) continue;
    const after = queryU(tableDigestSql(table));
    if (after !== baselineDigests[table]) {
      drift.push({ table, before: baselineDigests[table], after });
    }
  }
  assert.deepEqual(
    drift,
    [],
    `0019 must preserve every unaffected table byte-for-byte: ${JSON.stringify(drift)}`,
  );
  assert.equal(
    queryU(`
      SELECT count(*)::text || ':' || COALESCE(md5(string_agg(
        id||'|'||project_id||'|'||event_type||'|'||aggregate_id||'|'||payload::text||'|'||
        occurred_at::text||'|'||available_at::text||'|'||coalesce(processed_at::text,'')||'|'||
        attempts||'|'||coalesce(last_error,''), '' ORDER BY id)), '') FROM outbox_events`),
    baseOutboxDigest,
    "outbox_events historical columns/rows must be unchanged",
  );
  assert.equal(
    queryU(`
      SELECT count(*)::text || ':' || COALESCE(md5(string_agg(
        id||'|'||subscription_id||'|'||organization_id||'|'||coalesce(project_id,'')||'|'||
        event_type||'|'||payload::text||'|'||state||'|'||attempts||'|'||max_attempts||'|'||
        is_test::text, '' ORDER BY id)), '') FROM webhook_deliveries`),
    baseWebhookDigest,
    "webhook_deliveries historical columns/rows must be unchanged",
  );
  assert.equal(
    queryU(
      "SELECT count(*) FROM outbox_events WHERE id IN ('up_active_ev','up_old_paired','up_old_plain','up_dead_projection','up_dead_build')",
    ),
    "5",
  );
  assert.equal(
    queryU(
      "SELECT count(*) FROM core_change_audit WHERE event_id IN ('up_active_ev','up_old_paired')",
    ),
    "2",
  );
  assert.equal(
    queryU(
      "SELECT count(*) FROM webhook_deliveries WHERE id IN ('up_wh_dead','up_wh_ok','up_wh_test')",
    ),
    "3",
  );

  // ON DELETE SET NULL must not violate the replay/discard CHECKs.
  applyU(`
    UPDATE outbox_events
      SET replay_count = 1, last_replayed_at = clock_timestamp(), last_replayed_by_user_id = 'u40urt'
      WHERE id = 'up_dead_projection';
    UPDATE outbox_events
      SET discarded_at = clock_timestamp(), discarded_by_user_id = 'u40urt', discard_reason = 'upgrade user delete drill'
      WHERE id = 'up_dead_build';
    UPDATE webhook_deliveries
      SET replay_count = 1, last_replayed_at = clock_timestamp(), last_replayed_by_user_id = 'u40urt'
      WHERE id = 'up_wh_dead';
    DELETE FROM users WHERE id = 'u40urt';
  `);
  assert.equal(
    queryU(`SELECT
      (last_replayed_by_user_id IS NULL)::text || '|' ||
      (last_replayed_at IS NOT NULL)::text || '|' ||
      replay_count::text
      FROM outbox_events WHERE id='up_dead_projection'`),
    "true|true|1",
    "outbox replay actor ON DELETE SET NULL keeps timestamp/replay_count CHECK satisfied",
  );
  assert.equal(
    queryU(`SELECT
      (discarded_by_user_id IS NULL)::text || '|' ||
      (discarded_at IS NOT NULL)::text || '|' ||
      discard_reason
      FROM outbox_events WHERE id='up_dead_build'`),
    "true|true|upgrade user delete drill",
    "outbox discard actor ON DELETE SET NULL keeps discard CHECK satisfied",
  );
  assert.equal(
    queryU(`SELECT
      (last_replayed_by_user_id IS NULL)::text || '|' ||
      (last_replayed_at IS NOT NULL)::text || '|' ||
      replay_count::text
      FROM webhook_deliveries WHERE id='up_wh_dead'`),
    "true|true|1",
    "webhook replay actor ON DELETE SET NULL keeps replay CHECK satisfied",
  );
  // The CHECKs are still enforced for genuinely invalid states.
  expectSqlError(
    "UPDATE outbox_events SET replay_count=0 WHERE id='up_dead_projection';",
    /outbox_events_replay_state_check/,
  );
  // Seed an expired ops_replay_requests row to prove catalog cleanup covers 0019.
  applyU(`
    INSERT INTO ops_replay_requests
      (principal_id, scope_key, operation, request_key, fingerprint, response_status, response_body, completed_at)
    VALUES ('u40uadmin','organization:org40u','outbox-dlq-replay','old-key','fp',200,'{"action":"replay"}'::jsonb,
      clock_timestamp() - interval '45 days')
  `);

  // Run the real worker maintenance role once to execute history_cleanup.
  const workerState = startProcess("worker-upgrade-cleanup", bins.worker, [], {
    env: {
      PGHOST: "127.0.0.1",
      PGPORT: String(pg.port),
      PGUSER: "postgres",
      PGDATABASE: upgradeDb,
      PGSSLMODE: "disable",
      ...storage.env,
      DOCFABRIC_S3_BUCKET: storage.bucket,
      DOCFABRIC_WORKER_ROLES: "maintenance",
      DOCFABRIC_WORKER_POLL_INTERVAL: "1h",
      DOCFABRIC_HISTORY_CLEANUP_INTERVAL: "1h",
      DOCFABRIC_LOG_LEVEL: "info",
      DOCFABRIC_METRICS_ADDR: "",
    },
  });
  await waitForLog(
    workerState,
    /history cleanup complete/,
    "history_cleanup completion log",
    45000,
  );
  await tracker.stopProcess(workerState);
  assert.ok(
    !/history cleanup completed with errors/.test(workerState.log),
    `history_cleanup reported errors:\n${workerState.log.slice(-4000)}`,
  );
  assert.ok(
    !/"level":"ERROR"/.test(workerState.log),
    `worker logged ERROR during upgrade cleanup:\n${workerState.log.slice(-4000)}`,
  );
  assert.equal(
    queryU("SELECT count(*) FROM outbox_events WHERE id='up_old_paired'"),
    "1",
    "expired processed outbox row paired with core_change_audit must be preserved",
  );
  assert.equal(
    queryU(
      "SELECT count(*) FROM core_change_audit WHERE event_id='up_old_paired'",
    ),
    "1",
    "audit metadata pairing must survive history_cleanup",
  );
  assert.equal(
    queryU(
      "SELECT payload->'target'->>'kind' || '|' || (payload->'versions'->>'metadataVersion') FROM outbox_events WHERE id='up_old_paired'",
    ),
    "document|v1",
    "audit-linked outbox safe metadata stays readable",
  );
  assert.equal(
    queryU("SELECT count(*) FROM outbox_events WHERE id='up_old_plain'"),
    "0",
    "unaudited expired processed outbox row must be deleted",
  );
  assert.equal(
    queryU(
      "SELECT count(*) FROM ops_replay_requests WHERE request_key='old-key'",
    ),
    "0",
    "expired ops_replay_requests row must be auto-discovered and cleaned",
  );

  report.details.moduleA = {
    fromVersion: 18,
    toVersion: 19,
    tablesBefore: 135,
    tablesAfter: 136,
    triggers: 45,
    replayedTwice: true,
    deletedUserNullChecks: true,
    historyCleanup: {
      preservedAuditedPair: true,
      deletedUnauditedOld: true,
      deletedExpiredOpsReplayRequest: true,
    },
    logDigest: hash(workerState.log),
  };
  markPass(
    "MODULE A: 0018 seeded -> 0019 replay-safe upgrade (twice) — 136 tables / 45 triggers, zero row drift, ON DELETE SET NULL keeps CHECKs valid, history_cleanup without FK errors preserves audited outbox metadata",
  );
}

/* =============================================================== Module B */

function parseExposition(text) {
  const samples = [];
  const metricTypes = new Map();
  const lineRe = /^# (HELP|TYPE) ([a-zA-Z_:][a-zA-Z0-9_:]*) (.*)$/;
  for (const line of text.split("\n")) {
    if (!line) continue;
    if (line.startsWith("#")) {
      const m = lineRe.exec(line);
      if (m && m[1] === "TYPE") metricTypes.set(m[2], m[3].trim());
      continue;
    }
    const m =
      /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})?\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|NaN|\+Inf|-Inf)$/.exec(
        line,
      );
    assert.ok(
      m,
      `invalid Prometheus exposition sample line: ${line.slice(0, 200)}`,
    );
    const labels = {};
    if (m[3]) {
      for (const part of m[3].matchAll(
        /([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"/g,
      )) {
        labels[part[1]] = part[2]
          .replaceAll("\\n", "\n")
          .replaceAll('\\"', '"')
          .replaceAll("\\\\", "\\");
      }
    }
    samples.push({ name: m[1], labels, value: m[4] });
  }
  assert.ok(samples.length > 0, "metrics body has no samples");
  assert.ok(metricTypes.size > 0, "metrics body has no TYPE declarations");
  return { samples, metricTypes };
}

function metricLabelText(samples) {
  return samples
    .map((sample) => Object.values(sample.labels).join(" "))
    .join("\n");
}

function metricValue(samples, name, labels = {}) {
  const match = samples.find(
    (sample) =>
      sample.name === name &&
      Object.entries(labels).every(
        ([key, value]) => sample.labels[key] === value,
      ),
  );
  return match ? Number(match.value) : null;
}

async function fetchMetrics(url, token) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const res = await fetch(url, { headers });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    text,
  };
}

async function runModuleB(mainCtx) {
  console.log("\n=== MODULE B: isolated three-process /metrics ===");
  const { mainDb } = mainCtx;
  const metricsToken = `p8t040-metrics-${randomHex(12)}`;
  const corePort = await freePort();
  const rendererPort = await freePort();
  const adminPort = await freePort();
  const metricsCorePort = await freePort();
  const metricsWorkerPort = await freePort();
  const metricsRendererPort = await freePort();
  const rendererSecret = randomHex(24);
  const oidcSecret = randomHex(32);
  const rendererCacheDir = path.join(temp, "renderer-cache-main");
  const adminDist = path.join(root, "apps/admin-web/dist");

  const baseEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: String(pg.port),
    PGUSER: "postgres",
    PGDATABASE: mainDb,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: storage.bucket,
    DOCFABRIC_MEILISEARCH_URL: meili.baseUrl,
    DOCFABRIC_MEILISEARCH_API_KEY: meili.masterKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: oidcSecret,
    DOCFABRIC_RENDERER_PUBLIC_URL: `http://127.0.0.1:${rendererPort}`,
    DOCFABRIC_RENDERER_INTERNAL_URL: `http://127.0.0.1:${rendererPort}`,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    DOCFABRIC_WEBHOOK_ALLOW_LOOPBACK: "true",
    DOCFABRIC_WORKER_POLL_INTERVAL: "500ms",
    DOCFABRIC_WORKER_WEBHOOK_POLL_INTERVAL: "500ms",
    DOCFABRIC_WORKER_SEARCH_COALESCE_WINDOW: "100ms",
  };
  const rendererEnv = {
    HOST: "127.0.0.1",
    PORT: String(rendererPort),
    DOCFABRIC_RENDERER_MODE: "multi-site",
    DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_CACHE_DIR: rendererCacheDir,
    DOCFABRIC_RENDERER_REVISION: "p8t040",
  };

  const startCore = (env) =>
    startProcess("core-main", bins.server, [], {
      env: {
        ...baseEnv,
        ...env,
        DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
      },
    });
  const startWorker = (env) =>
    startProcess("worker-main", bins.worker, [], {
      env: { ...baseEnv, PATH: basePathEnv, GOTOOLCHAIN: "local", ...env },
    });
  const startRenderer = (env) =>
    startProcess("renderer-main", "node", ["dist/server/entry.mjs"], {
      cwd: path.join(root, "apps/site-renderer"),
      env: { ...rendererEnv, ...env },
    });

  // --- Default-off pass: no metrics addr configured. ---
  const defaultCore = startCore({ DOCFABRIC_METRICS_ADDR: "" });
  const defaultWorker = startWorker({ DOCFABRIC_METRICS_ADDR: "" });
  const defaultRenderer = startRenderer({ DOCFABRIC_METRICS_ADDR: "" });
  try {
    await waitForHttp(
      `http://127.0.0.1:${corePort}/readyz`,
      "core ready (metrics off)",
    );
    await waitForHttp(
      `http://127.0.0.1:${rendererPort}/_healthz`,
      "renderer ready (metrics off)",
    );
    await waitForLog(
      defaultWorker,
      /worker started|outbox loop started|schema verified/,
      "worker started (metrics off)",
    );
    for (const [label, url] of [
      ["core main port", `http://127.0.0.1:${corePort}/metrics`],
      ["renderer main port", `http://127.0.0.1:${rendererPort}/metrics`],
    ]) {
      const res = await fetch(url);
      assert.equal(
        res.status,
        404,
        `${label} must not expose /metrics when disabled`,
      );
    }
    for (const port of [
      metricsCorePort,
      metricsWorkerPort,
      metricsRendererPort,
    ]) {
      await assert.rejects(
        fetch(`http://127.0.0.1:${port}/metrics`),
        /ECONNREFUSED|fetch failed/,
        `metrics listener must not exist when DOCFABRIC_METRICS_ADDR is empty (port ${port})`,
      );
    }
    markPass(
      "MODULE B default-off: empty DOCFABRIC_METRICS_ADDR creates no metrics listener; main ports answer 404 on /metrics",
    );
  } finally {
    await tracker.stopProcess(defaultRenderer);
    await tracker.stopProcess(defaultWorker);
    await tracker.stopProcess(defaultCore);
  }

  // --- Enabled pass: independent ports + Bearer token. ---
  const coreState = startCore({
    DOCFABRIC_METRICS_ADDR: `127.0.0.1:${metricsCorePort}`,
    DOCFABRIC_METRICS_TOKEN: metricsToken,
    DOCFABRIC_METRICS_DB_CACHE_TTL: "15s",
  });
  const workerState = startWorker({
    DOCFABRIC_METRICS_ADDR: `127.0.0.1:${metricsWorkerPort}`,
    DOCFABRIC_METRICS_TOKEN: metricsToken,
    DOCFABRIC_METRICS_DB_CACHE_TTL: "15s",
  });
  const rendererState = startRenderer({
    DOCFABRIC_METRICS_ADDR: `127.0.0.1:${metricsRendererPort}`,
    DOCFABRIC_METRICS_TOKEN: metricsToken,
  });
  await waitForHttp(
    `http://127.0.0.1:${corePort}/readyz`,
    "core ready (metrics on)",
  );
  await waitForHttp(
    `http://127.0.0.1:${rendererPort}/_healthz`,
    "renderer ready (metrics on)",
  );
  await waitForLog(
    workerState,
    /worker started|outbox loop started|schema verified/,
    "worker started (metrics on)",
  );
  await fetch(
    `http://127.0.0.1:${corePort}/api/v1/projects/${mainCtx.projectId}`,
    {
      headers: { authorization: `Bearer ${mainCtx.tokens.admin}` },
    },
  );
  await fetch(`http://127.0.0.1:${rendererPort}/_healthz`);

  const urls = {
    server: `http://127.0.0.1:${metricsCorePort}/metrics`,
    worker: `http://127.0.0.1:${metricsWorkerPort}/metrics`,
    renderer: `http://127.0.0.1:${metricsRendererPort}/metrics`,
  };
  const expectedMetrics = {
    server: [
      "docfabric_server_http_requests_total",
      "docfabric_server_http_request_duration_seconds",
      "docfabric_server_http_requests_in_flight",
      "docfabric_server_db_pool_total_conns",
      "docfabric_server_db_pool_acquired_conns",
      "docfabric_server_db_pool_idle_conns",
      "docfabric_server_db_pool_max_conns",
      "docfabric_server_db_pool_acquire_duration_seconds",
      "docfabric_server_db_errors_total",
      "docfabric_server_ai_requests_total",
      "docfabric_server_ai_tokens_total",
      "go_goroutines",
    ],
    worker: [
      "docfabric_worker_outbox_events_pending",
      "docfabric_worker_outbox_oldest_pending_age_seconds",
      "docfabric_worker_outbox_dlq_events",
      "docfabric_worker_outbox_events_processed_total",
      "docfabric_worker_outbox_event_duration_seconds",
      "docfabric_worker_lease_fenced_total",
      "docfabric_worker_webhook_deliveries_pending",
      "docfabric_worker_webhook_deliveries_dead",
      "docfabric_worker_webhook_deliveries_total",
      "docfabric_worker_webhook_delivery_duration_seconds",
      "docfabric_worker_publication_builds_total",
      "docfabric_worker_publication_build_duration_seconds",
      "docfabric_worker_db_lock_waiters",
      "docfabric_worker_ai_jobs_total",
      "docfabric_worker_transfer_jobs_total",
      "docfabric_worker_ai_usage_tokens_24h",
      "docfabric_worker_db_collector_errors_total",
      "go_goroutines",
    ],
    renderer: [
      "docfabric_renderer_http_requests_total",
      "docfabric_renderer_http_request_duration_seconds",
      "docfabric_renderer_materializer_cache_total",
      "docfabric_renderer_materializer_duration_seconds",
      "docfabric_renderer_resolver_cache_total",
      "docfabric_renderer_core_proxy_errors_total",
      "docfabric_renderer_process_resident_memory_bytes",
      "docfabric_renderer_process_uptime_seconds",
    ],
  };

  const parsed = {};
  for (const [name, url] of Object.entries(urls)) {
    const noToken = await fetchMetrics(url, null);
    assert.equal(noToken.status, 401, `${name} /metrics without token -> 401`);
    assert.equal(noToken.headers.get("cache-control"), "no-store");
    assert.equal(noToken.headers.get("www-authenticate"), "Bearer");
    const wrong = await fetchMetrics(url, "wrong-token");
    assert.equal(wrong.status, 401, `${name} /metrics wrong token -> 401`);
    const good = await fetchMetrics(url, metricsToken);
    assert.equal(good.status, 200, `${name} /metrics token -> 200`);
    assert.equal(good.headers.get("cache-control"), "no-store");
    assert.equal(good.headers.get("x-content-type-options"), "nosniff");
    assert.match(good.headers.get("content-type") ?? "", /text\/plain/);
    assert.match(good.headers.get("content-type") ?? "", /version=0\.0\.4/);
    const expo = parseExposition(good.text);
    for (const metricName of expectedMetrics[name]) {
      assert.ok(
        expo.metricTypes.has(metricName) ||
          expo.samples.some((sample) => sample.name === metricName),
        `${name} metrics missing ${metricName}`,
      );
    }
    const text = metricLabelText(expo.samples);
    assert.ok(
      !text.includes(mainCtx.projectId) &&
        !text.includes(mainCtx.orgId) &&
        !text.includes(mainCtx.users.admin),
      `${name} metrics leaked high-cardinality business IDs in label values`,
    );
    const bannedLabels = [
      "organization_id",
      "project_id",
      "site_id",
      "document_id",
      "user_id",
      "subscription_id",
      "url",
      "path",
      "query",
      "email",
    ];
    for (const sample of expo.samples) {
      for (const labelName of Object.keys(sample.labels)) {
        assert.ok(
          !bannedLabels.includes(labelName),
          `${name} metrics used forbidden high-cardinality label ${labelName}`,
        );
      }
    }
    if (name === "server") {
      assert.ok(
        expo.samples.some(
          (sample) =>
            sample.name === "docfabric_server_http_requests_total" &&
            sample.labels.route &&
            sample.labels.route.includes("{") &&
            !sample.labels.route.includes(mainCtx.projectId),
        ),
        "server route label must be an OpenAPI route template, not a raw path with projectId",
      );
    }
    if (name === "server") {
      assert.ok(
        good.text.includes("docfabric_server_") &&
          !good.text.includes("docfabric_worker_"),
      );
    }
    if (name === "worker") {
      assert.ok(
        good.text.includes("docfabric_worker_") &&
          !good.text.includes("docfabric_server_"),
      );
    }
    if (name === "renderer") {
      assert.ok(
        good.text.includes("docfabric_renderer_") &&
          !good.text.includes("docfabric_server_"),
      );
    }
    parsed[name] = { expo, good };
  }

  // Main app ports must never expose /metrics even when metrics are enabled.
  for (const [label, url] of [
    ["core main port", `http://127.0.0.1:${corePort}/metrics`],
    ["renderer main port", `http://127.0.0.1:${rendererPort}/metrics`],
  ]) {
    const res = await fetch(url);
    assert.equal(
      res.status,
      404,
      `${label} must remain isolated from /metrics`,
    );
  }
  markPass(
    "MODULE B: three isolated /metrics endpoints require Bearer 401/200, expose valid Prometheus 0.0.4 with all core metrics, leak zero high-cardinality IDs, and keep main ports free of /metrics",
  );

  // 15s DB snapshot cache: a new dead row must not appear before TTL expiry.
  const baselineDlq = metricValue(
    parsed.worker.expo.samples,
    "docfabric_worker_outbox_dlq_events",
    { partition: "projection" },
  );
  assert.notEqual(baselineDlq, null, "worker DLQ projection gauge must exist");
  pg.applySQL(
    mainDb,
    `INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,attempts,last_error)
     VALUES ('p8dlq_cache_ui','${mainCtx.projectId}','outbox.probe','probe-cache','{"cache":"probe"}'::jsonb,
       clock_timestamp() - interval '10 minutes', 5, 'cache probe')`,
  );
  const immediate = parseExposition(
    (await fetchMetrics(urls.worker, metricsToken)).text,
  );
  const immediateDlq = metricValue(
    immediate.samples,
    "docfabric_worker_outbox_dlq_events",
    { partition: "projection" },
  );
  assert.equal(
    immediateDlq,
    baselineDlq,
    "DB snapshot gauge must remain cached inside the 15s TTL window",
  );
  markPass(
    "MODULE B 15s cache: newly inserted DLQ row is invisible to scrapes inside the TTL window",
  );
  await wait(16500);
  const afterTtl = parseExposition(
    (await fetchMetrics(urls.worker, metricsToken)).text,
  );
  const afterTtlDlq = metricValue(
    afterTtl.samples,
    "docfabric_worker_outbox_dlq_events",
    { partition: "projection" },
  );
  assert.equal(
    afterTtlDlq,
    baselineDlq + 1,
    "DB snapshot gauge must refresh after the 15s TTL expires",
  );
  markPass(
    "MODULE B 15s cache: DB snapshot gauge refreshes to include the new row after TTL expiry",
  );

  // Admin-web proxy for Module C (real production bundle + same-origin /api proxy).
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".png": "image/png",
    ".json": "application/json",
  };
  const adminServer = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${adminPort}`);
    if (url.pathname.startsWith("/api/")) {
      const upstream = http.request(
        {
          host: "127.0.0.1",
          port: corePort,
          method: request.method,
          path: request.url,
          headers: { ...request.headers },
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      upstream.on("error", () => {
        response.writeHead(502, { "cache-control": "no-store" });
        response.end();
      });
      request.pipe(upstream);
      request.on("aborted", () => upstream.destroy());
      response.on("close", () => upstream.destroy());
      return;
    }
    let file = path.join(adminDist, decodeURIComponent(url.pathname));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(adminDist, "index.html");
    }
    response.writeHead(200, {
      "content-type": mime[path.extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    fs.createReadStream(file).pipe(response);
  });
  adminServer.listen(adminPort, "127.0.0.1");
  await once(adminServer, "listening");
  tracker.trackServer(adminServer);

  report.details.moduleB = {
    defaultOff: true,
    mainPorts: { corePort, rendererPort },
    metricsPorts: {
      server: metricsCorePort,
      worker: metricsWorkerPort,
      renderer: metricsRendererPort,
    },
    tokenRequired: true,
    dbCacheTtlSeconds: 15,
    cache: { baselineDlq, immediateDlq, afterTtlDlq },
  };
  runtime.mainCtx = {
    ...mainCtx,
    baseEnv,
    rendererEnv,
    corePort,
    rendererPort,
    adminPort,
    metricsToken,
    coreState,
    workerState,
    rendererState,
  };
}

/* =============================================================== Module C */

async function runModuleC(mainCtx) {
  console.log("\n=== MODULE C: audit / DLQ / webhook replay + browser ===");
  const {
    mainDb,
    query,
    apply,
    orgId,
    projectId,
    users,
    tokens,
    password,
    email,
  } = mainCtx;
  const { corePort, adminPort } = runtime.mainCtx;
  const base = `http://127.0.0.1:${corePort}`;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  let idemSeq = 0;
  const idem = (label = "k") =>
    `p8t040-${label}-${String(++idemSeq).padStart(4, "0")}-${randomHex(8)}`;

  async function core(token, method, route, body, extraHeaders = {}) {
    const headers = { accept: "application/json", ...extraHeaders };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}/api/v1${route}`, {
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

  async function ok(token, method, route, body, headers = {}) {
    if (
      ["POST", "PUT", "DELETE"].includes(method) &&
      !headers["idempotency-key"] &&
      !headers["Idempotency-Key"] &&
      !route.startsWith("/auth/")
    ) {
      headers = { ...headers, "idempotency-key": idem("auto") };
    }
    const result = await core(token, method, route, body, headers);
    assert.ok(
      result.status >= 200 && result.status < 300,
      `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 900)}`,
    );
    return result;
  }

  function expectStatus(result, status) {
    assert.equal(
      result.status,
      status,
      `expected ${status}, got ${result.status}: ${result.raw.slice(0, 900)}`,
    );
    return result;
  }
  function expectProblem(result, status, code) {
    expectStatus(result, status);
    assert.equal(
      result.body.code,
      code,
      `expected code ${code}: ${result.raw.slice(0, 900)}`,
    );
    return result;
  }

  const sentinels = [
    "P8C_TOPSECRET",
    "P8C_LEAKME",
    "P8C_DLQ_SECRET",
    "p8c-leak",
    "hooks.example.test",
    "secret@p8c.test",
    "ops@example.test",
  ];
  const assertNoSentinels = (raw, label) => {
    for (const sentinel of sentinels) {
      assert.ok(
        !String(raw).includes(sentinel),
        `${label} leaked sensitive sentinel ${sentinel}`,
      );
    }
  };

  // Local HTTP receiver for real Worker webhook redelivery.
  const echoRequests = [];
  const echoServer = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
      echoRequests.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body,
        raw,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"ok":true}');
    });
  });
  const echoPort = await freePort();
  echoServer.listen(echoPort, "127.0.0.1");
  await once(echoServer, "listening");
  tracker.trackServer(echoServer);
  const echoUrl = `http://127.0.0.1:${echoPort}/p8t040-hook`;

  // Create a real space + document for projection DLQ replay and audit targets.
  const spaceRes = await ok(
    tokens.admin,
    "POST",
    `/projects/${projectId}/spaces`,
    {
      name: "P8T040 验收空间",
      slug: "p8t040-acceptance",
      defaultLocale: "zh-CN",
    },
  );
  const spaceId = spaceRes.body.spaceId;
  const docRes = await ok(
    tokens.admin,
    "POST",
    `/spaces/${spaceId}/documents`,
    {
      locale: "zh-CN",
      title: "P8T040 投影文档",
      audience: "Internal",
      body: kdoc(paragraph("p8c_doc_p", "P8T040 投影正文")),
    },
  );
  const docId = docRes.body.documentId;

  // Seed an Active Publication snapshot that must stay byte-identical across
  // every audit / DLQ / webhook / browser operation.
  apply(`
    INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,lifecycle,draft,metadata_version)
      VALUES ('site40','${projectId}','${orgId}','${users.admin}','p8t040-active-site','active',
        '{"name":"P8T040 Active Site"}'::jsonb,'sm40');
    INSERT INTO site_sources(site_id,sources,metadata_version)
      VALUES ('site40', ${jsonb([
        { kind: "space", label: "P8T040 验收空间", spaceId, rootNodeId: null },
      ])}, 'ss40');
    INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,snapshot_no,metadata_version)
      VALUES ('pub40','site40','${projectId}','{"schema":"publication","version":1}'::jsonb,
        '{}'::jsonb,'{}'::jsonb,'${users.admin}',1,'pm40');
    UPDATE sites SET current_publication_id='pub40' WHERE id='site40';
  `);
  const publicationSnapshot = () =>
    query(
      `SELECT md5(coalesce(s.current_publication_id,'')||'|'||p.metadata_version||'|'||p.manifest::text)
       FROM publications p JOIN sites s ON s.id=p.site_id WHERE p.id='pub40'`,
    ) +
    "|" +
    query(
      `SELECT md5(sources::text) FROM site_sources WHERE site_id='site40'`,
    ) +
    "|" +
    query(
      `SELECT md5(metadata_version||'|'||coalesce(current_publication_id,'')) FROM sites WHERE id='site40'`,
    );
  const publicationBefore = publicationSnapshot();
  assert.ok(publicationBefore.length > 0);

  // Create subscriptions via the real API so signing secrets are encrypted with
  // the real OIDC key and the Worker can redeliver them.
  const secret = `p8t040-wh-secret-${randomHex(10)}`;
  const orgSubRes = await ok(
    tokens.admin,
    "POST",
    `/organizations/${orgId}/webhook-subscriptions`,
    {
      name: "P8T040 Org Hook",
      channel: "webhook",
      targetUrl: echoUrl,
      eventFilters: { business: [], raw: false },
      secret,
      enabled: true,
    },
  );
  const orgSubId = orgSubRes.body.subscription.subscriptionId;
  const offSubRes = await ok(
    tokens.admin,
    "POST",
    `/organizations/${orgId}/webhook-subscriptions`,
    {
      name: "P8T040 Disabled Hook",
      channel: "webhook",
      targetUrl: echoUrl,
      eventFilters: { business: [], raw: false },
      secret,
      enabled: false,
    },
  );
  const offSubId = offSubRes.body.subscription.subscriptionId;
  const projSubRes = await ok(
    tokens.admin,
    "POST",
    `/projects/${projectId}/webhook-subscriptions`,
    {
      name: "P8T040 Project Hook",
      channel: "webhook",
      targetUrl: echoUrl,
      eventFilters: { business: [], raw: false },
      secret,
      enabled: true,
    },
  );
  const projSubId = projSubRes.body.subscription.subscriptionId;

  const nowIso = new Date().toISOString();
  const changeEnvelope = (id, opts = {}) =>
    jsonb({
      id,
      eventType: "core.change.v1",
      schemaVersion: 1,
      projectId: opts.projectId ?? projectId,
      actorId: opts.actorId ?? users.admin,
      mutationId: opts.mutationId ?? `p8c_mut_${id}`,
      operation: opts.operation ?? "draft-save",
      occurredAt: opts.occurredAt ?? nowIso,
      change: opts.change ?? "updated",
      target: opts.target ?? { kind: "document", id: docId },
      versions: opts.versions ?? { metadataVersion: "v1" },
      ...(opts.extra ?? {}),
    });

  const extraSensitive = {
    body: "P8C_TOPSECRET",
    url: "https://hooks.example.test/p8c-leak",
    email: "secret@p8c.test",
    secret: "P8C_LEAKME",
  };

  apply(`
    INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at) VALUES
      ('p8c_ev_1','${projectId}','core.change.v1','${docId}',
        ${changeEnvelope("p8c_ev_1", { extra: extraSensitive })},
        clock_timestamp() - interval '20 minutes', clock_timestamp() - interval '19 minutes'),
      ('p8c_ev_2','${projectId}','core.change.v1','p8c_rev1',
        ${changeEnvelope("p8c_ev_2", {
          actorId: users.csv,
          operation: "revision-create",
          change: "created",
          target: {
            kind: "document_revision",
            id: "p8c_rev1",
            locale: "zh-CN",
          },
          versions: { revision: 1, metadataVersion: "d2" },
        })},
        clock_timestamp() - interval '2 hours', clock_timestamp() - interval '119 minutes'),
      ('p8c_ev_3','${projectId}','core.change.v1','${docId}',
        ${changeEnvelope("p8c_ev_3", {
          actorId: users.plus,
          target: { kind: "document", id: docId },
          versions: { metadataVersion: "d3" },
        })},
        clock_timestamp() - interval '3 hours', clock_timestamp() - interval '179 minutes'),
      ('p8c_ev_4','${projectId}','core.change.v1','${docId}',
        ${changeEnvelope("p8c_ev_4", {
          actorId: users.minus,
          target: { kind: "document", id: docId },
          versions: { metadataVersion: "d4" },
        })},
        clock_timestamp() - interval '4 hours', clock_timestamp() - interval '239 minutes'),
      ('p8c_ev_5','${projectId}','core.change.v1','${docId}',
        ${changeEnvelope("p8c_ev_5", {
          actorId: users.at,
          target: { kind: "document", id: docId },
          versions: { metadataVersion: "d5" },
        })},
        clock_timestamp() - interval '5 hours', clock_timestamp() - interval '299 minutes'),
      ('p8c_ev_arch','proj40arch','core.change.v1','p8c_arch_doc',
        ${changeEnvelope("p8c_ev_arch", {
          projectId: "proj40arch",
          actorId: users.projadmin,
          target: { kind: "document", id: "p8c_arch_doc" },
          versions: { metadataVersion: "d6" },
        })},
        clock_timestamp() - interval '6 hours', clock_timestamp() - interval '359 minutes');
    INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
      SELECT id, project_id, payload->>'actorId', payload->>'operation',
             payload->>'mutationId', occurred_at
      FROM outbox_events WHERE id LIKE 'p8c_ev_%';
    DO $$
    DECLARE eid uuid; ts timestamptz;
    BEGIN
      eid := gen_random_uuid(); ts := clock_timestamp() - interval '30 minutes';
      INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
      VALUES(eid,'${orgId}',jsonb_build_object('id',eid,'eventType','core.organization-profile.change.v1',
        'schemaVersion',1,'organizationId','${orgId}','actorId','${users.admin}',
        'mutationId','p8c_org_m1','operation','organization-profile-update',
        'occurredAt',to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'change','updated','metadataVersion','orgv1','body','P8C_TOPSECRET',
        'url','https://hooks.example.test/p8c-leak','email','secret@p8c.test','secret','P8C_LEAKME'),ts);
      INSERT INTO organization_change_audit VALUES(eid,'${orgId}','${users.admin}','organization-profile-update','p8c_org_m1',ts);
      eid := gen_random_uuid(); ts := clock_timestamp() - interval '210 minutes';
      INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
      VALUES(eid,'${orgId}',jsonb_build_object('id',eid,'eventType','core.site-runtime.change.v1',
        'schemaVersion',1,'organizationId','${orgId}','runtimeId','srt_p8c','actorId','${users.csv}',
        'mutationId','p8c_org_m2','operation','site-runtime-create',
        'occurredAt',to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'change','created','metadataVersion','orgv2'),ts);
      INSERT INTO organization_change_audit VALUES(eid,'${orgId}','${users.csv}','site-runtime-create','p8c_org_m2',ts);
    END $$;

    INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,attempts,last_error) VALUES
      ('p8dlq_projection','${projectId}','core.change.v1','${docId}',
        ${changeEnvelope("p8dlq_projection", {
          operation: "draft-save",
          target: { kind: "document_working_copy", id: docId, locale: "zh-CN" },
          versions: { workingCopyVersion: "wc-dlq", metadataVersion: "v-dlq" },
          extra: { body: "P8C_DLQ_SECRET" },
        })},
        clock_timestamp() - interval '100 minutes', 5,
        'projection failed at https://hooks.example.test/p8c-leak for ops@example.test'),
      ('p8dlq_ui_replay','${projectId}','outbox.probe','probe-dlq-ui','{"note":"P8C_DLQ_SECRET"}'::jsonb,
        clock_timestamp() - interval '95 minutes', 5, 'probe retry exhausted'),
      ('p8dlq_ui_discard','${projectId}','outbox.probe','probe-dlq-discard','{"note":"P8C_DLQ_SECRET"}'::jsonb,
        clock_timestamp() - interval '90 minutes', 5, 'discard candidate'),
      ('p8dlq_build','${projectId}','core.change.v1','p8pb1',
        ${changeEnvelope("p8dlq_build", {
          operation: "publication-build-create",
          change: "created",
          target: { kind: "publication_build", id: "p8pb1" },
          versions: { metadataVersion: "b1" },
        })},
        clock_timestamp() - interval '85 minutes', 5, 'build failed'),
      ('p8dlq_ai','${projectId}','ai.job.v1','p8ai1','{"jobId":"p8ai1"}'::jsonb,
        clock_timestamp() - interval '80 minutes', 5, 'ai job failed'),
      ('p8dlq_transfer','${projectId}','transfer.job.v1','p8tr1','{"jobId":"p8tr1"}'::jsonb,
        clock_timestamp() - interval '75 minutes', 5, 'transfer job failed'),
      ('p8dlq_unknown','${projectId}','custom.unknown.v1','p8u1','{}'::jsonb,
        clock_timestamp() - interval '70 minutes', 5, 'unknown event'),
      ('p8dlq_arch','proj40arch','outbox.probe','p8arch1','{}'::jsonb,
        clock_timestamp() - interval '60 minutes', 5, 'archived project dead letter'),
      ('p8dlq_non_dead','${projectId}','outbox.probe','p8nd1','{}'::jsonb,
        clock_timestamp() - interval '65 minutes', 2, 'still retrying');
    UPDATE outbox_events SET available_at = clock_timestamp() + interval '1 day' WHERE id='p8dlq_non_dead';
    INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at,attempts)
      VALUES ('p8dlq_processed','${projectId}','outbox.probe','p8pr1','{}'::jsonb,
        clock_timestamp() - interval '50 minutes', clock_timestamp() - interval '49 minutes', 5);
    INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,attempts,
        discarded_at,discarded_by_user_id,discard_reason)
      VALUES ('p8dlq_already_discarded','${projectId}','outbox.probe','p8disc1','{}'::jsonb,
        clock_timestamp() - interval '45 minutes', 5, clock_timestamp() - interval '40 minutes',
        '${users.admin}', 'already discarded');

    INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,event_filters,
        enabled,metadata_version,created_by_user_id)
      VALUES ('p8whs_arch40','${orgId}','proj40arch','P8T040 Archived Hook','webhook',
        ${literal(echoUrl)}, '{"business":[],"raw":false}'::jsonb, true, 'archv1', '${users.admin}');

    INSERT INTO webhook_deliveries
      (id,subscription_id,organization_id,project_id,event_type,event_kind,payload,state,attempts,max_attempts,
       available_at,last_attempt_at,completed_at,response_status,error_code,error_message,duration_ms,is_test,created_at)
      VALUES
      ('p8whd_org_dead','${orgSubId}','${orgId}',NULL,'core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso, url: "https://hooks.example.test/p8c-leak", secret: "P8C_LEAKME" })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '30 minutes',500,
        'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '31 minutes'),
      ('p8whd_org_dead2','${orgSubId}','${orgId}',NULL,'core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso, secret: "P8C_LEAKME" })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '29 minutes',500,
        'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '30 minutes'),
      ('p8whd_org_mask','${orgSubId}','${orgId}',NULL,'core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '28 minutes',500,
        'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '29 minutes'),
      ('p8whd_org_test','${orgSubId}','${orgId}',NULL,'notification.event.v1','subscription.test',
        '{"kind":"subscription.test"}'::jsonb,'dead',1,1,clock_timestamp(),clock_timestamp(),
        clock_timestamp()-interval '27 minutes',500,'CHANNEL_UNAVAILABLE','test failure',10,true,
        clock_timestamp()-interval '28 minutes'),
      ('p8whd_org_succeeded','${orgSubId}','${orgId}',NULL,'core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso })},
        'succeeded',1,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '26 minutes',200,
        NULL,NULL,42,false,clock_timestamp()-interval '27 minutes'),
      ('p8whd_off_dead','${offSubId}','${orgId}',NULL,'core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '25 minutes',500,
        'CHANNEL_UNAVAILABLE','disabled subscription failure',100,false,clock_timestamp()-interval '26 minutes'),
      ('p8whd_ui_fail','${offSubId}','${orgId}',NULL,'core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '24 minutes',500,
        'CHANNEL_UNAVAILABLE','disabled subscription failure',100,false,clock_timestamp()-interval '25 minutes'),
      ('p8whd_ui_ok','${orgSubId}','${orgId}',NULL,'core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso, marker: "ui-ok" })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '23 minutes',500,
        'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '24 minutes'),
      ('p8whd_proj_dead','${projSubId}','${orgId}','${projectId}','core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso, secret: "P8C_LEAKME" })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '22 minutes',500,
        'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '23 minutes'),
      ('p8whd_proj_bulk','${projSubId}','${orgId}','${projectId}','core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '21 minutes',500,
        'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '22 minutes'),
      ('p8whd_proj_test','${projSubId}','${orgId}','${projectId}','notification.event.v1','subscription.test',
        '{"kind":"subscription.test"}'::jsonb,'dead',1,1,clock_timestamp(),clock_timestamp(),
        clock_timestamp()-interval '20 minutes',500,'CHANNEL_UNAVAILABLE','test failure',10,true,
        clock_timestamp()-interval '21 minutes'),
      ('p8whd_proj_ui','${projSubId}','${orgId}','${projectId}','core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso, marker: "proj-ui" })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '19 minutes',500,
        'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '20 minutes'),
      ('p8whd_arch_dead','p8whs_arch40','${orgId}','proj40arch','core.change.v1',NULL,
        ${jsonb({ occurredAt: nowIso })},
        'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp()-interval '18 minutes',500,
        'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '19 minutes');
  `);

  // 10,001+ rows for hard export ceiling on both Organization and Project ledgers.
  apply(`
    INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
    SELECT gen_random_uuid(), 'org40limit', jsonb_build_object('metadataVersion','lv1'),
      clock_timestamp() - (g || ' seconds')::interval
    FROM generate_series(1,10001) g;
    INSERT INTO organization_change_audit(event_id,organization_id,actor_id,operation,mutation_id,occurred_at)
    SELECT id,'org40limit','${users.limitadmin}','organization-profile-update','lm-org',occurred_at
    FROM organization_change_outbox WHERE organization_id='org40limit';
    INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at)
    SELECT 'p8lim_p_'||g,'proj40limit','core.change.v1','lim',
      jsonb_build_object('metadataVersion','lv1'),
      clock_timestamp() - (g || ' seconds')::interval, clock_timestamp()
    FROM generate_series(1,10001) g;
    INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
    SELECT id,'proj40limit','${users.limitadmin}','draft-save','lm-proj',occurred_at
    FROM outbox_events WHERE project_id='proj40limit';
  `);

  // Wait for API-created document projection outbox to drain.
  await waitFor(
    "module C document outbox drained",
    () =>
      query(
        `SELECT count(*) FROM outbox_events WHERE project_id='${projectId}' AND processed_at IS NULL AND attempts < 5 AND id <> 'p8dlq_non_dead'`,
      ) === "0",
    20000,
    200,
  );

  const orgBase = `/organizations/${orgId}`;
  const projectBase = `/projects/${projectId}`;

  /* ---------------- audit API ---------------- */
  expectProblem(
    await core(null, "GET", `${orgBase}/audit-logs`),
    401,
    "UNAUTHENTICATED",
  );
  expectProblem(
    await core(tokens.viewer, "GET", `${orgBase}/audit-logs`),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(
      tokens.editor,
      "GET",
      `${orgBase}/audit-logs/export?format=json`,
    ),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(tokens.projadmin, "GET", `${orgBase}/audit-logs`),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(tokens.foreign, "GET", `${orgBase}/audit-logs`),
    404,
    "NOT_FOUND",
  );
  expectProblem(
    await core(tokens.editor, "GET", `${projectBase}/audit-logs`),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(tokens.viewer, "GET", `${projectBase}/audit-logs`),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(tokens.foreign, "GET", `${projectBase}/audit-logs`),
    404,
    "NOT_FOUND",
  );
  expectProblem(
    await core(tokens.projadmin, "GET", `${orgBase}/outbox-dlq`),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(tokens.foreign, "GET", `${orgBase}/outbox-dlq`),
    404,
    "NOT_FOUND",
  );
  expectStatus(
    await core(tokens.projadmin, "GET", "/projects/proj40arch/audit-logs"),
    200,
  );
  expectStatus(
    await core(
      tokens.projadmin,
      "GET",
      "/projects/proj40arch/audit-logs/export?format=json",
    ),
    200,
  );
  expectProblem(
    await core(tokens.admin, "GET", `${orgBase}/audit-logs?unexpected=1`),
    400,
    "MALFORMED_REQUEST",
  );
  expectProblem(
    await core(tokens.admin, "GET", `${orgBase}/audit-logs?limit=0`),
    400,
    "MALFORMED_REQUEST",
  );

  const orgList = await core(
    tokens.admin,
    "GET",
    `${orgBase}/audit-logs?limit=2`,
  );
  expectStatus(orgList, 200);
  assert.equal(orgList.body.items.length, 2);
  assert.ok(orgList.body.nextCursor);
  assertNoSentinels(orgList.raw, "org audit list");
  const orgCursor = orgList.body.nextCursor;
  expectProblem(
    await core(
      tokens.admin,
      "GET",
      `${orgBase}/audit-logs?limit=1&cursor=${encodeURIComponent(orgCursor)}`,
    ),
    400,
    "INVALID_CURSOR",
  );
  expectProblem(
    await core(
      tokens.projadmin,
      "GET",
      `${orgBase}/audit-logs?limit=2&cursor=${encodeURIComponent(orgCursor)}`,
    ),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(
      tokens.admin,
      "GET",
      `${orgBase}/audit-logs?limit=2&cursor=${encodeURIComponent(orgCursor + "x")}`,
    ),
    400,
    "INVALID_CURSOR",
  );
  const filtered = await core(
    tokens.admin,
    "GET",
    `${orgBase}/audit-logs?actorId=${users.csv}&operation=revision-create&targetKind=document_revision&targetId=p8c_rev1&mutationId=p8c_mut_p8c_ev_2`,
  );
  expectStatus(filtered, 200);
  assert.equal(filtered.body.items.length, 1, "combined audit filters");
  const projectScoped = await core(
    tokens.admin,
    "GET",
    `${orgBase}/audit-logs?scope=project&projectId=${projectId}`,
  );
  expectStatus(projectScoped, 200);
  assert.ok(projectScoped.body.items.length >= 6);
  for (const item of projectScoped.body.items) {
    assert.equal(item.scope, "project");
    assert.equal(item.projectId, projectId);
  }
  const orgOnly = await core(
    tokens.admin,
    "GET",
    `${orgBase}/audit-logs?scope=organization`,
  );
  expectStatus(orgOnly, 200);
  assert.ok(orgOnly.body.items.length >= 2);
  for (const item of orgOnly.body.items)
    assert.equal(item.scope, "organization");
  const timeFiltered = await core(
    tokens.admin,
    "GET",
    `${orgBase}/audit-logs?from=2020-01-01T00:00:00Z&to=2030-01-01T00:00:00Z`,
  );
  expectStatus(timeFiltered, 200);
  const projectList = await core(
    tokens.projadmin,
    "GET",
    `${projectBase}/audit-logs`,
  );
  expectStatus(projectList, 200);
  assert.ok(
    projectList.body.items.every((item) => item.projectId === projectId),
  );
  assertNoSentinels(projectList.raw, "project audit list");
  expectProblem(
    await core(tokens.admin, "GET", `${projectBase}/audit-logs/export`),
    400,
    "MALFORMED_REQUEST",
  );

  const exportAuditBefore = Number(
    query(
      `SELECT count(*) FROM core_change_audit WHERE project_id='${projectId}' AND operation='audit-log-export'`,
    ),
  );
  const projectCsv = await core(
    tokens.admin,
    "GET",
    `${projectBase}/audit-logs/export?format=csv`,
  );
  expectStatus(projectCsv, 200);
  assert.match(
    projectCsv.headers.get("content-type") ?? "",
    /^text\/csv; charset=utf-8/i,
  );
  assert.match(
    projectCsv.headers.get("content-disposition") ?? "",
    /^attachment; filename="docfabric-audit-project-\d{8}\.csv"$/,
  );
  assert.equal(projectCsv.headers.get("cache-control"), "no-store");
  assert.equal(projectCsv.headers.get("x-content-type-options"), "nosniff");
  assertNoSentinels(projectCsv.raw, "project CSV export");
  const csvRows = parseCsv(projectCsv.raw);
  assert.ok(csvRows.length >= 7, "project CSV export rows");
  const actorCells = csvRows.slice(1).map((row) => row[5]);
  for (const expected of [
    "'=SUM(1,2)",
    "'+cmd|calc",
    "'-1+1",
    "'@SUM(A1:A2)",
  ]) {
    assert.ok(
      actorCells.includes(expected),
      `CSV formula escaping missing ${expected}; got ${JSON.stringify(actorCells)}`,
    );
  }
  await waitFor(
    "project export audit row written",
    () =>
      Number(
        query(
          `SELECT count(*) FROM core_change_audit WHERE project_id='${projectId}' AND operation='audit-log-export'`,
        ),
      ) ===
      exportAuditBefore + 1,
    5000,
    100,
  );
  assert.equal(
    query(
      `SELECT (e.processed_at IS NOT NULL)::text FROM outbox_events e
       JOIN core_change_audit a ON a.event_id=e.id
       WHERE a.project_id='${projectId}' AND a.operation='audit-log-export'
       ORDER BY a.occurred_at DESC LIMIT 1`,
    ),
    "true",
    "project export audit envelope must be pre-processed",
  );

  const orgExportBefore = Number(
    query(
      `SELECT count(*) FROM organization_change_audit WHERE organization_id='${orgId}' AND operation='audit-log-export'`,
    ),
  );
  const orgJson = await core(
    tokens.admin,
    "GET",
    `${orgBase}/audit-logs/export?format=json&scope=all`,
  );
  expectStatus(orgJson, 200);
  assert.match(
    orgJson.headers.get("content-type") ?? "",
    /^application\/json; charset=utf-8/i,
  );
  assert.match(
    orgJson.headers.get("content-disposition") ?? "",
    /^attachment; filename="docfabric-audit-organization-\d{8}\.json"$/,
  );
  assert.ok(Array.isArray(orgJson.body.items));
  assertNoSentinels(orgJson.raw, "org JSON export");
  await waitFor(
    "org export audit row written",
    () =>
      Number(
        query(
          `SELECT count(*) FROM organization_change_audit WHERE organization_id='${orgId}' AND operation='audit-log-export'`,
        ),
      ) ===
      orgExportBefore + 1,
    5000,
    100,
  );
  const projectJson = await core(
    tokens.projadmin,
    "GET",
    `${projectBase}/audit-logs/export?format=json`,
  );
  expectStatus(projectJson, 200);
  assert.ok(Array.isArray(projectJson.body.items));
  assertNoSentinels(projectJson.raw, "project JSON export");

  // 10,000+ hard ceiling on both scopes.
  const limitExportOrg = await core(
    tokens.limitadmin,
    "GET",
    "/organizations/org40limit/audit-logs/export?format=json",
  );
  expectProblem(limitExportOrg, 422, "AUDIT_EXPORT_LIMIT_EXCEEDED");
  assert.equal(limitExportOrg.body.title, "Audit export limit exceeded");
  assert.equal(
    limitExportOrg.body.type,
    "urn:docfabric:problem:audit-export-limit-exceeded",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM organization_change_audit WHERE organization_id='org40limit' AND operation='audit-log-export'`,
    ),
    "0",
    "rejected org export must not write audit row",
  );
  const limitExportProject = await core(
    tokens.limitadmin,
    "GET",
    "/projects/proj40limit/audit-logs/export?format=json",
  );
  expectProblem(limitExportProject, 422, "AUDIT_EXPORT_LIMIT_EXCEEDED");
  assert.equal(
    query(
      `SELECT count(*) FROM core_change_audit WHERE project_id='proj40limit' AND operation='audit-log-export'`,
    ),
    "0",
    "rejected project export must not write audit row",
  );
  markPass(
    "MODULE C API audit: 403/404 permission matrix, filters/cursor tampering, CSV formula escaping + JSON exports with export audit rows, 10,001+ 422 AUDIT_EXPORT_LIMIT_EXCEEDED, and zero sensitive leakage",
  );

  /* ---------------- Outbox DLQ API ---------------- */
  const dlqList = await core(tokens.admin, "GET", `${orgBase}/outbox-dlq`);
  expectStatus(dlqList, 200);
  const dlqItems = new Map(
    dlqList.body.items.map((item) => [item.eventId, item]),
  );
  assert.equal(dlqItems.get("p8dlq_projection")?.replayable, true);
  assert.ok(dlqItems.get("p8dlq_projection")?.lastError);
  assert.match(dlqItems.get("p8dlq_projection").lastError, /projection failed/);
  assert.ok(!("payload" in dlqItems.get("p8dlq_projection")));
  assertNoSentinels(dlqList.raw, "outbox DLQ list");
  for (const [id, reason] of [
    ["p8dlq_build", "PUBLICATION_BUILD_TERMINAL"],
    ["p8dlq_ai", "AI_JOB_TERMINAL"],
    ["p8dlq_transfer", "TRANSFER_JOB_TERMINAL"],
    ["p8dlq_unknown", "UNKNOWN_EVENT_TYPE"],
  ]) {
    assert.equal(dlqItems.get(id)?.replayable, false, `${id} replayable=false`);
    assert.equal(dlqItems.get(id)?.nonReplayableReason, reason);
  }
  for (const id of [
    "p8dlq_non_dead",
    "p8dlq_processed",
    "p8dlq_already_discarded",
  ]) {
    assert.ok(!dlqItems.has(id), `${id} must not appear in default dead view`);
  }
  const discardedList = await core(
    tokens.admin,
    "GET",
    `${orgBase}/outbox-dlq?state=discarded`,
  );
  expectStatus(discardedList, 200);
  assert.equal(discardedList.body.items.length, 1);
  assert.equal(discardedList.body.items[0].eventId, "p8dlq_already_discarded");
  const nonReplayableList = await core(
    tokens.admin,
    "GET",
    `${orgBase}/outbox-dlq?replayable=false`,
  );
  expectStatus(nonReplayableList, 200);
  assert.ok(
    nonReplayableList.body.items.every((item) => item.replayable === false),
  );
  const dlqPage = await core(
    tokens.admin,
    "GET",
    `${orgBase}/outbox-dlq?limit=2`,
  );
  expectStatus(dlqPage, 200);
  assert.equal(dlqPage.body.items.length, 2);
  assert.ok(dlqPage.body.nextCursor);
  expectProblem(
    await core(
      tokens.admin,
      "GET",
      `${orgBase}/outbox-dlq?limit=1&cursor=${encodeURIComponent(dlqPage.body.nextCursor)}`,
    ),
    400,
    "INVALID_CURSOR",
  );
  expectProblem(
    await core(
      tokens.admin,
      "GET",
      `${orgBase}/outbox-dlq?limit=2&cursor=${encodeURIComponent(dlqPage.body.nextCursor + "x")}`,
    ),
    400,
    "INVALID_CURSOR",
  );

  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_projection/replay`,
    ),
    400,
    "MALFORMED_REQUEST",
  );
  expectProblem(
    await core(
      tokens.viewer,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_projection/replay`,
      undefined,
      { "idempotency-key": idem("dlq-viewer") },
    ),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(
      tokens.foreign,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_projection/replay`,
      undefined,
      { "idempotency-key": idem("dlq-foreign") },
    ),
    404,
    "NOT_FOUND",
  );
  for (const [id, reason] of [
    ["p8dlq_build", "PUBLICATION_BUILD_TERMINAL"],
    ["p8dlq_ai", "AI_JOB_TERMINAL"],
    ["p8dlq_transfer", "TRANSFER_JOB_TERMINAL"],
    ["p8dlq_unknown", "UNKNOWN_EVENT_TYPE"],
  ]) {
    const rejected = expectProblem(
      await core(
        tokens.admin,
        "POST",
        `${orgBase}/outbox-dlq/${id}/replay`,
        undefined,
        { "idempotency-key": idem(`dlq-unsupported-${id}`) },
      ),
      409,
      "OUTBOX_REPLAY_UNSUPPORTED_EVENT",
    );
    assert.equal(rejected.body.nonReplayableReason, reason);
  }
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_arch/replay`,
      undefined,
      { "idempotency-key": idem("dlq-arch") },
    ),
    409,
    "ARCHIVED",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_non_dead/replay`,
      undefined,
      { "idempotency-key": idem("dlq-nondead") },
    ),
    409,
    "OUTBOX_EVENT_NOT_DEAD",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_already_discarded/replay`,
      undefined,
      { "idempotency-key": idem("dlq-discarded") },
    ),
    409,
    "OUTBOX_EVENT_NOT_DEAD",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_missing/replay`,
      undefined,
      { "idempotency-key": idem("dlq-missing") },
    ),
    404,
    "NOT_FOUND",
  );
  expectProblem(
    await core(
      tokens.foreign,
      "POST",
      `/organizations/org40b/outbox-dlq/p8dlq_projection/replay`,
      undefined,
      { "idempotency-key": idem("dlq-crossorg") },
    ),
    404,
    "NOT_FOUND",
  );

  const dlqAuditBefore = Number(
    query(
      `SELECT count(*) FROM organization_change_audit WHERE organization_id='${orgId}' AND operation='outbox-dlq-replay'`,
    ),
  );
  const dlqKey = idem("dlq-single");
  const dlqReplay = await core(
    tokens.admin,
    "POST",
    `${orgBase}/outbox-dlq/p8dlq_projection/replay`,
    undefined,
    { "idempotency-key": dlqKey },
  );
  expectStatus(dlqReplay, 200);
  assert.equal(dlqReplay.body.action, "replay");
  assert.equal(dlqReplay.body.attempts, 0);
  assert.equal(dlqReplay.body.replayCount, 1);
  assert.ok(dlqReplay.body.lastReplayedAt);
  assert.equal(
    query(
      `SELECT replay_count||'|'||coalesce(last_replayed_by_user_id,'')
       FROM outbox_events WHERE id='p8dlq_projection'`,
    ),
    `1|${users.admin}`,
  );
  assert.equal(
    query(
      `SELECT payload->>'body' FROM outbox_events WHERE id='p8dlq_projection'`,
    ),
    "P8C_DLQ_SECRET",
    "DLQ replay must not mutate immutable payload",
  );
  const dlqIdem = await core(
    tokens.admin,
    "POST",
    `${orgBase}/outbox-dlq/p8dlq_projection/replay`,
    undefined,
    { "idempotency-key": dlqKey },
  );
  expectStatus(dlqIdem, 200);
  assert.equal(dlqIdem.body.replayCount, 1);
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_ui_replay/replay`,
      undefined,
      { "idempotency-key": dlqKey },
    ),
    409,
    "IDEMPOTENCY_KEY_REUSED",
  );
  await waitFor(
    "projection DLQ event consumed by Worker",
    () =>
      query(
        `SELECT (processed_at IS NOT NULL)::text FROM outbox_events WHERE id='p8dlq_projection'`,
      ) === "true",
    15000,
    200,
  );
  assert.equal(
    query(
      `SELECT count(*) FROM organization_change_audit WHERE organization_id='${orgId}' AND operation='outbox-dlq-replay'`,
    ),
    String(dlqAuditBefore + 1),
    "single DLQ replay audit count",
  );

  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/bulk-replay`,
      { eventIds: [] },
      { "idempotency-key": idem("dlq-bulk-empty") },
    ),
    422,
    "VALIDATION_FAILED",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/bulk-replay`,
      { eventIds: Array.from({ length: 51 }, (_, i) => `ev${i}`) },
      { "idempotency-key": idem("dlq-bulk-many") },
    ),
    422,
    "VALIDATION_FAILED",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/bulk-replay`,
      { eventIds: ["p8dlq_ui_replay", "p8dlq_ui_replay"] },
      { "idempotency-key": idem("dlq-bulk-dup") },
    ),
    422,
    "VALIDATION_FAILED",
  );
  const dlqBulkKey = idem("dlq-bulk");
  const dlqBulkBody = {
    eventIds: [
      "p8dlq_ui_replay",
      "p8dlq_build",
      "p8dlq_arch",
      "p8dlq_non_dead",
      "p8dlq_missing",
    ],
  };
  const dlqBulk = await core(
    tokens.admin,
    "POST",
    `${orgBase}/outbox-dlq/bulk-replay`,
    dlqBulkBody,
    { "idempotency-key": dlqBulkKey },
  );
  expectStatus(dlqBulk, 200);
  assert.equal(dlqBulk.body.total, 5);
  assert.equal(dlqBulk.body.succeeded, 1);
  assert.equal(dlqBulk.body.failed, 4);
  const dlqBulkItems = dlqBulk.body.items;
  assert.deepEqual(
    dlqBulkItems.map((item) => [item.id, item.ok, item.status, item.code]),
    [
      ["p8dlq_ui_replay", true, 200, null],
      ["p8dlq_build", false, 409, "OUTBOX_REPLAY_UNSUPPORTED_EVENT"],
      ["p8dlq_arch", false, 409, "ARCHIVED"],
      ["p8dlq_non_dead", false, 409, "OUTBOX_EVENT_NOT_DEAD"],
      ["p8dlq_missing", false, 404, "NOT_FOUND"],
    ],
  );
  assert.equal(
    query(
      `SELECT attempts||'|'||replay_count FROM outbox_events WHERE id='p8dlq_ui_replay'`,
    ),
    "0|1",
  );
  assert.equal(
    query(`SELECT attempts FROM outbox_events WHERE id='p8dlq_non_dead'`),
    "2",
    "bulk failure must not mutate non-dead event",
  );
  const dlqBulkIdem = await core(
    tokens.admin,
    "POST",
    `${orgBase}/outbox-dlq/bulk-replay`,
    dlqBulkBody,
    { "idempotency-key": dlqBulkKey },
  );
  expectStatus(dlqBulkIdem, 200);
  assert.equal(dlqBulkIdem.body.succeeded, 1);
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/bulk-replay`,
      { eventIds: ["p8dlq_ui_replay"] },
      { "idempotency-key": dlqBulkKey },
    ),
    409,
    "IDEMPOTENCY_KEY_REUSED",
  );
  await waitFor(
    "bulk replayed probe DLQ event consumed by Worker",
    () =>
      query(
        `SELECT (processed_at IS NOT NULL)::text FROM outbox_events WHERE id='p8dlq_ui_replay'`,
      ) === "true",
    15000,
    200,
  );

  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_build/discard`,
      { reason: "   " },
      { "idempotency-key": idem("discard-blank") },
    ),
    422,
    "VALIDATION_FAILED",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_build/discard`,
      { reason: "x".repeat(501) },
      { "idempotency-key": idem("discard-long") },
    ),
    422,
    "VALIDATION_FAILED",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_build/discard`,
      { reason: "ok", extra: true },
      { "idempotency-key": idem("discard-extra") },
    ),
    422,
    "VALIDATION_FAILED",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_arch/discard`,
      { reason: "archived" },
      { "idempotency-key": idem("discard-arch") },
    ),
    409,
    "ARCHIVED",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_non_dead/discard`,
      { reason: "not dead" },
      { "idempotency-key": idem("discard-nondead") },
    ),
    409,
    "OUTBOX_EVENT_NOT_DEAD",
  );
  const discardKey = idem("discard");
  const discardRes = await core(
    tokens.admin,
    "POST",
    `${orgBase}/outbox-dlq/p8dlq_build/discard`,
    { reason: "  duplicate delivery after repair  " },
    { "idempotency-key": discardKey },
  );
  expectStatus(discardRes, 200);
  assert.equal(discardRes.body.action, "discard");
  assert.equal(
    discardRes.body.discardReason,
    "duplicate delivery after repair",
  );
  assert.equal(
    query(`SELECT (processed_at IS NULL)::text||'|'||(discarded_at IS NOT NULL)::text||'|'||discarded_by_user_id||'|'||discard_reason||'|'||attempts
           FROM outbox_events WHERE id='p8dlq_build'`),
    `true|true|${users.admin}|duplicate delivery after repair|5`,
  );
  const discardIdem = await core(
    tokens.admin,
    "POST",
    `${orgBase}/outbox-dlq/p8dlq_build/discard`,
    { reason: "  duplicate delivery after repair  " },
    { "idempotency-key": discardKey },
  );
  expectStatus(discardIdem, 200);
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/outbox-dlq/p8dlq_build/discard`,
      { reason: "different" },
      { "idempotency-key": discardKey },
    ),
    409,
    "IDEMPOTENCY_KEY_REUSED",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM organization_change_audit WHERE organization_id='${orgId}' AND operation='outbox-dlq-discard'`,
    ),
    "1",
  );
  markPass(
    "MODULE C API Outbox DLQ: classification/redaction, replayable projection dead letter replayed and consumed by real Worker, non-replayable 409s, bulk partial results, idempotency and discard audit",
  );

  /* ---------------- Webhook replay API ---------------- */
  const deliveryList = await core(
    tokens.admin,
    "GET",
    `${orgBase}/webhook-deliveries`,
  );
  expectStatus(deliveryList, 200);
  assertNoSentinels(deliveryList.raw, "webhook delivery list");
  for (const item of deliveryList.body.items) {
    assert.ok(!("payload" in item), "delivery list must not return payload");
  }
  expectProblem(
    await core(tokens.viewer, "GET", `${orgBase}/webhook-deliveries`),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(tokens.foreign, "GET", `${orgBase}/webhook-deliveries`),
    404,
    "NOT_FOUND",
  );
  expectProblem(
    await core(
      tokens.editor,
      "POST",
      `${projectBase}/webhook-deliveries/p8whd_proj_dead/replay`,
    ),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(
      tokens.foreign,
      "POST",
      `${orgBase}/webhook-deliveries/p8whd_org_dead/replay`,
    ),
    404,
    "NOT_FOUND",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/webhook-deliveries/p8whd_org_dead/replay`,
    ),
    400,
    "MALFORMED_REQUEST",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/webhook-deliveries/p8whd_off_dead/replay`,
      undefined,
      { "idempotency-key": idem("wh-off") },
    ),
    409,
    "SUBSCRIPTION_DISABLED",
  );
  for (const id of ["p8whd_org_test", "p8whd_org_succeeded"]) {
    expectProblem(
      await core(
        tokens.admin,
        "POST",
        `${orgBase}/webhook-deliveries/${id}/replay`,
        undefined,
        { "idempotency-key": idem(`wh-nonreplay-${id}`) },
      ),
      409,
      "WEBHOOK_DELIVERY_NOT_REPLAYABLE",
    );
  }
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/webhook-deliveries/p8whd_arch_dead/replay`,
      undefined,
      { "idempotency-key": idem("wh-arch") },
    ),
    409,
    "ARCHIVED",
  );
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/webhook-deliveries/p8whd_missing/replay`,
      undefined,
      { "idempotency-key": idem("wh-missing") },
    ),
    404,
    "NOT_FOUND",
  );

  const whAuditBefore = Number(
    query(
      `SELECT count(*) FROM organization_change_audit WHERE organization_id='${orgId}' AND operation='webhook-delivery-replay'`,
    ),
  );
  const whKey = idem("wh-single");
  const whReplay = await core(
    tokens.admin,
    "POST",
    `${orgBase}/webhook-deliveries/p8whd_org_dead/replay`,
    undefined,
    { "idempotency-key": whKey },
  );
  expectStatus(whReplay, 200);
  assert.equal(whReplay.body.deliveryId, "p8whd_org_dead");
  assert.equal(whReplay.body.state, "pending");
  assert.equal(whReplay.body.replayCount, 1);
  assert.ok(whReplay.body.lastReplayedAt);
  assert.equal(
    query(
      `SELECT state||'|'||attempts||'|'||(completed_at IS NULL)::text||'|'||(error_code IS NULL)::text||'|'||replay_count||'|'||last_replayed_by_user_id
       FROM webhook_deliveries WHERE id='p8whd_org_dead'`,
    ),
    `pending|0|true|true|1|${users.admin}`,
  );
  const whIdem = await core(
    tokens.admin,
    "POST",
    `${orgBase}/webhook-deliveries/p8whd_org_dead/replay`,
    undefined,
    { "idempotency-key": whKey },
  );
  expectStatus(whIdem, 200);
  expectProblem(
    await core(
      tokens.admin,
      "POST",
      `${orgBase}/webhook-deliveries/p8whd_org_dead2/replay`,
      undefined,
      { "idempotency-key": whKey },
    ),
    409,
    "IDEMPOTENCY_KEY_REUSED",
  );
  await waitFor(
    "org webhook delivery redelivered by Worker",
    () =>
      echoRequests.some(
        (request) =>
          request.headers["x-docfabric-delivery"] === "p8whd_org_dead",
      ) &&
      query(
        `SELECT state FROM webhook_deliveries WHERE id='p8whd_org_dead'`,
      ) === "succeeded",
    20000,
    200,
  );
  const deliveredOrg = echoRequests.find(
    (request) => request.headers["x-docfabric-delivery"] === "p8whd_org_dead",
  );
  assert.match(
    deliveredOrg.headers["x-docfabric-signature"] ?? "",
    /^sha256=[0-9a-f]{64}$/,
  );
  assert.equal(deliveredOrg.headers["x-docfabric-signature-version"], "v1");
  assert.equal(deliveredOrg.body.deliveryId, "p8whd_org_dead");
  assert.equal(
    query(
      `SELECT count(*) FROM organization_change_audit WHERE organization_id='${orgId}' AND operation='webhook-delivery-replay'`,
    ),
    String(whAuditBefore + 1),
  );

  const whBulkKey = idem("wh-bulk");
  const whBulkBody = {
    deliveryIds: [
      "p8whd_org_dead2",
      "p8whd_off_dead",
      "p8whd_org_test",
      "p8whd_arch_dead",
      "p8whd_missing",
    ],
  };
  const whBulk = await core(
    tokens.admin,
    "POST",
    `${orgBase}/webhook-deliveries/bulk-replay`,
    whBulkBody,
    { "idempotency-key": whBulkKey },
  );
  expectStatus(whBulk, 200);
  assert.equal(whBulk.body.total, 5);
  assert.equal(whBulk.body.succeeded, 1);
  assert.equal(whBulk.body.failed, 4);
  assert.deepEqual(
    whBulk.body.items.map((item) => [item.id, item.ok, item.status, item.code]),
    [
      ["p8whd_org_dead2", true, 200, null],
      ["p8whd_off_dead", false, 409, "SUBSCRIPTION_DISABLED"],
      ["p8whd_org_test", false, 409, "WEBHOOK_DELIVERY_NOT_REPLAYABLE"],
      ["p8whd_arch_dead", false, 409, "ARCHIVED"],
      ["p8whd_missing", false, 404, "NOT_FOUND"],
    ],
  );
  const whBulkIdem = await core(
    tokens.admin,
    "POST",
    `${orgBase}/webhook-deliveries/bulk-replay`,
    whBulkBody,
    { "idempotency-key": whBulkKey },
  );
  expectStatus(whBulkIdem, 200);
  assert.equal(whBulkIdem.body.succeeded, 1);
  assert.equal(
    query(
      `SELECT count(*) FROM organization_change_audit WHERE organization_id='${orgId}' AND operation='webhook-delivery-bulk-replay'`,
    ),
    "1",
  );
  await waitFor(
    "bulk org webhook delivery redelivered by Worker",
    () =>
      echoRequests.some(
        (request) =>
          request.headers["x-docfabric-delivery"] === "p8whd_org_dead2",
      ) &&
      query(
        `SELECT state FROM webhook_deliveries WHERE id='p8whd_org_dead2'`,
      ) === "succeeded",
    20000,
    200,
  );

  // Project-scoped replay masks Organization-scoped deliveries as 404.
  expectProblem(
    await core(
      tokens.projadmin,
      "POST",
      `${projectBase}/webhook-deliveries/p8whd_org_mask/replay`,
      undefined,
      { "idempotency-key": idem("wh-mask") },
    ),
    404,
    "NOT_FOUND",
  );
  expectProblem(
    await core(
      tokens.projadmin,
      "POST",
      `${projectBase}/webhook-deliveries/p8whd_proj_test/replay`,
      undefined,
      { "idempotency-key": idem("wh-proj-test") },
    ),
    409,
    "WEBHOOK_DELIVERY_NOT_REPLAYABLE",
  );
  expectProblem(
    await core(
      tokens.projadmin,
      "POST",
      `/projects/proj40arch/webhook-deliveries/p8whd_arch_dead/replay`,
      undefined,
      { "idempotency-key": idem("wh-proj-arch") },
    ),
    409,
    "ARCHIVED",
  );
  const projWhKey = idem("wh-proj");
  const projWhReplay = await core(
    tokens.projadmin,
    "POST",
    `${projectBase}/webhook-deliveries/p8whd_proj_dead/replay`,
    undefined,
    { "idempotency-key": projWhKey },
  );
  expectStatus(projWhReplay, 200);
  assert.equal(projWhReplay.body.replayCount, 1);
  assert.equal(
    query(
      `SELECT count(*) FROM core_change_audit WHERE project_id='${projectId}' AND operation='webhook-delivery-replay'`,
    ),
    "1",
  );
  assert.equal(
    query(
      `SELECT (e.processed_at IS NOT NULL)::text FROM outbox_events e
       JOIN core_change_audit a ON a.event_id=e.id
       WHERE a.project_id='${projectId}' AND a.operation='webhook-delivery-replay' LIMIT 1`,
    ),
    "true",
  );
  await waitFor(
    "project webhook delivery redelivered by Worker",
    () =>
      echoRequests.some(
        (request) =>
          request.headers["x-docfabric-delivery"] === "p8whd_proj_dead",
      ) &&
      query(
        `SELECT state FROM webhook_deliveries WHERE id='p8whd_proj_dead'`,
      ) === "succeeded",
    20000,
    200,
  );

  const projBulkKey = idem("wh-proj-bulk");
  const projBulkBody = {
    deliveryIds: [
      "p8whd_proj_bulk",
      "p8whd_proj_test",
      "p8whd_org_mask",
      "p8whd_missing",
    ],
  };
  const projBulk = await core(
    tokens.projadmin,
    "POST",
    `${projectBase}/webhook-deliveries/bulk-replay`,
    projBulkBody,
    { "idempotency-key": projBulkKey },
  );
  expectStatus(projBulk, 200);
  assert.equal(projBulk.body.total, 4);
  assert.equal(projBulk.body.succeeded, 1);
  assert.equal(projBulk.body.failed, 3);
  assert.deepEqual(
    projBulk.body.items.map((item) => [
      item.id,
      item.ok,
      item.status,
      item.code,
    ]),
    [
      ["p8whd_proj_bulk", true, 200, null],
      ["p8whd_proj_test", false, 409, "WEBHOOK_DELIVERY_NOT_REPLAYABLE"],
      ["p8whd_org_mask", false, 404, "NOT_FOUND"],
      ["p8whd_missing", false, 404, "NOT_FOUND"],
    ],
  );
  assert.equal(
    query(
      `SELECT count(*) FROM core_change_audit WHERE project_id='${projectId}' AND operation='webhook-delivery-bulk-replay'`,
    ),
    "1",
  );
  await waitFor(
    "project bulk webhook delivery redelivered by Worker",
    () =>
      echoRequests.some(
        (request) =>
          request.headers["x-docfabric-delivery"] === "p8whd_proj_bulk",
      ) &&
      query(
        `SELECT state FROM webhook_deliveries WHERE id='p8whd_proj_bulk'`,
      ) === "succeeded",
    20000,
    200,
  );
  const listAfter = await core(
    tokens.admin,
    "GET",
    `${orgBase}/webhook-deliveries`,
  );
  expectStatus(listAfter, 200);
  const byDelivery = new Map(
    listAfter.body.items.map((item) => [item.deliveryId, item]),
  );
  assert.equal(byDelivery.get("p8whd_org_dead")?.replayCount, 1);
  assert.ok(byDelivery.get("p8whd_org_dead")?.lastReplayedAt);
  markPass(
    "MODULE C API Webhook replay: 403/404 permissions, disabled/test/non-dead/archived 409s, single/bulk partial results, idempotency, project masking, real Worker redelivery with signature, and audit rows",
  );

  // Active Publication must remain byte-identical across all API operations.
  assert.equal(
    publicationSnapshot(),
    publicationBefore,
    "Active Publication snapshot drifted during audit/DLQ/webhook API operations",
  );

  /* ---------------- Playwright browser + axe ---------------- */
  const browser = await chromium.launch({ headless: true });
  const pageErrors = [];
  const consoleErrors = [];
  const expectedConsole = [
    /status of 422/i,
    /status of 401 \(Unauthorized\)/i,
    /favicon\.ico/i,
  ];
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });
  let page = await context.newPage();
  const sceneErrors = [];
  let currentScene = "browser";
  const bindDiagnostics = (targetPage) => {
    targetPage.on("pageerror", (error) => {
      const text = `${currentScene}: ${String(error)}`;
      pageErrors.push(text);
      sceneErrors.push(text);
    });
    targetPage.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      if (expectedConsole.some((pattern) => pattern.test(text))) return;
      const entry = `${currentScene}: ${text}`;
      consoleErrors.push(entry);
      sceneErrors.push(entry);
    });
  };
  bindDiagnostics(page);

  const loginUi = async (targetPage, identifier, pass) => {
    await targetPage.goto(`${adminBase}/#/login`, {
      waitUntil: "domcontentloaded",
    });
    await targetPage.locator("#login-identifier").waitFor({ timeout: 30000 });
    await targetPage.fill("#login-identifier", identifier);
    await targetPage.fill("#login-password", pass);
    await targetPage.getByRole("button", { name: "登录", exact: true }).click();
    await targetPage.waitForFunction(
      () => !document.querySelector("#login-identifier"),
      undefined,
      { timeout: 30000 },
    );
    await wait(250);
  };

  const gotoHash = async (targetPage, route) => {
    await targetPage.goto(`${adminBase}/#/${route}`, {
      waitUntil: "domcontentloaded",
    });
  };

  await loginUi(page, email("admin"), password);
  markPass(
    "browser: real production login succeeded for organization administrator",
  );

  // Org audit logs page.
  currentScene = "org-audit";
  await gotoHash(page, "org/audit-logs");
  await page.getByTestId("audit-logs-page").waitFor({ timeout: 30000 });
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid^="audit-detail-btn-"]').length >
      0,
    undefined,
    { timeout: 30000 },
  );
  const orgAuditBody = await page.locator("body").innerText();
  assertNoSentinels(orgAuditBody, "org audit browser page");
  const firstDetail = page
    .locator('[data-testid^="audit-detail-btn-"]')
    .first();
  await firstDetail.click();
  await page.getByTestId("audit-log-detail-drawer").waitFor({ timeout: 10000 });
  await page.getByText("安全版本元数据").waitFor({ timeout: 10000 });
  await page.keyboard.press("Escape");
  await page
    .getByTestId("audit-log-detail-drawer")
    .waitFor({ state: "detached", timeout: 10000 });
  const csvDownloadFile = path.join(temp, "browser-audit-export.csv");
  const [csvDownload] = await Promise.all([
    page.waitForEvent("download", { timeout: 30000 }),
    page.getByTestId("audit-export-csv").click(),
  ]);
  await csvDownload.saveAs(csvDownloadFile);
  const browserCsv = fs.readFileSync(csvDownloadFile, "utf8");
  assert.match(
    csvDownload.suggestedFilename(),
    /^docfabric-audit-organization-\d{8}\.csv$/,
  );
  assert.ok(
    browserCsv.includes("'=SUM(1,2)"),
    "browser CSV export formula escaping",
  );
  assertNoSentinels(browserCsv, "browser CSV export");
  await screenshot(page, "org-audit-logs-1440");
  markPass(
    "browser: org audit page renders real ledger, detail drawer opens/Escape closes, and CSV export downloads escaped safe data",
  );

  // Project audit logs page.
  currentScene = "project-audit";
  await gotoHash(page, `projects/${projectId}/audit-logs`);
  await page.getByTestId("audit-logs-page").waitFor({ timeout: 30000 });
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid^="audit-detail-btn-"]').length >
      0,
    undefined,
    { timeout: 30000 },
  );
  assertNoSentinels(
    await page.locator("body").innerText(),
    "project audit browser page",
  );
  await screenshot(page, "project-audit-logs-1440");

  // Org Outbox DLQ page: disabled non-replayable button, UI replay, UI discard.
  currentScene = "org-dlq";
  await gotoHash(page, "org/outbox-dlq");
  await page.getByTestId("outbox-dlq-page").waitFor({ timeout: 30000 });
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid^="outbox-replay-btn-"]').length >
      0,
    undefined,
    { timeout: 30000 },
  );
  const dlqBody = await page.locator("body").innerText();
  assertNoSentinels(dlqBody, "org DLQ browser page");
  assert.ok(dlqBody.includes("禁止原地重放"));
  assert.equal(
    await page.getByTestId("outbox-replay-btn-p8dlq_ai").isDisabled(),
    true,
    "non-replayable DLQ row replay button must be disabled",
  );
  // UI single replay of the cached probe dead letter.
  await page.getByTestId("outbox-replay-btn-p8dlq_cache_ui").click();
  await page
    .getByText(/已将死信事件/)
    .first()
    .waitFor({ timeout: 15000 });
  await waitFor(
    "UI-replayed DLQ event consumed by Worker",
    () =>
      query(
        `SELECT (processed_at IS NOT NULL)::text FROM outbox_events WHERE id='p8dlq_cache_ui'`,
      ) === "true",
    15000,
    200,
  );
  // UI discard flow for p8dlq_ui_discard.
  await page.getByTestId("outbox-detail-btn-p8dlq_ui_discard").click();
  await page
    .getByTestId("outbox-dlq-detail-dialog")
    .waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "显式核销", exact: true }).click();
  await page.getByTestId("outbox-dlq-discard-form").waitFor({ timeout: 10000 });
  await page
    .getByTestId("outbox-discard-reason-input")
    .fill("p8t040 UI duplicate dead letter");
  await page.getByTestId("outbox-discard-submit-btn").click();
  await page
    .getByText(/已显式核销死信事件/)
    .first()
    .waitFor({ timeout: 15000 });
  assert.notEqual(
    query(
      `SELECT discarded_at::text FROM outbox_events WHERE id='p8dlq_ui_discard'`,
    ),
    "",
  );
  await screenshot(page, "org-outbox-dlq-1440");
  markPass(
    "browser: org DLQ page disables non-replayable replay, replays a dead letter consumed by Worker, and discards via the reason-required dialog",
  );

  // Org notifications page: bulk replay partial success + failed selection retained.
  currentScene = "org-notifications";
  await gotoHash(page, "org/notifications");
  await page.getByText("投递记录", { exact: true }).waitFor({ timeout: 30000 });
  const okCheckbox = page.getByRole("checkbox", {
    name: "选择投递 p8whd_ui_ok",
  });
  const failCheckbox = page.getByRole("checkbox", {
    name: "选择投递 p8whd_ui_fail",
  });
  await okCheckbox.waitFor({ timeout: 30000 });
  await failCheckbox.waitFor({ timeout: 30000 });
  await okCheckbox.click();
  await failCheckbox.click();
  await page
    .getByTestId("webhook-deliveries-bulk-bar")
    .waitFor({ timeout: 10000 });
  await page.getByTestId("webhook-bulk-replay-btn").click();
  await page
    .getByTestId("webhook-bulk-replay-receipt")
    .waitFor({ timeout: 20000 });
  const receiptText = await page
    .getByTestId("webhook-bulk-replay-receipt")
    .innerText();
  assert.match(receiptText, /成功|成功 1|1/);
  assert.match(receiptText, /失败/);
  assert.equal(
    await failCheckbox.getAttribute("aria-checked"),
    "true",
    "failed bulk replay item must remain selected",
  );
  await waitFor(
    "UI bulk webhook delivery redelivered by Worker",
    () =>
      echoRequests.some(
        (request) => request.headers["x-docfabric-delivery"] === "p8whd_ui_ok",
      ) &&
      query(`SELECT state FROM webhook_deliveries WHERE id='p8whd_ui_ok'`) ===
        "succeeded",
    20000,
    200,
  );
  await screenshot(page, "org-notifications-1440");
  markPass(
    "browser: org notifications bulk replay returned partial receipt, retained failed selection, and the successful delivery was redelivered by Worker",
  );

  // Project notifications single replay UI.
  currentScene = "project-notifications";
  await gotoHash(page, `projects/${projectId}/notifications`);
  await page.getByText("投递记录", { exact: true }).waitFor({ timeout: 30000 });
  const projReplayBtn = page.getByTestId(
    "webhook-delivery-replay-p8whd_proj_ui",
  );
  await projReplayBtn.waitFor({ timeout: 30000 });
  await projReplayBtn.click();
  await page
    .getByText(/已将投递/)
    .first()
    .waitFor({ timeout: 15000 });
  await waitFor(
    "UI project webhook delivery redelivered by Worker",
    () =>
      echoRequests.some(
        (request) =>
          request.headers["x-docfabric-delivery"] === "p8whd_proj_ui",
      ) &&
      query(`SELECT state FROM webhook_deliveries WHERE id='p8whd_proj_ui'`) ===
        "succeeded",
    20000,
    200,
  );
  await screenshot(page, "project-notifications-1440");

  // Viewer 403 browser path must not request sensitive metadata.
  const viewerContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const viewerPage = await viewerContext.newPage();
  const viewerRequests = [];
  viewerPage.on("request", (request) => viewerRequests.push(request.url()));
  currentScene = "viewer-403";
  bindDiagnostics(viewerPage);
  await loginUi(viewerPage, email("viewer"), password);
  await gotoHash(viewerPage, "org/audit-logs");
  await viewerPage
    .getByText(/无权查看|仅对组织管理员或项目管理员开放/)
    .waitFor({
      timeout: 30000,
    });
  assert.equal(await viewerPage.getByTestId("audit-logs-page").count(), 0);
  await gotoHash(viewerPage, `projects/${projectId}/audit-logs`);
  await viewerPage
    .getByText(/无权查看|仅对组织管理员或项目管理员开放/)
    .waitFor({
      timeout: 30000,
    });
  assert.ok(
    !viewerRequests.some(
      (url) => url.includes("/audit-logs") && url.includes("/api/"),
    ),
    `Viewer 403 page issued sensitive audit API requests: ${viewerRequests.join(",")}`,
  );
  await viewerContext.close();
  markPass(
    "browser: viewer direct navigation to org/project audit pages shows safe 403 state with zero audit API requests or metadata",
  );

  // 10,000+ limitadmin browser 422 banner.
  const limitContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const limitPage = await limitContext.newPage();
  currentScene = "limit-422";
  bindDiagnostics(limitPage);
  await loginUi(limitPage, email("limitadmin"), password);
  await gotoHash(limitPage, "org/audit-logs");
  await limitPage.getByTestId("audit-logs-page").waitFor({ timeout: 30000 });
  await limitPage.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid^="audit-detail-btn-"]').length >
      0,
    undefined,
    { timeout: 30000 },
  );
  await limitPage.getByTestId("audit-export-json").click();
  await limitPage.getByTestId("audit-export-limit-alert").waitFor({
    timeout: 30000,
  });
  const limitAlert = await limitPage
    .getByTestId("audit-export-limit-alert")
    .innerText();
  assert.match(limitAlert, /10,000|超限|缩小/);
  await screenshot(limitPage, "org-audit-limit-422-1440");
  await limitContext.close();
  markPass(
    "browser: 10,001+ org audit export renders the explicit 422 AUDIT_EXPORT_LIMIT_EXCEEDED banner",
  );

  // Responsive + axe across all pages.
  const axePages = [
    ["org-audit", "org/audit-logs"],
    ["project-audit", `projects/${projectId}/audit-logs`],
    ["org-dlq", "org/outbox-dlq"],
    ["org-notifications", "org/notifications"],
    ["project-notifications", `projects/${projectId}/notifications`],
  ];
  for (const [name, route] of axePages) {
    for (const [vpName, width, height] of [
      ["1440", 1440, 900],
      ["390", 390, 844],
    ]) {
      currentScene = `${name}-${vpName}`;
      await page.setViewportSize({ width, height });
      await gotoHash(page, route);
      if (name.includes("notifications")) {
        await page
          .getByText("投递记录", { exact: true })
          .waitFor({ timeout: 30000 });
        await page
          .locator('[role="checkbox"]')
          .first()
          .waitFor({ timeout: 30000 });
        await wait(500);
      } else if (name === "org-dlq") {
        await page.getByTestId("outbox-dlq-page").waitFor({ timeout: 30000 });
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-testid^="outbox-replay-btn-"]')
              .length > 0,
          undefined,
          { timeout: 30000 },
        );
      } else {
        await page.getByTestId("audit-logs-page").waitFor({ timeout: 30000 });
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-testid^="audit-detail-btn-"]')
              .length > 0,
          undefined,
          { timeout: 30000 },
        );
      }
      await wait(250);
      const overflow = await measureHorizontalOverflow(page);
      assert.ok(
        overflow.documentOverflowPx <= 1,
        `${name} ${vpName} horizontal overflow: ${JSON.stringify(overflow)}`,
      );
      const axe = await assertAxeZero(page, `${name} ${vpName}`, {
        AxeBuilder,
      });
      report.axe.push({ label: `${name} ${vpName}`, ...axe });
      await screenshot(page, `${name}-${vpName}`);
      markPass(
        `browser responsive/axe: ${name} ${width}x${height} — overflow 0 and axe critical/serious = 0 (all levels: ${axe.all})`,
      );
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await context.close();
  await browser.close();

  assert.deepEqual(
    pageErrors,
    [],
    `browser pageerror: ${pageErrors.join("; ")}`,
  );
  assert.deepEqual(
    consoleErrors,
    [],
    `unexpected browser console errors: ${consoleErrors.join("; ")}`,
  );
  report.pageerrors = pageErrors;
  report.consoleErrors = consoleErrors;
  report.details.browser = {
    pageErrors: pageErrors.length,
    unexpectedConsoleErrors: consoleErrors.length,
    axeSamples: report.axe.length,
  };
  markPass(
    "browser: zero pageerror across all admin/viewer/limit contexts and 1440/390 axe critical/serious = 0 on every page",
  );

  // Discard must prevent Worker claims even after attempts are manually reset.
  query(
    `UPDATE outbox_events SET attempts=0, available_at=clock_timestamp()-interval '1 minute'
     WHERE id='p8dlq_ui_discard'`,
  );
  await wait(2200);
  assert.equal(
    query(
      `SELECT (processed_at IS NULL)::text||'|'||attempts||'|'||replay_count||'|'||(discarded_at IS NOT NULL)::text
       FROM outbox_events WHERE id='p8dlq_ui_discard'`,
    ),
    "true|0|0|true",
    "discarded DLQ row must never be claimed even when attempts/available_at would make it eligible",
  );
  assert.equal(
    publicationSnapshot(),
    publicationBefore,
    "Active Publication snapshot drifted during browser/API module C operations",
  );
  report.details.moduleC = {
    publicationHash: publicationBefore,
    auditExports: { csvFormulaEscaped: true, json: true, limit422: true },
    dlq: {
      projectionConsumed: true,
      bulkPartial: true,
      discardNotClaimed: true,
    },
    webhook: {
      redeliveries: echoRequests.length,
      signedHeader: true,
      partialSelectionRetained: true,
    },
    browser: report.details.browser,
    axeCriticalSeriousZero: true,
    publicationZeroDrift: true,
  };
  markPass(
    "MODULE C: Active Publication snapshot stayed byte-identical across all API + browser operations, and discarded DLQ event was never claimed by Worker",
  );
}

/* =============================================================== Module D */

async function runModuleD() {
  console.log(
    "\n=== MODULE D: real three-piece backup / wipe / restore drill ===",
  );
  const drPg = await startPostgres(tracker, drPgContainer, {
    image: manifest.image,
  });
  const drStorage = await startRustfsWithBucket(
    tracker,
    drRustfsContainer,
    "p8t040-dr",
  );
  const drMeili = await startMeilisearch(tracker, drMeiliContainer, {
    image:
      "getmeili/meilisearch@sha256:ff546679970126f8822e15d1b6a06bfbff1f2ce2e43f810cfb5258012f92de5c",
  });
  const drDb = "p8t040_dr";
  const drBucket = "p8t040-dr";
  drPg.createDb(drDb);
  drPg.applySQL(drDb, migrationSQL(migrations));
  const drQuery = (sql) => drPg.queryDb(drDb, sql);
  const drApply = (sql) => drPg.applySQL(drDb, sql);
  assert.equal(
    drPg.queryDb(drDb, "SELECT max(version) FROM schema_migrations"),
    "19",
  );
  assert.equal(
    drPg.queryDb(
      drDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "136",
  );
  assert.equal(
    drPg.queryDb(
      drDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "45",
  );

  const drOrg = "org40dr";
  const drOrgB = "org40drb";
  const drProj = "proj40dr";
  const drProjB = "proj40drb";
  const drUsers = {
    admin: "u40dradmin",
    editor: "u40dreditor",
    outsider: "u40drforeign",
  };
  const password = "P8T040-DR-Pass!word";
  const drEmail = (name) => `${name}@p8t040dr.test`;
  const drBootEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: String(drPg.port),
    PGUSER: "postgres",
    PGDATABASE: drDb,
    PGSSLMODE: "disable",
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };
  const drBootstrap = (user, display, org, orgName, mail) =>
    runCommand(
      bins.identity,
      [
        "--user-id",
        user,
        "--organization-id",
        org,
        "--display-name",
        display,
        "--organization-name",
        orgName,
        "--email",
        mail,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: drBootEnv },
    );
  drBootstrap(
    drUsers.admin,
    "P8T040 DR Admin",
    drOrg,
    "P8T040 DR Org",
    drEmail("admin"),
  );
  drBootstrap(
    drUsers.editor,
    "P8T040 DR Editor",
    drOrg,
    "P8T040 DR Org",
    drEmail("editor"),
  );
  drBootstrap(
    drUsers.outsider,
    "P8T040 DR Outsider",
    drOrgB,
    "P8T040 DR Other Org",
    drEmail("outsider"),
  );
  drApply(`
    UPDATE organization_memberships SET role='editor' WHERE user_id='${drUsers.editor}';
    UPDATE users SET must_change_password=false WHERE id LIKE 'u40dr%';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${drProj}','${drOrg}','P8T040 DR Project','zh-CN','drm1'),
      ('${drProjB}','${drOrgB}','P8T040 DR Other Project','en','drm2');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${drProj}','${drUsers.admin}','administrator'),
      ('${drProj}','${drUsers.editor}','editor'),
      ('${drProjB}','${drUsers.outsider}','administrator');
  `);
  const drTokens = {};
  for (const [key, user] of Object.entries(drUsers)) {
    const token = `p8t040-dr-${key}-${randomHex(20)}`;
    drTokens[key] = token;
    drApply(
      `INSERT INTO identity_credentials(token_hash,user_id,expires_at)
       VALUES (${literal(hash(token))}, ${literal(user)}, clock_timestamp() + interval '2 days');`,
    );
  }

  const drOidcSecret = randomHex(32);
  const drCorePort = await freePort();
  const drBase = `http://127.0.0.1:${drCorePort}`;
  const drSharedEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: String(drPg.port),
    PGUSER: "postgres",
    PGDATABASE: drDb,
    PGSSLMODE: "disable",
    ...drStorage.env,
    DOCFABRIC_S3_BUCKET: drBucket,
    DOCFABRIC_MEILISEARCH_URL: drMeili.baseUrl,
    DOCFABRIC_MEILISEARCH_API_KEY: drMeili.masterKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: drOidcSecret,
    DOCFABRIC_RENDERER_PUBLIC_URL: "http://127.0.0.1:64321",
    DOCFABRIC_RENDERER_INTERNAL_URL: "http://127.0.0.1:64321",
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: randomHex(24),
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    DOCFABRIC_LOG_LEVEL: "info",
  };
  const startDrCore = () =>
    startProcess("core-dr", bins.server, [], {
      env: {
        ...drSharedEnv,
        DOCFABRIC_SERVER_ADDR: `127.0.0.1:${drCorePort}`,
        DOCFABRIC_METRICS_ADDR: "",
      },
    });
  const startDrWorker = () =>
    startProcess("worker-dr", bins.worker, [], {
      env: {
        ...drSharedEnv,
        DOCFABRIC_WORKER_ROLES: "projection,publication",
        DOCFABRIC_WORKER_POLL_INTERVAL: "300ms",
        DOCFABRIC_WORKER_SEARCH_COALESCE_WINDOW: "100ms",
        DOCFABRIC_METRICS_ADDR: "",
      },
    });

  let drCoreState = startDrCore();
  let drWorkerState = startDrWorker();
  await waitForHttp(`${drBase}/readyz`, "DR core ready");
  await waitForLog(drWorkerState, /worker started/, "DR worker started");

  let idemSeq = 0;
  const idem = (label = "k") =>
    `p8t040dr-${label}-${String(++idemSeq).padStart(4, "0")}-${randomHex(8)}`;
  async function drCore(token, method, route, body, headers = {}) {
    const merged = { accept: "application/json", ...headers };
    if (token) merged.authorization = `Bearer ${token}`;
    if (body !== undefined) merged["content-type"] = "application/json";
    const response = await fetch(`${drBase}/api/v1${route}`, {
      method,
      headers: merged,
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
      headers: response.headers,
      etag: response.headers.get("etag"),
    };
  }
  async function drOk(token, method, route, body, headers = {}) {
    if (
      ["POST", "PUT", "DELETE"].includes(method) &&
      !headers["idempotency-key"] &&
      !headers["Idempotency-Key"]
    ) {
      headers = { ...headers, "idempotency-key": idem("auto") };
    }
    const result = await drCore(token, method, route, body, headers);
    assert.ok(
      result.status >= 200 && result.status < 300,
      `DR ${method} ${route} -> ${result.status}: ${result.raw.slice(0, 1000)}`,
    );
    return result;
  }

  // Create public + internal spaces/documents through the real API.
  const spacePub = (
    await drOk(drTokens.admin, "POST", `/projects/${drProj}/spaces`, {
      name: "P8T040 DR Public Space",
      slug: "p8t040-dr-public",
      defaultLocale: "zh-CN",
    })
  ).body.spaceId;
  const spaceInt = (
    await drOk(drTokens.admin, "POST", `/projects/${drProj}/spaces`, {
      name: "P8T040 DR Internal Space",
      slug: "p8t040-dr-internal",
      defaultLocale: "zh-CN",
    })
  ).body.spaceId;
  const publicDocId = (
    await drOk(drTokens.admin, "POST", `/spaces/${spacePub}/documents`, {
      locale: "zh-CN",
      title: "P8T040 DR Public Aurora",
      audience: "Public",
      body: kdoc(
        heading("dr_pub_h", 2, "Aurora 公开章节"),
        paragraph("dr_pub_p", "p8t040drpublictoken public searchable body"),
      ),
    })
  ).body.documentId;
  const internalDocId = (
    await drOk(drTokens.admin, "POST", `/spaces/${spaceInt}/documents`, {
      locale: "zh-CN",
      title: "P8T040 DR Internal Borealis",
      audience: "Internal",
      body: kdoc(
        heading("dr_int_h", 2, "Borealis 内部章节"),
        paragraph("dr_int_p", "p8t040drinternaltoken internal secret body"),
      ),
    })
  ).body.documentId;

  const approveDocument = async (documentId, locale = "zh-CN") => {
    const draft = await drOk(
      drTokens.admin,
      "GET",
      `/documents/${documentId}/draft?locale=${encodeURIComponent(locale)}`,
    );
    const frozen = await drOk(
      drTokens.admin,
      "POST",
      `/documents/${documentId}/revisions?locale=${encodeURIComponent(locale)}`,
      {
        expectedWorkingCopyVersion: draft.body.workingCopyVersion,
        expectedApprovedRevision: draft.body.approvedRevision,
      },
    );
    const ed1 = await drOk(
      drTokens.admin,
      "GET",
      `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
    );
    await drOk(
      drTokens.admin,
      "POST",
      `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
      {
        action: "submit",
        revision: frozen.body.revision,
        expectedApprovedRevision: ed1.body.approvedRevision,
      },
      { "if-match": ed1.etag, "idempotency-key": idem("dr-submit") },
    );
    const ed2 = await drOk(
      drTokens.admin,
      "GET",
      `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
    );
    const approved = await drOk(
      drTokens.admin,
      "POST",
      `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
      {
        action: "approve",
        revision: frozen.body.revision,
        expectedApprovedRevision: ed2.body.approvedRevision,
        reason: "P8-T040 DR drill approval",
      },
      { "if-match": ed2.etag, "idempotency-key": idem("dr-approve") },
    );
    assert.ok(approved.status === 200);
  };
  await approveDocument(publicDocId);
  await approveDocument(internalDocId);

  // Asset and Drawing through real APIs (S3 objects + reference rows).
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const assetRes = await drOk(
    drTokens.admin,
    "POST",
    `/projects/${drProj}/assets`,
    {
      name: "P8T040 DR Asset",
      mediaType: "image/png",
      defaultAltText: "DR 架构图",
      content: pngBase64,
    },
  );
  const assetId = assetRes.body.assetId;
  const drawingRes = await drOk(
    drTokens.admin,
    "POST",
    `/projects/${drProj}/drawings`,
    {
      title: "P8T040 DR Drawing",
      schemaJson: JSON.stringify({
        schemaVersion: 1,
        elements: [{ visualId: "dr_n1", text: { value: "DR Gateway" } }],
        edges: [{ edgeId: "dr_e1", labels: [{ text: { value: "HTTPS" } }] }],
      }),
      svgContent:
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 0 200 120"><rect width="200" height="120" fill="#ffffff"/></svg>',
      widthPx: 200,
      heightPx: 120,
    },
  );
  const drawingId = drawingRes.body.drawingId;

  // Active Site + Publication snapshot / build / activation.
  const siteCreate = await drOk(
    drTokens.admin,
    "POST",
    `/projects/${drProj}/sites`,
    {
      name: "P8T040 DR Site",
      template: "help-center",
      ownerUserId: drUsers.admin,
    },
  );
  const drSiteId = siteCreate.body.siteId;
  const siteRead = await drOk(drTokens.admin, "GET", `/sites/${drSiteId}`);
  const siteDraft = {
    ...siteRead.body.draft,
    accessMode: "public",
    enabledLocales: ["zh-CN"],
    defaultLocale: "zh-CN",
    missingLocalePolicy: "hide",
  };
  await drOk(drTokens.admin, "PUT", `/sites/${drSiteId}/draft`, siteDraft, {
    "if-match": siteRead.etag,
    "idempotency-key": idem("dr-site-draft"),
  });
  const sourcesRead = await drOk(
    drTokens.admin,
    "GET",
    `/sites/${drSiteId}/sources`,
  );
  await drOk(
    drTokens.admin,
    "PUT",
    `/sites/${drSiteId}/sources`,
    {
      sources: [
        {
          kind: "space",
          label: "P8T040 DR Public Space",
          spaceId: spacePub,
          rootNodeId: null,
        },
      ],
    },
    {
      "if-match": sourcesRead.etag,
      "idempotency-key": idem("dr-site-sources"),
    },
  );
  const publicationRes = await drOk(
    drTokens.admin,
    "POST",
    `/sites/${drSiteId}/publications`,
    {},
  );
  const drPublicationId = publicationRes.body.publicationId;
  const buildRes = await drOk(
    drTokens.admin,
    "POST",
    `/sites/${drSiteId}/publications/${drPublicationId}/builds`,
    { retryOf: null },
  );
  const drBuildId = buildRes.body.buildId;
  await waitFor(
    `DR publication build ${drBuildId}`,
    async () => {
      const res = await drCore(
        drTokens.admin,
        "GET",
        `/sites/${drSiteId}/builds/${drBuildId}`,
      );
      assert.notEqual(res.status, 404);
      if (res.status >= 400) return false;
      if (res.body.state === "failed") {
        throw new Error(`DR publication build failed: ${res.raw}`);
      }
      return res.body.state === "succeeded" ? res.body : false;
    },
    45000,
    250,
  );
  const comparison = await drOk(
    drTokens.admin,
    "GET",
    `/sites/${drSiteId}/builds/${drBuildId}/activation`,
  );
  const activated = await drOk(
    drTokens.admin,
    "POST",
    `/sites/${drSiteId}/builds/${drBuildId}/activation`,
    { confirmed: true, comparisonToken: comparison.body.comparisonToken },
    { "idempotency-key": idem("dr-activate") },
  );
  assert.equal(activated.status, 201);

  // Seed mermaid_render_cache and unexpired transfer export artifact so all
  // 5 strong-reference object tables are non-empty for the DR drill.
  const mermaidBytes = Buffer.from(pngBase64, "base64");
  const mermaidKey = `p8t040-dr/mermaid-${hash(mermaidBytes).slice(0, 12)}.png`;
  await s3Put(drStorage, mermaidKey, mermaidBytes, "image/png");
  const exportBytes = Buffer.from(
    "P8T040 DR PDF export artifact bytes\n",
    "utf8",
  );
  const exportKey = "p8t040-dr/exports/p8t040-dr-export.pdf";
  await s3Put(drStorage, exportKey, exportBytes, "application/pdf");
  drApply(`
    INSERT INTO mermaid_render_cache
      (project_id,code_sha256,renderer_version,object_key,media_type,byte_size,width_px,height_px,image_sha256,created_by_user_id)
    VALUES ('${drProj}',${literal(hash("p8t040-dr-mermaid-code"))},1,${literal(mermaidKey)},'image/png',
      ${mermaidBytes.length},1,1,${literal(hash(mermaidBytes))},'${drUsers.admin}');
    INSERT INTO document_transfer_jobs
      (id,organization_id,project_id,direction,job_type,status,input_payload,result_payload,
       artifact_storage_key,artifact_media_type,artifact_filename,artifact_size_bytes,artifact_sha256,
       expires_at,progress_current,progress_total,attempts,max_attempts,available_at,created_by_user_id)
    VALUES ('p8t040_dr_export','${drOrg}','${drProj}','export','export_document_pdf','succeeded',
      '{}'::jsonb,'{}'::jsonb,${literal(exportKey)},'application/pdf','p8t040-dr-export.pdf',
      ${exportBytes.length},${literal(hash(exportBytes))},clock_timestamp() + interval '2 days',
      1,1,1,3,clock_timestamp(),'${drUsers.admin}');
  `);

  // Wait for outbox drain and dual-index search convergence before backup.
  await waitFor(
    "DR outbox drained",
    () =>
      drQuery(
        `SELECT count(*) FROM outbox_events WHERE project_id='${drProj}' AND processed_at IS NULL`,
      ) === "0",
    30000,
    250,
  );
  const meiliFetch = async (method, pathname, body) => {
    const headers = { authorization: `Bearer ${drMeili.masterKey}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${drMeili.baseUrl}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let decoded = null;
    try {
      decoded = text ? JSON.parse(text) : null;
    } catch {
      decoded = text;
    }
    return { status: res.status, body: decoded, text };
  };
  const waitMeiliTask = async (taskUid) => {
    await waitFor(
      `Meilisearch task ${taskUid}`,
      async () => {
        const task = await meiliFetch("GET", `/tasks/${taskUid}`);
        if (task.status !== 200) return false;
        if (task.body.status === "failed") {
          throw new Error(`Meilisearch task failed: ${task.text}`);
        }
        return task.body.status === "succeeded" ? task.body : false;
      },
      30000,
      150,
    );
  };
  const adminSearch = (q, token = drTokens.admin) =>
    drCore(
      token,
      "GET",
      `/projects/${drProj}/search?q=${encodeURIComponent(q)}&limit=20`,
    );
  const readerSearch = (siteId, q) =>
    fetch(
      `${drBase}/api/v1/public/sites/${siteId}/search?q=${encodeURIComponent(q)}&limit=20`,
    ).then(async (res) => {
      const raw = await res.text();
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = { raw };
      }
      return { status: res.status, body, raw };
    });
  const adminHitsDoc = (res, docId) =>
    res.status === 200 &&
    Array.isArray(res.body.items) &&
    res.body.items.some(
      (item) => item.kind === "document" && item.documentId === docId,
    );
  await waitFor(
    "DR admin search converges for both documents",
    async () => {
      const pub = await adminSearch("Aurora");
      const internal = await adminSearch("Borealis");
      return adminHitsDoc(pub, publicDocId) &&
        adminHitsDoc(internal, internalDocId)
        ? true
        : false;
    },
    30000,
    250,
  );
  await waitFor(
    "DR reader search converges for public document",
    async () => {
      const pub = await readerSearch(drSiteId, "Aurora");
      const internal = await readerSearch(drSiteId, "Borealis");
      return pub.status === 200 &&
        pub.body.total === 1 &&
        pub.body.items.some((item) => item.documentId === publicDocId) &&
        internal.status === 200 &&
        internal.body.total === 0
        ? true
        : false;
    },
    30000,
    250,
  );

  const objectTableQueries = {
    asset_versions: `SELECT asset_id||'|'||version||'|'||object_key||'|'||byte_size||'|'||sha256 FROM asset_versions ORDER BY asset_id, version`,
    drawing_revisions: `SELECT drawing_id||'|'||version||'|'||schema_object_key||'|'||schema_sha256||'|'||schema_byte_size||'|'||svg_object_key||'|'||svg_sha256||'|'||svg_byte_size||'|'||coalesce(png_object_key,'')||'|'||coalesce(png_sha256,'')||'|'||coalesce(png_byte_size::text,'') FROM drawing_revisions ORDER BY drawing_id, version`,
    publication_build_artifacts: `SELECT build_id||'|'||object_key||'|'||sha256||'|'||byte_size||'|'||media_type FROM publication_build_artifacts ORDER BY build_id`,
    mermaid_render_cache: `SELECT project_id||'|'||code_sha256||'|'||object_key||'|'||image_sha256||'|'||byte_size FROM mermaid_render_cache ORDER BY code_sha256, renderer_version`,
    document_transfer_jobs: `SELECT id||'|'||artifact_storage_key||'|'||artifact_sha256||'|'||artifact_size_bytes||'|'||artifact_media_type FROM document_transfer_jobs WHERE expires_at > clock_timestamp() ORDER BY id`,
  };
  const tableFingerprints = () => {
    const out = {};
    for (const [table, sql] of Object.entries(objectTableQueries)) {
      const rows = drQuery(sql).split("\n").filter(Boolean);
      assert.ok(rows.length > 0, `DR object table ${table} must have rows`);
      out[table] = { rows: rows.length, hash: hash(rows.join("\n")) };
    }
    return out;
  };
  const tableHashesBefore = tableFingerprints();
  const objectHashesBefore = await s3ObjectHashMap(drStorage);
  for (const key of Object.keys(objectHashesBefore)) {
    assert.ok(key.startsWith("p8t040-dr/") || key.length > 0);
  }
  const siteStateSql = `SELECT current_publication_id||'|'||serving_state||'|'||metadata_version FROM sites WHERE id='${drSiteId}'`;
  const siteStateBefore = drQuery(siteStateSql);
  assert.match(siteStateBefore, new RegExp(`^${drPublicationId}\\|`));

  // Build host shims so the pure-Bash backup script orchestrates the
  // disposable PG container exactly like an external direct-mode database.
  const shimDir = path.join(temp, "pg-shims");
  fs.mkdirSync(shimDir, { recursive: true });
  for (const [tool, argsPrefix] of [
    ["pg_dump", ""],
    ["pg_restore", ""],
    ["psql", ""],
  ]) {
    const shimPath = path.join(shimDir, tool);
    fs.writeFileSync(
      shimPath,
      `#!/usr/bin/env bash
set -euo pipefail
exec docker exec -i -e PGHOST=127.0.0.1 -e PGPORT=5432 -e PGUSER=postgres -e PGDATABASE="\${PGDATABASE:-postgres}" ${drPg.container} ${tool} "$@"
`,
    );
    fs.chmodSync(shimPath, 0o755);
  }
  const backupDir = path.join(temp, "dr-backup");
  const backupEnv = {
    ...drSharedEnv,
    PATH: `${shimDir}:${binDir}:${basePathEnv}`,
    DOCFABRIC_WORKER_BIN: bins.worker,
    PGHOST: "127.0.0.1",
    PGPORT: String(drPg.port),
    PGUSER: "postgres",
    PGDATABASE: drDb,
    PGSSLMODE: "disable",
  };
  const backupOut = runCommand(
    "bash",
    [
      "deploy/scripts/docfabric-backup.sh",
      "backup",
      "--mode",
      "direct",
      "--out",
      backupDir,
      "--concurrency",
      "2",
    ],
    { cwd: root, env: backupEnv },
  );
  assert.match(backupOut, /Backup completed cleanly/);
  for (const file of [
    "backup-manifest.json",
    "objects-manifest.json",
    "postgres.dump",
  ]) {
    assert.ok(
      fs.existsSync(path.join(backupDir, file)),
      `backup is missing ${file}`,
    );
  }
  const backupManifest = JSON.parse(
    fs.readFileSync(path.join(backupDir, "backup-manifest.json"), "utf8"),
  );
  const objectsManifest = JSON.parse(
    fs.readFileSync(path.join(backupDir, "objects-manifest.json"), "utf8"),
  );
  assert.equal(backupManifest.postgres.latestMigrationVersion, 19);
  assert.ok(backupManifest.postgres.migrationCount === 19);
  assert.ok(objectsManifest.objectCount >= 4);
  const manifestText =
    fs.readFileSync(path.join(backupDir, "backup-manifest.json"), "utf8") +
    fs.readFileSync(path.join(backupDir, "objects-manifest.json"), "utf8");
  for (const secretValue of [
    drStorage.accessKey,
    drStorage.secretKey,
    drMeili.masterKey,
    drOidcSecret,
    backupEnv.DOCFABRIC_RENDERER_SECRET,
  ]) {
    assert.ok(
      !manifestText.includes(secretValue),
      "backup manifests must never contain credentials or secrets",
    );
  }
  const verifyOut = runCommand(
    "bash",
    [
      "deploy/scripts/docfabric-backup.sh",
      "verify",
      "--mode",
      "direct",
      "--dir",
      backupDir,
      "--online-db",
    ],
    { cwd: root, env: backupEnv },
  );
  assert.match(verifyOut, /Verification passed/);
  const verifyJsonRun = runMaybe(
    bins.worker,
    ["backup-verify", "--dir", backupDir, "--online-db", "--json"],
    { cwd: root, env: backupEnv },
  );
  assert.equal(
    verifyJsonRun.status,
    0,
    `backup-verify --json failed: ${verifyJsonRun.stdout}\n${verifyJsonRun.stderr}`,
  );
  const verifyJson = JSON.parse(verifyJsonRun.stdout);
  assert.equal(verifyJson.ok, true);
  assert.equal(verifyJson.onlineDbChecked, true);
  assert.equal(verifyJson.schemaVerified, true);
  assert.equal(verifyJson.tables.length, 5);
  for (const table of verifyJson.tables) {
    assert.ok(
      table.references > 0,
      `table ${table.table} must have references`,
    );
    assert.equal(
      table.verified,
      table.references,
      `table ${table.table} verification`,
    );
  }
  markPass(
    "MODULE D backup: docfabric-backup.sh backup produced zero-secret manifests; verify --online-db and backup-verify JSON proved 100% coverage of all 5 object tables",
  );

  // Refusal without --confirm-destructive.
  const noConfirm = runMaybe(
    "bash",
    [
      "deploy/scripts/docfabric-backup.sh",
      "restore",
      "--mode",
      "direct",
      "--dir",
      backupDir,
    ],
    { cwd: root, env: backupEnv },
  );
  assert.equal(noConfirm.status, 2, "restore without confirmation must exit 2");
  assert.match(
    `${noConfirm.stdout}\n${noConfirm.stderr}`,
    /confirm-destructive/,
  );

  // Stop DR application processes, then wipe PG, RustFS bucket and Meili indexes.
  await tracker.stopProcess(drWorkerState);
  await tracker.stopProcess(drCoreState);
  await wait(300);
  drPg.queryDb("postgres", `DROP DATABASE IF EXISTS ${drDb} WITH (FORCE)`);
  drPg.createDb(drDb);
  assert.equal(
    drPg.queryDb(
      drDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "0",
    "PG database must be completely empty after wipe",
  );
  const deletedKeys = await s3WipeBucket(drStorage);
  assert.ok(deletedKeys.length > 0, "RustFS wipe must delete objects");
  assert.deepEqual(
    await s3ListAll(drStorage),
    [],
    "RustFS bucket must be empty/absent",
  );
  const delBucket = await s3Request(drStorage, "DELETE", "");
  assert.ok(
    (delBucket.status >= 200 && delBucket.status < 300) ||
      delBucket.status === 404,
  );
  const listIndexes = await meiliFetch("GET", "/indexes?limit=100");
  assert.equal(listIndexes.status, 200);
  for (const index of listIndexes.body.results ?? []) {
    const del = await meiliFetch(
      "DELETE",
      `/indexes/${encodeURIComponent(index.uid)}`,
    );
    if (del.status === 200 || del.status === 202) {
      await waitMeiliTask(del.body.taskUid);
    }
  }
  await waitFor(
    "Meilisearch indexes wiped",
    async () => {
      const res = await meiliFetch("GET", "/indexes?limit=100");
      return res.status === 200 && (res.body.results ?? []).length === 0
        ? true
        : false;
    },
    20000,
    150,
  );
  markPass(
    "MODULE D wipe: PostgreSQL database, RustFS bucket/objects and Meilisearch indexes were completely destroyed before restore",
  );

  // Restore destructively through the real script.
  const restoreOut = runCommand(
    "bash",
    [
      "deploy/scripts/docfabric-backup.sh",
      "restore",
      "--mode",
      "direct",
      "--dir",
      backupDir,
      "--confirm-destructive",
    ],
    { cwd: root, env: backupEnv },
  );
  assert.match(restoreOut, /Restore complete/);
  assert.equal(
    drQuery("SELECT max(version) FROM schema_migrations"),
    "19",
    "restored schema version",
  );
  assert.equal(
    drQuery("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "136",
    "restored table count",
  );
  const tableHashesAfter = tableFingerprints();
  assert.deepEqual(
    tableHashesAfter,
    tableHashesBefore,
    "all 5 object table fingerprints must match before/after restore",
  );
  const objectHashesAfter = await s3ObjectHashMap(drStorage);
  assert.deepEqual(
    objectHashesAfter,
    objectHashesBefore,
    "all RustFS object bytes must match before/after restore",
  );
  const siteStateAfter = drQuery(siteStateSql);
  assert.equal(
    siteStateAfter,
    siteStateBefore,
    "active site state must match after restore",
  );
  const verifyAfterRun = runMaybe(
    bins.worker,
    ["backup-verify", "--dir", backupDir, "--online-db", "--json"],
    { cwd: root, env: backupEnv },
  );
  assert.equal(
    verifyAfterRun.status,
    0,
    `post-restore backup-verify failed: ${verifyAfterRun.stdout}\n${verifyAfterRun.stderr}`,
  );
  const verifyAfter = JSON.parse(verifyAfterRun.stdout);
  assert.equal(verifyAfter.ok, true);
  assert.equal(verifyAfter.tables.length, 5);
  for (const table of verifyAfter.tables) {
    assert.equal(table.verified, table.references);
  }
  markPass(
    "MODULE D restore: confirm-destructive restore rebuilt PG (19 migrations / 136 tables), restored identical 5-table hashes and RustFS object bytes, and passed online 5-table verification",
  );

  // Restart real Core against restored truth and verify dual-index accuracy/isolation.
  drCoreState = startDrCore();
  await waitForHttp(`${drBase}/readyz`, "post-restore DR core ready");
  const adminPubAfter = await adminSearch("Aurora");
  const adminIntAfter = await adminSearch("Borealis");
  assert.equal(adminPubAfter.status, 200);
  assert.equal(adminIntAfter.status, 200);
  assert.ok(
    adminHitsDoc(adminPubAfter, publicDocId),
    "admin search public doc after restore",
  );
  assert.ok(
    adminHitsDoc(adminIntAfter, internalDocId),
    "admin search internal doc after restore",
  );
  const permDenied = await adminSearch("Aurora", drTokens.outsider);
  assert.ok(
    [403, 404].includes(permDenied.status),
    `outsider admin search must be denied, got ${permDenied.status}`,
  );
  const readerPubAfter = await readerSearch(drSiteId, "Aurora");
  const readerIntAfter = await readerSearch(drSiteId, "Borealis");
  assert.equal(readerPubAfter.status, 200);
  assert.equal(readerPubAfter.body.total, 1);
  assert.equal(readerPubAfter.body.items[0].documentId, publicDocId);
  assert.equal(readerPubAfter.body.items[0].audience, "Public");
  assert.equal(readerPubAfter.body.items[0].title, "P8T040 DR Public Aurora");
  assert.equal(readerIntAfter.status, 200);
  assert.equal(readerIntAfter.body.total, 0);

  const adminDocs = await meiliFetch(
    "GET",
    "/indexes/docfabric_admin_v1/documents?limit=100",
  );
  assert.equal(adminDocs.status, 200);
  const adminDocIds = new Set(
    (adminDocs.body.results ?? []).map((doc) => doc.documentId),
  );
  assert.ok(adminDocIds.has(publicDocId));
  assert.ok(adminDocIds.has(internalDocId));
  const readerDocs = await meiliFetch(
    "GET",
    "/indexes/docfabric_reader_v1/documents?limit=100",
  );
  assert.equal(readerDocs.status, 200);
  const readerDocIds = new Set(
    (readerDocs.body.results ?? []).map((doc) => doc.documentId),
  );
  assert.ok(readerDocIds.has(publicDocId));
  assert.ok(
    !readerDocIds.has(internalDocId),
    "reader index must not contain internal doc",
  );
  const readerRaw = JSON.stringify(readerDocs.body.results ?? []);
  assert.ok(!readerRaw.includes("p8t040drinternaltoken"));
  assert.ok(
    (readerDocs.body.results ?? []).every((doc) => doc.projection === "reader"),
    "reader index documents must be reader projection only",
  );
  markPass(
    "MODULE D search: restored admin search (permission-checked) finds both documents while anonymous reader search returns only the public document; admin/reader indexes are physically isolated and accurate",
  );

  report.details.moduleD = {
    migrations: 19,
    tables: 136,
    backup: {
      objectCount: objectsManifest.objectCount,
      verifyTables: verifyAfter.tables.map((t) => ({
        table: t.table,
        references: t.references,
        verified: t.verified,
      })),
      zeroSecrets: true,
    },
    wipe: {
      pgTables: 0,
      rustfsKeysDeleted: deletedKeys.length,
      meiliIndexes: 0,
    },
    restore: {
      objectTableHashes: tableHashesAfter,
      objectCount: Object.keys(objectHashesAfter).length,
      fiveTableHashesIdentical: true,
      objectBytesIdentical: true,
    },
    search: {
      adminDocuments: [...adminDocIds].sort(),
      readerDocuments: [...readerDocIds].sort(),
      readerIsolated: true,
      publicQuery: "Aurora",
      internalQuery: "Borealis",
    },
  };
}

/* =============================================================== main setup */

async function main() {
  console.log(
    `P8-T040 E2E: cwd=${root}; modules=${[...onlyModules].join(",")}; temp=${temp}`,
  );
  buildArtifacts();

  pg = await startPostgres(tracker, pgContainer, {
    image: manifest.image,
  });
  storage = await startRustfsWithBucket(
    tracker,
    rustfsContainer,
    "p8t040-main",
  );
  meili = await startMeilisearch(tracker, meiliContainer, {
    image:
      "getmeili/meilisearch@sha256:ff546679970126f8822e15d1b6a06bfbff1f2ce2e43f810cfb5258012f92de5c",
  });
  assert.equal(
    pg.queryDb("postgres", "SHOW server_version").startsWith("17.2"),
    true,
    "PostgreSQL 17.2 stack",
  );
  const meiliVersion = await (
    await fetch(`${meili.baseUrl}/version`, {
      headers: { authorization: `Bearer ${meili.masterKey}` },
    })
  ).json();
  assert.equal(meiliVersion.pkgVersion, "1.55.0");

  if (runModule("A")) {
    await runModuleA();
  } else {
    // Ensure dependencies exist for later modules when only B/C/D is selected.
    if (!runModule("A")) {
      pg.createDb("p8t040_upgrade");
      pg.applySQL("p8t040_upgrade", migrationSQL(migrations));
    }
  }

  if (runModule("B") || runModule("C")) {
    const mainDb = "p8t040_main";
    pg.createDb(mainDb);
    pg.applySQL(mainDb, migrationSQL(migrations));
    const query = (sql) => pg.queryDb(mainDb, sql);
    const apply = (sql) => pg.applySQL(mainDb, sql);
    assert.equal(query("SELECT max(version) FROM schema_migrations"), "19");
    assert.equal(
      query("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
      "136",
    );
    assert.equal(
      query(
        "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
      ),
      "45",
    );

    // Bootstrap identities + project used by Module B/C.
    const orgId = "org40";
    const projectId = "proj40";
    const users = {
      admin: "u40admin",
      projadmin: "u40projadmin",
      editor: "u40editor",
      viewer: "u40viewer",
      foreign: "u40foreign",
      limitadmin: "u40limitadmin",
      csv: "u40csv",
      plus: "u40plus",
      minus: "u40minus",
      at: "u40at",
    };
    const password = "P8T040-Pass!word";
    const email = (name) => `${name}@p8t040.test`;
    const bootEnv = {
      PGHOST: "127.0.0.1",
      PGPORT: String(pg.port),
      PGUSER: "postgres",
      PGDATABASE: mainDb,
      PGSSLMODE: "disable",
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
    };
    const bootstrap = (user, display, org, orgName, mail) =>
      runCommand(
        bins.identity,
        [
          "--user-id",
          user,
          "--organization-id",
          org,
          "--display-name",
          display,
          "--organization-name",
          orgName,
          "--email",
          mail,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: bootEnv },
      );
    for (const [key, user, display] of [
      ["admin", users.admin, "P8T040 Admin"],
      ["projadmin", users.projadmin, "P8T040 Project Admin"],
      ["editor", users.editor, "P8T040 Editor"],
      ["viewer", users.viewer, "P8T040 Viewer"],
    ]) {
      bootstrap(user, display, orgId, "P8T040 Org", email(key));
    }
    bootstrap(
      users.foreign,
      "P8T040 Foreign",
      "org40b",
      "P8T040 Foreign Org",
      email("foreign"),
    );
    bootstrap(
      users.limitadmin,
      "P8T040 Limit Admin",
      "org40limit",
      "P8T040 Limit Org",
      email("limitadmin"),
    );

    apply(`
      UPDATE organization_memberships SET role='viewer' WHERE user_id='${users.projadmin}';
      UPDATE organization_memberships SET role='editor' WHERE user_id='${users.editor}';
      UPDATE organization_memberships SET role='viewer' WHERE user_id='${users.viewer}';
      UPDATE users SET must_change_password=false WHERE id LIKE 'u40%';
      INSERT INTO users(id,display_name) VALUES
        ('${users.csv}','=SUM(1,2)'),
        ('${users.plus}','+cmd|calc'),
        ('${users.minus}','-1+1'),
        ('${users.at}','@SUM(A1:A2)');
      INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
        ('${projectId}','${orgId}','P8T040 Main Project','zh-CN','pm40'),
        ('proj40arch','${orgId}','P8T040 Archived Project','zh-CN','arch40'),
        ('proj40b','org40b','P8T040 Foreign Project','en','pm40b'),
        ('proj40limit','org40limit','P8T040 Limit Project','en','pm40l');
      UPDATE projects SET lifecycle='archived' WHERE id='proj40arch';
      INSERT INTO project_memberships(project_id,user_id,role) VALUES
        ('${projectId}','${users.admin}','administrator'),
        ('${projectId}','${users.projadmin}','administrator'),
        ('${projectId}','${users.editor}','editor'),
        ('${projectId}','${users.viewer}','viewer'),
        ('proj40arch','${users.admin}','administrator'),
        ('proj40arch','${users.projadmin}','administrator'),
        ('proj40b','${users.foreign}','administrator'),
        ('proj40limit','${users.limitadmin}','administrator');
    `);
    const tokens = {};
    for (const [key, user] of Object.entries(users)) {
      const token = `p8t040-${key}-${randomHex(20)}`;
      tokens[key] = token;
      apply(
        `INSERT INTO identity_credentials(token_hash,user_id,expires_at)
         VALUES (${literal(hash(token))}, ${literal(user)}, clock_timestamp() + interval '2 days');`,
      );
    }

    if (runModule("B")) {
      await runModuleB({
        mainDb,
        query,
        apply,
        orgId,
        projectId,
        users,
        tokens,
      });
    }
    if (runModule("C")) {
      await runModuleC({
        mainDb,
        query,
        apply,
        orgId,
        projectId,
        users,
        tokens,
        password,
        email,
      });
    }
  }
  if (runModule("D")) {
    await runModuleD();
  }

  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(
    `P8-T040 E2E COMPLETE: ${report.passes.length} passes, ${report.unverified.length} unverified, report=${reportPath}`,
  );
}

try {
  await main();
} catch (error) {
  console.error("P8-T040 E2E FAILED:", error);
  report.error = String(error?.stack || error);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  for (const state of runtime.mainCtx
    ? [
        runtime.mainCtx.rendererState,
        runtime.mainCtx.workerState,
        runtime.mainCtx.coreState,
      ]
    : []) {
    if (state?.log) {
      console.error(`\n--- ${state.label} tail ---\n${state.log.slice(-5000)}`);
    }
  }
  process.exitCode = 1;
} finally {
  await tracker.dispose({ keepContainers: process.env.P8T040_KEEP === "1" });
}
