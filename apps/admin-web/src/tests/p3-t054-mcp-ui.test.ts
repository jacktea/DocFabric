import { FixtureSiteDistributionService } from "../fixtures/services/siteDistributionServiceFixture.ts";
import { FixtureApiTokenService } from "../fixtures/services/apiTokenServiceFixture.ts";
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
  SiteDistributionError,
  buildReaderMcpClientConfigJson,
  distributionFieldErrorsFromProblem,
  normalizeRedirectSourcePath,
  resolveReaderMcpEndpoint,
  type SiteDistributionSettings,
} from "../services/siteDistributionService.ts";
import {
  HttpApiTokenService,
  buildAdminMcpClientConfigJson,
  resolveAdminMcpEndpoint,
} from "../services/apiTokenService.ts";
import {
  analyzeSourceHygiene,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import type * as SiteDistributionSectionModule from "../components/sites/SiteSettingsDistributionSection.tsx";
import type * as ApiTokensViewModule from "../components/identity/ApiTokensView.tsx";
import type { Site } from "../services/siteService.ts";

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
      traceId: "trace-p3-t054",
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
    robotsExtraRules: "",
    llmsTxtEnabled: true,
    llmsFullTxtEnabled: true,
    llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
    markdownEndpointsEnabled: true,
    mcpEnabled: true,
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
let apiTokensMod: typeof ApiTokensViewModule;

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
  apiTokensMod = (await viteServer.ssrLoadModule(
    "/src/components/identity/ApiTokensView.tsx",
  )) as typeof ApiTokensViewModule;
});

after(async () => {
  await viteServer?.close();
});

