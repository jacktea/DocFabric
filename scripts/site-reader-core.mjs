// P3-T010: real public Help Center reading loop. Disposable PostgreSQL +
// RustFS + Meilisearch + real Core, Outbox Worker and anonymous reader API
// + a real Astro static export (remote mode) + headless Chrome reading
// journeys. Every HTTP exchange is validated against the formal OpenAPI
// contract; reader pages are asserted for content, navigation, keyboard,
// responsive states, internal-identity isolation, activation consistency and
// rollback reuse.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { loadOpenAPI, compileAPI } from "./openapi-contract.mjs";
import { createPublicationValidator } from "./publication-contract.mjs";

const root = process.cwd();
const container = `docfabric-reader-${process.pid}`;
const storageContainer = `${container}-storage`;
const searchContainer = `${container}-search`;
const searchImage = fs
  .readFileSync("deploy/compose.yaml", "utf8")
  .match(/image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/)?.[1];
assert(searchImage, "compose must pin the Meilisearch image");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-reader-run-"));
const screenshots = path.resolve(
  process.env.DOCFABRIC_READER_EVIDENCE_DIR ??
    "docs/issues/evidence/screenshots",
);
fs.mkdirSync(screenshots, { recursive: true });
const migrationsManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const api = await loadOpenAPI();
const validator = compileAPI(api);
const publication = createPublicationValidator();
/** @type {import("node:child_process").ChildProcess | undefined} */
let server;
/** @type {import("node:child_process").ChildProcess | undefined} */
let worker;
/** @type {import("node:http").Server | undefined} */
let frontend;
/** @type {import("playwright").Browser | undefined} */
let browser;
let captures = 0;

