import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HttpSiteService } from "../services/siteService.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("HttpSiteService publication/build/rollback delete handles 204 and 409 problem codes", async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    if (String(input).includes("in-use")) {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:publication-in-use",
          title: "Publication or build is currently active",
          status: 409,
          code: "PUBLICATION_IN_USE",
          traceId: "tr-1",
        }),
        {
          status: 409,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }
    if (String(input).includes("in-progress")) {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:publication-build-in-progress",
          title: "Publication build is in progress",
          status: 409,
          code: "PUBLICATION_BUILD_IN_PROGRESS",
          traceId: "tr-2",
        }),
        {
          status: 409,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    const client = new HttpSiteService("/api/v1");
    await client.deletePublication("site_1", "pub_1");
    await client.deleteBuild("site_1", "bld_1");
    await client.deleteRollback("site_1", "rb_1");
    assert.deepEqual(calls, [
      { url: "/api/v1/sites/site_1/publications/pub_1", method: "DELETE" },
      { url: "/api/v1/sites/site_1/builds/bld_1", method: "DELETE" },
      { url: "/api/v1/sites/site_1/rollbacks/rb_1", method: "DELETE" },
    ]);

    await assert.rejects(
      () => client.deletePublication("site_1", "in-use"),
      (err: Error & { status?: number; code?: string }) =>
        err.status === 409 &&
        err.code === "PUBLICATION_IN_USE" &&
        err.message.includes("无法删除"),
    );
    await assert.rejects(
      () => client.deleteBuild("site_1", "in-progress"),
      (err: Error & { status?: number; code?: string }) =>
        err.status === 409 &&
        err.code === "PUBLICATION_BUILD_IN_PROGRESS" &&
        err.message.includes("处理中"),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Publish page hides redundant snapshot/build IDs and main entrypoint URL line, keeps scrollable snapshot list, and exposes delete flows", () => {
  const pubTab = readAdminSrc("components/sites/SitePublicationTab.tsx");
  assert.match(pubTab, /hideUrlLine/);
  assert.match(pubTab, /max-h-\[32rem\]\s+overflow-y-auto/);
  assert.match(pubTab, /client\.deletePublication\(/);
  assert.doesNotMatch(pubTab, /<CopyableId\b/);

  const buildPanel = readAdminSrc("components/sites/PublicationBuildPanel.tsx");
  assert.match(buildPanel, /client\.deleteBuild\(/);
  assert.doesNotMatch(buildPanel, /label="构建 ID"/);
  assert.doesNotMatch(buildPanel, /label="重试来源构建 ID"/);
  assert.match(buildPanel, /label="制品 SHA-256"/);

  const activationPanel = readAdminSrc(
    "components/sites/PublicationActivationPanel.tsx",
  );
  assert.doesNotMatch(activationPanel, /<CopyableId\b/);

  const historyPanel = readAdminSrc(
    "components/sites/PublicationHistoryPanel.tsx",
  );
  assert.match(historyPanel, /client\.deleteBuild\(/);
  assert.match(historyPanel, /client\.deleteRollback\(/);
  assert.doesNotMatch(historyPanel, /label="快照 ID"/);
  assert.doesNotMatch(historyPanel, /label="构建 ID"/);
  assert.doesNotMatch(historyPanel, /label="发起人 ID"/);
  assert.match(historyPanel, /制品 SHA-256/);
});
