import { FixtureOrganizationMemberService } from "../fixtures/services/organizationMemberServiceFixture.ts";
import { FixturePermissionService } from "../fixtures/services/permissionServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  describeOrganizationMemberProblem,
  LAST_ORGANIZATION_ADMINISTRATOR,
  NO_INVITATION_NOTE,
} from "../services/organizationMemberService.ts";

const statusError = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (err) {
    return err as Error & { status?: number; code?: string };
  }
  throw new Error("Expected the call to reject");
};

const adminFixture = () =>
  new FixtureOrganizationMemberService({
    members: [
      {
        userId: "user-admin",
        displayName: "组织管理员",
        role: "administrator",
        lastAdministrator: true,
        etag: '"orgmember-administrator"',
      },
      {
        userId: "user-editor",
        displayName: "内容编辑",
        role: "editor",
        lastAdministrator: false,
        etag: '"orgmember-editor"',
      },
    ],
  });

test("P7-T002: organization roster sorts identities and flags the only administrator", async () => {
  const service = adminFixture();
  const page = await service.listMembers("org-1");
  assert.deepEqual(
    page.items.map((member) => member.userId),
    ["user-admin", "user-editor"],
  );
  assert.equal(
    page.items.find((member) => member.userId === "user-admin")
      ?.lastAdministrator,
    true,
  );
  assert.equal(page.items[1].lastAdministrator, false);
  assert.equal(page.nextCursor, null);
});

test("P7-T002: adding an identity reuses the admission contract and rejects duplicates", async () => {
  const service = adminFixture();
  const created = await service.createMember("org-1", {
    userId: "user-reviewer",
    role: "reviewer",
  });
  assert.equal(created.value.role, "reviewer");
  assert.equal(created.value.lastAdministrator, false);
  assert.equal(created.etag, created.value.etag);

  const duplicate = await statusError(() =>
    service.createMember("org-1", { userId: "user-reviewer", role: "viewer" }),
  );
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.code, "MEMBERSHIP_EXISTS");

  const badRole = await statusError(() =>
    service.createMember("org-1", {
      // The API accepts only the four default roles; there is no fifth role.
      role: "owner" as never,
      userId: "user-2",
    }),
  );
  assert.equal(badRole.status, 422);
});

test("P7-T002: organization role updates require an exact ETag and protect the last administrator", async () => {
  const service = adminFixture();

  const missing = await statusError(() =>
    service.updateMember("org-1", "user-editor", { role: "viewer" }, ""),
  );
  assert.equal(missing.status, 428);

  const stale = await statusError(() =>
    service.updateMember(
      "org-1",
      "user-editor",
      { role: "viewer" },
      '"orgmember-stale"',
    ),
  );
  assert.equal(stale.status, 412);

  const updated = await service.updateMember(
    "org-1",
    "user-editor",
    { role: "reviewer" },
    '"orgmember-editor"',
  );
  assert.equal(updated.value.role, "reviewer");
  assert.equal(updated.etag, updated.value.etag);
  assert.match(updated.etag, /reviewer/);

  const demoteLast = await statusError(() =>
    service.updateMember(
      "org-1",
      "user-admin",
      { role: "viewer" },
      '"orgmember-administrator"',
    ),
  );
  assert.equal(demoteLast.status, 409);
  assert.equal(demoteLast.code, "LAST_ADMINISTRATOR");
  assert.equal(demoteLast.message, LAST_ORGANIZATION_ADMINISTRATOR);

  // Once another administrator exists the demotion is allowed.
  await service.createMember("org-1", {
    userId: "user-second-admin",
    role: "administrator",
  });
  const allowed = await service.updateMember(
    "org-1",
    "user-admin",
    { role: "viewer" },
    '"orgmember-administrator"',
  );
  assert.equal(allowed.value.role, "viewer");
});

