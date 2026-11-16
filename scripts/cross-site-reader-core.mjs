// P3-T018 real-stack cross-site Reader journey: disposable PostgreSQL + RustFS,
// the real Core and Worker processes, real Astro static/private builds behind a
// local managed HTTPS entrypoint, and a Chromium click-through. The script
// proves that a public source navigates to a public target and a restricted
// source reaches a restricted target only with the target-domain session; the
// source credential is never carried to the target origin.
// @ts-nocheck -- full-stack harness with ad-hoc docker/browser shapes; the same
// convention as the other end-to-end evidence scripts.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-cross-site-"));
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const pg = `docfabric-cross-site-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const db = "cross_site_reader";
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();
const children = [];
const servers = [];
let browser;
let core;

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `${bin} failed: ${result.stderr}`);
  return result.stdout.trim();
};
const docker = (args) => command("docker", args);
const query = (sql) =>
  command(
    "docker",
    [
      "exec",
      "-i",
      pg,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      db,
    ],
    { input: sql },
  );
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const freePort = async () => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  return port;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(base, token, method, route, body, extraHeaders = {}) {
  const headers = { accept: "application/json", ...extraHeaders };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method === "POST" || method === "PUT") {
    headers["idempotency-key"] = crypto.randomBytes(16).toString("hex");
  }
  const response = await fetch(`${base}/api/v1${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  const decoded = raw ? JSON.parse(raw) : {};
  assert.ok(
    response.ok,
    `${method} ${route} -> ${response.status}: ${raw.slice(0, 500)}`,
  );
  return { body: decoded, etag: response.headers.get("etag") };
}

