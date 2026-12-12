import { FixturePermissionService } from "../fixtures/services/permissionServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_ONLY_ACTIONS,
  actionsForRole,
  describePermissionProblem,
  HttpPermissionService,
  ID_PATTERN,
  MATRIX_ACTIONS,
  MATRIX_ROLES,
  modeChoicesForScope,
  scopeKind,
  sourceExplanation,
} from "../services/permissionService.ts";
import type { PermissionRole } from "../services/permissionService.ts";

const statusError = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (err) {
    return err as Error & { status?: number; code?: string; body?: unknown };
  }
  throw new Error("Expected the call to reject");
};

test("P2-T012: role→action matrix mirrors ADR-010 exactly with four default roles only", () => {
  assert.deepEqual(MATRIX_ROLES, [
    "administrator",
    "reviewer",
    "editor",
    "viewer",
  ]);
  assert.equal(MATRIX_ROLES.length, 4);
  assert.deepEqual(actionsForRole("viewer"), ["read"]);
  assert.deepEqual(actionsForRole("editor"), ["read", "edit", "submit_review"]);
  assert.deepEqual(actionsForRole("reviewer"), [
    "read",
    "edit",
    "submit_review",
    "approve",
  ]);
  assert.deepEqual(actionsForRole("administrator"), [
    "read",
    "edit",
    "submit_review",
    "approve",
    "manage_permissions",
    ...ADMIN_ONLY_ACTIONS,
  ]);
  // build/activate/rollback belong to Project administrators, never a 5th role
  for (const role of ["reviewer", "editor", "viewer"] as PermissionRole[]) {
    for (const action of ADMIN_ONLY_ACTIONS)
      assert(!actionsForRole(role).includes(action), `${role} ${action}`);
    assert(!actionsForRole(role).includes("manage_permissions"));
  }
  assert.equal(MATRIX_ACTIONS.length, 9);
  assert.deepEqual(modeChoicesForScope("project"), []);
  assert.deepEqual(modeChoicesForScope("space"), ["inherit", "restricted"]);
  assert.deepEqual(modeChoicesForScope("document"), ["inherit", "custom"]);
  assert.equal(scopeKind({}), "project");
  assert.equal(scopeKind({ spaceId: "s" }), "space");
  assert.equal(scopeKind({ spaceId: "s", documentId: "d" }), "document");
  assert(ID_PATTERN.test("user-admin"));
  assert(!ID_PATTERN.test("-leading"));
  assert(!ID_PATTERN.test("has space"));
});

test("P2-T012: project scope view is the actor's server-derived synthesis per role", async () => {
  const admin = new FixturePermissionService();
  const view = await admin.getPermissions("project-airplm");
  assert.equal(view.value.principalId, "user-admin");
  assert.equal(view.value.spaceId, null);
  assert.equal(view.value.documentId, null);
  assert.equal(view.value.mode, "inherit");
  assert.deepEqual(view.value.sources, [
    {
      scope: "project",
      scopeId: "project-airplm",
      role: "administrator",
      inherited: false,
    },
  ]);
  assert.deepEqual(
    view.value.actions,
    [...actionsForRole("administrator")].sort(),
  );
  assert.match(view.etag, /^"[A-Za-z0-9_-]{1,128}"$/);

  const reviewer = new FixturePermissionService({ actorRole: "reviewer" });
  const r = await reviewer.getPermissions("project-airplm");
  assert.deepEqual(r.value.actions, [
    "approve",
    "edit",
    "read",
    "submit_review",
  ]);
  assert(!r.value.actions.includes("manage_permissions"));
  assert(!r.value.actions.includes("manage_project"));

  const viewer = new FixturePermissionService({ actorRole: "viewer" });
  const v = await viewer.getPermissions("project-airplm");
  assert.deepEqual(v.value.actions, ["read"]);
  assert.equal(sourceExplanation(v.value.sources[0]), "项目角色（直接）");

  // No Project membership → no sources → no read → masked same-shape 404
  const outsider = new FixturePermissionService({ actorRole: null });
  const err = await statusError(() =>
    outsider.getPermissions("project-airplm"),
  );
  assert.equal(err.status, 404);
  assert.equal(err.code, "NOT_FOUND");
  // Unknown project is the same masked 404
  const unknown = await statusError(() =>
    admin.getPermissions("project-other"),
  );
  assert.equal(unknown.status, 404);
});

