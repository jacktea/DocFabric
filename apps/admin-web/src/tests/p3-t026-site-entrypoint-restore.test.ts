// P3-T026 — Same-Site SiteEntrypoint restore (撤销后自助恢复). The console uses
// the formal OpenAPI 0.73.0 `restoreSiteEntrypoint` operation with an empty
// `{}` body and a strong ETag. `managed_default` resumes serving immediately;
// `custom_domain` / `external` return unverified and stay out of resolution
// until verified again. Tests cover the wire shape, ETag enforcement, fixture
// semantics, permission/archive freezes and the 1440px/390px invariants.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  FixtureSiteEntrypointService,
  HttpSiteEntrypointService,
  SiteEntrypointError,
  describeSiteEntrypointProblem,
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

function problem(status: number, code: string): Response {
  return new Response(
    JSON.stringify({
      type: `urn:docfabric:problem:${code.toLowerCase()}`,
      title: "Request failed",
      status,
      code,
      traceId: "trace-1",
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
    verificationToken: "dfv_restored-token",
    createdAt: "2026-11-20T01:00:00Z",
    verifiedAt: null,
    revokedAt: null,
    releasedAt: null,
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

test("P3-T026 service: restore posts the empty body to the 0.73.0 operation and keeps the strong ETag", async () => {
  const service = new HttpSiteEntrypointService("http://console.test/api/v1");
  await withFetch(
    () =>
      json(coreEntrypoint({ state: "active", revokedAt: null }), 200, {
        ETag: '"ept-restore-1"',
      }),
    async (calls) => {
      const restored = await service.restore("site-1", "ept-1");
      assert.equal(restored.etag, '"ept-restore-1"');
      assert.equal(restored.value.state, "active");
      assert.equal(calls[0].method, "POST");
      assert.equal(
        calls[0].url.pathname,
        "/api/v1/sites/site-1/entrypoints/ept-1/restore",
      );
      assert.deepEqual(
        calls[0].body,
        {},
        "restore must send the contract's empty object",
      );
    },
  );
});

test("P3-T026 service: restore refuses a missing or weak ETag and maps 404/409/422", async () => {
  const service = new HttpSiteEntrypointService("http://console.test/api/v1");
  await withFetch(
    () => json(coreEntrypoint(), 200, { ETag: 'W/"weak"' }),
    async () => {
      await assert.rejects(
        service.restore("site-1", "ept-1"),
        /Invalid SiteEntrypoint restore response/,
      );
    },
  );
  for (const [status, code] of [
    [404, "NOT_FOUND"],
    [409, "ARCHIVED"],
    [422, "VALIDATION_FAILED"],
  ] as const) {
    await withFetch(
      () => problem(status, code),
      async () => {
        await assert.rejects(
          service.restore("site-1", "ept-1"),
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

test("P3-T026 fixture: custom restores return unverified; managed resumes verified; active is idempotent", async () => {
  const service = new FixtureSiteEntrypointService();
  const before = await service.list("site-fixture-help");

  const restoredCustom = await service.restore(
    "site-fixture-help",
    "ept-fixture-revoked",
  );
  assert.equal(restoredCustom.value.state, "active");
  assert.equal(restoredCustom.value.verified, false);
  assert.equal(restoredCustom.value.verifiedAt, null);
  assert.equal(restoredCustom.value.revokedAt, null);
  assert.equal(restoredCustom.value.isPrimary, false);
  assert.match(
    restoredCustom.value.verificationToken ?? "",
    /^dfv_/,
    "a restored custom domain gets a fresh verification token",
  );
  assert.equal(restoredCustom.etag, '"entrypoints-fixture-v2"');

  // Restoring an already active row changes nothing and keeps the ETag.
  const idempotent = await service.restore(
    "site-fixture-help",
    "ept-fixture-revoked",
  );
  assert.equal(idempotent.etag, restoredCustom.etag);
  assert.equal(idempotent.value.verified, false);

  // managed_default is revoked first, then restored with verified=true.
  const revokedManaged = await service.revoke(
    "site-fixture-help",
    "ept-fixture-managed",
  );
  assert.equal(revokedManaged.state, "revoked");
  const afterRevokeManaged = await service.list("site-fixture-help");
  const restoredManaged = await service.restore(
    "site-fixture-help",
    "ept-fixture-managed",
  );
  assert.equal(restoredManaged.value.state, "active");
  assert.equal(restoredManaged.value.verified, true);
  assert.equal(restoredManaged.value.verifiedAt !== null, true);
  assert.equal(restoredManaged.value.isPrimary, false);
  const after = await service.list("site-fixture-help");
  assert.equal(after.items.length, before.items.length);
  assert.equal(
    after.items.filter((item) => item.isPrimary).length,
    afterRevokeManaged.items.filter((item) => item.isPrimary).length,
    "restore never adds or moves the unique primary",
  );
});

test("P3-T026 fixture: read-only members and archived projects freeze restore", async () => {
  for (const [options, status, code] of [
    [{ readOnly: true }, 403, "FORBIDDEN"],
    [{ archived: true }, 409, "ARCHIVED"],
  ] as const) {
    const service = new FixtureSiteEntrypointService(options);
    await assert.rejects(
      service.restore("site-fixture-help", "ept-fixture-revoked"),
      (failure: unknown) => {
        assert.ok(failure instanceof SiteEntrypointError);
        assert.equal(failure.status, status);
        assert.equal(failure.problem?.code, code);
        return true;
      },
    );
  }
  assert.match(describeSiteEntrypointProblem(409, "ARCHIVED"), /已归档/);
});

test("P3-T026 view: revoked history exposes a restore confirm with re-verification copy", () => {
  const view = readAdminSrc("components/sites/SiteEntrypointsTab.tsx");
  const service = readAdminSrc("services/siteService.ts");

  assert.match(view, /service\.restore\(/);
  assert.match(view, /restoreTarget/);
  assert.match(view, /restoreButtonRefs/);
  assert.match(view, /还原…/);
  assert.match(view, /确认还原/);
  assert.match(view, /立即恢复服务/);
  assert.match(view, /会回到「待验证」/);
  assert.match(view, /验证通过前不参与解析/);
  assert.match(view, /不会自动设为主入口/);
  assert.match(view, /其他站点不能绑定/);
  assert.match(view, /onCloseAutoFocus/);

  assert.match(
    service,
    /\/sites\/\{siteId\}\/entrypoints\/\{entrypointId\}\/restore/,
  );
  assert.match(service, /body: \{\}/);
  assert.match(service, /siteStrongETag\(etag\)/);
});

test("P3-T026 layout: restore rows wrap at 1440px and 390px", () => {
  const view = readAdminSrc("components/sites/SiteEntrypointsTab.tsx");
  assert.match(view, /min-w-0/);
  assert.match(view, /flex-wrap/);
  assert.match(view, /break-all/);
  assert.doesNotMatch(
    view,
    /(?:w|min-w)-\[[0-9]{3,}px\]/,
    "restore actions must not pin a >390px fixed width",
  );
  const restoredMarkup = view.slice(
    view.indexOf("{revokedEntries.map"),
    view.indexOf("{message ?"),
  );
  assert.match(restoredMarkup, /flex-wrap/);
  assert.match(restoredMarkup, /justify-between/);
});
