import test from "node:test";
import assert from "node:assert/strict";
import {
  adminHttpError,
  allowedStatusAdvance,
  canBecomeDefault,
  defaultVersionCandidates,
  FixtureProjectAdminService,
  HttpProjectAdminService,
  isProjectSettingsDirty,
  nextVersionStatuses,
  projectSettingsDiff,
  projectSettingsForm,
  VERSION_KEY_PATTERN,
  versionStatusLabel,
} from "../services/projectAdminService.ts";
import type { CoreProjectVersion } from "../services/projectAdminService.ts";

const statusError = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (err) {
    return err as Error & { status?: number; code?: string };
  }
  throw new Error("Expected the call to reject");
};

test("P2-T011: version key shape is enforced before any request is composed", () => {
  assert(VERSION_KEY_PATTERN.test("v3.0"));
  assert(VERSION_KEY_PATTERN.test("v3.1"));
  assert(VERSION_KEY_PATTERN.test("2026-LTS"));
  assert(!VERSION_KEY_PATTERN.test(""));
  assert(!VERSION_KEY_PATTERN.test(".hidden"));
  assert(!VERSION_KEY_PATTERN.test("has space"));
  assert(!VERSION_KEY_PATTERN.test("x".repeat(65)));
});

test("P2-T011: one-way status machine mirrors ADR-013 exactly", () => {
  // Allowed forward moves (and the value-preserving same-status no-op)
  assert(allowedStatusAdvance("active", "maintenance"));
  assert(allowedStatusAdvance("active", "archived"));
  assert(allowedStatusAdvance("maintenance", "archived"));
  assert(allowedStatusAdvance("active", "active"));
  assert(allowedStatusAdvance("archived", "archived"));
  // Reverse moves and skips are invalid input (422 on the wire)
  assert(!allowedStatusAdvance("maintenance", "active"));
  assert(!allowedStatusAdvance("archived", "active"));
  assert(!allowedStatusAdvance("archived", "maintenance"));
  // UI offers only forward targets; archived offers none (frozen terminal)
  assert.deepEqual(nextVersionStatuses("active"), ["maintenance", "archived"]);
  assert.deepEqual(nextVersionStatuses("maintenance"), ["archived"]);
  assert.deepEqual(nextVersionStatuses("archived"), []);
});

test("P2-T011: default candidates exclude archived versions (archived can never become default)", () => {
  assert(!canBecomeDefault("archived"));
  assert(canBecomeDefault("active"));
  assert(canBecomeDefault("maintenance"));
  const versions = [
    { versionId: "v1", status: "active" },
    { versionId: "v2", status: "maintenance" },
    { versionId: "v3", status: "archived" },
  ] as CoreProjectVersion[];
  assert.deepEqual(
    defaultVersionCandidates(versions).map((v) => v.versionId),
    ["v1", "v2"],
  );
  assert.equal(versionStatusLabel("active"), "活跃支持");
  assert.equal(versionStatusLabel("maintenance"), "维护中");
  assert.equal(versionStatusLabel("archived"), "已归档");
});

test("P2-T011: fixture rejects duplicate keys in the same Project with 409 VERSION_KEY_EXISTS", async () => {
  const service = new FixtureProjectAdminService();
  const err = await statusError(() =>
    service.createVersion("project-airplm", { key: "v3.0", name: "重复 key" }),
  );
  assert.equal(err.status, 409);
  assert.equal(err.code, "VERSION_KEY_EXISTS");
  // Same key in a fresh key passes shape and succeeds as active
  const created = await service.createVersion("project-airplm", {
    key: "v3.1",
    name: "AirPLM 3.1 智造协同版",
  });
  assert.equal(created.status, "active");
  assert.equal(created.projectId, "project-airplm");
});

test("P2-T011: fixture create is idempotent — exact replay returns the same version, changed body is 409", async () => {
  const service = new FixtureProjectAdminService();
  const key = crypto.randomUUID();
  const first = await service.createVersion(
    "project-airplm",
    { key: "v4.0", name: "第四版" },
    key,
  );
  const replay = await service.createVersion(
    "project-airplm",
    { key: "v4.0", name: "第四版" },
    key,
  );
  assert.equal(replay.versionId, first.versionId);
  const list = await service.listVersions("project-airplm");
  assert.equal(list.items.filter((v) => v.key === "v4.0").length, 1);
  const reused = await statusError(() =>
    service.createVersion(
      "project-airplm",
      { key: "v4.0", name: "改名了" },
      key,
    ),
  );
  assert.equal(reused.status, 409);
  assert.equal(reused.code, "IDEMPOTENCY_KEY_REUSED");
});