test("P7-T002: removing the last administrator fails; ordinary removals shrink the roster", async () => {
  const service = adminFixture();
  const last = await statusError(() =>
    service.removeMember("org-1", "user-admin"),
  );
  assert.equal(last.status, 409);
  assert.equal(last.code, "LAST_ADMINISTRATOR");

  await service.removeMember("org-1", "user-editor");
  const page = await service.listMembers("org-1");
  assert.deepEqual(
    page.items.map((member) => member.userId),
    ["user-admin"],
  );
});

test("P7-T002: non-administrators receive 403 for every mutation path", async () => {
  const service = new FixtureOrganizationMemberService({ readOnly: true });
  const create = await statusError(() =>
    service.createMember("org-1", { userId: "user-2", role: "viewer" }),
  );
  assert.equal(create.status, 403);
  const update = await statusError(() =>
    service.updateMember(
      "org-1",
      "user-viewer",
      { role: "reviewer" },
      '"orgmember-fixture-viewer"',
    ),
  );
  assert.equal(update.status, 403);
  const remove = await statusError(() =>
    service.removeMember("org-1", "user-viewer"),
  );
  assert.equal(remove.status, 403);

  // The roster itself stays readable, so a viewer still gets an explanation
  // instead of an opaque failure.
  const page = await service.listMembers("org-1");
  assert.equal(page.items.length, 4);
});

test("P7-T002: problem mapping keeps invitation and role semantics explicit", () => {
  assert.match(NO_INVITATION_NOTE, /邀请/);
  assert.equal(
    describeOrganizationMemberProblem(409, { code: "LAST_ADMINISTRATOR" }),
    LAST_ORGANIZATION_ADMINISTRATOR,
  );
  assert.match(
    describeOrganizationMemberProblem(422, {
      code: "VALIDATION_FAILED",
      errors: [{ pointer: "/role" }],
    }),
    /四类默认角色/,
  );
  assert.match(
    describeOrganizationMemberProblem(422, {
      code: "VALIDATION_FAILED",
      errors: [{ pointer: "/userId" }],
    }),
    /邀请/,
  );
});

test("P7-T002: explanation distinguishes organization, direct and team sources", async () => {
  const service = new FixturePermissionService({
    members: [
      { userId: "user-admin", role: "administrator" },
      { userId: "user-editor", role: "editor" },
    ],
    orgRoles: { "user-admin": "administrator", "user-editor": "editor" },
    teams: [
      { teamId: "team-platform", name: "平台工程", userIds: ["user-editor"] },
    ],
    spaceTeamGrants: [
      {
        spaceId: "space-user-guide",
        teamId: "team-platform",
        role: "reviewer",
      },
    ],
  });

  const explanation = await service.explainPermissions(
    "project-airplm",
    "user-editor",
    { spaceId: "space-user-guide" },
  );
  assert.equal(explanation.userId, "user-editor");
  assert.equal(explanation.organizationRole, "editor");
  assert.equal(explanation.effectiveProjectRole, "editor");
  const organization = explanation.sources.find(
    (source) => source.kind === "organization",
  );
  assert.equal(organization?.role, "editor");
  assert.equal(organization?.inherited, false);
  const direct = explanation.sources.find((source) => source.kind === "direct");
  assert.equal(direct?.scope, "project");
  assert.equal(direct?.role, "editor");
  const team = explanation.sources.find((source) => source.kind === "team");
  assert.equal(team?.teamName, "平台工程");
  assert.equal(team?.scope, "space");
  assert.equal(team?.role, "reviewer");
  assert(
    explanation.sources.some((source) => source.kind === "organization") &&
      explanation.sources.some((source) => source.kind === "direct") &&
      explanation.sources.some((source) => source.kind === "team"),
  );
  // Highest action set wins across the direct project and inherited team roles.
  assert(explanation.effectiveActions.includes("edit"));
  assert(explanation.effectiveActions.includes("approve"));
});

