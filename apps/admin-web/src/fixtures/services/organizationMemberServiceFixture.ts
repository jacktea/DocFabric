// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import { permissionHttpError } from "../../services/permissionService.ts";
import { ID_PATTERN, MATRIX_ROLES } from "../../services/permissionService.ts";
import type {
  OrganizationMemberService,
  CoreOrganizationMember,
  CoreOrganizationMemberList,
  CoreCreateOrganizationMember,
  CoreUpdateOrganizationMember,
} from "../../services/organizationMemberService.ts";
import { describeOrganizationMemberProblem } from "../../services/organizationMemberService.ts";

export class FixtureOrganizationMemberService implements OrganizationMemberService {
  readonly demo = true;
  private organizationId: string;
  private members: Map<string, CoreOrganizationMember>;
  private readOnly: boolean;

  constructor(options: FixtureOrganizationMemberOptions = {}) {
    this.organizationId = options.organizationId ?? "org-1";
    this.readOnly = options.readOnly ?? false;
    this.members = new Map(
      (
        options.members ??
        DEFAULT_MEMBERS.map((member) => ({
          ...member,
          lastAdministrator: false,
        }))
      ).map((member) => [member.userId, { ...member }]),
    );
    this.refreshLastAdministrator();
  }

  private refreshLastAdministrator() {
    const administrators = [...this.members.values()].filter(
      (member) => member.role === "administrator",
    );
    for (const member of this.members.values()) {
      member.lastAdministrator =
        member.role === "administrator" && administrators.length === 1;
    }
  }

  private etag(member: CoreOrganizationMember): string {
    return `"orgmember-fixture-${member.role}-${member.displayName}-${member.email ?? ""}-${member.username ?? ""}-${member.status ?? "active"}"`;
  }

  private fail(
    status: number,
    body: { code?: string; errors?: { pointer?: string }[] },
  ): never {
    throw permissionHttpError(
      status,
      body,
      "fixture",
      describeOrganizationMemberProblem(status, body),
    );
  }

  private requireAdministrator() {
    if (this.readOnly) {
      this.fail(403, { code: "FORBIDDEN" });
    }
  }

  private usernameTaken(username: string, exceptUserId?: string): boolean {
    for (const member of this.members.values()) {
      if (member.userId !== exceptUserId && member.username === username) {
        return true;
      }
    }
    return false;
  }

  private allocateUsername(base: string): string {
    for (let suffix = 1; suffix <= 1000; suffix += 1) {
      const tail = suffix === 1 ? "" : `-${suffix}`;
      const candidate = `${base.slice(0, Math.max(3, 32 - tail.length))}${tail}`;
      if (!this.usernameTaken(candidate)) {
        return candidate;
      }
    }
    return base;
  }

  private requireMember(userId: string): CoreOrganizationMember {
    const member = this.members.get(userId);
    if (!member) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    return member;
  }