test("P2-T011: status advance rotates ETag, stale If-Match is 412, missing is 428", async () => {
  const service = new FixtureProjectAdminService();
  const first = await service.getVersion("version-airplm-v30");
  const advanced = await service.updateVersion(
    "version-airplm-v30",
    { status: "maintenance" },
    first.etag,
  );
  assert.equal(advanced.value.status, "maintenance");
  assert.notEqual(advanced.etag, first.etag);
  // Old ETag is now stale → 412 RESOURCE_CONFLICT
  const stale = await statusError(() =>
    service.updateVersion(
      "version-airplm-v30",
      { name: "并发冲突改名" },
      first.etag,
    ),
  );
  assert.equal(stale.status, 412);
  assert.equal(stale.code, "RESOURCE_CONFLICT");
  // Missing If-Match → 428 PRECONDITION_REQUIRED
  const missing = await statusError(() =>
    service.updateVersion("version-airplm-v30", { name: "无条件写入" }, ""),
  );
  assert.equal(missing.status, 428);
});

test("P2-T011: reverse transitions are 422 and archived versions are a frozen terminal (409) with reads intact", async () => {
  const service = new FixtureProjectAdminService();
  // maintenance → active is invalid input
  const reverse = await statusError(() =>
    service
      .getVersion("version-airplm-v21")
      .then((tagged) =>
        service.updateVersion(
          "version-airplm-v21",
          { status: "active" },
          tagged.etag,
        ),
      ),
  );
  assert.equal(reverse.status, 422);
  assert.equal(reverse.code, "VALIDATION_FAILED");
  // archived → anything is rejected as ARCHIVED, read stays 200
  const archivedGet = await service.getVersion("version-airplm-v20");
  assert.equal(archivedGet.value.status, "archived");
  const frozenWrite = await statusError(() =>
    service.updateVersion(
      "version-airplm-v20",
      { name: "试图唤醒" },
      archivedGet.etag,
    ),
  );
  assert.equal(frozenWrite.status, 409);
  assert.equal(frozenWrite.code, "ARCHIVED");
});

test("P2-T011: archiving the current default is 422 until the default is cleared", async () => {
  const service = new FixtureProjectAdminService();
  // v3.0 is the fixture default → direct archive is rejected
  const tagged = await service.getVersion("version-airplm-v30");
  const rejected = await statusError(() =>
    service.updateVersion(
      "version-airplm-v30",
      { status: "archived" },
      tagged.etag,
    ),
  );
  assert.equal(rejected.status, 422);
  // Clear the default via updateProject(null), then archiving succeeds
  const project = await service.getProject("project-airplm");
  const cleared = await service.updateProject(
    "project-airplm",
    { defaultProductVersionId: null },
    project.etag,
  );
  assert.equal(cleared.value.defaultProductVersionId, null);
  const fresh = await service.getVersion("version-airplm-v30");
  const archived = await service.updateVersion(
    "version-airplm-v30",
    { status: "archived" },
    fresh.etag,
  );
  assert.equal(archived.value.status, "archived");
});

test("P2-T011: updateProject rejects archived default candidates with 422 /defaultProductVersionId", async () => {
  const service = new FixtureProjectAdminService();
  const err = await statusError(() =>
    service
      .getProject("project-airplm")
      .then((tagged) =>
        service.updateProject(
          "project-airplm",
          { defaultProductVersionId: "version-airplm-v20" },
          tagged.etag,
        ),
      ),
  );
  assert.equal(err.status, 422);
  // An active candidate is accepted; switching the default does not rotate
  // any version token (ADR-013) — the version ETag is untouched.
  const before = await service.getVersion("version-airplm-v21");
  const project = await service.getProject("project-airplm");
  const switched = await service.updateProject(
    "project-airplm",
    { defaultProductVersionId: "version-airplm-v21" },
    project.etag,
  );
  assert.equal(switched.value.defaultProductVersionId, "version-airplm-v21");
  const after = await service.getVersion("version-airplm-v21");
  assert.equal(after.etag, before.etag);
});

