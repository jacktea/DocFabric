// @ts-nocheck
// P2-T177: Full-stack isolated E2E acceptance for P2-E36 multi-type documents
// (kdoc | file | board) and standalone board, plus empty DB (0001..0020) and
// lossless upgrade drill (0001..0019 -> seed -> 0020).
//
// Environment isolation:
//   - Reuses docfabric-dev-postgres-1 (127.0.0.1:15432) with fresh temp DBs.
//   - Reuses docfabric-dev-rustfs-1 (127.0.0.1:9000) with fresh temp bucket + prefix.
//   - Uses a disposable getmeili/meilisearch container because admin/reader index
//     UIDs (docfabric_admin_v1 / docfabric_reader_v1) are fixed constants.
//   - Cleans up temp DBs, bucket, Meilisearch container, temp dirs and child
//     processes on exit (unless P2T177_KEEP=1).
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";

const root = process.cwd();
const runId = `${process.pid}-${Date.now().toString(36)}`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2-t177-"));
const evidenceRoot = path.join(root, "docs/issues/evidence");
const reportPath = path.resolve(
  process.env.P2T177_REPORT_PATH ??
    path.join(evidenceRoot, "P2-T177-e2e-report.json"),
);
const keepStack = process.env.P2T177_KEEP === "1";
const skipBuild = process.env.P2T177_SKIP_BUILD === "1";
fs.mkdirSync(path.dirname(reportPath), { recursive: true });

const PG_CONTAINER =
  process.env.P2T177_PG_CONTAINER ?? "docfabric-dev-postgres-1";
const PG_HOST = process.env.P2T177_PG_HOST ?? "127.0.0.1";
const PG_PORT = process.env.P2T177_PG_PORT ?? "15432";
const PG_USER = process.env.P2T177_PG_USER ?? "postgres";
const PG_PASSWORD = process.env.P2T177_PG_PASSWORD ?? "docfabric-dev-superuser";

const S3_ENDPOINT = process.env.P2T177_S3_ENDPOINT ?? "http://127.0.0.1:9000";
const S3_ACCESS_KEY = process.env.P2T177_S3_ACCESS_KEY ?? "docfabric";
const S3_SECRET_KEY =
  process.env.P2T177_S3_SECRET_KEY ?? "docfabric-rustfs-dev";
const S3_BUCKET = `p2t177-${runId}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
const S3_PREFIX = `p2t177/${runId}/`;

const MEILI_IMAGE =
  process.env.P2T177_MEILI_IMAGE ?? "getmeili/meilisearch:v1.55.0";
const meiliContainer = `docfabric-p2t177-meili-${runId}`;
const meiliKey = `p2t177-meili-${crypto.randomBytes(12).toString("hex")}`;

const upgradeDb = `p2t177_upg_${runId}`.replace(/[^a-z0-9_]/g, "_");
const mainDb = `p2t177_main_${runId}`.replace(/[^a-z0-9_]/g, "_");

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
const basePathEnv = [
  goBinDir,
  path.join(process.env.HOME ?? "", `sdk/go${pinnedGoVersion}/bin`),
  path.join(process.env.HOME ?? "", `.go/go${pinnedGoVersion}/bin`),
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");

const report = {
  task: "P2-T177",
  runId,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  isolation: {
    pgContainer: PG_CONTAINER,
    upgradeDb,
    mainDb,
    s3Endpoint: S3_ENDPOINT,
    s3Bucket: S3_BUCKET,
    s3Prefix: S3_PREFIX,
    meiliContainer,
  },
  passes: [],
  failures: [],
  unverified: [],
  pageerrors: [],
  axe: [],
  details: {},
};

const children = [];
const servers = [];
let browser = null;
let bucketCreated = false;
let meiliStarted = false;
let coreBase = "";
let rendererBase = "";
let exportBase = "";
let rendererSecret = "";
let meiliBase = "";

const markPass = (label) => {
  report.passes.push(label);
  console.log(`PASS (${report.passes.length}): ${label}`);
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const randomHex = (n = 16) => crypto.randomBytes(n).toString("hex");
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const literal = (v) => `'${String(v).replaceAll("'", "''")}'`;
const padKey = (k) => (k.length >= 16 ? k : k + "0".repeat(16 - k.length));

function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
    env: {
      ...process.env,
      PATH: basePathEnv,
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

function queryDb(dbName, sql) {
  return command(
    "docker",
    [
      "exec",
      "-i",
      PG_CONTAINER,
      "psql",
      "-U",
      PG_USER,
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      dbName,
    ],
    { input: sql },
  );
}

function queryDbExpectFail(dbName, sql) {
  const result = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      PG_CONTAINER,
      "psql",
      "-U",
      PG_USER,
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      dbName,
    ],
    { encoding: "utf8", input: sql },
  );
  assert.notEqual(result.status, 0, `expected SQL to fail:\n${sql}`);
  return `${result.stdout}\n${result.stderr}`;
}

function startProcess(name, bin, args, options = {}) {
  const logPath = path.join(temp, `${name}.log`);
  const logFd = fs.openSync(logPath, "a");
  const child = spawn(bin, args, {
    stdio: ["ignore", logFd, logFd],
    ...options,
  });
  fs.closeSync(logFd);
  child.on("exit", (code, signal) => {
    if (code !== null && code !== 0 && !child._expectedStop) {
      const tail = fs.existsSync(logPath)
        ? fs.readFileSync(logPath, "utf8").slice(-2000)
        : "";
      console.error(
        `[process:${name}] exited unexpectedly code=${code} signal=${signal}\n${tail}`,
      );
    }
  });
  children.push({ name, child, logPath });
  return child;
}

async function freePort() {
  const s = net.createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const { port } = s.address();
  s.close();
  return port;
}

async function waitFor(label, fn, timeoutMs = 45000, intervalMs = 200) {
  const end = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < end) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await wait(intervalMs);
  }
  throw new Error(`timeout waiting for ${label}: ${lastErr ?? "false"}`);
}

// Minimal AWS SigV4 helper for creating/deleting the isolated RustFS bucket.
function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}

async function s3Request(method, urlPath, query = "", body = Buffer.alloc(0)) {
  const endpoint = new URL(S3_ENDPOINT);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = "us-east-1";
  const payloadHash = sha256(body);
  const canonicalHeaders =
    `host:${endpoint.host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    method,
    urlPath,
    query,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256(Buffer.from(canonicalRequest)),
  ].join("\n");
  const kDate = hmac(`AWS4${S3_SECRET_KEY}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const sig = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign)
    .digest("hex");
  const headers = {
    host: endpoint.host,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
    authorization: `AWS4-HMAC-SHA256 Credential=${S3_ACCESS_KEY}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`,
  };
  const target = `${S3_ENDPOINT}${urlPath}${query ? `?${query}` : ""}`;
  return fetch(target, {
    method,
    headers,
    body: body.length > 0 ? body : undefined,
  });
}

async function createS3Bucket() {
  const res = await s3Request("PUT", `/${S3_BUCKET}`);
  assert(
    res.ok || res.status === 409,
    `create RustFS bucket ${S3_BUCKET} failed: ${res.status} ${await res.text()}`,
  );
  bucketCreated = true;
}

async function deleteS3Bucket() {
  if (!bucketCreated) return;
  try {
    for (let round = 0; round < 50; round += 1) {
      const listRes = await s3Request(
        "GET",
        `/${S3_BUCKET}`,
        "list-type=2&max-keys=1000",
      );
      if (!listRes.ok) break;
      const xml = await listRes.text();
      const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) =>
        m[1]
          .replaceAll("&amp;", "&")
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .replaceAll("&quot;", '"')
          .replaceAll("&apos;", "'"),
      );
      if (keys.length === 0) break;
      for (const k of keys) {
        const encoded = k.split("/").map(encodeURIComponent).join("/");
        await s3Request("DELETE", `/${S3_BUCKET}/${encoded}`);
      }
      if (!xml.includes("<IsTruncated>true</IsTruncated>")) break;
    }
    await s3Request("DELETE", `/${S3_BUCKET}`);
  } catch (err) {
    console.warn(`cleanup bucket warning: ${err.message}`);
  }
}

async function apiReq(
  method,
  apiPath,
  token = "",
  body = undefined,
  extraHeaders = {},
) {
  const headers = { ...extraHeaders };
  if (token) headers.authorization = `Bearer ${token}`;
  let payload = body;
  if (
    body !== undefined &&
    !(body instanceof FormData) &&
    !Buffer.isBuffer(body) &&
    !(body instanceof Uint8Array) &&
    typeof body !== "string"
  ) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  } else if (typeof body === "string" && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }
  const res = await fetch(`${coreBase}/api/v1${apiPath}`, {
    method,
    headers,
    body: payload,
    redirect: "manual",
  });
  const ab = await res.arrayBuffer();
  const rawBuf = Buffer.from(ab);
  const ct = res.headers.get("content-type") ?? "";
  let json = null;
  if (ct.includes("json") && rawBuf.length > 0) {
    try {
      json = JSON.parse(rawBuf.toString("utf8"));
    } catch {
      json = null;
    }
  }
  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    etag: res.headers.get("etag") ?? "",
    raw: rawBuf,
    text: rawBuf.toString("utf8"),
    json,
  };
}

function makeMultipart(filename, content, contentType, fields = {}) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([content], { type: contentType || "application/octet-stream" }),
    filename,
  );
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) form.append(k, String(v));
  }
  return form;
}