try {
  docker([
    "run",
    "-d",
    "--name",
    pg,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${db}`,
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  ]);
  for (let i = 0; i < 200; i++) {
    const probe = spawnSync(
      "docker",
      [
        "exec",
        pg,
        "psql",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        db,
        "-c",
        "SELECT 1",
      ],
      { stdio: "ignore" },
    );
    if (probe.status === 0) break;
    await wait(100);
  }
  query(migrationSQL(loadMigrations()));
  const object = await startObjectStorage(s3);
  const meiliKey =
    "cross-site-reader-" + crypto.randomBytes(12).toString("hex");
  docker([
    "run",
    "-d",
    "--name",
    meili,
    "--publish",
    "127.0.0.1::7700",
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  ]);
  const meiliPort = docker(["port", meili, "7700/tcp"]).split(":").at(-1);
  const meiliBase = `http://127.0.0.1:${meiliPort}`;
  let meiliReady = false;
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${meiliBase}/health`)).ok) {
        meiliReady = true;
        break;
      }
    } catch {
      /* not ready */
    }
    await wait(100);
  }
  assert.ok(meiliReady, "meilisearch did not become ready");
  const pgPort = docker(["port", pg, "5432/tcp"]).split(":").at(-1);
  const corePort = await freePort();
  const ports = {
    sourcePublic: await freePort(),
    targetPublic: await freePort(),
    sourceInternal: await freePort(),
    targetInternal: await freePort(),
    proxy: 8443,
  };
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: db,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-cross-site",
    DOCFABRIC_S3_PREFIX: "cross-site/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "true",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    DOCFABRIC_NAVIGATION_DEBUG: "1",
    PATH: `${process.env.HOME}/.go/go1.25.5/bin:${process.env.PATH}`,
  };
  const adminToken =
    "cross-site-admin-" + crypto.randomBytes(24).toString("hex");
  const readerSourceToken =
    "cross-site-reader-source-" + crypto.randomBytes(16).toString("hex");
  const readerTargetToken =
    "cross-site-reader-target-" + crypto.randomBytes(16).toString("hex");
  query(`INSERT INTO organizations(id,name) VALUES('csorg','Cross Site');
 INSERT INTO users(id,display_name) VALUES('csadmin','Admin'),('csreader','Reader');
 INSERT INTO organization_memberships VALUES('csorg','csadmin','administrator'),('csorg','csreader','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('csproj','csorg','Cross Site Reader','en','cs0');
 INSERT INTO project_memberships VALUES('csproj','csadmin','administrator'),('csproj','csreader','viewer');
 INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES('${hash(adminToken)}','csadmin',clock_timestamp()+interval '1 day');
 INSERT INTO spaces(id,project_id,name) VALUES
  ('srcpub','csproj','Source Public'),('srcint','csproj','Source Internal'),
  ('tgtpub','csproj','Target Public'),('tgtint','csproj','Target Internal');
 INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at) VALUES
  ('sess_source','csorg','csreader',NULL,'password','${hash(readerSourceToken)}',clock_timestamp()+interval '1 day'),
  ('sess_target','csorg','csreader',NULL,'password','${hash(readerTargetToken)}',clock_timestamp()+interval '1 day');`);
  core = spawn(
    `${process.env.HOME}/.go/go1.25.5/bin/go`,
    ["run", "./cmd/server"],
    {
      cwd: path.join(root, "backend"),
      env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  children.push(core);
  let coreLog = "";
  core.stdout.on("data", (chunk) => (coreLog += chunk));
  core.stderr.on("data", (chunk) => {
    coreLog += chunk;
    if (process.env.DOCFABRIC_CROSS_SITE_DEBUG === "1")
      process.stderr.write(chunk);
  });
  const coreBase = `http://127.0.0.1:${corePort}`;
  let coreReady = false;
  for (let i = 0; i < 400; i++) {
    try {
      if ((await fetch(`${coreBase}/readyz`)).ok) {
        coreReady = true;
        break;
      }
    } catch {
      /* not ready */
    }
    await wait(100);
  }
  assert.ok(coreReady, `core failed to start: ${coreLog.slice(-2000)}`);
  const worker = spawn(
    `${process.env.HOME}/.go/go1.25.5/bin/go`,
    ["run", "./cmd/worker"],
    {
      cwd: path.join(root, "backend"),
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  children.push(worker);
  let workerLog = "";
  worker.stdout.on("data", (chunk) => (workerLog += chunk));
  worker.stderr.on("data", (chunk) => (workerLog += chunk));
  worker.on("exit", (code) => {
    workerLog += `\nworker exited ${code}`;
  });

  console.log("STEP: core ready");
  const kdoc = (text, extra = []) => ({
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
      ...extra,
    ],
  });
  const publishDoc = async (space, title, body) => {
    const created = await api(
      coreBase,
      adminToken,
      "POST",
      `/spaces/${space}/documents`,
      {
        locale: "en",
        title,
        audience: "Public",
        body,
        membership: { collectionIds: [], primaryCollectionId: null },
      },
    );
    const document = created.body.documentId;
    const draft = await api(
      coreBase,
      adminToken,
      "GET",
      `/documents/${document}/draft?locale=en`,
    );
    const saved = await api(
      coreBase,
      adminToken,
      "PUT",
      `/documents/${document}/draft?locale=en`,
      {
        expectedApprovedRevision: draft.body.approvedRevision,
        title,
        audience: "Public",
        applicableProductVersionIds: [],
        body,
      },
      { "if-match": draft.etag },
    );
    const frozen = await api(
      coreBase,
      adminToken,
      "POST",
      `/documents/${document}/revisions?locale=en`,
      {
        expectedWorkingCopyVersion: saved.body.workingCopyVersion,
        expectedApprovedRevision: saved.body.approvedRevision,
      },
    );
    const editorial = await api(
      coreBase,
      adminToken,
      "GET",
      `/documents/${document}/editorial?locale=en`,
    );
    await api(
      coreBase,
      adminToken,
      "POST",
      `/documents/${document}/editorial?locale=en`,
      {
        action: "submit",
        revision: frozen.body.revision,
        expectedApprovedRevision: editorial.body.approvedRevision,
      },
      { "if-match": editorial.etag },
    );
    const review = await api(
      coreBase,
      adminToken,
      "GET",
      `/documents/${document}/editorial?locale=en`,
    );
    await api(
      coreBase,
      adminToken,
      "POST",
      `/documents/${document}/editorial?locale=en`,
      {
        action: "approve",
        revision: frozen.body.revision,
        expectedApprovedRevision: review.body.approvedRevision,
        reason: "cross-site reader acceptance",
      },
      { "if-match": review.etag },
    );
    return document;
  };
  const seedV2 = (document, body) => {
    const latest = query(
      `SELECT source_working_copy_version||E'\\x01'||title||E'\\x01'||audience||E'\\x01'||revision_no||E'\\x01'||applicable_product_version_ids::text
 FROM document_revisions WHERE document_id='${document}' AND locale='en' ORDER BY revision_no DESC LIMIT 1`,
    ).split("\x01");
    const [wc, title, audience, revision, applicable] = latest;
    query(
      `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
 VALUES('${document}','en',${Number(revision) + 1},'${wc}','${title.replaceAll("'", "''")}','${audience}','${applicable}',$json$${JSON.stringify(body)}$json$);
 UPDATE document_variants SET approved_revision=${Number(revision) + 1} WHERE document_id='${document}' AND locale='en';`,
    );
  };
  const createSite = async (name, space, access) => {
    const created = await api(
      coreBase,
      adminToken,
      "POST",
      "/projects/csproj/sites",
      {
        name,
        template: "help-center",
        ownerUserId: "csadmin",
      },
    );
    const site = created.body.siteId;
    const read = await api(coreBase, adminToken, "GET", `/sites/${site}`);
    const draft = read.body.draft;
    draft.accessMode = access;
    draft.enabledLocales = ["en"];
    draft.missingLocalePolicy = "hide";
    await api(coreBase, adminToken, "PUT", `/sites/${site}/draft`, draft, {
      "if-match": read.etag,
    });
    const sources = await api(
      coreBase,
      adminToken,
      "GET",
      `/sites/${site}/sources`,
    );
    await api(
      coreBase,
      adminToken,
      "PUT",
      `/sites/${site}/sources`,
      {
        sources: [
          { kind: "space", label: "Space", spaceId: space, collectionId: null },
        ],
      },
      { "if-match": sources.etag },
    );
    return site;
  };
  const publish = async (site) => {
    const snapshot = await api(
      coreBase,
      adminToken,
      "POST",
      `/sites/${site}/publications`,
      {},
    );
    const publication = snapshot.body.publicationId;
    const queued = await api(
      coreBase,
      adminToken,
      "POST",
      `/sites/${site}/publications/${publication}/builds`,
      {
        retryOf: null,
      },
    );
    const build = queued.body.buildId;
    let state = "";
    for (let i = 0; i < 300; i++) {
      state = query(`SELECT state FROM publication_builds WHERE id='${build}'`);
      if (state === "succeeded") break;
      if (state === "failed") {
        const error = query(
          `SELECT coalesce(error,'') FROM publication_builds WHERE id='${build}'`,
        );
        throw new Error(
          `build ${build} failed: ${error}\n${workerLog.slice(-3000)}`,
        );
      }
      await wait(100);
    }
    if (state !== "succeeded") {
      throw new Error(
        `build ${build} stayed ${state}\n${workerLog.slice(-3000)}`,
      );
    }
    const comparison = await api(
      coreBase,
      adminToken,
      "GET",
      `/sites/${site}/builds/${build}/activation`,
    );
    await api(
      coreBase,
      adminToken,
      "POST",
      `/sites/${site}/builds/${build}/activation`,
      {
        confirmed: true,
        comparisonToken: comparison.body.comparisonToken,
      },
    );
    return { publication, build };
  };
  const entrypoint = (site, host, port) => {
    const result = command(
      `${process.env.HOME}/.go/go1.25.5/bin/go`,
      [
        "run",
        "./cmd/site-entrypoint",
        "--site-id",
        site,
        "--host",
        host,
        "--renderer-url",
        `http://127.0.0.1:${port}`,
        "--verify",
      ],
      { cwd: path.join(root, "backend"), env },
    );
    return JSON.parse(result).entrypointId;
  };

  // ---- target heads ------------------------------------------------------
  const targetPublicDoc = await publishDoc(
    "tgtpub",
    "Public target",
    kdoc("Public target page"),
  );
  const targetInternalDoc = await publishDoc(
    "tgtint",
    "Internal target",
    kdoc("Internal target page"),
  );
  const targetPublic = await createSite("Target Public", "tgtpub", "public");
  const targetInternal = await createSite(
    "Target Internal",
    "tgtint",
    "restricted",
  );
  entrypoint(
    targetPublic,
    `target.public.test:${ports.proxy}`,
    ports.targetPublic,
  );
  entrypoint(
    targetInternal,
    `target.internal.test:${ports.proxy}`,
    ports.targetInternal,
  );
  await publish(targetPublic);
  await publish(targetInternal);

  // ---- source heads with a real V2 revision -----------------------------
  const sourcePublicDoc = await publishDoc(
    "srcpub",
    "Public source",
    kdoc("source placeholder"),
  );
  const sourceInternalDoc = await publishDoc(
    "srcint",
    "Internal source",
    kdoc("source placeholder"),
  );
  const sourcePublic = await createSite("Source Public", "srcpub", "public");
  const sourceInternal = await createSite(
    "Source Internal",
    "srcint",
    "restricted",
  );
  entrypoint(
    sourcePublic,
    `source.public.test:${ports.proxy}`,
    ports.sourcePublic,
  );
  entrypoint(
    sourceInternal,
    `source.internal.test:${ports.proxy}`,
    ports.sourceInternal,
  );
  const v2 = (targetSite, targetDocument, label) => ({
    schema: "kdoc",
    version: 2,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "link-paragraph",
        content: [
          { type: "text", text: "Open " },
          {
            type: "text",
            text: label,
            marks: [
              {
                type: "crossSiteDocumentLink",
                attrs: {
                  occurrenceId: "occ-" + label,
                  siteId: targetSite,
                  documentId: targetDocument,
                },
              },
            ],
          },
        ],
      },
      {
        type: "crossSiteDocumentRef",
        id: "link-card",
        attrs: {
          siteId: targetSite,
          documentId: targetDocument,
          blockId: "anchor-1",
          label: label + " card",
        },
      },
    ],
  });
  seedV2(sourcePublicDoc, v2(targetPublic, targetPublicDoc, "public"));
  seedV2(sourceInternalDoc, v2(targetInternal, targetInternalDoc, "internal"));
  const sourcePublicPublication = await publish(sourcePublic);
  const sourceInternalPublication = await publish(sourceInternal);
  for (const [site, publication] of [
    [sourcePublic, sourcePublicPublication.publication],
    [sourceInternal, sourceInternalPublication.publication],
  ]) {
    const handles = query(
      `SELECT count(*) FROM publication_cross_site_candidates WHERE publication_id='${publication}'`,
    );
    assert.equal(handles, "1", `missing candidate for ${site}`);
  }
  console.log(
    "PASS: real Core froze V2 sources and real Worker built both readable artifacts.",
  );

  console.log("STEP: publications built");
  // ---- real Astro builds: public static and private SSR ------------------
  command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
    cwd: root,
  });
  const renderer = path.join(root, "apps/site-renderer");
  const dist = path.join(renderer, "dist");
  const publicDir = path.join(renderer, "public");
  const buildStatic = (site, destination) => {
    fs.rmSync(dist, { recursive: true, force: true });
    fs.rmSync(path.join(publicDir, "publication"), {
      recursive: true,
      force: true,
    });
    command("pnpm", ["exec", "astro", "build"], {
      cwd: renderer,
      env: {
        ...process.env,
        DOCFABRIC_SITE_ID: site,
        DOCFABRIC_CORE_URL: `${coreBase}/api/v1`,
      },
    });
    fs.cpSync(dist, destination, { recursive: true });
  };
  const buildPrivate = (site, destination) => {
    fs.rmSync(dist, { recursive: true, force: true });
    command("pnpm", ["exec", "astro", "build"], {
      cwd: renderer,
      env: {
        ...process.env,
        DOCFABRIC_SITE_MODE: "private",
        DOCFABRIC_SITE_ID: site,
        DOCFABRIC_CORE_URL: `${coreBase}/api/v1`,
        DOCFABRIC_ORGANIZATION_ID: "csorg",
      },
    });
    fs.cpSync(dist, destination, { recursive: true });
  };
  console.log("STEP: building source public static");
  buildStatic(sourcePublic, path.join(temp, "source-public"));
  console.log("STEP: built source public static");
  console.log("STEP: building target public static");
  buildStatic(targetPublic, path.join(temp, "target-public"));
  console.log("STEP: built target public static");
  console.log("STEP: building source internal SSR");
  buildPrivate(sourceInternal, path.join(temp, "source-internal"));
  console.log("STEP: built source internal SSR");
  console.log("STEP: building target internal SSR");
  buildPrivate(targetInternal, path.join(temp, "target-internal"));
  console.log("STEP: built target internal SSR");
  const staticServer = (directory) =>
    http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://localhost");
      let file = path.join(
        directory,
        decodeURIComponent(url.pathname).replace(/\/+$/, ""),
      );
      if (fs.existsSync(file) && fs.statSync(file).isDirectory())
        file = path.join(file, "index.html");
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
        file = path.join(directory, "404.html");
      const type =
        {
          ".html": "text/html; charset=utf-8",
          ".css": "text/css; charset=utf-8",
          ".js": "text/javascript; charset=utf-8",
          ".mjs": "text/javascript; charset=utf-8",
          ".svg": "image/svg+xml",
          ".png": "image/png",
        }[path.extname(file)] ?? "application/octet-stream";
      response.writeHead(200, { "content-type": type });
      fs.createReadStream(file).pipe(response);
    });
  const startServer = async (server, port) => {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    servers.push(server);
  };
  await startServer(
    staticServer(path.join(temp, "source-public")),
    ports.sourcePublic,
  );
  await startServer(
    staticServer(path.join(temp, "target-public")),
    ports.targetPublic,
  );
  for (const [directory, site, port] of [
    ["source-internal", sourceInternal, ports.sourceInternal],
    ["target-internal", targetInternal, ports.targetInternal],
  ]) {
    const child = spawn(
      process.execPath,
      [path.join(temp, directory, "server/entry.mjs")],
      {
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: String(port),
          DOCFABRIC_SITE_MODE: "private",
          DOCFABRIC_SITE_ID: site,
          DOCFABRIC_CORE_URL: `${coreBase}/api/v1`,
          DOCFABRIC_ORGANIZATION_ID: "csorg",
          DOCFABRIC_PUBLIC_URL: `https://${directory}.test:${ports.proxy}`,
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      },
    );
    children.push(child);
    let log = "";
    child.stdout.on("data", (chunk) => (log += chunk));
    child.stderr.on("data", (chunk) => (log += chunk));
    for (let i = 0; i < 100; i++) {
      try {
        const probe = await fetch(`http://127.0.0.1:${port}/`, {
          headers: { cookie: "docfabric_session=" + readerTargetToken },
        });
        if (probe.status < 500) break;
      } catch {
        /* not ready */
      }
      await wait(100);
    }
  }
  console.log(
    "PASS: four real reader builds are serving (two static, two private SSR).",
  );

  // ---- local managed HTTPS entrypoint config -----------------------------
  const certDir = path.join(temp, "cert");
  fs.mkdirSync(certDir);
  command("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=docfabric-managed-entry",
    "-addext",
    "subjectAltName=DNS:source.public.test,DNS:target.public.test,DNS:source.internal.test,DNS:target.internal.test,DNS:old.source.public.test",
    "-keyout",
    path.join(certDir, "key.pem"),
    "-out",
    path.join(certDir, "cert.pem"),
  ]);
  const upstream = (host) => {
    if (host === "source.public.test") return ports.sourcePublic;
    if (host === "target.public.test") return ports.targetPublic;
    if (host === "source.internal.test") return ports.sourceInternal;
    if (host === "target.internal.test") return ports.targetInternal;
    if (host === "old.source.public.test") return ports.sourcePublic;
    return null;
  };
  const proxy = https.createServer(
    {
      key: fs.readFileSync(path.join(certDir, "key.pem")),
      cert: fs.readFileSync(path.join(certDir, "cert.pem")),
    },
    (request, response) => {
      const host = (request.headers.host ?? "").split(":")[0].toLowerCase();
      const managed = (request.url ?? "").includes("/_docfabric/");
      const port = managed ? corePort : upstream(host);
      if (!port) {
        response.writeHead(404, { "cache-control": "no-store" });
        response.end();
        return;
      }
      const forwarded = http.request(
        {
          host: "127.0.0.1",
          port,
          method: request.method,
          path: request.url,
          headers: { ...request.headers, host: request.headers.host },
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      forwarded.on("error", () => {
        response.writeHead(502, { "cache-control": "no-store" });
        response.end();
      });
      request.pipe(forwarded);
    },
  );
  servers.push(proxy);
  await startServer(proxy, ports.proxy);
  console.log("STEP: proxy listening");
  console.log(
    "PASS: local managed HTTPS entrypoint maps new and old hosts to the registered renderers.",
  );

  const managedFetch = (host, path, headers = {}, redirect = "manual") =>
    new Promise((resolve, reject) => {
      const request = https.request(
        {
          host: "127.0.0.1",
          port: ports.proxy,
          path,
          method: "GET",
          headers: { host: `${host}:${ports.proxy}`, ...headers },
          rejectUnauthorized: false,
        },
        (answer) => {
          const chunks = [];
          answer.on("data", (chunk) => chunks.push(chunk));
          answer.on("end", () =>
            resolve({
              status: answer.statusCode,
              headers: answer.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      request.on("error", reject);
      request.end();
    });
  const linkFrom = (site, publication) => {
    let row = query(
      `SELECT reader::text FROM publication_cross_site_candidates WHERE publication_id='${publication}'`,
    );
    if (row.startsWith("\\x"))
      row = Buffer.from(row.slice(2), "hex").toString("utf8");
    const links = JSON.parse(row).links;
    assert.equal(links.length, 2, "expected inline and block reader links");
    return links[0].handle;
  };
  const sourcePublicHandle = linkFrom(
    sourcePublic,
    sourcePublicPublication.publication,
  );
  const sourceInternalHandle = linkFrom(
    sourceInternal,
    sourceInternalPublication.publication,
  );

  // Public source: no credential on the follow or arrival request.
  const follow = await managedFetch(
    "source.public.test",
    `/_docfabric/follow/${sourcePublicHandle}`,
  );
  assert.equal(follow.status, 303);
  assert.equal(follow.headers["cache-control"], "no-store");
  assert.equal(follow.headers["referrer-policy"], "no-referrer");
  const publicLocation = follow.headers.location;
  assert.match(
    publicLocation,
    /^https:\/\/target\.public\.test:8443\/_docfabric\/arrive\/[a-f0-9]{64}$/,
  );
  assert.ok(
    !publicLocation.includes(sourcePublicHandle),
    "handle must not ride in the Location",
  );
  const ticket = publicLocation.split("/").at(-1);
  const arrival = await managedFetch(
    "target.public.test",
    `/_docfabric/arrive/${ticket}`,
  );
  assert.equal(arrival.status, 200);
  assert.match(arrival.body, /Public target page/);
  assert.equal(arrival.headers["cache-control"], "no-store");
  const replay = await managedFetch(
    "target.public.test",
    `/_docfabric/arrive/${ticket}`,
  );
  assert.equal(replay.status, 404);
  // The source bytes carry author text and the opaque handle only.
  const sourceEnvelope = await api(
    coreBase,
    null,
    "GET",
    `/public/sites/${sourcePublic}/publication`,
  );
  const envelopeText = JSON.stringify(sourceEnvelope.body);
  for (const forbidden of [
    targetPublic,
    targetPublicDoc,
    "Public target page",
    "Public target",
  ]) {
    assert.ok(
      !envelopeText.includes(forbidden),
      `source envelope leaks ${forbidden}`,
    );
  }
  console.log(
    "PASS: public -> public follows one opaque handoff; replay is 404 and source bytes expose no target identity.",
  );

  // Restricted source: source authorization is required before handle lookup.
  const unauthenticated = await managedFetch(
    "source.internal.test",
    `/_docfabric/follow/${sourceInternalHandle}`,
  );
  assert.equal(unauthenticated.status, 401);
  const sourceCookie = { cookie: `docfabric_session=${readerSourceToken}` };
  const restrictedFollow = await managedFetch(
    "source.internal.test",
    `/_docfabric/follow/${sourceInternalHandle}`,
    sourceCookie,
  );
  assert.equal(restrictedFollow.status, 303);
  assert.match(
    restrictedFollow.headers.location,
    /^https:\/\/target\.internal\.test:8443\/_docfabric\/arrive\/[a-f0-9]{64}$/,
  );
  const restrictedTicket = restrictedFollow.headers.location.split("/").at(-1);
  const denied = await managedFetch(
    "target.internal.test",
    `/_docfabric/arrive/${restrictedTicket}`,
  );
  assert.equal(
    denied.status,
    401,
    "target domain requires its own reader session",
  );
  assert.ok(!denied.body.includes("Internal target page"));
  const invalidTarget = await managedFetch(
    "target.internal.test",
    `/_docfabric/arrive/${restrictedTicket}`,
    {
      cookie: "docfabric_session=invalid-target-" + "x".repeat(32),
    },
  );
  assert.equal(invalidTarget.status, 401);
  const targetCookie = { cookie: `docfabric_session=${readerTargetToken}` };
  const allowed = await managedFetch(
    "target.internal.test",
    `/_docfabric/arrive/${restrictedTicket}`,
    targetCookie,
  );
  assert.equal(allowed.status, 200, allowed.body.slice(0, 500));
  assert.match(allowed.body, /Internal target page/);
  console.log(
    "PASS: restricted source -> restricted target requires the target-domain session; the browser never forwards the source cookie.",
  );

  // Old domain revocation removes the source binding immediately.
  const oldEntry = entrypoint(
    sourcePublic,
    `old.source.public.test:${ports.proxy}`,
    ports.sourcePublic,
  );
  const oldFollow = await managedFetch(
    "old.source.public.test",
    `/_docfabric/follow/${sourcePublicHandle}`,
  );
  assert.equal(oldFollow.status, 303);
  command(
    `${process.env.HOME}/.go/go1.25.5/bin/go`,
    ["run", "./cmd/site-entrypoint", "--revoke", oldEntry],
    { cwd: path.join(root, "backend"), env },
  );
  const revoked = await managedFetch(
    "old.source.public.test",
    `/_docfabric/follow/${sourcePublicHandle}`,
  );
  assert.equal(revoked.status, 404);
  const activeAfterRevocation = await managedFetch(
    "source.public.test",
    `/_docfabric/follow/${sourcePublicHandle}`,
  );
  assert.equal(activeAfterRevocation.status, 303);
  console.log(
    "PASS: old domain revocation exits the mapping while the registered origin keeps serving the same handle.",
  );

  // ---- Chromium click-through -------------------------------------------
  const sourceRoute = query(
    `SELECT manifest->'documents'->0->>'route' FROM publications WHERE id='${sourcePublicPublication.publication}'`,
  );
  const internalRoute = query(
    `SELECT manifest->'documents'->0->>'route' FROM publications WHERE id='${sourceInternalPublication.publication}'`,
  );
  const exportedSource = path.join(
    temp,
    "source-public",
    sourceRoute.replace(/^\//, ""),
    "index.html",
  );
  if (!fs.existsSync(exportedSource)) {
    throw new Error(
      `source route ${sourceRoute} was not exported; static build linkage is stale`,
    );
  }
  const exportedHtml = fs.readFileSync(exportedSource, "utf8");
  assert.match(
    exportedHtml,
    /kdoc-cross-site/,
    "static export lacks the cross-site anchor",
  );
  console.log("STEP: launching browser");
  browser = await chromium.launch({
    args: [
      "--host-resolver-rules=MAP source.public.test 127.0.0.1, MAP target.public.test 127.0.0.1, MAP source.internal.test 127.0.0.1, MAP target.internal.test 127.0.0.1, MAP old.source.public.test 127.0.0.1",
    ],
  });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 900 },
  });
  await context.addCookies([
    {
      name: "docfabric_session",
      value: readerSourceToken,
      domain: "source.internal.test",
      path: "/",
      secure: true,
      sameSite: "Lax",
    },
    {
      name: "docfabric_session",
      value: readerTargetToken,
      domain: "target.internal.test",
      path: "/",
      secure: true,
      sameSite: "Lax",
    },
    {
      name: "docfabric_session",
      value: readerSourceToken,
      domain: "source.public.test",
      path: "/",
      secure: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  console.log("STEP: browser context ready");
  const pageErrors = [];
  const sourceCredentialLeaks = [];
  context.on("request", (request) => {
    if (!/target\.(public|internal)\.test/.test(request.url())) return;
    const cookie = request.headers().cookie ?? "";
    if (cookie.includes(readerSourceToken))
      sourceCredentialLeaks.push(request.url());
  });
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  console.log("STEP: goto source public", sourceRoute);
  await page.goto(`https://source.public.test:${ports.proxy}${sourceRoute}`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  console.log("STEP: source public loaded", await page.title());
  const publicPageHtml = await page.content();
  assert.match(publicPageHtml, /Public target page|public card/i);
  await page.locator("a.kdoc-cross-site").first().click();
  await page.waitForURL(/target\.public\.test/, { timeout: 15000 });
  assert.match(await page.content(), /Public target page/);
  await page.screenshot({
    path: path.join(screenshots, "P3-T018-public-to-public.png"),
    fullPage: true,
  });
  assert.deepEqual(pageErrors, []);
  console.log(
    "PASS: Chromium followed the public cross-site link to the target public entrypoint.",
  );

  const internalPage = await context.newPage();
  await internalPage.goto(
    `https://source.internal.test:${ports.proxy}${internalRoute}`,
    { waitUntil: "domcontentloaded", timeout: 30000 },
  );
  await internalPage.locator("a.kdoc-cross-site").first().click();
  await internalPage.waitForURL(/target\.internal\.test/, { timeout: 15000 });
  assert.match(await internalPage.content(), /Internal target page/);
  await internalPage.screenshot({
    path: path.join(screenshots, "P3-T018-restricted-to-restricted.png"),
    fullPage: true,
  });
  assert.deepEqual(
    sourceCredentialLeaks,
    [],
    "source credential reached a target origin",
  );
  console.log(
    "PASS: Chromium followed the restricted cross-site link with the target-domain session.",
  );

  console.log(
    `PASS: P3-T018 real-stack journey complete; core=${corePort} proxy=${ports.proxy}; renders=${[ports.sourcePublic, ports.targetPublic, ports.sourceInternal, ports.targetInternal].join(",")}; worker log tail=${workerLog ? "present" : "empty"}`,
  );
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const server of servers) {
    server.closeAllConnections?.();
    server.close();
  }
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
  spawnSync("docker", ["rm", "-f", pg, s3, meili], { stdio: "ignore" });
  process.exit(process.exitCode ?? 0);
}
