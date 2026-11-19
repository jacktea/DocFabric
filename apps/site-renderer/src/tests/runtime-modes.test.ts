// P3-T021 mode convergence tests: multi-site is the default when Core is
// configured, the offline fixture demo and single-Site static export keep
// working, and unsafe/incomplete configuration fails loudly.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { getRepositoryRoot } from "../lib/loader.ts";
import {
  RUNTIME_RESOLVE_TTL_DEFAULT_MS,
  RUNTIME_RESOLVE_TTL_MAX_MS,
  RUNTIME_RESOLVE_TTL_MIN_MS,
  exportReaderConfig,
  isServerRendererMode,
  isStaticRendererMode,
  multiSiteConfig,
  rendererCacheRoot,
  rendererMode,
  runtimeResolveTtlMs,
} from "../lib/runtime.ts";

const siteRendererDir = path.join(getRepositoryRoot(), "apps/site-renderer");
const distDir = path.join(siteRendererDir, "dist");

test("renderer mode resolution: explicit mode wins, Core+secret is multi-site", () => {
  assert.equal(rendererMode({}), "fixture");
  assert.equal(rendererMode({ DOCFABRIC_FIXTURE: "normal" }), "fixture");
  assert.equal(
    rendererMode({
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
      DOCFABRIC_RENDERER_SECRET: "0123456789abcdef",
    }),
    "multi-site",
  );
  // Transition compatibility: a legacy Site id keeps the single-Site paths.
  assert.equal(
    rendererMode({
      DOCFABRIC_SITE_ID: "site_1",
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
    }),
    "export",
  );
  assert.equal(
    rendererMode({
      DOCFABRIC_SITE_ID: "site_1",
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
      DOCFABRIC_SITE_MODE: "private",
    }),
    "private",
  );
  // Explicit deployment mode beats the legacy Site id.
  assert.equal(
    rendererMode({
      DOCFABRIC_RENDERER_MODE: "multi-site",
      DOCFABRIC_SITE_ID: "site_1",
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
      DOCFABRIC_RENDERER_SECRET: "0123456789abcdef",
    }),
    "multi-site",
  );
  assert.equal(rendererMode({ DOCFABRIC_RENDERER_MODE: "fixture" }), "fixture");
  assert.equal(rendererMode({ DOCFABRIC_RENDERER_MODE: "export" }), "export");
  assert.throws(
    () => rendererMode({ DOCFABRIC_RENDERER_MODE: "weird" }),
    /DOCFABRIC_RENDERER_MODE/,
  );
});

test("static vs server output follows the resolved mode", () => {
  assert.equal(isServerRendererMode({}), false);
  assert.equal(isStaticRendererMode({}), true);
  assert.equal(
    isServerRendererMode({
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
      DOCFABRIC_RENDERER_SECRET: "0123456789abcdef",
    }),
    true,
  );
  assert.equal(
    isServerRendererMode({
      DOCFABRIC_SITE_ID: "site_1",
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
      DOCFABRIC_SITE_MODE: "private",
    }),
    true,
  );
  assert.equal(
    isStaticRendererMode({
      DOCFABRIC_SITE_ID: "site_1",
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
    }),
    true,
  );
});

test("multi-site configuration requires Core and a real internal secret", () => {
  assert.throws(() => multiSiteConfig({}), /DOCFABRIC_CORE_URL/);
  assert.throws(
    () =>
      multiSiteConfig({
        DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
      }),
    /DOCFABRIC_RENDERER_SECRET/,
  );
  assert.throws(
    () =>
      multiSiteConfig({
        DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
        DOCFABRIC_RENDERER_SECRET: "short",
      }),
    /DOCFABRIC_RENDERER_SECRET/,
  );
  assert.throws(
    () =>
      multiSiteConfig({
        DOCFABRIC_CORE_URL: "ftp://core.example/api/v1",
        DOCFABRIC_RENDERER_SECRET: "0123456789abcdef",
      }),
    /http or https/,
  );
  assert.throws(
    () =>
      multiSiteConfig({
        DOCFABRIC_CORE_URL: "http://user:pass@core.example/api/v1",
        DOCFABRIC_RENDERER_SECRET: "0123456789abcdef",
      }),
    /credentials/,
  );
  assert.deepEqual(
    multiSiteConfig({
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1/",
      DOCFABRIC_RENDERER_SECRET: "0123456789abcdef",
      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2500",
    }).coreBaseUrl,
    "http://127.0.0.1:8080/api/v1",
  );
  assert.equal(
    multiSiteConfig({
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1",
      DOCFABRIC_RENDERER_SECRET: "0123456789abcdef",
      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2500",
    }).resolveTtlMs,
    2_500,
  );
});