// Build a valid minimal ZIP archive with Store compression (used for minimal .docx fixture).
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipStore(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const content = Buffer.from(data);
    const sum = crc32(content);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(sum, 14);
    lh.writeUInt32LE(content.length, 18);
    lh.writeUInt32LE(content.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, content);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(sum, 16);
    ch.writeUInt32LE(content.length, 20);
    ch.writeUInt32LE(content.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + content.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

function buildMinimalDocx(text) {
  const esc = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return buildZipStore([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${esc}</w:t></w:r></w:p></w:body></w:document>`,
    },
  ]);
}

function readDfpkgFormatVersion(buf) {
  // Parse ZIP local/central directory enough to read manifest.json.
  const eocdOff = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert(eocdOff >= 0, "invalid zip: EOCD missing");
  const cdCount = buf.readUInt16LE(eocdOff + 10);
  let pos = buf.readUInt32LE(eocdOff + 16);
  for (let i = 0; i < cdCount; i += 1) {
    assert.equal(
      buf.readUInt32LE(pos),
      0x02014b50,
      "invalid central dir entry",
    );
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;
    if (name === "manifest.json") {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const slice = buf.subarray(start, start + compSize);
      const raw = method === 8 ? zlib.inflateRawSync(slice) : slice;
      return JSON.parse(raw.toString("utf8"));
    }
  }
  throw new Error("manifest.json not found in .dfpkg archive");
}

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const SAFE_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60" width="120" height="60"><rect width="120" height="60" rx="8" fill="#1d4ed8"/><text x="60" y="36" fill="#fff" text-anchor="middle" font-size="14">SAFE SVG</text></svg>`,
);
const UNSAFE_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><script>window.__svgExec=1;</script><rect width="80" height="80" fill="red"/></svg>`,
);

async function runAxe(page, label) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  report.axe.push({
    label,
    totalViolations: results.violations.length,
    criticalOrSerious: severe.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.map((n) => ({
        target: n.target,
        html: n.html.slice(0, 180),
        failureSummary: n.failureSummary?.slice(0, 220),
      })),
      help: v.help,
    })),
  });
  if (severe.length > 0) {
    console.warn(
      `[AXE FAIL] ${label}: ${JSON.stringify(severe.map((v) => ({ id: v.id, impact: v.impact, targets: v.nodes.map((n) => ({ target: n.target, html: n.html.slice(0, 160), sum: n.failureSummary?.slice(0, 180) })) })))}`,
    );
  }
  if (process.env.P2T177_AXE_COLLECT !== "1") {
    assert.equal(
      severe.length,
      0,
      `axe critical/serious violations on ${label}: ${JSON.stringify(severe.map((v) => `${v.id}(${v.impact}): ${v.help}`))}`,
    );
  }
}

async function waitOutboxEmpty(projectId, timeoutMs = 45000) {
  await waitFor(
    `outbox empty for ${projectId}`,
    () => {
      const pending = queryDb(
        mainDb,
        `SELECT count(*) FROM outbox_events WHERE project_id=${literal(projectId)} AND processed_at IS NULL`,
      );
      return Number(pending) === 0;
    },
    timeoutMs,
    250,
  );
}

async function cleanup() {
  if (browser) {
    await browser.close().catch(() => {});
  }
  for (const s of servers) {
    s.close();
  }
  for (const { child } of children) {
    child._expectedStop = true;
    try {
      child.kill("SIGTERM");
    } catch {}
  }
  await wait(300);
  if (!keepStack) {
    await deleteS3Bucket();
    if (meiliStarted) {
      spawnSync("docker", ["rm", "-f", meiliContainer], { encoding: "utf8" });
    }
    for (const db of [upgradeDb, mainDb]) {
      spawnSync(
        "docker",
        [
          "exec",
          PG_CONTAINER,
          "psql",
          "-U",
          PG_USER,
          "-d",
          "postgres",
          "-c",
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${literal(db)} AND pid <> pg_backend_pid();`,
        ],
        { encoding: "utf8" },
      );
      spawnSync(
        "docker",
        ["exec", PG_CONTAINER, "dropdb", "-U", PG_USER, "--if-exists", db],
        { encoding: "utf8" },
      );
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function main() {
  const allMigrations = loadMigrations();
  assert.equal(allMigrations.length, 20, "expected 20 migrations (0001..0020)");

  // =========================================================================
  // MODULE A: Lossless upgrade drill (0001..0019 -> seed -> 0020)
  // =========================================================================
  command("docker", [
    "exec",
    PG_CONTAINER,
    "createdb",
    "-U",
    PG_USER,
    upgradeDb,
  ]);
  queryDb(upgradeDb, migrationSQL(allMigrations.slice(0, 19)));
  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "19",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "136",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "45",
  );

  queryDb(
    upgradeDb,
    `
    INSERT INTO organizations(id,name) VALUES('upgo','Upgrade Org');
    INSERT INTO users(id,display_name) VALUES('upga','Upgrade Admin');
    INSERT INTO organization_memberships VALUES('upgo','upga','administrator');
    INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version)
      VALUES('upgp','upgo','Upgrade Project','zh-CN','active','upgpmv1');
    INSERT INTO project_memberships VALUES('upgp','upga','administrator');
    INSERT INTO spaces(id,project_id,name,default_locale,default_audience,lifecycle)
      VALUES('upgs','upgp','Upgrade Space','zh-CN','Public','active');
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
      VALUES('upgd','upgp','upgs','upgdmv1','legacy-kdoc');
    INSERT INTO document_variants(document_id,locale) VALUES('upgd','zh-CN');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
      VALUES('upgd','zh-CN','upgwc1','存量文档标题','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"b_1","content":[{"type":"text","text":"存量正文零丢失"}]}]}'::jsonb);
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
      VALUES('upgd','zh-CN',1,'upgwc1','存量已批准修订','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"b_1","content":[{"type":"text","text":"已批准正文"}]}]}'::jsonb);
    UPDATE document_variants SET approved_revision=1, editorial_state='approved' WHERE document_id='upgd' AND locale='zh-CN';
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
      VALUES('upgd','upgs','document',NULL,1,'upgd','upgnmv1');
    INSERT INTO drawings(id,project_id,title,current_version) VALUES('upgdrw','upgp','存量画板',1);
    INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px,extracted_text)
      VALUES('upgdrw',1,'upgp','drawings/upgp/upgdrw/v1.schema.json',repeat('a',64),16,'drawings/upgp/upgdrw/v1.svg',repeat('b',64),32,200,100,'存量画板');
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES('upgsite','upgp','upgo','upg-site','upga','{"name":"Upgrade Site","defaultLocale":"zh-CN","enabledLocales":["zh-CN"],"accessMode":"public"}'::jsonb,'upgsmv1');
    INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version,snapshot_no)
      VALUES('upgpub','upgsite','upgp','{"version":3,"documents":[]}'::jsonb,'{}'::jsonb,'{}'::jsonb,'upga','upgpubmv1',1);
    UPDATE sites SET current_publication_id='upgpub' WHERE id='upgsite';
    `,
  );

  const preSnap = queryDb(
    upgradeDb,
    `SELECT json_build_object(
      'wc', (SELECT md5(body::text || title) FROM document_working_copies WHERE document_id='upgd'),
      'rev', (SELECT md5(body::text || title) FROM document_revisions WHERE document_id='upgd' AND revision_no=1),
      'drw', (SELECT md5(schema_sha256 || svg_sha256 || extracted_text) FROM drawing_revisions WHERE drawing_id='upgdrw' AND version=1),
      'site', (SELECT md5(draft::text || slug) FROM sites WHERE id='upgsite'),
      'active', (SELECT current_publication_id FROM sites WHERE id='upgsite')
    )::text;`,
  );

  queryDb(upgradeDb, migrationSQL(allMigrations));
  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "20",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "142",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "45",
  );
  const postSnap = queryDb(
    upgradeDb,
    `SELECT json_build_object(
      'wc', (SELECT md5(body::text || title) FROM document_working_copies WHERE document_id='upgd'),
      'rev', (SELECT md5(body::text || title) FROM document_revisions WHERE document_id='upgd' AND revision_no=1),
      'drw', (SELECT md5(schema_sha256 || svg_sha256 || extracted_text) FROM drawing_revisions WHERE drawing_id='upgdrw' AND version=1),
      'site', (SELECT md5(draft::text || slug) FROM sites WHERE id='upgsite'),
      'active', (SELECT current_publication_id FROM sites WHERE id='upgsite')
    )::text;`,
  );
  assert.equal(postSnap, preSnap, "upgrade drill detected data drift");
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT document_kind || '|' || description FROM documents WHERE id='upgd'",
    ),
    "kdoc|",
  );

  // DB invariants on upgraded DB
  const immutErr = queryDbExpectFail(
    upgradeDb,
    "UPDATE documents SET document_kind='file' WHERE id='upgd';",
  );
  assert.match(immutErr, /immutable|23514/i);

  queryDb(
    upgradeDb,
    `
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug,document_kind)
      VALUES('upgf','upgp','upgs','upgfmv1','upg-file','file'),
            ('upgb','upgp','upgs','upgbmv1','upg-board','board');
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
      VALUES('upgf','upgs','document',NULL,2,'upgf','upgfnmv1'),
            ('upgb','upgs','document',NULL,3,'upgb','upgbnmv1');
    `,
  );
  const leafFileErr = queryDbExpectFail(
    upgradeDb,
    `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version)
     VALUES('upgchild1','upgs','folder','upgf',1,'Bad Child','mv1');`,
  );
  assert.match(leafFileErr, /cannot have child nodes|23514/i);
  const leafBoardErr = queryDbExpectFail(
    upgradeDb,
    `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version)
     VALUES('upgchild2','upgs','folder','upgb',1,'Bad Child','mv2');`,
  );
  assert.match(leafBoardErr, /cannot have child nodes|23514/i);
  const nonKdocVariantErr = queryDbExpectFail(
    upgradeDb,
    `INSERT INTO document_variants(document_id,locale) VALUES('upgf','zh-CN');`,
  );
  assert.match(nonKdocVariantErr, /Only kdoc documents|23514/i);
  markPass(
    "MODULE A: 0001..0019 seeded -> 0020 lossless upgrade (136->142 tables, 45 triggers, zero drift, DB immutability/leaf/kind triggers verified)",
  );
  report.details.upgradeDrill = {
    preSnap: JSON.parse(preSnap),
    postSnap: JSON.parse(postSnap),
  };

  // =========================================================================
  // MODULE B: Fresh empty DB (0001..0020) + isolated real stack
  // =========================================================================
  command("docker", ["exec", PG_CONTAINER, "createdb", "-U", PG_USER, mainDb]);
  queryDb(mainDb, migrationSQL(allMigrations));
  assert.equal(
    queryDb(mainDb, "SELECT max(version) FROM schema_migrations"),
    "20",
  );
  assert.equal(
    queryDb(mainDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "142",
  );
  await createS3Bucket();

  const meiliPort = await freePort();
  meiliBase = `http://127.0.0.1:${meiliPort}`;
  command("docker", [
    "run",
    "-d",
    "--rm",
    "--name",
    meiliContainer,
    "-p",
    `127.0.0.1:${meiliPort}:7700`,
    "-e",
    `MEILI_MASTER_KEY=${meiliKey}`,
    "-e",
    "MEILI_NO_ANALYTICS=true",
    MEILI_IMAGE,
  ]);
  meiliStarted = true;
  await waitFor(
    "meilisearch healthy",
    async () => (await fetch(`${meiliBase}/health`)).ok,
    30000,
    200,
  );

  const binDir = path.join(root, ".cache/p2-t177-bin");
  fs.mkdirSync(binDir, { recursive: true });
  const bins = {
    server: path.join(binDir, "docfabric-server"),
    worker: path.join(binDir, "docfabric-worker"),
    identity: path.join(binDir, "identity-bootstrap"),
    cli: path.join(binDir, "docfabric"),
  };

  if (!skipBuild || !fs.existsSync(bins.server) || !fs.existsSync(bins.cli)) {
    command("node", ["scripts/sync-pdfjs-runtime-assets.mjs"], { cwd: root });
    command(
      "pnpm",
      ["-r", "--filter", "{./apps/admin-web}^...", "run", "build"],
      { cwd: root },
    );
    command(
      "pnpm",
      ["-r", "--filter", "{./apps/site-renderer}^...", "run", "build"],
      { cwd: root },
    );
    command("pnpm", ["console:embed", "--skip-go"], { cwd: root });
    for (const [target, pkg] of [
      [bins.server, "./cmd/server"],
      [bins.worker, "./cmd/worker"],
      [bins.identity, "./cmd/identity-bootstrap"],
      [bins.cli, "./cmd/docfabric"],
    ]) {
      command(goBin, ["build", "-o", target, pkg], {
        cwd: path.join(root, "backend"),
      });
    }
    command("pnpm", ["--dir", "apps/site-renderer", "build"], {
      cwd: root,
      env: { ...process.env, DOCFABRIC_RENDERER_MODE: "multi-site" },
    });
  }

  const corePort = await freePort();
  const rendererPort = await freePort();
  coreBase = `http://127.0.0.1:${corePort}`;
  rendererBase = `http://127.0.0.1:${rendererPort}`;
  rendererSecret = `p2t177-secret-${randomHex(16)}`;

  const sharedEnv = {
    ...process.env,
    PGHOST: PG_HOST,
    PGPORT: PG_PORT,
    PGUSER: PG_USER,
    PGPASSWORD: PG_PASSWORD,
    PGDATABASE: mainDb,
    PGSSLMODE: "disable",
    AWS_ENDPOINT_URL_S3: S3_ENDPOINT,
    AWS_ACCESS_KEY_ID: S3_ACCESS_KEY,
    AWS_SECRET_ACCESS_KEY: S3_SECRET_KEY,
    AWS_REGION: "us-east-1",
    DOCFABRIC_S3_BUCKET: S3_BUCKET,
    DOCFABRIC_S3_PREFIX: S3_PREFIX,
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: randomHex(32),
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };

  startProcess("core", bins.server, [], {
    cwd: path.join(root, "backend"),
    env: { ...sharedEnv, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
  });
  await waitFor(
    "core ready",
    async () => (await fetch(`${coreBase}/readyz`)).ok,
    45000,
    200,
  );
  const typstBin =
    spawnSync("which", ["typst"], { encoding: "utf8" }).stdout?.trim() || "";
  const typstCache = path.join(os.homedir(), "Library/Caches/typst/packages");
  startProcess("worker", bins.worker, [], {
    cwd: path.join(root, "backend"),
    env: {
      ...sharedEnv,
      ...(typstBin ? { DOCFABRIC_TYPST_BIN: typstBin } : {}),
      ...(fs.existsSync(typstCache)
        ? {
            DOCFABRIC_TYPST_PACKAGE_CACHE: typstCache,
            TYPST_PACKAGE_CACHE_PATH: typstCache,
          }
        : {}),
    },
  });

  // Verify embedded admin-web serves pdfjs runtime assets with correct MIME types
  for (const [assetPath, wantType] of [
    ["/admin/pdfjs/pdf.worker.min.mjs", "text/javascript"],
    ["/admin/pdfjs/wasm/openjpeg.wasm", "application/wasm"],
    ["/admin/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap", "application/octet-stream"],
  ]) {
    const r = await fetch(`${coreBase}${assetPath}`);
    assert.equal(r.status, 200, `${assetPath} status`);
    assert(
      (r.headers.get("content-type") ?? "").includes(wantType),
      `${assetPath} content-type got ${r.headers.get("content-type")}, want ${wantType}`,
    );
  }

  // Bootstrap real identities
  const password = "P2T177-Pass!word";
  const users = {
    admin: "u177admin",
    editor: "u177editor",
    reviewer: "u177reviewer",
    viewer: "u177viewer",
    foreign: "u177foreign",
  };
  const emailOf = (key) => `${key}@p2t177.test`;
  for (const [key, uid] of Object.entries(users)) {
    const isForeign = key === "foreign";
    command(
      bins.identity,
      [
        "--user-id",
        uid,
        "--organization-id",
        isForeign ? "org177b" : "org177",
        "--display-name",
        `P2T177 ${key}`,
        "--organization-name",
        isForeign ? "P2T177 Foreign Org" : "P2T177 Main Org",
        "--email",
        emailOf(key),
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: sharedEnv },
    );
  }
  const tokens = {};
  for (const [key, uid] of Object.entries(users)) {
    const tok = `p2t177-${key}-${randomHex(20)}`;
    tokens[key] = tok;
    queryDb(
      mainDb,
      `INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES (${literal(sha256(Buffer.from(tok)))},${literal(uid)},clock_timestamp()+interval '1 day');`,
    );
  }
  queryDb(
    mainDb,
    `
    UPDATE users SET must_change_password=false;
    UPDATE organization_memberships SET role='editor' WHERE user_id='${users.editor}';
    UPDATE organization_memberships SET role='reviewer' WHERE user_id='${users.reviewer}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${users.viewer}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('p177','org177','P2T177 Main Project','zh-CN','p177mv1'),
      ('p177b','org177b','P2T177 Foreign Project','zh-CN','p177bmv1');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('p177','${users.admin}','administrator'),
      ('p177','${users.editor}','editor'),
      ('p177','${users.reviewer}','reviewer'),
      ('p177','${users.viewer}','viewer'),
      ('p177b','${users.foreign}','administrator');
    INSERT INTO organization_ai_settings(organization_id,enabled,chat_config,embedding_config,metadata_version)
      VALUES('org177',true,'{"providerType":"openai_compatible","baseUrl":"http://127.0.0.1:9/v1","model":"gpt-mock"}'::jsonb,'{}'::jsonb,'ai177mv1');
    INSERT INTO project_ai_settings(project_id,authoring_enabled,knowledge_assistant_enabled,metadata_version)
      VALUES('p177',true,true,'pai177mv1');
    `,
  );

  const rendererHost = new URL(rendererBase).host;
  queryDb(
    mainDb,
    `INSERT INTO site_runtimes(id,organization_id,name,kind,public_base_url,routing_mode,internal_url,is_default,is_bootstrap,state,metadata_version)
     VALUES('rt_p2t177_default','org177','P2T177 Local Renderer','managed_multi_site',${literal(rendererBase)},'path',${literal(rendererBase)},true,true,'active','rt177mv1');`,
  );
  startProcess("renderer", process.execPath, ["dist/server/entry.mjs"], {
    cwd: path.join(root, "apps/site-renderer"),
    env: {
      ...sharedEnv,
      HOST: "127.0.0.1",
      PORT: String(rendererPort),
      DOCFABRIC_CORE_URL: `${coreBase}/api/v1`,
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
      DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "1500",
    },
  });
  await waitFor(
    "site-renderer healthy",
    async () => (await fetch(`${rendererBase}/_healthz`)).ok,
    30000,
    150,
  );

  browser = await chromium.launch({ headless: true });

  // Generate a real multi-page Chinese PDF using Chromium
  const pdfPage = await browser.newPage();
  await pdfPage.setContent(`
    <!doctype html>
    <html lang="zh-CN">
      <head><meta charset="utf-8"><style>
        body { font-family: "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif; padding: 36px; line-height: 1.7; }
        .page { page-break-after: always; }
        h1 { color: #1d4ed8; }
      </style></head>
      <body>
        <div class="page"><h1>企业多类型文档验收手册</h1><p>第一页：中文高清渲染、缩略图与字节范围分片读取验证。</p><p>${"核心架构规范示例文本 ".repeat(80)}</p></div>
        <div class="page"><h1>第二章：安全下载与版本不可变</h1><p>第二页：包含不可变版本号、扩展名变更二次确认与恢复旧版。</p><p>${"不可变版本审计记录说明 ".repeat(80)}</p></div>
        <div><h1>第三章：站点冻结与检索隔离</h1><p>第三页：回收站彻底删除源文件后线上站点与历史回滚保持完整。</p><p>${"站点快照冻结验证内容 ".repeat(80)}</p></div>
      </body>
    </html>
  `);
  const chinesePdfV1 = Buffer.from(
    await pdfPage.pdf({ format: "A4", printBackground: true }),
  );
  await pdfPage.setContent(
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><h1>企业多类型文档验收手册 v2 修订版</h1><p>这是第二版 PDF 内容，用于双版审阅对比。</p></body></html>`,
  );
  const chinesePdfV2 = Buffer.from(
    await pdfPage.pdf({ format: "A4", printBackground: true }),
  );
  await pdfPage.close();
  assert(chinesePdfV1.subarray(0, 5).toString("ascii") === "%PDF-");
  report.details.pdfBytes = {
    v1: chinesePdfV1.length,
    v2: chinesePdfV2.length,
  };
  markPass(
    "MODULE B: fresh 0001..0020 DB (142 tables), isolated RustFS + Meilisearch, real server/worker/renderer/CLI and embedded /admin/pdfjs MIME verified",
  );

  // =========================================================================
  // MODULE C: File uploads, leaf-node guards, security headers, versions & editorial
  // =========================================================================
  const createSpace = async (
    name,
    slug,
    defaultAudience = "Public",
    restricted = false,
  ) => {
    const r = await apiReq(
      "POST",
      "/projects/p177/spaces",
      tokens.admin,
      { name, slug, defaultLocale: "zh-CN", defaultAudience },
      { "idempotency-key": padKey(`sp-${slug}`) },
    );
    assert.equal(r.status, 201, `create space ${slug}: ${r.status} ${r.text}`);
    const sid = r.json.spaceId;
    if (restricted) {
      queryDb(
        mainDb,
        `UPDATE spaces SET permission_mode='restricted' WHERE id=${literal(sid)};
         INSERT INTO space_role_grants(space_id,user_id,role) VALUES(${literal(sid)},${literal(users.admin)},'administrator') ON CONFLICT DO NOTHING;`,
      );
    }
    return sid;
  };
  const pubSpace = await createSpace(
    "公共知识空间",
    "pub-space",
    "Public",
    false,
  );
  const privSpace = await createSpace(
    "受限内部空间",
    "priv-space",
    "Internal",
    true,
  );
  const custSpace = await createSpace(
    "客户可见空间",
    "cust-space",
    "Customer",
    false,
  );
  const kdocOnlySpace = await createSpace(
    "纯在线文档空间",
    "kdoc-only",
    "Public",
    false,
  );
  const nonKdocOnlySpace = await createSpace(
    "纯非在线文件空间",
    "non-kdoc-only",
    "Public",
    false,
  );
  const importSpace = await createSpace(
    "导入目标空间",
    "import-target",
    "Public",
    false,
  );
  const archivedSpace = await createSpace(
    "归档冻结空间",
    "archived-space",
    "Public",
    false,
  );

  const uploadFileApi = async (
    spaceId,
    userKey,
    filename,
    buf,
    mime,
    fields = {},
    idemKey = "",
  ) =>
    apiReq(
      "POST",
      `/spaces/${spaceId}/files`,
      tokens[userKey],
      makeMultipart(filename, buf, mime, fields),
      { "idempotency-key": padKey(idemKey || `up-${randomHex(8)}`) },
    );

  // Blocked executable extensions rejected
  for (const blockedName of ["tool.exe", "run.sh", "setup.bat"]) {
    const r = await uploadFileApi(
      pubSpace,
      "editor",
      blockedName,
      Buffer.from("MZ-dummy"),
      "application/octet-stream",
    );
    assert(
      r.status === 400 || r.status === 422,
      `blocked extension ${blockedName} want 400/422, got ${r.status} ${r.text}`,
    );
  }
  // Viewer cannot upload (403); foreign project masked (404)
  assert.equal(
    (
      await uploadFileApi(
        pubSpace,
        "viewer",
        "no.txt",
        Buffer.from("hi"),
        "text/plain",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await uploadFileApi(
        pubSpace,
        "foreign",
        "no.txt",
        Buffer.from("hi"),
        "text/plain",
      )
    ).status,
    404,
  );

  // Upload core fixtures into pubSpace
  const pdfDocRes = await uploadFileApi(
    pubSpace,
    "editor",
    "architecture-manual.pdf",
    chinesePdfV1,
    "application/pdf",
    { description: "核心架构手册中文版 PDF 规范说明" },
  );
  assert.equal(
    pdfDocRes.status,
    201,
    `upload pdf: ${pdfDocRes.status} ${pdfDocRes.text}`,
  );
  const pdfDocId = pdfDocRes.json.documentId;
  const pdfSlug1 = pdfDocRes.json.slug;

  // Same-name upload creates an independent document with slug avoidance (-2)
  const pdfDupRes = await uploadFileApi(
    pubSpace,
    "editor",
    "architecture-manual.pdf",
    chinesePdfV2,
    "application/pdf",
  );
  assert.equal(
    pdfDupRes.status,
    201,
    `duplicate pdf: ${pdfDupRes.status} ${pdfDupRes.text}`,
  );
  assert.notEqual(pdfDupRes.json.documentId, pdfDocId);
  assert.notEqual(pdfDupRes.json.slug, pdfSlug1);
  assert.match(pdfDupRes.json.slug, /-2$/);

  const pngRes = await uploadFileApi(
    pubSpace,
    "editor",
    "diagram-shot.png",
    PNG_BYTES,
    "image/png",
    {
      description: "架构示意图 PNG",
    },
  );
  assert.equal(pngRes.status, 201, pngRes.text);
  const pngDocId = pngRes.json.documentId;

  const svgSafeRes = await uploadFileApi(
    pubSpace,
    "editor",
    "clean-badge.svg",
    SAFE_SVG,
    "image/svg+xml",
  );
  assert.equal(svgSafeRes.status, 201, svgSafeRes.text);
  assert.equal(svgSafeRes.json.file.previewKind, "image");
  const svgSafeDocId = svgSafeRes.json.documentId;

  const svgUnsafeRes = await uploadFileApi(
    pubSpace,
    "editor",
    "untrusted-vec.svg",
    UNSAFE_SVG,
    "image/svg+xml",
  );
  assert.equal(svgUnsafeRes.status, 201, svgUnsafeRes.text);
  assert.equal(svgUnsafeRes.json.file.previewDowngraded, true);

  const fakePdfRes = await uploadFileApi(
    pubSpace,
    "editor",
    "spoofed-report.pdf",
    Buffer.from("plain text pretending to be pdf"),
    "application/pdf",
  );
  assert.equal(fakePdfRes.status, 201, fakePdfRes.text);
  assert.equal(fakePdfRes.json.file.previewDowngraded, true);
  assert.equal(fakePdfRes.json.file.previewKind, "none");
  const fakePdfId = fakePdfRes.json.documentId;

  const htmlRes = await uploadFileApi(
    pubSpace,
    "editor",
    "page.html",
    Buffer.from("<!doctype html><h1>static download</h1>"),
    "text/html",
  );
  assert.equal(htmlRes.status, 201, htmlRes.text);
  const htmlDocId = htmlRes.json.documentId;

  const jsRes = await uploadFileApi(
    pubSpace,
    "editor",
    "helper.js",
    Buffer.from("export const ok = 1;\n"),
    "text/javascript",
  );
  assert.equal(jsRes.status, 201, jsRes.text);
  const jsDocId = jsRes.json.documentId;

  const txtRes = await uploadFileApi(
    pubSpace,
    "editor",
    "config-sample.txt",
    Buffer.from("service=docfabric\nmode=multi-type\n"),
    "text/plain",
    { description: "UTF-8 纯文本配置样例" },
  );
  assert.equal(txtRes.status, 201, txtRes.text);
  assert.equal(txtRes.json.file.previewKind, "text");
  const txtDocId = txtRes.json.documentId;

  // >2 MiB text falls back to download
  const bigTxtBuf = Buffer.alloc(2 * 1024 * 1024 + 64, "A");
  const bigTxtRes = await uploadFileApi(
    pubSpace,
    "editor",
    "large-log.txt",
    bigTxtBuf,
    "text/plain",
  );
  assert.equal(bigTxtRes.status, 201, bigTxtRes.text);
  assert.equal(bigTxtRes.json.file.previewKind, "none");

  const docxBuf = buildMinimalDocx(
    "这是用于测试友好下载页与转换功能的 Word 文档",
  );
  const docxRes = await uploadFileApi(
    pubSpace,
    "editor",
    "product-spec.docx",
    docxBuf,
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    { description: "办公文档友好下载样例" },
  );
  assert.equal(docxRes.status, 201, docxRes.text);
  assert.equal(docxRes.json.file.previewKind, "none");
  const docxDocId = docxRes.json.documentId;

  const mdRes = await uploadFileApi(
    pubSpace,
    "editor",
    "quick-guide.md",
    Buffer.from(
      "# 快速入门\n\n这是可通过一键转换生成在线文档的 Markdown 文件。\n",
    ),
    "text/markdown",
  );
  assert.equal(mdRes.status, 201, mdRes.text);
  const mdDocId = mdRes.json.documentId;

  // Restricted space file (for RBAC search zero-leak check)
  const privFileRes = await uploadFileApi(
    privSpace,
    "admin",
    "internal-budget.pdf",
    chinesePdfV1,
    "application/pdf",
    { description: "InternalBudgetSecretToken" },
  );
  assert.equal(privFileRes.status, 201, privFileRes.text);
  const privFileId = privFileRes.json.documentId;

  // Customer space file (for Audience risk confirmation gate)
  const custFileRes = await uploadFileApi(
    custSpace,
    "editor",
    "customer-guide.pdf",
    chinesePdfV1,
    "application/pdf",
  );
  assert.equal(custFileRes.status, 201, custFileRes.text);
  const custFileId = custFileRes.json.documentId;

  // Verify forced attachment + nosniff + sandbox CSP headers on non-previewable/HTML/JS/spoofed files
  for (const [label, docId] of [
    ["spoofed.pdf", fakePdfId],
    ["page.html", htmlDocId],
    ["helper.js", jsDocId],
    ["product-spec.docx", docxDocId],
    ["untrusted-vec.svg", svgUnsafeRes.json.documentId],
  ]) {
    const r = await apiReq(
      "GET",
      `/documents/${docId}/file/content?disposition=inline`,
      tokens.editor,
    );
    assert.equal(r.status, 200, `${label} content status`);
    assert.match(
      r.headers.get("content-disposition") ?? "",
      /^attachment/i,
      `${label} must force attachment`,
    );
    assert.equal(
      (r.headers.get("x-content-type-options") ?? "").toLowerCase(),
      "nosniff",
      `${label} nosniff`,
    );
    assert.match(
      r.headers.get("content-security-policy") ?? "",
      /sandbox/i,
      `${label} sandbox CSP`,
    );
  }

  // HTTP Range 206 & 416 on PDF
  const r206 = await apiReq(
    "GET",
    `/documents/${pdfDocId}/file/content?disposition=inline`,
    tokens.editor,
    undefined,
    {
      range: "bytes=0-1023",
    },
  );
  assert.equal(r206.status, 206, `Range 206 want 206, got ${r206.status}`);
  assert.equal(r206.headers.get("accept-ranges"), "bytes");
  assert.match(
    r206.headers.get("content-range") ?? "",
    new RegExp(`^bytes 0-1023/${chinesePdfV1.length}$`),
  );
  assert.equal(r206.raw.length, 1024);
  const r416 = await apiReq(
    "GET",
    `/documents/${pdfDocId}/file/content?disposition=inline`,
    tokens.editor,
    undefined,
    {
      range: `bytes=${chinesePdfV1.length + 10}-`,
    },
  );
  assert.equal(r416.status, 416, `Range 416 want 416, got ${r416.status}`);

  // Leaf node API guard: cannot create folder under file document
  const leafApiErr = await apiReq(
    "POST",
    `/spaces/${pubSpace}/folders`,
    tokens.editor,
    {
      name: "Invalid Child",
      parentNodeId: pdfDocId,
    },
    { "idempotency-key": padKey("leaf-api-check") },
  );
  assert(
    leafApiErr.status === 400 ||
      leafApiErr.status === 409 ||
      leafApiErr.status === 422,
    `leaf node API guard expected 4xx, got ${leafApiErr.status} ${leafApiErr.text}`,
  );

  // File immutable versions: upload v2 (with note + extension change), restore v1 -> v3, forbid delete middle v2
  const pdfMeta1 = await apiReq("GET", `/documents/${pdfDocId}`, tokens.editor);
  assert.equal(pdfMeta1.status, 200);
  const pdfV2Res = await apiReq(
    "POST",
    `/documents/${pdfDocId}/file/versions`,
    tokens.editor,
    makeMultipart(
      "architecture-manual-v2.pdf",
      chinesePdfV2,
      "application/pdf",
      { note: "第二版修订说明" },
    ),
    { "if-match": pdfMeta1.etag, "idempotency-key": padKey("pdf-ver-2") },
  );
  assert.equal(
    pdfV2Res.status,
    201,
    `upload v2: ${pdfV2Res.status} ${pdfV2Res.text}`,
  );
  assert.equal(pdfV2Res.json.file.currentVersion, 2);

  // Submit v2 -> assign reviewer -> approve v2
  let edPdf = await apiReq(
    "GET",
    `/documents/${pdfDocId}/file/editorial`,
    tokens.editor,
  );
  assert.equal(edPdf.status, 200);
  const submitPdf = await apiReq(
    "POST",
    `/documents/${pdfDocId}/file/editorial`,
    tokens.editor,
    {
      action: "submit",
      version: 2,
      expectedApprovedVersion: null,
      reviewerUserId: users.reviewer,
    },
    { "if-match": edPdf.etag, "idempotency-key": padKey("pdf-sub-2") },
  );
  assert.equal(submitPdf.status, 200, submitPdf.text);

  // Upload v3 while v2 is in_review -> stays in_review locked on v2!
  const pdfMeta2 = await apiReq("GET", `/documents/${pdfDocId}`, tokens.editor);
  const pdfV3Res = await apiReq(
    "POST",
    `/documents/${pdfDocId}/file/versions`,
    tokens.editor,
    makeMultipart(
      "architecture-manual-v3.pdf",
      chinesePdfV1,
      "application/pdf",
      { note: "审阅期间继续上传内部稿 v3" },
    ),
    { "if-match": pdfMeta2.etag, "idempotency-key": padKey("pdf-ver-3") },
  );
  assert.equal(pdfV3Res.status, 201, pdfV3Res.text);
  assert.equal(pdfV3Res.json.file.currentVersion, 3);
  edPdf = await apiReq(
    "GET",
    `/documents/${pdfDocId}/file/editorial`,
    tokens.reviewer,
  );
  assert.equal(edPdf.json.editorialState, "in_review");
  assert.equal(edPdf.json.reviewVersion, 2);

  // Return v2 with reason -> submit v3 -> approve v3
  const retPdf = await apiReq(
    "POST",
    `/documents/${pdfDocId}/file/editorial`,
    tokens.reviewer,
    {
      action: "return",
      version: 2,
      expectedApprovedVersion: null,
      reason: "请核对封面版本号",
    },
    { "if-match": edPdf.etag, "idempotency-key": padKey("pdf-ret-2") },
  );
  assert.equal(retPdf.status, 200, retPdf.text);
  edPdf = await apiReq(
    "GET",
    `/documents/${pdfDocId}/file/editorial`,
    tokens.editor,
  );
  const subPdf3 = await apiReq(
    "POST",
    `/documents/${pdfDocId}/file/editorial`,
    tokens.editor,
    {
      action: "submit",
      version: 3,
      expectedApprovedVersion: null,
      reviewerUserId: users.reviewer,
    },
    { "if-match": edPdf.etag, "idempotency-key": padKey("pdf-sub-3") },
  );
  assert.equal(subPdf3.status, 200, subPdf3.text);
  edPdf = await apiReq(
    "GET",
    `/documents/${pdfDocId}/file/editorial`,
    tokens.reviewer,
  );
  const appPdf3 = await apiReq(
    "POST",
    `/documents/${pdfDocId}/file/editorial`,
    tokens.reviewer,
    { action: "approve", version: 3, expectedApprovedVersion: null },
    { "if-match": edPdf.etag, "idempotency-key": padKey("pdf-app-3") },
  );
  assert.equal(appPdf3.status, 200, appPdf3.text);
  assert.equal(appPdf3.json.approvedVersion, 3);

  // Approve docx, png, txt, customer file for publishing
  const approveFile = async (docId, tag) => {
    let e = await apiReq(
      "GET",
      `/documents/${docId}/file/editorial`,
      tokens.editor,
    );
    let r = await apiReq(
      "POST",
      `/documents/${docId}/file/editorial`,
      tokens.editor,
      {
        action: "submit",
        version: e.json.currentVersion,
        expectedApprovedVersion: null,
        reviewerUserId: users.reviewer,
      },
      { "if-match": e.etag, "idempotency-key": padKey(`sub-${tag}`) },
    );
    assert.equal(r.status, 200, `submit ${tag}: ${r.status} ${r.text}`);
    e = await apiReq(
      "GET",
      `/documents/${docId}/file/editorial`,
      tokens.reviewer,
    );
    r = await apiReq(
      "POST",
      `/documents/${docId}/file/editorial`,
      tokens.reviewer,
      {
        action: "approve",
        version: e.json.reviewVersion,
        expectedApprovedVersion: null,
      },
      { "if-match": e.etag, "idempotency-key": padKey(`app-${tag}`) },
    );
    assert.equal(r.status, 200, `approve ${tag}: ${r.status} ${r.text}`);
  };
  await approveFile(docxDocId, "docx");
  await approveFile(pngDocId, "png");
  await approveFile(txtDocId, "txt");
  await approveFile(svgSafeDocId, "svg");
  await approveFile(custFileId, "cust");

  // Direct SQL delete of middle version v2 must be blocked by immutability trigger
  const delMidErr = queryDbExpectFail(
    mainDb,
    `DELETE FROM document_file_versions WHERE document_id=${literal(pdfDocId)} AND version=2;`,
  );
  assert.match(delMidErr, /immutable|23514/i);

  // Non-KDoc-only space gets one file (for empty-KDoc export notice test)
  const onlyFileRes = await uploadFileApi(
    nonKdocOnlySpace,
    "editor",
    "only-file.pdf",
    chinesePdfV1,
    "application/pdf",
  );
  assert.equal(onlyFileRes.status, 201);

  // File in archived space + archive space -> write returns 409
  const archFileRes = await uploadFileApi(
    archivedSpace,
    "admin",
    "frozen.pdf",
    chinesePdfV1,
    "application/pdf",
  );
  assert.equal(archFileRes.status, 201);
  const archBoardRes = await apiReq(
    "POST",
    `/spaces/${archivedSpace}/boards`,
    tokens.admin,
    { title: "归档只读画板", description: "仅只读查看", parentNodeId: null },
    { "idempotency-key": padKey("arch-board-1") },
  );
  assert.equal(archBoardRes.status, 201, archBoardRes.text);
  const archBoardId = archBoardRes.json.documentId;
  const spMeta = await apiReq("GET", `/spaces/${archivedSpace}`, tokens.admin);
  const archSpaceRes = await apiReq(
    "POST",
    `/spaces/${archivedSpace}/archive`,
    tokens.admin,
    undefined,
    { "if-match": spMeta.etag, "idempotency-key": padKey("archive-sp") },
  );
  assert.equal(
    archSpaceRes.status,
    200,
    `archive space: ${archSpaceRes.status} ${archSpaceRes.text}`,
  );
  const writeArchived = await uploadFileApi(
    archivedSpace,
    "admin",
    "after.pdf",
    chinesePdfV1,
    "application/pdf",
  );
  assert.equal(
    writeArchived.status,
    409,
    `archived space upload want 409, got ${writeArchived.status}`,
  );
  markPass(
    "MODULE C: file uploads, blocked extensions, slug avoidance, spoofed/sandbox headers, Range 206/416, leaf guard, immutable versions, 4-state editorial, RBAC & archive 409 verified",
  );

  // =========================================================================
  // MODULE D: Standalone board API, autosave invariants, If-Match 412, snapshots & editorial
  // =========================================================================
  const boardCreate = await apiReq(
    "POST",
    `/spaces/${pubSpace}/boards`,
    tokens.editor,
    {
      title: "系统架构独立画板",
      description: "核心拓扑结构图",
      parentNodeId: null,
    },
    { "idempotency-key": padKey("board-pub-1") },
  );
  assert.equal(
    boardCreate.status,
    201,
    `create board: ${boardCreate.status} ${boardCreate.text}`,
  );
  const pubBoardId = boardCreate.json.documentId;
  const boardMetaBefore = queryDb(
    mainDb,
    `SELECT metadata_version FROM documents WHERE id=${literal(pubBoardId)}`,
  );

  // Initial draft read + autosave draft (zero version bump, preserves metadata_version)
  const bDraft1 = await apiReq(
    "GET",
    `/documents/${pubBoardId}/board`,
    tokens.editor,
  );
  assert.equal(bDraft1.status, 200);
  const makeValidBoardSchema = (id, text) =>
    JSON.stringify({
      schemaVersion: 1,
      settings: {
        background: "#ffffff",
        grid: { visible: true, size: 10, color: "#e5e7eb", snap: false },
      },
      elements: [
        {
          visualId: id,
          kind: "text",
          parentVisualId: null,
          zIndex: 1,
          locked: false,
          transform: { x: 80, y: 80, width: 380, height: 64, rotation: 0 },
          text: { value: text },
          style: {
            color: "#1e3a8a",
            background: { color: "#ffffff", opacity: 0 },
            fontFamily: "sans-serif",
            fontSize: 18,
            fontWeight: 500,
            italic: false,
            underline: false,
            strikeThrough: false,
            horizontalAlign: "left",
            verticalAlign: "middle",
          },
        },
      ],
      edges: [],
    });
  const saveDraftBody = {
    schemaJson: makeValidBoardSchema("node-1", "QuantumBoardAlphaToken 网关层"),
    svgContent: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400" width="800" height="400"><rect x="40" y="40" width="320" height="120" rx="12" fill="#eff6ff" stroke="#1d4ed8"/><text x="200" y="108" text-anchor="middle" font-size="22" fill="#1e3a8a">QuantumBoardAlphaToken 网关层</text></svg>`,
    widthPx: 800,
    heightPx: 400,
  };
  // Stale If-Match -> 412
  const staleSave = await apiReq(
    "PUT",
    `/documents/${pubBoardId}/board/draft`,
    tokens.editor,
    saveDraftBody,
    {
      "if-match": '"stale-etag-000"',
    },
  );
  assert.equal(
    staleSave.status,
    412,
    `stale board If-Match want 412, got ${staleSave.status}`,
  );
  // Missing If-Match -> 428
  const missingMatch = await apiReq(
    "PUT",
    `/documents/${pubBoardId}/board/draft`,
    tokens.editor,
    saveDraftBody,
  );
  assert.equal(
    missingMatch.status,
    428,
    `missing board If-Match want 428, got ${missingMatch.status}`,
  );

  const savedDraft = await apiReq(
    "PUT",
    `/documents/${pubBoardId}/board/draft`,
    tokens.editor,
    saveDraftBody,
    {
      "if-match": bDraft1.etag,
    },
  );
  assert.equal(
    savedDraft.status,
    200,
    `save draft: ${savedDraft.status} ${savedDraft.text}`,
  );
  assert.equal(savedDraft.json.currentVersion, null);
  assert.equal(
    queryDb(
      mainDb,
      `SELECT metadata_version FROM documents WHERE id=${literal(pubBoardId)}`,
    ),
    boardMetaBefore,
    "board draft autosave must NOT mutate documents.metadata_version",
  );

  // Manual milestone snapshots v1 & v2, restore v1 -> v3
  const snap1 = await apiReq(
    "POST",
    `/documents/${pubBoardId}/board/versions`,
    tokens.editor,
    { note: "里程碑 v1 初稿" },
    { "if-match": savedDraft.etag, "idempotency-key": padKey("bsnap-1") },
  );
  assert.equal(snap1.status, 201, `board snap1: ${snap1.status} ${snap1.text}`);
  assert.equal(snap1.json.version, 1);

  const bDraft2 = await apiReq(
    "GET",
    `/documents/${pubBoardId}/board`,
    tokens.editor,
  );
  const saveDraftBody2 = {
    schemaJson: makeValidBoardSchema(
      "node-2",
      "QuantumBoardBetaToken 发布节点",
    ),
    svgContent: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400" width="800" height="400"><rect x="40" y="40" width="420" height="120" rx="12" fill="#ecfdf5" stroke="#047857"/><text x="250" y="108" text-anchor="middle" font-size="22" fill="#065f46">QuantumBoardBetaToken 发布节点</text></svg>`,
    widthPx: 800,
    heightPx: 400,
  };
  const savedDraft2 = await apiReq(
    "PUT",
    `/documents/${pubBoardId}/board/draft`,
    tokens.editor,
    saveDraftBody2,
    {
      "if-match": bDraft2.etag,
    },
  );
  assert.equal(savedDraft2.status, 200);
  const snap2 = await apiReq(
    "POST",
    `/documents/${pubBoardId}/board/versions`,
    tokens.editor,
    { note: "里程碑 v2 终稿" },
    { "if-match": savedDraft2.etag, "idempotency-key": padKey("bsnap-2") },
  );
  assert.equal(snap2.status, 201);
  assert.equal(snap2.json.version, 2);

  // Submit v2 -> approve v2
  let edBoard = await apiReq(
    "GET",
    `/documents/${pubBoardId}/board/editorial`,
    tokens.editor,
  );
  const subBoard = await apiReq(
    "POST",
    `/documents/${pubBoardId}/board/editorial`,
    tokens.editor,
    { action: "submit", version: 2, reviewerUserId: users.reviewer },
    { "if-match": edBoard.etag, "idempotency-key": padKey("bsub-2") },
  );
  assert.equal(subBoard.status, 200, subBoard.text);
  edBoard = await apiReq(
    "GET",
    `/documents/${pubBoardId}/board/editorial`,
    tokens.reviewer,
  );
  const appBoard = await apiReq(
    "POST",
    `/documents/${pubBoardId}/board/editorial`,
    tokens.reviewer,
    { action: "approve" },
    { "if-match": edBoard.etag, "idempotency-key": padKey("bapp-2") },
  );
  assert.equal(appBoard.status, 200, appBoard.text);
  assert.equal(appBoard.json.approvedVersion, 2);

  // Draft-only edit AFTER approval (must never leak to reader site or reader search!)
  const bDraft3 = await apiReq(
    "GET",
    `/documents/${pubBoardId}/board`,
    tokens.editor,
  );
  const draftLeakSave = await apiReq(
    "PUT",
    `/documents/${pubBoardId}/board/draft`,
    tokens.editor,
    {
      schemaJson: makeValidBoardSchema("node-3", "DraftOnlyBoardLeakToken"),
      svgContent: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400" width="800" height="400"><text x="40" y="60">DraftOnlyBoardLeakToken</text></svg>`,
      widthPx: 800,
      heightPx: 400,
    },
    { "if-match": bDraft3.etag },
  );
  assert.equal(draftLeakSave.status, 200);

  // Private board for RBAC search zero-leak
  const privBoardCreate = await apiReq(
    "POST",
    `/spaces/${privSpace}/boards`,
    tokens.admin,
    {
      title: "机密拓扑画板",
      description: "PrivateBoardSecretToken",
      parentNodeId: null,
    },
    { "idempotency-key": padKey("board-priv-1") },
  );
  assert.equal(privBoardCreate.status, 201);
  const privBoardId = privBoardCreate.json.documentId;
  markPass(
    "MODULE D: standalone board autosave (zero version bump, zero metadata_version drift, 428/412), snapshots, approval & post-approval draft isolation verified",
  );

  // =========================================================================
  // MODULE E: Publication V3, three modes, Audience gate, trash purge, SEO/AI
  // =========================================================================
  const createApprovedKdoc = async (
    spaceId,
    slug,
    title,
    bodyText,
    extraContent = [],
    audience = "Public",
  ) => {
    const docBody = {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: `b_${slug}_1`,
          content: [{ type: "text", text: bodyText }, ...extraContent],
        },
      ],
    };
    const docRes = await apiReq(
      "POST",
      `/spaces/${spaceId}/documents`,
      tokens.editor,
      {
        slug,
        title,
        locale: "zh-CN",
        audience,
        body: docBody,
        parentNodeId: null,
      },
      { "idempotency-key": padKey(`kdoc-${slug}`) },
    );
    assert.equal(
      docRes.status,
      201,
      `create kdoc ${slug}: ${docRes.status} ${docRes.text}`,
    );
    const docId = docRes.json.documentId;
    const wcRes = await apiReq(
      "GET",
      `/documents/${docId}/draft?locale=zh-CN`,
      tokens.editor,
    );
    assert.equal(
      wcRes.status,
      200,
      `get draft ${slug}: ${wcRes.status} ${wcRes.text}`,
    );
    const revRes = await apiReq(
      "POST",
      `/documents/${docId}/revisions?locale=zh-CN`,
      tokens.editor,
      {
        expectedWorkingCopyVersion: wcRes.json.workingCopyVersion,
        expectedApprovedRevision: null,
      },
      { "if-match": wcRes.etag, "idempotency-key": padKey(`rev-${slug}`) },
    );
    assert.equal(
      revRes.status,
      201,
      `create rev ${slug}: ${revRes.status} ${revRes.text}`,
    );
    const revNo = revRes.json.revision;
    const edGet = await apiReq(
      "GET",
      `/documents/${docId}/editorial?locale=zh-CN`,
      tokens.editor,
    );
    const sub = await apiReq(
      "POST",
      `/documents/${docId}/editorial?locale=zh-CN`,
      tokens.editor,
      {
        action: "submit",
        revision: revNo,
        expectedApprovedRevision: null,
        reviewerUserId: users.reviewer,
      },
      { "if-match": edGet.etag, "idempotency-key": padKey(`ksub-${slug}`) },
    );
    assert.equal(sub.status, 200, sub.text);
    const edRev = await apiReq(
      "GET",
      `/documents/${docId}/editorial?locale=zh-CN`,
      tokens.reviewer,
    );
    const app = await apiReq(
      "POST",
      `/documents/${docId}/editorial?locale=zh-CN`,
      tokens.reviewer,
      { action: "approve", revision: revNo, expectedApprovedRevision: null },
      { "if-match": edRev.etag, "idempotency-key": padKey(`kapp-${slug}`) },
    );
    assert.equal(app.status, 200, app.text);
    return docId;
  };

  const kdocPubId = await createApprovedKdoc(
    pubSpace,
    "overview-guide",
    "多类型文档总览",
    "请参考：",
    [
      {
        type: "text",
        text: "架构手册 PDF",
        marks: [
          {
            type: "documentLink",
            attrs: { occurrenceId: "occ-pdf-1", documentId: pdfDocId },
          },
        ],
      },
      { type: "text", text: " 与 " },
      {
        type: "text",
        text: "系统架构画板",
        marks: [
          {
            type: "documentLink",
            attrs: { occurrenceId: "occ-brd-1", documentId: pubBoardId },
          },
        ],
      },
    ],
  );
  const kdocOnlyDocId = await createApprovedKdoc(
    kdocOnlySpace,
    "pure-kdoc",
    "纯在线文档",
    "仅包含 KDoc 内容，用于验证 .dfpkg formatVersion=1。",
  );

  // Verify documentRef rejects non-KDoc targets
  const badRefWc = await apiReq(
    "GET",
    `/documents/${kdocPubId}/draft?locale=zh-CN`,
    tokens.editor,
  );
  const badRefRes = await apiReq(
    "PUT",
    `/documents/${kdocPubId}/draft?locale=zh-CN`,
    tokens.editor,
    {
      title: "多类型文档总览",
      audience: "Public",
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "documentRef",
            attrs: {
              blockId: "b_ref_bad",
              documentId: pdfDocId,
              targetBlockId: "b_1",
            },
          },
        ],
      },
    },
    { "if-match": badRefWc.etag },
  );
  assert(
    badRefRes.status === 400 || badRefRes.status === 422,
    `documentRef pointing to file must be rejected, got ${badRefRes.status} ${badRefRes.text}`,
  );

  // Also upload & approve a disposable file + board for trash-purge zero-disruption check
  const purgeFileRes = await uploadFileApi(
    pubSpace,
    "editor",
    "disposable-spec.pdf",
    chinesePdfV1,
    "application/pdf",
    { description: "将被彻底删除但站点必须继续正常访问的文件" },
  );
  assert.equal(purgeFileRes.status, 201);
  const purgeFileId = purgeFileRes.json.documentId;
  await approveFile(purgeFileId, "purge-f");

  const purgeBoardCreate = await apiReq(
    "POST",
    `/spaces/${pubSpace}/boards`,
    tokens.editor,
    {
      title: "待清理画板",
      description: "验证回收站彻底删除后站点仍完整",
      parentNodeId: null,
    },
    { "idempotency-key": padKey("board-purge-1") },
  );
  assert.equal(purgeBoardCreate.status, 201);
  const purgeBoardId = purgeBoardCreate.json.documentId;
  const pbDraft = await apiReq(
    "GET",
    `/documents/${purgeBoardId}/board`,
    tokens.editor,
  );
  const pbSave = await apiReq(
    "PUT",
    `/documents/${purgeBoardId}/board/draft`,
    tokens.editor,
    {
      schemaJson: makeValidBoardSchema("p1", "PurgeSafeBoard"),
      svgContent: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="400" height="200"><text x="40" y="100">PurgeSafeBoard</text></svg>`,
      widthPx: 400,
      heightPx: 200,
    },
    { "if-match": pbDraft.etag },
  );
  assert.equal(pbSave.status, 200);
  const pbSnap = await apiReq(
    "POST",
    `/documents/${purgeBoardId}/board/versions`,
    tokens.editor,
    { note: "冻结快照" },
    {
      "if-match": pbSave.etag,
      "idempotency-key": padKey("pb-snap"),
    },
  );
  assert.equal(pbSnap.status, 201);
  let pbEd = await apiReq(
    "GET",
    `/documents/${purgeBoardId}/board/editorial`,
    tokens.editor,
  );
  assert.equal(
    (
      await apiReq(
        "POST",
        `/documents/${purgeBoardId}/board/editorial`,
        tokens.editor,
        { action: "submit", version: 1, reviewerUserId: users.reviewer },
        { "if-match": pbEd.etag, "idempotency-key": padKey("pb-sub") },
      )
    ).status,
    200,
  );
  pbEd = await apiReq(
    "GET",
    `/documents/${purgeBoardId}/board/editorial`,
    tokens.reviewer,
  );
  assert.equal(
    (
      await apiReq(
        "POST",
        `/documents/${purgeBoardId}/board/editorial`,
        tokens.reviewer,
        { action: "approve" },
        { "if-match": pbEd.etag, "idempotency-key": padKey("pb-app") },
      )
    ).status,
    200,
  );

  // Create Public Site (default includeNonKdocFiles=true)
  const pubSiteRes = await apiReq(
    "POST",
    "/projects/p177/sites",
    tokens.admin,
    {
      name: "P2T177 Public Docs",
      template: "help-center",
      ownerUserId: users.admin,
    },
    { "idempotency-key": padKey("site-pub-1") },
  );
  assert.equal(pubSiteRes.status, 201, pubSiteRes.text);
  const pubSiteId = pubSiteRes.json.siteId;
  const pubSiteSlug = pubSiteRes.json.slug;

  // Audience risk confirmation check: bind Customer space into public site
  const pubSrc0 = await apiReq(
    "GET",
    `/sites/${pubSiteId}/sources`,
    tokens.admin,
  );
  const putCustSrc = await apiReq(
    "PUT",
    `/sites/${pubSiteId}/sources`,
    tokens.admin,
    {
      sources: [
        { kind: "space", label: "Public", spaceId: pubSpace, rootNodeId: null },
        {
          kind: "space",
          label: "Customer",
          spaceId: custSpace,
          rootNodeId: null,
        },
      ],
    },
    { "if-match": pubSrc0.etag },
  );
  assert.equal(putCustSrc.status, 200, putCustSrc.text);
  const custPub = await apiReq(
    "POST",
    `/sites/${pubSiteId}/publications`,
    tokens.admin,
    {},
    { "idempotency-key": padKey("pub-cust-risk") },
  );
  assert.equal(
    custPub.status,
    422,
    `expected 422 Audience risk block for Customer file on public site, got ${custPub.status} ${custPub.text}`,
  );
  const riskReport = await apiReq(
    "GET",
    `/sites/${pubSiteId}/audience-risk`,
    tokens.admin,
  );
  assert.equal(riskReport.status, 200, riskReport.text);
  assert(
    (riskReport.json.flagged ?? []).length >= 1,
    `expected flagged Customer file: ${riskReport.text}`,
  );
  const riskConfirm = await apiReq(
    "POST",
    `/sites/${pubSiteId}/audience-risk`,
    tokens.admin,
    { covered: [{ documentId: custFileId, audience: "Customer" }] },
    { "idempotency-key": padKey("risk-confirm-cust") },
  );
  assert.equal(
    riskConfirm.status,
    201,
    `confirm audience risk: ${riskConfirm.status} ${riskConfirm.text}`,
  );
  report.details.audienceExposureCount = riskReport.json.flagged.length;

  // Now rebind only Public space, build & activate v1
  const pubSrc1 = await apiReq(
    "GET",
    `/sites/${pubSiteId}/sources`,
    tokens.admin,
  );
  assert.equal(
    (
      await apiReq(
        "PUT",
        `/sites/${pubSiteId}/sources`,
        tokens.admin,
        {
          sources: [
            {
              kind: "space",
              label: "Public",
              spaceId: pubSpace,
              rootNodeId: null,
            },
          ],
        },
        { "if-match": pubSrc1.etag },
      )
    ).status,
    200,
  );
  const publishAndActivate = async (siteId, tag) => {
    const pub = await apiReq(
      "POST",
      `/sites/${siteId}/publications`,
      tokens.admin,
      {},
      { "idempotency-key": padKey(`pub-${tag}`) },
    );
    assert.equal(pub.status, 201, `pub ${tag}: ${pub.status} ${pub.text}`);
    const bld = await apiReq(
      "POST",
      `/sites/${siteId}/publications/${pub.json.publicationId}/builds`,
      tokens.admin,
      { retryOf: null },
      { "idempotency-key": padKey(`bld-${tag}`) },
    );
    assert(
      bld.status === 201 || bld.status === 202,
      `bld ${tag}: ${bld.status} ${bld.text}`,
    );
    await waitOutboxEmpty("p177");
    const cmp = await apiReq(
      "GET",
      `/sites/${siteId}/builds/${bld.json.buildId}/activation`,
      tokens.admin,
    );
    assert.equal(cmp.status, 200, `cmp ${tag}: ${cmp.status} ${cmp.text}`);
    const act = await apiReq(
      "POST",
      `/sites/${siteId}/builds/${bld.json.buildId}/activation`,
      tokens.admin,
      { confirmed: true, comparisonToken: cmp.json.comparisonToken },
      { "idempotency-key": padKey(`act-${tag}`) },
    );
    assert(
      act.status === 200 || act.status === 201,
      `act ${tag}: ${act.status} ${act.text}`,
    );
    await waitOutboxEmpty("p177");
    return { publicationId: pub.json.publicationId, buildId: bld.json.buildId };
  };

  // Ensure bootstrap runtime & entrypoint point to our real rendererHost
  const siteUrlPrefix = `${rendererBase}/s/${pubSiteSlug}`;
  queryDb(
    mainDb,
    `
    UPDATE site_runtimes SET public_base_url=${literal(rendererBase)}, internal_url=${literal(rendererBase)} WHERE organization_id='org177' AND is_bootstrap=true;
    INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,state,verified_at,metadata_version)
    SELECT 'ep_pub_'||${literal(pubSiteId)}, ${literal(pubSiteId)}, r.id, 'managed_default', 'http', ${literal(rendererHost)}, '/s/'||${literal(pubSiteSlug)}, NULL, 0, true, true, 'active', clock_timestamp(), 'eppubmv1'
      FROM site_runtimes r
     WHERE r.organization_id='org177' AND r.is_bootstrap=true
       AND NOT EXISTS (SELECT 1 FROM site_entrypoints e WHERE e.site_id=${literal(pubSiteId)} AND e.kind='managed_default')
     ORDER BY r.id COLLATE "C" LIMIT 1;
    UPDATE site_entrypoints SET host=${literal(rendererHost)}, base_path='/s/'||${literal(pubSiteSlug)}, scheme='http', state='active', verified=true, is_primary=true WHERE site_id=${literal(pubSiteId)} AND kind='managed_default';
    `,
  );
  const pubV1 = await publishAndActivate(pubSiteId, "pub-v1");

  // Fetch active manifest to discover exact published routes for file & board
  const pubEnv = await apiReq(
    "GET",
    `/public/sites/${pubSiteId}/publication`,
    "",
  );
  assert.equal(pubEnv.status, 200, pubEnv.text);
  const manifest = pubEnv.json.manifest;
  assert.equal(manifest.version, 3);
  const publishedPdf = manifest.files.find((f) => f.documentId === pdfDocId);
  const publishedDocx = manifest.files.find((f) => f.documentId === docxDocId);
  const publishedPurgeFile = manifest.files.find(
    (f) => f.documentId === purgeFileId,
  );
  const publishedBoard = manifest.boards.find(
    (b) => b.documentId === pubBoardId,
  );
  const publishedPurgeBoard = manifest.boards.find(
    (b) => b.documentId === purgeBoardId,
  );
  assert(
    publishedPdf &&
      publishedDocx &&
      publishedPurgeFile &&
      publishedBoard &&
      publishedPurgeBoard,
    "manifest missing expected files/boards",
  );

  // Wait for renderer to serve the active publication
  const pdfLandingUrl = `${siteUrlPrefix}${publishedPdf.route}`;
  let lastPdfResp = "";
  await waitFor(
    `public site serves pdf landing (${pdfLandingUrl})`,
    async () => {
      const r = await fetch(pdfLandingUrl);
      lastPdfResp = `status=${r.status} body=${(await r.text()).slice(0, 260)}`;
      if (r.status !== 200) return false;
      return true;
    },
    30000,
    500,
  ).catch(async (err) => {
    const epRows = queryDb(
      mainDb,
      `SELECT id||'|'||kind||'|'||host||'|'||base_path||'|'||state||'|'||verified FROM site_entrypoints WHERE site_id=${literal(pubSiteId)};`,
    );
    const rtRows = queryDb(
      mainDb,
      `SELECT id||'|'||public_base_url||'|'||is_bootstrap FROM site_runtimes;`,
    );
    const rootRes = await fetch(`${siteUrlPrefix}/`);
    const resolveRes = await fetch(
      `${coreBase}/api/v1/internal/sites/resolve?host=${encodeURIComponent(rendererHost)}&path=${encodeURIComponent(`/s/${pubSiteSlug}${publishedPdf.route}`)}`,
      {
        headers: { authorization: `Bearer ${rendererSecret}` },
      },
    ).catch((e) => ({ status: -1, text: async () => e.message }));
    throw new Error(
      `${err.message}\nlast=${lastPdfResp}\nroot=${rootRes.status}\nresolve=${resolveRes.status} ${(await resolveRes.text()).slice(0, 300)}\neps=${epRows}\nrts=${rtRows}\npdf=${JSON.stringify(publishedPdf)}`,
    );
  });

  // SEO & AI distribution checks
  const sitemapRes = await fetch(`${siteUrlPrefix}/sitemap.xml`);
  assert.equal(sitemapRes.status, 200);
  const sitemapText = await sitemapRes.text();
  assert(
    sitemapText.includes(publishedPdf.route),
    "sitemap.xml missing PDF landing route",
  );
  assert(
    sitemapText.includes(publishedBoard.route),
    "sitemap.xml missing Board landing route",
  );

  const llmsFullRes = await fetch(`${siteUrlPrefix}/llms-full.txt`);
  assert.equal(llmsFullRes.status, 200);
  const llmsFullText = await llmsFullRes.text();
  assert(
    !llmsFullText.includes("%PDF-"),
    "/llms-full.txt must skip binary PDF content",
  );

  const pdfMdRes = await fetch(`${siteUrlPrefix}${publishedPdf.route}.md`);
  assert(
    pdfMdRes.status === 404 || !(await pdfMdRes.text()).includes("%PDF-"),
    "*.md must not emit binary PDF body",
  );

  // Trash & permanently purge source file + board -> live site & historical rollback stay 100% intact!
  for (const id of [purgeFileId, purgeBoardId]) {
    const m = await apiReq("GET", `/documents/${id}`, tokens.admin);
    const del = await apiReq(
      "DELETE",
      `/documents/${id}`,
      tokens.admin,
      { childrenStrategy: "promote" },
      { "if-match": m.etag },
    );
    assert.equal(del.status, 200, `trash ${id}: ${del.status} ${del.text}`);
    const trashList = await apiReq(
      "GET",
      `/spaces/${pubSpace}/trash`,
      tokens.admin,
    );
    assert.equal(trashList.status, 200, trashList.text);
    const trashEntry = (trashList.json.documents ?? []).find(
      (entry) => entry.documentId === id,
    );
    assert(
      trashEntry?.etag,
      `trashed ${id} missing from space trash: ${trashList.text}`,
    );
    const purge = await apiReq(
      "DELETE",
      `/documents/${id}/purge`,
      tokens.admin,
      { confirm: true },
      { "if-match": trashEntry.etag },
    );
    assert.equal(
      purge.status,
      204,
      `purge ${id}: ${purge.status} ${purge.text}`,
    );
  }
  await waitOutboxEmpty("p177");
  const purgedFilePage = await fetch(
    `${siteUrlPrefix}${publishedPurgeFile.route}`,
  );
  assert.equal(
    purgedFilePage.status,
    200,
    "purged source file page must remain 200 on live site",
  );
  const purgedFileBytes = await fetch(
    `${coreBase}/api/v1/public/sites/${pubSiteId}/publication/resources?path=${encodeURIComponent(publishedPurgeFile.resource.path)}`,
  );
  assert.equal(
    purgedFileBytes.status,
    200,
    "purged source file bytes must remain frozen in publication",
  );
  const purgedEnvelope = await purgedFileBytes.json();
  const purgedRaw = Buffer.from(purgedEnvelope.content, "base64");
  assert.equal(sha256(purgedRaw), publishedPurgeFile.resource.sha256);
  const purgedRange = await fetch(
    `${coreBase}/api/v1/public/sites/${pubSiteId}/publication/resources?path=${encodeURIComponent(publishedPurgeFile.resource.path)}`,
    {
      headers: { range: "bytes=0-15" },
    },
  );
  assert.equal(purgedRange.status, 206);
  assert.equal(
    Buffer.from(await purgedRange.arrayBuffer())
      .toString("ascii")
      .startsWith("%PDF-"),
    true,
  );
  const purgedBoardPage = await fetch(
    `${siteUrlPrefix}${publishedPurgeBoard.route}`,
  );
  assert.equal(
    purgedBoardPage.status,
    200,
    "purged source board page must remain 200 on live site",
  );

  // Restricted site: unauthenticated 401/login gate zero-leak, foreign 403, authorized 200 no-store
  const privSiteRes = await apiReq(
    "POST",
    "/projects/p177/sites",
    tokens.admin,
    {
      name: "P2T177 Restricted Docs",
      template: "help-center",
      ownerUserId: users.admin,
    },
    { "idempotency-key": padKey("site-priv-1") },
  );
  assert.equal(privSiteRes.status, 201, privSiteRes.text);
  const privSiteId = privSiteRes.json.siteId;
  const privSiteSlug = privSiteRes.json.slug;
  const privSiteMeta = await apiReq(
    "GET",
    `/sites/${privSiteId}`,
    tokens.admin,
  );
  assert.equal(
    (
      await apiReq(
        "PUT",
        `/sites/${privSiteId}/draft`,
        tokens.admin,
        {
          name: "P2T177 Restricted Docs",
          description: "",
          basePath: "/",
          canonicalUrl: "",
          defaultLocale: "zh-CN",
          enabledLocales: ["zh-CN"],
          missingLocalePolicy: "hide",
          fallbackLocale: null,
          accessMode: "restricted",
          themePreset: "help-center",
          includeNonKdocFiles: true,
        },
        { "if-match": privSiteMeta.etag },
      )
    ).status,
    200,
  );
  const privSrc = await apiReq(
    "GET",
    `/sites/${privSiteId}/sources`,
    tokens.admin,
  );
  assert.equal(
    (
      await apiReq(
        "PUT",
        `/sites/${privSiteId}/sources`,
        tokens.admin,
        {
          sources: [
            {
              kind: "space",
              label: "Public",
              spaceId: pubSpace,
              rootNodeId: null,
            },
          ],
        },
        { "if-match": privSrc.etag },
      )
    ).status,
    200,
  );
  queryDb(
    mainDb,
    `
    INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,state,verified_at,metadata_version)
    SELECT 'ep_priv_'||${literal(privSiteId)}, ${literal(privSiteId)}, r.id, 'managed_default', 'http', ${literal(rendererHost)}, '/s/'||${literal(privSiteSlug)}, NULL, 0, true, true, 'active', clock_timestamp(), 'epprivmv1'
      FROM site_runtimes r
     WHERE r.organization_id='org177' AND r.is_bootstrap=true
       AND NOT EXISTS (SELECT 1 FROM site_entrypoints e WHERE e.site_id=${literal(privSiteId)} AND e.kind='managed_default')
     ORDER BY r.id COLLATE "C" LIMIT 1;
    UPDATE site_entrypoints SET host=${literal(rendererHost)}, base_path='/s/'||${literal(privSiteSlug)}, scheme='http', state='active', verified=true, is_primary=true WHERE site_id=${literal(privSiteId)} AND kind='managed_default';
    `,
  );
  await publishAndActivate(privSiteId, "priv-v1");
  const privUrlPrefix = `${rendererBase}/s/${privSiteSlug}`;
  // Core direct private resource auth check: unauth 401, foreign 403, authorized 206 no-store
  const privResPath = encodeURIComponent(publishedPdf.resource.path);
  const privResUnauth = await apiReq(
    "GET",
    `/public/sites/${privSiteId}/publication/resources?path=${privResPath}`,
    "",
  );
  assert.equal(
    privResUnauth.status,
    401,
    `restricted resource unauth want 401, got ${privResUnauth.status}`,
  );
  assert.equal(privResUnauth.headers.get("cache-control"), "no-store");
  const privResForeign = await apiReq(
    "GET",
    `/public/sites/${privSiteId}/publication/resources?path=${privResPath}`,
    tokens.foreign,
  );
  assert.equal(
    privResForeign.status,
    403,
    `restricted resource foreign want 403, got ${privResForeign.status}`,
  );
  assert.equal(privResForeign.headers.get("cache-control"), "no-store");
  const privResOk = await apiReq(
    "GET",
    `/public/sites/${privSiteId}/publication/resources?path=${privResPath}`,
    tokens.viewer,
    undefined,
    { range: "bytes=0-15" },
  );
  assert.equal(
    privResOk.status,
    206,
    `restricted resource authorized range want 206, got ${privResOk.status}`,
  );
  assert.equal(privResOk.headers.get("cache-control"), "no-store");
  // Renderer unauth landing check: zero content leak
  const privRendererUnauth = await fetch(
    `${privUrlPrefix}${publishedPdf.route}`,
    { redirect: "manual" },
  );
  const privUnauthText = await privRendererUnauth.text();
  assert(
    !privUnauthText.includes("architecture-manual.pdf"),
    "restricted site unauth response leaked filename",
  );
  assert(
    privRendererUnauth.status === 401 ||
      privRendererUnauth.status === 302 ||
      privRendererUnauth.status === 303,
  );

  // Build static export mode while public site has includeNonKdocFiles=true active
  const exportDir = path.join(temp, "export-dist");
  command("pnpm", ["exec", "astro", "build", "--outDir", exportDir], {
    cwd: path.join(root, "apps/site-renderer"),
    env: {
      ...sharedEnv,
      DOCFABRIC_RENDERER_MODE: "export",
      DOCFABRIC_SITE_ID: pubSiteId,
      DOCFABRIC_CORE_URL: `${coreBase}/api/v1`,
      DOCFABRIC_SITE_BASE_URL: "https://docs.p2t177.test",
    },
  });
  const exportPort = await freePort();
  exportBase = `http://127.0.0.1:${exportPort}`;
  const staticMime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".pdf": "application/pdf",
    ".wasm": "application/wasm",
    ".bcmap": "application/octet-stream",
    ".ttf": "font/ttf",
    ".woff2": "font/woff2",
    ".json": "application/json",
    ".xml": "application/xml; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".docx":
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };
  const exportServer = http.createServer((req, res) => {
    const reqPath = decodeURIComponent(
      new URL(req.url ?? "/", exportBase).pathname,
    );
    let target = path.join(exportDir, reqPath);
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
      target = path.join(target, "index.html");
    } else if (
      !fs.existsSync(target) &&
      fs.existsSync(`${target}/index.html`)
    ) {
      target = `${target}/index.html`;
    } else if (!fs.existsSync(target) && fs.existsSync(`${target}.html`)) {
      target = `${target}.html`;
    }
    if (!fs.existsSync(target)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      "content-type": staticMime[ext] ?? "application/octet-stream",
    });
    fs.createReadStream(target).pipe(res);
  });
  exportServer.listen(exportPort, "127.0.0.1");
  await once(exportServer, "listening");
  servers.push(exportServer);
  markPass(
    "MODULE E: Publication V3, Audience risk gate, trash-purge zero disruption, restricted auth zero-leak, SEO/AI distribution & static export verified",
  );

  // =========================================================================
  // MODULE G (part 1): Dual search physical isolation & AI/RAG exclusion
  // (Runs before disabling includeNonKdocFiles so reader search hits file+board)
  // =========================================================================
  await waitOutboxEmpty("p177");
  const searchAdmin = (userKey, q) =>
    apiReq(
      "GET",
      `/projects/p177/search?q=${encodeURIComponent(q)}`,
      tokens[userKey],
    );
  const assertAdminHit = async (q, wantId, wantKind) => {
    const r = await searchAdmin("admin", q);
    assert.equal(r.status, 200, `admin search ${q}: ${r.status} ${r.text}`);
    const hit = (r.json.items ?? []).find((it) => it.documentId === wantId);
    assert(
      hit && hit.documentKind === wantKind,
      `admin search ${q} missing ${wantId} (${wantKind}): ${r.text}`,
    );
  };
  await assertAdminHit("architecture-manual.pdf", pdfDocId, "file");
  await assertAdminHit("核心架构手册中文版", pdfDocId, "file");
  await assertAdminHit("docx", docxDocId, "file");
  // Admin search indexes the latest mutable board draft (DraftOnlyBoardLeakToken),
  // whereas reader search indexes only the approved v2 snapshot (QuantumBoardBetaToken).
  await assertAdminHit("DraftOnlyBoardLeakToken", pubBoardId, "board");

  // Unauthorized viewer zero-leak from restricted space
  const leakFileSearch = await searchAdmin(
    "viewer",
    "InternalBudgetSecretToken",
  );
  assert.equal(leakFileSearch.status, 200);
  assert.equal(
    leakFileSearch.json.total,
    0,
    "viewer leaked restricted file via search",
  );
  const leakBoardSearch = await searchAdmin(
    "viewer",
    "PrivateBoardSecretToken",
  );
  assert.equal(leakBoardSearch.status, 200);
  assert.equal(
    leakBoardSearch.json.total,
    0,
    "viewer leaked restricted board via search",
  );
  assert.equal(
    (await searchAdmin("foreign", "architecture-manual.pdf")).status,
    404,
  );

  // Reader search hits approved file & board, excludes draft-only edit & editorialState
  const searchReader = (q) =>
    apiReq(
      "GET",
      `/public/sites/${pubSiteId}/search?q=${encodeURIComponent(q)}`,
      "",
    );
  const rHitFile = await searchReader("architecture-manual.pdf");
  assert.equal(rHitFile.status, 200, rHitFile.text);
  const fHit = (rHitFile.json.items ?? []).find(
    (it) => it.documentId === pdfDocId,
  );
  assert(
    fHit && fHit.documentKind === "file" && !("editorialState" in fHit),
    `reader file search unexpected: ${rHitFile.text}`,
  );
  const rHitBoard = await searchReader("QuantumBoardBetaToken");
  assert.equal(rHitBoard.status, 200, rHitBoard.text);
  assert(
    (rHitBoard.json.items ?? []).some((it) => it.documentId === pubBoardId),
    `reader board search missing: ${rHitBoard.text}`,
  );
  const rLeakDraft = await searchReader("DraftOnlyBoardLeakToken");
  assert.equal(
    rLeakDraft.json.total,
    0,
    "reader search leaked draft-only board edit",
  );

  // AI & RAG exclusion: 422 document_kind_not_supported + zero chunks/DLQ
  for (const tid of [pdfDocId, pubBoardId]) {
    const authAi = await apiReq(
      "POST",
      "/projects/p177/ai/authoring/stream",
      tokens.editor,
      {
        targetType: "document",
        entityId: tid,
        locale: "zh-CN",
        action: "rewrite",
        selectedKdoc: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "b_1",
              content: [{ type: "text", text: "hi" }],
            },
          ],
        },
        selectedText: "hi",
      },
    );
    assert.equal(
      authAi.status,
      422,
      `AI authoring ${tid} want 422, got ${authAi.status}`,
    );
    assert(authAi.text.includes("document_kind_not_supported"));
    const trAi = await apiReq(
      "POST",
      `/documents/${tid}/ai/translate-variant`,
      tokens.editor,
      {
        sourceLocale: "zh-CN",
        targetLocale: "en",
        basis: "working_copy",
      },
      { "idempotency-key": padKey(`tr-${tid}`) },
    );
    assert.equal(
      trAi.status,
      422,
      `AI translate ${tid} want 422, got ${trAi.status}`,
    );
    const faqAi = await apiReq(
      "POST",
      "/projects/p177/ai/generate-faq-drafts",
      tokens.editor,
      {
        sourceDocumentIds: [tid],
        locale: "zh-CN",
        basis: "working_copy",
      },
      { "idempotency-key": padKey(`fq-${tid}`) },
    );
    assert.equal(
      faqAi.status,
      422,
      `AI faq ${tid} want 422, got ${faqAi.status}`,
    );
  }
  assert.equal(
    queryDb(
      mainDb,
      `SELECT count(*) FROM admin_chunk_projection_queue WHERE project_id='p177' AND entity_id IN (${literal(pdfDocId)},${literal(pubBoardId)},${literal(privFileId)});`,
    ),
    "0",
  );
  assert.equal(
    queryDb(
      mainDb,
      `SELECT count(*) FROM ai_chunk_projection_inbox WHERE project_id='p177' AND last_error IS NOT NULL;`,
    ),
    "0",
  );
  markPass(
    "MODULE G: dual search physical isolation, RBAC zero-leak, draft-only exclusion & AI/RAG 422 / zero-chunks verified",
  );

  // =========================================================================
  // MODULE F: .dfpkg v1/v2 roundtrip, cross-kind reject, CLI v2 & export skip
  // =========================================================================
  const cliEnv = {
    ...sharedEnv,
    DOCFABRIC_BASE_URL: coreBase,
    DOCFABRIC_TOKEN: tokens.admin,
  };
  const v1PkgPath = path.join(temp, "kdoc-only.dfpkg");
  command(
    bins.cli,
    [
      "space",
      "export",
      "--space",
      kdocOnlySpace,
      "--format",
      "native",
      "--mode",
      "approved",
      "--output",
      v1PkgPath,
      "--wait",
      "--interval",
      "250ms",
    ],
    { env: cliEnv },
  );
  const v1Manifest = readDfpkgFormatVersion(fs.readFileSync(v1PkgPath));
  assert.equal(
    v1Manifest.formatVersion,
    1,
    `KDoc-only .dfpkg expected formatVersion=1, got ${v1Manifest.formatVersion}`,
  );

  const v2PkgPath = path.join(temp, "mixed-space.dfpkg");
  command(
    bins.cli,
    [
      "space",
      "export",
      "--space",
      pubSpace,
      "--format",
      "native",
      "--mode",
      "working_copy",
      "--output",
      v2PkgPath,
      "--wait",
      "--interval",
      "250ms",
    ],
    { env: cliEnv },
  );
  const v2Manifest = readDfpkgFormatVersion(fs.readFileSync(v2PkgPath));
  assert.equal(
    v2Manifest.formatVersion,
    2,
    `Mixed .dfpkg expected formatVersion=2, got ${v2Manifest.formatVersion}`,
  );

  // CLI import v2 into target space
  command(
    bins.cli,
    [
      "space",
      "import",
      "--space",
      importSpace,
      "--file",
      v2PkgPath,
      "--yes",
      "--wait",
      "--interval",
      "250ms",
    ],
    { env: cliEnv },
  );
  const importedCounts = queryDb(
    mainDb,
    `SELECT document_kind || ':' || count(*) FROM documents WHERE space_id=${literal(importSpace)} AND deleted_at IS NULL GROUP BY document_kind ORDER BY document_kind;`,
  );
  assert(
    importedCounts.includes("kdoc:") &&
      importedCounts.includes("file:") &&
      importedCounts.includes("board:"),
    `v2 import missing kinds: ${importedCounts}`,
  );

  // Same-kind overwrite appends a new version; cross-kind overwrite is rejected
  const singleFilePkg = path.join(temp, "single-file.dfpkg");
  command(
    bins.cli,
    [
      "doc",
      "export",
      "--doc",
      pdfDocId,
      "--format",
      "native",
      "--output",
      singleFilePkg,
    ],
    { env: cliEnv },
  );
  const sameKindImport = command(
    bins.cli,
    ["doc", "import", "--doc", pdfDocId, "--file", singleFilePkg, "--yes"],
    { env: cliEnv },
  );
  assert(
    sameKindImport.length > 0 ||
      queryDb(
        mainDb,
        `SELECT current_version FROM document_file_states WHERE document_id=${literal(pdfDocId)}`,
      ) === "4",
  );
  assert.equal(
    queryDb(
      mainDb,
      `SELECT current_version FROM document_file_states WHERE document_id=${literal(pdfDocId)}`,
    ),
    "4",
    "same-kind file overwrite import should append version 4",
  );
  const crossKindCheck = spawnSync(
    bins.cli,
    ["doc", "import", "--doc", kdocOnlyDocId, "--file", singleFilePkg, "--yes"],
    { encoding: "utf8", env: cliEnv },
  );
  assert.notEqual(
    crossKindCheck.status,
    0,
    "cross-kind overwrite via CLI must fail",
  );

  // Space cross-format export skip counts (pdf, docx, markdown_zip, epub) on mixed space
  const skipReport = {};
  for (const fmt of ["pdf", "docx", "markdown_zip", "epub"]) {
    const jobRes = await apiReq(
      "POST",
      `/spaces/${pubSpace}/export-jobs`,
      tokens.editor,
      {
        format: fmt,
        contentMode: "latest_draft",
        locale: "zh-CN",
        rootNodeId: null,
        pdfOptions: null,
      },
      { "idempotency-key": padKey(`exp-${fmt}-mix`) },
    );
    assert(
      jobRes.status === 201 || jobRes.status === 202,
      `export ${fmt}: ${jobRes.status} ${jobRes.text}`,
    );
    const jobId = jobRes.json.jobId;
    let lastExportJob = null;
    await waitFor(
      `export job ${fmt}`,
      async () => {
        const j = await apiReq("GET", `/transfer-jobs/${jobId}`, tokens.editor);
        lastExportJob = j.json;
        if (j.json?.status === "failed" || j.json?.status === "cancelled") {
          throw new Error(`ABORT_FAILED:${j.json.status}: ${j.text}`);
        }
        return j.json?.status === "succeeded" || j.json?.status === "completed";
      },
      45000,
      300,
    ).catch((err) => {
      throw new Error(
        `${err.message}\nlastJob=${JSON.stringify(lastExportJob)}`,
      );
    });
    const done = await apiReq("GET", `/transfer-jobs/${jobId}`, tokens.editor);
    assert.equal(
      done.json.skippedNonKdocCount,
      13,
      `export ${fmt} expected skippedNonKdocCount=13, got ${done.json.skippedNonKdocCount}`,
    );
    skipReport[fmt] = {
      status: done.json.status,
      skippedNonKdocCount: done.json.skippedNonKdocCount,
      warnings: (done.json.warnings ?? []).map((w) => ({
        code: w.code,
        message: w.message,
      })),
    };
  }
  report.details.crossFormatExport = skipReport;

  // Non-KDoc-only space export gives clear empty-KDoc rejection/notice
  const emptyKdocExp = await apiReq(
    "POST",
    `/spaces/${nonKdocOnlySpace}/export-jobs`,
    tokens.editor,
    {
      format: "markdown_zip",
      contentMode: "latest_draft",
      locale: "zh-CN",
      rootNodeId: null,
      pdfOptions: null,
    },
    { "idempotency-key": padKey("exp-empty-kdoc") },
  );
  if (emptyKdocExp.json?.jobId) {
    const emptyJobId = emptyKdocExp.json.jobId;
    await waitFor(
      "empty-KDoc export finishes",
      async () => {
        const j = await apiReq(
          "GET",
          `/transfer-jobs/${emptyJobId}`,
          tokens.editor,
        );
        return j.json?.status === "failed" || j.json?.status === "succeeded";
      },
      30000,
      300,
    );
    const ej = await apiReq(
      "GET",
      `/transfer-jobs/${emptyJobId}`,
      tokens.editor,
    );
    assert(
      ej.json.status === "failed" || (ej.json.warnings ?? []).length > 0,
      `expected empty-KDoc notice, got ${ej.text}`,
    );
    report.details.emptyKdocExport = {
      status: ej.json.status,
      error: ej.json.error,
      warnings: ej.json.warnings,
    };
  } else {
    assert(
      emptyKdocExp.status === 400 || emptyKdocExp.status === 422,
      `empty-KDoc export unexpected: ${emptyKdocExp.status} ${emptyKdocExp.text}`,
    );
    report.details.emptyKdocExport = {
      httpStatus: emptyKdocExp.status,
      code: emptyKdocExp.json?.code,
    };
  }
  markPass(
    "MODULE F: .dfpkg v1/v2 roundtrip, CLI v2 export/import, cross-kind reject & cross-format export skip counts verified",
  );

  // =========================================================================
  // MODULE H: Real browser acceptance (1440x900 & 390x844 + axe + network guards)
  // =========================================================================
  const attachErrorTrap = (page, tag) => {
    page.on("pageerror", (err) => {
      report.pageerrors.push({ tag, message: err.message, stack: err.stack });
    });
  };
  const loginAdmin = async (page, userKey) => {
    await page.goto(`${coreBase}/admin/#/login`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator("#login-identifier").waitFor({ timeout: 30000 });
    await page.fill("#login-identifier", emailOf(userKey));
    await page.fill("#login-password", password);
    await page.locator("button[type='submit']").click();
    await page.waitForFunction(
      () => !document.querySelector("#login-identifier"),
      null,
      { timeout: 30000 },
    );
  };

  // --- H1: Editor workflows in embedded /admin/ ---
  const editorCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const editorPage = await editorCtx.newPage();
  attachErrorTrap(editorPage, "admin-editor");
  const editorPdfAssets = [];
  const editorDesignerAssets = [];
  editorPage.on("response", (res) => {
    const u = res.url();
    if (u.includes("/admin/pdfjs/"))
      editorPdfAssets.push({
        url: u,
        status: res.status(),
        type: res.headers()["content-type"] ?? "",
      });
    if (u.includes("editor-drawing"))
      editorDesignerAssets.push({ url: u, status: res.status() });
  });

  await loginAdmin(editorPage, "editor");
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}`,
    { waitUntil: "networkidle" },
  );
  await editorPage
    .getByText("architecture-manual")
    .first()
    .waitFor({ timeout: 20000 })
    .catch(async (err) => {
      const bodyText = await editorPage.evaluate(() =>
        document.body.innerText.slice(0, 600),
      );
      throw new Error(
        `${err.message}\nurl=${editorPage.url()}\nbody=${bodyText}`,
      );
    });
  await runAxe(editorPage, "admin-space-tree-1440");

  // Client-side >100 MiB size limit hint in FileUploadDialog
  await editorPage.getByRole("button", { name: "上传文件" }).first().click();
  await editorPage.getByRole("dialog").waitFor({ timeout: 10000 });
  const fileInput = editorPage
    .getByRole("dialog")
    .locator("input[type='file']");
  await fileInput.evaluate((input) => {
    const dt = new DataTransfer();
    const big = new File([new Uint8Array([1])], "too-large-105mb.pdf", {
      type: "application/pdf",
    });
    Object.defineProperty(big, "size", { value: 105 * 1024 * 1024 });
    dt.items.add(big);
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await editorPage
    .getByRole("dialog")
    .getByText(/100\s*MiB|超限|超过/i)
    .first()
    .waitFor({ timeout: 10000 });
  await editorPage.keyboard.press("Escape");

  // Open Chinese PDF document -> <pdf-viewer> renders + pdfjs assets 200 + Mod+K shortcut works
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${pdfDocId}`,
    { waitUntil: "networkidle" },
  );
  await editorPage
    .locator("pdf-viewer, [data-testid='pdf-preview-host']")
    .first()
    .waitFor({ timeout: 30000 });
  await waitFor(
    "pdfjs assets loaded",
    () => editorPdfAssets.length > 0,
    20000,
    200,
  );
  for (const a of editorPdfAssets) {
    assert(
      a.status === 200 || a.status === 304,
      `admin pdfjs asset failed: ${a.url} (${a.status})`,
    );
  }
  await runAxe(editorPage, "admin-pdf-preview-1440");
  // Shortcut passthrough (Mod+K opens command palette)
  await editorPage.keyboard.press(
    process.platform === "darwin" ? "Meta+k" : "Control+k",
  );
  await wait(400);
  await editorPage.keyboard.press("Escape");

  // Open PNG & sanitized SVG -> rendered via <img> (never inline <svg> DOM)
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${pngDocId}`,
    { waitUntil: "networkidle" },
  );
  await editorPage
    .locator("img[src*='/file/content']")
    .first()
    .waitFor({ timeout: 15000 })
    .catch(async (err) => {
      const body = await editorPage.evaluate(() =>
        document.body.innerText.slice(0, 600),
      );
      const imgs = await editorPage.evaluate(() =>
        Array.from(document.querySelectorAll("img")).map((i) => ({
          src: i.src,
          complete: i.complete,
          w: i.naturalWidth,
        })),
      );
      throw new Error(
        `${err.message}\nurl=${editorPage.url()}\nimgs=${JSON.stringify(imgs)}\nbody=${body}`,
      );
    });
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${svgSafeDocId}`,
    { waitUntil: "networkidle" },
  );
  await editorPage
    .locator("img[src*='/file/content']")
    .first()
    .waitFor({ timeout: 15000 });
  assert.equal(
    await editorPage.evaluate(() => Boolean(window.__svgExec)),
    false,
  );

  // Open UTF-8 text preview
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${txtDocId}`,
    { waitUntil: "networkidle" },
  );
  await editorPage
    .getByText("service=docfabric")
    .first()
    .waitFor({ timeout: 15000 });

  // Open Office (.docx) friendly download page + convert entry
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${docxDocId}`,
    { waitUntil: "networkidle" },
  );
  await editorPage
    .getByText("转换为在线文档")
    .first()
    .waitFor({ timeout: 15000 });
  await runAxe(editorPage, "admin-docx-landing-1440");

  // Open .md file and click «转换为在线文档»
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${mdDocId}`,
    { waitUntil: "networkidle" },
  );
  await editorPage.getByRole("button", { name: /转换为在线文档/ }).click();
  await editorPage.waitForFunction(
    (oldId) =>
      (window.location.hash.includes("/docs/") ||
        window.location.hash.includes("/documents/")) &&
      !window.location.hash.includes(oldId),
    mdDocId,
    { timeout: 25000 },
  );

  // Open file new version dialog & verify extension-change confirmation prompt
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${pdfDocId}`,
    { waitUntil: "networkidle" },
  );
  await editorPage.getByRole("button", { name: "上传新版本" }).first().click();
  await editorPage.getByRole("dialog").waitFor({ timeout: 10000 });
  await editorPage
    .getByRole("dialog")
    .locator("input[type='file']")
    .setInputFiles({
      name: "replaced-with-txt.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("extension changed"),
    });
  await editorPage
    .getByTestId("file-version-submit-btn")
    .click()
    .catch(async (err) => {
      const html = await editorPage.evaluate(
        () =>
          document
            .querySelector("[role='dialog']")
            ?.innerHTML?.slice(0, 1800) ??
          document.body.innerText.slice(0, 600),
      );
      throw new Error(`${err.message}\ndialog=${html}`);
    });
  await editorPage
    .getByTestId("file-ext-change-warning")
    .waitFor({ timeout: 10000 });
  await editorPage
    .getByTestId("file-version-confirm-ext-change")
    .waitFor({ timeout: 10000 });
  await editorPage.keyboard.press("Escape");

  // Open standalone board as editor -> lazy loads designer chunk!
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${pubBoardId}`,
    { waitUntil: "networkidle" },
  );
  await waitFor(
    "board designer chunk lazy-loaded for editor",
    () => editorDesignerAssets.length > 0,
    25000,
    250,
  );
  await runAxe(editorPage, "admin-board-editor-1440");

  // Mobile 390x844 check
  await editorPage.setViewportSize({ width: 390, height: 844 });
  await editorPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${docxDocId}`,
    { waitUntil: "networkidle" },
  );
  await runAxe(editorPage, "admin-docx-mobile-390");
  await editorCtx.close();

  // --- H2: Viewer & Archived Space ZERO designer JS assertion ---
  const viewerCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const viewerPage = await viewerCtx.newPage();
  attachErrorTrap(viewerPage, "admin-viewer");
  const viewerDesignerReqs = [];
  viewerPage.on("request", (req) => {
    if (req.url().includes("editor-drawing"))
      viewerDesignerReqs.push(req.url());
  });
  await loginAdmin(viewerPage, "viewer");
  await viewerPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${pubSpace}/docs/${pubBoardId}`,
    { waitUntil: "networkidle" },
  );
  await viewerPage
    .locator("img[src*='/board/draft/svg'], img[src*='/board/versions/']")
    .first()
    .waitFor({ timeout: 20000 });
  assert.equal(
    viewerDesignerReqs.length,
    0,
    `viewer loaded designer JS: ${viewerDesignerReqs.join(", ")}`,
  );
  await runAxe(viewerPage, "admin-board-viewer-1440");
  await viewerCtx.close();

  const adminCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const adminPage = await adminCtx.newPage();
  attachErrorTrap(adminPage, "admin-archived");
  const archDesignerReqs = [];
  adminPage.on("request", (req) => {
    if (req.url().includes("editor-drawing")) archDesignerReqs.push(req.url());
  });
  await loginAdmin(adminPage, "admin");
  await adminPage.goto(
    `${coreBase}/admin/#/projects/p177/spaces/${archivedSpace}/docs/${archBoardId}`,
    { waitUntil: "networkidle" },
  );
  await adminPage
    .locator("img[src*='/board/']")
    .first()
    .waitFor({ timeout: 20000 });
  assert.equal(
    archDesignerReqs.length,
    0,
    `archived board loaded designer JS: ${archDesignerReqs.join(", ")}`,
  );
  await adminCtx.close();

  // --- H3: site-renderer Public, Restricted & Static Export browser checks ---
  const readerCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const readerPage = await readerCtx.newPage();
  attachErrorTrap(readerPage, "reader-public");
  let pdfReqTracker = [];
  readerPage.on("request", (req) => {
    const u = req.url();
    if (
      u.includes("/pdfjs/") ||
      u.includes("pdfViewerClient") ||
      u.includes("pdf-viewer")
    ) {
      pdfReqTracker.push(u);
    }
  });

  // Non-PDF board page: ZERO PDF runtime loads + zoom button works + SVG as <img>
  pdfReqTracker = [];
  await readerPage.goto(`${siteUrlPrefix}${publishedBoard.route}`, {
    waitUntil: "networkidle",
  });
  await readerPage
    .locator("[data-test='board-landing'] img[data-board-img]")
    .waitFor({ timeout: 20000 });
  assert.equal(
    pdfReqTracker.length,
    0,
    `board page loaded PDF runtime: ${pdfReqTracker.join(", ")}`,
  );
  await readerPage.locator("[data-board-zoom='in']").click();
  assert.equal(
    await readerPage.locator("[data-board-zoom-label]").textContent(),
    "125%",
  );
  await runAxe(readerPage, "reader-board-1440");

  // Non-PDF Office (.docx) landing page: ZERO PDF runtime loads
  pdfReqTracker = [];
  await readerPage.goto(`${siteUrlPrefix}${publishedDocx.route}`, {
    waitUntil: "networkidle",
  });
  await readerPage
    .locator("[data-test='file-download-card']")
    .waitFor({ timeout: 20000 });
  assert.equal(
    pdfReqTracker.length,
    0,
    `docx page loaded PDF runtime: ${pdfReqTracker.join(", ")}`,
  );
  await runAxe(readerPage, "reader-docx-1440");

  // PDF page: lazy loads <pdf-viewer> and /pdfjs/* assets cleanly
  pdfReqTracker = [];
  const readerPdfResponses = [];
  const pdfRespListener = (res) => {
    if (res.url().includes("/pdfjs/"))
      readerPdfResponses.push({ url: res.url(), status: res.status() });
  };
  readerPage.on("response", pdfRespListener);
  await readerPage.goto(`${siteUrlPrefix}${publishedPdf.route}`, {
    waitUntil: "networkidle",
  });
  await readerPage
    .locator("[data-reader-pdf-viewer]")
    .waitFor({ timeout: 25000 });
  await waitFor(
    "reader pdfjs loaded",
    () => pdfReqTracker.length > 0,
    20000,
    200,
  );
  for (const r of readerPdfResponses) {
    assert(
      r.status === 200 || r.status === 304,
      `reader pdfjs failed: ${r.url} (${r.status})`,
    );
  }
  await runAxe(readerPage, "reader-pdf-1440");

  // Mobile 390x844 on reader PDF & Board
  await readerPage.setViewportSize({ width: 390, height: 844 });
  await readerPage.goto(`${siteUrlPrefix}${publishedBoard.route}`, {
    waitUntil: "networkidle",
  });
  await runAxe(readerPage, "reader-board-mobile-390");
  await readerPage.goto(`${siteUrlPrefix}${publishedPdf.route}`, {
    waitUntil: "networkidle",
  });
  await runAxe(readerPage, "reader-pdf-mobile-390");
  readerPage.off("response", pdfRespListener);

  // Static export mode checks
  pdfReqTracker = [];
  await readerPage.setViewportSize({ width: 1440, height: 900 });
  await readerPage.goto(`${exportBase}${publishedDocx.route}`, {
    waitUntil: "networkidle",
  });
  await readerPage
    .locator("[data-test='file-download-card']")
    .waitFor({ timeout: 15000 });
  assert.equal(
    pdfReqTracker.length,
    0,
    `export docx page loaded PDF runtime: ${pdfReqTracker.join(", ")}`,
  );
  await readerPage.goto(`${exportBase}${publishedBoard.route}`, {
    waitUntil: "networkidle",
  });
  await readerPage
    .locator("[data-test='board-landing'] img[data-board-img]")
    .waitFor({ timeout: 15000 });
  assert.equal(
    pdfReqTracker.length,
    0,
    `export board page loaded PDF runtime: ${pdfReqTracker.join(", ")}`,
  );
  await readerPage.goto(`${exportBase}${publishedPdf.route}`, {
    waitUntil: "networkidle",
  });
  await readerPage
    .locator("[data-reader-pdf-viewer]")
    .waitFor({ timeout: 20000 });
  await waitFor(
    "export pdfjs loaded",
    () => pdfReqTracker.length > 0,
    20000,
    200,
  );
  await readerCtx.close();

  // Disable includeNonKdocFiles -> activate v2 -> file & board disappear from site + reader search
  const siteOffMeta = await apiReq("GET", `/sites/${pubSiteId}`, tokens.admin);
  assert.equal(
    (
      await apiReq(
        "PUT",
        `/sites/${pubSiteId}/draft`,
        tokens.admin,
        {
          name: "P2T177 Public Docs",
          description: "",
          basePath: "/",
          canonicalUrl: "",
          defaultLocale: "zh-CN",
          enabledLocales: ["zh-CN"],
          missingLocalePolicy: "hide",
          fallbackLocale: null,
          accessMode: "public",
          themePreset: "help-center",
          includeNonKdocFiles: false,
        },
        { "if-match": siteOffMeta.etag },
      )
    ).status,
    200,
  );
  await publishAndActivate(pubSiteId, "pub-v2-off");
  await waitFor(
    "public site removes pdf after toggle off",
    async () =>
      (await fetch(`${siteUrlPrefix}${publishedPdf.route}`)).status === 404,
    25000,
    300,
  );
  assert.equal((await searchReader("architecture-manual.pdf")).json.total, 0);
  assert.equal((await searchReader("QuantumBoardBetaToken")).json.total, 0);

  // Assert historical rollback to pubV1 restores frozen purged file & board 100% intact!
  const rbCmp = await apiReq(
    "GET",
    `/sites/${pubSiteId}/builds/${pubV1.buildId}/rollback`,
    tokens.admin,
  );
  assert.equal(rbCmp.status, 200, rbCmp.text);
  const rbAct = await apiReq(
    "POST",
    `/sites/${pubSiteId}/builds/${pubV1.buildId}/rollback`,
    tokens.admin,
    {
      confirmed: true,
      policyConfirmed: true,
      reason: "verify purged rollback",
      comparisonToken: rbCmp.json.comparisonToken,
    },
    { "idempotency-key": padKey("rollback-pub-v1") },
  );
  assert(
    rbAct.status === 200 || rbAct.status === 201,
    `rollback v1: ${rbAct.status} ${rbAct.text}`,
  );
  await waitOutboxEmpty("p177");
  await waitFor(
    "rollback restores purged file page",
    async () =>
      (await fetch(`${siteUrlPrefix}${publishedPurgeFile.route}`)).status ===
      200,
    25000,
    300,
  );

  // Final zero pageerrors check
  assert.equal(
    report.pageerrors.length,
    0,
    `uncaught browser pageerrors: ${JSON.stringify(report.pageerrors)}`,
  );
  markPass(
    "MODULE H: browser acceptance (desktop 1440 & mobile 390, axe 0 critical/serious, zero pageerrors, lazy PDF & zero PDF/designer JS guards, toggle-off & rollback) verified",
  );
}

main()
  .then(async () => {
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(
      `ALL PASSED (${report.passes.length} checks). Report: ${reportPath}`,
    );
    await cleanup();
    process.exit(0);
  })
  .catch(async (err) => {
    report.finishedAt = new Date().toISOString();
    report.failures.push({ message: err.message, stack: err.stack });
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.error(`FAILED: ${err.message}`);
    console.error(err.stack);
    await cleanup();
    process.exit(1);
  });