test("P2-T011: settings dirty/diff sends only changed fields and cancel restores the server representation", () => {
  const service = new FixtureProjectAdminService();
  return service.getProject("project-airplm").then(async (tagged) => {
    const project = tagged.value;
    const clean = projectSettingsForm(project);
    assert.equal(isProjectSettingsDirty(project, clean), false);
    assert.deepEqual(projectSettingsDiff(project, clean), {});
    // Change every field → diff carries exactly three keys
    const dirtyForm = {
      name: "AirPLM 改名",
      defaultLocale: "en-US",
      defaultProductVersionId: null,
    };
    assert(isProjectSettingsDirty(project, dirtyForm));
    assert.deepEqual(projectSettingsDiff(project, dirtyForm), {
      name: "AirPLM 改名",
      defaultLocale: "en-US",
      defaultProductVersionId: null,
    });
    // Partial change → payload restricted to that field (minProperties 1)
    const partial = { ...clean, defaultLocale: "en-US" };
    assert.deepEqual(projectSettingsDiff(project, partial), {
      defaultLocale: "en-US",
    });
    // Cancel = reset to the server representation, dirty clears
    const restored = projectSettingsForm(project);
    assert.equal(isProjectSettingsDirty(project, restored), false);
    // Saved server state also accepts a real update round-trip
    const saved = await service.updateProject(
      "project-airplm",
      projectSettingsDiff(project, partial),
      tagged.etag,
    );
    assert.equal(saved.value.defaultLocale, "en-US");
    assert.notEqual(saved.etag, tagged.etag);
  });
});

test("P2-T011: stale settings save is 412 and non-admin governance is 403", async () => {
  const service = new FixtureProjectAdminService();
  const tagged = await service.getProject("project-airplm");
  // Rotate the server ETag behind the form's back
  const other = await service.getProject("project-airplm");
  await service.updateProject(
    "project-airplm",
    { name: "其他人先保存" },
    other.etag,
  );
  const stale = await statusError(() =>
    service.updateProject(
      "project-airplm",
      { name: "本地并发写入" },
      tagged.etag,
    ),
  );
  assert.equal(stale.status, 412);
  // Viewer/editor/reviewer cannot govern versions or settings
  const viewer = new FixtureProjectAdminService();
  viewer.setActorRole("viewer");
  const denied = await statusError(() =>
    viewer.createVersion("project-airplm", { key: "v9", name: "越权" }),
  );
  assert.equal(denied.status, 403);
  const deniedSettings = await statusError(() =>
    viewer
      .getProject("project-airplm")
      .then((t) =>
        viewer.updateProject("project-airplm", { name: "越权改名" }, t.etag),
      ),
  );
  assert.equal(deniedSettings.status, 403);
  // Reads stay open for every Project member (no per-version ACL)
  const readable = await viewer.listVersions("project-airplm");
  assert.equal(readable.items.length, 3);
});

test("P2-T011: project archive is a one-way explicit command; archived project freezes version and settings writes with reads intact", async () => {
  const service = new FixtureProjectAdminService();
  const missing = await statusError(() =>
    service.archiveProject("project-airplm"),
  );
  assert.equal(missing.status, 428);
  const archived = await service.archiveProject(
    "project-airplm",
    crypto.randomUUID(),
  );
  assert.equal(archived.lifecycle, "archived");
  // Second explicit archive is an authorized no-op returning the representation
  const noop = await service.archiveProject(
    "project-airplm",
    crypto.randomUUID(),
  );
  assert.equal(noop.lifecycle, "archived");
  // Version registry and settings stay readable after the freeze
  const list = await service.listVersions("project-airplm");
  assert.equal(list.items.length, 3);
  const project = await service.getProject("project-airplm");
  assert.equal(project.value.lifecycle, "archived");
  // Every write path is rejected with 409 ARCHIVED
  const writeVersion = await statusError(() =>
    service.createVersion("project-airplm", {
      key: "v9.9",
      name: "冻结后创建",
    }),
  );
  assert.equal(writeVersion.status, 409);
  assert.equal(writeVersion.code, "ARCHIVED");
  const writeSettings = await statusError(() =>
    service.updateProject(
      "project-airplm",
      { name: "冻结后改名" },
      project.etag,
    ),
  );
  assert.equal(writeSettings.status, 409);
  const writeStatus = await statusError(() =>
    service
      .getVersion("version-airplm-v21")
      .then((t) =>
        service.updateVersion(
          "version-airplm-v21",
          { status: "archived" },
          t.etag,
        ),
      ),
  );
  assert.equal(writeStatus.status, 409);
});

