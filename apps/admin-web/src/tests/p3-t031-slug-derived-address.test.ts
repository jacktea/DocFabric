import { FixtureSiteEntrypointService } from "../fixtures/services/siteServiceFixture.ts";
// P3-T031 — Admin 「slug 即地址」 interaction and derived-address acceptance.
//
// Since 0.75.0 the platform address is `f(routing_mode, publicBaseUrl, slug)`:
// at most one `managed_default` row per Site, migrated in place by a slug
// rename or `setSiteDefaultRuntime`, always active+verified and without a
// revoke/restore/release/verify lifecycle. The console previews the derived
// address, keeps the platform row read-only (copy + set-primary), preserves the
// full tenant lifecycle and uses `primaryEntrypoint ?? defaultEntrypoint` for
// open/share. Tests cover the derivation mirror, the new wire shape, fixture
// first-binding/rebind/conflict behavior and the structural 1440px/390px
// invariants; the live browser pass lives in the real-stack E2E batch.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  HttpSiteEntrypointService,
  SiteEntrypointError,
  derivePlatformAddress,
  describeSiteEntrypointProblem,
  liveSiteDescriptor,
  siteEntryAddress,
  type Site,
} from "../services/siteService.ts";
import { FIXTURE_SITE_RUNTIMES } from "../fixtures/services/siteRuntimeServiceFixture.ts";
import type { SiteRuntime } from "../services/siteRuntimeService.ts";

const adminSrcRoot = path.resolve(import.meta.dirname, "..");

function readAdminSrc(relative: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relative), "utf8");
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

function coreSite(overrides: Partial<Site> = {}): Site {
  return {
    siteId: "site-1",
    projectId: "project-1",
    ownerUserId: "user-owner",
    ownerDisplayName: "负责人",
    lifecycle: "active",
    servingState: "serving",
    currentPublicationId: "pub-1",
    currentSnapshotNo: 3,
    slug: "help-center",
    primaryEntrypoint: null,
    defaultEntrypoint: {
      entrypointId: "ept-managed",
      url: "https://renderer.example.test/s/help-center",
      scheme: "https",
      host: "renderer.example.test",
      basePath: "/s/help-center",
      kind: "managed_default",
      runtimeId: "rt-1",
      runtimeName: "默认托管渲染器",
      runtimeKind: "managed_multi_site",
      verified: true,
    },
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
      principalId: "user-owner",
      organizationId: "org-1",
      projectId: "project-1",
      spaceId: null,
      role: "administrator",
    },
    ...overrides,
  };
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
      (value, key) => (headers[key] = value),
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

const SUBDOMAIN_RUNTIME: SiteRuntime = {
  ...FIXTURE_SITE_RUNTIMES[0],
  runtimeId: "rt-fixture-sub",
  name: "子域名渲染器",
  publicBaseUrl: "https://docs.example.test",
  routingMode: "subdomain",
  isDefault: false,
  siteCount: 1,
};

const DISABLED_RUNTIME: SiteRuntime = {
  ...FIXTURE_SITE_RUNTIMES[0],
  runtimeId: "rt-fixture-disabled",
  name: "停用渲染器",
  state: "disabled",
};

const FIXTURE_RUNTIMES: SiteRuntime[] = [
  ...FIXTURE_SITE_RUNTIMES,
  SUBDOMAIN_RUNTIME,
  DISABLED_RUNTIME,
];

