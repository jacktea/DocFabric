import test from "node:test";
import assert from "node:assert/strict";
import { rollbackDocumentChanges } from "../components/sites/siteRollback.ts";
import {
  HttpSiteService,
  type PublicationSnapshotDetail,
} from "../services/siteService.ts";

test("rollback compares document identity plus target locale and does not hide equal-count revision changes", () => {
  const doc = (id: string, locale: string, revision: number) => ({
    documentId: id,
    title: id,
    revision,
    route: `/${locale}/${id}`,
    audience: "Public",
    locale: { target: locale, actual: locale, fallback: false },
  });
  const snapshot = (documents: unknown[]) =>
    ({ manifest: { documents } }) as unknown as PublicationSnapshotDetail;
  const original = snapshot([
      doc("a", "en", 2),
      doc("a", "zh", 2),
      doc("b", "en", 1),
    ]),
    target = snapshot([
      doc("a", "en", 1),
      doc("a", "zh", 2),
      doc("c", "en", 1),
    ]);
  const before = structuredClone(original),
    changes = rollbackDocumentChanges(original, target);
  assert.equal(changes.length, 3);
  assert(changes.some((x) => x.includes("修订 2 → 1")));
  assert(changes.some((x) => x.startsWith("移除：b")));
  assert(changes.some((x) => x.startsWith("恢复：c")));
  assert(!changes.some((x) => x.includes("（zh）")));
  assert.deepEqual(original, before);
});
test("history is separate from snapshot queues; rollback transports explicit secondary acknowledgment and the selected target", async () => {
  const old = globalThis.fetch,
    calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return new Response("{}", { status: 200 });
  };
  try {
    const client = new HttpSiteService("/api/v1");
    await client.history("site-a", "cursor-1");
    await client.rollbackComparison("site-a", "build-old");
    await client.rollback(
      "site-a",
      "build-old",
      "head-token",
      true,
      "维护回滚",
      "replay-key-00001",
    );
    assert.equal(calls[0].url, "/api/v1/sites/site-a/history?cursor=cursor-1");
    assert.equal(
      calls[1].url,
      "/api/v1/sites/site-a/builds/build-old/rollback",
    );
    assert.equal(calls[2].url, calls[1].url);
    assert.deepEqual(JSON.parse(String(calls[2].init.body)), {
      comparisonToken: "head-token",
      confirmed: true,
      policyConfirmed: true,
      reason: "维护回滚",
    });
    assert.equal(
      (calls[2].init.headers as Record<string, string>)["Idempotency-Key"],
      "replay-key-00001",
    );
  } finally {
    globalThis.fetch = old;
  }
});
