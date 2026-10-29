// P3-T010 unit tests: remote reader mode fetch, verification and rejection
// paths run against a local HTTP server; fixture mode stays offline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PublicationManifest } from "../types";
import {
  loadReaderSource,
  remoteCachePath,
  remoteReaderConfig,
  syncRemoteReader,
  REMOTE_SYNC_DIR,
} from "../lib/loader.ts";

const manifest: PublicationManifest = {
  schema: "publication",
  version: 1,
  publicationId: "pub-1",
  site: {
    siteId: "site-1",
    projectId: "project-1",
    name: "Help",
    access: { mode: "public" },
  },
  theme: {
    name: "default",
    tokens: {
      primaryColor: "#111111",
      backgroundColor: "#FFFFFF",
      textColor: "#1E293B",
      fontFamily: "system-sans",
    },
  },
  locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
  productVersion: null,
  navigation: [{ targetLocale: "en", items: [] }],
  documents: [],
  snippets: [],
  faqs: [],
  apis: [],
  assets: [
    {
      assetId: "asset-1",
      version: 1,
      resource: {
        path: "assets/asset-1/v1.png",
        sha256: "",
        mediaType: "image/png",
      },
      defaultAltText: "logo",
    },
  ],
  resolution: { hidden: [], archivedSpaces: [] },
};
const resourceBytes = Buffer.from("published bytes");
manifest.assets[0].resource.sha256 = createHash("sha256")
  .update(resourceBytes)
  .digest("hex");

const envelope = {
  siteId: "site-1",
  publicationId: "pub-1",
  buildId: "bld-1",
  manifest,
  effectiveTheme: {
    brandPrimary: "#111111",
    pageBackground: "#FFFFFF",
    bodyText: "#1E293B",
    bodyLink: "#111111",
    sidebarBackground: "#F8FAFC",
    mutedText: "#64748B",
    borderDivider: "#E2E8F0",
    containerBackground: "#F1F5F9",
  },
};

/** @param {Record<number, {status: number, body: string}>} routes */
function serve(routes: Record<number, { status: number; body: string }>) {
  let cursor = 0;
  const server = http.createServer((request, response) => {
    const route = routes[cursor++] ?? { status: 500, body: "unexpected" };
    response.writeHead(route.status, { "content-type": "application/json" });
    response.end(route.body);
  });
  return new Promise<{ url: string; close: () => void }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert(address && typeof address === "object");
      resolve({
        url: `http://127.0.0.1:${address.port}/api/v1`,
        close: () => server.close(),
      });
    });
  });
}

test("remoteReaderConfig requires both variables and validates the site id", () => {
  assert.equal(remoteReaderConfig({}), null);
  assert.deepEqual(
    remoteReaderConfig({
      DOCFABRIC_SITE_ID: "site-1",
      DOCFABRIC_CORE_URL: "http://x/api/v1",
    }),
    {
      siteId: "site-1",
      coreBaseUrl: "http://x/api/v1",
    },
  );
  assert.throws(() => remoteReaderConfig({ DOCFABRIC_SITE_ID: "site-1" }));
  assert.throws(() =>
    remoteReaderConfig({
      DOCFABRIC_SITE_ID: "bad id!",
      DOCFABRIC_CORE_URL: "http://x",
    }),
  );
});

test("syncRemoteReader verifies digests and syncs the publication directory", async () => {
  const server = await serve({
    0: { status: 200, body: JSON.stringify(envelope) },
    1: {
      status: 200,
      body: JSON.stringify({
        sha256: manifest.assets[0].resource.sha256,
        content: resourceBytes.toString("base64"),
      }),
    },
  });
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-reader-"));
  try {
    // Stale content from a previous build must be wiped, not merged.
    const stale = path.join(
      publicDir,
      REMOTE_SYNC_DIR,
      "assets/asset-1/v9.png",
    );
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, "stale");
    await syncRemoteReader(publicDir, {
      siteId: "site-1",
      coreBaseUrl: server.url,
    });
    const synced = fs.readFileSync(
      path.join(publicDir, REMOTE_SYNC_DIR, "assets/asset-1/v1.png"),
    );
    assert.deepEqual(synced, resourceBytes);
    assert.equal(fs.existsSync(stale), false);
    // The cache file carries the fetched envelope verbatim for the build phase.
    const cached = JSON.parse(
      fs.readFileSync(
        remoteCachePath({ siteId: "site-1", coreBaseUrl: server.url }),
        "utf8",
      ),
    );
    assert.equal(cached.buildId, "bld-1");
    const source = loadReaderSource({
      siteId: "site-1",
      coreBaseUrl: server.url,
    });
    assert.equal(source.mode, "remote");
    assert.equal(source.buildId, "bld-1");
    assert.equal(source.effectiveTheme?.brandPrimary, "#111111");
  } finally {
    server.close();
    fs.rmSync(publicDir, { recursive: true, force: true });
    fs.rmSync(remoteCachePath({ siteId: "site-1", coreBaseUrl: server.url }), {
      force: true,
    });
  }
});

test("syncRemoteReader rejects non-public or inconsistent envelopes", async () => {
  const restricted = structuredClone(envelope);
  restricted.manifest.site.access.mode = "restricted";
  const server = await serve({
    0: { status: 200, body: JSON.stringify(restricted) },
  });
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-reader-"));
  try {
    await assert.rejects(
      () =>
        syncRemoteReader(publicDir, {
          siteId: "site-1",
          coreBaseUrl: server.url,
        }),
      /access mode is not public/,
    );
  } finally {
    server.close();
    fs.rmSync(publicDir, { recursive: true, force: true });
  }
});

test("syncRemoteReader fails hard on resource digest or API mismatch", async () => {
  const wrongDigest = await serve({
    0: { status: 200, body: JSON.stringify(envelope) },
    1: {
      status: 200,
      body: JSON.stringify({
        sha256: "0".repeat(64),
        content: resourceBytes.toString("base64"),
      }),
    },
  });
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-reader-"));
  try {
    await assert.rejects(
      () =>
        syncRemoteReader(publicDir, {
          siteId: "site-1",
          coreBaseUrl: wrongDigest.url,
        }),
      /digest mismatch/,
    );
    await assert.rejects(
      () =>
        syncRemoteReader(
          publicDir,
          { siteId: "site-1", coreBaseUrl: wrongDigest.url },
          async () => {
            return new Response("nope", { status: 404 });
          },
        ),
      /HTTP 404/,
    );
    assert.throws(
      () => loadReaderSource({ siteId: "site-1", coreBaseUrl: "http://x" }),
      /cache missing/,
    );
  } finally {
    wrongDigest.close();
    fs.rmSync(publicDir, { recursive: true, force: true });
  }
});

test("fixture mode stays offline with baseline theme handling", () => {
  const source = loadReaderSource(null);
  assert.equal(source.mode, "fixture");
  assert.equal(source.effectiveTheme, null);
  assert.equal(source.buildId, null);
  assert.equal(source.assetPrefix, "/");
});
