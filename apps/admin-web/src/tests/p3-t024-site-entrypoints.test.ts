import { FixtureSiteEntrypointService } from "../fixtures/services/siteServiceFixture.ts";
// P3-T024 — Site entrypoints, readable slug and the shared open-live-site
// closure. The console service only consumes the formal OpenAPI 0.72.0
// SiteEntrypoint/slug operations (strong ETag on slug, no invented URLs). Tests
// cover the wire shape, 409/412 problem mapping, the five visible states, the
// revoke / host-reuse rules in the offline fixture, permissions,
// 412 draft preservation and the 1440px/390px structural invariants the
// browser acceptance pass (P3-T025) will re-run. P3-T026 adds same-Site restore.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  HttpSiteEntrypointService,
  SiteEntrypointError,
  createEntrypointBody,
  describeSiteEntrypointProblem,
  entrypointDraftErrors,
  entrypointDraftFrom,
  entrypointLabel,
  entrypointStateLabel,
  exportBuildCommand,
  liveSiteDescriptor,
  siteSlugError,
  sortSiteEntrypoints,
  type Site,
  type SiteEntrypoint,
} from "../services/siteService.ts";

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
      traceId: "trace-1",
      ...(errors ? { errors } : {}),
    }),
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
}

function coreEntrypoint(
  overrides: Partial<SiteEntrypoint> = {},
): SiteEntrypoint {
  return {
    entrypointId: "ept-1",
    siteId: "site-1",
    projectId: "project-1",
    kind: "custom_domain",
    scheme: "https",
    host: "docs.example.com",
    basePath: "/docs",
    url: "https://docs.example.com/docs",
    runtimeId: "rt-1",
    runtimeName: "默认托管渲染器",
    runtimeKind: "managed_multi_site",
    runtimeState: "active",
    priority: 50,
    verified: false,
    isPrimary: false,
    state: "active",
    verificationToken: "verify-token",
    createdAt: "2026-11-20T01:00:00Z",
    verifiedAt: null,
    revokedAt: null,
    releasedAt: null,
    ...overrides,
  };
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
    servingReady: true,
    draft: {
      name: "帮助中心",
      description: "",
      basePath: "/",
      canonicalUrl: "https://draft.example.com",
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

test("P3-T024 service: entrypoint lifecycle uses the formal 0.72.0 operations", async () => {
  const service = new HttpSiteEntrypointService("http://console.test/api/v1");
  await withFetch(
    (call) => {
      if (call.method === "GET")
        return json({
          siteId: "site-1",
          projectId: "project-1",
          siteSlug: "help-center",
          items: [coreEntrypoint()],
        });
      if (call.method === "POST" && call.url.pathname.endsWith("/verify"))
        return json(coreEntrypoint({ verified: true, verifiedAt: "now" }));
      if (call.method === "POST" && call.url.pathname.endsWith("/set-primary"))
        return json(coreEntrypoint({ verified: true, isPrimary: true }));
      if (call.method === "POST" && call.url.pathname.endsWith("/revoke"))
        return json(
          coreEntrypoint({
            verified: true,
            state: "revoked",
            revokedAt: "now",
          }),
        );
      if (call.method === "POST")
        return json(coreEntrypoint(), 201, { ETag: '"ept-etag-1"' });
      return json(coreSite({ slug: "new-slug" }), 200, {
        ETag: '"site-etag-2"',
      });
    },
    async (calls) => {
      const list = await service.list("site-1");
      assert.equal(list.siteSlug, "help-center");
      assert.equal(calls[0].url.pathname, "/api/v1/sites/site-1/entrypoints");

      const created = await service.create("site-1", {
        kind: "custom_domain",
        scheme: "https",
        host: "docs.example.com",
        basePath: "/docs",
        setAsPrimary: false,
      });
      assert.equal(created.etag, '"ept-etag-1"');
      assert.equal(calls[1].method, "POST");
      const key = calls[1].headers["idempotency-key"];
      assert.ok(key && key.length >= 16, "create must send a strong key");
      assert.deepEqual(calls[1].body, {
        kind: "custom_domain",
        scheme: "https",
        host: "docs.example.com",
        basePath: "/docs",
        setAsPrimary: false,
      });

      const verified = await service.verify(
        "site-1",
        "ept-1",
        "http_challenge",
      );
      assert.equal(verified.verified, true);
      assert.equal(
        calls[2].url.pathname,
        "/api/v1/sites/site-1/entrypoints/ept-1/verify",
      );
      assert.deepEqual(calls[2].body, { mode: "http_challenge" });

      const primary = await service.setPrimary("site-1", "ept-1");
      assert.equal(primary.isPrimary, true);
      assert.equal(
        calls[3].url.pathname,
        "/api/v1/sites/site-1/entrypoints/ept-1/set-primary",
      );

      const revoked = await service.revoke("site-1", "ept-1");
      assert.equal(revoked.state, "revoked");
      assert.deepEqual(calls[4].body, { confirmed: true });

      const updated = await service.updateSlug(
        "site-1",
        "new-slug",
        '"site-etag-1"',
      );
      assert.equal(updated.etag, '"site-etag-2"');
      assert.equal(updated.value.slug, "new-slug");
      assert.equal(calls[5].method, "PATCH");
      assert.equal(calls[5].url.pathname, "/api/v1/sites/site-1/slug");
      assert.equal(calls[5].headers["if-match"], '"site-etag-1"');
      assert.deepEqual(calls[5].body, {
        slug: "new-slug",
      });
    },
  );
});

test("P3-T024 service: 401/403/404/409/412/422 problems map to actionable copy", async () => {
  const service = new HttpSiteEntrypointService("http://console.test/api/v1");
  for (const [status, code, expected] of [
    [401, "UNAUTHENTICATED", "登录已失效"],
    [403, "FORBIDDEN", "项目管理员或当前站点负责人"],
    [404, "NOT_FOUND", "不可见"],
    [409, "ENTRYPOINT_CONFLICT", "换一个 slug"],
    [409, "ENTRYPOINT_REVOKED", "已撤销"],
    [409, "ENTRYPOINT_NOT_VERIFIED", "已验证"],
    [409, "SITE_SLUG_EXISTS", "已有站点使用该 slug"],
    [409, "ARCHIVED", "已归档"],
    [412, "RESOURCE_CONFLICT", "本地输入已保留"],
  ] as const) {
    await withFetch(
      () => problem(status, code),
      async () => {
        await assert.rejects(service.list("site-1"), (failure: unknown) => {
          assert.ok(failure instanceof SiteEntrypointError);
          assert.equal(failure.status, status);
          assert.equal(failure.problem?.code, code);
          assert.match(
            describeSiteEntrypointProblem(
              failure.status,
              failure.problem?.code,
            ),
            new RegExp(expected),
          );
          return true;
        });
      },
    );
  }

  await withFetch(
    () =>
      problem(422, "VALIDATION_FAILED", [
        { pointer: "/host", code: "invalid" },
        { pointer: "/basePath", code: "invalid" },
        { pointer: "/runtimeId", code: "invalid" },
      ]),
    async () => {
      let failure: unknown = null;
      try {
        await service.create("site-1", { kind: "custom_domain", host: "" });
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof SiteEntrypointError);
      assert.match(
        describeSiteEntrypointProblem(
          422,
          failure.problem?.code,
          failure.problem?.errors?.[0]?.pointer,
        ),
        /域名或主机地址不合法/,
      );
      assert.match(
        describeSiteEntrypointProblem(422, failure.problem?.code, "/basePath"),
        /挂载路径不合法/,
      );
    },
  );
});

test("P3-T024 validation: slug and entrypoint drafts mirror Core normalization", () => {
  assert.equal(siteSlugError("help-center"), null);
  assert.match(siteSlugError("Help-Center") ?? "", /小写字母/);
  assert.match(siteSlugError("-help") ?? "", /连字符/);
  assert.match(siteSlugError("") ?? "", /请输入/);
  assert.match(siteSlugError("a".repeat(65)) ?? "", /64/);

  const missingHost = entrypointDraftErrors(
    entrypointDraftFrom({ kind: "custom_domain", host: "" }),
  );
  assert.match(missingHost.host ?? "", /请输入域名/);
  assert.match(
    entrypointDraftErrors(
      entrypointDraftFrom({ kind: "custom_domain", host: "HTTPS://DOCS" }),
    ).host ?? "",
    /只能包含小写字母/,
  );
  assert.match(
    entrypointDraftErrors(
      entrypointDraftFrom({
        kind: "external",
        host: "docs.example.com",
        basePath: "/docs/",
      }),
    ).basePath ?? "",
    /不能以斜杠结尾/,
  );
  assert.match(
    entrypointDraftErrors(
      entrypointDraftFrom({ kind: "managed_default", runtimeId: "" }),
    ).runtimeId ?? "",
    /选择要挂载的托管运行时/,
  );
  assert.deepEqual(
    createEntrypointBody(
      entrypointDraftFrom({
        kind: "managed_default",
        runtimeId: "rt-1",
        setAsPrimary: true,
        host: "ignored.example.com",
      }),
    ),
    { kind: "managed_default", runtimeId: "rt-1", setAsPrimary: true },
  );
  assert.deepEqual(
    createEntrypointBody(
      entrypointDraftFrom({
        kind: "custom_domain",
        scheme: "https",
        host: "docs.example.com",
        basePath: "/docs",
      }),
    ),
    {
      kind: "custom_domain",
      scheme: "https",
      host: "docs.example.com",
      basePath: "/docs",
      setAsPrimary: false,
    },
  );
});

test("P3-T024 live-site: five visible states and primaryEntrypoint ?? defaultEntrypoint", () => {
  const ready = liveSiteDescriptor(
    coreSite({
      primaryEntrypoint: {
        entrypointId: "ept-1",
        url: "https://docs.example.com/docs",
        scheme: "https",
        host: "docs.example.com",
        basePath: "/docs",
        kind: "custom_domain",
        runtimeId: "rt-1",
        runtimeName: "渲染器",
        runtimeKind: "managed_multi_site",
        verified: true,
      },
      defaultEntrypoint: {
        entrypointId: "ept-managed",
        url: "https://renderer.example.test/s/help-center",
        scheme: "https",
        host: "renderer.example.test",
        basePath: "/s/help-center",
        kind: "managed_default",
        runtimeId: "rt-1",
        runtimeName: "渲染器",
        runtimeKind: "managed_multi_site",
        verified: true,
      },
      servingReady: true,
    }),
  );
  assert.equal(ready.state, "ready");
  assert.equal(ready.disabled, false);
  assert.equal(ready.action, "open");
  assert.equal(ready.url, "https://docs.example.com/docs");
  assert.notEqual(
    ready.url,
    "https://draft.example.com",
    "canonicalUrl never routes",
  );

  // P3-T031: with no explicit primary, the derived platform address opens the
  // site instead of reporting a missing entrypoint.
  const platformOnly = liveSiteDescriptor(
    coreSite({
      primaryEntrypoint: null,
      defaultEntrypoint: {
        entrypointId: "ept-managed",
        url: "https://renderer.example.test/s/help-center",
        scheme: "https",
        host: "renderer.example.test",
        basePath: "/s/help-center",
        kind: "managed_default",
        runtimeId: "rt-1",
        runtimeName: "渲染器",
        runtimeKind: "managed_multi_site",
        verified: true,
      },
      servingReady: true,
    }),
  );
  assert.equal(platformOnly.state, "ready");
  assert.equal(platformOnly.url, "https://renderer.example.test/s/help-center");

  assert.equal(
    liveSiteDescriptor(coreSite({ currentPublicationId: null })).state,
    "unactivated",
  );
  assert.equal(
    liveSiteDescriptor(coreSite({ currentPublicationId: null })).hint,
    "尚无线上版本，请先在「发布」页签激活快照。",
  );
  assert.equal(
    liveSiteDescriptor(coreSite({ servingState: "deactivated" })).state,
    "deactivated",
  );
  const missing = liveSiteDescriptor(
    coreSite({ primaryEntrypoint: null, defaultEntrypoint: null }),
  );
  assert.equal(missing.state, "missing_entrypoint");
  assert.equal(missing.action, "entrypoints");
  const notReady = liveSiteDescriptor(
    coreSite({
      primaryEntrypoint: {
        entrypointId: "ept-1",
        url: "https://docs.example.com/docs",
        scheme: "https",
        host: "docs.example.com",
        basePath: "/docs",
        kind: "custom_domain",
        runtimeId: "rt-1",
        runtimeName: "渲染器",
        runtimeKind: "managed_multi_site",
        verified: true,
      },
      servingReady: false,
    }),
  );
  assert.equal(notReady.state, "not_ready");
  assert.equal(notReady.disabled, true);

  assert.equal(entrypointLabel("managed_default"), "默认托管入口");
  assert.equal(entrypointLabel("external"), "外部静态地址");
  assert.equal(
    entrypointStateLabel(coreEntrypoint({ verified: true, isPrimary: true })),
    "已验证 · 主入口",
  );
  assert.equal(
    entrypointStateLabel(coreEntrypoint({ state: "revoked" })),
    "已撤销",
  );
});

test("P3-T024 service: revoked entries sort below active primaries and never become primary", () => {
  const sorted = sortSiteEntrypoints([
    coreEntrypoint({ entrypointId: "revoked", state: "revoked" }),
    coreEntrypoint({
      entrypointId: "primary",
      isPrimary: true,
      verified: true,
      priority: 100,
    }),
    coreEntrypoint({ entrypointId: "pending", verified: false, priority: 50 }),
  ]);
  assert.deepEqual(
    sorted.map((item) => item.entrypointId),
    ["primary", "pending", "revoked"],
  );
});

test("P3-T024 fixture: revoke, host reuse refusal and primary atomicity", async () => {
  const service = new FixtureSiteEntrypointService();
  const list = await service.list("site-fixture-help");
  assert.equal(list.items.length, 4);
  assert.equal(
    list.items.filter((item) => item.state === "active" && item.isPrimary)
      .length,
    1,
  );

  await assert.rejects(
    service.create("site-fixture-help", {
      kind: "custom_domain",
      scheme: "https",
      host: "docs.example.com",
      basePath: "",
    }),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError &&
      failure.status === 409 &&
      failure.problem?.code === "ENTRYPOINT_CONFLICT",
  );
  // A revoked (host, basePath) stays reserved: no takeover through recreation.
  await assert.rejects(
    service.create("site-fixture-help", {
      kind: "custom_domain",
      scheme: "https",
      host: "old.example.com",
      basePath: "",
    }),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError && failure.status === 409,
  );
  await assert.rejects(
    service.create("site-fixture-help", {
      kind: "custom_domain",
      scheme: "https",
      host: "new.example.com",
      basePath: "",
      setAsPrimary: true,
    }),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError &&
      failure.status === 409 &&
      failure.problem?.code === "ENTRYPOINT_NOT_VERIFIED",
  );

  const created = await service.create("site-fixture-help", {
    kind: "custom_domain",
    scheme: "https",
    host: "new.example.com",
    basePath: "",
  });
  assert.equal(created.value.verified, false);
  assert.equal(created.value.isPrimary, false);

  const verified = await service.verify(
    "site-fixture-help",
    created.value.entrypointId,
    "manual_attest",
  );
  assert.equal(verified.verified, true);

  const primary = await service.setPrimary(
    "site-fixture-help",
    created.value.entrypointId,
  );
  assert.equal(primary.isPrimary, true);
  const afterPrimary = await service.list("site-fixture-help");
  assert.equal(
    afterPrimary.items.filter((item) => item.isPrimary).length,
    1,
    "setting a primary atomically clears the previous primary",
  );

  const revoked = await service.revoke(
    "site-fixture-help",
    created.value.entrypointId,
  );
  assert.equal(revoked.state, "revoked");
  assert.equal(revoked.isPrimary, false);
  await assert.rejects(
    service.verify(
      "site-fixture-help",
      created.value.entrypointId,
      "manual_attest",
    ),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError &&
      failure.status === 409 &&
      failure.problem?.code === "ENTRYPOINT_REVOKED",
  );
});

test("P3-T024 fixture: slug update is strong-ETag guarded and migrates the managed entry in place", async () => {
  const service = new FixtureSiteEntrypointService();
  const managedBefore = (await service.list("site-fixture-help")).items.find(
    (item) => item.kind === "managed_default",
  );
  assert.ok(managedBefore);
  await assert.rejects(
    service.updateSlug("site-fixture-help", "new-slug", '"stale"'),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError && failure.status === 412,
  );
  await assert.rejects(
    service.updateSlug(
      "site-fixture-help",
      "New-Slug",
      '"entrypoints-fixture-v1"',
    ),
    (failure: unknown) =>
      failure instanceof SiteEntrypointError && failure.status === 422,
  );

  const updated = await service.updateSlug(
    "site-fixture-help",
    "new-slug",
    '"entrypoints-fixture-v1"',
  );
  assert.equal(updated.value.slug, "new-slug");
  assert.equal(updated.etag, '"entrypoints-fixture-v2"');
  assert.equal(updated.value.servingReady, true);
  assert.match(updated.value.primaryEntrypoint?.url ?? "", /\/s\/new-slug$/);
  assert.equal(
    updated.value.defaultEntrypoint?.entrypointId,
    managedBefore?.entrypointId,
  );
  const list = await service.list("site-fixture-help");
  assert.equal(list.siteSlug, "new-slug");
  const after = list.items.find(
    (item) => item.entrypointId === managedBefore?.entrypointId,
  );
  assert.equal(after?.state, "active");
  assert.equal(after?.basePath, "/s/new-slug");
  assert.equal(after?.isPrimary, true);
  assert.equal(
    list.items.filter(
      (item) => item.kind === "managed_default" && item.state !== "released",
    ).length,
    1,
    "the rename must not revoke the old row or insert a second managed row",
  );
  // Publication identity never moves: only routing changed.
  assert.equal(updated.value.currentPublicationId, "pub-fixture-1");
  assert.equal(updated.value.currentSnapshotNo, 1);
});

test("P3-T024 permissions: read-only members and archived projects freeze every write", async () => {
  const readOnly = new FixtureSiteEntrypointService({ readOnly: true });
  assert.equal((await readOnly.list("site-fixture-help")).items.length, 4);
  for (const write of [
    () =>
      readOnly.create("site-fixture-help", {
        kind: "custom_domain",
        host: "blocked.example.com",
      }),
    () =>
      readOnly.verify(
        "site-fixture-help",
        "ept-fixture-custom",
        "manual_attest",
      ),
    () => readOnly.setPrimary("site-fixture-help", "ept-fixture-managed"),
    () => readOnly.revoke("site-fixture-help", "ept-fixture-custom"),
    () =>
      readOnly.updateSlug(
        "site-fixture-help",
        "blocked-slug",
        '"entrypoints-fixture-v1"',
      ),
  ]) {
    await assert.rejects(
      write(),
      (failure: unknown) =>
        failure instanceof SiteEntrypointError && failure.status === 403,
    );
  }

  const archived = new FixtureSiteEntrypointService({ archived: true });
  for (const write of [
    () =>
      archived.create("site-fixture-help", {
        kind: "custom_domain",
        host: "blocked.example.com",
      }),
    () =>
      archived.verify(
        "site-fixture-help",
        "ept-fixture-custom",
        "manual_attest",
      ),
    () =>
      archived.updateSlug(
        "site-fixture-help",
        "archived-slug",
        '"entrypoints-fixture-v1"',
      ),
  ]) {
    await assert.rejects(
      write(),
      (failure: unknown) =>
        failure instanceof SiteEntrypointError &&
        failure.status === 409 &&
        failure.problem?.code === "ARCHIVED",
    );
  }
});

test("P3-T024 view: entrypoints tab, slug 412 preservation and irreversible confirm", () => {
  const view = readAdminSrc("components/sites/SiteEntrypointsTab.tsx");
  const service = readAdminSrc("services/siteService.ts");

  for (const primitive of [
    "Section",
    "AsyncState",
    "StatusBadge",
    "OverlayFocusRestorer",
    "ConfirmAction",
  ]) {
    assert.ok(
      view.includes(primitive),
      `the entrypoints tab must reuse ${primitive}`,
    );
  }
  assert.match(view, /service\.updateSlug\(/);
  assert.match(view, /site\.etag/);
  assert.match(view, /siteSlugError/);
  assert.match(view, /createEntrypointBody/);
  assert.match(view, /service\.verify\(/);
  assert.match(view, /service\.setPrimary\(/);
  assert.match(view, /service\.revoke\(/);
  assert.match(view, /exportBuildCommand/);
  assert.match(exportBuildCommand("site-1"), /DOCFABRIC_RENDERER_MODE=export/);
  assert.match(exportBuildCommand("site-1"), /DOCFABRIC_SITE_ID=site-1/);
  assert.match(view, /showRevoked/);
  assert.match(view, /撤销后该入口立即失效/);
  assert.match(view, /其他站点不能绑定/);
  assert.match(view, /external_static|externalBound/);
  assert.match(view, /canWrite|writable/);
  assert.match(view, /OverlayFocusRestorer/);
  assert.match(view, /checkHealth/);
  assert.match(view, /runtimeWarning/);
  assert.match(view, /onCloseAutoFocus/);

  // 412 keeps local input: the conflict branch must not install a new slug.
  const saveSlugStart = view.indexOf("async function saveSlug");
  const saveSlugEnd = view.indexOf(
    "async function readLatestSite",
    saveSlugStart,
  );
  assert.ok(saveSlugStart > -1 && saveSlugEnd > saveSlugStart);
  const saveSlug = view.slice(saveSlugStart, saveSlugEnd);
  assert.match(saveSlug, /failure\.status === 412/);
  assert.match(saveSlug, /setSlugConflict\(true\)/);
  const conflictBranch = saveSlug.slice(
    saveSlug.indexOf("if (failure.status === 412)"),
  );
  assert.doesNotMatch(
    conflictBranch,
    /setSlugDraft\(/,
    "a 412 must preserve the local slug input",
  );
  assert.match(view, /重新载入最新版本（丢弃本地输入）/);

  assert.match(service, /"If-Match": etag/);
  assert.match(service, /"Idempotency-Key"/);
  assert.match(service, /\/sites\/\{siteId\}\/entrypoints/);
  assert.match(service, /\/sites\/\{siteId\}\/slug/);
  assert.match(service, /primaryEntrypoint/);
  assert.match(service, /servingReady/);
  assert.doesNotMatch(view, /window\.confirm/);
  assert.doesNotMatch(view, /fetch\(/);
  assert.doesNotMatch(
    view,
    /(?:site\.value\.draft|draft)\.canonicalUrl\b/,
    "entrypoint open/copy never uses the SEO canonicalUrl override",
  );
});

test("P3-T024 wiring: SITE_TABS order, settings copy and all four open-live touchpoints", () => {
  const management = readAdminSrc("components/sites/SiteManagementView.tsx");
  const tabs = management.slice(
    management.indexOf("const SITE_TABS"),
    management.indexOf("type SiteTabId"),
  );
  assert.match(
    tabs,
    /id: "access"[\s\S]*id: "entrypoints", label: "域名与入口", icon: "language"[\s\S]*id: "settings"/,
  );
  assert.match(management, /SEO 规范链接覆写（可选）/);
  assert.match(management, /留空则自动使用主访问入口地址/);
  assert.match(management, /<SiteEntrypointsTab/);
  assert.match(management, /onOpenPublicationTab/);
  assert.match(management, /initialSiteTab/);
  assert.match(
    readAdminSrc("components/overview/ProjectOverviewView.tsx"),
    /siteTab=entrypoints/,
  );

  for (const file of [
    "components/sites/SiteManagementView.tsx",
    "components/overview/ProjectOverviewView.tsx",
    "components/sites/SitePublicationTab.tsx",
  ]) {
    assert.match(
      readAdminSrc(file),
      /<OpenLiveSiteButton/,
      `${file} must use the shared OpenLiveSiteButton`,
    );
  }
  for (const file of [
    "components/sites/PublicationActivationPanel.tsx",
    "components/sites/PublicationHistoryPanel.tsx",
  ]) {
    assert.match(
      readAdminSrc(file),
      /<OpenLiveSiteButton/,
      `${file} must reuse the same primitive in success feedback`,
    );
  }

  const button = readAdminSrc("components/sites/OpenLiveSiteButton.tsx");
  assert.match(button, /target="_blank"/);
  assert.match(button, /rel="noopener noreferrer"/);
  assert.match(button, /primaryEntrypoint/);
  assert.doesNotMatch(button, /\.canonicalUrl\b/);
  assert.match(button, /runtimeWarning/);
  assert.match(button, /访问真实站点/);
});

test("P3-T024 layout: 1440px and 390px have no fixed overflow-prone widths", () => {
  for (const file of [
    "components/sites/SiteEntrypointsTab.tsx",
    "components/sites/OpenLiveSiteButton.tsx",
    "components/sites/SiteManagementView.tsx",
    "components/overview/ProjectOverviewView.tsx",
    "components/sites/SitePublicationTab.tsx",
    "components/sites/PublicationActivationPanel.tsx",
    "components/sites/PublicationHistoryPanel.tsx",
  ]) {
    const source = readAdminSrc(file);
    assert.match(source, /min-w-0/, `${file} needs shrinkable columns`);
    assert.match(source, /flex-wrap/, `${file} needs wrapping action rows`);
    assert.doesNotMatch(
      source,
      /(?:w|min-w)-\[[0-9]{3,}px\]/,
      `${file} must not pin a >390px fixed width`,
    );
  }
  const tab = readAdminSrc("components/sites/SiteEntrypointsTab.tsx");
  assert.match(tab, /overflow-x-auto/);
  assert.match(tab, /break-all/);
  assert.match(tab, /sm:grid-cols-2/);
  assert.match(tab, /xl:grid-cols-2/);
});
