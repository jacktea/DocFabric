// P8-T028 isolated acceptance suite covering the T023/T026 residual measurements
// and `?demo=fixture` Playwright console sweep. Never touches `:5173`, `:8080`,
// or any `docfabric-dev-*` container: every DB, S3/RustFS, HTTP server, proxy,
// worker, and static console port is ephemeral/disposable and torn down cleanly.
import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import {
  createResourceTracker,
  freePort,
  repoRoot,
  runCommand,
  startPostgres,
  startRustfsWithBucket,
  wait,
  waitFor,
} from "./acceptance-harness.mjs";

const goPath = `${path.join(os.homedir(), "sdk/go1.25.5/bin")}:${process.env.PATH ?? ""}`;
const goEnv = { PATH: goPath, GOTOOLCHAIN: "local" };

/**
 * @param {string} pkg
 * @param {string} outPath
 */
function buildGoBinary(pkg, outPath) {
  runCommand("go", ["build", "-o", outPath, pkg], {
    cwd: path.join(repoRoot, "backend"),
    env: goEnv,
  });
}

/** @param {number | undefined} pid */
function readProcessRssKB(pid) {
  try {
    const out = execSync(`ps -o rss= -p ${Number(pid)}`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const kb = Number.parseInt(out, 10);
    return Number.isFinite(kb) && kb > 0 ? kb : 0;
  } catch {
    return 0;
  }
}

/**
 * @param {string} endpoint
 * @param {string} accessKey
 * @param {string} secretKey
 * @param {string} bucket
 * @param {string} key
 * @param {Buffer} body
 */
async function putS3Object(endpoint, accessKey, secretKey, bucket, key, body) {
  const now = new Date();
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = crypto.createHash("sha256").update(body).digest("hex");
  const canonicalPath =
    "/" +
    [bucket, ...key.split("/")].map((s) => encodeURIComponent(s)).join("/");
  const host = new URL(endpoint).host;
  const contentType = "image/png";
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
  /**
   * @param {import("node:crypto").BinaryLike} k
   * @param {import("node:crypto").BinaryLike} d
   */
  const hmac = (k, d) => crypto.createHmac("sha256", k).update(d).digest();
  const signingKey = hmac(
    hmac(hmac(hmac("AWS4" + secretKey, dateStamp), "us-east-1"), "s3"),
    "aws4_request",
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign)
    .digest("hex");
  const response = await fetch(`${endpoint}${canonicalPath}`, {
    method: "PUT",
    headers: {
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: new Uint8Array(body),
  });
  assert.ok(
    response.status >= 200 && response.status < 300,
    `S3 PUT ${key} -> ${response.status} ${await response.text()}`,
  );
  return payloadHash;
}

/**
 * HTTP proxy in front of RustFS that injects deterministic HTTP 503 SlowDown
 * faults on targeted asset GETs and build ZIP PUTs so `docfabric-worker`'s
 * outbox retry/backoff pipeline is exercised end-to-end against real S3.
 * @param {string} targetEndpoint
 */
async function startS3503Proxy(targetEndpoint) {
  const target = new URL(targetEndpoint);
  let assetGet503Remaining = 1;
  let zipPut503Remaining = 1;
  let injected503Count = 0;

  const server = http.createServer((req, res) => {
    const urlPath = req.url ?? "/";
    if (
      req.method === "GET" &&
      urlPath.includes("/assets/p8t028_a_00/v1.png") &&
      assetGet503Remaining > 0
    ) {
      assetGet503Remaining -= 1;
      injected503Count += 1;
      req.resume();
      res.writeHead(503, { "content-type": "application/xml" });
      res.end(
        "<Error><Code>SlowDown</Code><Message>Injected transient 503 on asset GET</Message></Error>",
      );
      return;
    }
    if (
      req.method === "PUT" &&
      urlPath.includes("publication-builds/") &&
      zipPut503Remaining > 0
    ) {
      zipPut503Remaining -= 1;
      injected503Count += 1;
      req.resume();
      res.writeHead(503, { "content-type": "application/xml" });
      res.end(
        "<Error><Code>ServiceUnavailable</Code><Message>Injected transient 503 on ZIP PUT</Message></Error>",
      );
      return;
    }

    const proxyReq = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: urlPath,
        method: req.method,
        headers: req.headers,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );
    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502);
        res.end(String(err));
      }
    });
    req.pipe(proxyReq);
  });

  await /** @type {Promise<void>} */ (
    new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  );
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    stats: () => ({
      injected503Count,
      assetGet503Remaining,
      zipPut503Remaining,
    }),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

