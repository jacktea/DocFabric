import { test } from "node:test";
import assert from "node:assert/strict";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import {
  EditorError,
  HttpEditorService,
  type DocumentHealth,
} from "../services/editorService.ts";

async function loaded(scenario = "") {
  const service = new FixtureEditorService(scenario);
  await service.load("doc-1", "zh-CN");
  return service;
}

test("Health fixture: current working copy and approved revision are healthy", async () => {
  const service = await loaded();
  const health = await service.getHealth("doc-1");
  assert.equal(health.documentId, "doc-1");
  assert.equal(health.contexts[0].kind, "working_copy");
  assert.equal(health.contexts[0].revision, null);
  assert.equal(health.contexts[0].issues.length, 0);
  assert.equal(health.contexts[1].kind, "revision");
  assert.equal(health.contexts[1].issues.length, 0);
  assert.equal(health.summary.broken, 0);
  assert.equal(health.summary.unverified, 0);
});

test("Health fixture: broken scenario locates broken and unverified references", async () => {
  const service = await loaded("health-broken");
  const health = await service.getHealth("doc-1");
  assert.equal(health.summary.broken, 3);
  assert.equal(health.summary.unverified, 1);
  const reasons = health.contexts[0].issues.map((issue) => issue.reason);
  assert.deepEqual(reasons.sort(), [
    "asset_missing",
    "external_not_checked",
    "target_unavailable",
  ]);
  const external = health.contexts[0].issues.find(
    (issue) => issue.reason === "external_not_checked",
  );
  assert.equal(external?.status, "unverified");
  const broken = health.contexts[0].issues.find(
    (issue) => issue.reason === "target_unavailable",
  );
  assert.equal(broken?.status, "broken");
  assert.equal(broken?.blockId, "editor-description");
});

test("Health fixture: failure is explicit and never fabricates a report", async () => {
  const service = await loaded("health-error");
  await assert.rejects(
    () => service.getHealth("doc-1"),
    (error: unknown) => error instanceof EditorError && error.status === 503,
  );
  await assert.rejects(
    () => service.getHealth("doc-1"),
    (error: unknown) => error instanceof EditorError && error.status === 503,
  );
});

test("HttpEditorService: health reads the exact document subresource", async () => {
  const requests: string[] = [];
  const value: DocumentHealth = {
    documentId: "doc-1",
    evaluatedOn: "2026-11-15",
    contexts: [
      {
        kind: "working_copy",
        locale: "en",
        revision: null,
        issues: [],
        issuesTruncated: false,
        summary: { references: 1, broken: 0, unverified: 0 },
      },
    ],
    summary: { references: 1, broken: 0, unverified: 0 },
  };
  const transport: typeof fetch = async (input) => {
    requests.push(String(input));
    return new Response(JSON.stringify(value));
  };
  const api = new HttpEditorService(
    "https://core.invalid",
    "test-token",
    transport,
  );
  const health = await api.getHealth("doc-1");
  assert.equal(health.documentId, "doc-1");
  assert.equal(requests[0], "https://core.invalid/documents/doc-1/health");
});
