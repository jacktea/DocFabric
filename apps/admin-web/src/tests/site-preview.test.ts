import test from "node:test";
import assert from "node:assert/strict";
import { HttpSiteService } from "../services/siteService.ts";
import {
  previewResourceDataUrl,
  previewSafeHref,
} from "../components/sites/sitePreview.ts";

test("preview resources keep image media types and stay inert for SVG", () => {
  for (const mediaType of [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/svg+xml",
    "image/avif",
  ])
    assert.equal(
      previewResourceDataUrl(mediaType, "Ynl0ZXM="),
      `data:${mediaType};base64,Ynl0ZXM=`,
    );
  for (const mediaType of [
    "application/pdf",
    "application/octet-stream",
    "text/html",
    "image/svg+xml; charset=utf-8",
  ])
    assert.equal(
      previewResourceDataUrl(mediaType, "Ynl0ZXM="),
      "data:application/octet-stream;base64,Ynl0ZXM=",
      `${mediaType} is not an inline preview image`,
    );
});

test("preview adapters reject executable links and never interpolate credentials", () => {
  for (const href of [
    "javascript:alert(1)",
    "data:text/html,script",
    "//untrusted/path",
    " file:///etc/passwd",
    "java\nscript:bad",
  ])
    assert.equal(previewSafeHref(href), undefined);
  for (const href of [
    "https://example.com/a?q=b",
    "http://localhost/a",
    "mailto:help@example.com",
  ])
    assert.equal(previewSafeHref(href), href);
});
test("preview commands preserve exact identities and server expiry refusal", async () => {
  const before = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return calls.length === 3
      ? new Response(JSON.stringify({ code: "PREVIEW_STALE" }), {
          status: 409,
          headers: { "content-type": "application/problem+json" },
        })
      : new Response("{}", { status: 200 });
  };
  try {
    const client = new HttpSiteService("/api/v1", () => ({
      Authorization: "Bearer test-token",
    }));
    await client.createPreview("site-a", "preview-key-123456");
    await client.preview("site-a", "preview-old");
    await assert.rejects(
      client.previewBuild("site-a", "preview-old", "build-preview-123"),
      (e) => (e as Error & { code?: string }).code === "PREVIEW_STALE",
    );
    await client.previewAsset("site-a", "preview-old", "asset-1");
    assert.equal(calls[0].url, "/api/v1/sites/site-a/previews");
    assert.equal(calls[0].init.body, "{}");
    assert.equal(
      calls[2].url,
      "/api/v1/sites/site-a/previews/preview-old/builds",
    );
    assert.equal(
      calls[3].url,
      "/api/v1/sites/site-a/previews/preview-old/assets/asset-1/content",
    );
    for (const c of calls) {
      assert.equal(c.init.cache, "no-store");
      assert.equal(
        new Headers(c.init.headers).get("Authorization"),
        "Bearer test-token",
      );
      assert(!c.url.includes("test-token"));
    }
  } finally {
    globalThis.fetch = before;
  }
});