/**
 * Start a tiny static server serving apps/admin-web/dist on 127.0.0.1:0.
 * @param {string} distDir
 */
async function startStaticAdminServer(distDir) {
  /** @type {Record<string, string>} */
  const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
  };
  const server = http.createServer((req, res) => {
    const cleanPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
    const rel =
      cleanPath === "/" ? "index.html" : cleanPath.replace(/^\/+/, "");
    let full = path.resolve(distDir, rel);
    if (
      !full.startsWith(distDir) ||
      !fs.existsSync(full) ||
      fs.statSync(full).isDirectory()
    ) {
      full = path.join(distDir, "index.html");
    }
    const ext = path.extname(full);
    res.writeHead(200, {
      "content-type": mimeTypes[ext] ?? "application/octet-stream",
    });
    fs.createReadStream(full).pipe(res);
  });
  await /** @type {Promise<void>} */ (
    new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  );
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

async function run() {
  const tracker = createResourceTracker();
  const suffix = `${process.pid}-${Date.now()}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-t028-"));
  const results = {};

  try {
    // 1. Build worker, server, and upload seeder using Go 1.25.5 toolchain.
    const workerBin = path.join(tmpDir, "docfabric-worker");
    const serverBin = path.join(tmpDir, "docfabric-server");
    buildGoBinary("./cmd/worker", workerBin);
    buildGoBinary("./cmd/server", serverBin);

    // Ensure admin-web dist exists for `?demo=fixture` acceptance.
    runCommand("pnpm", ["--filter", "@docfabric/admin-web", "build"], {
      cwd: repoRoot,
    });

    // 2. Start disposable PostgreSQL 17.2 + disposable RustFS + S3 503 proxy.
    const pgDb = "docfabric_t028";
    const pg = await startPostgres(tracker, `docfabric-p8-t028-pg-${suffix}`);
    pg.createDb(pgDb);
    pg.applySQL(pgDb, migrationSQL(loadMigrations()));
    /** @param {string} sql */
    const psql = (sql) => pg.queryDb(pgDb, sql);
    /** @param {string} sql */
    const applySql = (sql) => pg.applySQL(pgDb, sql);
    const rustfs = await startRustfsWithBucket(
      tracker,
      `docfabric-p8-t028-s3-${suffix}`,
      "t028-bucket",
    );
    const s3Proxy = await startS3503Proxy(rustfs.endpoint);

    const dbEnv = {
      ...goEnv,
      PGHOST: "127.0.0.1",
      PGPORT: String(pg.port),
      PGUSER: "postgres",
      PGDATABASE: pgDb,
      PGSSLMODE: "disable",
    };

    // 3. Measure 50MB+ site build + S3 503 backoff retry via real docfabric-worker binary.
    // Generate 14 x 4 MiB incompressible asset payloads (= 56 MiB > 50 MB).
    const assetCount = 14;
    const chunkBytes = 4 * 1024 * 1024;
    const seededAssets = [];
    for (let i = 0; i < assetCount; i += 1) {
      const buf = crypto.randomBytes(chunkBytes);
      const aid = `p8t028_a_${String(i).padStart(2, "0")}`;
      const p = `assets/${aid}/v1.png`;
      const sha = await putS3Object(
        rustfs.endpoint,
        rustfs.accessKey,
        rustfs.secretKey,
        "t028-bucket",
        p,
        buf,
      );
      seededAssets.push({
        ID: aid,
        Path: p,
        Key: p,
        Sha: sha,
        Size: chunkBytes,
      });
    }
    assert.equal(seededAssets.length, assetCount);

    const manifestObj = {
      schema: "publication",
      version: 3,
      publicationId: "p8t028_pub_50m",
      site: {
        siteId: "p8t028_site_50m",
        projectId: "p8t028_proj_50m",
        name: "50MB Build Acceptance",
        access: { mode: "public" },
      },
      theme: {
        name: "Default",
        tokens: {
          primaryColor: "#1A5E48",
          backgroundColor: "#FFFFFF",
          textColor: "#111827",
          fontFamily: "system-sans",
        },
      },
      locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
      navigation: [{ targetLocale: "en", items: [] }],
      documents: [
        {
          documentId: "p8t028_doc_1",
          spaceId: "p8t028_sp_1",
          revision: 1,
          locale: { target: "en", actual: "en", fallback: false },
          audience: "Public",
          title: "Heavy Media Page",
          route: "/en/heavy",
          body: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                id: "blk_p1",
                type: "paragraph",
                content: [{ type: "text", text: "50MB+ archive test" }],
              },
            ],
          },
          bindings: {
            assets: [],
            snippets: [],
            documents: [],
            apis: [],
            drawings: [],
          },
        },
      ],
      snippets: [],
      faqs: [],
      apis: [],
      assets: seededAssets.map((a) => ({
        assetId: a.ID,
        version: 1,
        resource: { path: a.Path, sha256: a.Sha, mediaType: "image/png" },
      })),
      drawings: [],
      resolution: { hidden: [], archivedSpaces: [] },
      excerpts: [],
    };
    const manifestJson = JSON.stringify(manifestObj).replaceAll("'", "''");
    const assetSql = seededAssets
      .map(
        (a) =>
          `INSERT INTO assets(id,project_id,name,default_alt_text,metadata_version) VALUES ('${a.ID}','p8t028_proj_50m','${a.ID}.png','alt','amv1');
INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES ('${a.ID}',1,'${a.Key}','image/png',${a.Size},'${a.Sha}');`,
      )
      .join("\n");
    applySql(`
INSERT INTO organizations(id,name) VALUES ('p8t028_org_50m','T028 Org');
INSERT INTO users(id,display_name,status) VALUES ('p8t028_usr_50m','T028 Admin','active');
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ('p8t028_org_50m','p8t028_usr_50m','administrator');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ('p8t028_proj_50m','p8t028_org_50m','T028 Proj','en','pmv1');
INSERT INTO project_memberships(project_id,user_id,role) VALUES ('p8t028_proj_50m','p8t028_usr_50m','administrator');
INSERT INTO spaces(id,project_id,name) VALUES ('p8t028_sp_1','p8t028_proj_50m','Main');
INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES ('p8t028_doc_1','p8t028_proj_50m','p8t028_sp_1','dmv1');
INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,draft,metadata_version)
  VALUES ('p8t028_site_50m','p8t028_proj_50m','p8t028_org_50m','p8t028_usr_50m','t028-heavy','{"name":"Heavy"}'::jsonb,'smv1');
INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
  VALUES ('p8t028_pub_50m','p8t028_site_50m','p8t028_proj_50m','${manifestJson}'::jsonb,'{}'::jsonb,'{}'::jsonb,'p8t028_usr_50m','pubmv1');
${assetSql}
DELETE FROM asset_preview_jobs WHERE asset_id LIKE 'p8t028_a_%';
BEGIN;
SELECT set_config('docfabric.actor_id','p8t028_usr_50m',true),
       set_config('docfabric.operation','publication-build-create',true),
       set_config('docfabric.mutation_id','p8t028_mut_50m',true);
INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,build_no,history)
  VALUES ('p8t028_bld_50m','p8t028_pub_50m','p8t028_site_50m','p8t028_proj_50m','p8t028_usr_50m','bmv50m','queued',1,
    jsonb_build_array(jsonb_build_object('state','queued','at',clock_timestamp())));
COMMIT;
`);

    const worker = spawn(workerBin, [], {
      env: {
        ...dbEnv,
        AWS_ACCESS_KEY_ID: rustfs.accessKey,
        AWS_SECRET_ACCESS_KEY: rustfs.secretKey,
        AWS_ENDPOINT_URL_S3: s3Proxy.endpoint,
        DOCFABRIC_S3_BUCKET: "t028-bucket",
        DOCFABRIC_MEILISEARCH_URL: "http://127.0.0.1:1",
        DOCFABRIC_MEILISEARCH_API_KEY: "unused",
        WORKER_RETRY_BACKOFF: "200ms",
        WORKER_MAX_ATTEMPTS: "5",
        WORKER_POLL_INTERVAL: "50ms",
        WORKER_CONCURRENCY: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let workerLogs = "";
    worker.stdout.on("data", (d) => (workerLogs += String(d)));
    worker.stderr.on("data", (d) => (workerLogs += String(d)));

    let baselineRssKB = 0;
    let peakRssKB = 0;
    const sampler = setInterval(() => {
      const kb = readProcessRssKB(worker.pid);
      if (kb > 0) {
        if (baselineRssKB === 0 && workerLogs.includes("worker started")) {
          baselineRssKB = kb;
        }
        if (kb > peakRssKB) peakRssKB = kb;
      }
    }, 40);

    try {
      const terminalRow = await waitFor(
        "50MB+ build terminal state",
        () => {
          const row = psql(
            "SELECT state || '|' || coalesce(error,'') FROM publication_builds WHERE id='p8t028_bld_50m';",
          );
          const [st] = row.split("|");
          return st === "succeeded" || st === "failed" ? row : "";
        },
        60_000,
        150,
      );
      const [terminalState, terminalErr] = terminalRow.split("|");
      assert.equal(
        terminalState,
        "succeeded",
        `50MB+ build failed (${terminalErr}), logs:\n${workerLogs}`,
      );
    } finally {
      clearInterval(sampler);
      worker.kill("SIGTERM");
      await wait(300);
      if (worker.exitCode === null) worker.kill("SIGKILL");
      await s3Proxy.close();
    }

    const [buildState, artifactBytesStr] = psql(
      "SELECT b.state || '|' || coalesce(a.byte_size,0)::text FROM publication_builds b LEFT JOIN publication_build_artifacts a ON a.build_id=b.id WHERE b.id='p8t028_bld_50m';",
    ).split("|");
    const outboxAttempts = Number.parseInt(
      psql(
        "SELECT attempts::text FROM outbox_events WHERE aggregate_id='p8t028_bld_50m' LIMIT 1;",
      ),
      10,
    );
    const artifactBytes = Number.parseInt(artifactBytesStr, 10);
    assert.equal(buildState, "succeeded");
    assert.ok(
      artifactBytes >= 50 * 1024 * 1024,
      `expected artifact >= 50MB, got ${artifactBytes}`,
    );
    assert.ok(
      outboxAttempts >= 1,
      `expected >=1 outbox retry after injected S3 503s (plus inline storage GET retry), got attempts=${outboxAttempts}\nlogs=${workerLogs}`,
    );
    assert.equal(s3Proxy.stats().injected503Count, 2);
    const peakRssMB = Number((peakRssKB / 1024).toFixed(2));
    results.build50MB = {
      artifactBytes,
      artifactMB: Number((artifactBytes / (1024 * 1024)).toFixed(2)),
      baselineRssMB: Number((baselineRssKB / 1024).toFixed(2)),
      peakRssMB,
      injected503Count: s3Proxy.stats().injected503Count,
      outboxAttempts,
    };
    console.log(
      "PASS Check 1 (50MB+ Build & S3 503 Retry):",
      results.build50MB,
    );

    // 4. Analytics retention linearity & history table cap via real Go test against PG.
    const analyticsRun = runCommand(
      "go",
      [
        "test",
        "-count=1",
        "-v",
        "./internal/worker",
        "-run",
        "TestP8T028AnalyticsLinearityAndHistoryCap",
      ],
      {
        cwd: path.join(repoRoot, "backend"),
        env: {
          ...dbEnv,
          DOCFABRIC_WORKER_DB_TEST: "1",
        },
      },
    );
    const linLine =
      analyticsRun
        .split("\n")
        .find((l) => l.includes("ANALYTICS_LINEARITY:")) ?? "";
    assert.ok(linLine, "expected ANALYTICS_LINEARITY log line");
    results.analyticsLinearityAndCap = linLine.trim();
    console.log(
      "PASS Check 2 (Analytics Linearity & History Cap):",
      linLine.trim(),
    );

    // 5. Real Gateway RAG Rate-Limit Anti-Bypass Stress Test.
    const mockAI = http.createServer((req, res) => {
      req.resume();
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "OK" } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await /** @type {Promise<void>} */ (
      new Promise((r) => mockAI.listen(0, "127.0.0.1", () => r()))
    );
    const mockAIAddr = mockAI.address();
    const mockAIPort =
      typeof mockAIAddr === "object" && mockAIAddr ? mockAIAddr.port : 0;

    const mockMeili = http.createServer((req, res) => {
      req.resume();
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "available" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ hits: [], estimatedTotalHits: 0 }));
    });
    await /** @type {Promise<void>} */ (
      new Promise((r) => mockMeili.listen(0, "127.0.0.1", () => r()))
    );
    const mockMeiliAddr = mockMeili.address();
    const mockMeiliPort =
      typeof mockMeiliAddr === "object" && mockMeiliAddr
        ? mockMeiliAddr.port
        : 0;

    const srvPort = await freePort();
    applySql(`