test("P2-T011: HttpProjectAdminService composes formal contract requests and maps problem codes", async () => {
  const calls: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: unknown;
  }[] = [];
  const version = {
    versionId: "ver-1",
    projectId: "proj-1",
    key: "v3.0",
    name: "Third",
    status: "active",
    authorization: {
      principalId: "u1",
      organizationId: "o1",
      projectId: "proj-1",
      spaceId: null,
      role: "administrator" as const,
    },
  };
  const mockFetch = async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const path = url.split("?")[0];
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
    calls.push({
      url,
      method,
      headers,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const json = (
      data: unknown,
      status: number,
      extra: Record<string, string> = {},
    ) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json", ...extra },
      });
    if (path.endsWith("/projects/proj-1") && method === "GET")
      return json({ projectId: "proj-1", defaultProductVersionId: null }, 200, {
        ETag: '"proj-etag-1"',
      });
    if (path.endsWith("/projects/proj-1") && method === "PATCH")
      return json(
        { projectId: "proj-1", defaultProductVersionId: "ver-1" },
        200,
        {
          ETag: '"proj-etag-2"',
        },
      );
    if (path.endsWith("/projects/proj-1/archive") && method === "POST")
      return json({ projectId: "proj-1", lifecycle: "archived" }, 200, {
        ETag: '"proj-etag-3"',
      });
    if (path.endsWith("/projects/proj-1/versions") && method === "GET")
      return json({ items: [version], nextCursor: null }, 200);
    if (path.endsWith("/projects/proj-1/versions") && method === "POST")
      return json(version, 201, { ETag: '"ver-etag-1"' });
    if (path.endsWith("/versions/ver-1") && method === "GET")
      return json(version, 200, { ETag: '"ver-etag-1"' });
    if (path.endsWith("/versions/ver-1") && method === "PATCH")
      return json({ ...version, status: "maintenance" }, 200, {
        ETag: '"ver-etag-2"',
      });
    return new Response("not found", { status: 404 });
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch as typeof fetch;
  try {
    const http = new HttpProjectAdminService("/api/v1/", () => ({
      Authorization: "Bearer test-token",
    }));
    const project = await http.getProject("proj-1");
    assert.equal(project.etag, '"proj-etag-1"');
    await http.listVersions("proj-1");
    const created = await http.createVersion(
      "proj-1",
      { key: "v3.0", name: "Third" },
      "idem-1",
    );
    assert.equal(created.versionId, "ver-1");
    const updated = await http.updateVersion(
      "ver-1",
      { status: "maintenance" },
      '"ver-etag-1"',
    );
    assert.equal(updated.value.status, "maintenance");
    assert.equal(updated.etag, '"ver-etag-2"');
    await http.updateProject("proj-1", { name: "Renamed" }, '"proj-etag-1"');
    await http.archiveProject("proj-1", "idem-2");

    const [listCall] = calls.filter(
      (c) => c.method === "GET" && c.url.includes("/projects/proj-1/versions"),
    );
    assert(listCall.url.includes("/projects/proj-1/versions?"));
    assert.equal(listCall.headers.authorization, "Bearer test-token");
    const createCall = calls.find(
      (c) => c.method === "POST" && c.url.includes("/projects/proj-1/versions"),
    );
    assert.equal(createCall!.headers["idempotency-key"], "idem-1");
    const patchVersion = calls.find(
      (c) => c.method === "PATCH" && c.url.endsWith("/versions/ver-1"),
    );
    assert.equal(patchVersion!.headers["if-match"], '"ver-etag-1"');
    const patchProject = calls.find(
      (c) =>
        c.method === "PATCH" &&
        c.url.includes("/projects/proj-1") &&
        c.url.endsWith("proj-1"),
    );
    assert.equal(patchProject!.headers["if-match"], '"proj-etag-1"');
    assert.deepEqual(patchProject!.body, { name: "Renamed" });
    const archive = calls.find((c) => c.url.endsWith("/archive"));
    assert.equal(archive!.method, "POST");
    assert.equal(archive!.headers["idempotency-key"], "idem-2");
    assert.equal(archive!.body, undefined);

    // Problem-code mapping for the duplicate-key 409
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:version-key-exists",
          title: "Version key already exists",
          status: 409,
          code: "VERSION_KEY_EXISTS",
          traceId: "t1",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    const duplicate = await statusError(() =>
      new HttpProjectAdminService("/api/v1").createVersion("proj-1", {
        key: "v3.0",
        name: "dup",
      }),
    );
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.code, "VERSION_KEY_EXISTS");
    assert.match(duplicate.message, /版本标识已存在/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2-T011: adminHttpError surfaces pointer-specific validation hints", () => {
  const statusInvalid = adminHttpError(
    422,
    { code: "VALIDATION_FAILED", errors: [{ pointer: "/status" }] },
    "test",
  );
  assert.match(statusInvalid.message, /单向|默认/);
  const defaultInvalid = adminHttpError(
    422,
    {
      code: "VALIDATION_FAILED",
      errors: [{ pointer: "/defaultProductVersionId" }],
    },
    "test",
  );
  assert.match(defaultInvalid.message, /已归档版本不可成为默认/);
  const fallback = adminHttpError(500, null, "test");
  assert.match(fallback.message, /HTTP 500/);
});