test("P2-T012: inherit Space inherits the project role; restricted Space needs a direct grant except for administrators", async () => {
  const editor = new FixturePermissionService({ actorRole: "editor" });
  const inherit = await editor.getPermissions("project-airplm", {
    spaceId: "space-user-guide",
  });
  assert.equal(inherit.value.spaceId, "space-user-guide");
  assert.equal(inherit.value.mode, "inherit");
  assert.deepEqual(inherit.value.sources, [
    {
      scope: "project",
      scopeId: "project-airplm",
      role: "editor",
      inherited: true,
    },
  ]);
  assert.equal(sourceExplanation(inherit.value.sources[0]), "项目角色（继承）");
  assert.deepEqual(inherit.value.actions, ["edit", "read", "submit_review"]);

  // restricted: ordinary member without a Space grant is invisible (404)
  const restricted = await statusError(() =>
    editor.getPermissions("project-airplm", { spaceId: "space-api-spec" }),
  );
  assert.equal(restricted.status, 404);

  // the same member with a Space direct grant sees only that grant source
  const granted = new FixturePermissionService({
    actorRole: "editor",
    spaceGrants: [
      { spaceId: "space-api-spec", userId: "user-admin", role: "viewer" },
    ],
  });
  const g = await granted.getPermissions("project-airplm", {
    spaceId: "space-api-spec",
  });
  assert.equal(g.value.mode, "restricted");
  assert.deepEqual(g.value.sources, [
    {
      scope: "space",
      scopeId: "space-api-spec",
      role: "viewer",
      inherited: false,
    },
  ]);
  assert.deepEqual(g.value.actions, ["read"]);

  // Project administrators retain governance inside restricted Spaces
  const admin = new FixturePermissionService();
  const a = await admin.getPermissions("project-airplm", {
    spaceId: "space-api-spec",
  });
  assert.deepEqual(a.value.sources, [
    {
      scope: "project",
      scopeId: "project-airplm",
      role: "administrator",
      inherited: true,
    },
  ]);
  assert(a.value.actions.includes("manage_permissions"));
  assert(a.value.actions.includes("build"));
});

test("P2-T012: Space direct grants supplement inheritance; removing the grant keeps the inherited role", async () => {
  const svc = new FixturePermissionService({
    actorRole: "viewer",
    spaceGrants: [
      { spaceId: "space-user-guide", userId: "user-admin", role: "editor" },
    ],
  });
  const both = await svc.getPermissions("project-airplm", {
    spaceId: "space-user-guide",
  });
  assert.deepEqual(both.value.sources, [
    {
      scope: "project",
      scopeId: "project-airplm",
      role: "viewer",
      inherited: true,
    },
    {
      scope: "space",
      scopeId: "space-user-guide",
      role: "editor",
      inherited: false,
    },
  ]);
  assert.deepEqual(both.value.actions, ["edit", "read", "submit_review"]);

  // An administrator removes the Space grant: the inherited viewer role stays.
  const admin = new FixturePermissionService({
    spaceGrants: [
      { spaceId: "space-user-guide", userId: "user-viewer", role: "editor" },
    ],
  });
  const tag = await admin.getPermissions("project-airplm", {
    spaceId: "space-user-guide",
  });
  await admin.updatePermissions(
    "project-airplm",
    { userId: "user-viewer", role: null },
    tag.etag,
    { spaceId: "space-user-guide" },
  );
  const asViewer = new FixturePermissionService({ actorRole: "viewer" });
  const after = await asViewer.getPermissions("project-airplm", {
    spaceId: "space-user-guide",
  });
  assert.deepEqual(after.value.actions, ["read"]);
  assert.equal(after.value.sources.length, 1);
});