test("P3-T031 derive: path and subdomain addresses mirror backend deriveManagedEntrypoint", () => {
  const pathAddress = derivePlatformAddress(
    { routingMode: "path", publicBaseUrl: "http://localhost:4321" },
    "help-center",
  );
  assert.deepEqual(pathAddress, {
    scheme: "http",
    host: "localhost:4321",
    basePath: "/s/help-center",
    url: "http://localhost:4321/s/help-center",
  });

  // A runtime public base path is preserved before the /s/{slug} segment.
  const prefixed = derivePlatformAddress(
    { routingMode: "path", publicBaseUrl: "https://docs.example.com/kb/" },
    "help-center",
  );
  assert.deepEqual(prefixed, {
    scheme: "https",
    host: "docs.example.com",
    basePath: "/kb/s/help-center",
    url: "https://docs.example.com/kb/s/help-center",
  });

  const subdomain = derivePlatformAddress(
    {
      routingMode: "subdomain",
      publicBaseUrl: "https://docs.example.test:8443",
    },
    "help-center",
  );
  assert.deepEqual(subdomain, {
    scheme: "https",
    host: "help-center.docs.example.test:8443",
    basePath: "",
    url: "https://help-center.docs.example.test:8443",
  });

  assert.equal(
    derivePlatformAddress(
      { routingMode: "path", publicBaseUrl: "http://x" },
      "",
    ),
    null,
    "an empty slug has no derived address",
  );
  assert.equal(
    derivePlatformAddress(
      { routingMode: "path", publicBaseUrl: "http://x" },
      "Not-A-Slug",
    ),
    null,
    "the preview never invents an address for an invalid slug",
  );
  assert.equal(
    derivePlatformAddress(
      { routingMode: "path", publicBaseUrl: "not a url" },
      "help-center",
    ),
    null,
  );
});

test("P3-T031 address: primaryEntrypoint wins over defaultEntrypoint, derived address otherwise", () => {
  const site = coreSite({
    primaryEntrypoint: {
      entrypointId: "ept-custom",
      url: "https://docs.example.com/docs",
      scheme: "https",
      host: "docs.example.com",
      basePath: "/docs",
      kind: "custom_domain",
      runtimeId: "rt-1",
      runtimeName: "默认托管渲染器",
      runtimeKind: "managed_multi_site",
      verified: true,
    },
  });
  assert.equal(siteEntryAddress(site), "https://docs.example.com/docs");
  assert.equal(
    siteEntryAddress({ ...site, primaryEntrypoint: null }),
    "https://renderer.example.test/s/help-center",
    "a revoked primary falls back to the platform address",
  );
  assert.equal(
    siteEntryAddress({
      primaryEntrypoint: null,
      defaultEntrypoint: null,
    }),
    "",
  );
  // Core's servingReady is computed from the explicit primary; when the
  // primary is revoked the derived platform row still serves, so the fallback
  // must not surface a false "not ready" state.
  const fallback = liveSiteDescriptor(
    coreSite({ primaryEntrypoint: null, servingReady: false }),
  );
  assert.equal(fallback.state, "ready");
  assert.equal(fallback.action, "open");
  assert.equal(fallback.url, "https://renderer.example.test/s/help-center");
});

test("P3-T031 problems: managed lifecycle and address conflicts expose the right exits", () => {
  assert.match(
    describeSiteEntrypointProblem(409, "ENTRYPOINT_MANAGED_DERIVED"),
    /由站点 slug 与运行时派生/,
  );
  assert.match(
    describeSiteEntrypointProblem(409, "ENTRYPOINT_MANAGED_DERIVED"),
    /没有撤销、还原、彻底删除或验证生命周期/,
  );
  const conflict = describeSiteEntrypointProblem(409, "ENTRYPOINT_CONFLICT");
  assert.match(conflict, /换一个 slug/);
  assert.match(conflict, /切换到其他运行时/);
  assert.match(
    describeSiteEntrypointProblem(409, "SITE_SLUG_EXISTS"),
    /同一组织内已有站点使用该 slug/,
  );
});

test("P3-T031 service: setDefaultRuntime PUTs runtimeId with a strong If-Match and returns the Site", async () => {
  const service = new HttpSiteEntrypointService("http://console.test/api/v1");
  await withFetch(
    () =>
      json(
        coreSite({
          defaultEntrypoint: {
            ...coreSite().defaultEntrypoint!,
            host: "help-center.docs.example.test",
            basePath: "",
            url: "https://help-center.docs.example.test",
          },
        }),
        200,
        { ETag: '"site-etag-2"' },
      ),
    async (calls) => {
      const updated = await service.setDefaultRuntime(
        "site-1",
        "rt-2",
        '"site-etag-1"',
      );
      assert.equal(calls[0].method, "PUT");
      assert.equal(
        calls[0].url.pathname,
        "/api/v1/sites/site-1/default-runtime",
      );
      assert.equal(calls[0].headers["if-match"], '"site-etag-1"');
      assert.deepEqual(calls[0].body, { runtimeId: "rt-2" });
      assert.equal(updated.etag, '"site-etag-2"');
      assert.equal(
        updated.value.defaultEntrypoint?.url,
        "https://help-center.docs.example.test",
      );
    },
  );
});

