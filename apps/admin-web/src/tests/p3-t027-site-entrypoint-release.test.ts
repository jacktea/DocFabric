import { FixtureSiteEntrypointService } from "../fixtures/services/siteServiceFixture.ts";
// P3-T027 — Terminal SiteEntrypoint release (彻底删除并释放地址). The console uses
// the formal OpenAPI 0.74.0 `releaseSiteEntrypoint` operation with the typed
// `confirmTarget` (host + basePath) and a strong ETag. Only revoked rows can be
// released; `released` is terminal, frees (host, basePath) for any Site and
// stays visible in a read-only history. Tests cover the wire shape, ETag
// enforcement, fixture semantics, permission/archive freezes, sorting and the
// 1440px/390px invariants.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  HttpSiteEntrypointService,
  SiteEntrypointError,
  describeSiteEntrypointProblem,
  sortSiteEntrypoints,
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
    state: "released",
    verificationToken: null,
    createdAt: "2026-11-20T01:00:00Z",
    verifiedAt: null,
    revokedAt: null,
    releasedAt: "2026-11-20T03:00:00Z",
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

test("P3-T027 service: release posts confirmed + exact confirmTarget and keeps the strong ETag", async () => {
  const service = new HttpSiteEntrypointService("http://console.test/api/v1");
  await withFetch(
    () => json(coreEntrypoint(), 200, { ETag: '"ept-release-1"' }),
    async (calls) => {
      const released = await service.release(
        "site-1",
        "ept-1",
        "docs.example.com/docs",
      );
      assert.equal(released.etag, '"ept-release-1"');
      assert.equal(released.value.state, "released");
      assert.equal(released.value.releasedAt, "2026-11-20T03:00:00Z");
      assert.equal(calls[0].method, "POST");
      assert.equal(
        calls[0].url.pathname,
        "/api/v1/sites/site-1/entrypoints/ept-1/release",
      );
      assert.deepEqual(calls[0].body, {
        confirmed: true,
        confirmTarget: "docs.example.com/docs",
      });
    },
  );
});

test("P3-T027 service: release refuses a missing/weak ETag or a non-released body", async () => {
  const service = new HttpSiteEntrypointService("http://console.test/api/v1");
  await withFetch(
    () => json(coreEntrypoint(), 200, { ETag: 'W/"weak"' }),
    async () => {
      await assert.rejects(
        service.release("site-1", "ept-1", "docs.example.com/docs"),
        /Invalid SiteEntrypoint release response/,
      );
    },
  );
  await withFetch(
    () => json(coreEntrypoint({ state: "revoked" }), 200, { ETag: '"ok"' }),
    async () => {
      await assert.rejects(
        service.release("site-1", "ept-1", "docs.example.com/docs"),
        /Invalid SiteEntrypoint release response/,
      );
    },
  );
});