test("P2-T012: custom Document blocks ordinary inheritance and uses only Document grants; administrators keep governance", async () => {
  // Ordinary reviewer: the custom document hides inherited project/space sources.
  const reviewer = new FixturePermissionService({
    actorRole: "reviewer",
    spaceGrants: [
      { spaceId: "space-user-guide", userId: "user-admin", role: "editor" },
    ],
  });
  const blocked = await statusError(() =>
    reviewer.getPermissions("project-airplm", {
      spaceId: "space-user-guide",
      documentId: "doc-security-audit",
    }),
  );
  assert.equal(
    blocked.status,
    404,
    "custom document without a document grant is invisible",
  );

  // With a Document direct grant only that source applies.
  const granted = new FixturePermissionService({
    actorRole: "reviewer",
    spaceGrants: [
      { spaceId: "space-user-guide", userId: "user-admin", role: "editor" },
    ],
    documentGrants: [
      {
        documentId: "doc-security-audit",
        userId: "user-admin",
        role: "viewer",
      },
    ],
  });
  const doc = await granted.getPermissions("project-airplm", {
    documentId: "doc-security-audit",
  });
  assert.equal(
    doc.value.spaceId,
    "space-user-guide",
    "space resolved from the document",
  );
  assert.equal(doc.value.documentId, "doc-security-audit");
  assert.equal(doc.value.mode, "custom");
  assert.deepEqual(doc.value.sources, [
    {
      scope: "document",
      scopeId: "doc-security-audit",
      role: "viewer",
      inherited: false,
    },
  ]);
  assert.deepEqual(doc.value.actions, ["read"]);

  // Inherit document: project + space sources flow through (inherited=true for both).
  const inherit = await granted.getPermissions("project-airplm", {
    documentId: "doc-getting-started",
  });
  assert.equal(inherit.value.mode, "inherit");
  assert.deepEqual(inherit.value.sources, [
    {
      scope: "project",
      scopeId: "project-airplm",
      role: "reviewer",
      inherited: true,
    },
    {
      scope: "space",
      scopeId: "space-user-guide",
      role: "editor",
      inherited: true,
    },
  ]);

  // Administrator keeps governance even on a custom document.
  const admin = new FixturePermissionService();
  const a = await admin.getPermissions("project-airplm", {
    documentId: "doc-security-audit",
  });
  assert(a.value.actions.includes("manage_permissions"));
  assert.deepEqual(a.value.sources, [
    {
      scope: "project",
      scopeId: "project-airplm",
      role: "administrator",
      inherited: true,
    },
  ]);

  // Cross-scope mismatch (document of another space) is the same masked 404.
  const mismatch = await statusError(() =>
    admin.getPermissions("project-airplm", {
      spaceId: "space-api-spec",
      documentId: "doc-security-audit",
    }),
  );
  assert.equal(mismatch.status, 404);
});

test("P2-T012: explicit action check returns 200 when allowed, 403 when visible but insufficient, 422 for unknown action", async () => {
  const editor = new FixturePermissionService({ actorRole: "editor" });
  const ok = await editor.getPermissions("project-airplm", { action: "edit" });
  assert(ok.value.actions.includes("edit"));
  const forbidden = await statusError(() =>
    editor.getPermissions("project-airplm", { action: "approve" }),
  );
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.code, "FORBIDDEN");
  const invalid = await statusError(() =>
    editor.getPermissions("project-airplm", { action: "publish" }),
  );
  assert.equal(invalid.status, 422);
  assert.equal(
    describePermissionProblem(422, {
      code: "VALIDATION_FAILED",
      errors: [{ pointer: "/action" }],
    }),
    "动作名称无效。",
  );
  // A successful check never executes anything: the view is unchanged.
  const again = await editor.getPermissions("project-airplm");
  assert.deepEqual(again.value, ok.value);
  assert.equal(again.etag, ok.etag, "same representation → same ETag");
});

