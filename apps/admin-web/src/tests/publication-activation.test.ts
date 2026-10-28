import test from "node:test";
import assert from "node:assert/strict";
import { HttpSiteService } from "../services/siteService.ts";
test("queue-time intent and exact activation confirmation survive transport without implicit opt-in", async () => {
  const before = globalThis.fetch,
    calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return new Response("{}", { status: 200 });
  };
  try {
    const client = new HttpSiteService("/api/v1");
    await client.createBuild("site-a", "pub-a", "legacy-key-00001", null);
    await client.createActivationBuild(
      "site-a",
      "pub-a",
      "opt-in-key-00001",
      null,
      true,
    );
    await client.activate(
      "site-a",
      "build-a",
      "precise-base",
      "activate-key-00001",
    );
    await client.themeResolution("site-a");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { retryOf: null });
    assert.equal(
      calls[1].url,
      "/api/v1/sites/site-a/publications/pub-a/builds-with-activation",
    );
    assert.deepEqual(JSON.parse(String(calls[1].init.body)), {
      retryOf: null,
      autoActivate: true,
    });
    assert.equal(
      (calls[1].init.headers as Record<string, string>)["Idempotency-Key"],
      "opt-in-key-00001",
    );
    assert.deepEqual(JSON.parse(String(calls[2].init.body)), {
      comparisonToken: "precise-base",
      confirmed: true,
    });
    assert.equal(calls[3].url, "/api/v1/sites/site-a/theme/resolution-v2");
  } finally {
    globalThis.fetch = before;
  }
});
test("stale activation is actionable and retains the server rejection code", async () => {
  const before = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ code: "ACTIVATION_CONFLICT" }), {
      status: 409,
    });
  try {
    await assert.rejects(
      () =>
        new HttpSiteService("/api/v1").activate(
          "site-a",
          "build-a",
          "old-base",
          "same-key-0000001",
        ),
      (e: unknown) =>
        e instanceof Error &&
        e.message.includes("重新比较") &&
        (e as Error & { code: string }).code === "ACTIVATION_CONFLICT",
    );
  } finally {
    globalThis.fetch = before;
  }
});

test("frozen comparison detects same-count content changes and ignores object key order", async () => {
  const { activationChanges } = await import(
    "../components/sites/siteActivation.ts"
  );
  const { readFileSync } = await import("node:fs");
  const matrix = JSON.parse(
    readFileSync(
      new URL("../../../../api/fixtures/cases.json", import.meta.url),
      "utf8",
    ),
  );
  const detail = matrix.entries.find(
    (e: { operationId: string; direction: string; expect: string }) =>
      e.operationId === "getSitePublication" &&
      e.direction === "response" &&
      e.expect === "valid",
  ).input.body;
  const changed = structuredClone(detail);
  changed.manifest.documents = [{ documentId: "one", revision: 1 }];
  const sameCount = structuredClone(changed);
  sameCount.manifest.documents = [{ documentId: "one", revision: 2 }];
  assert(activationChanges(changed, sameCount).includes("文档固定修订与正文"));
  const reordered = structuredClone(changed);
  reordered.effectiveTheme = Object.fromEntries(
    Object.entries(changed.effectiveTheme).reverse(),
  );
  assert.deepEqual(activationChanges(changed, reordered), []);
});