  async listMembers(
    organizationId: string,
    cursor?: string,
    limit = 100,
  ): Promise<CoreOrganizationMemberList> {
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/limit" }],
      });
    }
    const sorted = [...this.members.values()]
      .sort((a, b) => a.userId.localeCompare(b.userId))
      .filter((member) => !cursor || member.userId > cursor)
      .slice(0, limit + 1);
    const page = sorted.slice(0, limit).map((member) => ({ ...member }));
    return {
      items: page,
      nextCursor:
        sorted.length > limit ? (page[page.length - 1]?.userId ?? null) : null,
    };
  }

  async createMember(
    organizationId: string,
    input: CoreCreateOrganizationMember,
  ): Promise<{ value: CoreOrganizationMember; etag: string }> {
    this.requireAdministrator();
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    if (!MATRIX_ROLES.includes(input.role)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/role" }],
      });
    }
    const byEmail = Boolean(input.email);
    const userId = byEmail
      ? `usr-${input.email!.replace(/[^a-zA-Z0-9]/g, "-")}`
      : (input.userId ?? "");
    const requestedUsername = input.username?.trim().toLowerCase() ?? "";
    if (
      byEmail &&
      requestedUsername &&
      !USERNAME_PATTERN.test(requestedUsername)
    ) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/username" }],
      });
    }
    if (!byEmail && requestedUsername) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/userId" }],
      });
    }
    if (!ID_PATTERN.test(userId)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: byEmail ? "/email" : "/userId" }],
      });
    }
    if (byEmail && this.members.has(userId)) {
      this.fail(409, { code: "EMAIL_EXISTS" });
    }
    if (this.members.has(userId)) {
      this.fail(409, { code: "MEMBERSHIP_EXISTS" });
    }
    if (byEmail && (!input.displayName || !input.initialPassword)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/displayName" }],
      });
    }
    let username: string | undefined;
    if (byEmail) {
      if (requestedUsername) {
        if (this.usernameTaken(requestedUsername)) {
          this.fail(409, { code: "USERNAME_EXISTS" });
        }
        username = requestedUsername;
      } else {
        username = this.allocateUsername(derivedUsername(input.email!));
      }
    }
    const member: CoreOrganizationMember = {
      userId,
      displayName: byEmail ? input.displayName! : userId,
      email: byEmail ? input.email : undefined,
      username,
      status: "active",
      hasPassword: byEmail,
      mustChangePassword: byEmail,
      role: input.role,
      lastAdministrator: false,
      etag: '"pending"',
    };
    member.etag = this.etag(member);
    this.members.set(userId, member);
    this.refreshLastAdministrator();
    return { value: structuredClone(member), etag: member.etag };
  }

  async updateMember(
    organizationId: string,
    userId: string,
    input: CoreUpdateOrganizationMember,
    etag: string,
  ): Promise<{ value: CoreOrganizationMember; etag: string }> {
    this.requireAdministrator();
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    const member = this.requireMember(userId);
    if (input.role !== undefined && !MATRIX_ROLES.includes(input.role)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/role" }],
      });
    }
    if (!etag) {
      this.fail(428, { code: "PRECONDITION_REQUIRED" });
    }
    if (etag !== member.etag) {
      this.fail(412, { code: "RESOURCE_CONFLICT" });
    }
    if (
      member.role === "administrator" &&
      input.role !== undefined &&
      input.role !== "administrator" &&
      member.lastAdministrator
    ) {
      this.fail(409, { code: "LAST_ADMINISTRATOR" });
    }
    if (input.role !== undefined) member.role = input.role;
    if (input.displayName !== undefined) member.displayName = input.displayName;
    if (input.email !== undefined) member.email = input.email;
    if (input.username !== undefined) {
      const next = input.username.trim().toLowerCase();
      if (!USERNAME_PATTERN.test(next)) {
        this.fail(422, {
          code: "VALIDATION_FAILED",
          errors: [{ pointer: "/username" }],
        });
      }
      if (this.usernameTaken(next, userId)) {
        this.fail(409, { code: "USERNAME_EXISTS" });
      }
      member.username = next;
    }
    if (input.status !== undefined) member.status = input.status;
    member.etag = this.etag(member);
    this.refreshLastAdministrator();
    return { value: structuredClone(member), etag: member.etag };
  }

  async resetPassword(
    organizationId: string,
    userId: string,
    password?: string,
  ): Promise<{ temporaryPassword?: string; mustChangePassword: boolean }> {
    this.requireAdministrator();
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    const member = this.requireMember(userId);
    const temporaryPassword =
      password ??
      `Temp-${Math.random().toString(36).slice(2, 10)}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
    member.mustChangePassword = true;
    member.hasPassword = true;
    return {
      temporaryPassword: password ? undefined : temporaryPassword,
      mustChangePassword: true,
    };
  }

  async removeMember(organizationId: string, userId: string): Promise<void> {
    this.requireAdministrator();
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    const member = this.requireMember(userId);
    if (member.lastAdministrator) {
      this.fail(409, { code: "LAST_ADMINISTRATOR" });
    }
    this.members.delete(userId);
    this.refreshLastAdministrator();
  }
}

function derivedUsername(email: string): string {
  const base = email
    .split("@")[0]
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 32)
    .replace(/[._-]+$/g, "");
  return base.length >= 3 ? base : "user";
}

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/;

const DEFAULT_MEMBERS: CoreOrganizationMember[] = [
  {
    userId: "user-admin",
    displayName: "组织管理员",
    role: "administrator",
    lastAdministrator: false,
    etag: '"orgmember-fixture-administrator"',
  },
  {
    userId: "user-admin",
    displayName: "组织管理员",
    username: "admin",
    role: "administrator",
    lastAdministrator: false,
    etag: '"orgmember-fixture-administrator"',
  },
  {
    userId: "user-reviewer",
    displayName: "内容审核",
    username: "reviewer",
    role: "reviewer",
    lastAdministrator: false,
    etag: '"orgmember-fixture-reviewer"',
  },
  {
    userId: "user-editor",
    displayName: "内容编辑",
    username: "editor",
    role: "editor",
    lastAdministrator: false,
    etag: '"orgmember-fixture-editor"',
  },
  {
    userId: "user-viewer",
    displayName: "只读成员",
    username: "viewer",
    role: "viewer",
    lastAdministrator: false,
    etag: '"orgmember-fixture-viewer"',
  },
];

export interface FixtureOrganizationMemberOptions {
  organizationId?: string;
  members?: CoreOrganizationMember[];
  /** Demo the 403 path without changing the visible roster. */
  readOnly?: boolean;
}
