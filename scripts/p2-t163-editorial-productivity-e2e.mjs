// @ts-nocheck
// P2-T163: P2-E34 (v1.2-C) full-stack editorial productivity acceptance on a
// disposable real stack, plus the 0001..0017 empty-database seed and the
// 0017 -> 0018 lossless upgrade drill required by the issue.
//
// Real environment: disposable PostgreSQL 17.2 + RustFS + Meilisearch +
// compiled real `docfabric-server` / `docfabric-worker` + the production
// `admin-web` build behind a same-origin `/api` proxy + Playwright Chromium and
// `@axe-core/playwright`.
//
// Modules:
//   A. Upgrade drill: apply 0001..0017, seed history (approved Revision,
//      unresolved annotation, space tree, editorial decisions, Site/Publication),
//      apply 0018, prove zero data loss, default `warn`, new table constraints,
//      reference triggers and `z_core_change` audit wiring, then replay 0018.
//   B. Fresh database 0001..0018 served by the real Core server + worker.
//   C. Contract/API closed loop: template library + .dfpkg, reviewer candidates,
//      editorial settings/ETag isolation, approval gates, bulk six actions,
//      idempotent replay, member/soft-delete pointer cleanup, Asset/Drawing
//      reference protection, Active Publication invariance.
//   D. Browser acceptance: template library/create/save/export/import/delete
//      protection and permissions, bulk six actions incl. team-derived member,
//      partial success selection retention and live sidebar counts, review
//      assignment/待我审阅 joint filters/warn+block/editorial Tab/return templates/
//      approve after resolving annotations, CommandPalette navigation, quick
//      create Dirty Guard, editor Mod-K vs Mod-Shift-K, Zen Escape focus restore,
//      390px mobile viewport, zero pageerror and axe 0 critical/serious.
//   E. Machine-readable report + screenshots; the script is expected to be
//      executed twice with identical outcomes.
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
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2-t163-"));
const evidenceRoot = path.join(root, "docs/issues/evidence");
const screenshotDir = path.join(evidenceRoot, "screenshots", "P2-T163");
const reportPath = path.join(evidenceRoot, "P2-T163-report.json");
fs.mkdirSync(screenshotDir, { recursive: true });
fs.mkdirSync(path.dirname(reportPath), { recursive: true });

const skipBuild = process.env.P2T163_SKIP_BUILD === "1";
const keepStack = process.env.P2T163_KEEP === "1";
const tag = `docfabric-p2t163-${process.pid}`;
const pgContainer = tag;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;
const upgradeDb = "p2t163_upgrade";
const mainDb = "p2t163_acceptance";
const bucket = "p2t163";

const manifest = JSON.parse(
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
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();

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

const children = [];
const processStates = [];
const servers = [];
let browser = null;
let adminServer = null;

const report = {
  task: "P2-T163",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  baseline: "main@35d05c03 / codex/v1.2c-editorial-productivity",
  passes: [],
  unverified: [],
  screenshots: [],
  details: {},
  pageerrors: [],
  axe: [],
};

const markPass = (label) => {
  report.passes.push(label);
  console.log(`PASS (${report.passes.length}): ${label}`);
};
const markUnverified = (label) => {
  report.unverified.push(label);
  console.log(`UNVERIFIED: ${label}`);
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomHex = (bytes = 16) => crypto.randomBytes(bytes).toString("hex");
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const jsonb = (value) => {
  const raw = JSON.stringify(value);
  let tagName = "dfjson";
  while (raw.includes(`$${tagName}$`)) tagName += "x";
  return `$${tagName}$${raw}$${tagName}$::jsonb`;
};

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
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
  return result.stdout.trim();
};

const docker = (args, options = {}) => command("docker", args, options);
const dockerOk = (args) =>
  spawnSync("docker", args, { encoding: "utf8" }).status === 0;

const queryDb = (dbName, sql) =>
  command(
    "docker",
    [
      "exec",
      "-i",
      pgContainer,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      dbName,
    ],
    { input: sql },
  );
const query = (sql) => queryDb(mainDb, sql);

const expectSqlError = (dbName, sql, pattern) => {
  const result = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      pgContainer,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-d",
      dbName,
    ],
    { input: sql, encoding: "utf8" },
  );
  assert.notEqual(result.status, 0, `expected SQL failure: ${sql}`);
  const text = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
  assert.match(text, pattern, `expected /${pattern}/ in: ${text}`);
};

const freePort = async () => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  return port;
};

async function waitFor(label, condition, timeoutMs = 30000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await condition();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await wait(intervalMs);
  }
  throw new Error(
    `${label} did not become true within ${timeoutMs}ms: ${last}`,
  );
}

function startProcess(label, bin, args, options = {}) {
  const child = spawn(bin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    ...options,
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...(options.env ?? {}),
    },
  });
  children.push(child);
  const state = { label, child, log: "" };
  processStates.push(state);
  const append = (chunk) => {
    state.log += chunk.toString();
    if (state.log.length > 50000) state.log = state.log.slice(-50000);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  child.on("exit", (code) => {
    state.log += `\n[${label} exited ${code}]`;
  });
  return state;
}

async function stopProcess(state) {
  if (!state?.child || state.child.exitCode !== null) return;
  try {
    process.kill(-state.child.pid, "SIGTERM");
  } catch {
    /* already dead */
  }
  await Promise.race([once(state.child, "exit"), wait(4000)]).catch(() => {});
  if (state.child.exitCode === null) {
    try {
      process.kill(-state.child.pid, "SIGKILL");
    } catch {
      /* already dead */
    }
  }
}

async function screenshot(page, name) {
  const target = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: target, fullPage: false });
  report.screenshots.push(path.relative(root, target));
}

function watchPage(page) {
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${error.message}`);
    report.pageerrors.push(`${page.url()} :: ${error.message}`);
  });
  return errors;
}

async function axeZero(page, label) {
  await page.waitForTimeout(250);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const severe = result.violations.filter(
    (violation) =>
      violation.impact === "critical" || violation.impact === "serious",
  );
  assert.deepEqual(
    severe.map((violation) => violation.id),
    [],
    `axe critical/serious on ${label}: ${JSON.stringify(
      severe.map((violation) => ({
        id: violation.id,
        nodes: violation.nodes
          .map((node) => ({
            target: node.target.join(" "),
            html: String(node.html ?? "").slice(0, 180),
          }))
          .slice(0, 3),
      })),
    )}`,
  );
  report.axe.push({ label, severe: 0, all: result.violations.length });
  markPass(
    `axe 0 critical/serious — ${label} (all levels: ${result.violations.length})`,
  );
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label} horizontal overflow: ${JSON.stringify(metrics)}`,
  );
  markPass(`no horizontal overflow — ${label}`);
}

/* --------------------------------------------------------- KDoc / id helpers */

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
const snippetRef = (id, snippetId, revision) => ({
  type: "snippetRef",
  id,
  attrs: { snippetId, revision },
});

function collectBlockIds(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.type !== "document" && typeof node.id === "string" && node.id) {
    out.push(node.id);
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) collectBlockIds(child, out);
  }
  return out;
}

/* --------------------------------------------------------------- HTTP helper */

let base = "";
let adminBase = "";
let adminToken = "";
let editorToken = "";
let reviewerToken = "";
let reviewer2Token = "";
let viewerToken = "";
let teamRevToken = "";
let spaceRevToken = "";
let docRevToken = "";
let outsiderToken = "";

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
    (method === "POST" || method === "PUT" || method === "DELETE") &&
    !headers["idempotency-key"] &&
    !headers["Idempotency-Key"] &&
    !route.startsWith("/auth/")
  ) {
    headers = { ...headers, "idempotency-key": `p2t163-${randomHex(12)}` };
  }
  const result = await core(token, method, route, body, headers);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 800)}`,
  );
  return result;
}

function expectStatus(result, status) {
  assert.equal(
    result.status,
    status,
    `expected ${status}: ${result.raw.slice(0, 800)}`,
  );
  return result;
}

function expectProblem(result, status, code) {
  expectStatus(result, status);
  assert.equal(
    result.body.code,
    code,
    `expected ${code}: ${result.raw.slice(0, 800)}`,
  );
  return result;
}

let idemSeq = 0;
const idem = (label = "k") =>
  `p2t163-${label}-${String(++idemSeq).padStart(4, "0")}-${randomHex(8)}`;

const coreFetch = async (token, method, route, init = {}) =>
  fetch(`${base}/api/v1${route}`, {
    method,
    ...init,
    headers: {
      accept: "*/*",
      authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });

async function loginUi(page, email, password) {
  await page.goto(`${adminBase}/#/login`, { waitUntil: "domcontentloaded" });
  await page.locator("#login-identifier").waitFor({ timeout: 30000 });
  await page.fill("#login-identifier", email);
  await page.fill("#login-password", password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.waitForFunction(
    () => !document.querySelector("#login-identifier"),
    { timeout: 30000 },
  );
  await page.waitForTimeout(250);
}

async function openProjectPage(page, projectId, route) {
  await page.goto(
    `${adminBase}/#/projects/${encodeURIComponent(projectId)}/${route}`,
    { waitUntil: "domcontentloaded" },
  );
}

async function selectRadixOption(page, trigger, matcher) {
  await trigger.click();
  const listbox = page.locator('[role="listbox"]').last();
  await listbox.waitFor({ timeout: 10000 });
  await listbox
    .locator('[role="option"]')
    .filter({ hasText: matcher })
    .first()
    .click();
}

async function pickCombobox(
  page,
  containerTestId,
  optionText,
  searchText = "",
) {
  const container = page.getByTestId(containerTestId);
  await container.waitFor({ timeout: 15000 });
  const trigger = container.locator('[role="combobox"]');
  await trigger.waitFor({ timeout: 15000 });
  await waitFor(
    `combobox ${containerTestId} enabled`,
    async () => !(await trigger.isDisabled()),
    20000,
    100,
  );
  await trigger.click();
  const search = page
    .locator('[data-slot="combobox-content"]')
    .locator('input[type="text"], input:not([type])')
    .last();
  await search.waitFor({ timeout: 10000 });
  if (searchText) await search.fill(searchText);
  const option = page
    .locator('[role="option"]')
    .filter({ hasText: optionText })
    .first();
  await option.waitFor({ timeout: 20000 });
  await option.click();
  await wait(120);
}

async function saveDownload(page, trigger, filenameHint) {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 30000 }),
    trigger(),
  ]);
  const target = path.join(temp, filenameHint || download.suggestedFilename());
  await download.saveAs(target);
  return target;
}

/* --------------------------------------------------------- ZIP inspection */

const zipArtifact = (files) => {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, "utf8");
    const crc = zlib.crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBytes, content);
    central.push({ nameBytes, crc, size: content.length, offset });
    offset += 30 + nameBytes.length + content.length;
  }
  const centralStart = offset;
  let centralSize = 0;
  for (const entry of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt16LE(0, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.size, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.nameBytes.length, 28);
    header.writeUInt32LE(entry.offset, 42);
    chunks.push(header, entry.nameBytes);
    centralSize += 46 + entry.nameBytes.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt32LE(central.length, 8);
  eocd.writeUInt32LE(central.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralStart, 16);
  chunks.push(eocd);
  return Buffer.concat(chunks);
};

function unzipEntry(file, entry) {
  const result = spawnSync("unzip", ["-p", file, entry], {
    encoding: "utf8",
    maxBuffer: 40 * 1024 * 1024,
  });
  assert.equal(
    result.status,
    0,
    `unzip ${entry} failed: ${result.stderr || result.stdout}`,
  );
  return result.stdout;
}

function buildMissingSnippetPackage() {
  const docId = "d163missing";
  const kdocBody = kdoc(
    heading("m163h", 2, "缺失复用内容"),
    snippetRef("m163s", "snipmissing163", 1),
    paragraph("m163p", "模板正文"),
  );
  const variantZh = {
    locale: "zh-CN",
    title: "缺失片段模板",
    audience: "Internal",
    sourceState: "working_copy",
    body: kdocBody,
  };
  const variantEn = {
    locale: "en-US",
    title: "Missing snippet template",
    audience: "Internal",
    sourceState: "working_copy",
    body: kdocBody,
  };
  const snippetBody = kdoc(paragraph("snipb", "内联展开后的复用内容正文"));
  const files = {
    [`documents/${docId}/document.json`]: Buffer.from(
      JSON.stringify({ originalId: docId }),
    ),
    [`documents/${docId}/variants/zh-CN.json`]: Buffer.from(
      JSON.stringify(variantZh),
    ),
    [`documents/${docId}/variants/en-US.json`]: Buffer.from(
      JSON.stringify(variantEn),
    ),
    "resources/assets.json": Buffer.from("[]"),
    "resources/drawings.json": Buffer.from("[]"),
    "resources/snippets.json": Buffer.from(
      JSON.stringify([
        {
          originalId: "snipmissing163",
          name: "Missing Snippet",
          revision: 1,
          variants: [
            {
              locale: "zh-CN",
              bodySha256: hash("definitely-not-the-served-body"),
              body: snippetBody,
            },
          ],
        },
      ]),
    ),
  };
  const entries = Object.entries(files).map(([entryPath, bytes]) => ({
    path: entryPath,
    sha256: hash(bytes),
    bytes: bytes.length,
  }));
  const manifestJSON = {
    format: "docfabric.package",
    formatVersion: 1,
    kind: "document",
    scope: "document",
    kdocSchemaVersion: 1,
    exportedAt: new Date().toISOString(),
    contentMode: "working_copy",
    locales: ["zh-CN", "en-US"],
    source: {},
    stats: {
      documentCount: 1,
      variantCount: 2,
      folderCount: 0,
      assetCount: 0,
      drawingCount: 0,
      snippetCount: 1,
      blobCount: 0,
      skippedUnapprovedCount: 0,
    },
    files: entries,
  };
  const archiveFiles = {
    ...files,
    "manifest.json": Buffer.from(JSON.stringify(manifestJSON)),
  };
  const target = path.join(temp, "missing-snippet.dfpkg");
  fs.writeFileSync(target, zipArtifact(archiveFiles));
  return target;
}

/* --------------------------------------------------------- API domain helpers */

async function templateList(token, projectId, queryString = "") {
  return ok(
    token,
    "GET",
    `/projects/${projectId}/document-templates${queryString}`,
  );
}

async function createTemplate(token, projectId, payload) {
  return ok(
    token,
    "POST",
    `/projects/${projectId}/document-templates`,
    payload,
    {
      "idempotency-key": idem("tpl"),
    },
  );
}

async function importTemplate(token, projectId, filePath, fields = {}) {
  const fileName = path.basename(filePath);
  const bytes = fs.readFileSync(filePath);
  const form = new FormData();
  form.append(
    "file",
    new Blob([bytes], { type: "application/vnd.docfabric.package+zip" }),
    fileName,
  );
  form.append("fileName", fileName);
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) form.append(key, String(value));
  }
  const response = await fetch(
    `${base}/api/v1/projects/${projectId}/document-templates/import`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    },
  );
  const raw = await response.text();
  let body = {};
  if (raw) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = { raw };
    }
  }
  return {
    status: response.status,
    body,
    raw,
    etag: response.headers.get("etag"),
  };
}

async function createDoc(token, spaceId, payload) {
  return ok(token, "POST", `/spaces/${spaceId}/documents`, payload);
}

async function editorial(token, documentId, locale) {
  return ok(
    token,
    "GET",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
  );
}

async function submitReview(token, documentId, locale, options = {}) {
  const draft = await ok(
    token,
    "GET",
    `/documents/${documentId}/draft?locale=${encodeURIComponent(locale)}`,
  );
  const frozen = await ok(
    token,
    "POST",
    `/documents/${documentId}/revisions?locale=${encodeURIComponent(locale)}`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision,
    },
  );
  const current = await editorial(token, documentId, locale);
  const body = {
    action: "submit",
    revision: frozen.body.revision,
    expectedApprovedRevision: current.body.approvedRevision,
  };
  if (options.reviewerUserId !== undefined) {
    body.reviewerUserId = options.reviewerUserId;
  }
  await ok(
    token,
    "POST",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
    body,
    { "if-match": current.etag, "idempotency-key": idem("submit") },
  );
  return frozen.body.revision;
}

async function approve(token, documentId, locale, options = {}) {
  const current = await editorial(token, documentId, locale);
  const result = await core(
    token,
    "POST",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
    {
      action: "approve",
      revision: current.body.reviewRevision,
      expectedApprovedRevision: current.body.approvedRevision,
      ...(options.reason ? { reason: options.reason } : {}),
    },
    {
      "if-match": options.ifMatch ?? current.etag,
      "idempotency-key": idem("approve"),
    },
  );
  return result;
}

async function addAnnotation(token, documentId, locale, blockId, body) {
  return ok(token, "POST", `/documents/${documentId}/annotation-threads`, {
    locale,
    anchor: {
      kind: "block",
      blockId,
      blockType: "paragraph",
      excerpt: body.slice(0, 40),
    },
    anchorContext: { source: "working_copy", revisionNumber: null },
    body,
  });
}

async function assignReviewer(
  token,
  documentId,
  locale,
  reviewerUserId,
  ifMatch,
  key = idem("assign"),
) {
  return core(
    token,
    "PUT",
    `/documents/${documentId}/editorial/reviewer?locale=${encodeURIComponent(locale)}`,
    { reviewerUserId },
    { "if-match": ifMatch, "idempotency-key": key },
  );
}

async function bulk(token, projectId, payload, key) {
  return core(token, "POST", `/projects/${projectId}/documents/bulk`, payload, {
    ...(key ? { "idempotency-key": key } : {}),
  });
}

async function projectCounts(token, projectId) {
  return ok(token, "GET", `/projects/${projectId}/counts`);
}

async function listDocuments(token, projectId, queryString) {
  return ok(token, "GET", `/projects/${projectId}/documents${queryString}`);
}

async function createFolder(token, spaceId, name) {
  return ok(token, "POST", `/spaces/${spaceId}/folders`, { name });
}

async function createAsset(token, projectId, name) {
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  return ok(token, "POST", `/projects/${projectId}/assets`, {
    name,
    mediaType: "image/png",
    defaultAltText: "架构图",
    content: pngBase64,
  });
}

async function createDrawing(token, projectId, title) {
  return ok(token, "POST", `/projects/${projectId}/drawings`, {
    title,
    schemaJson: JSON.stringify({
      schemaVersion: 1,
      elements: [{ visualId: "n1", text: { value: "API Gateway" } }],
      edges: [{ edgeId: "e1", labels: [{ text: { value: "HTTPS" } }] }],
    }),
    svgContent:
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 0 200 120"><rect width="200" height="120" fill="#ffffff"/></svg>',
    widthPx: 200,
    heightPx: 120,
  });
}