test("P3-T031 service: setDefaultRuntime refuses missing/weak ETags and maps 409/412", async () => {
  const service = new HttpSiteEntrypointService("http://console.test/api/v1");
  for (const etag of [null, 'W/"weak"']) {
    await withFetch(
      () => json(coreSite(), 200, etag ? { ETag: etag } : {}),
      async () => {
        await assert.rejects(
          service.setDefaultRuntime("site-1", "rt-2", '"site-etag-1"'),
          /Invalid site default runtime response/,
        );
      },
    );
  }
  for (const [status, code] of [
    [409, "ENTRYPOINT_CONFLICT"],
    [412, "RESOURCE_CONFLICT"],
    [422, "VALIDATION_FAILED"],
  ] as const) {
    await withFetch(
      () =>
        new Response(
          JSON.stringify({
            type: `urn:docfabric:problem:${code.toLowerCase()}`,
            title: "Request failed",
            status,
            code,
            traceId: "trace-1",
          }),
          { status, headers: { "Content-Type": "application/problem+json" } },
        ),
      async () => {
        await assert.rejects(
          service.setDefaultRuntime("site-1", "rt-2", '"site-etag-1"'),
          (failure: unknown) => {
            assert.ok(failure instanceof SiteEntrypointError);
            assert.equal(failure.status, status);
            assert.equal(failure.problem?.code, code);
            return true;
          },
        );
      },
    );
  }
});

test("P3-T031 fixture: setDefaultRuntime rebinds the same managed row in place and keeps the primary", async () => {
  const service = new FixtureSiteEntrypointService({
    runtimes: FIXTURE_RUNTIMES,
  });
  const before = (await service.list("site-fixture-help")).items.find(
    (item) => item.kind === "managed_default",
  );
  assert.ok(before);

  await assert.rejects(
    service.setDefaultRuntime("site-fixture-help", "rt-fixture-sub", '"stale"'),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError && failure.status === 412,
  );
  await assert.rejects(
    service.setDefaultRuntime(
      "site-fixture-help",
      "rt-fixture-static",
      '"entrypoints-fixture-v1"',
    ),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError &&
      failure.status === 422 &&
      failure.problem?.code === "VALIDATION_FAILED",
    "an external_static runtime cannot host a platform address",
  );
  await assert.rejects(
    service.setDefaultRuntime(
      "site-fixture-help",
      "rt-fixture-disabled",
      '"entrypoints-fixture-v1"',
    ),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError && failure.status === 422,
  );

  const updated = await service.setDefaultRuntime(
    "site-fixture-help",
    "rt-fixture-sub",
    '"entrypoints-fixture-v1"',
  );
  assert.equal(updated.etag, '"entrypoints-fixture-v2"');
  assert.equal(
    updated.value.defaultEntrypoint?.entrypointId,
    before.entrypointId,
    "the rebind must reuse the same managed row",
  );
  assert.equal(
    updated.value.defaultEntrypoint?.url,
    "https://help-center.docs.example.test",
  );
  assert.equal(updated.value.defaultEntrypoint?.basePath, "");
  assert.equal(updated.value.defaultEntrypoint?.runtimeName, "子域名渲染器");
  assert.equal(
    updated.value.defaultEntrypoint?.url,
    "https://help-center.docs.example.test",
  );
  const list = await service.list("site-fixture-help");
  const after = list.items.find(
    (item) => item.entrypointId === before.entrypointId,
  );
  assert.equal(after?.runtimeId, "rt-fixture-sub");
  assert.equal(after?.isPrimary, true);
  assert.equal(
    list.items.filter(
      (item) => item.kind === "managed_default" && item.state !== "released",
    ).length,
    1,
    "rebinding must not create a second managed row",
  );
});

