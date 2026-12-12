import { FixtureSiteRuntimeService } from "../fixtures/services/siteRuntimeServiceFixture.ts";
import { loadDemoServices } from "../services/demoServices.ts";
// P3-T023 — Organization SiteRuntimes console service and view invariants.
//
// The console service consumes only the formal OpenAPI 0.72.0 organization
// SiteRuntime operations. Tests cover the wire shape (strong ETag / If-Match /
// Idempotency-Key / health proxy), the member-facing mask, the 412 rule that
// keeps an editor draft intact, the offline fixture's authority parity, and
// the structural invariants the browser acceptance pass (P3-T025) will re-run
// at 1440px/390px.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  HttpSiteRuntimeService,
  SiteRuntimeError,
  createBodyFromDraft,
  describeRuntimeHealth,
  describeSiteRuntimeProblem,
  isStrongETag,
  maskSiteRuntimeForViewer,
  normalizeSiteRuntimeUrl,
  publicBaseUrlError,
  runtimeDraftFrom,
  runtimeFieldErrorsFromProblem,
  updateBodyFromDraft,
  visibleInternalUrl,
  type SiteRuntime,
  type SiteRuntimeDraft,
} from "../services/siteRuntimeService.ts";
import { ORG_NAV_ITEMS } from "../fixtures/mockData.ts";

await loadDemoServices();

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

