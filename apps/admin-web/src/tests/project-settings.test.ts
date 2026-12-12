import { FixtureProjectAdminService } from "../fixtures/services/projectAdminServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_CORE_PROJECT } from "../fixtures/services/projectAdminServiceFixture.ts";
import {
  HttpProjectAdminService,
  projectSettingsForm,
  isProjectSettingsDirty,
  projectSettingsDiff,
} from "../services/projectAdminService.ts";

test("ProjectSettings form/diff tracks only name and defaultLocale without product versions", () => {
  const form = projectSettingsForm(FIXTURE_CORE_PROJECT);
  assert.deepEqual(form, {
    name: FIXTURE_CORE_PROJECT.name,
    defaultLocale: FIXTURE_CORE_PROJECT.defaultLocale,
  });
  assert.equal(isProjectSettingsDirty(FIXTURE_CORE_PROJECT, form), false);
  assert.deepEqual(projectSettingsDiff(FIXTURE_CORE_PROJECT, form), {});

  const dirtyName = { ...form, name: "AirPLM Pro" };
  assert.equal(isProjectSettingsDirty(FIXTURE_CORE_PROJECT, dirtyName), true);
  assert.deepEqual(projectSettingsDiff(FIXTURE_CORE_PROJECT, dirtyName), {
    name: "AirPLM Pro",
  });

  const dirtyBoth = { name: "AirPLM Pro", defaultLocale: "en-US" };
  assert.deepEqual(projectSettingsDiff(FIXTURE_CORE_PROJECT, dirtyBoth), {
    name: "AirPLM Pro",
    defaultLocale: "en-US",
  });
});

test("FixtureProjectAdminService enforces governance role, If-Match ETag conflicts, validation, and archive freeze", async () => {
  const admin = new FixtureProjectAdminService();
  const initial = await admin.getProject("project-airplm");
  assert.ok(initial.etag);

  await assert.rejects(
    () =>
      admin.updateProject(
        "project-airplm",
        { name: "Missing Precondition" },
        "",
      ),
    (err: Error & { status?: number; code?: string }) =>
      err.status === 428 && err.code === "PRECONDITION_REQUIRED",
  );

  await assert.rejects(
    () => admin.updateProject("project-airplm", { name: "   " }, initial.etag),
    (err: Error & { status?: number; code?: string }) =>
      err.status === 422 && err.code === "VALIDATION_FAILED",
  );

  const updated = await admin.updateProject(
    "project-airplm",
    { name: "AirPLM Updated", defaultLocale: "en-US" },
    initial.etag,
  );
  assert.equal(updated.value.name, "AirPLM Updated");
  assert.equal(updated.value.defaultLocale, "en-US");
  assert.notEqual(updated.etag, initial.etag);

  await assert.rejects(
    () =>
      admin.updateProject(
        "project-airplm",
        { name: "Stale ETag" },
        initial.etag,
      ),
    (err: Error & { status?: number; code?: string }) =>
      err.status === 412 && err.code === "RESOURCE_CONFLICT",
  );

  admin.setActorRole("editor");
  await assert.rejects(
    () =>
      admin.updateProject(
        "project-airplm",
        { name: "Non-admin" },
        updated.etag,
      ),
    (err: Error & { status?: number; code?: string }) =>
      err.status === 403 && err.code === "FORBIDDEN",
  );

  admin.setActorRole("administrator");
  const archived = await admin.archiveProject("project-airplm", "idem-arch-1");
  assert.equal(archived.lifecycle, "archived");
  const archivedRepeat = await admin.archiveProject(
    "project-airplm",
    "idem-arch-2",
  );
  assert.equal(archivedRepeat.lifecycle, "archived");

  const afterArchive = await admin.getProject("project-airplm");
  await assert.rejects(
    () =>
      admin.updateProject(
        "project-airplm",
        { name: "Blocked Write" },
        afterArchive.etag,
      ),
    (err: Error & { status?: number; code?: string }) =>
      err.status === 409 && err.code === "ARCHIVED",
  );
});

test("HttpProjectAdminService sends If-Match and only changed project fields", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedMethod = "";
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: unknown = null;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedMethod = init?.method ?? "GET";
    capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
    capturedBody = init?.body ? JSON.parse(String(init.body)) : null;
    return new Response(
      JSON.stringify({
        ...FIXTURE_CORE_PROJECT,
        defaultLocale: "en-US",
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          ETag: '"proj-etag-2"',
        },
      },
    );
  }) as typeof fetch;

  try {
    const http = new HttpProjectAdminService("/api/v1", () => ({
      Authorization: "Bearer admin-token",
    }));
    const saved = await http.updateProject(
      "project-airplm",
      { defaultLocale: "en-US" },
      '"proj-etag-1"',
    );
    assert.equal(capturedMethod, "PATCH");
    assert.ok(capturedUrl.endsWith("/api/v1/projects/project-airplm"));
    assert.equal(capturedHeaders["if-match"], '"proj-etag-1"');
    assert.deepEqual(capturedBody, { defaultLocale: "en-US" });
    assert.equal(saved.value.defaultLocale, "en-US");
    assert.equal(saved.etag, '"proj-etag-2"');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