test("P2-T012: updatePermissions requires manage_permissions (viewer 403 from the server, not hidden), If-Match 428/412, and rotates the ETag through the generation", async () => {
  const viewer = new FixturePermissionService({ actorRole: "viewer" });
  const tag = await viewer.getPermissions("project-airplm");
  const forbidden = await statusError(() =>
    viewer.updatePermissions(
      "project-airplm",
      { userId: "user-editor", role: "reviewer" },
      tag.etag,
    ),
  );
  assert.equal(forbidden.status, 403);
  assert.equal(
    describePermissionProblem(403, { code: "FORBIDDEN" }),
    "服务器拒绝：当前主体在该作用域不具备所需动作（403）。",
  );

  const admin = new FixturePermissionService();
  const before = await admin.getPermissions("project-airplm", {
    spaceId: "space-user-guide",
  });
  const missing = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-editor", role: "reviewer" },
      "",
      { spaceId: "space-user-guide" },
    ),
  );
  assert.equal(missing.status, 428);
  const stale = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-editor", role: "reviewer" },
      '"stale"',
      { spaceId: "space-user-guide" },
    ),
  );
  assert.equal(stale.status, 412);
  assert.equal(stale.code, "RESOURCE_CONFLICT");

  const written = await admin.updatePermissions(
    "project-airplm",
    { userId: "user-editor", role: "reviewer" },
    before.etag,
    { spaceId: "space-user-guide" },
  );
  // The response is the ACTOR's own effective view (not the target's).
  assert.equal(written.value.principalId, "user-admin");
  assert.notEqual(
    written.etag,
    before.etag,
    "generation rotates the permission ETag",
  );
  // The old tag is now stale everywhere (revoke/regrant never reuses a generation).
  const replay = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-editor", role: "reviewer" },
      before.etag,
      { spaceId: "space-user-guide" },
    ),
  );
  assert.equal(replay.status, 412);
  // Even an unrelated scope's tag from the previous generation is stale.
  const projectTagBefore = await admin.getPermissions("project-airplm");
  await admin.updatePermissions(
    "project-airplm",
    { userId: "user-editor", role: null },
    written.etag,
    { spaceId: "space-user-guide" },
  );
  const projectStale = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-viewer", role: "editor" },
      projectTagBefore.etag,
    ),
  );
  assert.equal(projectStale.status, 412);
});

test("P2-T012: last eligible Project administrator cannot be removed or demoted (409 LAST_ADMINISTRATOR) until a spare is promoted", async () => {
  const admin = new FixturePermissionService();
  const tag = await admin.getPermissions("project-airplm");
  const demote = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-admin", role: "viewer" },
      tag.etag,
    ),
  );
  assert.equal(demote.status, 409);
  assert.equal(demote.code, "LAST_ADMINISTRATOR");
  assert.match(demote.message, /先在其他成员身上授予管理员角色/);
  const remove = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-admin", role: null },
      tag.etag,
    ),
  );
  assert.equal(remove.status, 409);
  // Nothing mutated: the same tag still matches and the actor stays administrator.
  const unchanged = await admin.getPermissions("project-airplm");
  assert.equal(unchanged.etag, tag.etag);
  assert(unchanged.value.actions.includes("manage_project"));

  // Promote a spare administrator, then self-demotion is allowed.
  const promoted = await admin.updatePermissions(
    "project-airplm",
    { userId: "user-editor", role: "administrator" },
    tag.etag,
  );
  const demoted = await admin.updatePermissions(
    "project-airplm",
    { userId: "user-admin", role: "viewer" },
    promoted.etag,
  );
  assert.deepEqual(
    demoted.value.actions,
    ["read"],
    "acknowledged with the reduced view",
  );
  // Governance is lost immediately afterwards (propagated through the generation).
  const afterwards = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-viewer", role: "editor" },
      demoted.etag,
    ),
  );
  assert.equal(afterwards.status, 403);
});

test("P2-T012: self-removal of a non-last administrator is acknowledged with an empty-actions view", async () => {
  const admin = new FixturePermissionService({
    members: [
      { userId: "user-admin", role: "administrator" },
      { userId: "user-spare", role: "administrator" },
    ],
  });
  const tag = await admin.getPermissions("project-airplm");
  const gone = await admin.updatePermissions(
    "project-airplm",
    { userId: "user-admin", role: null },
    tag.etag,
  );
  assert.deepEqual(gone.value.actions, []);
  assert.deepEqual(gone.value.sources, []);
  // Subsequent reads are masked (no read → 404).
  const masked = await statusError(() =>
    admin.getPermissions("project-airplm"),
  );
  assert.equal(masked.status, 404);
});