BEGIN;
SET LOCAL docfabric.actor_id = 'p8t028_usr_50m';
SET LOCAL docfabric.operation = 'publication-activate';
SET LOCAL docfabric.mutation_id = 'p8t028_mut_flood';
INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,draft,metadata_version)
  VALUES ('p8t028_site_flood','p8t028_proj_50m','p8t028_org_50m','p8t028_usr_50m','t028-flood','{"name":"Flood"}'::jsonb,'smvf1');
INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
  VALUES ('p8t028_pub_flood','p8t028_site_flood','p8t028_proj_50m','{"schema":"publication","version":3,"publicationId":"p8t028_pub_flood","site":{"siteId":"p8t028_site_flood","projectId":"p8t028_proj_50m","name":"Flood","access":{"mode":"public"}},"assets":[],"faqs":[],"apis":[]}'::jsonb,'{}'::jsonb,'{}'::jsonb,'p8t028_usr_50m','pubmvf1');
INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,build_no,history)
  VALUES ('p8t028_bld_flood','p8t028_pub_flood','p8t028_site_flood','p8t028_proj_50m','p8t028_usr_50m','bmvf1','queued',1,jsonb_build_array(jsonb_build_object('state','queued','at',clock_timestamp())));
UPDATE publication_builds SET state='resolving' WHERE id='p8t028_bld_flood';
UPDATE publication_builds SET state='validating' WHERE id='p8t028_bld_flood';
UPDATE publication_builds SET state='building' WHERE id='p8t028_bld_flood';
INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
  VALUES ('p8t028_bld_flood','publication-builds/p8t028_bld_flood/empty.zip',repeat('a',64),128,'application/zip');
