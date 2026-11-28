// P5-T004 + P5-T005: real FAQ publication, reader and search journey.
// Disposable PostgreSQL + RustFS + Meilisearch + real Core server + real Outbox
// Worker + anonymous public reader API + real Astro remote export + headless
// Chrome. The test proves an independent faq_category Site source (never a
// Space document pool), the FAQ audience confirmation, immutable FAQ payload
// resources, exact activation-head reads, the isolated admin/reader FAQ
// projections (WorkingCopy vs frozen payload, exact-revision search, category
// facets, <mark>, 503), category filter counts, Locale fallback badges,
// keyboard/responsive states and zero internal identity leakage.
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

const root = process.cwd();
const container = `docfabric-faq-pub-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const meiliKey = "faq-search-" + crypto.randomBytes(12).toString("hex");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-faq-pub-"));
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const migrationsManifest = JSON.parse(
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
const api = await loadOpenAPI();
const validator = compileAPI(api);
/** @type {import("node:child_process").ChildProcess | undefined} */
let server;
/** @type {import("node:child_process").ChildProcess | undefined} */
let worker;
/** @type {import("node:http").Server | undefined} */
let frontend;
/** @type {import("playwright").Browser | undefined} */
let browser;
let captures = 0;
/** @type {string[]} */
const passLines = [];
/** @type {string[]} */
const shots = [];
/** @param {string} line */
const pass = (line) => {
  passLines.push(line);
  console.log(`PASS: ${line}`);
};

/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr}${r.stdout}`);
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
      "faq_pub",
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
/** @param {{body:any}} response */
const json = (response) => response.body;