test("P3-T031 fixture: first binding creates one managed row; a second managed row is rejected", async () => {
  const service = new FixtureSiteEntrypointService({
    entrypoints: [],
    runtimes: FIXTURE_RUNTIMES,
  });
  const created = await service.setDefaultRuntime(
    "site-fixture-help",
    "rt-fixture-sub",
    '"entrypoints-fixture-v1"',
  );
  assert.equal(created.value.defaultEntrypoint?.entrypointId, "ept-fixture-1");
  const list = await service.list("site-fixture-help");
  const managed = list.items.find((item) => item.kind === "managed_default");
  assert.ok(managed);
  assert.equal(
    managed.isPrimary,
    true,
    "the first platform row becomes primary",
  );
  assert.equal(managed.state, "active");
  assert.equal(managed.verified, true);

  await assert.rejects(
    service.create("site-fixture-help", {
      kind: "managed_default",
      runtimeId: "rt-fixture-sub",
    }),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError &&
      failure.status === 409 &&
      failure.problem?.code === "ENTRYPOINT_MANAGED_DERIVED",
  );
});

test("P3-T031 fixture: managed rows reject release; tenant rows keep the full lifecycle", async () => {
  const service = new FixtureSiteEntrypointService({
    runtimes: FIXTURE_RUNTIMES,
  });
  await assert.rejects(
    service.release(
      "site-fixture-help",
      "ept-fixture-managed",
      "localhost:4321/s/help-center",
    ),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError &&
      failure.status === 409 &&
      failure.problem?.code === "ENTRYPOINT_MANAGED_DERIVED",
  );

  const tenant = await service.create("site-fixture-help", {
    kind: "custom_domain",
    scheme: "https",
    host: "tenant.example.com",
    basePath: "/kb",
  });
  await service.verify(
    "site-fixture-help",
    tenant.value.entrypointId,
    "manual_attest",
  );
  await service.setPrimary("site-fixture-help", tenant.value.entrypointId);
  const revoked = await service.revoke(
    "site-fixture-help",
    tenant.value.entrypointId,
  );
  assert.equal(revoked.state, "revoked");
  const restored = await service.restore(
    "site-fixture-help",
    tenant.value.entrypointId,
  );
  assert.equal(restored.value.verified, false);
  assert.match(restored.value.verificationToken ?? "", /^dfv_/);
  // Restore returns a tenant row to 待验证; release is only reachable from
  // revoked, so re-verify then revoke once more.
  await service.verify(
    "site-fixture-help",
    tenant.value.entrypointId,
    "manual_attest",
  );
  await service.revoke("site-fixture-help", tenant.value.entrypointId);
  await service.release(
    "site-fixture-help",
    tenant.value.entrypointId,
    "tenant.example.com/kb",
  );
  const final = (await service.list("site-fixture-help")).items.find(
    (item) => item.entrypointId === tenant.value.entrypointId,
  );
  assert.equal(final?.state, "released");
});