UPDATE publication_builds SET state='succeeded' WHERE id='p8t028_bld_flood';
UPDATE sites SET current_publication_id='p8t028_pub_50m' WHERE id='p8t028_site_50m';
UPDATE sites SET current_publication_id='p8t028_pub_flood' WHERE id='p8t028_site_flood';
INSERT INTO site_activation_heads(site_id,build_id,metadata_version)
  VALUES ('p8t028_site_50m','p8t028_bld_50m','head1'),
         ('p8t028_site_flood','p8t028_bld_flood','headf1');
INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,mode,activated_by,metadata_version)
  VALUES ('p8t028_act_50m','p8t028_site_50m','p8t028_proj_50m','p8t028_pub_50m','p8t028_bld_50m','explicit','p8t028_usr_50m','act1'),
         ('p8t028_act_flood','p8t028_site_flood','p8t028_proj_50m','p8t028_pub_flood','p8t028_bld_flood','explicit','p8t028_usr_50m','actf1');
INSERT INTO organization_ai_settings(organization_id,enabled,chat_config,metadata_version)
  VALUES ('p8t028_org_50m',true,'{}'::jsonb,'oai1');
INSERT INTO site_ai_settings(site_id,hybrid_search_enabled,reader_qa_enabled,rate_limit_rpm,metadata_version)
  VALUES ('p8t028_site_50m',false,true,5,'sai1'),
         ('p8t028_site_flood',false,true,5,'saif1');