/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr}`);
  return r.stdout.trim();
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
      "reader_test",
    ],
    { input: sql },
  );

/** @param {any} value @returns {any} */
const deref = (value) =>
  value?.$ref
    ? value.$ref
        .split("/")
        .slice(1)
        .reduce((/** @type {any} */ v, /** @type {string} */ k) => v[k], api)
    : value;
/** @param {Parameters<typeof fetch>[0]} input @param {RequestInit} [init] */
async function contractFetch(input, init = {}) {
  const url = new URL(String(input)),
    method = (init.method ?? "GET").toLowerCase();
  const route = Object.entries(api.paths)
    .map(([pattern, item]) => ({
      pattern,
      item,
      match: url.pathname
        .replace(/^\/api\/v1/, "")
        .match(new RegExp(`^${pattern.replace(/\{[^}]+\}/g, "([^/]+)")}$`)),
    }))
    .find((/** @type {any} */ r) => r.match && r.item[method]);
  assert(route, `unknown API path: ${url.pathname}`);
  assert(route.match);
  const op = route.item[method];
  const parameters = [
    ...(route.item.parameters ?? []),
    ...(op.parameters ?? []),
  ].map(deref);
  /** @type {Record<string,any>} */
  const req = {};
  const headers = new Headers(init.headers);
  for (const location of ["path", "query", "header"]) {
    const selected = parameters.filter((p) => p.in === location);
    if (!selected.length) continue;
    req[location === "header" ? "headers" : location] = Object.fromEntries(
      selected.flatMap((p) => {
        const index =
          [...route.pattern.matchAll(/\{([^}]+)\}/g)].findIndex(
            (m) => m[1] === p.name,
          ) + 1;
        /** @type {string | number | null} */
        let value =
          location === "path"
            ? decodeURIComponent(
                /** @type {RegExpMatchArray} */ (route.match)[index],
              )
            : location === "query"
              ? url.searchParams.get(p.name)
              : headers.get(p.name);
        if (value === null) return [];
        if (deref(p.schema)?.type === "integer") value = Number(value);
        return [[location === "header" ? p.name.toLowerCase() : p.name, value]];
      }),
    );
  }
  if (init.body) req.body = JSON.parse(String(init.body));
  const validRequest = validator.validateOperation(
    op.operationId,
    "request",
    req,
  );
  assert(
    validRequest.valid,
    `${op.operationId} request: ${JSON.stringify(validRequest.errors)}`,
  );
  const response = await fetch(input, init);
  const raw = await response.text();
  const body = JSON.parse(raw);
  const definition = deref(op.responses[String(response.status)]);
  assert(definition, `${op.operationId} unexpected status ${response.status}`);
  const expectedHeaders = [
    "content-type",
    "cache-control",
    ...Object.keys(definition.headers ?? {}).map((k) => k.toLowerCase()),
  ];
  const actualHeaders = Object.fromEntries(
    expectedHeaders.map((k) => [k, response.headers.get(k)]),
  );
  const valid = validator.validateOperation(
    op.operationId,
    "response",
    { body, headers: actualHeaders },
    response.status,
  );
  assert(
    valid.valid,
    `${op.operationId} response: ${JSON.stringify(valid.errors)}`,
  );
  captures++;
  return { status: response.status, body, headers: response.headers };
}

try {
  docker(
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=reader_test",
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
          "reader_test",
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0
    ) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ready, "PostgreSQL did not become ready");
  query(migrationSQL(loadMigrations()));
  const storage = await startObjectStorage(storageContainer);
  console.log(
    `PASS: disposable PostgreSQL + RustFS ready (${storage.endpoint}).`,
  );
  const meiliKey = crypto.randomUUID();
  docker(
    "run",
    "-d",
    "--name",
    searchContainer,
    "-p",
    "127.0.0.1::7700",
    "-e",
    "MEILI_ENV=development",
    "-e",
    "MEILI_NO_ANALYTICS=true",
    "-e",
    "MEILI_MASTER_KEY=" + meiliKey,
    searchImage,
  );
  const meiliBase =
    "http://127.0.0.1:" +
    docker("port", searchContainer, "7700/tcp").split(":").at(-1);
  ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(meiliBase + "/health")).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(ready, "Meilisearch not ready");
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker("port", container, "5432/tcp").split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: "reader_test",
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "reader-test",
    DOCFABRIC_S3_PREFIX: "reader-test/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "reader-user",
        "--organization-id",
        "reader-org",
        "--display-name",
        "Reader Admin",
        "--organization-name",
        "Reader Org",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  query(
    "INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('reader-project','reader-org','Reader Demo','en','reader-project-v1'); INSERT INTO project_memberships VALUES('reader-project','reader-user','administrator');",
  );
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise((r) => reserve.close(r));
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
  server.stderr.on("data", (chunk) => {
    serverError += chunk;
  });
  ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/readyz`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    if (server.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ready, "Core not ready: " + serverError);
  worker = spawn(path.join(temp, "worker"), [], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let workerError = "";
  assert(worker.stderr);
  worker.stderr.on("data", (chunk) => {
    workerError += chunk;
  });
  await new Promise((r) => setTimeout(r, 500));
  assert(worker.exitCode === null, "worker exited: " + workerError);
  console.log("PASS: real Core server and Outbox Worker running.");

  const auth = {
    Authorization: `Bearer ${credential.bearerToken}`,
    "Content-Type": "application/json",
  };
  const idempotent = (extra = {}) => ({
    ...auth,
    "Idempotency-Key": `reader-${crypto.randomUUID()}`,
    ...extra,
  });
  /** @param {{body: any}} response @returns {any} */
  const json = (response) => response.body;

  // ---- Content: space, asset, snippet, four rich documents ---------------
  const space = json(
    await contractFetch(base + "/projects/reader-project/spaces", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({ name: "产品指南" }),
    }),
  ).spaceId;
  assert(space, "space created");
  // Canonical valid 1x1 PNG; asset replacement pins a new VERSION, so the
  // reader proves substitution by the pinned resource path (v1 → v2), not by
  // rewriting bytes.
  const png = () =>
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    );
  const assetId = json(
    await contractFetch(base + "/projects/reader-project/assets", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        name: "架构图",
        mediaType: "image/png",
        content: png().toString("base64"),
      }),
    }),
  ).assetId;
  assert(assetId, "asset created");
  const snippet = json(
    await contractFetch(base + "/projects/reader-project/snippets", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        name: "版本说明",
        locale: "en",
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "sn-note",
              content: [
                {
                  type: "text",
                  text: "This guide applies to the currently published product version only.",
                },
              ],
            },
          ],
        },
      }),
    }),
  ).snippetId;
  assert(snippet, "snippet created");
  // Freeze and approve the exact snippet revision the documents will pin.
  {
    const draftRead = await contractFetch(
      base + `/snippets/${snippet}/draft?locale=en`,
      { headers: auth },
    );
    const draft = json(draftRead);
    const frozen = await contractFetch(
      base + `/snippets/${snippet}/revisions?locale=en`,
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          expectedWorkingCopyVersion: draft.workingCopyVersion,
          expectedApprovedRevision: draft.approvedRevision,
        }),
      },
    );
    assert.equal(
      frozen.status,
      201,
      `snippet freeze: ${JSON.stringify(frozen.body)}`,
    );
    // Freezing rotates the snippet identity ETag; approve re-reads the
    // /snippets/{id} representation whose ETag guards approval.
    const identity = await contractFetch(base + `/snippets/${snippet}`, {
      headers: auth,
    });
    const approved = await contractFetch(
      base + `/snippets/${snippet}/revisions/1/approve?locale=en`,
      {
        method: "POST",
        headers: idempotent({
          "If-Match": identity.headers.get("etag") ?? "",
        }),
        body: JSON.stringify({ expectedApprovedRevision: null }),
      },
    );
    assert.equal(
      approved.status,
      200,
      `snippet approve: ${JSON.stringify(approved.body)}`,
    );
  }

  /** @param {any[]} blocks @returns {any} */
  const kdoc = (blocks) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: blocks,
  });
  const advancedTitle =
    "面向超大规模企业的多区域部署、配额治理与跨区域一致性实践经验完整指南";
  const advancedBody = kdoc([
    {
      type: "heading",
      id: "deep-title",
      attrs: { level: 2 },
      content: [{ type: "text", text: "深度实践" }],
    },
    {
      type: "paragraph",
      id: "p-deep",
      content: [{ type: "text", text: "多区域部署需先规划配额与审计边界。" }],
    },
    {
      type: "codeBlock",
      id: "code-config",
      attrs: { language: "json" },
      content: [
        {
          type: "text",
          text: '{\n  "region": "cn-north-1",\n  "quota": { "projects": 50, "assets": 5000 },\n  "audit": { "retentionDays": 90 }\n}',
        },
      ],
    },
  ]);
  const faqNotesBody = kdoc([
    {
      type: "heading",
      id: "notes-title",
      attrs: { level: 2 },
      content: [{ type: "text", text: "使用须知" }],
    },
    {
      type: "callout",
      id: "callout-warn",
      attrs: { kind: "warning" },
      content: [
        {
          type: "paragraph",
          id: "p-warn",
          content: [
            {
              type: "text",
              text: "FAQ 与站内搜索由后续阶段提供，本页不提供实时检索。",
            },
          ],
        },
      ],
    },
  ]);
  const onboardingBody = kdoc([
    {
      type: "heading",
      id: "first-title",
      attrs: { level: 2 },
      content: [{ type: "text", text: "首次使用" }],
    },
    {
      type: "paragraph",
      id: "p-first",
      content: [
        {
          type: "text",
          text: "从项目总览进入发布站点页面，按引导完成首次发布。",
        },
      ],
    },
  ]);
  /** @param {string} title @param {string} locale @param {any} body */
  const createDoc = async (title, locale, body) => {
    const created = await contractFetch(base + `/spaces/${space}/documents`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        locale,
        title,
        audience: "Public",
        body,
        membership: { collectionIds: [], primaryCollectionId: null },
      }),
    });
    assert.equal(
      created.status,
      201,
      `create ${title}: ${JSON.stringify(created.body)}`,
    );
    return created.body.documentId;
  };
  const docAdvanced = await createDoc(advancedTitle, "en", advancedBody);
  const docNotes = await createDoc("使用须知", "en", faqNotesBody);
  const docOnboarding = await createDoc("首次使用引导", "en", onboardingBody);
  const quickStartV1Text =
    "本指南帮助你在 30 分钟内完成第一版接入，内容随首次发布固定。";
  /** @param {string} text @param {string} target @returns {any} */
  const quickStartBody = (text, target) =>
    kdoc([
      {
        type: "heading",
        id: "overview",
        attrs: { level: 2 },
        content: [{ type: "text", text: "概述" }],
      },
      {
        type: "paragraph",
        id: "p-overview",
        content: [{ type: "text", text }],
      },
      {
        type: "callout",
        id: "callout-info",
        attrs: { kind: "info" },
        content: [
          {
            type: "paragraph",
            id: "p-callout",
            content: [{ type: "text", text: "按步骤完成即可进入首次发布。" }],
          },
        ],
      },
      {
        type: "snippetRef",
        id: "sn-ref",
        attrs: { snippetId: snippet, revision: 1 },
      },
      {
        type: "heading",
        id: "steps-title",
        attrs: { level: 2 },
        content: [{ type: "text", text: "接入步骤" }],
      },
      {
        type: "steps",
        id: "steps",
        content: [
          {
            type: "step",
            id: "step-1",
            content: [
              {
                type: "paragraph",
                id: "p-step-1",
                content: [{ type: "text", text: "创建项目并选择产品版本。" }],
              },
            ],
          },
          {
            type: "step",
            id: "step-2",
            content: [
              {
                type: "paragraph",
                id: "p-step-2",
                content: [
                  {
                    type: "text",
                    text: "邀请团队成员并分配四个默认角色之一。",
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "codeBlock",
        id: "code-install",
        attrs: { language: "bash" },
        content: [
          {
            type: "text",
            text: "# 安装命令行工具\nairplm-cli login --endpoint https://api.example.com\nairplm-cli doctor",
          },
        ],
      },
      {
        type: "heading",
        id: "roles-title",
        attrs: { level: 2 },
        content: [{ type: "text", text: "默认角色" }],
      },
      {
        type: "table",
        id: "table-roles",
        content: [
          {
            type: "tableRow",
            id: "row-head",
            content: [
              {
                type: "tableHeader",
                id: "th-1",
                content: [
                  {
                    type: "paragraph",
                    id: "th-1-p",
                    content: [{ type: "text", text: "角色" }],
                  },
                ],
              },
              {
                type: "tableHeader",
                id: "th-2",
                content: [
                  {
                    type: "paragraph",
                    id: "th-2-p",
                    content: [{ type: "text", text: "能力" }],
                  },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            id: "row-1",
            content: [
              {
                type: "tableCell",
                id: "td-1",
                content: [
                  {
                    type: "paragraph",
                    id: "td-1-p",
                    content: [{ type: "text", text: "管理员" }],
                  },
                ],
              },
              {
                type: "tableCell",
                id: "td-2",
                content: [
                  {
                    type: "paragraph",
                    id: "td-2-p",
                    content: [{ type: "text", text: "成员、结构与站点治理" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "taskList",
        id: "tasks",
        content: [
          {
            type: "taskItem",
            id: "task-1",
            attrs: { checked: true },
            content: [
              {
                type: "paragraph",
                id: "p-task-1",
                content: [{ type: "text", text: "确认账号与组织信息" }],
              },
            ],
          },
          {
            type: "taskItem",
            id: "task-2",
            attrs: { checked: false },
            content: [
              {
                type: "paragraph",
                id: "p-task-2",
                content: [{ type: "text", text: "完成首次发布构建" }],
              },
            ],
          },
        ],
      },
      {
        type: "image",
        id: "img-arch",
        attrs: { assetId, altText: "接入流程架构示意图" },
      },
      {
        type: "documentRef",
        id: "ref-advanced",
        attrs: { documentId: target, blockId: "deep-title" },
      },
    ]);
  const docQuick = await createDoc(
    "快速入门",
    "en",
    quickStartBody(quickStartV1Text, docAdvanced),
  );
  /** @param {string} documentId @param {string} locale */
  const submitAndApprove = async (documentId, locale) => {
    const draft = await contractFetch(
      base + `/documents/${documentId}/draft?locale=${locale}`,
      { headers: auth },
    );
    const frozen = await contractFetch(
      base + `/documents/${documentId}/revisions?locale=${locale}`,
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          expectedWorkingCopyVersion: draft.body.workingCopyVersion,
          expectedApprovedRevision: draft.body.approvedRevision,
        }),
      },
    );
    assert.equal(
      frozen.status,
      201,
      `revision ${documentId}/${locale}: ${JSON.stringify(frozen.body)}`,
    );
    const revisionNo = frozen.body.revision;
    // Freeze only creates the immutable revision; the explicit submit moves
    // the editorial context to in_review before approval. Freezing rotates
    // the editorial context, so submit re-reads its ETag.
    const review = await contractFetch(
      base + `/documents/${documentId}/editorial?locale=${locale}`,
      { headers: auth },
    );
    const submitted = await contractFetch(
      base + `/documents/${documentId}/editorial?locale=${locale}`,
      {
        method: "POST",
        headers: idempotent({
          "If-Match": review.headers.get("etag") ?? "",
        }),
        body: JSON.stringify({
          action: "submit",
          revision: revisionNo,
          expectedApprovedRevision: draft.body.approvedRevision,
        }),
      },
    );
    assert.equal(
      submitted.status,
      200,
      `submit ${documentId}/${locale}: ${JSON.stringify(submitted.body)}`,
    );
    const editorial = await contractFetch(
      base + `/documents/${documentId}/editorial?locale=${locale}`,
      { headers: auth },
    );
    const approved = await contractFetch(
      base + `/documents/${documentId}/editorial?locale=${locale}`,
      {
        method: "POST",
        headers: idempotent({
          "If-Match": editorial.headers.get("etag") ?? "",
        }),
        body: JSON.stringify({
          action: "approve",
          revision: revisionNo,
          expectedApprovedRevision: draft.body.approvedRevision,
          reason: "reader acceptance publication",
        }),
      },
    );
    assert.equal(
      approved.status,
      200,
      `approve ${documentId}/${locale}: ${JSON.stringify(approved.body)}`,
    );
  };
  await submitAndApprove(docQuick, "en");
  await submitAndApprove(docAdvanced, "en");
  await submitAndApprove(docNotes, "en");
  await submitAndApprove(docOnboarding, "en");
  // One translated zh variant (trusted seed, exact revision semantics identical
  // to the editorial loop); the other documents stay en-only so the reader
  // must handle fallback and missing translations explicitly.
  query(`INSERT INTO document_variants(document_id,locale) VALUES('${docQuick}','zh');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
 VALUES ('${docQuick}','zh',1,'rzh1','快速入门','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p-zh","content":[{"type":"text","text":"这是中文已批准修订的内容。"}]}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='${docQuick}' AND locale='zh'`);
  console.log("PASS: asset, snippet and four rich documents approved.");

  // ---- Site configuration ------------------------------------------------
  const site = json(
    await contractFetch(base + "/projects/reader-project/sites", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        name: "读者验收帮助中心",
        template: "help-center",
        ownerUserId: "reader-user",
      }),
    }),
  ).siteId;
  assert(site, "site created");
  const siteBase = `/sites/${site}`;
  const siteRead = await contractFetch(base + siteBase, { headers: auth });
  const draft = siteRead.body.draft;
  draft.enabledLocales = ["en", "zh"];
  draft.missingLocalePolicy = "fallback";
  draft.fallbackLocale = "en";
  draft.themePreset = "help-center";
  await contractFetch(base + siteBase + "/draft", {
    method: "PUT",
    headers: idempotent({ "If-Match": siteRead.headers.get("etag") ?? "" }),
    body: JSON.stringify(draft),
  });
  const sourcesRead = await contractFetch(base + siteBase + "/sources", {
    headers: auth,
  });
  await contractFetch(base + siteBase + "/sources", {
    method: "PUT",
    headers: idempotent({ "If-Match": sourcesRead.headers.get("etag") ?? "" }),
    body: JSON.stringify({
      sources: [
        {
          kind: "space",
          label: "产品指南",
          spaceId: space,
          collectionId: null,
        },
      ],
    }),
  });
  const navigation = {
    nodes: [
      {
        kind: "group",
        nodeId: "grp-start",
        label: "开始使用",
        route: "/start",
        documentId: null,
        spaceId: null,
        collectionId: null,
        children: [
          {
            kind: "page",
            nodeId: "pg-quick",
            label: "快速入门",
            route: "/quick-start",
            children: null,
            documentId: docQuick,
            spaceId: null,
            collectionId: null,
          },
        ],
      },
      {
        kind: "group",
        nodeId: "grp-guide",
        label: "进阶与参考",
        route: "/guide",
        documentId: null,
        spaceId: null,
        collectionId: null,
        children: [
          {
            kind: "page",
            nodeId: "pg-advanced",
            label: advancedTitle,
            route: "/advanced",
            children: null,
            documentId: docAdvanced,
            spaceId: null,
            collectionId: null,
          },
          {
            kind: "page",
            nodeId: "pg-notes",
            label: "使用须知",
            route: "/notes",
            children: null,
            documentId: docNotes,
            spaceId: null,
            collectionId: null,
          },
          {
            kind: "page",
            nodeId: "pg-onboard",
            label: "首次使用引导",
            route: "/onboarding",
            children: null,
            documentId: docOnboarding,
            spaceId: null,
            collectionId: null,
          },
        ],
      },
    ],
  };
  const navRead = await contractFetch(base + siteBase + "/navigation", {
    headers: auth,
  });
  await contractFetch(base + siteBase + "/navigation", {
    method: "PUT",
    headers: idempotent({ "If-Match": navRead.headers.get("etag") ?? "" }),
    body: JSON.stringify(navigation),
  });
  const themeRead = await contractFetch(base + siteBase + "/theme", {
    headers: auth,
  });
  await contractFetch(base + siteBase + "/theme", {
    method: "PUT",
    headers: idempotent({ "If-Match": themeRead.headers.get("etag") ?? "" }),
    body: JSON.stringify({
      overrides: {
        brandPrimary: "#0F766E",
        pageBackground: null,
        bodyText: null,
        bodyLink: null,
        sidebarBackground: null,
        mutedText: null,
        borderDivider: null,
        containerBackground: null,
      },
    }),
  });
  console.log("PASS: site draft, sources, navigation and theme configured.");

  // ---- Publish cycle one -------------------------------------------------
  const publish = async () => {
    const snapshot = json(
      await contractFetch(base + siteBase + "/publications", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({}),
      }),
    );
    const publicationId = snapshot.publicationId;
    const build = json(
      await contractFetch(
        base + siteBase + `/publications/${publicationId}/builds`,
        {
          method: "POST",
          headers: idempotent(),
          body: JSON.stringify({ retryOf: null }),
        },
      ),
    );
    const buildId = build.buildId;
    for (let i = 0; i < 150; i++) {
      const detail = json(
        await contractFetch(base + siteBase + `/builds/${buildId}`, {
          headers: auth,
        }),
      );
      if (detail.state === "succeeded" || detail.state === "failed") {
        assert.equal(
          detail.state,
          "succeeded",
          `build failed: ${JSON.stringify(detail)}`,
        );
        return { publicationId, buildId, build };
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("build did not finish: " + workerError.slice(-4000));
  };
  /** @param {string} buildId */
  const activate = async (buildId) => {
    const comparison = json(
      await contractFetch(base + siteBase + `/builds/${buildId}/activation`, {
        headers: auth,
      }),
    );
    await contractFetch(base + siteBase + `/builds/${buildId}/activation`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        confirmed: true,
        comparisonToken: comparison.comparisonToken,
      }),
    });
  };
  const cycle1 = await publish();
  await activate(cycle1.buildId);
  console.log(
    `PASS: publication ${cycle1.publicationId} built and activated (build ${cycle1.buildId}).`,
  );

  // ---- Anonymous public reader API ---------------------------------------
  const artifactShaBefore = query(
    `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${cycle1.buildId}'`,
  );
  const publicPublication = json(
    await contractFetch(base + `/public/sites/${site}/publication`, {
      headers: { accept: "application/json" },
    }),
  );
  assert.equal(publicPublication.publicationId, cycle1.publicationId);
  assert.equal(publicPublication.buildId, cycle1.buildId);
  const snapshotVerdict = publication.validate(publicPublication.manifest);
  assert.equal(
    snapshotVerdict.verdict,
    "valid",
    JSON.stringify(snapshotVerdict.issues),
  );
  assert.equal(publicPublication.effectiveTheme.brandPrimary, "#0F766E");
  const resourcePath = publicPublication.manifest.assets[0].resource.path;
  const resource = json(
    await contractFetch(
      base +
        `/public/sites/${site}/publication/resources?path=${encodeURIComponent(resourcePath)}`,
      { headers: { accept: "application/json" } },
    ),
  );
  const resourceBytes = Buffer.from(resource.content, "base64");
  assert.equal(
    crypto.createHash("sha256").update(resourceBytes).digest("hex"),
    resource.sha256,
  );
  assert.deepEqual(resourceBytes, png());
  console.log(
    `PASS: anonymous public reader serves the exact activation head (manifest + pinned resource).`,
  );

  // ---- Real Astro static export (remote mode) ----------------------------
  const dist = path.join(root, "apps/site-renderer/dist");
  fs.rmSync(dist, { recursive: true, force: true });
  const astro = spawnSync("pnpm", ["exec", "astro", "build"], {
    cwd: path.join(root, "apps/site-renderer"),
    encoding: "utf8",
    env: {
      ...process.env,
      DOCFABRIC_SITE_ID: site,
      DOCFABRIC_CORE_URL: base,
    },
  });
  assert.equal(astro.status, 0, astro.stdout + astro.stderr);
  // Manifest documents all exported; unknown routes 404 page exists.
  for (const document of publicPublication.manifest.documents) {
    const pagePath = path.join(
      dist,
      document.route.replace(/^\//, ""),
      "index.html",
    );
    assert.ok(fs.existsSync(pagePath), `missing export ${document.route}`);
  }
  assert.ok(fs.existsSync(path.join(dist, "404.html")), "404 page exported");
  // No internal identity leaks anywhere in the static output.
  const seeded = query(
    `SELECT string_agg(value, '|') FROM (SELECT unnest(ARRAY['${docQuick}','${docAdvanced}','${docNotes}','${docOnboarding}','${snippet}','${assetId}','${space}']) AS value) ids`,
  );
  let exported = "";
  /** @param {string} dir */
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".html"))
        exported += fs.readFileSync(full, "utf8");
    }
  };
  walk(dist);
  // The frozen artifact recipe pins resource URLs as assets/{assetId}/v{n}.ext;
  // those transport paths are contract-mandated addresses, not reader-visible
  // content, so they are removed before scanning for identity leakage.
  for (const asset of publicPublication.manifest.assets) {
    exported = exported.split(asset.resource.path).join("");
  }
  for (const id of seeded.split("|")) {
    assert.ok(!exported.includes(id), `exported pages leak internal id ${id}`);
  }
  assert.ok(!exported.includes("revision"), "no revision meta in reader");
  console.log("PASS: astro remote export complete; internal ids absent.");

  // ---- Read the real pages in headless Chrome ----------------------------
  const staticServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let file = path.join(
      dist,
      decodeURIComponent(url.pathname).replace(/\/+$/, ""),
    );
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      file = path.join(file, "index.html");
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dist, "404.html");
    }
    const media =
      {
        ".png": "image/png",
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
      }[path.extname(file)] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": media });
    fs.createReadStream(file).pipe(res);
  });
  frontend = staticServer.listen(0, "127.0.0.1");
  await once(frontend, "listening");
  const frontendAddress = /** @type {import("node:net").AddressInfo} */ (
    frontend.address()
  );
  const siteUrl = `http://127.0.0.1:${frontendAddress.port}`;
  browser = await chromium.launch();
  const activeBrowser = /** @type {import("playwright").Browser} */ (browser);
  /** @type {string[]} */
  const consoleErrors = [];
  /** @param {any} page @param {string} name */
  const shot = async (page, name) => {
    await page.screenshot({
      path: path.join(screenshots, `P3-T010-${name}.png`),
      fullPage: name.includes("full"),
    });
  };
  /** @param {{width:number,height:number}} viewport */
  const newPage = async (viewport) => {
    const context = await activeBrowser.newContext({ viewport });
    const page = await context.newPage();
    page.on("console", (/** @type {any} */ message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(String(error)));
    return { context, page };
  };

  {
    const { context, page } = await newPage({ width: 1440, height: 900 });
    await page.goto(siteUrl + "/");
    await page.getByRole("heading", { name: "需要了解什么内容？" }).waitFor();
    await page.getByText("文档分类导航").waitFor();
    await page.getByText("开始使用", { exact: true }).first().waitFor();
    await page.getByText(/当前发布未包含 FAQ/).waitFor();
    await page.getByRole("searchbox", { name: /当前发布内容中搜索/ }).waitFor();
    await page
      .getByRole("link", { name: /搜索文档/ })
      .first()
      .click();
    await page.getByRole("searchbox", { name: "搜索关键词" }).waitFor();
    await page.goBack();
    await page.getByRole("heading", { name: "需要了解什么内容？" }).waitFor();
    await shot(page, "reader-home-desktop");
    // Document reading: content blocks, TOC, copy, image, references.
    await page.goto(
      siteUrl +
        publicPublication.manifest.documents.find(
          (/** @type {any} */ d) =>
            d.locale.target === "en" && d.title === "快速入门",
        ).route,
    );
    await page.getByRole("heading", { name: "快速入门", level: 1 }).waitFor();
    await page.locator(".kdoc-callout[data-kind='info']").waitFor();
    await page.locator(".kdoc-steps .kdoc-step").first().waitFor();
    await page.locator(".kdoc-table").waitFor();
    await page.locator(".kdoc-tasklist .kdoc-task").first().waitFor();
    await page.locator(".kdoc-snippet").waitFor();
    await page.getByText(quickStartV1Text).waitFor();
    const image = page.getByRole("img", { name: "接入流程架构示意图" });
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const published = document.querySelector('img[alt="接入流程架构示意图"]');
      return (
        published instanceof HTMLImageElement && published.naturalWidth > 0
      );
    });
    assert.equal(await image.getAttribute("alt"), "接入流程架构示意图");
    assert.equal(
      await image.evaluate(
        /** @param {any} node */ (node) => node.naturalWidth > 0,
      ),
      true,
      "published image loads",
    );
    const reference = page.locator(".kdoc-ref-card");
    await reference.waitFor();
    assert.ok(
      (await page.locator(".locale-switcher .locale-link").count()) >= 2,
      "locale switcher lists enabled locales",
    );
    const toc = page.locator(".sidebar-right.toc-aside .toc-list a");
    assert.equal(await toc.count(), 3, "toc anchors present");
    await page.locator("[data-copy-code]").first().click();
    await page.getByText("已复制").waitFor();
    // Quick start is the first nav page: no previous, an explicit next.
    await page.getByText("已是第一篇").waitFor();
    await page.locator('[data-test="next-link"]').waitFor();
    await shot(page, "reader-doc-desktop");
    // Advanced page: long title wraps, code block with copy.
    await page.goto(
      siteUrl +
        publicPublication.manifest.documents.find(
          (/** @type {any} */ d) => d.title === advancedTitle,
        ).route,
    );
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    assert.ok(overflow <= 1, `desktop has horizontal overflow ${overflow}`);
    await page.locator("[data-copy-code]").first().click();
    await page.getByText("已复制").waitFor();
    await shot(page, "reader-doc-longtitle");
    // zh fallback page.
    const zhDoc = publicPublication.manifest.documents.find(
      (/** @type {any} */ d) => d.locale.target === "zh" && d.locale.fallback,
    );
    assert.ok(zhDoc, "zh fallback page exists in manifest");
    await page.goto(siteUrl + zhDoc.route);
    await page.locator('[data-test="fallback-alert"]').waitFor();
    // The html lang reflects the ACTUAL content language (explicit fallback to
    // the default locale), never a silently pretended translation.
    assert.equal(await page.getAttribute("html", "lang"), "en");
    await shot(page, "reader-doc-fallback");
    await context.close();
  }
  console.log("PASS: desktop reading journeys verified.");

  {
    const { context, page } = await newPage({ width: 1024, height: 800 });
    await page.goto(
      siteUrl +
        publicPublication.manifest.documents.find(
          (/** @type {any} */ d) => d.title === "快速入门",
        ).route,
    );
    assert.equal(
      await page.locator(".sidebar-right.toc-aside").isVisible(),
      false,
    );
    await page.locator("[data-toc-open]").click();
    await page.locator("#toc-drawer .toc-list a").first().waitFor();
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator("#toc-drawer").isHidden(),
      true,
      "esc closes toc drawer",
    );
    await shot(page, "reader-doc-1024-toc-drawer");
    await context.close();
  }
  {
    const { context, page } = await newPage({ width: 768, height: 900 });
    await page.goto(siteUrl + "/");
    assert.equal(await page.locator("#reader-nav").isVisible(), false);
    await page.locator("[data-drawer-open]").click();
    await page.locator("#nav-drawer .nav-page-item a").first().waitFor();
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator("#nav-drawer").isHidden(),
      true,
      "esc closes nav drawer",
    );
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    assert.ok(
      overflow <= 1,
      `768 viewport has horizontal overflow ${overflow}`,
    );
    await shot(page, "reader-home-768-drawer");
    // Keyboard: skip link is the first Tab stop and jumps to the main content.
    await page.goto(
      siteUrl +
        publicPublication.manifest.documents.find(
          (/** @type {any} */ d) => d.title === "快速入门",
        ).route,
    );
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement?.className),
      "skip-link",
      "skip link is first tab stop",
    );
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "reader-main",
      "skip link moves focus to main",
    );
    await context.close();
  }
  {
    const { context, page } = await newPage({ width: 390, height: 844 });
    await page.goto(siteUrl + "/");
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    assert.ok(
      overflow <= 1,
      `390 viewport has horizontal overflow ${overflow}`,
    );
    await shot(page, "reader-home-390");
    await context.close();
  }
  console.log(
    "PASS: keyboard, drawer and three-breakpoint responsive verified.",
  );

  // ---- Cycle two: revision two + asset replacement, then rollback --------
  const quickStartV2Text =
    "本指南帮助你在 30 分钟内完成第二版接入，新增自动化检查步骤。";
  {
    const draft = json(
      await contractFetch(base + `/documents/${docQuick}/draft?locale=en`, {
        headers: auth,
      }),
    );
    const nextBody = quickStartBody(quickStartV2Text, docAdvanced);
    const saved = await contractFetch(
      base + `/documents/${docQuick}/draft?locale=en`,
      {
        method: "PUT",
        headers: idempotent({
          "If-Match":
            draft.headers?.get("etag") ?? `"${draft.workingCopyVersion}"`,
        }),
        body: JSON.stringify({
          expectedApprovedRevision: draft.approvedRevision,
          title: "快速入门",
          audience: "Public",
          applicableProductVersionIds: [],
          body: nextBody,
        }),
      },
    );
    assert.equal(saved.status, 200, `draft v2: ${JSON.stringify(saved.body)}`);
    await submitAndApprove(docQuick, "en");
  }
  await contractFetch(base + `/assets/${assetId}/versions`, {
    method: "POST",
    headers: idempotent(),
    body: JSON.stringify({
      mediaType: "image/png",
      content: png().toString("base64"),
    }),
  });
  const cycle2 = await publish();
  await activate(cycle2.buildId);
  // The old candidate artifact stays byte-identical (rollback stays possible).
  const artifactShaAfter = query(
    `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${cycle1.buildId}'`,
  );
  assert.equal(artifactShaAfter, artifactShaBefore, "old artifact untouched");
  const publicHead2 = json(
    await contractFetch(base + `/public/sites/${site}/publication`, {
      headers: { accept: "application/json" },
    }),
  );
  assert.equal(publicHead2.publicationId, cycle2.publicationId);
  fs.rmSync(dist, { recursive: true, force: true });
  const astro2 = spawnSync("pnpm", ["exec", "astro", "build"], {
    cwd: path.join(root, "apps/site-renderer"),
    encoding: "utf8",
    env: {
      ...process.env,
      DOCFABRIC_SITE_ID: site,
      DOCFABRIC_CORE_URL: base,
    },
  });
  assert.equal(astro2.status, 0, astro2.stdout + astro2.stderr);
  const head2 = publicHead2.manifest.documents.find(
    (/** @type {any} */ d) =>
      d.title === "快速入门" && d.locale.target === "en",
  );
  const head2Html = fs.readFileSync(
    path.join(dist, head2.route.replace(/^\//, ""), "index.html"),
    "utf8",
  );
  assert.ok(head2Html.includes(quickStartV2Text), "revision two is live");
  assert.ok(
    head2Html.includes(publicHead2.manifest.assets[0].resource.path),
    "newest pinned asset version referenced",
  );
  await newPage({ width: 1440, height: 900 }).then(
    async ({ context, page }) => {
      await page.goto(siteUrl + head2.route);
      await page.getByText(quickStartV2Text).waitFor();
      await shot(page, "reader-doc-revision2");
      await context.close();
    },
  );
  console.log("PASS: second publication live; first artifact byte-identical.");

  // ---- Rollback reuses the historical artifact ---------------------------
  {
    const comparison = json(
      await contractFetch(
        base + siteBase + `/builds/${cycle1.buildId}/rollback`,
        { headers: auth },
      ),
    );
    await contractFetch(
      base + siteBase + `/builds/${cycle1.buildId}/rollback`,
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          comparisonToken: comparison.comparisonToken,
          confirmed: true,
          policyConfirmed: comparison.policyChanged,
          reason: "reader rollback acceptance",
        }),
      },
    );
  }
  const publicHead3 = json(
    await contractFetch(base + `/public/sites/${site}/publication`, {
      headers: { accept: "application/json" },
    }),
  );
  assert.equal(publicHead3.publicationId, cycle1.publicationId);
  assert.equal(publicHead3.buildId, cycle1.buildId);
  fs.rmSync(dist, { recursive: true, force: true });
  const astro3 = spawnSync("pnpm", ["exec", "astro", "build"], {
    cwd: path.join(root, "apps/site-renderer"),
    encoding: "utf8",
    env: {
      ...process.env,
      DOCFABRIC_SITE_ID: site,
      DOCFABRIC_CORE_URL: base,
    },
  });
  assert.equal(astro3.status, 0, astro3.stdout + astro3.stderr);
  const rolledHtml = fs.readFileSync(
    path.join(dist, head2.route.replace(/^\//, ""), "index.html"),
    "utf8",
  );
  assert.ok(rolledHtml.includes(quickStartV1Text), "rollback restores v1 text");
  assert.ok(
    !rolledHtml.includes(quickStartV2Text),
    "rolled-back page drops v2",
  );
  await newPage({ width: 1440, height: 900 }).then(
    async ({ context, page }) => {
      await page.goto(siteUrl + head2.route);
      await page.getByText(quickStartV1Text).waitFor();
      await shot(page, "reader-doc-rolledback");
      await context.close();
    },
  );
  console.log("PASS: rollback reuses the historical artifact for readers.");

  // ---- P3-T014 joint acceptance: preview, audience gate, default version --
  {
    // A dedicated Space keeps the joint acceptance documents out of the main
    // and boundary Sites' sources, so every earlier and later section is
    // unaffected. One Customer-classified approved document drives the whole
    // gate -> confirm -> preview -> build -> activation -> reader chain.
    const jointSpace = json(
      await contractFetch(base + "/projects/reader-project/spaces", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({ name: "联合验收空间" }),
      }),
    ).spaceId;
    const classifiedText =
      "Classified content becomes publicly readable only after the administrator confirms the exposure.";
    const classifiedBody = kdoc([
      {
        type: "paragraph",
        id: "p-t014-classified",
        content: [{ type: "text", text: classifiedText }],
      },
    ]);
    const classifiedDoc = json(
      await contractFetch(base + `/spaces/${jointSpace}/documents`, {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          locale: "en",
          title: "Customer classified guide",
          audience: "Customer",
          body: classifiedBody,
          membership: { collectionIds: [], primaryCollectionId: null },
        }),
      }),
    ).documentId;
    await submitAndApprove(classifiedDoc, "en");
    // A plain Project viewer for runtime permission probes. Trusted bootstrap
    // SQL stays outside the product mutation boundary, as in the Core suites.
    const viewerToken = `reader-joint-viewer-${crypto.randomUUID()}`;
    const viewerHash = crypto
      .createHash("sha256")
      .update(viewerToken)
      .digest("hex");
    query(`INSERT INTO users(id,display_name) VALUES('reader-joint-viewer','Viewer');
 INSERT INTO organization_memberships VALUES('reader-org','reader-joint-viewer','viewer');
 INSERT INTO project_memberships VALUES('reader-project','reader-joint-viewer','viewer');
 INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES('${viewerHash}','reader-joint-viewer',clock_timestamp()+interval '1 day')`);
    const viewerAuth = {
      Authorization: `Bearer ${viewerToken}`,
      "Content-Type": "application/json",
    };
    const site3 = json(
      await contractFetch(base + "/projects/reader-project/sites", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          name: "联合验收帮助中心",
          template: "help-center",
          ownerUserId: credential.principalId,
        }),
      }),
    ).siteId;
    const s3 = `/sites/${site3}`;
    const s3sources = await contractFetch(base + s3 + "/sources", {
      headers: auth,
    });
    await contractFetch(base + s3 + "/sources", {
      method: "PUT",
      headers: idempotent({ "If-Match": s3sources.headers.get("etag") ?? "" }),
      body: JSON.stringify({
        sources: [
          {
            kind: "space",
            label: "联合验收",
            spaceId: jointSpace,
            collectionId: null,
          },
        ],
      }),
    });
    // Permissions are runtime facts: the viewer is refused along the chain.
    assert.equal(
      (await contractFetch(base + s3 + "/sources", { headers: viewerAuth }))
        .status,
      403,
    );
    assert.equal(
      (
        await contractFetch(base + s3 + "/sources/resolution", {
          headers: viewerAuth,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await contractFetch(base + s3 + "/audience-risk", {
          headers: viewerAuth,
        })
      ).status,
      403,
    );
    // The audience gate blocks the preview generator first: nothing is
    // materialized before the administrator confirms the exposure.
    const previewDenied = await contractFetch(base + s3 + "/previews", {
      method: "POST",
      headers: idempotent(),
      body: "{}",
    });
    assert.equal(previewDenied.status, 422);
    const risk = json(
      await contractFetch(base + s3 + "/audience-risk", { headers: auth }),
    );
    assert.deepEqual(risk.flagged, [
      {
        documentId: classifiedDoc,
        title: "Customer classified guide",
        audience: "Customer",
      },
    ]);
    const wrongConfirm = await contractFetch(base + s3 + "/audience-risk", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        covered: [{ documentId: classifiedDoc, audience: "Internal" }],
      }),
    });
    assert.equal(wrongConfirm.status, 422);
    const confirmedRisk = await contractFetch(base + s3 + "/audience-risk", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        covered: [{ documentId: classifiedDoc, audience: "Customer" }],
      }),
    });
    assert.equal(confirmedRisk.status, 201);
    // The preview now materializes and carries the confirmed document.
    const preview = json(
      await contractFetch(base + s3 + "/previews", {
        method: "POST",
        headers: idempotent(),
        body: "{}",
      }),
    );
    assert(preview.previewId && preview.publicationId);
    assert.equal(preview.stale, false);
    assert(
      preview.snapshot.manifest.documents.some(
        (/** @type {any} */ d) => d.documentId === classifiedDoc,
      ),
      "preview lost the classified document",
    );
    // Snapshot -> real Worker build (viewer refused) -> explicit activation.
    const jointSnapshot = json(
      await contractFetch(base + s3 + "/publications", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({}),
      }),
    );
    const viewerBuild = await contractFetch(
      base + s3 + `/publications/${jointSnapshot.publicationId}/builds`,
      {
        method: "POST",
        headers: {
          ...viewerAuth,
          "Idempotency-Key": `t014-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({ retryOf: null }),
      },
    );
    assert.equal(viewerBuild.status, 403);
    const jointBuild = json(
      await contractFetch(
        base + s3 + `/publications/${jointSnapshot.publicationId}/builds`,
        {
          method: "POST",
          headers: idempotent(),
          body: JSON.stringify({ retryOf: null }),
        },
      ),
    );
    for (let i = 0; i < 150; i++) {
      const detail = json(
        await contractFetch(base + s3 + `/builds/${jointBuild.buildId}`, {
          headers: auth,
        }),
      );
      if (detail.state === "succeeded" || detail.state === "failed") {
        assert.equal(detail.state, "succeeded", JSON.stringify(detail));
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    const jointArtifactSha = query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${jointBuild.buildId}'`,
    );
    assert.equal(
      (
        await contractFetch(
          base + s3 + `/builds/${jointBuild.buildId}/activation`,
          {
            headers: viewerAuth,
          },
        )
      ).status,
      403,
    );
    const jointComparison = json(
      await contractFetch(
        base + s3 + `/builds/${jointBuild.buildId}/activation`,
        {
          headers: auth,
        },
      ),
    );
    const jointActivation = await contractFetch(
      base + s3 + `/builds/${jointBuild.buildId}/activation`,
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          confirmed: true,
          comparisonToken: jointComparison.comparisonToken,
        }),
      },
    );
    assert.equal(
      jointActivation.status,
      201,
      JSON.stringify(jointActivation.body),
    );
    // The classified (non-Public) document is anonymously served because the
    // administrator confirmed the exposure; Audience stays a classification.
    const jointHead = json(
      await contractFetch(base + `/public/sites/${site3}/publication`, {
        headers: { accept: "application/json" },
      }),
    );
    assert.equal(jointHead.publicationId, jointSnapshot.publicationId);
    assert(
      jointHead.manifest.documents.some(
        (/** @type {any} */ d) => d.documentId === classifiedDoc,
      ),
      "public head lost the confirmed classified document",
    );
    const classifiedEntry = jointHead.manifest.documents.find(
      (/** @type {any} */ d) => d.documentId === classifiedDoc,
    );
    assert.equal(classifiedEntry.revision, 1);
    // The real Renderer serves it: static export, no internal identity leaks.
    fs.rmSync(dist, { recursive: true, force: true });
    const astroJoint = spawnSync("pnpm", ["exec", "astro", "build"], {
      cwd: path.join(root, "apps/site-renderer"),
      encoding: "utf8",
      env: {
        ...process.env,
        DOCFABRIC_SITE_ID: site3,
        DOCFABRIC_CORE_URL: base,
      },
    });
    assert.equal(astroJoint.status, 0, astroJoint.stdout + astroJoint.stderr);
    const classifiedHtml = fs.readFileSync(
      path.join(dist, classifiedEntry.route.replace(/^\//, ""), "index.html"),
      "utf8",
    );
    assert.ok(classifiedHtml.includes(classifiedText));
    assert.ok(!classifiedHtml.includes(classifiedDoc));
    await newPage({ width: 1440, height: 900 }).then(
      async ({ context, page }) => {
        await page.goto(siteUrl + classifiedEntry.route);
        await page.getByText(classifiedText).waitFor();
        await page.screenshot({
          path: path.join(screenshots, "P3-T014-reader-confirmed-audience.png"),
        });
        await context.close();
      },
    );
    // Default product version: future documents only. Existing resolution,
    // snapshot bytes, the artifact and the public head stay untouched.
    const t014Version = json(
      await contractFetch(base + "/projects/reader-project/versions", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({ key: "t014-default", name: "T014 default" }),
      }),
    );
    const projectRead = await contractFetch(base + "/projects/reader-project", {
      headers: auth,
    });
    const patchedProject = await contractFetch(
      base + "/projects/reader-project",
      {
        method: "PATCH",
        headers: idempotent({
          "If-Match": projectRead.headers.get("etag") ?? "",
        }),
        body: JSON.stringify({
          defaultProductVersionId: t014Version.versionId,
        }),
      },
    );
    assert.equal(patchedProject.status, 200);
    const resolutionBefore = json(
      await contractFetch(base + s3 + "/sources/resolution", { headers: auth }),
    );
    const futureDoc = json(
      await contractFetch(base + `/spaces/${jointSpace}/documents`, {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          locale: "en",
          title: "Future default guide",
          audience: "Public",
          body: kdoc([
            {
              type: "paragraph",
              id: "p-t014-future",
              content: [
                {
                  type: "text",
                  text: "Future documents inherit the new default.",
                },
              ],
            },
          ]),
          membership: { collectionIds: [], primaryCollectionId: null },
        }),
      }),
    ).documentId;
    const futureDraft = json(
      await contractFetch(base + `/documents/${futureDoc}/draft?locale=en`, {
        headers: auth,
      }),
    );
    assert.deepEqual(futureDraft.applicableProductVersionIds, [
      t014Version.versionId,
    ]);
    const resolutionAfter = json(
      await contractFetch(base + s3 + "/sources/resolution", { headers: auth }),
    );
    // The default switch never disturbs the frozen approval consumption: the
    // same identity stays usable and nothing falls into a version-mismatch
    // exclusion. The newly created (still unapproved) document honestly shows
    // up as hiddenNoApprovedRevision instead — conservative funnel behavior.
    assert.equal(
      resolutionAfter.locales[0].usable,
      resolutionBefore.locales[0].usable,
    );
    assert.equal(resolutionAfter.locales[0].excludedVersionMismatch, 0);
    assert.equal(
      query(
        `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${jointBuild.buildId}'`,
      ),
      jointArtifactSha,
    );
    // Restore the project default to null: the boundary Site below is created
    // after this section and its draft inherits the project default at
    // creation, so the earlier sections' semantics stay untouched.
    const restoredProject = await contractFetch(
      base + "/projects/reader-project",
      {
        method: "PATCH",
        headers: idempotent({
          "If-Match": patchedProject.headers.get("etag") ?? "",
        }),
        body: JSON.stringify({ defaultProductVersionId: null }),
      },
    );
    assert.equal(restoredProject.status, 200);
    // Revision two under the SAME classification needs no re-confirmation;
    // the stored preview honestly turns stale (derived, per read).
    const classifiedDraft = json(
      await contractFetch(
        base + `/documents/${classifiedDoc}/draft?locale=en`,
        {
          headers: auth,
        },
      ),
    );
    const classifiedText2 =
      "Second revision stays classified Customer and republishes without re-confirmation.";
    const classifiedSaved = await contractFetch(
      base + `/documents/${classifiedDoc}/draft?locale=en`,
      {
        method: "PUT",
        headers: idempotent({
          "If-Match": `"${classifiedDraft.workingCopyVersion}"`,
        }),
        body: JSON.stringify({
          expectedApprovedRevision: classifiedDraft.approvedRevision,
          title: "Customer classified guide",
          audience: "Customer",
          applicableProductVersionIds:
            classifiedDraft.applicableProductVersionIds,
          body: kdoc([
            {
              type: "paragraph",
              id: "p-t014-classified-2",
              content: [{ type: "text", text: classifiedText2 }],
            },
          ]),
        }),
      },
    );
    assert.equal(
      classifiedSaved.status,
      200,
      JSON.stringify(classifiedSaved.body),
    );
    await submitAndApprove(classifiedDoc, "en");
    const summaries = json(
      await contractFetch(base + s3 + "/previews", { headers: auth }),
    );
    const oldSummary = summaries.items.find(
      (/** @type {any} */ s) => s.previewId === preview.previewId,
    );
    assert.equal(oldSummary.stale, true);
    const jointSnapshot2 = json(
      await contractFetch(base + s3 + "/publications", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({}),
      }),
    );
    const jointBuild2 = json(
      await contractFetch(
        base + s3 + `/publications/${jointSnapshot2.publicationId}/builds`,
        {
          method: "POST",
          headers: idempotent(),
          body: JSON.stringify({ retryOf: null }),
        },
      ),
    );
    for (let i = 0; i < 150; i++) {
      const detail = json(
        await contractFetch(base + s3 + `/builds/${jointBuild2.buildId}`, {
          headers: auth,
        }),
      );
      if (detail.state === "succeeded" || detail.state === "failed") {
        assert.equal(detail.state, "succeeded", JSON.stringify(detail));
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    const jointComparison2 = json(
      await contractFetch(
        base + s3 + `/builds/${jointBuild2.buildId}/activation`,
        {
          headers: auth,
        },
      ),
    );
    const jointActivation2 = await contractFetch(
      base + s3 + `/builds/${jointBuild2.buildId}/activation`,
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          confirmed: true,
          comparisonToken: jointComparison2.comparisonToken,
        }),
      },
    );
    assert.equal(
      jointActivation2.status,
      201,
      JSON.stringify(jointActivation2.body),
    );
    const jointHead2 = json(
      await contractFetch(base + `/public/sites/${site3}/publication`, {
        headers: { accept: "application/json" },
      }),
    );
    assert.equal(jointHead2.publicationId, jointSnapshot2.publicationId);
    const classifiedEntry2 = jointHead2.manifest.documents.find(
      (/** @type {any} */ d) => d.documentId === classifiedDoc,
    );
    assert.equal(classifiedEntry2.revision, 2);
    // Rollback reuses the first artifact; both artifact digests are frozen.
    const jointRollback = json(
      await contractFetch(
        base + s3 + `/builds/${jointBuild.buildId}/rollback`,
        { headers: auth },
      ),
    );
    const jointRollbackDone = await contractFetch(
      base + s3 + `/builds/${jointBuild.buildId}/rollback`,
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          comparisonToken: jointRollback.comparisonToken,
          confirmed: true,
          policyConfirmed: jointRollback.policyChanged,
          reason: "P3-T014 joint acceptance rollback",
        }),
      },
    );
    assert.equal(
      jointRollbackDone.status,
      201,
      JSON.stringify(jointRollbackDone.body),
    );
    const jointHead3 = json(
      await contractFetch(base + `/public/sites/${site3}/publication`, {
        headers: { accept: "application/json" },
      }),
    );
    assert.equal(jointHead3.publicationId, jointSnapshot.publicationId);
    const classifiedEntry3 = jointHead3.manifest.documents.find(
      (/** @type {any} */ d) => d.documentId === classifiedDoc,
    );
    assert.equal(classifiedEntry3.revision, 1);
    assert.equal(
      query(
        `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${jointBuild.buildId}'`,
      ),
      jointArtifactSha,
    );
    // Escalation: a newly approved Internal classification invalidates the
    // stored confirmation at the next generation attempt.
    const internalDoc = json(
      await contractFetch(base + `/spaces/${jointSpace}/documents`, {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          locale: "en",
          title: "Internal escalation guide",
          audience: "Internal",
          body: kdoc([
            {
              type: "paragraph",
              id: "p-t014-internal",
              content: [
                {
                  type: "text",
                  text: "Internal content must re-open the gate.",
                },
              ],
            },
          ]),
          membership: { collectionIds: [], primaryCollectionId: null },
        }),
      }),
    ).documentId;
    await submitAndApprove(internalDoc, "en");
    const escalationDenied = await contractFetch(base + s3 + "/publications", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({}),
    });
    assert.equal(escalationDenied.status, 422);
    console.log(
      "PASS: P3-T014 joint chain — preview gate 422 -> admin-confirmed Customer classification publicly served by the real Renderer, viewer 403 along the chain, default version switch future-only, classification-scoped re-confirmation with a stale derived preview, rollback re-freezing revision one and escalation re-422.",
    );
  }

  // ---- P3-T012: archive keeps serving; only deactivation pauses readers --
  {
    // A second Space plus one approved document feed a boundary Site whose
    // only job is to prove the archive/deactivation reader semantics.
    const space2 = json(
      await contractFetch(base + "/projects/reader-project/spaces", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({ name: "归档边界空间" }),
      }),
    ).spaceId;
    const boundaryDoc = json(
      await contractFetch(base + `/spaces/${space2}/documents`, {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          locale: "en",
          title: "归档边界文档",
          audience: "Public",
          body: kdoc([
            {
              type: "paragraph",
              id: "p-arch-boundary",
              content: [
                {
                  type: "text",
                  text: "Boundary document in a later-archived Space.",
                },
              ],
            },
          ]),
          membership: { collectionIds: [], primaryCollectionId: null },
        }),
      }),
    ).documentId;
    await submitAndApprove(boundaryDoc, "en");
    const site2 = json(
      await contractFetch(base + "/projects/reader-project/sites", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          name: "归档与停用边界站",
          template: "help-center",
          ownerUserId: "reader-user",
        }),
      }),
    ).siteId;
    const s2 = `/sites/${site2}`;
    const s2sources = await contractFetch(base + s2 + "/sources", {
      headers: auth,
    });
    await contractFetch(base + s2 + "/sources", {
      method: "PUT",
      headers: idempotent({ "If-Match": s2sources.headers.get("etag") ?? "" }),
      body: JSON.stringify({
        sources: [
          {
            kind: "space",
            label: "主空间",
            spaceId: space,
            collectionId: null,
          },
          {
            kind: "space",
            label: "边界空间",
            spaceId: space2,
            collectionId: null,
          },
        ],
      }),
    });
    /** @returns {Promise<{publicationId: string, buildId: string, detail: any}>} */
    const publish2 = async () => {
      const snapshot = json(
        await contractFetch(base + s2 + "/publications", {
          method: "POST",
          headers: idempotent(),
          body: JSON.stringify({}),
        }),
      );
      const build = json(
        await contractFetch(
          base + s2 + `/publications/${snapshot.publicationId}/builds`,
          {
            method: "POST",
            headers: idempotent(),
            body: JSON.stringify({ retryOf: null }),
          },
        ),
      );
      for (let i = 0; i < 150; i++) {
        const detail = json(
          await contractFetch(base + s2 + `/builds/${build.buildId}`, {
            headers: auth,
          }),
        );
        if (detail.state === "succeeded" || detail.state === "failed") {
          assert.equal(detail.state, "succeeded", JSON.stringify(detail));
          return {
            publicationId: snapshot.publicationId,
            buildId: build.buildId,
            detail,
          };
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error("boundary build did not finish");
    };
    const cycleA = await publish2();
    {
      const comparison = json(
        await contractFetch(
          base + s2 + `/builds/${cycleA.buildId}/activation`,
          {
            headers: auth,
          },
        ),
      );
      await contractFetch(base + s2 + `/builds/${cycleA.buildId}/activation`, {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({
          confirmed: true,
          comparisonToken: comparison.comparisonToken,
        }),
      });
    }
    const headA = json(
      await contractFetch(base + `/public/sites/${site2}/publication`, {
        headers: { accept: "application/json" },
      }),
    );
    assert.equal(headA.publicationId, cycleA.publicationId);

    // Archiving the boundary Space never touches the live head.
    await contractFetch(base + `/spaces/${space2}/archive`, {
      method: "POST",
      headers: idempotent(),
    });
    const headB = json(
      await contractFetch(base + `/public/sites/${site2}/publication`, {
        headers: { accept: "application/json" },
      }),
    );
    assert.equal(headB.publicationId, cycleA.publicationId);
    assert.equal(headB.buildId, cycleA.buildId);
    // New snapshots exclude the archived Space and warn about it; a build
    // pinned to the pre-archive snapshot is refused outright.
    const cycleB = await publish2();
    assert(
      cycleB.detail.warnings.includes("archived_sources"),
      JSON.stringify(cycleB.detail.warnings),
    );
    assert.equal(
      query(
        `SELECT (summary->>'archivedSpaces')::int FROM publications WHERE id='${cycleB.publicationId}'`,
      ),
      "1",
    );
    const refused = await contractFetch(
      base + s2 + `/publications/${cycleA.publicationId}/builds`,
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({ retryOf: null }),
      },
    );
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "ARCHIVED");

    // Only the explicit command changes accessibility: same-key replay and a
    // fresh-key no-op return the one immutable record, readers get the same
    // anonymous 404 as an unknown Site, and export hard-fails.
    const deactKey = `reader-deactivate-${crypto.randomUUID()}`;
    const deactivate = {
      method: "POST",
      body: JSON.stringify({
        confirmed: true,
        reason: "P3-T012 reader acceptance",
      }),
    };
    const d1 = await contractFetch(base + s2 + "/deactivate", {
      ...deactivate,
      headers: { ...auth, "Idempotency-Key": deactKey },
    });
    assert.equal(d1.status, 201);
    assert.equal(d1.body.publicationId, cycleA.publicationId);
    assert.equal(d1.body.buildId, cycleA.buildId);
    const d2 = await contractFetch(base + s2 + "/deactivate", {
      ...deactivate,
      headers: { ...auth, "Idempotency-Key": deactKey },
    });
    assert.equal(d2.status, 201);
    assert.equal(d2.body.deactivationId, d1.body.deactivationId);
    const d3 = await contractFetch(base + s2 + "/deactivate", {
      ...deactivate,
      headers: idempotent(),
    });
    assert.equal(d3.status, 200);
    assert.equal(d3.body.deactivationId, d1.body.deactivationId);
    const paused = await contractFetch(
      base + `/public/sites/${site2}/publication`,
      { headers: { accept: "application/json" } },
    );
    assert.equal(paused.status, 404);
    const unknown2 = await contractFetch(
      base + "/public/sites/never-existed/publication",
      { headers: { accept: "application/json" } },
    );
    for (const field of ["code", "title", "type", "status"]) {
      assert.deepEqual(paused.body[field], unknown2.body[field]);
    }
    fs.rmSync(dist, { recursive: true, force: true });
    const astroPaused = spawnSync("pnpm", ["exec", "astro", "build"], {
      cwd: path.join(root, "apps/site-renderer"),
      encoding: "utf8",
      env: {
        ...process.env,
        DOCFABRIC_SITE_ID: site2,
        DOCFABRIC_CORE_URL: base,
      },
    });
    assert.notEqual(astroPaused.status, 0, "deactivated Site must not export");

    // Project archive keeps every already-serving Site readable; the export
    // chain still reads the public head and the reader page renders from it.
    await contractFetch(base + "/projects/reader-project/archive", {
      method: "POST",
      headers: idempotent(),
    });
    const stillServing = json(
      await contractFetch(base + `/public/sites/${site}/publication`, {
        headers: { accept: "application/json" },
      }),
    );
    assert.equal(stillServing.publicationId, cycle1.publicationId);
    const astroAfterArchive = spawnSync("pnpm", ["exec", "astro", "build"], {
      cwd: path.join(root, "apps/site-renderer"),
      encoding: "utf8",
      env: {
        ...process.env,
        DOCFABRIC_SITE_ID: site,
        DOCFABRIC_CORE_URL: base,
      },
    });
    assert.equal(
      astroAfterArchive.status,
      0,
      astroAfterArchive.stdout + astroAfterArchive.stderr,
    );
    await newPage({ width: 1440, height: 900 }).then(
      async ({ context, page }) => {
        await page.goto(siteUrl + head2.route);
        await page.getByText(quickStartV1Text).waitFor();
        await page.screenshot({
          path: path.join(
            screenshots,
            "P3-T012-reader-archive-still-serving.png",
          ),
        });
        await context.close();
      },
    );
    console.log(
      "PASS: archive keeps the live reader; only explicit deactivation pauses it.",
    );
  }

  assert.equal(
    consoleErrors.length,
    0,
    `console errors: ${consoleErrors.join("; ")}`,
  );
  console.log(
    `PASS: ${captures} contract-validated HTTP exchanges; reader journeys and screenshots complete.`,
  );
} finally {
  await browser?.close().catch(() => {});
  await /** @type {Promise<void>} */ (
    new Promise((/** @type {() => void} */ r) =>
      frontend ? frontend.close(r) : r(),
    )
  );
  worker?.kill("SIGTERM");
  server?.kill("SIGTERM");
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", searchContainer], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