test("P7-T002: removing a direct grant never removes the inherited team source", async () => {
  const service = new FixturePermissionService({
    members: [
      { userId: "user-admin", role: "administrator" },
      { userId: "user-editor", role: "editor" },
    ],
    orgRoles: { "user-admin": "administrator", "user-editor": "editor" },
    teams: [
      { teamId: "team-platform", name: "平台工程", userIds: ["user-editor"] },
    ],
    spaceTeamGrants: [
      {
        spaceId: "space-user-guide",
        teamId: "team-platform",
        role: "reviewer",
      },
    ],
    spaceGrants: [
      { spaceId: "space-user-guide", userId: "user-editor", role: "viewer" },
    ],
  });

  const scope = { spaceId: "space-user-guide" };
  const before = await service.getPermissions("project-airplm", scope);
  const explanation = await service.explainPermissions(
    "project-airplm",
    "user-editor",
    scope,
  );
  assert.equal(explanation.directRole, "viewer");
  assert(
    explanation.sources.some(
      (source) => source.kind === "team" && source.role === "reviewer",
    ),
  );

  await service.updatePermissions(
    "project-airplm",
    { userId: "user-editor", role: null },
    before.etag,
    scope,
  );

  const after = await service.explainPermissions(
    "project-airplm",
    "user-editor",
    scope,
  );
  assert.equal(after.directRole, null);
  const team = after.sources.find((source) => source.kind === "team");
  assert.equal(team?.role, "reviewer");
  assert.equal(team?.scope, "space");
  assert(after.effectiveActions.includes("read"));
  assert(after.effectiveActions.includes("approve"));
});

test("P7-T002: blocked reasons explain restricted spaces and custom documents", async () => {
  const service = new FixturePermissionService();

  const restricted = await service.explainPermissions(
    "project-airplm",
    "user-viewer",
    { spaceId: "space-api-spec" },
  );
  assert.equal(restricted.blockedReason, "SPACE_RESTRICTED");
  assert.deepEqual(restricted.effectiveActions, []);

  const custom = await service.explainPermissions(
    "project-airplm",
    "user-viewer",
    { documentId: "doc-security-audit" },
  );
  assert.equal(custom.blockedReason, "DOCUMENT_CUSTOM");
});

test("P7-T002: explanation masks non-members and refuses viewers without manage permission", async () => {
  const service = new FixturePermissionService();

  const ghost = await statusError(() =>
    service.explainPermissions("project-airplm", "user-ghost"),
  );
  assert.equal(ghost.status, 404);

  const viewer = new FixturePermissionService({ actorRole: "viewer" });
  const forbidden = await statusError(() =>
    viewer.explainPermissions("project-airplm", "user-editor"),
  );
  assert.equal(forbidden.status, 403);

  const invalid = await statusError(() =>
    service.explainPermissions("project-airplm", "bad id"),
  );
  assert.equal(invalid.status, 422);
});

test("P7-T002: the only effective project administrator is reported as protected", async () => {
  const service = new FixturePermissionService({
    members: [{ userId: "user-admin", role: "administrator" }],
    orgRoles: { "user-admin": "administrator" },
  });
  const explanation = await service.explainPermissions(
    "project-airplm",
    "user-admin",
  );
  assert.equal(explanation.effectiveProjectRole, "administrator");
  assert.equal(explanation.lastAdministrator, true);
});

test("2026-11-19: fixture usernames are derived, unique and editable", async () => {
  const service = new FixtureOrganizationMemberService({
    organizationId: "org-1",
  });
  const first = await service.createMember("org-1", {
    email: "new@example.com",
    displayName: "New User",
    initialPassword: "password 1",
    role: "editor",
  });
  assert.equal(first.value.username, "new");

  const second = await service.createMember("org-1", {
    email: "new@example.org",
    displayName: "Second New",
    initialPassword: "password 1",
    role: "viewer",
  });
  assert.equal(second.value.username, "new-2");

  const duplicate = await statusError(() =>
    service.createMember("org-1", {
      email: "third@example.com",
      displayName: "Third",
      initialPassword: "password 1",
      username: "new",
      role: "viewer",
    }),
  );
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.code, "USERNAME_EXISTS");

  const updated = await service.updateMember(
    "org-1",
    second.value.userId,
    { username: "second-new" },
    second.etag,
  );
  assert.equal(updated.value.username, "second-new");
});