test("P2-T012: mode changes are explicit per scope; Project mode is immutable; admission validates the target user", async () => {
  const admin = new FixturePermissionService();
  const project = await admin.getPermissions("project-airplm");
  const projectMode = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-editor", role: "editor", mode: "restricted" },
      project.etag,
    ),
  );
  assert.equal(projectMode.status, 422);
  assert.match(projectMode.message, /项目范围不可更改/);

  const space = await admin.getPermissions("project-airplm", {
    spaceId: "space-user-guide",
  });
  const badSpaceMode = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-editor", role: "editor", mode: "custom" },
      space.etag,
      { spaceId: "space-user-guide" },
    ),
  );
  assert.equal(badSpaceMode.status, 422);
  const restricted = await admin.updatePermissions(
    "project-airplm",
    { userId: "user-editor", role: "editor", mode: "restricted" },
    space.etag,
    { spaceId: "space-user-guide" },
  );
  assert.equal(restricted.value.mode, "restricted");
  // An ordinary viewer is now invisible in that Space; the granted editor stays.
  const viewer = new FixturePermissionService({ actorRole: "viewer" });
  viewer.setSpaceMode("space-user-guide", "restricted");
  assert.equal(
    (
      await statusError(() =>
        viewer.getPermissions("project-airplm", {
          spaceId: "space-user-guide",
        }),
      )
    ).status,
    404,
  );

  const doc = await admin.getPermissions("project-airplm", {
    documentId: "doc-getting-started",
  });
  const custom = await admin.updatePermissions(
    "project-airplm",
    { userId: "user-reviewer", role: "viewer", mode: "custom" },
    doc.etag,
    { documentId: "doc-getting-started" },
  );
  assert.equal(custom.value.mode, "custom");
  const badDocMode = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-reviewer", role: "viewer", mode: "restricted" },
      custom.etag,
      { documentId: "doc-getting-started" },
    ),
  );
  assert.equal(badDocMode.status, 422);

  // Admission: a user outside the organization/project is 422 /userId.
  const stranger = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-stranger", role: "viewer" },
      custom.etag,
      { documentId: "doc-getting-started" },
    ),
  );
  assert.equal(stranger.status, 422);
  assert.match(stranger.message, /准入成员/);
  const badId = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "bad id!", role: "viewer" },
      custom.etag,
    ),
  );
  assert.equal(badId.status, 422);
});

test("P2-T012: archived Space/Project freeze permission writes while reads stay open; outsiders get the masked 404 before any write check", async () => {
  const admin = new FixturePermissionService();
  admin.archiveSpace("space-api-spec");
  const read = await admin.getPermissions("project-airplm", {
    spaceId: "space-api-spec",
  });
  assert(read.value.actions.includes("read"));
  const frozen = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-editor", role: "viewer" },
      read.etag,
      { spaceId: "space-api-spec" },
    ),
  );
  assert.equal(frozen.status, 409);
  assert.equal(frozen.code, "ARCHIVED");

  admin.archiveProject();
  const project = await admin.getPermissions("project-airplm");
  const projectFrozen = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { userId: "user-editor", role: "viewer" },
      project.etag,
    ),
  );
  assert.equal(projectFrozen.status, 409);

  const outsider = new FixturePermissionService({ actorRole: null });
  const masked = await statusError(() =>
    outsider.updatePermissions(
      "project-airplm",
      { userId: "user-editor", role: "viewer" },
      '"any"',
    ),
  );
  assert.equal(masked.status, 404);
});

