import test from "node:test";
import assert from "node:assert/strict";
import { HttpSiteService } from "../services/siteService.ts";

test("HttpSiteService.downloadBuildContent handles binary ZIP streams, JSON fallback, and problem errors", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; accept: string | null }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({ url, accept: headers.get("Accept") });

    if (url.includes("/builds/bld_stream/content")) {
      return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
        status: 200,
        headers: { "Content-Type": "application/zip" },
      });
    }
    if (url.includes("/builds/bld_json/content")) {
      return new Response(
        JSON.stringify({
          buildId: "bld_json",
          sha256: "abc",
          byteSize: 4,
          mediaType: "application/zip",
          contentBase64: Buffer.from("PK\x03\x04").toString("base64"),
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    return new Response(
      JSON.stringify({
        type: "urn:docfabric:problem:build-not-ready",
        title: "Build is not ready",
        status: 409,
        code: "BUILD_NOT_READY",
        traceId: "tr-bld-1",
      }),
      {
        status: 409,
        headers: { "Content-Type": "application/problem+json" },
      },
    );
  }) as typeof fetch;

  try {
    const client = new HttpSiteService("/api/v1");

    const streamBlob = await client.downloadBuildContent(
      "site_1",
      "bld_stream",
    );
    assert.equal(streamBlob.type, "application/zip");
    assert.deepEqual(
      Buffer.from(await streamBlob.arrayBuffer()),
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    );

    const jsonBlob = await client.downloadBuildContent("site_1", "bld_json");
    assert.equal(jsonBlob.type, "application/zip");
    assert.deepEqual(
      Buffer.from(await jsonBlob.arrayBuffer()),
      Buffer.from("PK\x03\x04"),
    );

    await assert.rejects(
      () => client.downloadBuildContent("site_1", "bld_pending"),
      (err: Error & { status?: number; code?: string }) =>
        err.status === 409 && err.code === "BUILD_NOT_READY",
    );

    assert.equal(
      requests[0]?.url,
      "/api/v1/sites/site_1/builds/bld_stream/content?download=1",
    );
    assert.match(requests[0]?.accept ?? "", /application\/zip/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