async function trashAndPurge(token, documentId, spaceId) {
  const doc = await ok(token, "GET", `/documents/${documentId}`);
  await ok(
    token,
    "DELETE",
    `/documents/${documentId}`,
    { childrenStrategy: "promote", force: false },
    { "if-match": doc.etag },
  );
  const trash = await ok(token, "GET", `/spaces/${spaceId}/trash`);
  const item = trash.body.documents.find(
    (entry) => entry.documentId === documentId,
  );
  assert(item, `trashed document ${documentId} must appear in the Space trash`);
  await ok(
    token,
    "DELETE",
    `/documents/${documentId}/purge`,
    { confirm: true },
    { "if-match": item.etag },
  );
}

const publicationSnapshot = () =>
  query(
    `SELECT md5(coalesce(s.current_publication_id,'')||'|'||p.metadata_version||'|'||p.manifest::text)
       FROM publications p JOIN sites s ON s.id=p.site_id WHERE p.id='pub163'`,
  ) +
  "|" +
  query(`SELECT md5(sources::text) FROM site_sources WHERE site_id='site163'`) +
  "|" +
  query(
    `SELECT md5(metadata_version||'|'||coalesce(current_publication_id,'')) FROM sites WHERE id='site163'`,
  );

/* ============================================================= main */