test("P3-T054 SiteDistributionService: mcpEnabled toggle, If-Match 412/403/409, /mcpEnabled field error, and /_mcp reserved prefix", async () => {
  const httpService = new HttpSiteDistributionService(
    "http://console.test/api/v1",
  );
  await withFetch(
    (call) => {
      assert.equal(call.method, "PUT");
      assert.equal(call.headers["if-match"], '"dist-v1"');
      assert.equal((call.body as { mcpEnabled: boolean }).mcpEnabled, false);
      return json(sampleSettings({ mcpEnabled: false }), 200, {
        ETag: '"dist-v2"',
      });
    },
    async () => {
      const saved = await httpService.replaceSiteDistributionSettings(
        "site-1",
        {
          robotsDisallowAll: false,
          robotsExtraRules: "",
          llmsTxtEnabled: true,
          llmsFullTxtEnabled: true,
          llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
          markdownEndpointsEnabled: true,
          mcpEnabled: false,
        },
        '"dist-v1"',
      );
      assert.equal(saved.value.mcpEnabled, false);
      assert.equal(saved.etag, '"dist-v2"');
    },
  );

  // /mcpEnabled pointer maps to field error via HttpSiteDistributionService 422 & 412
  await withFetch(
    () =>
      problem(422, "VALIDATION_FAILED", [
        { pointer: "/mcpEnabled", code: "invalid" },
      ]),
    async () => {
      await assert.rejects(
        () =>
          httpService.replaceSiteDistributionSettings(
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
            '"dist-v1"',
          ),
        (err: unknown) => {
          if (!(err instanceof SiteDistributionError)) return false;
          assert.equal(err.status, 422);
          const fields = distributionFieldErrorsFromProblem(err.problem);
          assert.match(fields.mcpEnabled ?? "", /MCP/);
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
          httpService.replaceSiteDistributionSettings(
            "site-1",
            {
              robotsDisallowAll: false,
              robotsExtraRules: "",
              llmsTxtEnabled: true,
              llmsFullTxtEnabled: true,
              llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
              markdownEndpointsEnabled: true,
              mcpEnabled: false,
            },
            '"stale-etag"',
          ),
        (err: unknown) =>
          err instanceof SiteDistributionError && err.status === 412,
      );
    },
  );

  // /_mcp is reserved against path redirects
  assert.equal(normalizeRedirectSourcePath("/_mcp").ok, false);
  assert.equal(normalizeRedirectSourcePath("/_mcp/tools").ok, false);

  // FixtureSiteDistributionService tracks mcpEnabled + strong ETag + 412/403/409
  const fixture = new FixtureSiteDistributionService({ siteId: "site-1" });
  const initial = await fixture.getSiteDistributionSettings("site-1");
  assert.equal(initial.value.mcpEnabled, true);

  const disabled = await fixture.replaceSiteDistributionSettings(
    "site-1",
    {
      robotsDisallowAll: initial.value.robotsDisallowAll,
      robotsExtraRules: initial.value.robotsExtraRules,
      llmsTxtEnabled: initial.value.llmsTxtEnabled,
      llmsFullTxtEnabled: initial.value.llmsFullTxtEnabled,
      llmsFullMaxBytes: initial.value.llmsFullMaxBytes,
      markdownEndpointsEnabled: initial.value.markdownEndpointsEnabled,
      mcpEnabled: false,
    },
    initial.etag,
  );
  assert.equal(disabled.value.mcpEnabled, false);
  assert.notEqual(disabled.etag, initial.etag);

  await assert.rejects(
    () =>
      fixture.replaceSiteDistributionSettings(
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
        initial.etag,
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError && err.status === 412,
  );

  const afterConflict = await fixture.getSiteDistributionSettings("site-1");
  assert.equal(afterConflict.value.mcpEnabled, false);

  fixture.setReadOnly(true);
  await assert.rejects(
    () =>
      fixture.replaceSiteDistributionSettings(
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
        afterConflict.etag,
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError && err.status === 403,
  );

  fixture.setReadOnly(false);
  fixture.setArchived(true);
  await assert.rejects(
    () =>
      fixture.replaceSiteDistributionSettings(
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
        afterConflict.etag,
      ),
    (err: unknown) =>
      err instanceof SiteDistributionError && err.status === 409,
  );
});

test("P3-T054 reader MCP endpoint resolution and client JSON templates", () => {
  const withPrimary = resolveReaderMcpEndpoint(
    sampleSite({
      primaryEntrypoint: {
        ...sampleSite().primaryEntrypoint!,
        url: "https://docs.example.com/s/help/",
      },
      defaultEntrypoint: {
        ...sampleSite().primaryEntrypoint!,
        entrypointId: "ept-2",
        url: "https://platform.example.com/s/help",
      },
    }),
  );
  assert.equal(withPrimary.url, "https://docs.example.com/s/help/_mcp");
  assert.equal(withPrimary.sourceLabel, "主入口");
  assert.equal(withPrimary.unavailableReason, null);

  const withDefault = resolveReaderMcpEndpoint(
    sampleSite({
      primaryEntrypoint: null,
      defaultEntrypoint: {
        ...sampleSite().primaryEntrypoint!,
        entrypointId: "ept-default",
        url: "https://platform.example.com",
      },
    }),
  );
  assert.equal(withDefault.url, "https://platform.example.com/_mcp");
  assert.equal(withDefault.sourceLabel, "平台托管入口");

  const unactivated = resolveReaderMcpEndpoint(
    sampleSite({ currentPublicationId: null }),
  );
  assert.equal(unactivated.url, null);
  assert.equal(unactivated.unavailableReason, "unactivated");

  const deactivated = resolveReaderMcpEndpoint(
    sampleSite({ servingState: "deactivated" }),
  );
  assert.equal(deactivated.url, null);
  assert.equal(deactivated.unavailableReason, "deactivated");

  const missingEntry = resolveReaderMcpEndpoint(
    sampleSite({ primaryEntrypoint: null, defaultEntrypoint: null }),
  );
  assert.equal(missingEntry.url, null);
  assert.equal(missingEntry.unavailableReason, "missing_entrypoint");

  const publicJson = JSON.parse(
    buildReaderMcpClientConfigJson(
      "https://docs.example.com/s/help/_mcp",
      "public",
    ),
  );
  assert.deepEqual(publicJson, {
    mcpServers: {
      "docfabric-reader": {
        url: "https://docs.example.com/s/help/_mcp",
      },
    },
  });

  const restrictedJson = JSON.parse(
    buildReaderMcpClientConfigJson(
      "https://docs.example.com/s/help/_mcp",
      "restricted",
    ),
  );
  assert.deepEqual(restrictedJson, {
    mcpServers: {
      "docfabric-reader": {
        url: "https://docs.example.com/s/help/_mcp",
        headers: {
          Authorization: "Bearer <YOUR_API_TOKEN>",
        },
      },
    },
  });
});

test("P3-T054 ReaderMcpConfigCard SSR renders public, restricted, disabled, and unpublished states", () => {
  const publicEndpoint = resolveReaderMcpEndpoint(sampleSite());
  const publicHtml = renderToStaticMarkup(
    React.createElement(distSectionMod.ReaderMcpConfigCard, {
      accessMode: "public",
      mcpEnabled: true,
      mcpEndpoint: publicEndpoint,
      readerMcpConfigJson: buildReaderMcpClientConfigJson(
        publicEndpoint.url!,
        "public",
      ),
      copiedTarget: null,
      copyAnnouncement: "",
      onCopy: () => {},
    }),
  );
  assert.match(publicHtml, /读者侧 MCP 接入地址与客户端配置/);
  assert.match(publicHtml, /公开站 · 匿名只读/);
  assert.match(publicHtml, /https:\/\/docs\.example\.com\/s\/help\/_mcp/);
  assert.doesNotMatch(publicHtml, /Authorization/);
  assert.match(publicHtml, /aria-live="polite"/);
  assert.match(publicHtml, /复制配置/);

  const restrictedHtml = renderToStaticMarkup(
    React.createElement(distSectionMod.ReaderMcpConfigCard, {
      accessMode: "restricted",
      mcpEnabled: true,
      mcpEndpoint: publicEndpoint,
      readerMcpConfigJson: buildReaderMcpClientConfigJson(
        publicEndpoint.url!,
        "restricted",
      ),
      copiedTarget: "config",
      copyAnnouncement: "已复制读者侧 MCP 客户端配置",
      onCopy: () => {},
    }),
  );
  assert.match(restrictedHtml, /受限站 · 需 Bearer 令牌/);
  assert.match(restrictedHtml, /Bearer &lt;YOUR_API_TOKEN&gt;/);
  assert.match(restrictedHtml, /已复制配置/);
  assert.match(restrictedHtml, /已复制读者侧 MCP 客户端配置/);

  const disabledHtml = renderToStaticMarkup(
    React.createElement(distSectionMod.ReaderMcpConfigCard, {
      accessMode: "public",
      mcpEnabled: false,
      mcpEndpoint: publicEndpoint,
      readerMcpConfigJson: buildReaderMcpClientConfigJson(
        publicEndpoint.url!,
        "public",
      ),
      copiedTarget: null,
      copyAnnouncement: "",
      onCopy: () => {},
    }),
  );
  assert.match(disabledHtml, /MCP 已关闭/);
  assert.match(disabledHtml, /404/);

  const missingHtml = renderToStaticMarkup(
    React.createElement(distSectionMod.ReaderMcpConfigCard, {
      accessMode: "public",
      mcpEnabled: true,
      mcpEndpoint: resolveReaderMcpEndpoint(
        sampleSite({ currentPublicationId: null }),
      ),
      readerMcpConfigJson: "",
      copiedTarget: null,
      copyAnnouncement: "",
      onCopy: () => {},
    }),
  );
  assert.match(missingHtml, /需先发布并绑定可用访问入口/);
  assert.doesNotMatch(missingHtml, /data-testid="reader-mcp-config-json"/);
});

test("P3-T054 ApiTokenService & admin MCP config helpers handle accessScope and never persist raw tokens", async () => {
  const httpService = new HttpApiTokenService("http://console.test/api/v1");
  await withFetch(
    (call) => {
      assert.equal(call.method, "POST");
      assert.ok(call.headers["idempotency-key"]);
      assert.equal(
        (call.body as { accessScope?: string }).accessScope,
        "read_only",
      );
      return json(
        {
          token: "df_tok_secret_once",
          apiToken: {
            tokenId: "tok-1",
            organizationId: "org-1",
            userId: "user-1",
            userDisplayName: "Alice",
            name: "Readonly MCP",
            prefix: "df_tok_s",
            accessScope: "read_only",
            createdAt: "2026-12-11T00:00:00Z",
            expiresAt: "2027-03-11T00:00:00Z",
            revokedAt: null,
          },
        },
        201,
      );
    },
    async () => {
      const created = await httpService.create("org-1", {
        name: "Readonly MCP",
        userId: "user-1",
        expiresInDays: 90,
        accessScope: "read_only",
      });
      assert.equal(created.apiToken.accessScope, "read_only");
    },
  );

  // FixtureApiTokenService defaults to read_write and preserves read_only
  const fixture = new FixtureApiTokenService();
  const rw = await fixture.create("org-1", {
    name: "Default RW",
    userId: "user-1",
    expiresInDays: 90,
  });
  assert.equal(rw.apiToken.accessScope, "read_write");
  const ro = await fixture.create("org-1", {
    name: "RO MCP",
    userId: "user-1",
    expiresInDays: 30,
    accessScope: "read_only",
  });
  assert.equal(ro.apiToken.accessScope, "read_only");

  assert.equal(
    resolveAdminMcpEndpoint("https://console.example.com/"),
    "https://console.example.com/mcp/v1",
  );
  assert.equal(resolveAdminMcpEndpoint(), "<origin>/mcp/v1");

  const configJson = JSON.parse(
    buildAdminMcpClientConfigJson("https://console.example.com/mcp/v1"),
  );
  assert.deepEqual(configJson, {
    mcpServers: {
      "docfabric-admin": {
        url: "https://console.example.com/mcp/v1",
        headers: {
          Authorization: "Bearer <YOUR_API_TOKEN>",
        },
      },
    },
  });
});

test("P3-T054 ApiTokenScopeBadge & AdminMcpGuideSection SSR render collapsed/expanded states without token leakage", () => {
  const roBadge = renderToStaticMarkup(
    React.createElement(apiTokensMod.ApiTokenScopeBadge, {
      accessScope: "read_only",
    }),
  );
  assert.match(roBadge, /只读/);

  const rwBadge = renderToStaticMarkup(
    React.createElement(apiTokensMod.ApiTokenScopeBadge, {
      accessScope: "read_write",
    }),
  );
  assert.match(rwBadge, /读写/);

  const endpointUrl = "https://console.example.com/mcp/v1";
  const configJson = buildAdminMcpClientConfigJson(endpointUrl);

  const collapsedHtml = renderToStaticMarkup(
    React.createElement(apiTokensMod.AdminMcpGuideSection, {
      open: false,
      onToggle: () => {},
      endpointUrl,
      configJson,
      copiedTarget: null,
      announcement: "",
      onCopy: () => {},
    }),
  );
  assert.match(collapsedHtml, /管理侧 MCP 接入指引/);
  assert.match(collapsedHtml, /aria-expanded="false"/);
  assert.match(collapsedHtml, /展开指引/);
  assert.doesNotMatch(collapsedHtml, /data-testid="admin-mcp-guide-panel"/);

  const expandedHtml = renderToStaticMarkup(
    React.createElement(apiTokensMod.AdminMcpGuideSection, {
      open: true,
      onToggle: () => {},
      endpointUrl,
      configJson,
      copiedTarget: "config",
      announcement: "已复制管理侧 MCP 客户端配置",
      onCopy: () => {},
    }),
  );
  assert.match(expandedHtml, /aria-expanded="true"/);
  assert.match(expandedHtml, /收起指引/);
  assert.match(expandedHtml, /https:\/\/console\.example\.com\/mcp\/v1/);
  assert.match(expandedHtml, /Bearer &lt;YOUR_API_TOKEN&gt;/);
  assert.match(expandedHtml, /绝不自动批准修订/);
  assert.match(expandedHtml, /aria-live="polite"/);
  assert.match(expandedHtml, /已复制配置/);
  assert.match(expandedHtml, /已复制管理侧 MCP 客户端配置/);
});

test("P3-T054 source invariants, no new top-level tabs, and P2-E30 UI hygiene guard", () => {
  const distSrc = readAdminSrc(
    "components/sites/SiteSettingsDistributionSection.tsx",
  );
  assert.match(distSrc, /id="site-dist-mcp-enabled"/);
  assert.match(distSrc, /mcpEnabled !== basis\.value\.mcpEnabled/);
  assert.match(distSrc, /disabled=\{!writable \|\| saving\}/);
  assert.match(distSrc, /\[409,\s*412,\s*428\]/);
  assert.match(distSrc, /setConflict\(true\)/);
  assert.match(distSrc, /<pre[\s\S]*?tabIndex=\{0\}/);

  const siteMgmtSrc = readAdminSrc("components/sites/SiteManagementView.tsx");
  const tabsBlock = siteMgmtSrc.slice(
    siteMgmtSrc.indexOf("const SITE_TABS = ["),
    siteMgmtSrc.indexOf(
      "] as const;",
      siteMgmtSrc.indexOf("const SITE_TABS = ["),
    ),
  );
  assert.equal((tabsBlock.match(/id:\s*"/g) ?? []).length, 9);
  assert.match(siteMgmtSrc, /site=\{selected\.value\}/);

  const tokensSrc = readAdminSrc("components/identity/ApiTokensView.tsx");
  assert.match(tokensSrc, /RadioGroup/);
  assert.match(tokensSrc, /value="read_write"/);
  assert.match(tokensSrc, /value="read_only"/);
  assert.match(tokensSrc, /accessScope/);
  assert.match(tokensSrc, /<pre[\s\S]*?tabIndex=\{0\}/);
  assert.doesNotMatch(tokensSrc, /localStorage|sessionStorage/i);

  // Hygiene guard across repo & touched files
  const report = scanUiHygiene({ repoRoot });
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  for (const relPath of [
    "apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx",
    "apps/admin-web/src/components/sites/SiteManagementView.tsx",
    "apps/admin-web/src/components/identity/ApiTokensView.tsx",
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