COMMIT;
`);

    const serverProc = spawn(serverBin, [], {
      env: {
        ...dbEnv,
        ...rustfs.env,
        DOCFABRIC_S3_BUCKET: "t028-bucket",
        DOCFABRIC_SERVER_ADDR: `127.0.0.1:${srvPort}`,
        DOCFABRIC_MEILISEARCH_URL: `http://127.0.0.1:${mockMeiliPort}`,
        DOCFABRIC_MEILISEARCH_API_KEY: "unused",
        DOCFABRIC_TRUSTED_PROXIES: "127.0.0.1/32",
        DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
        DOCFABRIC_AI_CHAT_BASE_URL: `http://127.0.0.1:${mockAIPort}/v1`,
        DOCFABRIC_AI_CHAT_MODEL: "mock-chat",
        DOCFABRIC_AI_CHAT_API_KEY: "mock-key",
        DOCFABRIC_OIDC_SECRET_KEY:
          "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let srvOut = "";
    serverProc.stdout.on("data", (d) => (srvOut += String(d)));
    serverProc.stderr.on("data", (d) => (srvOut += String(d)));
    try {
      try {
        await waitFor(
          "docfabric-server listening",
          () => srvOut.includes("http server listening"),
          15_000,
          100,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`${msg}\n--- server output ---\n${srvOut}`);
      }

      /**
       * @param {string} siteId
       * @param {string} xff
       * @param {string} anonId
       */
      const askSite = async (siteId, xff, anonId) => {
        const resp = await fetch(
          `http://127.0.0.1:${srvPort}/api/v1/public/sites/${siteId}/ai/ask`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": xff,
              "x-docfabric-anonymous-session": anonId,
            },
            body: JSON.stringify({
              query: "hello",
              anonymousSessionId: anonId,
            }),
          },
        );
        const text = await resp.text();
        return {
          status: resp.status,
          text,
          headers: Object.fromEntries(resp.headers.entries()),
        };
      };

      // A) IPv4 + rotating anonymousSessionId + spoofed XFF prefix hops.
      let v4Allowed = 0;
      for (let i = 0; i < 5; i += 1) {
        const r = await askSite(
          "p8t028_site_50m",
          `203.0.113.${i + 10}, 198.51.100.10, 127.0.0.1`,
          `anon-session-v4-${i}`,
        );
        assert.equal(
          r.status,
          200,
          `v4 request ${i} should return 200 (got ${r.status}): ${r.text}`,
        );
        v4Allowed += 1;
      }
      const v4Blocked = await askSite(
        "p8t028_site_50m",
        "192.0.2.55, 198.51.100.10, 127.0.0.1",
        "anon-session-v4-bypass-attempt",
      );
      assert.equal(
        v4Blocked.status,
        429,
        `spoofed XFF/sessionId must return 429 (got ${v4Blocked.status}): ${v4Blocked.text}`,
      );

      // B) IPv6 /64 collapse: 5 calls from ::1..::5 block ::ffff:999 in same /64.
      for (let i = 1; i <= 5; i += 1) {
        const r = await askSite(
          "p8t028_site_50m",
          `2001:db8:aaaa:1111::${i}`,
          `anon-session-v6-${i}`,
        );
        assert.equal(
          r.status,
          200,
          `v6 request ${i} should return 200 (got ${r.status}): ${r.text}`,
        );
      }
      const v6Blocked = await askSite(
        "p8t028_site_50m",
        "2001:db8:aaaa:1111:ffff::999",
        "anon-session-v6-rotated-128",
      );
      assert.equal(
        v6Blocked.status,
        429,
        `IPv6 /64 rotation must still return 429: ${v6Blocked.text}`,
      );

      // C) Cross-site flood of 9,000 unique IPs must not evict active blocked IPv6 bucket.
      const batchSize = 50;
      let flood200 = 0;
      let flood429 = 0;
      for (let base = 0; base < 9000; base += batchSize) {
        const batchRes = await Promise.all(
          Array.from({ length: batchSize }, (_, k) => {
            const idx = base + k;
            return askSite(
              "p8t028_site_flood",
              `10.${Math.floor(idx / 65025) % 250}.${Math.floor(idx / 255) % 255}.${(idx % 250) + 1}`,
              `anon-session-flood-${idx}`,
            );
          }),
        );
        for (const br of batchRes) {
          if (br.status === 200) flood200 += 1;
          else if (br.status === 429) flood429 += 1;
          else
            throw new Error(`unexpected flood status ${br.status}: ${br.text}`);
        }
      }
      const v6AfterFlood = await askSite(
        "p8t028_site_50m",
        "2001:db8:aaaa:1111::1",
        "anon-session-after-flood",
      );
      assert.equal(
        v6AfterFlood.status,
        429,
        `9000-IP cross-site LRU churn must not evict active rate-limited bucket: ${v6AfterFlood.text}`,
      );

      results.ragRateLimitStress = {
        v4AllowedBefore429: v4Allowed,
        v4BypassAttemptStatus: v4Blocked.status,
        v6Slash64BypassAttemptStatus: v6Blocked.status,
        floodRequests: 9000,
        flood200,
        flood429,
        victimAfterFloodStatus: v6AfterFlood.status,
      };
      console.log(
        "PASS Check 3 (RAG Rate-Limit Anti-Bypass):",
        results.ragRateLimitStress,
      );
    } finally {
      serverProc.kill("SIGTERM");
      await wait(250);
      if (serverProc.exitCode === null) serverProc.kill("SIGKILL");
      mockAI.closeAllConnections?.();
      mockMeili.closeAllConnections?.();
      await Promise.all([
        new Promise((r) => mockAI.close(r)),
        new Promise((r) => mockMeili.close(r)),
      ]);
    }

    // 6. `?demo=fixture` full-page Playwright acceptance on an ephemeral static server.
    const adminStatic = await startStaticAdminServer(
      path.join(repoRoot, "apps/admin-web/dist"),
    );
    const demoRoutes = [
      "/#/org?demo=fixture",
      "/#/org/projects?demo=fixture",
      "/#/org/teams?demo=fixture",
      "/#/org/members?demo=fixture",
      "/#/org/integrations?demo=fixture",
      "/#/org/tokens?demo=fixture",
      "/#/org/runtimes?demo=fixture",
      "/#/org/notifications?demo=fixture",
      "/#/org/settings?demo=fixture",
      "/#/project/project-airplm/overview?demo=fixture",
      "/#/project/project-airplm/spaces?demo=fixture",
      "/#/project/project-airplm/spaces?spaceId=space-user-guide&tab=workspace&demo=fixture",
      "/#/project/project-airplm/spaces?spaceId=space-user-guide&tab=trash&demo=fixture",
      "/#/project/project-airplm/documents?demo=fixture",
      "/#/project/project-airplm/documents?documentId=doc-getting-started&demo=fixture",
      "/#/project/project-airplm/faq?demo=fixture",
      "/#/project/project-airplm/api?demo=fixture",
      "/#/project/project-airplm/snippets?demo=fixture",
      "/#/project/project-airplm/assets?demo=fixture",
      "/#/project/project-airplm/sites?demo=fixture",
      "/#/project/project-airplm/search?demo=fixture",
      "/#/project/project-airplm/analytics?demo=fixture",
      "/#/project/project-airplm/members?demo=fixture",
      "/#/project/project-airplm/notifications?demo=fixture",
      "/#/project/project-airplm/settings?demo=fixture",
    ];
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      /** @type {string[]} */
      const pageErrors = [];
      /** @type {string[]} */
      const consoleErrors = [];
      page.on("pageerror", (err) => pageErrors.push(String(err)));
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      for (const route of demoRoutes) {
        await page.goto(`${adminStatic.url}${route}`, {
          waitUntil: "domcontentloaded",
        });
        await page.waitForFunction(
          () => (document.body.innerText ?? "").trim().length > 20,
          undefined,
          { timeout: 15_000 },
        );
        await wait(150);
      }
      assert.deepEqual(
        pageErrors,
        [],
        `demo=fixture pageerror(s): ${pageErrors.join("; ")}`,
      );
      assert.deepEqual(
        consoleErrors,
        [],
        `demo=fixture console.error(s): ${consoleErrors.join("; ")}`,
      );
      results.demoFixturePages = {
        routesVerified: demoRoutes.length,
        pageErrors: pageErrors.length,
        consoleErrors: consoleErrors.length,
      };
      console.log(
        "PASS Check 4 (?demo=fixture Full-Page Acceptance):",
        results.demoFixturePages,
      );
    } finally {
      await browser.close();
      await adminStatic.close();
    }

    console.log("P8_T028_ACCEPTANCE_SUMMARY=" + JSON.stringify(results));
  } finally {
    await tracker.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