test("resolve TTL stays inside the ADR-053 2–5s window", () => {
  assert.equal(runtimeResolveTtlMs({}), RUNTIME_RESOLVE_TTL_DEFAULT_MS);
  assert.equal(
    runtimeResolveTtlMs({ DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "1000" }),
    RUNTIME_RESOLVE_TTL_MIN_MS,
  );
  assert.equal(
    runtimeResolveTtlMs({ DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "60000" }),
    RUNTIME_RESOLVE_TTL_MAX_MS,
  );
  assert.throws(
    () => runtimeResolveTtlMs({ DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "abc" }),
    /integer/,
  );
});

test("the immutable cache root is app-local and test-overridable", () => {
  const root = rendererCacheRoot({ DOCFABRIC_RENDERER_CACHE_DIR: "tmp-cache" });
  assert.equal(
    root,
    path.join(getRepositoryRoot(), "apps/site-renderer", "tmp-cache"),
  );
  const absolute = rendererCacheRoot({
    DOCFABRIC_RENDERER_CACHE_DIR: "/tmp/docfabric-cache",
  });
  assert.equal(absolute, "/tmp/docfabric-cache");
  assert.equal(
    rendererCacheRoot({}).endsWith(
      path.join(".cache", "docfabric-publications"),
    ),
    true,
  );
});

test("explicit export requires Site + Core", () => {
  assert.throws(() => exportReaderConfig({}), /DOCFABRIC_SITE_ID/);
  assert.throws(
    () => exportReaderConfig({ DOCFABRIC_SITE_ID: "site_1" }),
    /DOCFABRIC_SITE_ID/,
  );
  assert.deepEqual(
    exportReaderConfig({
      DOCFABRIC_SITE_ID: "site_1",
      DOCFABRIC_CORE_URL: "http://127.0.0.1:8080/api/v1/",
    }),
    { siteId: "site_1", coreBaseUrl: "http://127.0.0.1:8080/api/v1" },
  );
});

// The explicit fixture build is the offline regression path: static output,
// no server entry, the AirPLM demo pages intact.
test("explicit DOCFABRIC_RENDERER_MODE=fixture still builds the static demo", () => {
  fs.rmSync(distDir, { recursive: true, force: true });
  execFileSync("pnpm", ["exec", "astro", "build"], {
    cwd: siteRendererDir,
    env: {
      ...process.env,
      DOCFABRIC_RENDERER_MODE: "fixture",
      DOCFABRIC_FIXTURE: "normal",
    },
  });
  const indexHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
  assert.ok(indexHtml.includes("/en/v1/getting-started"));
  assert.equal(fs.existsSync(path.join(distDir, "server/entry.mjs")), false);
});

// The default multi-site shape builds a server entry with no Core traffic.
test("multi-site mode builds a server entry without a Site id", () => {
  fs.rmSync(distDir, { recursive: true, force: true });
  execFileSync("pnpm", ["exec", "astro", "build"], {
    cwd: siteRendererDir,
    env: {
      ...process.env,
      DOCFABRIC_RENDERER_MODE: "multi-site",
      DOCFABRIC_CORE_URL: "http://127.0.0.1:9/api/v1",
      DOCFABRIC_RENDERER_SECRET: "0123456789abcdef",
      DOCFABRIC_RENDERER_CACHE_DIR: path.join(
        siteRendererDir,
        ".cache",
        "build-only",
      ),
    },
  });
  assert.equal(fs.existsSync(path.join(distDir, "server/entry.mjs")), true);
  assert.equal(fs.existsSync(path.join(distDir, "client/index.html")), false);
});