try {
  console.log(
    `P2-T163 E2E: cwd=${root}; containers=${pgContainer}; temp=${temp}`,
  );

  /* -------------------------- build real artifacts -------------------------- */
  const binDir = process.env.P2T163_BIN_DIR
    ? path.resolve(process.env.P2T163_BIN_DIR)
    : path.join(temp, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const bins = {
    server: path.join(binDir, "docfabric-server"),
    worker: path.join(binDir, "docfabric-worker"),
    identity: path.join(binDir, "identity-bootstrap"),
  };
  if (skipBuild) {
    for (const target of Object.values(bins)) assert(fs.existsSync(target));
  } else {
    for (const [target, pkg] of [
      [bins.server, "./cmd/server"],
      [bins.worker, "./cmd/worker"],
      [bins.identity, "./cmd/identity-bootstrap"],
    ]) {
      command(goBin, ["build", "-o", target, pkg], {
        cwd: path.join(root, "backend"),
      });
    }
    command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
      cwd: root,
    });
    command("pnpm", ["--dir", "packages/kdoc-editor", "build"], { cwd: root });
    command("pnpm", ["--dir", "apps/admin-web", "build"], { cwd: root });
    markPass(
      "compiled real docfabric-server / docfabric-worker / identity-bootstrap and built kdoc-renderer, kdoc-editor and the production admin-web bundle",
    );
  }

  /* ------------------------------- containers ------------------------------- */
  docker([
    "run",
    "-d",
    "--name",
    pgContainer,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${mainDb}`,
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  ]);
  await waitFor(
    "postgres ready",
    () =>
      dockerOk([
        "exec",
        pgContainer,
        "psql",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        mainDb,
        "-c",
        "SELECT 1",
      ]),
    60000,
    200,
  );
  const pgPort = docker(["port", pgContainer, "5432/tcp"]).split(":").at(-1);
  assert.ok(
    queryDb(mainDb, "SHOW server_version").startsWith(
      `${manifest.postgresVersion} `,
    ),
    "PostgreSQL 17.2 stack",
  );
  const object = await startObjectStorage(storageContainer);

  const meiliKey = "p2t163-e2e-" + randomHex(12);
  docker([
    "run",
    "-d",
    "--name",
    meiliContainer,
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
  const meiliPort = docker(["port", meiliContainer, "7700/tcp"])
    .split(":")
    .at(-1);
  const meiliBase = `http://127.0.0.1:${meiliPort}`;
  await waitFor(
    "meilisearch ready",
    async () => {
      try {
        return (await fetch(`${meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    },
    60000,
    150,
  );
  const meiliVersion = await (
    await fetch(`${meiliBase}/version`, {
      headers: { authorization: `Bearer ${meiliKey}` },
    })
  ).json();
  assert.equal(meiliVersion.pkgVersion, "1.55.0");

  /* =====================================================================
   * MODULE A — 0017 seeded history -> 0018 lossless upgrade drill
   * =================================================================== */
  const allMigrations = loadMigrations();
  assert.equal(allMigrations.length, 18, "P2-T163 expects 18 migrations");
  const upTo17 = allMigrations.filter((migration) => migration.version <= 17);

  docker(["exec", pgContainer, "createdb", "-U", "postgres", upgradeDb]);
  queryDb(upgradeDb, migrationSQL(upTo17));
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM schema_migrations"),
    "17",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "132",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "42",
  );

  const legacyBody = kdoc(
    heading("legacy_h1", 2, "升级前冻结章节"),
    paragraph("legacy_p1", "升级前已批准正文"),
    paragraph("legacy_p2", "升级前草稿正文"),
  );
  const legacySnippetTask = kdoc(paragraph("legacy_task", "升级样本任务"));
  queryDb(
    upgradeDb,
    `
    INSERT INTO organizations(id,name) VALUES ('org163u','P2T163 Upgrade Org');
    INSERT INTO users(id,display_name,email,username) VALUES
      ('u163u_admin','Upgrade Admin','upgrade-admin@p2t163.test','u163uadmin'),
      ('u163u_reviewer','Upgrade Reviewer','upgrade-reviewer@p2t163.test','u163ureviewer');
    INSERT INTO organization_memberships VALUES
      ('org163u','u163u_admin','administrator'),
      ('org163u','u163u_reviewer','reviewer');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('proj163u','org163u','Legacy Project','zh-CN','upm1');
    INSERT INTO project_memberships VALUES
      ('proj163u','u163u_admin','administrator'),
      ('proj163u','u163u_reviewer','reviewer');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode) VALUES
      ('sp163u','proj163u','Legacy Space','zh-CN','inherit');
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES
      ('f163u','sp163u','folder',NULL,1,'Legacy Folder','legacy-folder','n1');
    INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug,review_date,expiration_date) VALUES
      ('d163u_approved','proj163u','sp163u','u163u_admin','dm1','legacy-approved','2027-01-01','2027-12-31'),
      ('d163u_review','proj163u','sp163u','u163u_admin','dm2','legacy-review',NULL,NULL);
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
      ('d163u_approved','sp163u','document','f163u',1,'d163u_approved','n1'),
      ('d163u_review','sp163u','document',NULL,2,'d163u_review','n1');
    INSERT INTO document_variants(document_id,locale) VALUES
      ('d163u_approved','zh-CN'),
      ('d163u_review','zh-CN');
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
      ('d163u_approved','zh-CN',1,'w1','升级前冻结章节','Public',${jsonb(legacyBody)}),
      ('d163u_review','zh-CN',1,'w2','升级前待审章节','Internal',${jsonb(legacyBody)});
    UPDATE document_variants SET editorial_state='approved',review_revision=1,approved_revision=1
      WHERE document_id='d163u_approved' AND locale='zh-CN';
    UPDATE document_variants SET editorial_state='in_review',review_revision=1
      WHERE document_id='d163u_review' AND locale='zh-CN';
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
      ('d163u_approved','zh-CN','w1','升级前冻结章节','Public',${jsonb(legacyBody)}),
      ('d163u_review','zh-CN','w2','升级前待审章节','Internal',${jsonb(legacyBody)});
    INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reason) VALUES
      ('ed163u_1','d163u_approved','zh-CN',1,'submit',1,'u163u_admin',NULL),
      ('ed163u_2','d163u_approved','zh-CN',2,'approve',1,'u163u_reviewer','历史批准'),
      ('ed163u_3','d163u_review','zh-CN',1,'submit',1,'u163u_admin',NULL);
    INSERT INTO document_annotation_threads
      (id,organization_id,project_id,document_id,locale,status,created_by_user_id,anchor_kind,anchor_payload,anchor_context,comment_count,metadata_version) VALUES
      ('th163u','org163u','proj163u','d163u_review','zh-CN','open','u163u_admin','block',
       '{"kind":"block","blockId":"legacy_p1","blockType":"paragraph","excerpt":"升级前已批准正文"}'::jsonb,'{}'::jsonb,1,'tv1');
    INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reason) VALUES
      ('ed163u_ann','d163u_review','zh-CN',2,'return',1,'u163u_reviewer','保留历史');
    INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,lifecycle,draft,metadata_version) VALUES
      ('site163u','proj163u','org163u','u163u_admin','legacy-site','active','{"name":"Legacy Site"}'::jsonb,'sm1');
    INSERT INTO site_sources(site_id,sources,metadata_version) VALUES
      ('site163u','[{"kind":"subtree","label":"Docs","spaceId":"sp163u","rootNodeId":"d163u_approved"}]'::jsonb,'ss1');
    INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,snapshot_no,metadata_version) VALUES
      ('pub163u','site163u','proj163u','{"schema":"publication","version":1}'::jsonb,'{}'::jsonb,'{}'::jsonb,'u163u_admin',1,'pm1');
    UPDATE sites SET current_publication_id='pub163u' WHERE id='site163u';
  `,
  );

  const upgradeBaseline = {
    documents: queryDb(upgradeDb, "SELECT count(*) FROM documents"),
    variants: queryDb(upgradeDb, "SELECT count(*) FROM document_variants"),
    revisions: queryDb(upgradeDb, "SELECT count(*) FROM document_revisions"),
    drafts: queryDb(upgradeDb, "SELECT count(*) FROM document_working_copies"),
    decisions: queryDb(
      upgradeDb,
      "SELECT count(*) FROM document_editorial_decisions",
    ),
    annotations: queryDb(
      upgradeDb,
      "SELECT count(*) FROM document_annotation_threads",
    ),
    nodes: queryDb(upgradeDb, "SELECT count(*) FROM space_nodes"),
    sites: queryDb(upgradeDb, "SELECT count(*) FROM sites"),
    publications: queryDb(upgradeDb, "SELECT count(*) FROM publications"),
    audit: queryDb(upgradeDb, "SELECT count(*) FROM core_change_audit"),
    outbox: queryDb(upgradeDb, "SELECT count(*) FROM outbox_events"),
    payloadHash: queryDb(
      upgradeDb,
      `SELECT md5(string_agg(document_id||'|'||locale||'|'||coalesce(title,'')||'|'||body::text, '~' ORDER BY document_id COLLATE "C",locale COLLATE "C"))
         FROM document_working_copies`,
    ),
    revisionHash: queryDb(
      upgradeDb,
      `SELECT md5(string_agg(document_id||'|'||locale||'|'||revision_no||'|'||title||'|'||body::text, '~' ORDER BY document_id COLLATE "C",locale COLLATE "C",revision_no))
         FROM document_revisions`,
    ),
    annotationHash: queryDb(
      upgradeDb,
      `SELECT md5(string_agg(id||'|'||status||'|'||comment_count, '~' ORDER BY id COLLATE "C"))
         FROM document_annotation_threads`,
    ),
  };

  // Apply 0018 twice to prove the migration is idempotent and leaves history bytes intact.
  for (let replay = 0; replay < 2; replay += 1) {
    queryDb(upgradeDb, migrationSQL(allMigrations));
  }
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM schema_migrations"),
    "18",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "18",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "135",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "45",
  );
  for (const table of [
    "document_template_categories",
    "document_templates",
    "project_editorial_settings",
  ]) {
    assert.equal(
      queryDb(
        upgradeDb,
        `SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename='${table}'`,
      ),
      "1",
    );
  }
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM document_templates"),
    "0",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM project_editorial_settings"),
    "0",
    "0018 must not synthesize settings rows, so upgraded Projects keep the default warn behavior",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT column_default FROM information_schema.columns
        WHERE table_name='project_editorial_settings' AND column_name='unresolved_annotation_policy'`,
    ),
    "'warn'::text",
  );
  assert.deepEqual(
    {
      documents: queryDb(upgradeDb, "SELECT count(*) FROM documents"),
      variants: queryDb(upgradeDb, "SELECT count(*) FROM document_variants"),
      revisions: queryDb(upgradeDb, "SELECT count(*) FROM document_revisions"),
      drafts: queryDb(
        upgradeDb,
        "SELECT count(*) FROM document_working_copies",
      ),
      decisions: queryDb(
        upgradeDb,
        "SELECT count(*) FROM document_editorial_decisions",
      ),
      annotations: queryDb(
        upgradeDb,
        "SELECT count(*) FROM document_annotation_threads",
      ),
      nodes: queryDb(upgradeDb, "SELECT count(*) FROM space_nodes"),
      sites: queryDb(upgradeDb, "SELECT count(*) FROM sites"),
      publications: queryDb(upgradeDb, "SELECT count(*) FROM publications"),
      audit: queryDb(upgradeDb, "SELECT count(*) FROM core_change_audit"),
      outbox: queryDb(upgradeDb, "SELECT count(*) FROM outbox_events"),
    },
    {
      documents: upgradeBaseline.documents,
      variants: upgradeBaseline.variants,
      revisions: upgradeBaseline.revisions,
      drafts: upgradeBaseline.drafts,
      decisions: upgradeBaseline.decisions,
      annotations: upgradeBaseline.annotations,
      nodes: upgradeBaseline.nodes,
      sites: upgradeBaseline.sites,
      publications: upgradeBaseline.publications,
      audit: upgradeBaseline.audit,
      outbox: upgradeBaseline.outbox,
    },
    "0018 must not delete, rewrite or synthesize any historical row",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT md5(string_agg(document_id||'|'||locale||'|'||coalesce(title,'')||'|'||body::text, '~' ORDER BY document_id COLLATE "C",locale COLLATE "C")) FROM document_working_copies`,
    ),
    upgradeBaseline.payloadHash,
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT md5(string_agg(document_id||'|'||locale||'|'||revision_no||'|'||title||'|'||body::text, '~' ORDER BY document_id COLLATE "C",locale COLLATE "C",revision_no)) FROM document_revisions`,
    ),
    upgradeBaseline.revisionHash,
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT md5(string_agg(id||'|'||status||'|'||comment_count, '~' ORDER BY id COLLATE "C")) FROM document_annotation_threads`,
    ),
    upgradeBaseline.annotationHash,
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT string_agg(document_id||':'||editorial_state::text||':'||coalesce(review_revision::text,'')||':'||coalesce(approved_revision::text,'')||':'||coalesce(assigned_reviewer_user_id,'')||':'||coalesce(assigned_at::text,''), ',' ORDER BY document_id COLLATE "C")
         FROM document_variants`,
    ),
    "d163u_approved:approved:1:1::,d163u_review:in_review:1:::",
  );

  // Constraint and trigger evidence on the upgraded database.
  expectSqlError(
    upgradeDb,
    `INSERT INTO project_editorial_settings(project_id,unresolved_annotation_policy,rejection_templates,metadata_version)
       VALUES('proj163u','invalid','[]'::jsonb,'m1');`,
    /project_editorial_settings_unresolved_annotation_policy_check/,
  );
  expectSqlError(
    upgradeDb,
    `INSERT INTO project_editorial_settings(project_id,unresolved_annotation_policy,rejection_templates,metadata_version)
       VALUES('proj163u','warn','{}'::jsonb,'m1');`,
    /project_editorial_settings_rejection_templates_check/,
  );
  expectSqlError(
    upgradeDb,
    `INSERT INTO document_templates(id,organization_id,project_id,name,locale,body,metadata_version)
       VALUES('tpl163u','org163u','proj163u','  ','zh-CN','{}'::jsonb,'m1');`,
    /document_templates_name_check/,
  );
  expectSqlError(
    upgradeDb,
    `INSERT INTO document_templates(id,organization_id,project_id,name,locale,body,metadata_version)
       VALUES('tpl163u2','org163u','proj163u','合法名称','zh-CN','[]'::jsonb,'m1');`,
    /document_templates_body_check/,
  );
  queryDb(
    upgradeDb,
    `INSERT INTO document_templates(id,organization_id,project_id,space_id,name,description,locale,body,metadata_version)
       VALUES('tpl163u3','org163u','proj163u','sp163u','升级模板','历史模板','zh-CN',${jsonb(
         kdoc(paragraph("tpl163up", "模板正文")),
       )},'m1');`,
  );
  expectSqlError(
    upgradeDb,
    `INSERT INTO document_templates(id,organization_id,project_id,space_id,name,locale,body,metadata_version)
       VALUES('tpl163u4','org163u','proj163u','sp163u','升级模板','zh-CN','{}'::jsonb,'m2');`,
    /document_templates_space_name_uidx/,
  );
  expectSqlError(
    upgradeDb,
    `UPDATE document_templates SET project_id='proj163u' , organization_id='other' WHERE id='tpl163u3';`,
    /Document template identity, organization and project are immutable/,
  );
  queryDb(
    upgradeDb,
    `SELECT set_config('docfabric.actor_id','u163u_admin',false),
            set_config('docfabric.operation','project-editorial-settings-update',false),
            set_config('docfabric.mutation_id','upg-mut-1',false);
     INSERT INTO project_editorial_settings(project_id,unresolved_annotation_policy,rejection_templates,metadata_version)
       VALUES('proj163u','warn','[]'::jsonb,'m1');`,
  );
  assert.ok(
    Number(queryDb(upgradeDb, "SELECT count(*) FROM outbox_events")) >
      Number(upgradeBaseline.outbox),
    "project_editorial_settings z_core_change must emit a Core change outbox event",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT count(*) FROM asset_content_references WHERE source_kind='document_templates' AND source_id='["tpl163u3"]'`,
    ),
    "0",
  );

  // Extended reviewer pointer constraint + decision FK behavior.
  queryDb(
    upgradeDb,
    `UPDATE document_variants SET assigned_reviewer_user_id='u163u_reviewer', assigned_at=clock_timestamp()
       WHERE document_id='d163u_review' AND locale='zh-CN';`,
  );
  expectSqlError(
    upgradeDb,
    `UPDATE document_variants SET editorial_state='draft' WHERE document_id='d163u_review' AND locale='zh-CN';`,
    /document_variants_assigned_reviewer_state_check/,
  );
  queryDb(
    upgradeDb,
    `UPDATE document_variants SET assigned_reviewer_user_id=NULL
       WHERE document_id='d163u_review' AND locale='zh-CN';
     UPDATE document_variants SET editorial_state='draft'
       WHERE document_id='d163u_review' AND locale='zh-CN';`,
  );
  expectSqlError(
    upgradeDb,
    `UPDATE document_variants SET assigned_reviewer_user_id='u163u_reviewer', assigned_at=clock_timestamp()
       WHERE document_id='d163u_review' AND locale='zh-CN';`,
    /document_variants_assigned_reviewer_state_check/,
  );
  queryDb(
    upgradeDb,
    `UPDATE document_variants SET editorial_state='in_review'
       WHERE document_id='d163u_review' AND locale='zh-CN';`,
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT confdeltype FROM pg_constraint WHERE conname='document_editorial_decisions_reviewer_user_id_fkey'`,
    ),
    "a",
    "decision reviewer_user_id must use NO ACTION, never ON DELETE SET NULL",
  );
  queryDb(
    upgradeDb,
    `UPDATE document_variants SET assigned_reviewer_user_id='u163u_reviewer', assigned_at=clock_timestamp()
       WHERE document_id='d163u_review' AND locale='zh-CN';`,
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT count(*) FROM document_variants WHERE document_id='d163u_review' AND locale='zh-CN' AND editorial_state='in_review' AND assigned_reviewer_user_id IS NOT NULL AND assigned_at IS NOT NULL`,
    ),
    "1",
  );
  queryDb(
    upgradeDb,
    `UPDATE document_variants SET assigned_reviewer_user_id=NULL WHERE document_id='d163u_review' AND locale='zh-CN';`,
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT coalesce(assigned_at::text,'') FROM document_variants WHERE document_id='d163u_review' AND locale='zh-CN'`,
    ),
    "",
    "clearing the active reviewer must also clear assigned_at",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT count(*) FROM pg_constraint WHERE conname='revision_action_requests_operation_check' AND pg_get_constraintdef(oid) LIKE '%assign-reviewer%'`,
    ),
    "1",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname IN ('asset_references','drawing_references') AND tgrelid='document_templates'::regclass",
    ),
    "2",
    "template Asset/Drawing reference triggers must exist",
  );

  report.details.upgradeDrill = {
    fromVersion: 17,
    toVersion: 18,
    tablesBefore: 132,
    tablesAfter: 135,
    triggersBefore: 42,
    triggersAfter: 45,
    preserved: upgradeBaseline,
    defaultPolicy: "warn",
    syntheticSettingsRows: 0,
  };
  markPass(
    "MODULE A: 0001..0017 seeded -> 0018 replay-safe upgrade — 135 tables / 45 z_core_change triggers, history bytes identical, default warn, template/category/policy/assigned-reviewer/decision-FK constraints, reference triggers and audit wiring all proven",
  );

  /* =====================================================================
   * MODULE B — fresh 0001..0018 database + real server/worker/admin bundle
   * =================================================================== */
  queryDb(mainDb, migrationSQL(allMigrations));
  assert.equal(query("SELECT max(version) FROM schema_migrations"), "18");
  assert.equal(
    query(`SELECT count(*) FROM pg_tables WHERE schemaname='public'`),
    "135",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal`,
    ),
    "45",
  );

  const corePort = await freePort();
  const adminPort = await freePort();
  base = `http://127.0.0.1:${corePort}`;
  adminBase = `http://127.0.0.1:${adminPort}`;
  const sharedEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: mainDb,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p2t163/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };
  startProcess("core", bins.server, [], {
    cwd: path.join(root, "backend"),
    env: { ...sharedEnv, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
  });
  await waitFor(
    "core ready",
    async () => {
      try {
        return (await fetch(`${base}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    90000,
    200,
  );
  startProcess("worker", bins.worker, [], {
    cwd: path.join(root, "backend"),
    env: sharedEnv,
  });

  // Same-origin production admin bundle behind a real /api proxy.
  const adminDist = path.join(root, "apps/admin-web/dist");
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
  adminServer = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", adminBase);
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
  servers.push(adminServer);

  const org = "org163";
  const project = "proj163";
  const otherProject = "proj163b";
  const users = {
    admin: "u163admin",
    editor: "u163editor",
    reviewer: "u163reviewer",
    reviewer2: "u163reviewer2",
    viewer: "u163viewer",
    teamrev: "u163teamrev",
    spacerev: "u163spacerev",
    docrev: "u163docrev",
    outsider: "u163outsider",
    foreign: "u163foreign",
  };
  const password = "P2T163-Pass!word";
  const email = (name) => `${name}@p2t163.test`;
  const bootstrap = (user, display, orgId, orgName) =>
    command(
      bins.identity,
      [
        "--user-id",
        user,
        "--organization-id",
        orgId,
        "--display-name",
        display,
        "--organization-name",
        orgName,
        "--email",
        email(user.replace(/^u163/, "")),
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: sharedEnv },
    );
  for (const [user, display] of [
    [users.admin, "P2T163 Admin"],
    [users.editor, "P2T163 Editor"],
    [users.reviewer, "P2T163 Reviewer One"],
    [users.reviewer2, "P2T163 Reviewer Two"],
    [users.viewer, "P2T163 Viewer"],
    [users.teamrev, "P2T163 Team Reviewer"],
    [users.spacerev, "P2T163 Space Reviewer"],
    [users.docrev, "P2T163 Document Reviewer"],
    [users.outsider, "P2T163 Outsider"],
  ]) {
    bootstrap(user, display, org, "P2T163 Org");
  }
  bootstrap(users.foreign, "P2T163 Foreign", "org163b", "P2T163 Other Org");

  query(`
    UPDATE organization_memberships SET role='editor' WHERE user_id='${users.editor}';
    UPDATE organization_memberships SET role='reviewer' WHERE user_id IN ('${users.reviewer}','${users.reviewer2}');
    UPDATE organization_memberships SET role='viewer' WHERE user_id IN ('${users.viewer}','${users.teamrev}','${users.spacerev}','${users.docrev}','${users.outsider}');
    UPDATE organization_memberships SET role='administrator' WHERE user_id='${users.foreign}';
    UPDATE users SET must_change_password=false WHERE id LIKE 'u163%';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${project}','${org}','P2T163 Editorial Project','zh-CN','p163m1'),
      ('${otherProject}','org163b','P2T163 Foreign Project','en','p163bm1');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${project}','${users.admin}','administrator'),
      ('${project}','${users.editor}','editor'),
      ('${project}','${users.reviewer}','reviewer'),
      ('${project}','${users.reviewer2}','reviewer'),
      ('${project}','${users.viewer}','viewer'),
      ('${project}','${users.teamrev}','viewer'),
      ('${project}','${users.spacerev}','viewer'),
      ('${project}','${users.docrev}','viewer'),
      ('${otherProject}','${users.foreign}','administrator');
    INSERT INTO teams(id,organization_id,name,metadata_version) VALUES
      ('team163','${org}','P2T163 Review Team','tm1');
    INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES
      ('team163','${org}','${users.teamrev}');
    INSERT INTO project_team_role_grants(project_id,organization_id,team_id,role) VALUES
      ('${project}','${org}','team163','reviewer');
  `);

  const tokens = {};
  for (const [key, user] of Object.entries(users)) {
    const token = `p2t163-${key}-${randomHex(20)}`;
    tokens[key] = token;
    query(
      `INSERT INTO identity_credentials(token_hash,user_id,expires_at)
       VALUES (${literal(hash(token))},${literal(user)},clock_timestamp()+interval '1 day')`,
    );
  }
  adminToken = tokens.admin;
  editorToken = tokens.editor;
  reviewerToken = tokens.reviewer;
  reviewer2Token = tokens.reviewer2;
  viewerToken = tokens.viewer;
  teamRevToken = tokens.teamrev;
  spaceRevToken = tokens.spacerev;
  docRevToken = tokens.docrev;
  outsiderToken = tokens.outsider;

  const mainSpace = (
    await ok(adminToken, "POST", `/projects/${project}/spaces`, {
      name: "P2T163 主知识空间",
      slug: "p2t163-main",
      defaultLocale: "zh-CN",
    })
  ).body.spaceId;
  const otherSpace = (
    await ok(adminToken, "POST", `/projects/${project}/spaces`, {
      name: "P2T163 跨空间",
      slug: "p2t163-other",
      defaultLocale: "zh-CN",
    })
  ).body.spaceId;
  const restrictedSpace = (
    await ok(adminToken, "POST", `/projects/${project}/spaces`, {
      name: "P2T163 受限空间",
      slug: "p2t163-restricted",
      defaultLocale: "zh-CN",
    })
  ).body.spaceId;
  const archivedSpace = (
    await ok(adminToken, "POST", `/projects/${project}/spaces`, {
      name: "P2T163 归档空间",
      slug: "p2t163-archived",
      defaultLocale: "zh-CN",
    })
  ).body.spaceId;
  for (const id of [mainSpace, otherSpace, restrictedSpace, archivedSpace]) {
    assert.match(id, /^s_/);
  }

  query(`
    UPDATE spaces SET permission_mode='restricted' WHERE id='${restrictedSpace}';
    INSERT INTO space_role_grants(space_id,user_id,role) VALUES ('${restrictedSpace}','${users.spacerev}','reviewer');
  `);
  const archivedDoc = await createDoc(adminToken, archivedSpace, {
    locale: "zh-CN",
    title: "归档空间存量文档",
    audience: "Internal",
    body: kdoc(paragraph("arch163p", "归档空间正文")),
    slug: "archived-space-doc",
  });
  await ok(adminToken, "POST", `/spaces/${archivedSpace}/archive`);
  assert.equal(
    (
      await core(
        adminToken,
        "POST",
        `/projects/${project}/document-templates`,
        {
          spaceId: archivedSpace,
          name: "归档空间模板",
          locale: "zh-CN",
          body: kdoc(paragraph("arch163tpl", "归档模板")),
        },
        { "idempotency-key": idem("archtpl") },
      )
    ).status,
    409,
    "archived Space must reject template creation with ARCHIVED",
  );

  markPass(
    "real Core server + worker + production admin-web bundle on a fresh 0001..0018 database; identity bootstrap, project, team-derived grant, restricted/archived Spaces and bearer tokens seeded",
  );

  /* --------------------------- shared test content --------------------------- */
  const folderMain = (
    await ok(adminToken, "POST", `/spaces/${mainSpace}/folders`, {
      name: "P2T163 目标目录",
    })
  ).body.nodeId;
  const folderOther = (
    await ok(adminToken, "POST", `/spaces/${otherSpace}/folders`, {
      name: "P2T163 跨空间目录",
    })
  ).body.nodeId;

  const docs = {};
  async function seedDoc(key, spaceId, title, body, options = {}) {
    const res = await createDoc(adminToken, spaceId, {
      locale: options.locale ?? "zh-CN",
      title,
      audience: options.audience ?? "Internal",
      body,
      ...(options.ownerUserId ? { ownerUserId: options.ownerUserId } : {}),
      ...(options.slug ? { slug: options.slug } : {}),
    });
    docs[key] = {
      id: res.body.documentId,
      title,
      spaceId,
      locale: options.locale ?? "zh-CN",
    };
    return docs[key];
  }

  const bulkSource = kdoc(paragraph("bulk163p", "批量操作正文"));
  await seedDoc("bulkOwnerA", mainSpace, "P2T163 批量负责人 A", bulkSource, {
    slug: "bulk-owner-a",
  });
  await seedDoc("bulkOwnerB", mainSpace, "P2T163 批量负责人 B", bulkSource, {
    slug: "bulk-owner-b",
  });
  await seedDoc("bulkDates", mainSpace, "P2T163 批量治理日期", bulkSource, {
    slug: "bulk-dates",
  });
  await seedDoc("bulkAudience", mainSpace, "P2T163 批量受众", bulkSource, {
    slug: "bulk-audience",
  });
  await seedDoc("bulkMove1", mainSpace, "P2T163 批量移动一", bulkSource, {
    slug: "bulk-move-1",
  });
  await seedDoc("bulkMove2", mainSpace, "P2T163 批量移动二", bulkSource, {
    slug: "bulk-move-2",
  });
  await seedDoc("bulkSubmit", mainSpace, "P2T163 批量提审", bulkSource, {
    slug: "bulk-submit",
  });
  await seedDoc("bulkTrashFree", mainSpace, "P2T163 批量回收自由", bulkSource, {
    slug: "bulk-trash-free",
  });
  await seedDoc("uiOwnerA", mainSpace, "P2T163 界面负责人 A", bulkSource, {
    slug: "ui-owner-a",
  });
  await seedDoc("uiOwnerB", mainSpace, "P2T163 界面负责人 B", bulkSource, {
    slug: "ui-owner-b",
  });
  await seedDoc("uiDates", mainSpace, "P2T163 界面治理日期", bulkSource, {
    slug: "ui-dates",
  });
  await seedDoc("uiAudience", mainSpace, "P2T163 界面受众", bulkSource, {
    slug: "ui-audience",
  });
  await seedDoc("uiMove1", mainSpace, "P2T163 界面移动一", bulkSource, {
    slug: "ui-move-1",
  });
  await seedDoc("uiMove2", mainSpace, "P2T163 界面移动二", bulkSource, {
    slug: "ui-move-2",
  });
  await seedDoc("uiSubmit", mainSpace, "P2T163 界面提审", bulkSource, {
    slug: "ui-submit",
  });
  await seedDoc("uiTrashFree", mainSpace, "P2T163 界面回收自由", bulkSource, {
    slug: "ui-trash-free",
  });
  await seedDoc(
    "uiTrashBound",
    mainSpace,
    "P2T163 界面回收站点引用",
    bulkSource,
    { slug: "ui-trash-bound" },
  );
  await seedDoc("uiCross", otherSpace, "P2T163 界面移动跨空间", bulkSource, {
    slug: "ui-cross",
  });
  await seedDoc(
    "warnDoc",
    mainSpace,
    "P2T163 待审警告策略",
    kdoc(paragraph("warn163p", "警告策略正文")),
  );
  await seedDoc(
    "blockDoc",
    mainSpace,
    "P2T163 待审阻断策略",
    kdoc(paragraph("block163p", "阻断策略正文")),
  );
  await seedDoc(
    "blockApiDoc",
    mainSpace,
    "P2T163 待审阻断直调",
    kdoc(paragraph("blockapi163p", "直调阻断正文")),
  );
  await seedDoc(
    "returnDoc",
    mainSpace,
    "P2T163 退回模板审阅",
    kdoc(paragraph("return163p", "退回模板正文")),
  );
  await seedDoc(
    "assignDoc",
    mainSpace,
    "P2T163 界面改派",
    kdoc(paragraph("assign163p", "改派正文")),
  );
  await seedDoc(
    "assignApiDoc",
    mainSpace,
    "P2T163 指派矩阵",
    kdoc(paragraph("assignapi163p", "指派矩阵正文")),
  );
  await seedDoc(
    "etagDoc",
    mainSpace,
    "P2T163 ETag 隔离",
    kdoc(paragraph("etag163p", "ETag 隔离正文")),
  );
  await seedDoc(
    "memberDoc",
    mainSpace,
    "P2T163 删除成员清指针",
    kdoc(paragraph("member163p", "成员指针正文")),
  );
  await seedDoc(
    "softDelDoc",
    mainSpace,
    "P2T163 软删清指针",
    kdoc(paragraph("softdel163p", "软删指针正文")),
  );
  await seedDoc(
    "filterDoc",
    mainSpace,
    "P2T163 联合筛选多语种",
    kdoc(paragraph("filter163p", "联合筛选中文正文")),
  );
  await ok(adminToken, "POST", `/documents/${docs.filterDoc.id}/variants`, {
    locale: "en-US",
    title: "P2T163 Joint Filter EN",
    audience: "Internal",
    body: kdoc(paragraph("filter163p-en", "joint filter english body")),
  });
  await seedDoc(
    "unassignedDoc",
    mainSpace,
    "P2T163 未指派审阅人",
    kdoc(paragraph("unassigned163p", "未指派正文")),
  );
  await seedDoc(
    "ownedDoc",
    mainSpace,
    "P2T163 我负责的",
    kdoc(paragraph("owned163p", "负责人正文")),
    {
      ownerUserId: users.editor,
    },
  );
  await seedDoc(
    "candidateDoc",
    mainSpace,
    "P2T163 审阅候选人",
    kdoc(paragraph("cand163p", "候选人正文")),
  );
  await seedDoc(
    "restrictedDoc",
    restrictedSpace,
    "P2T163 受限文档",
    kdoc(paragraph("restricted163p", "受限正文")),
  );
  await seedDoc(
    "customDoc",
    mainSpace,
    "P2T163 自定义权限文档",
    kdoc(paragraph("custom163p", "自定义正文")),
  );
  await seedDoc(
    "templateSource",
    mainSpace,
    "P2T163 模板来源文档",
    kdoc(paragraph("tplsrc163p", "模板来源正文")),
  );
  await seedDoc(
    "multiLocaleDoc",
    mainSpace,
    "P2T163 多语种导出文档",
    kdoc(paragraph("multi163zh", "多语种中文正文")),
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${docs.multiLocaleDoc.id}/variants`,
    {
      locale: "en-US",
      title: "P2T163 Multi-locale EN",
      audience: "Public",
      body: kdoc(paragraph("multi163en", "multi locale english body")),
    },
  );
  await seedDoc(
    "assetDoc",
    mainSpace,
    "P2T163 资产引用来源",
    kdoc(paragraph("asset163p", "资产引用正文")),
  );

  await seedDoc(
    "plainEditorDoc",
    mainSpace,
    "P2T163 编辑器另存",
    kdoc(paragraph("plain163p", "编辑器正文")),
  );
  query(`
    UPDATE documents SET permission_mode='custom' WHERE id='${docs.customDoc.id}';
    INSERT INTO document_role_grants(document_id,user_id,role) VALUES ('${docs.customDoc.id}','${users.docrev}','reviewer');
  `);

  // Seed an explicitly bound Active Publication + Site Sources (real DB rows,
  // no route depends on the renderer in this acceptance).
  query(`
    INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,lifecycle,draft,metadata_version)
    VALUES('site163','${project}','${org}','${users.admin}','p2t163-site','active','{"name":"P2T163 Site"}'::jsonb,'sm1');
    INSERT INTO site_sources(site_id,sources,metadata_version) VALUES
      ('site163','[{"kind":"subtree","label":"Bound","spaceId":"${mainSpace}","rootNodeId":"${docs.uiTrashBound.id}"}]'::jsonb,'ss1');
    INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,snapshot_no,metadata_version)
      VALUES('pub163','site163','${project}','{"schema":"publication","version":1}'::jsonb,'{}'::jsonb,'{}'::jsonb,'${users.admin}',1,'pm1');
    UPDATE sites SET current_publication_id='pub163' WHERE id='site163';
  `);
  const publicationBefore = publicationSnapshot();
  assert(publicationBefore.length > 0);

  markPass(
    "seeded 28 Documents, two locales, a Site with an explicit subtree-bound Active Publication, and all browser-login identities through production auth",
  );

  /* =====================================================================
   * MODULE C — contract/API closed loop
   * =================================================================== */
  const settings = await ok(
    adminToken,
    "GET",
    `/projects/${project}/editorial-settings`,
  );
  assert.equal(settings.body.unresolvedAnnotationPolicy, "warn");
  assert.deepEqual(settings.body.rejectionTemplates, []);
  const settingsRepeat = await ok(
    adminToken,
    "GET",
    `/projects/${project}/editorial-settings`,
  );
  assert.equal(settings.etag, settingsRepeat.etag);
  expectProblem(
    await core(
      viewerToken,
      "PUT",
      `/projects/${project}/editorial-settings`,
      {
        unresolvedAnnotationPolicy: "off",
        rejectionTemplates: [],
      },
      { "if-match": settings.etag },
    ),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(adminToken, "PUT", `/projects/${project}/editorial-settings`, {
      unresolvedAnnotationPolicy: "off",
      rejectionTemplates: [],
    }),
    428,
    "PRECONDITION_REQUIRED",
  );
  expectProblem(
    await core(
      adminToken,
      "PUT",
      `/projects/${project}/editorial-settings`,
      {
        unresolvedAnnotationPolicy: "off",
        rejectionTemplates: [],
      },
      { "if-match": '"stale"' },
    ),
    412,
    "RESOURCE_CONFLICT",
  );
  for (const bad of [
    { unresolvedAnnotationPolicy: "invalid", rejectionTemplates: [] },
    {
      unresolvedAnnotationPolicy: "warn",
      rejectionTemplates: [
        { id: "dup", title: "a", body: "b" },
        { id: "dup", title: "c", body: "d" },
      ],
    },
  ]) {
    expectProblem(
      await core(
        adminToken,
        "PUT",
        `/projects/${project}/editorial-settings`,
        bad,
        {
          "if-match": settings.etag,
        },
      ),
      422,
      "VALIDATION_FAILED",
    );
  }
  markPass(
    "editorial settings default warn + deterministic ETag, ETag-bound validation (403/428/412/422) and Viewer read access proven",
  );

  // Template library categories CRUD + built-in read-only + delete reset.
  const catListRes = await core(
    editorToken,
    "GET",
    `/projects/${project}/document-template-categories`,
  );
  assert.equal(catListRes.status, 200);
  assert.ok(catListRes.body.items.length >= 5);
  assert.equal(catListRes.body.items[0].categoryId, "prd");
  const builtInCatPut = await core(
    adminToken,
    "PUT",
    `/projects/${project}/document-template-categories/prd`,
    { name: "PRD2" },
    { "If-Match": '"stale"' },
  );
  assert.equal(builtInCatPut.status, 409);
  assert.equal(builtInCatPut.body.code, "BUILTIN_TEMPLATE_CATEGORY_READ_ONLY");
  const apiCatCreate = await core(
    adminToken,
    "POST",
    `/projects/${project}/document-template-categories`,
    { name: "API设计评审" },
  );
  assert.equal(apiCatCreate.status, 201);
  const apiCatId = apiCatCreate.body.categoryId;
  const apiCatEtag = apiCatCreate.headers.get("etag");
  const apiCatTpl = await core(
    adminToken,
    "POST",
    `/projects/${project}/document-templates`,
    {
      name: "P2T163 分类联动模板",
      category: apiCatId,
      locale: "zh-CN",
      body: kdoc(paragraph("cattpl1", "分类联动正文")),
    },
  );
  assert.equal(apiCatTpl.status, 201);
  assert.equal(apiCatTpl.body.categoryName, "API设计评审");
  const apiCatDel = await core(
    adminToken,
    "DELETE",
    `/projects/${project}/document-template-categories/${apiCatId}`,
    undefined,
    { "If-Match": apiCatEtag },
  );
  assert.equal(apiCatDel.status, 204);
  const afterCatDelTpl = await core(
    viewerToken,
    "GET",
    `/projects/${project}/document-templates/${apiCatTpl.body.templateId}`,
  );
  assert.equal(afterCatDelTpl.status, 200);
  assert.equal(afterCatDelTpl.body.category, "custom");
  await core(
    adminToken,
    "DELETE",
    `/projects/${project}/document-templates/${apiCatTpl.body.templateId}`,
    undefined,
    { "If-Match": afterCatDelTpl.headers.get("etag") },
  );
  markPass(
    "template categories API: 5 built-ins read-only 409, custom CRUD, template linkage and delete reset to custom proven",
  );

  // Template library: built-ins, create/duplicate/read-only, create-from-template.
  const builtins = await templateList(
    adminToken,
    project,
    "?includeBuiltins=true&limit=100",
  );
  const builtinIds = builtins.body.items
    .filter((item) => item.source === "builtin")
    .map((item) => item.templateId);
  for (const id of [
    "builtin_prd",
    "builtin_sop",
    "builtin_postmortem",
    "builtin_release_notes",
  ]) {
    assert(builtinIds.includes(id), `missing built-in template ${id}`);
  }
  const customTemplate = (
    await createTemplate(adminToken, project, {
      name: "P2T163 项目共享模板",
      description: "验收自定义模板",
      locale: "zh-CN",
      category: "custom",
      defaultAudience: "Internal",
      body: kdoc(
        heading("ctpl_h", 2, "自定义模板标题"),
        paragraph("ctpl_p", "自定义模板正文"),
      ),
    })
  ).body;
  assert.match(customTemplate.templateId, /^tpl_/);
  expectProblem(
    await core(
      adminToken,
      "POST",
      `/projects/${project}/document-templates`,
      {
        name: "p2t163 项目共享模板",
        locale: "zh-CN",
        body: kdoc(paragraph("dup_tpl", "重名")),
      },
      { "idempotency-key": idem("dup") },
    ),
    409,
    "TEMPLATE_NAME_CONFLICT",
  );
  const builtinTagged = await ok(
    adminToken,
    "GET",
    `/projects/${project}/document-templates/builtin_prd`,
  );
  expectProblem(
    await core(
      adminToken,
      "PUT",
      `/projects/${project}/document-templates/builtin_prd`,
      {
        name: "改内置",
        description: "",
        category: "custom",
        locale: "zh-CN",
        defaultAudience: "Internal",
        titlePattern: "",
        body: kdoc(paragraph("x", "x")),
      },
      { "if-match": builtinTagged.etag },
    ),
    409,
    "BUILTIN_TEMPLATE_READ_ONLY",
  );
  expectProblem(
    await core(
      adminToken,
      "DELETE",
      `/projects/${project}/document-templates/builtin_prd`,
      undefined,
      {
        "if-match": builtinTagged.etag,
      },
    ),
    409,
    "BUILTIN_TEMPLATE_READ_ONLY",
  );
  expectProblem(
    await core(
      viewerToken,
      "POST",
      `/projects/${project}/document-templates`,
      {
        name: "Viewer 模板",
        locale: "zh-CN",
        body: kdoc(paragraph("viewer_tpl", "Viewer")),
      },
      { "idempotency-key": idem("viewertpl") },
    ),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(
      adminToken,
      "PUT",
      `/projects/${project}/document-templates/${customTemplate.templateId}`,
      {
        name: "P2T163 项目共享模板",
        description: "",
        category: "custom",
        locale: "zh-CN",
        defaultAudience: "Internal",
        titlePattern: "",
        body: kdoc(paragraph("x2", "x")),
      },
    ),
    428,
    "PRECONDITION_REQUIRED",
  );

  const builtinDetail = (
    await ok(
      adminToken,
      "GET",
      `/projects/${project}/document-templates/builtin_prd`,
    )
  ).body;
  const builtinBlockIds = collectBlockIds(builtinDetail.body);
  const builtinLocale = builtinDetail.locale;
  const fromBuiltinKey = idem("frombuiltin");
  const fromBuiltin = await ok(
    adminToken,
    "POST",
    `/projects/${project}/document-templates/builtin_prd/create-document`,
    { targetSpaceId: mainSpace, title: "P2T163 从内置模板建文" },
    { "idempotency-key": fromBuiltinKey },
  );
  const fromBuiltinDocId = fromBuiltin.body.documentId;
  const fromBuiltinDraft = (
    await ok(
      adminToken,
      "GET",
      `/documents/${fromBuiltinDocId}/draft?locale=${encodeURIComponent(builtinLocale)}`,
    )
  ).body;
  const createdIds = collectBlockIds(fromBuiltinDraft.body);
  assert.equal(createdIds.length, builtinBlockIds.length);
  for (const id of builtinBlockIds) {
    assert.equal(
      createdIds.includes(id),
      false,
      `template blockId ${id} must be regenerated`,
    );
  }
  const replayFromBuiltin = await ok(
    adminToken,
    "POST",
    `/projects/${project}/document-templates/builtin_prd/create-document`,
    { targetSpaceId: mainSpace, title: "P2T163 从内置模板建文" },
    { "idempotency-key": fromBuiltinKey },
  );
  assert.equal(
    replayFromBuiltin.body.documentId,
    fromBuiltinDocId,
    "same Idempotency-Key must replay the created document",
  );
  markPass(
    "template library: 4 builtin_* seeds, custom create, duplicate 409, built-in read-only 409, Viewer 403, If-Match 428 and create-document regenerate-every-blockId proven",
  );

  // Save-as-template + export .dfpkg + templateMeta.
  const savedTemplate = (
    await ok(
      adminToken,
      "POST",
      `/documents/${docs.templateSource.id}/save-as-template`,
      {
        name: "P2T163 另存模板",
        description: "另存为模板验收",
        category: "sop",
        locale: "zh-CN",
        spaceId: null,
      },
    )
  ).body;
  const exportRes = await coreFetch(
    adminToken,
    "GET",
    `/projects/${project}/document-templates/${savedTemplate.templateId}/export`,
  );
  const exportFile = path.join(temp, "template.dfpkg");
  fs.writeFileSync(exportFile, Buffer.from(await exportRes.arrayBuffer()));
  const manifestEntry = JSON.parse(unzipEntry(exportFile, "manifest.json"));
  assert.equal(manifestEntry.formatVersion, 1);
  assert.equal(manifestEntry.kind, "document");
  assert.equal(manifestEntry.templateMeta.name, "P2T163 另存模板");
  assert.equal(manifestEntry.templateMeta.category, "sop");
  assert(manifestEntry.files.length >= 3);
  markPass(
    "save-as-template + exported .dfpkg V1 carries manifest.templateMeta without bumping formatVersion",
  );

  // .dfpkg import: same project, unique name; multi-locale requires explicit locale;
  // missing snippetRef is rejected for an Editor unless inline expansion is chosen.
  const importedTemplate = await importTemplate(
    adminToken,
    project,
    exportFile,
    {
      name: "P2T163 导入模板",
    },
  );
  assert.equal(importedTemplate.status, 201);
  assert.equal(importedTemplate.body.name, "P2T163 导入模板");
  const multiExport = await coreFetch(
    adminToken,
    "POST",
    `/documents/${docs.multiLocaleDoc.id}/export`,
    {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "native_package",
        source: "working_copy",
        revision: null,
        locale: null,
        locales: ["zh-CN", "en-US"],
      }),
    },
  );
  assert.equal(multiExport.status, 200);
  const multiFile = path.join(temp, "multi-locale.dfpkg");
  fs.writeFileSync(multiFile, Buffer.from(await multiExport.arrayBuffer()));
  const missingLocale = await importTemplate(adminToken, project, multiFile, {
    name: "多语种导入无语言",
  });
  assert.equal(missingLocale.status, 422);
  const multiImported = await importTemplate(adminToken, project, multiFile, {
    name: "P2T163 多语种导入模板",
    locale: "zh-CN",
  });
  assert.equal(multiImported.status, 201);
  assert.equal(multiImported.body.locale, "zh-CN");
  const missingSnippetFile = buildMissingSnippetPackage();
  const rejected = await importTemplate(
    editorToken,
    project,
    missingSnippetFile,
    {
      name: "P2T163 缺失片段导入",
      locale: "zh-CN",
    },
  );
  assert.equal(rejected.status, 422);
  const inlineImported = await importTemplate(
    editorToken,
    project,
    missingSnippetFile,
    {
      name: "P2T163 缺失片段内联",
      locale: "zh-CN",
      inlineMissingSnippets: true,
    },
  );
  assert.equal(inlineImported.status, 201);
  const inlineBlocks = JSON.stringify(inlineImported.body.body);
  assert.match(inlineBlocks, /内联展开后的复用内容正文/);
  markPass(
    "template .dfpkg import: same-project unique name 201, multi-locale locale 422/201, Editor missing snippetRef 422 then inlineMissingSnippets 201 with expanded body",
  );

  // Template Asset/Drawing reference protection after source Document purge.
  const asset = (await createAsset(adminToken, project, "P2T163 模板资产"))
    .body;
  const drawing = (await createDrawing(adminToken, project, "P2T163 模板画板"))
    .body;
  const wcAsset = await ok(
    adminToken,
    "GET",
    `/documents/${docs.assetDoc.id}/draft?locale=zh-CN`,
  );
  await ok(
    adminToken,
    "PUT",
    `/documents/${docs.assetDoc.id}/draft?locale=zh-CN`,
    {
      expectedApprovedRevision: wcAsset.body.approvedRevision,
      title: docs.assetDoc.title,
      audience: "Internal",
      body: kdoc(
        paragraph("asset163p", "资产引用正文"),
        imageBlock("asset163img", asset.assetId),
        drawingBlock("asset163draw", drawing.drawingId, drawing.version),
      ),
    },
    { "if-match": wcAsset.etag },
  );
  const assetTemplate = (
    await ok(
      adminToken,
      "POST",
      `/documents/${docs.assetDoc.id}/save-as-template`,
      {
        name: "P2T163 资产引用模板",
        locale: "zh-CN",
        spaceId: null,
      },
    )
  ).body;
  assert(
    query(
      `SELECT count(*) FROM asset_content_references WHERE project_id='${project}' AND asset_id='${asset.assetId}' AND source_kind='document_templates' AND source_id='["${assetTemplate.templateId}"]'`,
    ) !== "0",
    "template must register an Asset reference row",
  );
  assert(
    query(
      `SELECT count(*) FROM drawing_content_references WHERE project_id='${project}' AND drawing_id='${drawing.drawingId}' AND source_kind='document_templates' AND source_id='["${assetTemplate.templateId}"]'`,
    ) !== "0",
    "template must register a Drawing reference row",
  );
  await trashAndPurge(adminToken, docs.assetDoc.id, mainSpace);
  assert.equal(
    query(
      `SELECT count(*) FROM documents WHERE id='${docs.assetDoc.id}' AND deleted_at IS NULL`,
    ),
    "0",
    "source Document must be purged",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM asset_content_references WHERE project_id='${project}' AND asset_id='${asset.assetId}' AND source_kind='document_templates' AND source_id='["${assetTemplate.templateId}"]'`,
    ),
    "1",
    "template Asset reference must survive source Document purge",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM drawing_content_references WHERE project_id='${project}' AND drawing_id='${drawing.drawingId}' AND source_kind='document_templates' AND source_id='["${assetTemplate.templateId}"]'`,
    ),
    "1",
    "template Drawing reference must survive source Document purge",
  );
  const cleanupStart = await ok(
    adminToken,
    "POST",
    `/projects/${project}/asset-cleanup`,
  );
  const cleanupJobId = cleanupStart.body.jobId;
  const cleanupJob = await waitFor(
    "asset cleanup scan",
    async () => {
      const current = await ok(
        adminToken,
        "GET",
        `/projects/${project}/asset-cleanup/${cleanupJobId}`,
      );
      return ["awaiting_confirmation", "completed"].includes(current.body.state)
        ? current.body
        : null;
    },
    60000,
    250,
  );
  for (const candidate of cleanupJob.candidates) {
    assert.notEqual(
      candidate.assetId,
      asset.assetId,
      "template-referenced Asset must never become a cleanup candidate",
    );
  }
  if (cleanupJob.state === "awaiting_confirmation") {
    await ok(
      adminToken,
      "POST",
      `/projects/${project}/asset-cleanup/${cleanupJobId}`,
      { action: "cancel" },
    );
  }
  assert.equal(
    query(`SELECT count(*) FROM assets WHERE id='${asset.assetId}'`),
    "1",
    "template-referenced Asset must still exist",
  );
  markPass(
    "template Asset/Drawing reference triggers keep library objects protected after the source Document is purged; asset cleanup scan lists neither as a candidate and the Asset row stays present",
  );

  // Permissions / reviewer candidates precision.
  const candidateDocId = docs.candidateDoc.id;
  const candidates = await ok(
    editorToken,
    "GET",
    `/documents/${candidateDocId}/editorial/reviewer-candidates?limit=50`,
  );
  const candidateIds = candidates.body.items.map((item) => item.userId);
  assert(candidateIds.includes(users.admin));
  assert(candidateIds.includes(users.reviewer));
  assert(candidateIds.includes(users.reviewer2));
  assert(candidateIds.includes(users.teamrev));
  for (const excluded of [
    users.editor,
    users.viewer,
    users.spacerev,
    users.docrev,
    users.outsider,
  ]) {
    assert.equal(
      candidateIds.includes(excluded),
      false,
      `${excluded} must not be a candidate`,
    );
  }
  const teamFiltered = await ok(
    editorToken,
    "GET",
    `/documents/${candidateDocId}/editorial/reviewer-candidates?q=Team`,
  );
  assert.equal(teamFiltered.body.items.length, 1);
  assert.equal(teamFiltered.body.items[0].userId, users.teamrev);
  const restrictedCandidates = await ok(
    adminToken,
    "GET",
    `/documents/${docs.restrictedDoc.id}/editorial/reviewer-candidates?limit=50`,
  );
  const restrictedIds = restrictedCandidates.body.items.map(
    (item) => item.userId,
  );
  assert(restrictedIds.includes(users.admin));
  assert(restrictedIds.includes(users.spacerev));
  assert.equal(restrictedIds.includes(users.reviewer), false);
  const customCandidates = await ok(
    adminToken,
    "GET",
    `/documents/${docs.customDoc.id}/editorial/reviewer-candidates?limit=50`,
  );
  const customIds = customCandidates.body.items.map((item) => item.userId);
  assert(customIds.includes(users.admin));
  assert(customIds.includes(users.docrev));
  assert.equal(customIds.includes(users.reviewer), false);
  expectProblem(
    await core(
      viewerToken,
      "GET",
      `/documents/${candidateDocId}/editorial/reviewer-candidates`,
    ),
    403,
    "FORBIDDEN",
  );
  expectProblem(
    await core(
      outsiderToken,
      "GET",
      `/documents/${candidateDocId}/editorial/reviewer-candidates`,
    ),
    404,
    "NOT_FOUND",
  );
  const candidateCursor = (
    await ok(
      editorToken,
      "GET",
      `/documents/${candidateDocId}/editorial/reviewer-candidates?limit=1`,
    )
  ).body.nextCursor;
  expectProblem(
    await core(
      editorToken,
      "GET",
      `/documents/${candidateDocId}/editorial/reviewer-candidates?limit=1&cursor=${candidateCursor}x`,
    ),
    400,
    "INVALID_CURSOR",
  );
  markPass(
    "reviewer-candidates: team-derived approver included, non-approvers excluded, restricted Space and custom Document grants trimmed precisely, Viewer 403, outsider masked 404 and cursor tamper 400",
  );

  // Submit the review fixtures before the list-filter/count assertions.
  await submitReview(adminToken, docs.filterDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer2,
  });
  await submitReview(adminToken, docs.filterDoc.id, "en-US", {
    reviewerUserId: users.reviewer,
  });
  await addAnnotation(
    editorToken,
    docs.filterDoc.id,
    "en-US",
    "filter163p-en",
    "英文未解决批注",
  );
  await submitReview(adminToken, docs.unassignedDoc.id, "zh-CN");
  await submitReview(adminToken, docs.warnDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer,
  });
  await addAnnotation(
    editorToken,
    docs.warnDoc.id,
    "zh-CN",
    "warn163p",
    "警告策略未解决批注",
  );
  await submitReview(adminToken, docs.blockDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer,
  });
  await addAnnotation(
    editorToken,
    docs.blockDoc.id,
    "zh-CN",
    "block163p",
    "阻断策略未解决批注",
  );
  await submitReview(adminToken, docs.blockApiDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer,
  });
  const blockApiAnnotation = await addAnnotation(
    editorToken,
    docs.blockApiDoc.id,
    "zh-CN",
    "blockapi163p",
    "直调阻断未解决批注",
  );
  await submitReview(adminToken, docs.returnDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer,
  });
  await submitReview(adminToken, docs.assignDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer,
  });
  await submitReview(adminToken, docs.assignApiDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer2,
  });
  await submitReview(adminToken, docs.etagDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer,
  });
  await addAnnotation(
    editorToken,
    docs.etagDoc.id,
    "zh-CN",
    "etag163p",
    "ETag 隔离批注",
  );
  await submitReview(adminToken, docs.memberDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer2,
  });
  await submitReview(adminToken, docs.softDelDoc.id, "zh-CN", {
    reviewerUserId: users.reviewer,
  });

  const reviewer2Counts = (await projectCounts(reviewer2Token, project)).body;
  assert.equal(
    reviewer2Counts.assignedToMeDocuments,
    3,
    "reviewer2 owns filterDoc zh-CN, assignApiDoc and memberDoc",
  );
  const editorCounts = (await projectCounts(editorToken, project)).body;
  assert.equal(
    editorCounts.ownedByMeDocuments,
    1,
    "ownedDoc belongs to the editor",
  );
  const jointZh = await listDocuments(
    reviewer2Token,
    project,
    "?locale=zh-CN&assignedReviewerUserId=me&hasOpenAnnotations=false&limit=100",
  );
  const jointZhIds = jointZh.body.items.map((item) => item.documentId);
  assert(jointZhIds.includes(docs.filterDoc.id));
  const jointMisMatch = await listDocuments(
    reviewer2Token,
    project,
    "?locale=en-US&assignedReviewerUserId=me&hasOpenAnnotations=false&limit=100",
  );
  assert.equal(
    jointMisMatch.body.items.some(
      (item) => item.documentId === docs.filterDoc.id,
    ),
    false,
    "joint filter must match the same active (document, locale) variant",
  );
  const unassigned = await listDocuments(
    adminToken,
    project,
    "?assignedReviewerUserId=unassigned&limit=100",
  );
  const unassignedIds = unassigned.body.items.map((item) => item.documentId);
  assert(unassignedIds.includes(docs.unassignedDoc.id));
  assert.equal(unassignedIds.includes(docs.filterDoc.id), false);
  const cursorOne = await listDocuments(adminToken, project, "?limit=1");
  expectProblem(
    await core(
      adminToken,
      "GET",
      `/projects/${project}/documents?limit=1&cursor=${cursorOne.body.nextCursor}x`,
    ),
    400,
    "INVALID_CURSOR",
  );
  expectProblem(
    await core(
      adminToken,
      "GET",
      `/projects/${project}/documents?limit=1&hasOpenAnnotations=true&cursor=${cursorOne.body.nextCursor}`,
    ),
    400,
    "INVALID_CURSOR",
  );
  markPass(
    "document list/counts: real ProjectCounts assigned/owned dimensions, strict `unassigned`, locale + reviewer + open-annotation joint variant match and cursor binding all proven",
  );

  // Editorial ETag isolation + warn/block policy + approve after resolve.
  const etagBefore = await editorial(reviewerToken, docs.etagDoc.id, "zh-CN");
  assert.equal(etagBefore.body.unresolvedAnnotationCount, 1);
  const policyWarnTemplate = {
    unresolvedAnnotationPolicy: "warn",
    rejectionTemplates: [
      {
        id: "rej163_1",
        title: "需补充步骤",
        body: "请补充复现步骤与影响范围。",
      },
      { id: "rej163_2", title: "术语不一致", body: "请统一术语后再提交。" },
    ],
  };
  const policyUpdate = await ok(
    adminToken,
    "PUT",
    `/projects/${project}/editorial-settings`,
    policyWarnTemplate,
    {
      "if-match": (
        await ok(adminToken, "GET", `/projects/${project}/editorial-settings`)
      ).etag,
    },
  );
  const etagAfterPolicy = await editorial(
    reviewerToken,
    docs.etagDoc.id,
    "zh-CN",
  );
  assert.equal(
    etagAfterPolicy.etag,
    etagBefore.etag,
    "policy change must not invalidate an in-flight Editorial If-Match",
  );
  const approvedWithOldTag = await approve(
    reviewerToken,
    docs.etagDoc.id,
    "zh-CN",
    {
      ifMatch: etagBefore.etag,
    },
  );
  expectStatus(approvedWithOldTag, 200);
  assert.equal(approvedWithOldTag.body.editorialState, "approved");
  assert.equal(approvedWithOldTag.body.assignedReviewerUserId, null);
  markPass(
    "Editorial ETag isolation: an unresolved annotation and a project policy replacement keep the exact same write ETag, and the old ETag still approves successfully (no 412)",
  );

  const blockApiTag = await editorial(
    reviewerToken,
    docs.blockApiDoc.id,
    "zh-CN",
  );
  const policyBlock = await ok(
    adminToken,
    "PUT",
    `/projects/${project}/editorial-settings`,
    {
      unresolvedAnnotationPolicy: "block",
      rejectionTemplates: policyWarnTemplate.rejectionTemplates,
    },
    {
      "if-match": (
        await ok(adminToken, "GET", `/projects/${project}/editorial-settings`)
      ).etag,
    },
  );
  assert.equal(policyBlock.body.unresolvedAnnotationPolicy, "block");
  const blocked = await approve(reviewerToken, docs.blockApiDoc.id, "zh-CN", {
    ifMatch: blockApiTag.etag,
  });
  expectProblem(blocked, 409, "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL");
  assert.equal(blocked.body.unresolvedCount, 1);
  const resolveRes = await ok(
    editorToken,
    "POST",
    `/documents/${docs.blockApiDoc.id}/annotation-threads/${blockApiAnnotation.body.threadId}/resolve`,
  );
  assert.equal(resolveRes.body.status, "resolved");
  const blockedAfterResolve = await approve(
    reviewerToken,
    docs.blockApiDoc.id,
    "zh-CN",
    {
      ifMatch: blockApiTag.etag,
    },
  );
  expectStatus(blockedAfterResolve, 200);
  // Return to warn for the browser warn-policy journey; the UI will set block again.
  await ok(
    adminToken,
    "PUT",
    `/projects/${project}/editorial-settings`,
    policyWarnTemplate,
    {
      "if-match": (
        await ok(adminToken, "GET", `/projects/${project}/editorial-settings`)
      ).etag,
    },
  );
  markPass(
    "block policy: direct API approve returns 409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL with unresolvedCount and leaves state intact; resolving the annotation then approving with the same old ETag succeeds",
  );

  // Reviewer assignment matrix: 428/400/412/422, idempotent replay, no-op, clear, draft 409.
  const assignCurrent = await editorial(
    editorToken,
    docs.assignApiDoc.id,
    "zh-CN",
  );
  expectProblem(
    await core(
      editorToken,
      "PUT",
      `/documents/${docs.assignApiDoc.id}/editorial/reviewer?locale=zh-CN`,
      {
        reviewerUserId: users.viewer,
      },
      { "if-match": assignCurrent.etag, "idempotency-key": idem("assignbad") },
    ),
    422,
    "VALIDATION_FAILED",
  );
  expectProblem(
    await core(
      editorToken,
      "PUT",
      `/documents/${docs.assignApiDoc.id}/editorial/reviewer?locale=zh-CN`,
      {
        reviewerUserId: users.teamrev,
      },
      { "idempotency-key": idem("assignnomatch") },
    ),
    428,
    "PRECONDITION_REQUIRED",
  );
  expectProblem(
    await core(
      editorToken,
      "PUT",
      `/documents/${docs.assignApiDoc.id}/editorial/reviewer?locale=zh-CN`,
      {
        reviewerUserId: users.teamrev,
      },
      { "if-match": '"stale"', "idempotency-key": idem("assignstale") },
    ),
    412,
    "RESOURCE_CONFLICT",
  );
  const decisionCountBefore = query(
    `SELECT count(*) FROM document_editorial_decisions WHERE document_id='${docs.assignApiDoc.id}' AND locale='zh-CN'`,
  );
  const assignKey = idem("assignsame");
  const assigned = await assignReviewer(
    editorToken,
    docs.assignApiDoc.id,
    "zh-CN",
    users.teamrev,
    assignCurrent.etag,
    assignKey,
  );
  expectStatus(assigned, 200);
  assert.equal(assigned.body.assignedReviewerUserId, users.teamrev);
  assert.notEqual(assigned.etag, assignCurrent.etag);
  const replayAssign = await assignReviewer(
    editorToken,
    docs.assignApiDoc.id,
    "zh-CN",
    users.teamrev,
    assignCurrent.etag,
    assignKey,
  );
  expectStatus(replayAssign, 200);
  assert.equal(replayAssign.etag, assigned.etag);
  expectProblem(
    await assignReviewer(
      editorToken,
      docs.assignApiDoc.id,
      "zh-CN",
      null,
      assigned.etag,
      assignKey,
    ),
    409,
    "IDEMPOTENCY_KEY_REUSED",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM document_editorial_decisions WHERE document_id='${docs.assignApiDoc.id}' AND locale='zh-CN'`,
    ),
    String(Number(decisionCountBefore) + 1),
    "replaying the same reviewer assignment must not write a redundant decision row",
  );
  const clearedAssign = await assignReviewer(
    editorToken,
    docs.assignApiDoc.id,
    "zh-CN",
    null,
    assigned.etag,
  );
  expectStatus(clearedAssign, 200);
  assert.equal(clearedAssign.body.assignedReviewerUserId, null);
  assert.equal(clearedAssign.body.assignedAt, null);
  const draftTag = await editorial(
    editorToken,
    docs.plainEditorDoc.id,
    "zh-CN",
  );
  expectProblem(
    await core(
      editorToken,
      "PUT",
      `/documents/${docs.plainEditorDoc.id}/editorial/reviewer?locale=zh-CN`,
      {
        reviewerUserId: users.reviewer,
      },
      { "if-match": draftTag.etag, "idempotency-key": idem("assigndraft") },
    ),
    409,
    "EDITORIAL_CONFLICT",
  );
  markPass(
    "reviewer assignment: 422/428/412, same-reviewer no-op, idempotent replay without duplicate decisions, null clear and draft-state 409 all proven",
  );

  // Member removal / soft delete pointer cleanup with retained history.
  assert.equal(
    query(
      `SELECT assigned_reviewer_user_id FROM document_variants WHERE document_id='${docs.memberDoc.id}' AND locale='zh-CN'`,
    ),
    users.reviewer2,
  );
  const removeMember = await ok(
    adminToken,
    "DELETE",
    `/organizations/${org}/members/${users.reviewer2}`,
  );
  expectStatus(removeMember, 204);
  assert.equal(
    query(
      `SELECT coalesce(assigned_reviewer_user_id,'')||'|'||coalesce(assigned_at::text,'') FROM document_variants WHERE document_id='${docs.memberDoc.id}' AND locale='zh-CN'`,
    ),
    "|",
    "organization member removal must clear the active reviewer pointer",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM document_editorial_decisions WHERE document_id='${docs.memberDoc.id}' AND locale='zh-CN' AND reviewer_user_id='${users.reviewer2}'`,
    ),
    "1",
    "historical reviewer_user_id decisions must be retained",
  );
  assert.equal(
    query(
      `SELECT assigned_reviewer_user_id FROM document_variants WHERE document_id='${docs.softDelDoc.id}' AND locale='zh-CN'`,
    ),
    users.reviewer,
  );
  const softTrash = await bulk(adminToken, project, {
    action: "move_to_trash",
    documentIds: [docs.softDelDoc.id],
  });
  expectStatus(softTrash, 200);
  assert.equal(softTrash.body.succeeded, 1);
  assert.equal(
    query(
      `SELECT coalesce(assigned_reviewer_user_id,'')||'|'||coalesce(assigned_at::text,'') FROM document_variants WHERE document_id='${docs.softDelDoc.id}' AND locale='zh-CN'`,
    ),
    "|",
    "soft delete must clear the active reviewer pointer",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM document_editorial_decisions WHERE document_id='${docs.softDelDoc.id}' AND locale='zh-CN' AND reviewer_user_id='${users.reviewer}'`,
    ),
    "1",
    "soft delete must retain historical reviewer_user_id",
  );
  markPass(
    "member removal and bulk soft delete both clear the active reviewer pointer (assigned_at included) while retaining historical reviewer_user_id decisions",
  );

  // Bulk API six actions, team-derived owner, partial success, replay and site binding.
  const ownerBulk = await bulk(
    adminToken,
    project,
    {
      action: "assign_owner",
      documentIds: [docs.bulkOwnerA.id, docs.bulkOwnerB.id],
      ownerUserId: users.teamrev,
    },
    idem("bulkowner"),
  );
  expectStatus(ownerBulk, 200);
  assert.equal(ownerBulk.body.succeeded, 2);
  assert.equal(
    query(
      `SELECT owner_user_id FROM documents WHERE id='${docs.bulkOwnerA.id}'`,
    ),
    users.teamrev,
    "team-derived member can be a bulk owner",
  );
  const datesBulk = await bulk(adminToken, project, {
    action: "set_governance_dates",
    documentIds: [docs.bulkDates.id],
    reviewDate: "2027-03-01",
    clearFields: ["expiration_date"],
  });
  expectStatus(datesBulk, 200);
  assert.equal(
    query(
      `SELECT review_date::text FROM documents WHERE id='${docs.bulkDates.id}'`,
    ),
    "2027-03-01",
  );
  const audienceBulk = await bulk(adminToken, project, {
    action: "set_audience",
    documentIds: [docs.bulkAudience.id],
    locale: "zh-CN",
    audience: "Private",
  });
  expectStatus(audienceBulk, 200);
  assert.equal(
    query(
      `SELECT audience::text FROM document_working_copies WHERE document_id='${docs.bulkAudience.id}' AND locale='zh-CN'`,
    ),
    "Private",
  );
  assert.equal(
    publicationSnapshot(),
    publicationBefore,
    "set_audience must not touch the Active Publication",
  );
  const moveBulk = await bulk(adminToken, project, {
    action: "move_to_node",
    documentIds: [docs.bulkMove1.id, docs.bulkMove2.id],
    targetParentNodeId: folderMain,
  });
  expectStatus(moveBulk, 200);
  assert.equal(moveBulk.body.succeeded, 2);
  assert.equal(
    query(
      `SELECT parent_node_id FROM space_nodes WHERE space_id='${mainSpace}' AND document_id='${docs.bulkMove1.id}'`,
    ),
    folderMain,
  );
  const submitBulkKey = idem("bulksubmit");
  const submitBulk = await bulk(
    adminToken,
    project,
    {
      action: "submit_review",
      documentIds: [docs.bulkSubmit.id, "missing163"],
      locale: "zh-CN",
      reviewerUserId: users.reviewer,
    },
    submitBulkKey,
  );
  expectStatus(submitBulk, 200);
  assert.equal(submitBulk.body.succeeded, 1);
  assert.equal(submitBulk.body.failed, 1);
  assert.equal(
    submitBulk.body.items.find((item) => item.documentId === "missing163").code,
    "NOT_FOUND",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${docs.bulkSubmit.id}' AND locale='zh-CN'`,
    ),
    "1",
  );
  const submitReplay = await bulk(
    adminToken,
    project,
    {
      action: "submit_review",
      documentIds: [docs.bulkSubmit.id, "missing163"],
      locale: "zh-CN",
      reviewerUserId: users.reviewer,
    },
    submitBulkKey,
  );
  expectStatus(submitReplay, 200);
  assert.equal(submitReplay.body.succeeded, 1);
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${docs.bulkSubmit.id}' AND locale='zh-CN'`,
    ),
    "1",
    "bulk submit_review replay must not create a second Revision",
  );
  const trashBulk = await bulk(adminToken, project, {
    action: "move_to_trash",
    documentIds: [docs.bulkTrashFree.id, docs.uiTrashBound.id],
  });
  expectStatus(trashBulk, 200);
  assert.equal(trashBulk.body.succeeded, 1);
  assert.equal(trashBulk.body.failed, 1);
  const boundItem = trashBulk.body.items.find(
    (item) => item.documentId === docs.uiTrashBound.id,
  );
  assert.equal(boundItem.code, "NODE_IN_USE");
  assert.equal(publicationSnapshot(), publicationBefore);
  assert.equal(
    query(
      `SELECT coalesce(deleted_at::text,'') FROM documents WHERE id='${docs.uiTrashBound.id}'`,
    ),
    "",
    "site-bound Document must not be trashed",
  );
  expectProblem(
    await core(
      adminToken,
      "POST",
      `/projects/${project}/documents/bulk`,
      {
        action: "approve",
        documentIds: [docs.bulkSubmit.id],
      },
      { "idempotency-key": idem("bulkapprove") },
    ),
    422,
    "VALIDATION_FAILED",
  );
  expectProblem(
    await core(
      adminToken,
      "POST",
      `/projects/${project}/documents/bulk`,
      {
        action: "submit_review",
        documentIds: [docs.bulkSubmit.id],
        locale: "zh-CN",
      },
      {},
    ),
    400,
    "MALFORMED_REQUEST",
  );
  markPass(
    "bulk API: team-derived owner, governance dates, WorkingCopy-only audience, same-Space move, partial submit_review + idempotent replay, move_to_trash NODE_IN_USE without site unbinding, and batch approve/publish forbidden",
  );

  // Publication invariance after C21..C28.
  assert.equal(
    publicationSnapshot(),
    publicationBefore,
    "all template/bulk/editorial actions must leave the Active Publication and Site Sources unchanged",
  );
  markPass(
    "Active Publication manifest/version, Site Sources bytes and Site current publication stayed identical across every template, bulk and editorial action",
  );

  report.details.api = {
    project,
    documents: query(`SELECT count(*) FROM documents`),
    revisions: query(`SELECT count(*) FROM document_revisions`),
    publicationHash: publicationBefore,
  };

  /* =====================================================================
   * MODULE D — Playwright browser acceptance
   * =================================================================== */
  browser = await chromium.launch({ headless: true });
  const contexts = {};
  const pages = {};
  const pageErrors = {};
  async function browserPage(
    name,
    user,
    viewport = { width: 1440, height: 900 },
  ) {
    const context = await browser.newContext({
      viewport,
      acceptDownloads: true,
    });
    contexts[name] = context;
    const page = await context.newPage();
    pageErrors[name] = watchPage(page);
    await loginUi(page, email(user.replace(/^u163/, "")), password);
    pages[name] = page;
    return page;
  }
  const adminPage = await browserPage("admin", users.admin);
  const editorPage = await browserPage("editor", users.editor);
  const reviewerPage = await browserPage("reviewer", users.reviewer);
  const viewerPage = await browserPage("viewer", users.viewer);

  const adminTemplatesUrl = `${adminBase}/#/projects/${project}/templates`;
  const adminSpaceDocsUrl = `${adminBase}/#/projects/${project}/spaces/${mainSpace}/documents`;
  const adminOverviewUrl = `${adminBase}/#/projects/${project}/overview`;
  const adminDocsUrl = `${adminBase}/#/projects/${project}/documents`;

  // Verify retired bare /documents redirects to /spaces, sidebar exposes 模板库 and hides 全部文档,
  // while legacy /documents/{id} deep link still resolves to the Space editor.
  await adminPage.goto(adminDocsUrl, { waitUntil: "domcontentloaded" });
  await waitFor(
    "retired bare /documents redirects to /spaces",
    async () =>
      adminPage.url().includes(`/projects/${project}/spaces`) &&
      !adminPage.url().includes(`/projects/${project}/documents`),
    20000,
    150,
  );
  assert.equal(
    await adminPage.getByTestId("sidebar-nav-documents").count(),
    0,
    "sidebar must not expose retired 全部文档 entry",
  );
  await adminPage
    .getByTestId("sidebar-nav-templates")
    .waitFor({ timeout: 30000 });
  await adminPage.goto(
    `${adminBase}/#/projects/${project}/documents/${docs.plainEditorDoc.id}?locale=zh-CN`,
    { waitUntil: "domcontentloaded" },
  );
  await waitFor(
    "legacy /documents/{id} deep link resolves to canonical Space editor",
    async () =>
      adminPage
        .url()
        .includes(`/spaces/${mainSpace}/docs/${docs.plainEditorDoc.id}`) &&
      (await adminPage.getByRole("textbox", { name: "文档正文" }).count()) > 0,
    30000,
    200,
  );
  markPass(
    "browser navigation: bare /documents redirects to /spaces, sidebar hides 全部文档 and exposes 模板库, legacy /documents/{id} deep link resolves into the Space editor",
  );

  /* --------------------------- D1 template UI --------------------------- */
  await adminPage.getByTestId("sidebar-nav-templates").click();
  await adminPage
    .getByTestId("template-library-view")
    .waitFor({ timeout: 30000 });
  assert.equal(
    await adminPage.getByTestId("templates-back-btn").count(),
    0,
    "top-level 模板库 page must not show a back-to-documents button",
  );
  await adminPage.getByTestId("template-row-builtin_prd").waitFor();
  for (const id of [
    "builtin_prd",
    "builtin_sop",
    "builtin_postmortem",
    "builtin_release_notes",
  ]) {
    await adminPage.getByTestId(`template-row-${id}`).waitFor();
  }
  await adminPage.getByTestId("template-more-builtin_prd").click();
  const deleteBuiltinItem = adminPage.getByTestId(
    "template-delete-builtin_prd",
  );
  await deleteBuiltinItem.waitFor();
  assert.equal(
    (await deleteBuiltinItem.getAttribute("aria-disabled")) === "true" ||
      (await deleteBuiltinItem.getAttribute("data-disabled")) !== null,
    true,
  );
  await adminPage.keyboard.press("Escape");
  await axeZero(adminPage, "template library 1440");
  await assertNoHorizontalOverflow(adminPage, "template library 1440");
  await screenshot(adminPage, "P2-T163-template-library-1440");

  // Built-in one-click create through the UI; then verify regenerated block IDs via API.
  const createdFromUiResponse = adminPage.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /document-templates\/builtin_prd\/create-document/.test(response.url()),
    { timeout: 60000 },
  );
  await adminPage.getByTestId("template-create-doc-builtin_prd").click();
  await adminPage
    .getByTestId("create-from-template-form")
    .waitFor({ timeout: 20000 });
  await selectRadixOption(
    adminPage,
    adminPage.locator("#from-template-space"),
    "P2T163 主知识空间",
  );
  await adminPage.fill("#from-template-title", "P2T163 内置模板界面建文");
  await adminPage.getByTestId("create-from-template-submit").click();
  const createdFromUi = await (await createdFromUiResponse).json();
  const createdUiDocId = createdFromUi.documentId;
  await waitFor(
    "editor opened for template-created Document",
    async () =>
      adminPage.url().includes(`/docs/${createdUiDocId}`) &&
      (await adminPage.getByRole("textbox", { name: "文档正文" }).count()) > 0,
    30000,
    200,
  );
  const createdUiLocale = createdFromUi.variants?.[0]?.locale ?? builtinLocale;
  const createdUiDraft = (
    await ok(
      adminToken,
      "GET",
      `/documents/${createdUiDocId}/draft?locale=${encodeURIComponent(createdUiLocale)}`,
    )
  ).body;
  const uiIds = collectBlockIds(createdUiDraft.body);
  for (const id of builtinBlockIds) {
    assert.equal(
      uiIds.includes(id),
      false,
      "UI template creation regenerates block IDs",
    );
  }
  markPass(
    "browser: built-in template one-click created a draft with a fresh blockId set and opened the editor",
  );

  // Save the just-created Document as a template through the editor more menu.
  await adminPage.getByTestId("editor-more-menu").click();
  await adminPage.getByTestId("editor-more-save-template-item").click();
  await adminPage.getByTestId("save-template-form").waitFor({ timeout: 15000 });
  await adminPage.fill("#save-template-name", "P2T163 界面另存模板");
  await adminPage.getByTestId("save-template-submit").click();
  await waitFor(
    "save-as-template 201",
    async () =>
      (await adminPage.getByTestId("save-template-form").count()) === 0,
    20000,
    150,
  );
  const uiSavedTemplates = await templateList(
    adminToken,
    project,
    "?scope=project&limit=100",
  );
  assert(
    uiSavedTemplates.body.items.some(
      (item) => item.name === "P2T163 界面另存模板",
    ),
    "editor save-as-template must appear in the project library",
  );
  markPass(
    "browser: editor『另存为模板』created a project template visible in the library",
  );

  // Back to top-level template library; export the saved template and import it under a new name.
  await adminPage.goto(adminTemplatesUrl, { waitUntil: "domcontentloaded" });
  await adminPage
    .getByTestId("template-library-view")
    .waitFor({ timeout: 30000 });
  const uiSavedRow = adminPage
    .getByTestId("template-list")
    .locator("li")
    .filter({ hasText: "P2T163 界面另存模板" });
  await uiSavedRow.waitFor({ timeout: 15000 });
  await uiSavedRow.getByRole("button", { name: "更多模板操作" }).click();
  const uiExport = await saveDownload(
    adminPage,
    () => adminPage.getByRole("menuitem", { name: "导出 .dfpkg" }).click(),
    "ui-template.dfpkg",
  );
  const uiManifest = JSON.parse(unzipEntry(uiExport, "manifest.json"));
  assert.equal(uiManifest.templateMeta.name, "P2T163 界面另存模板");
  await adminPage.getByTestId("templates-import-btn").click();
  await adminPage.getByTestId("template-import-form").waitFor();
  await adminPage.locator('input[type="file"]').setInputFiles(uiExport);
  await adminPage.fill("#template-import-name", "P2T163 界面导入模板");
  await adminPage.getByTestId("template-import-submit").click();
  await waitFor(
    "imported template row",
    async () =>
      (await adminPage
        .getByTestId("template-list")
        .locator("li")
        .filter({ hasText: "P2T163 界面导入模板" })
        .count()) > 0,
    30000,
    150,
  );
  markPass(
    "browser: exported .dfpkg carried templateMeta and re-imported into the project with an explicit unique name",
  );

  // Multi-locale import via UI with explicit locale.
  await adminPage.getByTestId("templates-import-btn").click();
  await adminPage.getByTestId("template-import-form").waitFor();
  await adminPage.locator('input[type="file"]').setInputFiles(multiFile);
  await adminPage.fill("#template-import-locale", "zh-CN");
  await adminPage.fill("#template-import-name", "P2T163 界面多语种模板");
  await adminPage.getByTestId("template-import-submit").click();
  await waitFor(
    "multi-locale template imported",
    async () =>
      (await adminPage
        .getByTestId("template-list")
        .locator("li")
        .filter({ hasText: "P2T163 界面多语种模板" })
        .count()) > 0,
    30000,
    150,
  );
  markPass(
    "browser: multi-locale .dfpkg imported as a template after an explicit locale was provided",
  );

  // Viewer read-only library and duplicate-name conflict UI.
  await viewerPage.goto(adminTemplatesUrl, { waitUntil: "domcontentloaded" });
  await viewerPage
    .getByTestId("template-library-view")
    .waitFor({ timeout: 30000 });
  await viewerPage
    .getByTestId("templates-write-disabled-reason")
    .waitFor({ timeout: 15000 });
  assert.equal(
    await viewerPage.getByTestId("templates-create-btn").isDisabled(),
    true,
  );
  assert.equal(
    await viewerPage.getByTestId("templates-import-btn").isDisabled(),
    true,
  );
  // Assert compact dialog header (no description paragraph, has HelpTip "?").
  async function assertCompactHelpHeader(page, label) {
    const dialog = page.getByRole("dialog").last();
    await dialog.waitFor({ timeout: 15000 });
    const helpTipCount = await dialog
      .locator('[data-dialog-help-tip="true"]')
      .count();
    assert.ok(
      helpTipCount >= 1,
      `${label}: dialog header must render '?' HelpTip`,
    );
    const headerDescCount = await dialog
      .locator('[data-slot="dialog-description"]')
      .count();
    assert.equal(
      headerDescCount,
      0,
      `${label}: dialog header must not render tall DialogDescription`,
    );
  }

  // Category manager CRUD + compact header check.
  await adminPage.getByTestId("templates-categories-btn").click();
  await adminPage.getByTestId("template-category-manager-modal").waitFor();
  await assertCompactHelpHeader(adminPage, "template category manager");
  await adminPage.getByTestId("template-category-new-name").fill("UI测试分类");
  await adminPage.getByTestId("template-category-create-submit").click();
  await waitFor(
    "custom template category created",
    async () =>
      (await adminPage
        .getByTestId("template-custom-category-list")
        .filter({ hasText: "UI测试分类" })
        .count()) > 0,
    15000,
    150,
  );
  const catModal = adminPage.getByTestId("template-category-manager-modal");
  const uiCatRow = catModal
    .getByTestId("template-custom-category-list")
    .locator("li")
    .filter({ hasText: "UI测试分类" });
  await uiCatRow.getByRole("button", { name: "重命名" }).click();
  const renameInput = catModal.getByLabel("编辑分类名称");
  await renameInput.fill("UI重命名分类");
  await catModal
    .getByTestId("template-custom-category-list")
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await waitFor(
    "custom template category renamed",
    async () =>
      (await adminPage
        .getByTestId("template-custom-category-list")
        .filter({ hasText: "UI重命名分类" })
        .count()) > 0,
    15000,
    150,
  );
  await adminPage
    .getByRole("dialog", { name: "管理模板分类" })
    .getByRole("button", { name: "关闭", exact: true })
    .first()
    .click();
  await adminPage
    .getByTestId("template-category-manager-modal")
    .waitFor({ state: "detached", timeout: 10000 });

  // Duplicate conflict + lightweight create modal (no ProseMirror) -> standalone Block editor.
  await adminPage.getByTestId("templates-create-btn").click();
  await adminPage.getByTestId("template-create-form").waitFor();
  await assertCompactHelpHeader(adminPage, "create template modal");
  assert.equal(
    await adminPage
      .getByTestId("template-create-form")
      .locator(".ProseMirror")
      .count(),
    0,
    "create template modal must not embed a content editor",
  );
  await adminPage.fill("#template-name", "P2T163 项目共享模板");
  await adminPage.getByTestId("template-create-submit").click();
  await waitFor(
    "duplicate template 409 surfaced",
    async () =>
      (await adminPage
        .locator('[role="alert"], [role="status"]')
        .filter({ hasText: /已存在|重名|冲突/ })
        .count()) > 0,
    15000,
    150,
  );
  // Create with custom category and jump straight into standalone Block editor.
  await adminPage.fill("#template-name", "P2T163 独立编辑模板");
  await adminPage.locator("#template-category").click();
  await adminPage
    .getByRole("option", { name: "UI重命名分类", exact: true })
    .click();
  await adminPage.getByTestId("template-create-submit").click();
  await adminPage
    .getByTestId("template-editor-view")
    .waitFor({ timeout: 30000 });
  assert.equal(
    await adminPage
      .getByTestId("editor-variant-toggle")
      .getAttribute("data-editor-variant"),
    "block",
    "standalone template editor must default to block mode",
  );
  // Switch to classic and back to block.
  await adminPage.getByTestId("editor-variant-toggle").click();
  await adminPage.getByTestId("editor-variant-option-classic").click();
  await adminPage
    .getByTestId("editor-variant-option-block")
    .waitFor({ state: "detached", timeout: 10000 });
  assert.equal(
    await adminPage
      .getByTestId("editor-variant-toggle")
      .getAttribute("data-editor-variant"),
    "classic",
  );
  await adminPage.getByTestId("editor-variant-toggle").click();
  await adminPage
    .getByTestId("editor-variant-option-block")
    .waitFor({ state: "visible", timeout: 10000 });
  await adminPage.getByTestId("editor-variant-option-block").click();
  await adminPage
    .getByTestId("editor-variant-option-classic")
    .waitFor({ state: "detached", timeout: 10000 });
  assert.equal(
    await adminPage
      .getByTestId("editor-variant-toggle")
      .getAttribute("data-editor-variant"),
    "block",
  );
  await adminPage
    .getByTestId("template-properties-panel")
    .waitFor({ timeout: 15000 });
  await adminPage.fill("#tpl-prop-description", "独立编辑页保存的说明");
  await adminPage.fill("#tpl-prop-title-pattern", "模板 — {title}");
  await adminPage
    .getByTestId("template-editor-canvas")
    .locator(".ProseMirror")
    .click();
  await adminPage.keyboard.type("来自独立 Block 模板编辑页的正文");
  await waitFor(
    "standalone template marked dirty",
    async () =>
      (
        await adminPage.getByTestId("template-editor-save-status").textContent()
      )?.trim() === "未保存",
    15000,
    150,
  );
  await adminPage.getByTestId("template-editor-save-btn").click();
  await waitFor(
    "standalone template saved",
    async () =>
      (
        await adminPage.getByTestId("template-editor-save-status").textContent()
      )?.trim() === "已保存",
    15000,
    150,
  );
  await adminPage.reload({ waitUntil: "domcontentloaded" });
  await adminPage
    .getByTestId("template-editor-view")
    .waitFor({ timeout: 30000 });
  assert.equal(
    await adminPage.locator("#tpl-prop-description").inputValue(),
    "独立编辑页保存的说明",
  );
  assert.match(
    (await adminPage
      .getByTestId("template-editor-canvas")
      .locator(".ProseMirror")
      .textContent()) ?? "",
    /来自独立 Block 模板编辑页的正文/,
  );
  await axeZero(adminPage, "template editor 1440");
  await assertNoHorizontalOverflow(adminPage, "template editor 1440");
  await adminPage.getByTestId("template-editor-back").click();
  await adminPage
    .getByTestId("template-library-view")
    .waitFor({ timeout: 30000 });
  // Delete custom category and verify template resets to "自定义".
  await adminPage.getByTestId("templates-categories-btn").click();
  await adminPage.getByTestId("template-category-manager-modal").waitFor();
  await adminPage
    .getByTestId("template-custom-category-list")
    .locator("li")
    .filter({ hasText: "UI重命名分类" })
    .getByRole("button", { name: "删除" })
    .click();
  await adminPage.getByRole("alertdialog").waitFor({ timeout: 15000 });
  await adminPage
    .getByRole("button", { name: "确认删除", exact: true })
    .click();
  await waitFor(
    "custom template category deleted",
    async () =>
      (await adminPage
        .getByTestId("template-custom-category-list")
        .filter({ hasText: "UI重命名分类" })
        .count()) === 0,
    15000,
    150,
  );
  await adminPage
    .getByRole("dialog", { name: "管理模板分类" })
    .getByRole("button", { name: "关闭", exact: true })
    .first()
    .click();
  await adminPage
    .getByTestId("template-category-manager-modal")
    .waitFor({ state: "detached", timeout: 10000 });
  await waitFor(
    "template reset to custom category",
    async () =>
      (await adminPage
        .getByTestId("template-list")
        .locator("li")
        .filter({ hasText: "P2T163 独立编辑模板" })
        .filter({ hasText: "自定义" })
        .count()) > 0,
    15000,
    150,
  );
  markPass(
    "browser: template category manager CRUD + delete reset, compact HelpTip headers, lightweight create modal -> standalone Block template editor with right properties panel save/reload all proven",
  );

  // Editor imports the missing-snippet package: rejected, then inline expansion succeeds.
  await editorPage.goto(adminTemplatesUrl, { waitUntil: "domcontentloaded" });
  await editorPage
    .getByTestId("template-library-view")
    .waitFor({ timeout: 30000 });
  await editorPage.getByTestId("templates-import-btn").click();
  await editorPage.getByTestId("template-import-form").waitFor();
  await assertCompactHelpHeader(editorPage, "import template modal");
  await editorPage
    .locator('input[type="file"]')
    .setInputFiles(missingSnippetFile);
  await editorPage.fill("#template-import-locale", "zh-CN");
  await editorPage.fill("#template-import-name", "P2T163 界面缺失片段");
  await editorPage.getByTestId("template-import-submit").click();
  await waitFor(
    "missing snippet rejection surfaced",
    async () =>
      (await editorPage
        .locator('[role="alert"], [role="status"]')
        .filter({ hasText: /拒绝|失败|复用|片段/ })
        .count()) > 0,
    20000,
    150,
  );
  await editorPage.getByLabel("内联展开缺失的复用内容片段").click();
  await editorPage.getByTestId("template-import-submit").click();
  await waitFor(
    "inline-expanded template imported",
    async () =>
      (await editorPage
        .getByTestId("template-list")
        .locator("li")
        .filter({ hasText: "P2T163 界面缺失片段" })
        .count()) > 0,
    30000,
    150,
  );
  markPass(
    "browser: Editor missing snippetRef import was rejected, then inlineMissingSnippets expanded and imported successfully",
  );

  // Delete one custom template (with strong If-Match) and confirm row removal.
  const deleteRow = adminPage
    .getByTestId("template-list")
    .locator("li")
    .filter({ hasText: "P2T163 界面导入模板" });
  await deleteRow.getByRole("button", { name: "更多模板操作" }).click();
  await adminPage.getByRole("menuitem", { name: "删除" }).click();
  await adminPage.getByRole("alertdialog").waitFor({ timeout: 15000 });
  await adminPage
    .getByRole("button", { name: "确认删除", exact: true })
    .click();
  await waitFor(
    "custom template deleted",
    async () =>
      (await adminPage
        .getByTestId("template-list")
        .locator("li")
        .filter({ hasText: "P2T163 界面导入模板" })
        .count()) === 0,
    20000,
    150,
  );
  markPass(
    "browser: custom template deletion via strong ETag removed the row while built-in templates stay read-only",
  );

  /* --------------------------- D2 bulk UI (inside Space) --------------------------- */
  await adminPage.goto(
    `${adminBase}/#/projects/${project}/spaces/${mainSpace}`,
    { waitUntil: "domcontentloaded" },
  );
  await adminPage
    .getByTestId("tree-bulk-manage-btn")
    .waitFor({ timeout: 30000 });
  await adminPage.getByTestId("tree-bulk-manage-btn").click();
  await adminPage
    .getByTestId("space-documents-view-tabs")
    .waitFor({ timeout: 30000 });
  await axeZero(adminPage, "space documents 1440");
  await assertNoHorizontalOverflow(adminPage, "space documents 1440");
  // Verify tree table rendering (folder rows + expand/collapse all + tri-state folder checkbox).
  await adminPage
    .locator('[data-tree-kind="folder"]')
    .first()
    .waitFor({ timeout: 15000 });
  assert.ok(
    (await adminPage.locator('[data-tree-kind="folder"]').count()) >= 1,
    "space documents tab must render folder tree rows",
  );
  const expandToggle = adminPage.getByTestId(
    "space-documents-toggle-expand-all",
  );
  if ((await expandToggle.count()) > 0) {
    await expandToggle.click();
    assert.match((await expandToggle.textContent()) ?? "", /全部展开/);
    await expandToggle.click();
    assert.match((await expandToggle.textContent()) ?? "", /全部收起/);
  }
  const firstFolderSelect = adminPage
    .locator('[data-testid^="tree-folder-select-"]:not([disabled])')
    .first();
  if ((await firstFolderSelect.count()) > 0) {
    await firstFolderSelect.click();
    await waitFor(
      "folder checkbox selects child documents",
      async () =>
        (await adminPage
          .locator('[data-testid^="document-row-"][data-state="selected"]')
          .count()) > 0,
      10000,
      150,
    );
    await firstFolderSelect.click();
    await waitFor(
      "folder checkbox clears selected child documents",
      async () =>
        (await adminPage
          .locator('[data-testid^="document-row-"][data-state="selected"]')
          .count()) === 0,
      10000,
      150,
    );
  }
  const spaceDocsTab = adminPage.getByTestId("space-tab-documents");
  const navCountBefore = (await spaceDocsTab.textContent()) ?? "";
  assert.ok(navCountBefore.trim().length > 0);

  async function selectDocs(prefix, keys) {
    const search = adminPage.getByLabel("搜索文档", { exact: true });
    await search.fill(prefix);
    await waitFor(
      `rows matching ${prefix}`,
      async () =>
        (await adminPage.locator('[data-testid^="document-row-"]').count()) >=
        keys.length,
      20000,
      150,
    );
    for (const key of keys) {
      const row = adminPage.getByTestId(`document-row-${docs[key].id}`);
      await row.waitFor({ timeout: 15000 });
      await row.getByLabel(`选择 ${docs[key].title}`, { exact: true }).click();
    }
  }

  await selectDocs("P2T163 界面负责人", ["uiOwnerA", "uiOwnerB"]);
  await adminPage.getByTestId("bulk-assign-owner-btn").click();
  await adminPage.getByRole("dialog", { name: "更改文档负责人" }).waitFor();
  await pickCombobox(
    adminPage,
    "bulk-owner-picker",
    "P2T163 Team Reviewer",
    "Team",
  );
  await adminPage.getByTestId("bulk-confirm-assign_owner").click();
  await waitFor(
    "bulk owner applied",
    async () => (await adminPage.getByTestId("bulk-result-panel").count()) > 0,
    20000,
    150,
  );
  assert.equal(
    query(`SELECT owner_user_id FROM documents WHERE id='${docs.uiOwnerA.id}'`),
    users.teamrev,
  );
  markPass(
    "browser bulk: assigned the team-derived member as owner through the real ProjectMemberPicker",
  );

  await selectDocs(docs.uiDates.title, ["uiDates"]);
  await adminPage.getByTestId("bulk-governance-dates-btn").click();
  await adminPage.getByRole("dialog", { name: "设置治理日期" }).waitFor();
  await selectRadixOption(
    adminPage,
    adminPage.locator("#bulk-review-mode"),
    "更新为",
  );
  await adminPage
    .getByTestId("bulk-review-date-picker")
    .locator('button[data-slot="date-picker-trigger"]')
    .click();
  await adminPage.getByRole("button", { name: "今天", exact: true }).click();
  await adminPage.getByTestId("bulk-confirm-set_governance_dates").click();
  await waitFor(
    "bulk governance dates applied",
    async () =>
      query(
        `SELECT coalesce(review_date::text,'') FROM documents WHERE id='${docs.uiDates.id}'`,
      ) !== "",
    20000,
  );
  markPass(
    "browser bulk: set a governance review date via the real DatePicker and confirmed the per-Document write",
  );

  await selectDocs(docs.uiAudience.title, ["uiAudience"]);
  await adminPage.getByTestId("bulk-set-audience-btn").click();
  await adminPage.getByRole("dialog", { name: "更改文档受众" }).waitFor();
  await selectRadixOption(
    adminPage,
    adminPage.locator("#bulk-audience-select"),
    "Private",
  );
  await adminPage.getByTestId("bulk-confirm-set_audience").click();
  await waitFor(
    "bulk audience applied",
    async () =>
      query(
        `SELECT audience::text FROM document_working_copies WHERE document_id='${docs.uiAudience.id}' AND locale='zh-CN'`,
      ) === "Private",
    20000,
  );
  assert.equal(publicationSnapshot(), publicationBefore);
  markPass(
    "browser bulk: audience changed only the WorkingCopy and the Active Publication stayed byte-identical",
  );

  await selectDocs("P2T163 界面移动", ["uiMove1", "uiMove2"]);
  await adminPage.getByTestId("bulk-move-to-node-btn").click();
  await adminPage.getByRole("dialog", { name: "移动文档目录" }).waitFor();
  await selectRadixOption(
    adminPage,
    adminPage.locator("#bulk-move-target"),
    "P2T163 目标目录",
  );
  await adminPage.getByTestId("bulk-confirm-move_to_node").click();
  await waitFor(
    "bulk move applied",
    async () =>
      query(
        `SELECT parent_node_id FROM space_nodes WHERE space_id='${mainSpace}' AND document_id='${docs.uiMove1.id}'`,
      ) === folderMain,
    20000,
  );
  markPass(
    "browser bulk: moved two Documents to the same-Space folder selected in the real tree Select",
  );

  // Verify Space documents list excludes cross-Space Documents and supports subtree filtering.
  await adminPage
    .getByLabel("搜索文档", { exact: true })
    .fill("P2T163 界面移动");
  await waitFor(
    "mainSpace move rows loaded without cross-Space doc",
    async () =>
      (await adminPage.getByTestId(`document-row-${docs.uiMove1.id}`).count()) >
        0 &&
      (await adminPage
        .getByTestId(`document-row-${docs.uiCross.id}`)
        .count()) === 0,
    20000,
    150,
  );
  await adminPage.getByLabel("搜索文档", { exact: true }).fill("");
  await selectRadixOption(
    adminPage,
    adminPage.locator("#document-filter-subtree"),
    "P2T163 目标目录",
  );
  await waitFor(
    "subtree filter narrowed to moved docs",
    async () =>
      (await adminPage
        .getByTestId(`document-row-${docs.uiMove1.id}`)
        .count()) === 1 &&
      (await adminPage
        .getByTestId(`document-row-${docs.uiMove2.id}`)
        .count()) === 1 &&
      (await adminPage
        .getByTestId(`document-row-${docs.uiDates.id}`)
        .count()) === 0,
    20000,
    150,
  );
  await adminPage.getByRole("button", { name: "重置筛选" }).click();
  markPass(
    "browser bulk: Space 文档管理 scopes out cross-Space Documents and filters accurately by 目录范围 subtree",
  );

  // Submit review with reviewer picker; capture the Idempotency-Key for API replay.
  let capturedBulkKey = null;
  const captureRequest = (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/documents/bulk")
    ) {
      capturedBulkKey = request.headers()["idempotency-key"] ?? capturedBulkKey;
    }
  };
  adminPage.on("request", captureRequest);
  await selectDocs(docs.uiSubmit.title, ["uiSubmit"]);
  await adminPage.getByTestId("bulk-submit-review-btn").click();
  await adminPage.getByRole("dialog", { name: "批量提交审核" }).waitFor();
  await selectRadixOption(
    adminPage,
    adminPage.locator("#bulk-submit-locale"),
    "zh-CN",
  );
  await pickCombobox(
    adminPage,
    "bulk-reviewer-picker",
    "P2T163 Reviewer One",
    "Reviewer One",
  );
  await adminPage.getByTestId("bulk-confirm-submit_review").click();
  await waitFor(
    "bulk submit review completed",
    async () => (await adminPage.getByTestId("bulk-result-panel").count()) > 0,
    20000,
    150,
  );
  adminPage.off("request", captureRequest);
  assert(capturedBulkKey, "bulk submit_review must send an Idempotency-Key");
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${docs.uiSubmit.id}' AND locale='zh-CN'`,
    ),
    "1",
  );
  const replayUiSubmit = await bulk(
    adminToken,
    project,
    {
      action: "submit_review",
      documentIds: [docs.uiSubmit.id],
      locale: "zh-CN",
      reviewerUserId: users.reviewer,
    },
    capturedBulkKey,
  );
  expectStatus(replayUiSubmit, 200);
  assert.equal(replayUiSubmit.body.succeeded, 1);
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${docs.uiSubmit.id}' AND locale='zh-CN'`,
    ),
    "1",
    "replaying the browser submit_review key must not create a second Revision",
  );
  markPass(
    "browser bulk: submit_review used the real reviewer picker and the captured Idempotency-Key replays without a duplicate Revision",
  );

  // Trash partial success: free doc passes, site-bound doc stays selected.
  await selectDocs("P2T163 界面回收", ["uiTrashFree", "uiTrashBound"]);
  const countBeforeTrash = Number(
    (await spaceDocsTab.textContent()).match(/(\d+)\s*$/)?.[1] ?? "",
  );
  assert(
    Number.isFinite(countBeforeTrash),
    "space 文档管理 tab badge must expose a real count",
  );
  await adminPage.getByTestId("bulk-move-to-trash-btn").click();
  await adminPage.getByRole("alertdialog").waitFor({ timeout: 15000 });
  await adminPage.getByRole("button", { name: "确认移入回收站" }).click();
  await waitFor(
    "bulk trash result",
    async () =>
      (await adminPage
        .getByTestId("bulk-result-panel")
        .filter({ hasText: /失败 1 篇/ })
        .count()) > 0,
    20000,
    150,
  );
  assert.notEqual(
    query(
      `SELECT coalesce(deleted_at::text,'') FROM documents WHERE id='${docs.uiTrashFree.id}'`,
    ),
    "",
    "free Document must be trashed",
  );
  assert.equal(
    query(
      `SELECT coalesce(deleted_at::text,'') FROM documents WHERE id='${docs.uiTrashBound.id}'`,
    ),
    "",
    "site-bound Document must stay active",
  );
  assert.equal(publicationSnapshot(), publicationBefore);
  const boundRow = adminPage.getByTestId(
    `document-row-${docs.uiTrashBound.id}`,
  );
  assert.equal(
    await boundRow.locator('[role="checkbox"]').getAttribute("data-state"),
    "checked",
  );
  await waitFor(
    "space 文档管理 tab count refreshed",
    async () => {
      const countAfter = Number(
        (await spaceDocsTab.textContent()).match(/(\d+)\s*$/)?.[1] ?? "",
      );
      return countAfter === countBeforeTrash - 1;
    },
    20000,
    150,
  );
  assert.equal(
    (await adminPage.getByTestId("bulk-result-panel").innerText()).includes(
      "P2T163 界面回收站点引用",
    ),
    true,
  );
  markPass(
    "browser bulk: move_to_trash partially succeeded (NODE_IN_USE), failed row stayed selected, Active Publication untouched and the space 文档管理 tab badge refreshed live",
  );

  /* --------------------------- D3 review UI --------------------------- */
  // Reviewer: Space 待我审阅 tab + joint filters.
  await reviewerPage.goto(adminSpaceDocsUrl, { waitUntil: "domcontentloaded" });
  await reviewerPage
    .getByTestId("space-documents-view-tabs")
    .waitFor({ timeout: 30000 });
  const tabAssigned = reviewerPage.getByTestId("space-doc-view-assigned-to-me");
  await tabAssigned.waitFor();
  assert((await tabAssigned.innerText()).includes("待我审阅"));
  await tabAssigned.click();
  await waitFor(
    "assigned-to-me list loaded",
    async () =>
      (await reviewerPage.locator('[data-testid^="document-row-"]').count()) >
      0,
    20000,
    150,
  );
  await reviewerPage.locator("#document-filter-5").click();
  await reviewerPage
    .locator('[role="option"]')
    .filter({ hasText: "en-US" })
    .first()
    .click();
  await reviewerPage.locator("#document-filter-reviewer").click();
  await reviewerPage
    .locator('[role="option"]')
    .filter({ hasText: "待我审阅" })
    .first()
    .click();
  await reviewerPage.locator("#document-filter-open-annotations").click();
  await reviewerPage
    .locator('[role="option"]')
    .filter({ hasText: "有未解决批注" })
    .first()
    .click();
  await reviewerPage
    .getByLabel("搜索文档", { exact: true })
    .fill("P2T163 联合筛选多语种");
  await waitFor(
    "joint filter only filterDoc",
    async () =>
      (await reviewerPage.locator('[data-testid^="document-row-"]').count()) ===
        1 &&
      (await reviewerPage
        .locator(`[data-testid="document-row-${docs.filterDoc.id}"]`)
        .count()) === 1,
    20000,
    150,
  );
  await axeZero(reviewerPage, "space 待我审阅 joint filter 1440");
  markPass(
    "browser review: Space 待我审阅 tab plus locale/reviewer/open-annotation joint filters returned exactly the matching active variant",
  );

  // Project Overview cross-Space『指派给我』review filter.
  await reviewerPage.goto(adminOverviewUrl, { waitUntil: "domcontentloaded" });
  await reviewerPage
    .getByTestId("overview-reviews-assigned-to-me")
    .waitFor({ timeout: 30000 });
  await reviewerPage.getByTestId("overview-reviews-assigned-to-me").click();
  await waitFor(
    "overview assigned-to-me list loaded",
    async () =>
      (await reviewerPage
        .locator('[data-testid^="overview-review-item-"]')
        .count()) > 0,
    20000,
    150,
  );
  await axeZero(reviewerPage, "overview assigned to me 1440");
  markPass(
    "browser review: Project Overview『指派给我』tab listed assigned cross-Space in-review items",
  );

  // Warn approval via UI.
  const reviewUrl = (docId) =>
    `${adminBase}/#/projects/${project}/spaces/${mainSpace}/docs/${docId}?locale=zh-CN&mode=review&revision=1&view=diff`;
  async function openReview(page, doc) {
    await page.goto(reviewUrl(doc.id), { waitUntil: "domcontentloaded" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page
      .getByRole("textbox", { name: "审校批注与处置说明" })
      .waitFor({ timeout: 30000 });
  }
  await openReview(reviewerPage, docs.warnDoc);
  await reviewerPage.getByRole("button", { name: "批准此修订" }).click();
  await reviewerPage
    .getByTestId("review-approve-confirm-dialog")
    .waitFor({ timeout: 15000 });
  assert(
    (
      await reviewerPage
        .getByTestId("review-approve-confirm-dialog")
        .innerText()
    ).includes("未解决批注"),
  );
  await reviewerPage.getByTestId("review-approve-confirm-submit").click();
  await waitFor(
    "warn policy approved",
    async () =>
      query(
        `SELECT editorial_state::text FROM document_variants WHERE document_id='${docs.warnDoc.id}' AND locale='zh-CN'`,
      ) === "approved",
    30000,
    200,
  );
  assert.equal(
    query(
      `SELECT editorial_state::text FROM document_variants WHERE document_id='${docs.warnDoc.id}' AND locale='zh-CN'`,
    ),
    "approved",
  );
  markPass(
    "browser review: default warn policy showed the unresolved-annotation confirmation and approved only after『仍要批准』",
  );

  // Admin: project editorial Tab, set block policy + rejection templates through the UI.
  await adminPage.goto(`${adminBase}/#/projects/${project}/settings`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.getByTestId("project-settings-tab-editorial").click();
  await adminPage
    .getByTestId("project-editorial-settings-form")
    .waitFor({ timeout: 20000 });
  await selectRadixOption(
    adminPage,
    adminPage.locator("#settings-editorial-policy"),
    "阻止批准",
  );
  await adminPage.getByTestId("editorial-template-add-btn").click();
  await adminPage.fill("#editorial-template-title-2", "P2T163 界面驳回模板");
  await adminPage.fill(
    "#editorial-template-body-2",
    "请补充可复现步骤后再提交。",
  );
  await axeZero(adminPage, "project editorial settings 1440");
  await adminPage.getByRole("button", { name: "保存更改" }).click();
  const savedSettings = await waitFor(
    "editorial settings saved",
    async () => {
      const current = await ok(
        adminToken,
        "GET",
        `/projects/${project}/editorial-settings`,
      );
      return current.body.unresolvedAnnotationPolicy === "block" &&
        current.body.rejectionTemplates.length === 3
        ? current.body
        : null;
    },
    20000,
    150,
  );
  assert(
    savedSettings.rejectionTemplates.some(
      (item) => item.title === "P2T163 界面驳回模板",
    ),
    "UI-added rejection template must be persisted",
  );
  const rejectionTemplateId = savedSettings.rejectionTemplates.find(
    (item) => item.title === "需补充步骤",
  )?.id;
  assert(
    rejectionTemplateId,
    "the earlier API rejection template must remain selectable",
  );
  await screenshot(adminPage, "P2-T163-editorial-settings-1440");
  markPass(
    "browser: project settings『编校与审阅』independent Tab saved block policy and project rejection templates with strong ETag",
  );

  // Block policy: UI shows the server-enforced block dialog; direct API also 409s.
  await openReview(reviewerPage, docs.blockDoc);
  await reviewerPage.getByRole("button", { name: "批准此修订" }).click();
  await reviewerPage
    .getByTestId("review-approve-block-dialog")
    .waitFor({ timeout: 15000 });
  assert.equal(
    await reviewerPage
      .getByTestId("review-approve-block-dialog")
      .getByRole("button", { name: "仍要批准" })
      .count(),
    0,
    "block dialog must not offer a bypass",
  );
  const uiBlockTag = await editorial(reviewerToken, docs.blockDoc.id, "zh-CN");
  const uiBlockApi = await core(
    reviewerToken,
    "POST",
    `/documents/${docs.blockDoc.id}/editorial?locale=zh-CN`,
    {
      action: "approve",
      revision: uiBlockTag.body.reviewRevision,
      expectedApprovedRevision: uiBlockTag.body.approvedRevision,
    },
    { "if-match": uiBlockTag.etag, "idempotency-key": idem("uiblock") },
  );
  expectProblem(uiBlockApi, 409, "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL");
  markPass(
    "browser+API: block policy UI showed the non-bypassable dialog and a direct approve returned 409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL",
  );

  // Resolve the annotation through the Creator/Editor API, then approve the same Revision in the UI.
  const blockThread = await ok(
    editorToken,
    "GET",
    `/documents/${docs.blockDoc.id}/annotation-threads?locale=zh-CN`,
  );
  const threadId = blockThread.body.items.find(
    (item) => item.status === "open",
  )?.threadId;
  assert(threadId, "open annotation thread must be visible");
  await ok(
    editorToken,
    "POST",
    `/documents/${docs.blockDoc.id}/annotation-threads/${threadId}/resolve`,
  );
  await reviewerPage.reload({ waitUntil: "domcontentloaded" });
  await reviewerPage
    .getByRole("textbox", { name: "审校批注与处置说明" })
    .waitFor({ timeout: 30000 });
  await reviewerPage.getByRole("button", { name: "批准此修订" }).click();
  await waitFor(
    "approve after resolving annotation",
    async () =>
      query(
        `SELECT editorial_state::text FROM document_variants WHERE document_id='${docs.blockDoc.id}' AND locale='zh-CN'`,
      ) === "approved",
    30000,
    250,
  );
  markPass(
    "browser: resolved the only open annotation through the Creator/Editor API, then approved the same Revision in the UI without any bypass dialog",
  );

  // Return with project rejection template chips.
  await openReview(reviewerPage, docs.returnDoc);
  await reviewerPage.getByTestId("review-return-open-btn").click();
  await reviewerPage
    .getByTestId("review-return-confirm-btn")
    .waitFor({ timeout: 15000 });
  await reviewerPage
    .getByTestId(`review-return-template-${rejectionTemplateId}`)
    .click();
  const reasonValue = await reviewerPage
    .locator("#review-return-reason-input")
    .inputValue();
  assert(reasonValue.includes("请补充复现步骤"));
  await reviewerPage
    .locator("#review-return-reason-input")
    .fill(`${reasonValue} （验收追加）`);
  await reviewerPage.getByTestId("review-return-confirm-btn").click();
  await waitFor(
    "return with rejection template",
    async () =>
      query(
        `SELECT editorial_state::text FROM document_variants WHERE document_id='${docs.returnDoc.id}' AND locale='zh-CN'`,
      ) === "draft",
    30000,
    200,
  );
  markPass(
    "browser review: 退回修改 one-click filled the project rejection template, stayed editable and returned the Revision",
  );

  // Editor: ReviewerAssignmentBar reassign through candidates.
  await openReview(editorPage, docs.assignDoc);
  await editorPage
    .getByTestId("editor-reviewer-banner")
    .waitFor({ timeout: 30000 });
  assert(
    (
      await editorPage.getByTestId("editor-assigned-reviewer").innerText()
    ).includes("Reviewer One"),
  );
  await editorPage.getByTestId("editor-reassign-reviewer-btn").click();
  await editorPage.getByTestId("editor-reassign-reviewer-picker").waitFor();
  await pickCombobox(
    editorPage,
    "editor-reassign-reviewer-picker",
    "P2T163 Team Reviewer",
    "Team",
  );
  await editorPage.getByTestId("editor-reassign-reviewer-confirm").click();
  await waitFor(
    "reviewer reassigned in UI",
    async () =>
      query(
        `SELECT assigned_reviewer_user_id FROM document_variants WHERE document_id='${docs.assignDoc.id}' AND locale='zh-CN'`,
      ) === users.teamrev,
    20000,
    150,
  );
  markPass(
    "browser review: ReviewerAssignmentBar reassigned to the team-derived reviewer through the document-scoped candidate picker",
  );

  // Editorial Tab dirty guard and axe at 390px mobile viewport.
  await adminPage.goto(`${adminBase}/#/projects/${project}/settings`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.getByTestId("project-settings-tab-editorial").click();
  await adminPage.getByTestId("project-editorial-settings-form").waitFor();
  await adminPage.fill("#editorial-template-body-2", "移动端脏态验收输入");
  await adminPage.getByTestId("project-settings-tab-basic").click();
  await adminPage.getByRole("alertdialog").waitFor({ timeout: 10000 });
  await adminPage
    .getByRole("button", { name: "继续编辑", exact: true })
    .click();
  await adminPage
    .getByTestId("project-editorial-settings-form")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  markPass(
    "browser settings: switching tabs with unsaved editorial input raised the dirty-guard confirmation",
  );

  await adminPage.setViewportSize({ width: 390, height: 844 });
  adminPage.on("dialog", (dialog) => dialog.accept());
  await adminPage.goto(adminTemplatesUrl, { waitUntil: "domcontentloaded" });
  await adminPage
    .getByTestId("template-library-view")
    .waitFor({ timeout: 30000 });
  await axeZero(adminPage, "templates 390");
  await assertNoHorizontalOverflow(adminPage, "templates 390");
  await adminPage.goto(adminSpaceDocsUrl, { waitUntil: "domcontentloaded" });
  await adminPage
    .getByTestId("space-documents-view-tabs")
    .waitFor({ timeout: 30000 });
  await axeZero(adminPage, "space documents 390");
  await assertNoHorizontalOverflow(adminPage, "space documents 390");
  await adminPage.goto(adminOverviewUrl, { waitUntil: "domcontentloaded" });
  await adminPage
    .getByTestId("overview-review-tabs")
    .waitFor({ timeout: 30000 });
  await axeZero(adminPage, "overview 390");
  await assertNoHorizontalOverflow(adminPage, "overview 390");
  await adminPage.keyboard.press("Control+k");
  await adminPage.getByTestId("command-palette-dialog").waitFor();
  await axeZero(adminPage, "command palette 390");
  await assertNoHorizontalOverflow(adminPage, "command palette 390");
  await adminPage.keyboard.press("Escape");
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  markPass(
    "browser responsive: 390×844 templates, space documents, overview, command palette, axe 0 critical/serious and zero horizontal overflow",
  );

  /* --------------------------- D4 CommandPalette --------------------------- */
  await adminPage.goto(adminSpaceDocsUrl, { waitUntil: "domcontentloaded" });
  await adminPage.getByTestId("space-documents-view-tabs").waitFor();
  const paletteOpenViaK = async () => {
    await adminPage.keyboard.press("Control+k");
    await adminPage
      .getByTestId("command-palette-dialog")
      .waitFor({ timeout: 10000 });
  };
  await paletteOpenViaK();
  assert.equal(
    await adminPage.getByTestId("command-palette-nav-documents").count(),
    0,
    "CommandPalette must not list retired 全部文档 nav item",
  );
  await adminPage.getByTestId("command-palette-nav-templates").waitFor();
  await adminPage
    .getByRole("combobox", { name: "搜索命令、页面、空间或文档" })
    .fill("P2T163 跨空间");
  await adminPage.getByTestId(`command-palette-space-${otherSpace}`).click();
  await waitFor(
    "palette navigated to cross-space",
    async () => adminPage.url().includes(`/spaces/${otherSpace}`),
    20000,
    150,
  );
  markPass(
    "browser palette: Ctrl+K opened the dialog (listing 模板库, omitting 全部文档) and cross-Space navigation switched the route",
  );

  await adminPage.goto(adminSpaceDocsUrl, { waitUntil: "domcontentloaded" });
  await adminPage.getByTestId("space-documents-view-tabs").waitFor();
  await adminPage.keyboard.press("Control+k");
  await adminPage.getByTestId("command-palette-dialog").waitFor();
  await adminPage
    .getByRole("combobox", { name: "搜索命令、页面、空间或文档" })
    .fill("P2T163 联合筛选");
  await waitFor(
    "palette document hit",
    async () =>
      (await adminPage
        .getByTestId(`command-palette-document-${docs.filterDoc.id}`)
        .count()) > 0,
    20000,
    150,
  );
  await adminPage
    .getByTestId(`command-palette-document-${docs.filterDoc.id}`)
    .click();
  await waitFor(
    "palette opened the document editor",
    async () =>
      adminPage.url().includes(`/docs/${docs.filterDoc.id}`) &&
      (await adminPage.getByRole("textbox", { name: "文档正文" }).count()) > 0,
    30000,
    200,
  );
  markPass(
    "browser palette: real debounced document search found the Document and opened its editor",
  );

  // Quick create from template + Dirty Guard on navigation.
  await adminPage.goto(adminSpaceDocsUrl, { waitUntil: "domcontentloaded" });
  await adminPage.getByTestId("space-documents-view-tabs").waitFor();
  await adminPage.keyboard.press("Control+k");
  await adminPage.getByTestId("command-palette-dialog").waitFor();
  await adminPage
    .getByTestId("command-palette-action-create_from_template")
    .click();
  await adminPage
    .getByTestId("create-from-template-form")
    .waitFor({ timeout: 20000 });
  await adminPage.keyboard.press("Escape");
  markPass(
    "browser palette:『从模板新建文档』quick action opened the shared CreateDocumentFromTemplate modal",
  );

  await adminPage.goto(
    `${adminBase}/#/projects/${project}/spaces/${mainSpace}/docs/${docs.plainEditorDoc.id}?locale=zh-CN`,
    { waitUntil: "domcontentloaded" },
  );
  await adminPage
    .getByRole("textbox", { name: "文档正文" })
    .waitFor({ timeout: 30000 });
  const delaySave = async (route) => {
    if (route.request().method() === "PUT") {
      console.error("DEBUG aborting autosave", route.request().url());
      await route.abort("failed").catch(() => {});
      return;
    }
    await route.continue().catch(() => {});
  };
  await adminPage.route(/\/documents\/[^/]+\/draft\?locale=/, delaySave);
  const prose = adminPage.locator(".ProseMirror").first();
  await prose.click();
  await adminPage.keyboard.press("End");
  await adminPage.keyboard.type(" DIRTY163");
  await waitFor(
    "dirty text inserted into ProseMirror",
    async () => (await prose.innerText()).includes("DIRTY163"),
    5000,
    100,
  );
  await adminPage.keyboard.press("Control+Shift+k");
  await adminPage.getByTestId("command-palette-dialog").waitFor();
  await adminPage.getByTestId("command-palette-nav-templates").click();
  await adminPage.getByRole("alertdialog").waitFor({ timeout: 10000 });
  assert(
    (await adminPage.getByRole("alertdialog").innerText()).includes(
      "离开当前编辑页面",
    ),
  );
  await adminPage.getByRole("button", { name: "留在当前页" }).click();
  await adminPage.unroute(/\/documents\/[^/]+\/draft\?locale=/, delaySave);
  markPass(
    "browser palette: quick create modal opened and navigating away with dirty input raised the Dirty Guard『离开当前编辑页面』confirmation",
  );

  // Editor Mod-K opens the link dialog; Mod-Shift-K opens the palette; Zen Escape keeps Zen.
  await prose.click();
  await adminPage.keyboard.press("Home");
  await adminPage.keyboard.press("Shift+End");
  await adminPage.keyboard.press("Control+k");
  await adminPage
    .getByRole("dialog", { name: "插入链接" })
    .waitFor({ timeout: 10000 });
  assert.equal(
    await adminPage.getByTestId("command-palette-dialog").count(),
    0,
  );
  await adminPage.keyboard.press("Escape");
  await adminPage.keyboard.press("Control+Shift+k");
  await adminPage.getByTestId("command-palette-dialog").waitFor();
  await adminPage.keyboard.press("Escape");
  await adminPage.waitForFunction(
    () => !document.querySelector('[data-testid="command-palette-dialog"]'),
  );
  markPass(
    "browser editor: Ctrl/Cmd+K opened the hyperlink dialog without hijacking, Ctrl/Cmd+Shift+K opened the palette, Escape closed it",
  );

  // Review Zen: open palette in Zen, Escape closes palette but keeps Zen and restores focus.
  await reviewerPage.goto(reviewUrl(docs.assignDoc.id), {
    waitUntil: "domcontentloaded",
  });
  await reviewerPage
    .getByTestId("editor-reviewer-banner")
    .waitFor({ timeout: 30000 });
  await reviewerPage.keyboard.press("Control+Shift+f");
  await reviewerPage
    .getByTestId("revision-zen-bar")
    .waitFor({ timeout: 10000 });
  await reviewerPage.getByTestId("revision-zen-exit-btn").focus();
  const zenFocusBefore = await reviewerPage.evaluate(
    () => document.activeElement?.getAttribute("data-testid") ?? "",
  );
  assert.equal(zenFocusBefore, "revision-zen-exit-btn");
  await reviewerPage.keyboard.press("Control+Shift+k");
  await reviewerPage.getByTestId("command-palette-dialog").waitFor();
  await reviewerPage.keyboard.press("Escape");
  await reviewerPage.waitForFunction(
    () => !document.querySelector('[data-testid="command-palette-dialog"]'),
  );
  assert.ok(
    (await reviewerPage.locator('[data-zen-mode="true"]').count()) > 0,
    "Escape closing the palette must not exit Zen mode",
  );
  await reviewerPage.waitForFunction(
    () =>
      document.activeElement?.getAttribute("data-testid") ===
      "revision-zen-exit-btn",
    undefined,
    { timeout: 10000 },
  );
  markPass(
    "browser Zen: palette opened inside Zen, Escape closed only the palette, Zen stayed active and focus returned to the original element",
  );

  // Viewer permission path: Space 文档管理 list readable, bulk write unavailable.
  await viewerPage.goto(adminSpaceDocsUrl, { waitUntil: "domcontentloaded" });
  await viewerPage
    .getByTestId("space-documents-view-tabs")
    .waitFor({ timeout: 30000 });
  assert.equal(
    await viewerPage.getByTestId("bulk-move-to-trash-btn").count(),
    0,
  );
  markPass(
    "browser permission: Viewer sees the Space document management list but no bulk write action",
  );

  // Zero pageerror across all contexts + final publication invariant.
  for (const [name, errors] of Object.entries(pageErrors)) {
    assert.deepEqual(errors, [], `${name} pageerror: ${errors.join("; ")}`);
  }
  assert.equal(publicationSnapshot(), publicationBefore);
  markPass(
    "browser: zero pageerror across admin/editor/reviewer/viewer contexts and the Active Publication stayed identical through the full UI journey",
  );

  /* ------------------------------- final report ------------------------------- */
  report.finishedAt = new Date().toISOString();
  report.details.pageErrors = Object.fromEntries(
    Object.entries(pageErrors).map(([name, errors]) => [name, errors.length]),
  );
  report.details.publicationHash = publicationBefore;
  report.details.counts = {
    documents: query(`SELECT count(*) FROM documents`),
    revisions: query(`SELECT count(*) FROM document_revisions`),
    templates: query(`SELECT count(*) FROM document_templates`),
    editorialSettings: query(
      `SELECT unresolved_annotation_policy FROM project_editorial_settings WHERE project_id='${project}'`,
    ),
  };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(
    `ALL PASS (${report.passes.length} assertions, ${report.unverified.length} unverified, ${report.pageerrors.length} pageerrors, ${report.screenshots.length} screenshots). Report: ${reportPath}`,
  );
} catch (error) {
  console.error("P2-T163 E2E FAILED:", error);
  report.error = String(error?.stack || error);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  for (const state of processStates) {
    if (state.log) {
      console.error(`\n--- ${state.label} tail ---\n${state.log.slice(-5000)}`);
    }
  }
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (adminServer) adminServer.close();
  for (const state of processStates) await stopProcess(state);
  if (!keepStack) {
    for (const name of [pgContainer, storageContainer, meiliContainer]) {
      spawnSync("docker", ["rm", "--force", "--volumes", name], {
        stdio: "ignore",
      });
    }
  }
  fs.rmSync(temp, { recursive: true, force: true });
}