test("P3-T027 service: release maps not-revoked, released, archived and confirmTarget problems", async () => {
  const service = new HttpSiteEntrypointService("http://console.test/api/v1");
  for (const [status, code] of [
    [404, "NOT_FOUND"],
    [409, "ARCHIVED"],
    [409, "ENTRYPOINT_NOT_REVOKED"],
    [409, "ENTRYPOINT_RELEASED"],
    [422, "VALIDATION_FAILED"],
  ] as const) {
    await withFetch(
      () => problem(status, code),
      async () => {
        await assert.rejects(
          service.release("site-1", "ept-1", "docs.example.com/docs"),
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
  assert.match(
    describeSiteEntrypointProblem(409, "ENTRYPOINT_NOT_REVOKED"),
    /只有已撤销的入口可以彻底删除/,
  );
  assert.match(
    describeSiteEntrypointProblem(409, "ENTRYPOINT_RELEASED"),
    /已彻底删除（已释放）/,
  );
  assert.match(
    describeSiteEntrypointProblem(422, "VALIDATION_FAILED", "/confirmTarget"),
    /确认地址与登记/,
  );
});

test("P3-T027 fixture: active rows are rejected, revoked rows release once and become terminal", async () => {
  const service = new FixtureSiteEntrypointService();
  const site = "site-fixture-help";
  await assert.rejects(
    service.release(site, "ept-fixture-custom", "docs.example.com"),
    (failure: unknown) => {
      assert.ok(failure instanceof SiteEntrypointError);
      assert.equal(failure.problem?.code, "ENTRYPOINT_NOT_REVOKED");
      return true;
    },
  );
  await assert.rejects(
    service.release(site, "ept-fixture-revoked", "old.example.com/"),
    (failure: unknown) => {
      assert.ok(failure instanceof SiteEntrypointError);
      assert.equal(failure.status, 422);
      assert.deepEqual(failure.problem?.errors?.[0]?.pointer, "/confirmTarget");
      return true;
    },
  );
  const released = await service.release(
    site,
    "ept-fixture-revoked",
    "old.example.com",
  );
  assert.equal(released.value.state, "released");
  assert.equal(released.value.releasedAt !== null, true);
  assert.equal(released.value.revokedAt, null);
  assert.equal(released.value.verified, false);
  assert.equal(released.value.verifiedAt, null);
  assert.equal(released.value.verificationToken, null);
  assert.equal(released.value.isPrimary, false);
  assert.equal(released.etag, '"entrypoints-fixture-v2"');

  // Idempotent replay keeps the same representation and ETag.
  const replay = await service.release(
    site,
    "ept-fixture-revoked",
    "old.example.com",
  );
  assert.equal(replay.etag, released.etag);
  assert.equal(replay.value.releasedAt, released.value.releasedAt);

  // Terminal: no restore, revoke, verify or primary promotion.
  for (const action of [
    () => service.restore(site, "ept-fixture-revoked"),
    () => service.revoke(site, "ept-fixture-revoked"),
    () => service.verify(site, "ept-fixture-revoked", "manual_attest"),
    () => service.setPrimary(site, "ept-fixture-revoked"),
  ]) {
    await assert.rejects(action, (failure: unknown) => {
      assert.ok(failure instanceof SiteEntrypointError);
      assert.equal(failure.problem?.code, "ENTRYPOINT_RELEASED");
      return true;
    });
  }

  // The freed address can be registered again; a revoked address still cannot.
  const recycled = await service.create(site, {
    kind: "custom_domain",
    scheme: "https",
    host: "old.example.com",
    basePath: "",
  });
  assert.equal(recycled.value.state, "active");
  await service.revoke(site, recycled.value.entrypointId);
  const sorted = sortSiteEntrypoints((await service.list(site)).items);
  assert.equal(sorted.at(-1)?.state, "released");
  assert.equal(
    sorted.filter((item) => item.state === "released").length,
    2,
    "the seeded released row plus the just-released row",
  );
});

test("P3-T027 fixture: read-only members and archived projects freeze release", async () => {
  for (const [options, status, code] of [
    [{ readOnly: true }, 403, "FORBIDDEN"],
    [{ archived: true }, 409, "ARCHIVED"],
  ] as const) {
    const service = new FixtureSiteEntrypointService(options);
    await assert.rejects(
      service.release(
        "site-fixture-help",
        "ept-fixture-revoked",
        "old.example.com",
      ),
      (failure: unknown) => {
        assert.ok(failure instanceof SiteEntrypointError);
        assert.equal(failure.status, status);
        assert.equal(failure.problem?.code, code);
        return true;
      },
    );
  }
});

test("P3-T027 view: revoked history exposes a typed-confirmation release and a released-only history", () => {
  const view = readAdminSrc("components/sites/SiteEntrypointsTab.tsx");
  const service = readAdminSrc("services/siteService.ts");

  assert.match(view, /service\.release\(/);
  assert.match(view, /releaseTarget/);
  assert.match(view, /releaseConfirmInput/);
  assert.match(view, /彻底删除…/);
  assert.match(view, /彻底删除并释放地址/);
  assert.match(view, /autoFocus/);
  assert.match(view, /已释放（不可恢复）/);
  assert.match(view, /releasedEntries/);
  assert.match(view, /旧链接可能显示新内容/);
  assert.match(view, /该地址已释放，可被其他站点绑定/);
  assert.match(view, /onOpenChange/);
  assert.doesNotMatch(
    view.slice(
      view.indexOf("{releasedEntries.map"),
      view.indexOf("{message ?"),
    ),
    /service\.(restore|revoke|release|verify|setPrimary)\(/,
    "the released history is read-only",
  );

  assert.match(
    service,
    /\/sites\/\{siteId\}\/entrypoints\/\{entrypointId\}\/release/,
  );
  assert.match(service, /body: \{ confirmed: true, confirmTarget \}/);
  assert.match(service, /siteStrongETag\(etag\)/);
});

test("P3-T027 layout: release controls wrap at 1440px and 390px", () => {
  const view = readAdminSrc("components/sites/SiteEntrypointsTab.tsx");
  assert.match(view, /min-w-0/);
  assert.match(view, /flex-wrap/);
  assert.match(view, /break-all/);
  assert.doesNotMatch(
    view,
    /(?:w|min-w)-\[[0-9]{3,}px\]/,
    "release actions must not pin a >390px fixed width",
  );
  const releasedMarkup = view.slice(
    view.indexOf("{releasedEntries.map"),
    view.indexOf("{message ?"),
  );
  assert.match(releasedMarkup, /break-all/);
});