function coreRuntime(overrides: Partial<SiteRuntime> = {}): SiteRuntime {
  return {
    runtimeId: "rt-default",
    organizationId: "org-1",
    name: "默认托管渲染器",
    kind: "managed_multi_site",
    publicBaseUrl: "http://localhost:4321",
    routingMode: "path",
    internalUrl: "http://127.0.0.1:4321",
    isDefault: true,
    state: "active",
    siteCount: 2,
    createdAt: "2026-11-19T08:00:00Z",
    updatedAt: "2026-11-20T00:00:00Z",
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
    // openapi-fetch builds one `Request` and calls fetch(request) without init;
    // read method/headers/body from the Request representation when present.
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

test("P3-T023 service: list/get read the formal Organization SiteRuntime operations with a strong ETag", async () => {
  const service = new HttpSiteRuntimeService("http://console.test/api/v1");
  await withFetch(
    (call) => {
      if (call.url.pathname.endsWith("/site-runtimes"))
        return json({
          organizationId: "org-1",
          items: [
            coreRuntime(),
            coreRuntime({
              runtimeId: "rt-static",
              name: "外部静态站点 CDN",
              kind: "external_static",
              publicBaseUrl: "https://docs.example.com",
              internalUrl: null,
              isDefault: false,
              siteCount: 1,
            }),
          ],
        });
      return json(coreRuntime(), 200, { ETag: '"rt-etag-1"' });
    },
    async (calls) => {
      const list = await service.list("org-1");
      assert.equal(list.organizationId, "org-1");
      assert.equal(list.items.length, 2);
      assert.equal(list.items[0].internalUrl, "http://127.0.0.1:4321");
      assert.equal(calls[0].method, "GET");
      assert.equal(
        calls[0].url.pathname,
        "/api/v1/organizations/org-1/site-runtimes",
      );

      const tagged = await service.get("org-1", "rt-default");
      assert.equal(tagged.etag, '"rt-etag-1"');
      assert.equal(tagged.runtime.runtimeId, "rt-default");
      assert.equal(
        calls[1].url.pathname,
        "/api/v1/organizations/org-1/site-runtimes/rt-default",
      );
    },
  );
});

test("P3-T023 service: create sends Idempotency-Key and update keeps exact If-Match", async () => {
  const service = new HttpSiteRuntimeService("http://console.test/api/v1");
  const draft: SiteRuntimeDraft = {
    ...runtimeDraftFrom(coreRuntime()),
    name: "新托管运行时",
    publicBaseUrl: "https://help.example.com",
    internalUrl: "http://10.0.0.8:4321",
    isDefault: false,
  };
  await withFetch(
    (call) => {
      if (call.method === "POST")
        return json(coreRuntime({ runtimeId: "rt-new" }), 201, {
          ETag: '"rt-new-1"',
        });
      return json(coreRuntime({ name: "重命名运行时" }), 200, {
        ETag: '"rt-default-2"',
      });
    },
    async (calls) => {
      const created = await service.create("org-1", createBodyFromDraft(draft));
      assert.equal(created.etag, '"rt-new-1"');
      assert.equal(calls[0].method, "POST");
      assert.equal(
        calls[0].url.pathname,
        "/api/v1/organizations/org-1/site-runtimes",
      );
      const key = calls[0].headers["idempotency-key"];
      assert.ok(key, "create must send Idempotency-Key");
      assert.ok(key.length >= 16, "Idempotency-Key must have enough entropy");
      assert.equal(
        (calls[0].body as { kind: string }).kind,
        "managed_multi_site",
      );

      const updated = await service.update(
        "org-1",
        "rt-default",
        '"rt-etag-1"',
        updateBodyFromDraft(
          { ...runtimeDraftFrom(coreRuntime()), name: "重命名运行时" },
          coreRuntime(),
        ),
      );
      assert.equal(updated.etag, '"rt-default-2"');
      assert.equal(calls[1].method, "PATCH");
      assert.equal(calls[1].headers["if-match"], '"rt-etag-1"');
      assert.deepEqual(calls[1].body, { name: "重命名运行时" });
    },
  );
});

test("P3-T023 service: 401/403/404/409/412/422/428 map to actionable problem copy", async () => {
  const service = new HttpSiteRuntimeService("http://console.test/api/v1");
  for (const [status, code, expected] of [
    [401, "UNAUTHENTICATED", "登录已失效"],
    [403, "FORBIDDEN", "只有组织管理员"],
    [404, "NOT_FOUND", "不可见"],
    [409, "DEFAULT_RUNTIME_REQUIRED", "仍有托管站点依赖"],
    [412, "RESOURCE_CONFLICT", "本地输入已保留"],
    [428, "PRECONDITION_REQUIRED", "缺少运行时版本前置条件"],
  ] as const) {
    await withFetch(
      () => problem(status, code),
      async () => {
        await assert.rejects(
          service.get("org-1", "rt-default"),
          (failure: unknown) => {
            assert.ok(failure instanceof SiteRuntimeError);
            assert.equal(failure.status, status);
            assert.match(
              describeSiteRuntimeProblem(failure.status, failure.problem?.code),
              new RegExp(expected),
            );
            return true;
          },
        );
      },
    );
  }

  await withFetch(
    () =>
      problem(422, "VALIDATION_FAILED", [
        { pointer: "/publicBaseUrl", code: "invalid" },
        { pointer: "/internalUrl", code: "invalid" },
      ]),
    async () => {
      let failure: unknown = null;
      try {
        await service.update("org-1", "rt-default", '"rt-etag-1"', {
          publicBaseUrl: "not-a-url",
        });
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof SiteRuntimeError);
      assert.equal(failure.status, 422);
      const fields = runtimeFieldErrorsFromProblem(failure.problem);
      assert.match(fields.publicBaseUrl ?? "", /对外基址不合法/);
      assert.match(fields.internalUrl ?? "", /内网地址未通过校验/);
    },
  );
});

test("P3-T023 service: health-check is a Core-side probe and never targets internalUrl from the browser", async () => {
  const service = new HttpSiteRuntimeService("http://console.test/api/v1");
  await withFetch(
    (call) => {
      assert.equal(call.method, "POST");
      return json({
        runtimeId: "rt-probe",
        organizationId: "org-1",
        status: "healthy",
        latencyMs: 18,
        rendererMode: "multi-site",
        version: "0.72.0",
        checkedAt: "2026-11-20T06:00:00Z",
        diagnosticCode: null,
      });
    },
    async (calls) => {
      const result = await service.checkHealth("org-1", "rt-probe");
      assert.equal(result.status, "healthy");
      assert.equal(result.latencyMs, 18);
      assert.equal(
        calls[0].url.pathname,
        "/api/v1/organizations/org-1/site-runtimes/rt-probe/health-check",
      );
      assert.equal(calls.length, 1, "only one Core request is made");
      assert.notEqual(calls[0].url.host, "127.0.0.1:4321");
      assert.match(describeRuntimeHealth(result).label, /在线 · 18 ms/);
    },
  );
});

test("P3-T023 mask: non-administrators never see internalUrl, even from an unmasked payload", () => {
  const runtime = coreRuntime();
  assert.equal(maskSiteRuntimeForViewer(runtime, false).internalUrl, null);
  assert.equal(visibleInternalUrl(runtime, false), null);
  assert.equal(
    maskSiteRuntimeForViewer(runtime, true).internalUrl,
    runtime.internalUrl,
  );
  assert.equal(visibleInternalUrl(runtime, true), runtime.internalUrl);
  assert.ok(isStrongETag('"digest"'));
  assert.ok(!isStrongETag('W/"weak"'));
  assert.ok(!isStrongETag("*"));
});

test("P3-T023 fixture: read-only members get masked reads and 403 writes", async () => {
  const service = new FixtureSiteRuntimeService({ readOnly: true });
  const list = await service.list("org-1");
  assert.ok(list.items.every((runtime) => runtime.internalUrl === null));
  const tagged = await service.get("org-1", "rt-fixture-default");
  assert.equal(tagged.runtime.internalUrl, null);
  await assert.rejects(
    service.create("org-1", {
      name: "不应该创建",
      kind: "managed_multi_site",
      publicBaseUrl: "https://help.example.com",
    }),
    (failure: unknown) =>
      failure instanceof SiteRuntimeError && failure.status === 403,
  );
  await assert.rejects(
    service.update("org-1", "rt-fixture-default", tagged.etag, {
      name: "不应该保存",
    }),
    (failure: unknown) =>
      failure instanceof SiteRuntimeError && failure.status === 403,
  );
  await assert.rejects(
    service.checkHealth("org-1", "rt-fixture-default"),
    (failure: unknown) =>
      failure instanceof SiteRuntimeError && failure.status === 403,
  );
});

test("P3-T023 fixture: admin writes keep strong ETag, DEFAULT_RUNTIME_REQUIRED and health parity", async () => {
  const service = new FixtureSiteRuntimeService();
  const list = await service.list("org-1");
  assert.equal(list.items[0].runtimeId, "rt-fixture-default");
  assert.equal(list.items[0].isDefault, true);
  const tagged = await service.get("org-1", "rt-fixture-default");

  await assert.rejects(
    service.update("org-1", "rt-fixture-default", '"stale"', {
      name: "并发旧版本",
    }),
    (failure: unknown) =>
      failure instanceof SiteRuntimeError && failure.status === 412,
  );

  await assert.rejects(
    service.update("org-1", "rt-fixture-default", tagged.etag, {
      state: "disabled",
    }),
    (failure: unknown) =>
      failure instanceof SiteRuntimeError &&
      failure.status === 409 &&
      failure.problem?.code === "DEFAULT_RUNTIME_REQUIRED",
  );

  const replacement = await service.create("org-1", {
    name: "替代托管运行时",
    kind: "managed_multi_site",
    publicBaseUrl: "https://help.example.com",
    internalUrl: "http://127.0.0.1:4321",
    isDefault: true,
  });
  assert.equal(replacement.runtime.isDefault, true);
  const old = await service.get("org-1", "rt-fixture-default");
  assert.equal(old.runtime.isDefault, false);
  const disabled = await service.update(
    "org-1",
    "rt-fixture-default",
    old.etag,
    { state: "disabled" },
  );
  assert.equal(disabled.runtime.state, "disabled");

  const disabledHealth = await service.checkHealth(
    "org-1",
    "rt-fixture-default",
  );
  assert.equal(disabledHealth.status, "unhealthy");
  assert.equal(disabledHealth.diagnosticCode, "RUNTIME_DISABLED");

  const externalHealth = await service.checkHealth(
    "org-1",
    "rt-fixture-static",
  );
  assert.equal(externalHealth.status, "external");
  assert.equal(externalHealth.latencyMs, null);

  const healthyHealth = await service.checkHealth(
    "org-1",
    replacement.runtime.runtimeId,
  );
  assert.equal(healthyHealth.status, "healthy");
  assert.equal(healthyHealth.rendererMode, "multi-site");

  const unconfigured = await service.create("org-1", {
    name: "无内网地址",
    kind: "managed_multi_site",
    publicBaseUrl: "https://kb.example.com",
  });
  const unconfiguredHealth = await service.checkHealth(
    "org-1",
    unconfigured.runtime.runtimeId,
  );
  assert.equal(unconfiguredHealth.status, "unhealthy");
  assert.equal(unconfiguredHealth.diagnosticCode, "INTERNAL_URL_UNCONFIGURED");
});

test("P3-T023 validation: public base URL and draft rules mirror the Core normalization", () => {
  assert.equal(
    normalizeSiteRuntimeUrl("http://localhost:4321/"),
    "http://localhost:4321",
  );
  assert.equal(normalizeSiteRuntimeUrl("http://user:pw@localhost:4321"), null);
  assert.equal(normalizeSiteRuntimeUrl("http://localhost:4321?x=1"), null);
  assert.equal(normalizeSiteRuntimeUrl("file:///tmp/renderer"), null);
  assert.match(
    publicBaseUrlError("https://docs.example.com/base", "subdomain") ?? "",
    /子域名模式不允许/,
  );
  assert.equal(
    publicBaseUrlError("https://docs.example.com", "subdomain"),
    null,
  );
  // A pasted LAN address carrying an invisible tail (space / ideographic
  // space / NBSP / zero-width space / BOM) used to pass `new URL()` yet be
  // rejected by Core as "whitespace or control character", so the create dialog
  // could never be submitted. Normalize the edges before validating.
  for (const invisible of [" ", "\u3000", "\u00a0", "\u200b", "\ufeff"]) {
    const padded = `http://192.168.5.173:4321${invisible}`;
    assert.equal(
      publicBaseUrlError(padded, "path"),
      null,
      `trailing ${JSON.stringify(invisible)} should be trimmed`,
    );
    assert.equal(normalizeSiteRuntimeUrl(padded), "http://192.168.5.173:4321");
    assert.equal(
      publicBaseUrlError(`${invisible}http://192.168.5.173:4321`, "path"),
      null,
      `leading ${JSON.stringify(invisible)} should be trimmed`,
    );
  }
  // Interior invisible characters cannot be trimmed away; the message must say
  // what to do instead of reusing the generic "invalid address" copy.
  assert.match(
    publicBaseUrlError("http://192.168.5.173\u200b:4321", "path") ?? "",
    /中间不能包含空格或不可见字符/,
  );
  assert.match(
    publicBaseUrlError("http://192.168.5.173:4321?x=1", "path") ?? "",
    /不能包含查询串/,
  );
  assert.match(
    publicBaseUrlError("192.168.5.173:4321", "path") ?? "",
    /必须以 http:\/\/ 或 https:\/\/ 开头/,
  );
  // The submitted body is normalized too, so a trailing-slash or padded value
  // never reaches Core and never stores a value that differs from the field.
  assert.equal(
    createBodyFromDraft({
      ...runtimeDraftFrom(coreRuntime()),
      publicBaseUrl: " http://192.168.5.173:4321/ ",
    }).publicBaseUrl,
    "http://192.168.5.173:4321",
  );
  const draft = runtimeDraftFrom(coreRuntime());
  assert.deepEqual(updateBodyFromDraft(draft, coreRuntime()), {});
  assert.deepEqual(
    updateBodyFromDraft(
      { ...draft, state: "disabled", isDefault: false },
      coreRuntime(),
    ),
    { state: "disabled", isDefault: false },
  );
  assert.deepEqual(
    createBodyFromDraft({
      ...draft,
      kind: "external_static",
      internalUrl: "http://127.0.0.1:4321",
    }),
    {
      name: draft.name,
      kind: "external_static",
      publicBaseUrl: draft.publicBaseUrl,
      routingMode: draft.routingMode,
      isDefault: draft.isDefault,
    },
  );
});

test("P3-T023 view: admin-only writes and internalUrl gating are explicit", () => {
  const view = readAdminSrc(
    "components/organizations/OrganizationSiteRuntimesView.tsx",
  );
  const service = readAdminSrc("services/siteRuntimeService.ts");

  for (const primitive of [
    "ListPage",
    "Section",
    "StatusBadge",
    "AsyncState",
    "CopyableId",
    "OverlayFocusRestorer",
    "ConfirmAction",
  ]) {
    assert.ok(
      view.includes(primitive),
      `view must reuse the ${primitive} page/pattern primitive`,
    );
  }

  assert.match(view, /visibleInternalUrl\(runtime, canManage\)/);
  assert.match(view, /canManage\s*&&/);
  assert.match(view, /普通组织成员为只读视图/);
  assert.doesNotMatch(view, /window\.confirm/);
  assert.doesNotMatch(view, /fetch\(/);
  assert.doesNotMatch(
    view,
    /(?:href|src)=[^\n]*internalUrl/,
    "the browser must never navigate to internalUrl",
  );

  // 412 keeps the draft: the failure handler sets conflict and never rewrites
  // the form; only the explicit confirmed reload installs the latest version.
  const handlerStart = view.indexOf("function handleEditorFailure");
  const handlerEnd = view.indexOf("async function readLatest", handlerStart);
  assert.ok(handlerStart > -1 && handlerEnd > handlerStart);
  const handler = view.slice(handlerStart, handlerEnd);
  assert.match(handler, /failure\.status === 412/);
  assert.match(handler, /setConflict\(true\)/);
  assert.doesNotMatch(
    handler,
    /setDraft\(/,
    "a 412 must preserve unsaved editor input",
  );
  assert.match(view, /重新载入最新版本/);
  assert.match(view, /保留本地修改/);
  assert.match(view, /onCloseAutoFocus/);

  assert.match(service, /"If-Match": etag/);
  assert.match(service, /"Idempotency-Key"/);
  assert.match(service, /response\.headers\.get\("ETag"\)/);
  assert.match(service, /\/organizations\/\{organizationId\}\/site-runtimes/);
  assert.match(service, /health-check/);
});

test("P3-T023 view: deployment guide and responsive structure cover 1440px and 390px", () => {
  const view = readAdminSrc(
    "components/organizations/OrganizationSiteRuntimesView.tsx",
  );
  assert.match(view, /DOCFABRIC_SITE_ID/);
  assert.match(view, /MANAGED_RENDERER_ENV/);
  assert.match(view, /无需逐站配置/);
  assert.match(view, /DOCFABRIC_RENDERER_SECRET/);
  assert.match(view, /aria-expanded/);
  assert.match(view, /aria-controls="site-runtime-deployment-guide"/);

  // The list/cards and dialog must shrink: min-w-0 children, wrapping action
  // rows, a scrollable env template, and no fixed pixel widths wider than a
  // 390px viewport. The real browser pass at 1440px/390px remains P3-T025.
  assert.match(view, /min-w-0/);
  assert.match(view, /flex-wrap/);
  assert.match(view, /overflow-x-hidden/);
  assert.match(view, /overflow-x-auto/);
  assert.match(view, /sm:grid-cols-2/);
  assert.match(view, /xl:grid-cols-2/);
  assert.doesNotMatch(view, /min-w-\[[0-9]{3,}px\]/);
  assert.doesNotMatch(view, /w-\[[0-9]{3,}px\]/);
});

test("P3-T023 navigation: Organization settings group exposes the runtimes route", () => {
  const item = ORG_NAV_ITEMS.find(({ id }) => id === "runtimes");
  assert.ok(item, "ORG_NAV_ITEMS must include runtimes");
  assert.deepEqual(item, {
    id: "runtimes",
    label: "站点渲染器",
    icon: "hub",
    section: "settings",
    path: "runtimes",
  });
  assert.equal(
    new Set(ORG_NAV_ITEMS.map(({ id }) => id)).size,
    ORG_NAV_ITEMS.length,
    "Organization navigation ids stay unique",
  );

  const app = readAdminSrc("AppRoot.tsx");
  assert.match(app, /OrganizationSiteRuntimesView/);
  assert.match(app, /activeOrgNav === "runtimes"/);
  assert.match(app, /auth\.session\?\.role === "administrator"/);
  assert.match(app, /href={organizationHref}/);

  const settings = readAdminSrc(
    "components/organizations/OrganizationSettings.tsx",
  );
  assert.match(settings, /ORG_NAV_ITEMS\.filter/);
  assert.match(settings, /站点渲染器维护组织级渲染运行时/);
});
