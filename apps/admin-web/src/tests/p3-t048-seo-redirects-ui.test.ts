import { FixtureSiteDistributionService } from "../fixtures/services/siteDistributionServiceFixture.ts";
import { loadDemoServices } from "../services/demoServices.ts";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import {
  DEFAULT_LLMS_FULL_MAX_BYTES,
  HttpSiteDistributionService,
  MAX_LLMS_FULL_MAX_BYTES,
  MIN_LLMS_FULL_MAX_BYTES,
  SiteDistributionError,
  detectNavigationSlugChanges,
  detectRedirectCycle,
  distributionFieldErrorsFromProblem,
  formatBytesLabel,
  formatCloudflareRedirects,
  formatNginxRedirects,
  normalizeRedirectSourcePath,
  normalizeRedirectTargetPath,
  redirectFieldErrorsFromProblem,
  validateLlmsFullMaxBytes,
  validateRedirectDraft,
  validateRobotsExtraRules,
  type SiteDistributionSettings,
  type SiteRedirect,
} from "../services/siteDistributionService.ts";
import {
  makeGroup,
  makePage,
  makeSubtree,
} from "../components/sites/siteNavigation.ts";
import {
  analyzeSourceHygiene,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import type * as SiteDistributionSectionModule from "../components/sites/SiteSettingsDistributionSection.tsx";
import type * as SiteRedirectsSectionModule from "../components/sites/SiteRedirectsSection.tsx";
import type * as SiteNavigationTabModule from "../components/sites/SiteNavigationTab.tsx";
import type * as SiteManagementViewModule from "../components/sites/SiteManagementView.tsx";
import type { Site } from "../services/siteService.ts";

await loadDemoServices();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const adminSrcRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(adminRoot, "../..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

interface RecordedCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body?: unknown;
}

function json(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function problem(
  status: number,
  code: string,
  errors?: { pointer: string; code: string }[],
): Response {
  return new Response(
    JSON.stringify({
      type: `urn:docfabric:problem:${code.toLowerCase()}`,
      title: "Request failed",
      status,
      code,
      traceId: "trace-p3-t048",
      ...(errors ? { errors } : {}),
    }),
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
}

async function withFetch<T>(
  handler: (call: RecordedCall) => Response | Promise<Response>,
  run: (calls: RecordedCall[]) => Promise<T>,
): Promise<T> {
  const calls: RecordedCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const headers: Record<string, string> = {};
    new Headers(request?.headers ?? init?.headers).forEach(
      (value, key) => (headers[key.toLowerCase()] = value),
    );
    const method = request?.method ?? init?.method ?? "GET";
    let body: unknown = undefined;
    if (request && method !== "GET" && method !== "HEAD") {
      try {
        body = await request.clone().json();
      } catch {
        body = undefined;
      }
    } else if (init?.body) {
      body = JSON.parse(String(init.body));
    }
    const call: RecordedCall = {
      method,
      url: new URL(request?.url ?? String(input), "http://console.test"),
      headers,
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

function sampleSettings(
  overrides: Partial<SiteDistributionSettings> = {},
): SiteDistributionSettings {
  return {
    siteId: "site-1",
    projectId: "prj-1",
    robotsDisallowAll: false,
    robotsExtraRules: "# Allow docs\nCrawl-delay: 1",
    llmsTxtEnabled: true,
    llmsFullTxtEnabled: true,
    llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
    markdownEndpointsEnabled: true,
    mcpEnabled: true,
    updatedAt: "2026-12-11T00:00:00Z",
    ...overrides,
  };
}

function sampleRedirect(overrides: Partial<SiteRedirect> = {}): SiteRedirect {
  return {
    redirectId: "red-1",
    siteId: "site-1",
    projectId: "prj-1",
    sourcePath: "/old-docs",
    targetPath: "/new-docs",
    statusCode: 301,
    note: "Docs moved",
    etag: '"red-1-v1"',
    createdAt: "2026-12-11T00:00:00Z",
    updatedAt: "2026-12-11T00:00:00Z",
    ...overrides,
  };
}

function sampleSite(overrides: Partial<Site> = {}): Site {
  return {
    siteId: "site-1",
    projectId: "prj-1",
    ownerUserId: "user-admin",
    ownerDisplayName: "管理员",
    lifecycle: "active",
    servingState: "serving",
    currentPublicationId: "pub-1",
    currentSnapshotNo: 1,
    slug: "help",
    primaryEntrypoint: {
      entrypointId: "ept-1",
      url: "https://docs.example.com/s/help",
      scheme: "https",
      host: "docs.example.com",
      basePath: "/s/help",
      kind: "managed_default",
      runtimeId: "rt-1",
      runtimeName: "Default",
      runtimeKind: "managed_multi_site",
      verified: true,
    },
    defaultEntrypoint: null,
    servingReady: true,
    draft: {
      name: "帮助中心",
      description: "",
      basePath: "/",
      canonicalUrl: "",
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN"],
      missingLocalePolicy: "hide",
      fallbackLocale: null,
      accessMode: "public",
      themePreset: "pine",
      includeNonKdocFiles: true,
    },
    authorization: {
      principalId: "user-admin",
      organizationId: "org-1",
      projectId: "prj-1",
      spaceId: null,
      role: "administrator",
    },
    ...overrides,
  };
}

let viteServer: ViteDevServer | null = null;
let distSectionMod: typeof SiteDistributionSectionModule;
let redirectsSectionMod: typeof SiteRedirectsSectionModule;
let navTabMod: typeof SiteNavigationTabModule;
let siteMgmtMod: typeof SiteManagementViewModule;

before(async () => {
  viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  await (
    await viteServer.ssrLoadModule("/src/services/demoServices.ts")
  ).loadDemoServices();
  distSectionMod = (await viteServer.ssrLoadModule(
    "/src/components/sites/SiteSettingsDistributionSection.tsx",
  )) as typeof SiteDistributionSectionModule;
  redirectsSectionMod = (await viteServer.ssrLoadModule(
    "/src/components/sites/SiteRedirectsSection.tsx",
  )) as typeof SiteRedirectsSectionModule;
  navTabMod = (await viteServer.ssrLoadModule(
    "/src/components/sites/SiteNavigationTab.tsx",
  )) as typeof SiteNavigationTabModule;
  siteMgmtMod = (await viteServer.ssrLoadModule(
    "/src/components/sites/SiteManagementView.tsx",
  )) as typeof SiteManagementViewModule;
});

after(async () => {
  await viteServer?.close();
});

test("P3-T048 HttpSiteDistributionService: handles strong ETag/If-Match, Idempotency-Key, and 403/404/409/412/422 errors", async () => {
  const service = new HttpSiteDistributionService("http://console.test/api/v1");

  // 1. getSiteDistributionSettings requires strong ETag
  await withFetch(
    () => json(sampleSettings(), 200, { ETag: '"dist-v1"' }),
    async (calls) => {
      const res = await service.getSiteDistributionSettings("site-1");
      assert.equal(res.etag, '"dist-v1"');
      assert.equal(res.value.llmsFullMaxBytes, DEFAULT_LLMS_FULL_MAX_BYTES);
      assert.equal(
        calls[0].url.pathname,
        "/api/v1/sites/site-1/distribution-settings",
      );
    },
  );

  await withFetch(
    () => json(sampleSettings(), 200, { ETag: 'W/"weak"' }),
    async () => {
      await assert.rejects(
        service.getSiteDistributionSettings("site-1"),
        /Invalid SiteDistributionSettings response/,
      );
    },
  );

  // 2. replaceSiteDistributionSettings sends If-Match and maps 412 / 422 / 409 ARCHIVED
  await withFetch(
    () =>
      json(sampleSettings({ robotsDisallowAll: true }), 200, {
        ETag: '"dist-v2"',
      }),
    async (calls) => {
      const updated = await service.replaceSiteDistributionSettings(
        "site-1",
        {
          robotsDisallowAll: true,
          robotsExtraRules: "",
          llmsTxtEnabled: true,
          llmsFullTxtEnabled: false,
          llmsFullMaxBytes: 1_048_576,
          markdownEndpointsEnabled: true,
          mcpEnabled: true,
        },
        '"dist-v1"',
      );
      assert.equal(updated.etag, '"dist-v2"');
      assert.equal(calls[0].method, "PUT");
      assert.equal(calls[0].headers["if-match"], '"dist-v1"');
    },
  );

  await withFetch(
    () =>
      problem(422, "VALIDATION_FAILED", [
        { pointer: "/robotsExtraRules", code: "invalid" },
      ]),
    async () => {
      await assert.rejects(
        () =>
          service.replaceSiteDistributionSettings(
            "site-1",
            {
              robotsDisallowAll: false,
              robotsExtraRules: "Sitemap: https://evil.test/sitemap.xml",
              llmsTxtEnabled: true,
              llmsFullTxtEnabled: true,
              llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
              markdownEndpointsEnabled: true,
              mcpEnabled: true,
            },
            '"dist-v1"',
          ),
        (err: unknown) => {
          if (!(err instanceof SiteDistributionError)) return false;
          assert.equal(err.status, 422);
          const fields = distributionFieldErrorsFromProblem(err.problem);
          assert.match(fields.robotsExtraRules ?? "", /Sitemap/);
          return true;
        },
      );
    },
  );

  await withFetch(
    () => problem(412, "RESOURCE_CONFLICT"),
    async () => {
      await assert.rejects(
        () =>
          service.replaceSiteDistributionSettings(
            "site-1",
            {
              robotsDisallowAll: false,
              robotsExtraRules: "",
              llmsTxtEnabled: true,
              llmsFullTxtEnabled: true,
              llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
              markdownEndpointsEnabled: true,
              mcpEnabled: true,
            },
            '"stale"',
          ),
        (err: unknown) =>
          err instanceof SiteDistributionError && err.status === 412,
      );
    },
  );

  // 3. listAllSiteRedirects paginates cursors & passes q
  let pageNo = 0;
  await withFetch(
    (call) => {
      pageNo += 1;
      if (pageNo === 1) {
        return json({
          siteId: "site-1",
          projectId: "prj-1",
          total: 2,
          items: [sampleRedirect({ redirectId: "red-1" })],
          nextCursor: "cur-2",
        });
      }
      assert.equal(call.url.searchParams.get("cursor"), "cur-2");
      assert.equal(call.url.searchParams.get("q"), "docs");
      return json({
        siteId: "site-1",
        projectId: "prj-1",
        total: 2,
        items: [
          sampleRedirect({ redirectId: "red-2", sourcePath: "/docs/old" }),
        ],
        nextCursor: null,
      });
    },
    async () => {
      const all = await service.listAllSiteRedirects("site-1", { q: "docs" });
      assert.equal(all.length, 2);
      assert.equal(all[1].redirectId, "red-2");
    },
  );

  // 4. createSiteRedirect sends Idempotency-Key & maps 409 conflict + 422 cycle
  await withFetch(
    () => json(sampleRedirect(), 201, { ETag: '"red-1-v1"' }),
    async (calls) => {
      const created = await service.createSiteRedirect(
        "site-1",
        {
          sourcePath: "/old-docs",
          targetPath: "/new-docs",
          statusCode: 301,
          note: "Docs moved",
        },
        "idem-key-1",
      );
      assert.equal(created.etag, '"red-1-v1"');
      assert.equal(calls[0].method, "POST");
      assert.equal(calls[0].headers["idempotency-key"], "idem-key-1");
    },
  );

  await withFetch(
    () =>
      problem(422, "SITE_REDIRECT_CYCLE", [
        { pointer: "/targetPath", code: "inconsistent" },
      ]),
    async () => {
      await assert.rejects(
        () =>
          service.createSiteRedirect("site-1", {
            sourcePath: "/a",
            targetPath: "/b",
            statusCode: 301,
          }),
        (err: unknown) => {
          if (!(err instanceof SiteDistributionError)) return false;
          assert.equal(err.status, 422);
          assert.equal(err.code, "SITE_REDIRECT_CYCLE");
          const mapped = redirectFieldErrorsFromProblem(err.problem);
          assert.match(mapped.targetPath ?? "", /环路/);
          return true;
        },
      );
    },
  );

  await withFetch(
    () => problem(409, "SITE_REDIRECT_CONFLICT"),
    async () => {
      await assert.rejects(
        () =>
          service.createSiteRedirect("site-1", {
            sourcePath: "/old-docs",
            targetPath: "/other",
            statusCode: 301,
          }),
        (err: unknown) => {
          if (!(err instanceof SiteDistributionError)) return false;
          assert.equal(err.status, 409);
          assert.equal(err.code, "SITE_REDIRECT_CONFLICT");
          const mapped = redirectFieldErrorsFromProblem(err.problem);
          assert.match(mapped.sourcePath ?? "", /源路径已存在/);
          return true;
        },
      );
    },
  );

  // 5. updateSiteRedirect & deleteSiteRedirect send If-Match
  await withFetch(
    () =>
      json(sampleRedirect({ statusCode: 308 }), 200, { ETag: '"red-1-v2"' }),
    async (calls) => {
      const updated = await service.updateSiteRedirect(
        "site-1",
        "red-1",
        { statusCode: 308 },
        '"red-1-v1"',
      );
      assert.equal(updated.value.statusCode, 308);
      assert.equal(updated.etag, '"red-1-v2"');
      assert.equal(calls[0].method, "PATCH");
      assert.equal(calls[0].headers["if-match"], '"red-1-v1"');
    },
  );

  await withFetch(
    () => new Response(null, { status: 204 }),
    async (calls) => {
      await service.deleteSiteRedirect("site-1", "red-1", '"red-1-v2"');
      assert.equal(calls[0].method, "DELETE");
      assert.equal(calls[0].headers["if-match"], '"red-1-v2"');
    },
  );

  for (const statusCode of [403, 404, 409]) {
    await withFetch(
      () =>
        problem(
          statusCode,
          statusCode === 403
            ? "FORBIDDEN"
            : statusCode === 404
              ? "NOT_FOUND"
              : "ARCHIVED",
        ),
      async () => {
        await assert.rejects(
          () => service.deleteSiteRedirect("site-1", "red-1", '"red-1-v2"'),
          (err: unknown) =>
            err instanceof SiteDistributionError && err.status === statusCode,
        );
      },
    );
  }
});

test("P3-T048 FixtureSiteDistributionService: enforces ETag, Idempotency, cycle detection, readOnly 403, and archived 409", async () => {
  const svc = new FixtureSiteDistributionService({
    siteId: "site-fixture-help",
    strictSiteId: true,
    redirects: [],
  });

  // Unknown site -> 404
  await assert.rejects(
    () => svc.getSiteDistributionSettings("unknown-site"),
    (err: unknown) =>
      err instanceof SiteDistributionError &&
      err.status === 404 &&
      err.code === "NOT_FOUND",
  );

  // Distribution settings ETag lifecycle
  const initial = await svc.getSiteDistributionSettings("site-fixture-help");
  await assert.rejects(
    () =>
      svc.replaceSiteDistributionSettings(
        "site-fixture-help",
        {
          robotsDisallowAll: false,
          robotsExtraRules: "",
          llmsTxtEnabled: true,
          llmsFullTxtEnabled: true,
          llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
          markdownEndpointsEnabled: true,
          mcpEnabled: true,
        },
        "",
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError &&
      err.status === 428 &&
      err.code === "PRECONDITION_REQUIRED",
  );

  // Sitemap directive rejected -> 422
  await assert.rejects(
    () =>
      svc.replaceSiteDistributionSettings(
        "site-fixture-help",
        {
          robotsDisallowAll: false,
          robotsExtraRules: "Sitemap: https://example.com/sitemap.xml",
          llmsTxtEnabled: true,
          llmsFullTxtEnabled: true,
          llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
          markdownEndpointsEnabled: true,
          mcpEnabled: true,
        },
        initial.etag,
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError &&
      err.status === 422 &&
      err.errors[0]?.pointer === "/robotsExtraRules",
  );

  const saved = await svc.replaceSiteDistributionSettings(
    "site-fixture-help",
    {
      robotsDisallowAll: true,
      robotsExtraRules: "User-agent: *\nDisallow: /private",
      llmsTxtEnabled: true,
      llmsFullTxtEnabled: true,
      llmsFullMaxBytes: 524_288,
      markdownEndpointsEnabled: false,
      mcpEnabled: true,
    },
    initial.etag,
  );
  assert.notEqual(saved.etag, initial.etag);
  assert.equal(saved.value.robotsDisallowAll, true);

  // Stale ETag -> 412
  await assert.rejects(
    () =>
      svc.replaceSiteDistributionSettings(
        "site-fixture-help",
        {
          robotsDisallowAll: false,
          robotsExtraRules: "",
          llmsTxtEnabled: true,
          llmsFullTxtEnabled: true,
          llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
          markdownEndpointsEnabled: true,
          mcpEnabled: true,
        },
        initial.etag,
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError && err.status === 412,
  );

  // Redirect CRUD + Idempotency + Cycle + Conflict
  const r1 = await svc.createSiteRedirect(
    "site-fixture-help",
    { sourcePath: "/a", targetPath: "/b", statusCode: 301, note: "step 1" },
    "idem-a",
  );
  // Idempotent replay
  const r1Replay = await svc.createSiteRedirect(
    "site-fixture-help",
    { sourcePath: "/a", targetPath: "/b", statusCode: 301, note: "step 1" },
    "idem-a",
  );
  assert.equal(r1Replay.value.redirectId, r1.value.redirectId);

  // Idempotency key reuse with different payload -> 409
  await assert.rejects(
    () =>
      svc.createSiteRedirect(
        "site-fixture-help",
        { sourcePath: "/c", targetPath: "/d", statusCode: 301 },
        "idem-a",
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError &&
      err.status === 409 &&
      err.code === "IDEMPOTENCY_KEY_REUSED",
  );

  // Duplicate sourcePath -> 409 SITE_REDIRECT_CONFLICT
  await assert.rejects(
    () =>
      svc.createSiteRedirect("site-fixture-help", {
        sourcePath: "/a/",
        targetPath: "/other",
        statusCode: 302,
      }),
    (err: unknown) =>
      err instanceof SiteDistributionError &&
      err.status === 409 &&
      err.code === "SITE_REDIRECT_CONFLICT",
  );

  // Multi-hop cycle (/a -> /b, /b -> /a?utm=1) -> 422 SITE_REDIRECT_CYCLE
  await assert.rejects(
    () =>
      svc.createSiteRedirect("site-fixture-help", {
        sourcePath: "/b",
        targetPath: "/a?utm=1",
        statusCode: 301,
      }),
    (err: unknown) =>
      err instanceof SiteDistributionError &&
      err.status === 422 &&
      err.code === "SITE_REDIRECT_CYCLE" &&
      err.errors[0]?.pointer === "/targetPath",
  );

  // Update with wrong ETag -> 412, valid ETag -> 200
  await assert.rejects(
    () =>
      svc.updateSiteRedirect(
        "site-fixture-help",
        r1.value.redirectId,
        { statusCode: 308 },
        '"wrong-etag"',
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError && err.status === 412,
  );
  const r1Updated = await svc.updateSiteRedirect(
    "site-fixture-help",
    r1.value.redirectId,
    { statusCode: 308, note: "updated" },
    r1.etag,
  );
  assert.equal(r1Updated.value.statusCode, 308);
  assert.notEqual(r1Updated.etag, r1.etag);

  // Read-only (member) -> 403 while GET stays allowed
  svc.setReadOnly(true);
  const listedWhileReadOnly = await svc.listSiteRedirects("site-fixture-help");
  assert.equal(listedWhileReadOnly.total, 1);
  await assert.rejects(
    () =>
      svc.deleteSiteRedirect(
        "site-fixture-help",
        r1.value.redirectId,
        r1Updated.etag,
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError &&
      err.status === 403 &&
      err.code === "FORBIDDEN",
  );

  // Archived -> 409 ARCHIVED while GET stays allowed
  svc.setReadOnly(false);
  svc.setArchived(true);
  await assert.rejects(
    () =>
      svc.replaceSiteDistributionSettings(
        "site-fixture-help",
        {
          robotsDisallowAll: false,
          robotsExtraRules: "",
          llmsTxtEnabled: true,
          llmsFullTxtEnabled: true,
          llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
          markdownEndpointsEnabled: true,
          mcpEnabled: true,
        },
        saved.etag,
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError &&
      err.status === 409 &&
      err.code === "ARCHIVED",
  );
  await assert.rejects(
    () =>
      svc.deleteSiteRedirect(
        "site-fixture-help",
        r1.value.redirectId,
        r1Updated.etag,
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError &&
      err.status === 409 &&
      err.code === "ARCHIVED",
  );

  // Restore writable and delete with fresh ETag
  svc.setArchived(false);
  await svc.deleteSiteRedirect(
    "site-fixture-help",
    r1.value.redirectId,
    r1Updated.etag,
  );
  const afterDelete = await svc.listSiteRedirects("site-fixture-help");
  assert.equal(afterDelete.total, 0);
});

test("P3-T048 validation, _redirects/Nginx export formatting, and navigation slug-change 301 diffing", () => {
  // robotsExtraRules pre-validation
  assert.equal(
    validateRobotsExtraRules(
      "# Comment\nUser-agent: GPTBot\nDisallow: /private",
    ).valid,
    true,
  );
  const sitemapCheck = validateRobotsExtraRules(
    "User-agent: *\nSitemap: https://docs.example.com/sitemap.xml",
  );
  assert.equal(sitemapCheck.valid, false);
  assert.equal(sitemapCheck.hasSitemapDirective, true);
  assert.match(sitemapCheck.error ?? "", /Sitemap/);

  // llmsFullMaxBytes range & KiB/MiB label
  assert.equal(validateLlmsFullMaxBytes(MIN_LLMS_FULL_MAX_BYTES), null);
  assert.equal(validateLlmsFullMaxBytes(MAX_LLMS_FULL_MAX_BYTES), null);
  assert.ok(validateLlmsFullMaxBytes(MIN_LLMS_FULL_MAX_BYTES - 1));
  assert.ok(validateLlmsFullMaxBytes(MAX_LLMS_FULL_MAX_BYTES + 1));
  assert.ok(validateLlmsFullMaxBytes(100_000.5));
  assert.match(formatBytesLabel(2_097_152), /2 MiB/);
  assert.match(formatBytesLabel(65_536), /64 KiB/);

  // Redirect source/target normalization & cycle helper
  assert.deepEqual(normalizeRedirectSourcePath("  /docs/old/ "), {
    ok: true,
    value: "/docs/old",
  });
  assert.equal(normalizeRedirectSourcePath("/robots.txt").ok, false);
  assert.equal(normalizeRedirectSourcePath("/guide/intro.md").ok, false);
  assert.equal(normalizeRedirectSourcePath("/_auth/login").ok, false);
  assert.equal(normalizeRedirectTargetPath("javascript:alert(1)").ok, false);
  assert.equal(normalizeRedirectTargetPath("//evil.test/x").ok, false);
  assert.equal(
    normalizeRedirectTargetPath("https://example.com/docs").ok,
    true,
  );

  const draftErr = validateRedirectDraft({
    sourcePath: "/same/",
    targetPath: "/same?from=1",
    statusCode: 301,
    note: "",
  });
  assert.ok(draftErr.targetPath);

  assert.equal(
    detectRedirectCycle(
      "/a",
      "/b",
      new Map([
        ["/b", "/c"],
        ["/c", "/a#top"],
      ]),
    ),
    true,
  );

  // _redirects and Nginx formatting (with and without mountPrefix)
  const rules: SiteRedirect[] = [
    sampleRedirect({
      sourcePath: "/old-guide",
      targetPath: "/guide/new",
      statusCode: 301,
    }),
    sampleRedirect({
      redirectId: "red-2",
      sourcePath: "/blog",
      targetPath: "https://blog.example.com",
      statusCode: 302,
    }),
  ];
  assert.equal(
    formatCloudflareRedirects(rules),
    "/old-guide /guide/new 301\n/blog https://blog.example.com 302\n",
  );
  assert.equal(
    formatCloudflareRedirects(rules, "/s/help"),
    "/s/help/old-guide /s/help/guide/new 301\n/s/help/blog https://blog.example.com 302\n",
  );
  assert.equal(
    formatNginxRedirects(rules, "/s/help"),
    "location = /s/help/old-guide { return 301 /s/help/guide/new; }\nlocation = /s/help/blog { return 302 https://blog.example.com; }\n",
  );
  assert.match(formatCloudflareRedirects([]), /none configured/);
  assert.match(formatNginxRedirects([]), /none configured/);

  // Navigation slug change diffing
  const before = [
    makeGroup("grp-1", "指南", "/guides", [
      makePage("nav-1", "快速开始", "/guides/old-start", "doc-1"),
      makePage("nav-2", "保持不变", "/guides/keep", "doc-2"),
      makePage("nav-3", "已有重定向", "/guides/already-redirected", "doc-3"),
    ]),
    makeSubtree("sub-1", "动态子树", "/ref", "spc-1", "node-1"),
  ];
  const after = [
    makeGroup("grp-1", "指南", "/guides-renamed", [
      makePage("nav-1", "快速开始", "/guides/quickstart", "doc-1"),
      makePage("nav-2", "保持不变", "/guides/keep", "doc-2"),
      makePage("nav-3", "已有重定向", "/guides/new-redirected", "doc-3"),
      makePage("nav-4", "新页面", "/guides/brand-new", "doc-4"),
    ]),
    makeSubtree("sub-1", "动态子树", "/ref", "spc-1", "node-1"),
  ];
  const candidates = detectNavigationSlugChanges(before, after, [
    { sourcePath: "/guides/already-redirected" },
  ]);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0], {
    nodeId: "nav-1",
    label: "快速开始",
    documentId: "doc-1",
    oldRoute: "/guides/old-start",
    newRoute: "/guides/quickstart",
    selected: true,
  });

  // The public reader route carries `/{locale}{navRoute}`; the suggestion must
  // emit one locale-prefixed 301 per enabled locale or the old URL stays 404.
  const localized = detectNavigationSlugChanges(
    before,
    after,
    [],
    ["zh-CN", "en"],
  ).filter((candidate) => candidate.nodeId === "nav-1");
  assert.deepEqual(localized, [
    {
      nodeId: "nav-1",
      label: "快速开始",
      documentId: "doc-1",
      oldRoute: "/zh-CN/guides/old-start",
      newRoute: "/zh-CN/guides/quickstart",
      locale: "zh-CN",
      selected: true,
    },
    {
      nodeId: "nav-1",
      label: "快速开始",
      documentId: "doc-1",
      oldRoute: "/en/guides/old-start",
      newRoute: "/en/guides/quickstart",
      locale: "en",
      selected: true,
    },
  ]);
  const localizedSkipExisting = detectNavigationSlugChanges(
    before,
    after,
    [{ sourcePath: "/zh-CN/guides/old-start" }],
    ["zh-CN", "en"],
  ).filter((candidate) => candidate.nodeId === "nav-1");
  assert.deepEqual(
    localizedSkipExisting.map((candidate) => candidate.locale),
    ["en"],
  );
});

test("P3-T048 UI SSR, SiteManagementView 9-tab invariant, and UI hygiene checks", () => {
  const distHtml = renderToStaticMarkup(
    React.createElement(distSectionMod.SiteSettingsDistributionSection, {
      siteId: "site-1",
      accessMode: "public",
      canEdit: true,
      frozen: false,
      demo: true,
    }),
  );
  assert.match(distHtml, /SEO 与 AI 分发/);
  assert.match(distHtml, /正在加载 SEO 与 AI 分发设置/);

  const redirectsHtml = renderToStaticMarkup(
    React.createElement(redirectsSectionMod.SiteRedirectsSection, {
      site: { value: sampleSite(), etag: '"site-1-v1"' },
      canWrite: true,
      frozen: false,
      demo: true,
    }),
  );
  assert.match(redirectsHtml, /路径重定向（301\/302）/);
  assert.match(redirectsHtml, /导出静态重定向配置/);
  assert.match(redirectsHtml, /添加重定向/);

  // Non-writer / archived hides add button
  const readOnlyRedirectsHtml = renderToStaticMarkup(
    React.createElement(redirectsSectionMod.SiteRedirectsSection, {
      site: { value: sampleSite(), etag: '"site-1-v1"' },
      canWrite: false,
      frozen: false,
      demo: true,
    }),
  );
  assert.match(readOnlyRedirectsHtml, /导出静态重定向配置/);
  assert.doesNotMatch(readOnlyRedirectsHtml, /添加重定向/);

  // Navigation tab renders cleanly
  const navHtml = renderToStaticMarkup(
    React.createElement(navTabMod.SiteNavigationTab, {
      projectId: "prj-1",
      site: { value: sampleSite(), etag: '"site-1-v1"' },
      canWrite: true,
      frozen: false,
      demo: true,
    }),
  );
  assert.match(navHtml, /正在加载站点导航/);

  const mgmtHtml = renderToStaticMarkup(
    React.createElement(siteMgmtMod.SiteManagementView, {
      currentProject: {
        id: "prj-1",
        orgId: "org-1",
        code: "AP",
        name: "AirPLM",
        description: "",
        team: "研发",
        contentCount: 1,
        sitesCount: 1,
        sites: [],
        risksCount: 0,
        membersCount: 1,
        lastVisited: "刚刚",
        lastUpdated: "今天",
        defaultLocale: "zh-CN",
        status: "active",
        role: "administrator",
      },
      demo: true,
    }),
  );
  assert.match(mgmtHtml, /正在加载发布站点/);

  // SiteManagementView keeps exactly 9 SITE_TABS and extends settingsSubTab
  const siteMgmtSrc = readAdminSrc("components/sites/SiteManagementView.tsx");
  const tabsBlock = siteMgmtSrc.slice(
    siteMgmtSrc.indexOf("const SITE_TABS = ["),
    siteMgmtSrc.indexOf(
      "] as const;",
      siteMgmtSrc.indexOf("const SITE_TABS = ["),
    ),
  );
  const tabMatches = tabsBlock.match(/id:\s*"/g) ?? [];
  assert.equal(tabMatches.length, 9);
  assert.match(siteMgmtSrc, /"draft"\s*\|\s*"ai"\s*\|\s*"distribution"/);
  assert.match(siteMgmtSrc, /data-testid="site-settings-tab-distribution"/);
  assert.match(siteMgmtSrc, /<SiteSettingsDistributionSection/);
  assert.match(siteMgmtSrc, /onDirtyChange=\{setDistributionDirty\}/);

  // SiteEntrypointsTab integrates SiteRedirectsSection
  const entrypointsSrc = readAdminSrc(
    "components/sites/SiteEntrypointsTab.tsx",
  );
  assert.match(entrypointsSrc, /<SiteRedirectsSection/);

  // SiteRedirectsSection uses ModalDialog (with OverlayFocusRestorer) and ConfirmAction
  const redirectsSrc = readAdminSrc(
    "components/sites/SiteRedirectsSection.tsx",
  );
  assert.match(redirectsSrc, /ModalDialog/);
  assert.match(redirectsSrc, /ConfirmAction/);
  assert.match(redirectsSrc, /fallbackFocusRef/);
  assert.match(redirectsSrc, /onCloseAutoFocus/);

  // SiteSettingsDistributionSection retains input on 412 and gates reload behind ConfirmAction
  const distSrc = readAdminSrc(
    "components/sites/SiteSettingsDistributionSection.tsx",
  );
  assert.match(distSrc, /ConfirmAction/);
  assert.match(distSrc, /重新载入最新设置/);
  assert.match(distSrc, /\[409,\s*412,\s*428\]/);

  // SiteNavigationTab gates slug redirect suggestions by writable (canWrite && !frozen)
  const navSrc = readAdminSrc("components/sites/SiteNavigationTab.tsx");
  assert.match(navSrc, /nav-slug-redirect-suggestion/);
  assert.match(navSrc, /writable && redirectSuggestions\.length > 0/);

  // Hygiene guard across all touched & new files
  const report = scanUiHygiene({ repoRoot });
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  for (const relPath of [
    "apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx",
    "apps/admin-web/src/components/sites/SiteRedirectsSection.tsx",
    "apps/admin-web/src/components/sites/SiteEntrypointsTab.tsx",
    "apps/admin-web/src/components/sites/SiteNavigationTab.tsx",
    "apps/admin-web/src/components/sites/SiteManagementView.tsx",
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
    const analysis = analyzeSourceHygiene(relPath, src);
    assert.deepEqual(analysis.transitionAllLines, [], relPath);
    assert.deepEqual(analysis.consoleLegacyClassLines, [], relPath);
    assert.deepEqual(analysis.listPageLegacySlots, [], relPath);
    assert.deepEqual(analysis.sectionNestedCards, [], relPath);
    assert.doesNotMatch(
      src,
      /(?:w|min-w)-\[[0-9]{3,}px\]/,
      `${relPath} must not pin fixed >=100px widths`,
    );
  }
});