test("P3-T031 view: slug preview, read-only platform row, runtime switch and tenant-only history", () => {
  const view = readAdminSrc("components/sites/SiteEntrypointsTab.tsx");
  const service = readAdminSrc("services/siteService.ts");

  // Slug card: live derivation + "save migrates the address" copy.
  assert.match(view, /derivePlatformAddress/);
  assert.match(view, /data-testid="site-platform-address-preview"/);
  assert.match(view, /保存后的平台地址预览/);
  assert.match(view, /保存 slug 即迁移平台地址，旧地址立即失效/);
  assert.match(view, /旧地址 \{savedPlatformAddress\} 将在保存后立即失效/);

  // Runtime switch is the new operation, not the retired create-a-managed flow.
  assert.match(view, /async function switchDefaultRuntime/);
  assert.match(view, /service\.setDefaultRuntime\(/);
  assert.match(view, /切换运行时将直接迁移平台地址/);
  assert.doesNotMatch(view, /openCreate\("runtime"/);
  assert.doesNotMatch(view, /新建默认入口到所选运行时/);
  assert.doesNotMatch(view, /切换运行时会新增该运行时下的默认入口/);
  assert.doesNotMatch(view, /syncDefaultEntrypoint/);
  assert.doesNotMatch(service, /syncDefaultEntrypoint: true/);

  // The platform row is read-only: verify and revoke only render for tenant rows.
  assert.ok(
    [...view.matchAll(/item\.kind !== "managed_default"/g)].length >= 2,
    "managed rows must be excluded from verify and revoke actions",
  );
  assert.doesNotMatch(view, /还原后立即恢复服务/);
  assert.doesNotMatch(view, /不可逆撤销旧默认入口/);
  assert.doesNotMatch(view, /域名不可复用/);
  const revokedFilter = view.slice(
    view.indexOf("const revokedEntries"),
    view.indexOf("const releasedEntries"),
  );
  assert.match(revokedFilter, /kind !== "managed_default"/);
  const releasedFilter = view.slice(
    view.indexOf("const releasedEntries"),
    view.indexOf("const externalEntry"),
  );
  assert.match(releasedFilter, /kind !== "managed_default"/);

  // Tenant lifecycle is still present.
  for (const call of [
    /service\.verify\(/,
    /service\.setPrimary\(/,
    /service\.revoke\(/,
    /service\.restore\(/,
    /service\.release\(/,
    /HTTP 校验/,
    /管理员确认/,
    /撤销…/,
    /还原…/,
    /彻底删除…/,
  ])
    assert.match(view, call);
  assert.match(view, /还原后为待验证|会回到「待验证」/);

  // 412 recovery keeps the draft and the runtime switch shares the same panel.
  assert.match(view, /ConflictReloadActions/);
  assert.match(view, /重新载入最新版本（丢弃本地输入）/);
  assert.match(view, /runtimeConflict/);

  // The share/open primitive and list/detail surfaces read the derived fallback.
  assert.match(
    readAdminSrc("components/sites/OpenLiveSiteButton.tsx"),
    /liveSiteDescriptor/,
  );
  assert.match(
    readAdminSrc("components/sites/OpenLiveSiteButton.tsx"),
    /defaultEntrypoint/,
  );
  assert.doesNotMatch(
    readAdminSrc("components/sites/OpenLiveSiteButton.tsx"),
    /\.canonicalUrl\b/,
  );
  assert.match(service, /export function siteEntryAddress/);
  assert.match(
    readAdminSrc("components/sites/SiteManagementView.tsx"),
    /siteEntryAddress/,
  );
  assert.match(
    readAdminSrc("components/overview/ProjectOverviewView.tsx"),
    /siteEntryAddress/,
  );

  // New service route/operation.
  assert.match(
    service,
    /SITE_DEFAULT_RUNTIME_ROUTE = "\/sites\/\{siteId\}\/default-runtime"/,
  );
  assert.match(service, /this\.client\.PUT\(/);
});

test("P3-T031 layout: entrypoints tab wraps at 1440px and 390px", () => {
  const view = readAdminSrc("components/sites/SiteEntrypointsTab.tsx");
  assert.match(view, /min-w-0/);
  assert.match(view, /flex-wrap/);
  assert.match(view, /break-all/);
  assert.doesNotMatch(
    view,
    /(?:w|min-w)-\[[0-9]{3,}px\]/,
    "no fixed >390px width in the entrypoints tab",
  );
  const actions = view.slice(
    view.indexOf("{activeEntries.map"),
    view.indexOf("{revokedEntries.length"),
  );
  assert.match(actions, /flex-wrap/);
  const slugCard = view.slice(
    view.indexOf("站点 slug"),
    view.indexOf("平台默认运行时"),
  );
  assert.match(slugCard, /break-all/);
});