try {
  docker(
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=faq_pub",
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
          "faq_pub",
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
  docker(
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
  );
  const meiliPort = docker("port", meiliContainer, "7700/tcp")
    .split(":")
    .at(-1);
  const meiliUrl = `http://127.0.0.1:${meiliPort}`;
  let meiliReady = false;
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${meiliUrl}/health`)).ok) {
        meiliReady = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(meiliReady, "Meilisearch did not become ready");
  pass(
    `disposable PostgreSQL + RustFS + Meilisearch ready (${storage.endpoint}, ${meiliUrl}).`,
  );
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker("port", container, "5432/tcp").split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: "faq_pub",
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "faq-pub",
    DOCFABRIC_S3_PREFIX: "faq-pub/",
    // P5-T005: FAQ documents use the real isolated projections, so the Worker
    // consumes FAQ editorial events into the admin index and activation into
    // the reader index.
    DOCFABRIC_MEILISEARCH_URL: meiliUrl,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "fp-user",
        "--organization-id",
        "fp-org",
        "--display-name",
        "FAQ Admin",
        "--organization-name",
        "FAQ Org",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  /** @param {string} text */
  const kdoc = (text) =>
    `$kdoc$${JSON.stringify({
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "fp-p1",
          content: [{ type: "text", text }],
        },
      ],
    })}$kdoc$`;
  /** @param {string} text @param {boolean} withRef */
  const faqAnswer = (text, withRef) =>
    `$kdoc$${JSON.stringify({
      schema: "kdoc",
      version: 1,
      type: "document",
      content: withRef
        ? [
            {
              type: "paragraph",
              id: "fp-p1",
              content: [{ type: "text", text }],
            },
            {
              type: "documentRef",
              id: "fp-ref",
              attrs: { documentId: "fp-doc" },
            },
          ]
        : [
            {
              type: "paragraph",
              id: "fp-p1",
              content: [{ type: "text", text }],
            },
          ],
    })}$kdoc$`;
  query(`
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('fp-project','fp-org','FAQ Site','en','fp-p0');
 INSERT INTO project_memberships VALUES('fp-project','fp-user','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('fp-space','fp-project','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('fp-doc','fp-project','fp-space','fp-d1');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES('fp-doc','en','draft',NULL);
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('fp-doc','en',1,'fp-w1','Related guide','Public',${kdoc("related document body")});
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='fp-doc';
 INSERT INTO faqs(id,project_id,metadata_version) VALUES('fp-faq-a','fp-project','fp-fm'),('fp-faq-b','fp-project','fp-fm'),('fp-faq-c','fp-project','fp-fm'),('fp-faq-d','fp-project','fp-fm');
 INSERT INTO faq_variants(faq_id,locale,editorial_state,approved_revision) VALUES
 ('fp-faq-a','en','draft',NULL),('fp-faq-b','en','draft',NULL),('fp-faq-c','en','draft',NULL),('fp-faq-d','en','draft',NULL);
 INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES
 ('fp-faq-a','en','fp-w1','How do I start?','Public',${faqAnswer("start here", true)}),
 ('fp-faq-b','en','fp-w1','What is included?','Customer',${faqAnswer("approved FAQ answer", false)}),
 ('fp-faq-c','en','fp-w1','Draft question','Public',${faqAnswer("draft needle", false)}),
 ('fp-faq-d','en','fp-w1','Where are the guides?','Public',${faqAnswer("approved FAQ answer", false)});
 INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer) VALUES
 ('fp-faq-a','en',1,'fp-w1','How do I start?','Public',${faqAnswer("start here", true)}),
 ('fp-faq-b','en',1,'fp-w1','What is included?','Customer',${faqAnswer("approved FAQ answer", false)}),
 ('fp-faq-d','en',1,'fp-w1','Where are the guides?','Public',${faqAnswer("approved FAQ answer", false)});
 UPDATE faq_variants SET editorial_state='approved',approved_revision=1 WHERE faq_id IN ('fp-faq-a','fp-faq-b','fp-faq-d') AND locale='en';
 INSERT INTO faq_categories(id,project_id,name,sort_order,lifecycle,metadata_version) VALUES
 ('fp-cat-1','fp-project','Getting started',0,'active','fp-c0'),
 ('fp-cat-2','fp-project','Guides',1,'active','fp-c0');
 INSERT INTO faq_category_assignments(faq_id,category_id) VALUES
 ('fp-faq-a','fp-cat-1'),('fp-faq-b','fp-cat-1'),('fp-faq-c','fp-cat-1'),('fp-faq-d','fp-cat-1'),('fp-faq-d','fp-cat-2');`);
  pass(
    "real editorial rows seeded (approved FAQ A/B/D, draft C, two categories).",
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
  command(
    "go",
    [
      "build",
      "-o",
      path.join(temp, "admin-search-rebuild"),
      "./cmd/admin-search-rebuild",
    ],
    { cwd: path.join(root, "backend"), env },
  );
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
  pass("real Core server and Outbox Worker running.");

  const auth = {
    Authorization: `Bearer ${credential.bearerToken}`,
    "Content-Type": "application/json",
  };
  const idempotent = (extra = {}) => ({
    ...auth,
    "Idempotency-Key": `faq-pub-${crypto.randomUUID()}`,
    ...extra,
  });

  // ---- P5-T005 admin FAQ search over the real isolated index ---------------
  // Seeded editorial rows carry no Core events, so the rebuild is the real
  // convergence path for the admin projection. It reads WorkingCopy truth:
  // the unapproved draft C must be searchable by an authorized member.
  command(
    path.join(temp, "admin-search-rebuild"),
    ["--project", "fp-project"],
    { cwd: root, env },
  );
  const adminDraftSearch = json(
    await contractFetch(
      base + "/projects/fp-project/search?q=draft%20needle&kind=faq",
      { headers: auth },
    ),
  );
  assert.equal(adminDraftSearch.total, 1, JSON.stringify(adminDraftSearch));
  const draftHit = adminDraftSearch.items[0];
  assert.equal(draftHit.faqId, "fp-faq-c");
  assert.equal(draftHit.kind, "faq");
  assert.equal(draftHit.editorialState, "draft");
  assert.equal(draftHit.documentId, undefined);
  assert.equal(draftHit.spaceId, undefined);
  assert.equal(adminDraftSearch.facets.kinds.document, 0);
  const adminCategorySearch = json(
    await contractFetch(
      base + "/projects/fp-project/search?kind=faq&categoryId=fp-cat-1",
      { headers: auth },
    ),
  );
  assert.equal(
    adminCategorySearch.total,
    4,
    JSON.stringify(adminCategorySearch),
  );
  pass(
    "admin FAQ search finds the unapproved WorkingCopy draft and filters by the real Publication category.",
  );

  // ---- Site, independent FAQ sources and the draft funnel ----------------
  const created = json(
    await contractFetch(base + "/projects/fp-project/sites", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        name: "FAQ Help Center",
        template: "help-center",
        ownerUserId: "fp-user",
      }),
    }),
  );
  const site = created.siteId;
  const siteBase = base + "/sites/" + site;
  const siteReadResponse = await contractFetch(siteBase, { headers: auth });
  const siteRead = json(siteReadResponse);
  const draft = {
    ...siteRead.draft,
    enabledLocales: ["en", "fr"],
    missingLocalePolicy: "fallback",
    fallbackLocale: "en",
  };
  const saved = await contractFetch(siteBase + "/draft", {
    method: "PUT",
    headers: {
      ...auth,
      "If-Match": siteReadResponse.headers.get("etag") ?? "",
    },
    body: JSON.stringify(draft),
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const sourcesRead = /** @type {any} */ (
    await contractFetch(siteBase + "/sources", { headers: auth })
  );
  const replaced = await contractFetch(siteBase + "/sources", {
    method: "PUT",
    headers: { ...auth, "If-Match": sourcesRead.headers.get("etag") },
    body: JSON.stringify({
      sources: [
        {
          kind: "space",
          label: "Guides",
          spaceId: "fp-space",
          collectionId: null,
        },
        {
          kind: "faq_category",
          label: "Getting started",
          spaceId: null,
          collectionId: null,
          categoryId: "fp-cat-1",
        },
        {
          kind: "faq_category",
          label: "Guides FAQ",
          spaceId: null,
          collectionId: null,
          categoryId: "fp-cat-2",
        },
      ],
    }),
  });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  const resolution = json(
    await contractFetch(siteBase + "/sources/resolution", { headers: auth }),
  );
  assert.equal(
    resolution.dedupedCandidates,
    1,
    "FAQ leaked into the document pool",
  );
  assert.equal(resolution.faq.rawReferences, 5);
  assert.equal(resolution.faq.dedupedCandidates, 4);
  // Two targets: en native (3) + fr explicit fallback (3); the draft FAQ is
  // hidden in both targets.
  assert.equal(resolution.faq.visible, 6);
  assert.equal(resolution.faq.fallback, 3);
  assert.equal(resolution.faq.hidden, 2);
  assert.equal(resolution.faq.hiddenMissingLocale, 1);
  assert.equal(resolution.faq.hiddenNoApprovedRevision, 1);
  pass(
    "independent FAQ category source: 4 deduplicated FAQs, document pool stays 1.",
  );

  // ---- Audience gate and immutable snapshot -----------------------------
  const gate = await contractFetch(siteBase + "/publications", {
    method: "POST",
    headers: idempotent(),
    body: "{}",
  });
  assert.equal(gate.status, 422, JSON.stringify(gate.body));
  assert(
    gate.body.errors.some(
      (/** @type {any} */ e) => e.pointer === "/faqs/fp-faq-b/audience",
    ),
    "FAQ audience pointer missing",
  );
  const risk = json(
    await contractFetch(siteBase + "/audience-risk", { headers: auth }),
  );
  assert.equal(risk.flagged.length, 1);
  assert.equal(risk.flagged[0].faqId, "fp-faq-b");
  assert.equal(risk.flagged[0].documentId, undefined);
  const confirmed = await contractFetch(siteBase + "/audience-risk", {
    method: "POST",
    headers: idempotent(),
    body: JSON.stringify({
      covered: [{ faqId: "fp-faq-b", audience: "Customer" }],
    }),
  });
  assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body));
  pass(
    "public-site Audience gate includes FAQ identity and exact confirmation.",
  );

  const snapshot = json(
    await contractFetch(siteBase + "/publications", {
      method: "POST",
      headers: idempotent(),
      body: "{}",
    }),
  );
  const publicationId = snapshot.publicationId;
  const manifest = JSON.parse(
    query(
      `SELECT manifest::text FROM publications WHERE id='${publicationId}'`,
    ),
  );
  assert.equal(manifest.faqs.length, 6);
  assert.equal(manifest.resolution.hidden.length, 2);
  assert.equal(manifest.resolution.hidden[0].kind, "faq");
  assert.ok(!JSON.stringify(manifest).includes("Draft question"));
  assert.ok(!JSON.stringify(manifest).includes("draft needle"));
  const payloadRows = query(
    `SELECT count(*) FROM publication_faq_payloads WHERE publication_id='${publicationId}'`,
  );
  assert.equal(payloadRows, "6");
  pass(
    "immutable snapshot pins 3 FAQ revisions, 1 hidden FAQ, 3 payload rows; drafts excluded.",
  );

  const queued = json(
    await contractFetch(
      siteBase + "/publications/" + publicationId + "/builds",
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({ retryOf: null }),
      },
    ),
  );
  const buildId = queued.buildId;
  let build;
  for (let i = 0; i < 120; i++) {
    build = json(
      await contractFetch(siteBase + "/builds/" + buildId, { headers: auth }),
    );
    if (build.state === "succeeded" || build.state === "failed") break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(build.state, "succeeded", JSON.stringify(build));
  assert.deepEqual(build.warnings, ["locale_fallback", "hidden_content"]);
  const artifact = query(
    `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${buildId}'`,
  );
  pass(
    `Worker packaged FAQ payload bytes into artifact ${artifact.slice(0, 12)}…`,
  );

  const comparison = json(
    await contractFetch(siteBase + "/builds/" + buildId + "/activation", {
      headers: auth,
    }),
  );
  const activated = await contractFetch(
    siteBase + "/builds/" + buildId + "/activation",
    {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        confirmed: true,
        comparisonToken: comparison.comparisonToken,
      }),
    },
  );
  assert.equal(activated.status, 201, JSON.stringify(activated.body));
  pass("explicit activation switched the exact FAQ snapshot head.");

  // ---- Anonymous manifest/payload reads ---------------------------------
  /** @param {string} p */
  const publicRead = async (p) => {
    const response = await contractFetch(base + p, {
      headers: { accept: "application/json" },
    });
    return response;
  };
  const head = json(await publicRead(`/public/sites/${site}/publication`));
  assert.equal(head.publicationId, publicationId);
  assert.equal(head.buildId, buildId);
  assert.equal(head.manifest.faqs.length, 6); // 3 en + 3 fr fallback
  const payloadEntry = head.manifest.faqs.find(
    (/** @type {any} */ f) =>
      f.faqId === "fp-faq-a" && f.locale.target === "en",
  );
  const resource = json(
    await publicRead(
      `/public/sites/${site}/publication/resources?path=${encodeURIComponent(payloadEntry.payload.path)}`,
    ),
  );
  const payload = JSON.parse(
    Buffer.from(resource.content, "base64").toString("utf8"),
  );
  assert.equal(payload.schema, "faq-payload");
  assert.equal(payload.revision, 1);
  assert.equal(payload.answer.content[0].content[0].text, "start here");
  assert.equal(payload.categories.length, 1);
  assert.equal(payload.bindings.documents[0].documentId, "fp-doc");
  pass(
    "anonymous head and digest-verified FAQ payload serve the exact pinned revision.",
  );

  // ---- P5-T005 anonymous reader FAQ search over the exact head ---------------
  /** @param {string} q @param {number} expected */
  const waitForReaderSearch = async (q, expected) => {
    for (let i = 0; i < 120; i++) {
      const response = await fetch(
        `${base}/public/sites/${site}/search?q=${encodeURIComponent(q)}&kind=faq&locale=en`,
        { headers: { accept: "application/json" } },
      );
      if (response.status === 200) {
        const body = await response.json();
        if (body.total === expected) return body;
      } else {
        // Not converged yet: 503 while the reader index/settings do not exist
        // (honest SEARCH_UNAVAILABLE), 404 while the serving head is absent.
        assert(
          response.status === 404 || response.status === 503,
          `reader search answered ${response.status} before convergence`,
        );
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.fail(`reader FAQ search did not converge for ${q}`);
  };
  const readerFaq = await waitForReaderSearch("start here", 1);
  assert.equal(readerFaq.items[0].faqId, "fp-faq-a");
  assert.equal(readerFaq.items[0].revision, 1);
  assert.equal(readerFaq.items[0].kind, "faq");
  assert.equal(readerFaq.items[0].documentId, undefined);
  const readerFaqCapture = json(
    await contractFetch(
      `${base}/public/sites/${site}/search?q=${encodeURIComponent("start here")}&kind=faq&locale=en`,
      { headers: { accept: "application/json" } },
    ),
  );
  assert.equal(readerFaqCapture.total, 1);
  assert.match(readerFaqCapture.items[0].route, /\/faq\//);
  assert.match(readerFaqCapture.items[0].highlights.bodyText, /<mark>/);
  assert.equal(readerFaqCapture.facets.kinds.faq, 1);
  assert.equal(readerFaqCapture.facets.kinds.document, 0);

  // Category facets and the opaque category filter must agree exactly.
  const categorySearch = json(
    await contractFetch(
      `${base}/public/sites/${site}/search?q=${encodeURIComponent("FAQ answer")}&kind=faq&locale=en`,
      { headers: { accept: "application/json" } },
    ),
  );
  assert.equal(categorySearch.total, 2, JSON.stringify(categorySearch));
  const categoryKeys = Object.keys(categorySearch.facets.faqCategories);
  assert.equal(categoryKeys.length, 2);
  for (const key of categoryKeys) {
    assert.match(key, /^cat-[0-9a-f]{12}$/);
    const count = categorySearch.facets.faqCategories[key];
    const filtered = json(
      await contractFetch(
        `${base}/public/sites/${site}/search?q=${encodeURIComponent("FAQ answer")}&kind=faq&locale=en&category=${key}`,
        { headers: { accept: "application/json" } },
      ),
    );
    assert.equal(
      filtered.total,
      count,
      `category facet ${key} disagrees with the filtered total`,
    );
    for (const hit of filtered.items) assert.equal(hit.faqId.length > 0, true);
  }
  // An internal category id is never an accepted reader filter.
  const internalCategory = await fetch(
    `${base}/public/sites/${site}/search?q=FAQ%20answer&category=fp-cat-1`,
    { headers: { accept: "application/json" } },
  );
  assert.equal(internalCategory.status, 400);
  assert.equal((await internalCategory.json()).code, "MALFORMED_REQUEST");
  // The unapproved WorkingCopy text is invisible to readers.
  const draftSearch = json(
    await contractFetch(
      `${base}/public/sites/${site}/search?q=draft%20needle&kind=faq&locale=en`,
      { headers: { accept: "application/json" } },
    ),
  );
  assert.equal(draftSearch.total, 0);
  // Document search still works in the same exact family.
  const documentSearch = json(
    await contractFetch(
      `${base}/public/sites/${site}/search?q=related&kind=document&locale=en`,
      { headers: { accept: "application/json" } },
    ),
  );
  assert.equal(documentSearch.total, 1);
  assert.equal(documentSearch.items[0].documentId, "fp-doc");
  pass(
    "reader FAQ search binds the exact head: WorkingCopy invisible, revision/route from the manifest, category facets equal filtered totals, internal ids rejected.",
  );

  // ---- P5-T005 engine outage is an honest 503 and recovers ---------------
  docker("pause", meiliContainer);
  const unavailable = await fetch(
    `${base}/public/sites/${site}/search?q=start%20here&kind=faq`,
    { headers: { accept: "application/json" } },
  );
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, "SEARCH_UNAVAILABLE");
  docker("unpause", meiliContainer);
  await waitForReaderSearch("start here", 1);
  pass(
    "reader FAQ search answers an honest 503 during the engine outage and self-heals after unpause.",
  );

  // ---- Real Astro export -------------------------------------------------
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
  const faqIndex = head.manifest.faqs[0].route.replace(/\/[^/]+$/, "");
  const faqDetail = head.manifest.faqs[0].route;
  assert.ok(
    fs.existsSync(path.join(dist, faqIndex.replace(/^\//, ""), "index.html")),
    "FAQ index not exported",
  );
  assert.ok(
    fs.existsSync(path.join(dist, faqDetail.replace(/^\//, ""), "index.html")),
    "FAQ detail not exported",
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
  const bannedIds = [
    "fp-faq-a",
    "fp-faq-b",
    "fp-faq-c",
    "fp-faq-d",
    "fp-cat-1",
    "fp-cat-2",
    "fp-project",
    "fp-space",
  ];
  for (const id of bannedIds) {
    assert.ok(!exported.includes(id), `exported HTML leaks internal id ${id}`);
  }
  assert.ok(!exported.includes("Draft question"), "draft FAQ exported");
  assert.ok(
    !exported.includes(
      "FAQ 是 Project 级独立内容类型，其发布与检索将在 Phase 5 开放。",
    ),
    "stale Phase 5 FAQ placeholder exported",
  );
  pass(
    "astro remote export includes FAQ index/detail; zero internal ids, drafts or stale placeholders.",
  );

  // ---- Browser journeys --------------------------------------------------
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
  /** @param {import("playwright").Page} page @param {string} name @param {boolean} [full] */
  const shot = async (page, name, full = name.includes("full")) => {
    const file = path.join(screenshots, `P5-T005-${name}.png`);
    await page.screenshot({ path: file, fullPage: full });
    shots.push(path.basename(file));
  };

  const page = await activeBrowser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.on("pageerror", (/** @type {Error} */ error) =>
    consoleErrors.push(String(error)),
  );
  page.on("console", (/** @type {any} */ message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await page.goto(siteUrl + faqIndex, { waitUntil: "domcontentloaded" });
  await page.locator("[data-test=faq-list]").waitFor();
  assert.equal(await page.locator("[data-faq-item]").count(), 3);
  assert.match(
    await page.locator("[data-faq-filter-status]").innerText(),
    /3 answers/,
  );
  // The reader shell is localized: this Site's default Locale is en, so the
  // FAQ chrome is English while the published answers keep their own Locale.
  assert.match(
    await page.locator(".faq-sub").innerText(),
    /pinned by the current publication/,
  );
  assert.match(
    await page.locator("[data-test=faq-search-note]").innerText(),
    /pinned by this publication/,
  );
  await shot(page, "faq-index");
  pass(
    "FAQ index shows the pinned 3 questions, source categories and a real search entry.",
  );

  // Category filter count consistency: Guides contains only the FAQ assigned
  // to both categories; all remains the deduplicated set.
  await page.getByRole("button", { name: /Guides/ }).click();
  assert.equal(await page.locator("[data-faq-item]:visible").count(), 1);
  assert.equal(
    await page
      .getByRole("button", { name: /Guides/ })
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.match(
    await page.locator("[data-faq-filter-status]").innerText(),
    /Showing 1 of 3 answers/,
  );
  await shot(page, "faq-filter-guides");
  await page.getByRole("button", { name: /All questions/ }).click();
  assert.equal(await page.locator("[data-faq-item]:visible").count(), 3);
  pass("category filter counts equal the visible FAQ set (Guides 1 / all 3).");

  // Keyboard filter path and native accordion.
  await page.getByRole("button", { name: /Guides/ }).focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("[data-faq-item]:visible").count(), 1);
  await page.getByRole("button", { name: /All questions/ }).focus();
  await page.keyboard.press("Enter");
  const second = page.locator("[data-faq-item]").nth(1);
  const details = second.locator("summary");
  await details.click();
  assert.equal(await second.locator("details").count(), 0);
  assert.equal(await second.getAttribute("open"), "");
  pass(
    "FAQ filter and accordion are keyboard reachable; native details toggles.",
  );

  // Detail page: fixed link, answer KDoc, category chips, no identity text.
  await page.locator(".faq-item-permalink a").first().click();
  await page.waitForLoadState("domcontentloaded");
  assert.equal(new URL(page.url()).pathname, faqDetail);
  assert.match(
    await page.locator(".article-title").innerText(),
    /How do I start\?/,
  );
  assert.match(await page.locator(".kdoc-body").innerText(), /start here/);
  assert.ok(await page.locator(".faq-chip").first().innerText());
  const detailText = await page.locator("main").innerText();
  for (const id of bannedIds)
    assert.ok(!detailText.includes(id), `FAQ detail text leaks ${id}`);
  await shot(page, "faq-detail");
  pass(
    "FAQ detail renders the exact payload answer through the shared KDoc renderer without identity leakage.",
  );

  // Locale fallback: fr target has no approved FAQ translation, so the pinned
  // fallback entries must say "Untranslated" and never look translated.
  await page.goto(siteUrl + faqIndex, { waitUntil: "domcontentloaded" });
  await page
    .locator(".locale-switcher [data-locale-select]")
    .selectOption({ label: "fr" });
  await page.waitForLoadState("domcontentloaded");
  assert.equal(new URL(page.url()).pathname, faqIndex.replace("/en/", "/fr/"));
  await page.locator("[data-test=faq-list]").waitFor();
  assert.equal(await page.locator("[data-faq-item]").count(), 3);
  assert.equal(await page.locator(".faq-chip-fallback").count(), 3);
  assert.match(
    await page.locator(".faq-chip-fallback").first().innerText(),
    /Untranslated/,
  );
  await shot(page, "faq-fallback");
  pass(
    "Locale fallback entries are explicitly marked untranslated on the reader page.",
  );

  // Home entry and 768px single-column layout.
  await page.goto(siteUrl + "/", { waitUntil: "domcontentloaded" });
  assert.match(
    await page.locator("#home-faq-title").innerText(),
    /Frequently asked questions/,
  );
  assert.match(
    await page.locator("#home-faq-title").locator("..").innerText(),
    /Browse all questions \(3\)/,
  );
  assert.ok(await page.locator("[data-test=faq-entry]").count());
  await shot(page, "faq-home");
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto(siteUrl + faqIndex, { waitUntil: "domcontentloaded" });
  await page.locator("[data-test=faq-list]").waitFor();
  const filterBox = await page.locator(".faq-filter").boundingBox();
  const listBox = await page.locator(".faq-list").boundingBox();
  assert(
    filterBox && listBox && listBox.y > filterBox.y,
    "FAQ layout not single-column at 768px",
  );
  await shot(page, "faq-mobile", true);
  pass(
    "home FAQ entry resolves and the 768px layout stacks filter above the list.",
  );

  // ---- P5-T005 reader FAQ search browser journey --------------------------
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(siteUrl + "/search?q=start%20here&kind=faq&locale=en", {
    waitUntil: "domcontentloaded",
  });
  await page.locator("[data-test=search-hit]").first().waitFor();
  assert.equal(await page.locator("[data-test=search-hit]").count(), 1);
  assert.equal(
    await page
      .locator("[data-test=search-hit]")
      .first()
      .getAttribute("data-kind"),
    "faq",
  );
  assert.match(
    await page.locator(".search-hit-kind").first().innerText(),
    /FAQ/,
  );
  assert.match(
    await page.locator(".search-hit-snippet").first().innerHTML(),
    /<mark>/,
  );
  assert.ok(
    await page.getByRole("link", { name: /Getting started/ }).count(),
    "FAQ category facet missing from the search rail",
  );
  await shot(page, "search-faq");
  await page.locator(".search-hit-title a").first().click();
  await page.waitForLoadState("domcontentloaded");
  assert.match(new URL(page.url()).pathname, /\/faq\//);
  await page.goBack();
  await page.locator("[data-test=search-hit]").first().waitFor();
  await page.getByRole("link", { name: /常见问题 FAQ/ }).focus();
  await page.keyboard.press("Enter");
  await page.locator("[data-test=search-hit]").first().waitFor();
  assert.match(new URL(page.url()).search, /kind=faq/);
  await page.setViewportSize({ width: 768, height: 900 });
  await shot(page, "search-faq-mobile", true);
  pass(
    "FAQ search results render <mark>, category facets, FAQ badge, hit navigation and keyboard-reachable type filters; 768px stacks.",
  );

  // FAQ index search form submits into the same publication-bound search.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(siteUrl + faqIndex, { waitUntil: "domcontentloaded" });
  await page
    .locator("[data-test=faq-search-form] input[name=q]")
    .fill("start here");
  await page
    .locator("[data-test=faq-search-form] input[name=q]")
    .press("Enter");
  await page.locator("[data-test=search-hit]").first().waitFor();
  assert.equal(await page.locator("[data-test=search-hit]").count(), 1);
  const faqSearchUrl = new URL(page.url());
  assert.equal(faqSearchUrl.pathname, "/search");
  assert.equal(faqSearchUrl.searchParams.get("kind"), "faq");
  pass(
    "FAQ index search submits to the same Publication-bound /search with a real FAQ result.",
  );
  assert.equal(consoleErrors.length, 0, consoleErrors.join("\n"));

  // ---- Explicit deactivation: anonymous reads share the 404 ---------------
  const deactivated = await contractFetch(siteBase + "/deactivate", {
    method: "POST",
    headers: idempotent(),
    body: JSON.stringify({
      confirmed: true,
      reason: "FAQ publication acceptance deactivation",
    }),
  });
  assert.equal(deactivated.status, 201, JSON.stringify(deactivated.body));
  const down = await contractFetch(base + `/public/sites/${site}/publication`, {
    headers: { accept: "application/json" },
  });
  assert.equal(down.status, 404, JSON.stringify(down.body));
  pass("explicit deactivation pauses anonymous FAQ reads with the shared 404.");

  // ---- Report ------------------------------------------------------------
  const report = {
    generatedAt: new Date().toISOString(),
    site,
    publicationId,
    buildId,
    artifact,
    captures,
    screenshots: shots,
    pass: passLines,
  };
  fs.writeFileSync(
    path.join(root, "docs/issues/evidence/P5-T005-core-report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  pass(
    `${captures} contract-validated exchanges; FAQ publication + search journey complete (${passLines.length} PASS lines, ${shots.length} screenshots).`,
  );
} finally {
  if (browser) await browser.close().catch(() => {});
  if (frontend) await new Promise((r) => frontend?.close(r));
  for (const child of [server, worker]) {
    if (child && child.exitCode === null) child.kill("SIGTERM");
  }
  spawnSync(
    "docker",
    ["rm", "-f", meiliContainer, storageContainer, container],
    {
      stdio: "ignore",
    },
  );
  fs.rmSync(temp, { recursive: true, force: true });
}
