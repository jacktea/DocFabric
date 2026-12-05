import assert from "node:assert/strict";
import http from "node:http";
import { existsSync } from "node:fs";
import { test } from "node:test";
import {
  attachPageDiagnostics,
  buildTableDigestSql,
  createResourceTracker,
  freePort,
  readComposeDigests,
} from "./acceptance-harness.mjs";

test("readComposeDigests extracts pinned PG and Meilisearch digests from deploy/compose.yaml", () => {
  const digests = readComposeDigests();
  assert.match(digests.postgresImage, /^postgres@sha256:[0-9a-f]{64}$/);
  assert.match(
    digests.meilisearchImage,
    /^getmeili\/meilisearch@sha256:[0-9a-f]{64}$/,
  );
});

test("buildTableDigestSql validates identifiers and emits md5(row_to_json) digest query", () => {
  const sql = buildTableDigestSql("document_revisions");
  assert.match(sql, /md5\(row_to_json\(t\)::text\)/);
  assert.match(sql, /public\.document_revisions/);
  assert.throws(() => buildTableDigestSql("bad; DROP TABLE users"), /invalid/);
});

test("createResourceTracker forcibly closes keep-alive HTTP servers and temp dirs on dispose", async () => {
  const tracker = createResourceTracker();
  const dir = tracker.makeTempDir("docfabric-harness-test-");
  assert.equal(existsSync(dir), true);

  const server = tracker.trackServer(
    http.createServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    }),
  );
  const port = await freePort();
  await new Promise((resolveListen) =>
    server.listen(port, "127.0.0.1", () => resolveListen(undefined)),
  );
  // Keep an open keep-alive request so naive server.close() would hang.
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);

  await tracker.dispose();
  assert.equal(existsSync(dir), false);
});

test("attachPageDiagnostics records unexpected errors and filters scene-scoped expected absences", () => {
  /** @type {Record<string, ((arg: any) => void)[]>} */
  const handlers = {};
  const fakePage = {
    /** @param {string} event @param {(arg: any) => void} fn */
    on(event, fn) {
      handlers[event] ??= [];
      handlers[event].push(fn);
    },
  };
  let scene = "S1";
  /** @type {any[]} */
  const recorded = [];
  const diag = attachPageDiagnostics(fakePage, {
    sceneName: () => scene,
    expectedAbsences: [
      { status: 404, pattern: /\/snippets\/.+\/draft/, scene: "S1" },
    ],
    onError: (entry) => recorded.push(entry),
  });

  // Expected 404 in S1 is captured in expectedHits, not errors.
  for (const fn of handlers.console ?? []) {
    fn({
      type: () => "error",
      text: () =>
        "Failed to load resource: the server responded with a status of 404 ()",
      location: () => ({ url: "http://127.0.0.1/api/v1/snippets/s1/draft" }),
    });
  }
  assert.equal(diag.errors.length, 0);
  assert.equal(diag.expectedHits.length, 1);

  // Same 404 outside S1 is treated as an error.
  scene = "S2";
  for (const fn of handlers.console ?? []) {
    fn({
      type: () => "error",
      text: () =>
        "Failed to load resource: the server responded with a status of 404 ()",
      location: () => ({ url: "http://127.0.0.1/api/v1/snippets/s1/draft" }),
    });
  }
  assert.equal(diag.errors.length, 1);
  assert.equal(recorded.length, 1);
});