test("P2-T012: HTTP service composes the two formal operations with scope query, If-Match and problem mapping", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const originalFetch = globalThis.fetch;
  const view = {
    principalId: "u",
    organizationId: "o",
    projectId: "p",
    spaceId: "s",
    documentId: null,
    mode: "inherit",
    actions: ["read"],
    sources: [
      { scope: "project", scopeId: "p", role: "viewer", inherited: true },
    ],
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    const headers = new Headers(init?.headers);
    if (init?.method === "PUT" && headers.get("if-match") === '"stale"') {
      return new Response(
        JSON.stringify({ code: "RESOURCE_CONFLICT", status: 412 }),
        {
          status: 412,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }
    if (init?.method === "PUT" && headers.get("if-match") === '"last"') {
      return new Response(
        JSON.stringify({ code: "LAST_ADMINISTRATOR", status: 409 }),
        {
          status: 409,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }
    return new Response(JSON.stringify(view), {
      status: 200,
      headers: { "Content-Type": "application/json", ETag: '"fresh"' },
    });
  }) as typeof fetch;
  try {
    const http = new HttpPermissionService("/api/v1/", () => ({
      Authorization: "Bearer t",
    }));
    const got = await http.getPermissions("p", {
      spaceId: "s",
      action: "read",
    });
    assert.equal(got.etag, '"fresh"');
    assert.deepEqual(got.value, view);
    assert.equal(
      calls[0].url,
      "/api/v1/projects/p/permissions?spaceId=s&action=read",
    );
    assert.equal(
      new Headers(calls[0].init.headers).get("authorization"),
      "Bearer t",
    );

    const put = await http.updatePermissions(
      "p",
      { userId: "u2", role: null, mode: "restricted" },
      '"fresh"',
      { spaceId: "s" },
    );
    assert.equal(put.etag, '"fresh"');
    assert.equal(calls[1].url, "/api/v1/projects/p/permissions?spaceId=s");
    assert.equal(calls[1].init.method, "PUT");
    const sent = new Headers(calls[1].init.headers);
    assert.equal(sent.get("if-match"), '"fresh"');
    assert.equal(sent.get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(String(calls[1].init.body)), {
      userId: "u2",
      role: null,
      mode: "restricted",
    });

    const stale = await statusError(() =>
      http.updatePermissions("p", { userId: "u2", role: "viewer" }, '"stale"'),
    );
    assert.equal(stale.status, 412);
    assert.equal(stale.code, "RESOURCE_CONFLICT");
    const last = await statusError(() =>
      http.updatePermissions("p", { userId: "u", role: null }, '"last"'),
    );
    assert.equal(last.status, 409);
    assert.equal(last.code, "LAST_ADMINISTRATOR");
    assert.equal(
      calls[3].url,
      "/api/v1/projects/p/permissions",
      "project scope sends no query",
    );

    const modeOnly = await http.updatePermissions(
      "p",
      { mode: "inherit" },
      '"fresh"',
      { spaceId: "s" },
    );
    assert.equal(modeOnly.etag, '"fresh"');
    assert.deepEqual(JSON.parse(String(calls[4].init.body)), {
      mode: "inherit",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("updatePermissions supports mode-only scope switches without modifying grants", async () => {
  const admin = new FixturePermissionService({ actorId: "user-admin" });
  const initialSpace = await admin.getPermissions("project-airplm", {
    spaceId: "space-user-guide",
  });
  assert.equal(initialSpace.value.mode, "inherit");

  const restricted = await admin.updatePermissions(
    "project-airplm",
    { mode: "restricted" },
    initialSpace.etag,
    { spaceId: "space-user-guide" },
  );
  assert.equal(restricted.value.mode, "restricted");
  assert.notEqual(restricted.etag, initialSpace.etag);

  const restored = await admin.updatePermissions(
    "project-airplm",
    { mode: "inherit" },
    restricted.etag,
    { spaceId: "space-user-guide" },
  );
  assert.equal(restored.value.mode, "inherit");

  const initialDoc = await admin.getPermissions("project-airplm", {
    documentId: "doc-getting-started",
  });
  const customDoc = await admin.updatePermissions(
    "project-airplm",
    { mode: "custom" },
    initialDoc.etag,
    { documentId: "doc-getting-started" },
  );
  assert.equal(customDoc.value.mode, "custom");

  // Project scope rejects mode-only updates (422)
  const projectHead = await admin.getPermissions("project-airplm");
  const projectErr = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { mode: "inherit" },
      projectHead.etag,
    ),
  );
  assert.equal(projectErr.status, 422);

  // role without userId/teamId is rejected even when mode is provided
  const malformedErr = await statusError(() =>
    admin.updatePermissions(
      "project-airplm",
      { role: "editor", mode: "restricted" } as unknown as {
        mode: "restricted";
      },
      customDoc.etag,
      { spaceId: "space-user-guide" },
    ),
  );
  assert.equal(malformedErr.status, 422);
});
