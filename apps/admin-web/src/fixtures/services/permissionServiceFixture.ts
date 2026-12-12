// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Tagged } from "../../services/editorService.ts";
import type {
  PermissionService,
  PermissionRole,
  CorePermissionView,
  PermissionScopeQuery,
  PermissionAction,
  CorePermissionUpdate,
  CoreEffectivePermissionExplanation,
  CoreEffectivePermissionSource,
  CorePermissionSource,
} from "../../services/permissionService.ts";
import {
  permissionHttpError,
  ROLE_RANK,
} from "../../services/permissionService.ts";
import {
  modeChoicesForScope,
  ID_PATTERN,
  scopeKind,
  MATRIX_ACTIONS,
  ADMIN_ONLY_ACTIONS,
  actionsForRole,
} from "../../services/permissionService.ts";
import { BASE_ACTIONS } from "../../services/permissionService.ts";

export class FixturePermissionService implements PermissionService {
  readonly demo = true;
  private projectId: string;
  private organizationId: string;
  private actorId: string;
  private projectMemberships: Map<string, PermissionRole>;
  private orgMembers: Set<string>;
  private orgRoles: Map<string, PermissionRole>;
  private spaces: Map<string, FixtureSpace>;
  private documents: Map<string, FixtureDocument>;
  private spaceGrants: Map<string, Map<string, PermissionRole>>;
  private documentGrants: Map<string, Map<string, PermissionRole>>;
  private teams: Map<string, FixtureTeam>;
  private projectTeamGrants: Map<string, PermissionRole>;
  private spaceTeamGrants: Map<string, Map<string, PermissionRole>>;
  private projectLifecycle: "active" | "archived" = "active";
  private generation = 1;

  constructor(options: FixturePermissionsOptions = {}) {
    this.projectId = options.projectId ?? "project-airplm";
    this.organizationId = options.organizationId ?? "org-1";
    this.actorId = options.actorId ?? "user-admin";
    const members = options.members ?? [
      { userId: "user-admin", role: "administrator" as const },
      { userId: "user-reviewer", role: "reviewer" as const },
      { userId: "user-editor", role: "editor" as const },
      { userId: "user-viewer", role: "viewer" as const },
    ];
    this.projectMemberships = new Map(members.map((m) => [m.userId, m.role]));
    this.orgMembers = new Set(
      options.orgMembers ?? members.map((m) => m.userId),
    );
    // Organization roles are an admission/back-office label only; they never
    // supply a Project source or action (ADR-039/ADR-042).
    this.orgRoles = new Map(
      Object.entries(
        options.orgRoles ??
          Object.fromEntries(members.map((m) => [m.userId, m.role])),
      ),
    );
    this.spaces = new Map(
      (options.spaces ?? DEFAULT_FIXTURE_SPACES).map((s) => [s.id, { ...s }]),
    );
    this.documents = new Map(
      (options.documents ?? DEFAULT_FIXTURE_DOCUMENTS).map((d) => [
        d.id,
        { ...d },
      ]),
    );
    this.spaceGrants = new Map();
    for (const grant of options.spaceGrants ?? []) {
      this.grant(this.spaceGrants, grant.spaceId, grant.userId, grant.role);
    }
    this.documentGrants = new Map();
    for (const grant of options.documentGrants ?? []) {
      this.grant(
        this.documentGrants,
        grant.documentId,
        grant.userId,
        grant.role,
      );
    }
    this.teams = new Map(
      (
        options.teams ?? [
          {
            teamId: "team-platform",
            name: "平台工程",
            userIds: ["user-admin", "user-editor"],
          },
          {
            teamId: "team-review",
            name: "内容审核",
            userIds: ["user-reviewer"],
          },
        ]
      ).map((team) => [team.teamId, structuredClone(team)]),
    );
    this.projectTeamGrants = new Map(
      (options.projectTeamGrants ?? []).map((grant) => [
        grant.teamId,
        grant.role,
      ]),
    );
    this.spaceTeamGrants = new Map();
    for (const grant of options.spaceTeamGrants ?? []) {
      this.grant(this.spaceTeamGrants, grant.spaceId, grant.teamId, grant.role);
    }
    if (options.actorRole !== undefined) {
      if (options.actorRole === null) {
        this.projectMemberships.delete(this.actorId);
      } else {
        this.projectMemberships.set(this.actorId, options.actorRole);
      }
    }
  }

  /** Test seam: move the actor into another project role (or out entirely). */
  setActorRole(role: PermissionRole | null) {
    if (role === null) this.projectMemberships.delete(this.actorId);
    else this.projectMemberships.set(this.actorId, role);
  }

  /** Test seam: the actor leaves the organization (admission boundary). */
  setActorOrgMembership(member: boolean) {
    if (member) this.orgMembers.add(this.actorId);
    else this.orgMembers.delete(this.actorId);
  }

  setSpaceMode(spaceId: string, mode: "inherit" | "restricted") {
    const space = this.spaces.get(spaceId);
    if (!space)
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    space.mode = mode;
    this.generation += 1;
  }

  setDocumentMode(documentId: string, mode: "inherit" | "custom") {
    const doc = this.documents.get(documentId);
    if (!doc) throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    doc.mode = mode;
    this.generation += 1;
  }

  archiveSpace(spaceId: string) {
    const space = this.spaces.get(spaceId);
    if (!space)
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    space.lifecycle = "archived";
  }

  archiveProject() {
    this.projectLifecycle = "archived";
  }

  spaceName(spaceId: string): string {
    return this.spaces.get(spaceId)?.name ?? spaceId;
  }

  documentName(documentId: string): string {
    return this.documents.get(documentId)?.name ?? documentId;
  }

  knownSpaces(): FixtureSpace[] {
    return [...this.spaces.values()].map((s) => ({ ...s }));
  }

  knownDocuments(): FixtureDocument[] {
    return [...this.documents.values()].map((d) => ({ ...d }));
  }

  knownTeams(): FixtureTeam[] {
    return [...this.teams.values()].map((t) => structuredClone(t));
  }

  /**
   * Effective Project role = highest of direct membership and team grants
   * (team membership must include the user). The source keeps team identity so
   * removing a direct grant never appears to delete inherited authority.
   */
  private projectSource(
    userId: string,
  ): { role: PermissionRole; teamId?: string; teamName?: string } | null {
    const direct = this.projectMemberships.get(userId) ?? null;
    let best = direct;
    let team: FixtureTeam | null = null;
    for (const [teamId, role] of this.projectTeamGrants) {
      const candidate = this.teams.get(teamId);
      if (!candidate?.userIds.includes(userId)) continue;
      if (!best || ROLE_RANK[role] > ROLE_RANK[best]) {
        best = role;
        team = candidate;
      }
    }
    if (!best) return null;
    return {
      role: best,
      ...(team && best !== direct
        ? { teamId: team.teamId, teamName: team.name }
        : {}),
    };
  }

  private spaceSource(
    userId: string,
    spaceId: string,
  ): { role: PermissionRole; teamId?: string; teamName?: string } | null {
    if (!this.projectSource(userId)) return null;
    const direct = this.spaceGrants.get(spaceId)?.get(userId) ?? null;
    let best = direct;
    let team: FixtureTeam | null = null;
    for (const [teamId, role] of this.spaceTeamGrants.get(spaceId) ?? []) {
      const candidate = this.teams.get(teamId);
      if (!candidate?.userIds.includes(userId)) continue;
      if (!best || ROLE_RANK[role] > ROLE_RANK[best]) {
        best = role;
        team = candidate;
      }
    }
    if (!best) return null;
    return {
      role: best,
      ...(team && best !== direct
        ? { teamId: team.teamId, teamName: team.name }
        : {}),
    };
  }

  private effectiveAdministrators(): string[] {
    const candidates = new Set<string>([
      ...this.projectMemberships.keys(),
      ...[...this.teams.values()].flatMap((team) => team.userIds),
    ]);
    return [...candidates].filter(
      (userId) =>
        this.orgMembers.has(userId) &&
        this.projectSource(userId)?.role === "administrator",
    );
  }

  private grant(
    table: Map<string, Map<string, PermissionRole>>,
    key: string,
    userId: string,
    role: PermissionRole,
  ) {
    const row = table.get(key) ?? new Map<string, PermissionRole>();
    row.set(userId, role);
    table.set(key, row);
  }

  /**
   * Deterministic strong ETag binding generation + actor + scope + complete
   * view (the server digests the same inputs): an unchanged representation
   * yields the same tag, any committed mutation rotates it through the
   * generation.
   */
  private viewEtag(view: CorePermissionView): string {
    const payload = `${this.generation}|${JSON.stringify(view)}`;
    let hash = 5381;
    for (let i = 0; i < payload.length; i++) {
      hash = ((hash * 33) ^ payload.charCodeAt(i)) >>> 0;
    }
    return `"perm-${this.generation}-${hash.toString(36)}"`;
  }

  /** Same-shape masked resolution (absent/cross-scope share one 404). */
  private resolveScope(query: PermissionScopeQuery | undefined): {
    space?: FixtureSpace;
    document?: FixtureDocument;
    archived: boolean;
  } {
    const document = query?.documentId
      ? this.documents.get(query.documentId)
      : undefined;
    if (query?.documentId && !document) {
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    let space = query?.spaceId ? this.spaces.get(query.spaceId) : undefined;
    if (query?.spaceId && !space) {
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    if (document) {
      if (space && space.id !== document.spaceId) {
        throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
      }
      space = this.spaces.get(document.spaceId);
    }
    return {
      space,
      document,
      archived:
        this.projectLifecycle === "active"
          ? (space?.lifecycle ?? "active") === "archived"
          : true,
    };
  }

  private currentView(query: PermissionScopeQuery | undefined): {
    view: CorePermissionView;
    etag: string;
    archived: boolean;
  } {
    return this.viewFor(this.actorId, query);
  }

  private viewFor(
    userId: string,
    query: PermissionScopeQuery | undefined,
  ): {
    view: CorePermissionView;
    etag: string;
    archived: boolean;
  } {
    const scope = this.resolveScope(query);
    const spaceMode = scope.space?.mode ?? "inherit";
    const documentMode = scope.document?.mode ?? "inherit";
    const project = this.projectSource(userId);
    const role = project?.role ?? null;
    const view: CorePermissionView = {
      principalId: userId,
      organizationId: this.organizationId,
      projectId: this.projectId,
      spaceId: scope.space ? scope.space.id : null,
      documentId: scope.document ? scope.document.id : null,
      mode: scope.document ? documentMode : scope.space ? spaceMode : "inherit",
      actions: [],
      sources: [],
    };
    const add = (
      kind: SourceScope,
      id: string,
      sourceRole: PermissionRole,
      team?: { teamId: string; teamName: string },
    ) => {
      view.sources.push({
        scope: kind,
        scopeId: id,
        role: sourceRole,
        inherited:
          (kind === "project" && Boolean(scope.space)) ||
          (kind === "space" && Boolean(scope.document)),
        ...(team ? { teamId: team.teamId, teamName: team.teamName } : {}),
      });
      for (const action of actionsForRole(sourceRole)) {
        if (!view.actions.includes(action)) view.actions.push(action);
      }
    };
    if (role && project) {
      if (
        role === "administrator" ||
        (spaceMode === "inherit" && documentMode !== "custom")
      ) {
        add(
          "project",
          this.projectId,
          role,
          project.teamId
            ? { teamId: project.teamId, teamName: project.teamName ?? "" }
            : undefined,
        );
      }
      if (role === "administrator") {
        for (const action of ADMIN_ONLY_ACTIONS) {
          if (!view.actions.includes(action)) view.actions.push(action);
        }
      }
      if (scope.space && documentMode !== "custom") {
        const spaceSource = this.spaceSource(userId, scope.space.id);
        if (spaceSource)
          add(
            "space",
            scope.space.id,
            spaceSource.role,
            spaceSource.teamId
              ? {
                  teamId: spaceSource.teamId,
                  teamName: spaceSource.teamName ?? "",
                }
              : undefined,
          );
      }
      if (scope.document) {
        const documentRole = this.documentGrants
          .get(scope.document.id)
          ?.get(userId);
        if (documentRole) add("document", scope.document.id, documentRole);
      }
    }
    view.actions.sort();
    view.sources.sort(
      (a, b) =>
        a.scope.localeCompare(b.scope) ||
        a.scopeId.localeCompare(b.scopeId) ||
        a.role.localeCompare(b.role),
    );
    return { view, etag: this.viewEtag(view), archived: scope.archived };
  }

  async getPermissions(
    projectId: string,
    query: PermissionScopeQuery & { action?: string } = {},
  ): Promise<Tagged<CorePermissionView>> {
    if (projectId !== this.projectId) {
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    const { view, etag } = this.currentView(query);
    if (!view.actions.includes("read")) {
      // Invisible and absent scopes share the same masked 404.
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    if (query.action !== undefined) {
      if (!MATRIX_ACTIONS.includes(query.action as PermissionAction)) {
        throw permissionHttpError(
          422,
          { code: "VALIDATION_FAILED", errors: [{ pointer: "/action" }] },
          "fixture",
        );
      }
      if (!view.actions.includes(query.action as PermissionAction)) {
        throw permissionHttpError(403, { code: "FORBIDDEN" }, "fixture");
      }
    }
    return { value: structuredClone(view), etag };
  }

  async updatePermissions(
    projectId: string,
    input: CorePermissionUpdate,
    etag: string,
    query: PermissionScopeQuery = {},
  ): Promise<Tagged<CorePermissionView>> {
    if (projectId !== this.projectId) {
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    const kind = scopeKind(query);
    const current = this.currentView(query);
    // The server masks invisible scopes before any write check: a principal
    // without read sees the same 404 as an absent scope; a visible but
    // insufficient principal gets 403.
    if (!current.view.actions.includes("read")) {
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    if (!current.view.actions.includes("manage_permissions")) {
      throw permissionHttpError(403, { code: "FORBIDDEN" }, "fixture");
    }
    if (current.archived) {
      throw permissionHttpError(409, { code: "ARCHIVED" }, "fixture");
    }
    const userId = "userId" in input ? input.userId : undefined;
    const teamId = "teamId" in input ? input.teamId : undefined;
    const hasTarget = Boolean(userId || teamId);
    const hasRole = "role" in input && input.role !== undefined;
    const hasMode = "mode" in input && input.mode !== undefined;
    if (userId && teamId) {
      throw permissionHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/teamId" }] },
        "fixture",
      );
    }
    if (!hasTarget && (!hasMode || hasRole)) {
      throw permissionHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/mode" }] },
        "fixture",
      );
    }
    if (userId && !ID_PATTERN.test(userId)) {
      throw permissionHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/userId" }] },
        "fixture",
      );
    }
    if (teamId && !ID_PATTERN.test(teamId)) {
      throw permissionHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/teamId" }] },
        "fixture",
      );
    }
    // Document scope never accepts team grants (Folders/teams cannot form
    // per-document ACLs).
    if (teamId && kind === "document") {
      throw permissionHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/teamId" }] },
        "fixture",
      );
    }
    const roleValue = "role" in input ? input.role : undefined;
    if (hasTarget) {
      if (
        !hasRole ||
        (roleValue !== null && !(String(roleValue) in BASE_ACTIONS))
      ) {
        throw permissionHttpError(
          422,
          { code: "VALIDATION_FAILED", errors: [{ pointer: "/role" }] },
          "fixture",
        );
      }
    }
    if (
      input.mode !== undefined &&
      !modeChoicesForScope(kind).includes(input.mode)
    ) {
      throw permissionHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/mode" }] },
        "fixture",
      );
    }
    if (!etag) {
      throw permissionHttpError(
        428,
        { code: "PRECONDITION_REQUIRED" },
        "fixture",
      );
    }
    if (etag !== current.etag) {
      throw permissionHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
    }
    const targetTeam = teamId ? this.teams.get(teamId) : undefined;
    // Admission: Project scope needs organization membership; Space/Document
    // scope additionally needs effective Project access. Team grants must
    // reference an Organization team that is visible in this Organization.
    if (hasTarget && roleValue !== null && roleValue !== undefined) {
      if (teamId) {
        if (!targetTeam) {
          throw permissionHttpError(
            422,
            { code: "VALIDATION_FAILED", errors: [{ pointer: "/teamId" }] },
            "fixture",
          );
        }
      } else if (
        !this.orgMembers.has(userId!) ||
        (kind !== "project" && !this.projectSource(userId!))
      ) {
        throw permissionHttpError(
          422,
          { code: "VALIDATION_FAILED", errors: [{ pointer: "/userId" }] },
          "fixture",
        );
      }
    }
    // Last eligible Project administrator protection: simulate the exact
    // write, then reject only if no direct or team-derived administrator
    // remains. Removing one source never deletes the other.
    const lastAdministrator = () =>
      this.orgMembers.size > 0 && this.effectiveAdministrators().length === 0;
    if (hasTarget) {
      const nextRole = roleValue ?? null;
      if (kind === "project") {
        if (teamId) {
          const previous = this.projectTeamGrants.get(teamId);
          if (nextRole === null) this.projectTeamGrants.delete(teamId);
          else this.projectTeamGrants.set(teamId, nextRole);
          if (lastAdministrator()) {
            if (previous) this.projectTeamGrants.set(teamId, previous);
            throw permissionHttpError(
              409,
              {
                type: "urn:docfabric:problem:last-administrator",
                title: "Last administrator required",
                status: 409,
                code: "LAST_ADMINISTRATOR",
                traceId: "fixture-trace",
              },
              "fixture",
            );
          }
        } else {
          const previous = this.projectMemberships.get(userId!);
          if (nextRole === null) this.projectMemberships.delete(userId!);
          else this.projectMemberships.set(userId!, nextRole);
          if (lastAdministrator()) {
            if (previous === undefined) this.projectMemberships.delete(userId!);
            else this.projectMemberships.set(userId!, previous);
            throw permissionHttpError(
              409,
              {
                type: "urn:docfabric:problem:last-administrator",
                title: "Last administrator required",
                status: 409,
                code: "LAST_ADMINISTRATOR",
                traceId: "fixture-trace",
              },
              "fixture",
            );
          }
        }
      } else if (kind === "space") {
        if (teamId) {
          const row = this.spaceTeamGrants.get(query.spaceId ?? "");
          if (nextRole === null) row?.delete(teamId);
          else
            this.grant(
              this.spaceTeamGrants,
              query.spaceId ?? "",
              teamId,
              nextRole,
            );
        } else {
          const row = this.spaceGrants.get(query.spaceId ?? "");
          if (nextRole === null) row?.delete(userId!);
          else
            this.grant(
              this.spaceGrants,
              query.spaceId ?? "",
              userId!,
              nextRole,
            );
        }
      } else {
        const row = this.documentGrants.get(query.documentId ?? "");
        if (nextRole === null) row?.delete(userId!);
        else
          this.grant(
            this.documentGrants,
            query.documentId ?? "",
            userId!,
            nextRole,
          );
      }
    }
    if (input.mode !== undefined) {
      if (kind === "space") {
        this.spaces.get(query.spaceId ?? "")!.mode = input.mode as
          "inherit" | "restricted";
      } else if (kind === "document") {
        this.documents.get(query.documentId ?? "")!.mode = input.mode as
          "inherit" | "custom";
      }
    }
    // Every grant/mode mutation invalidates list snapshots (revoke/regrant
    // included) and rotates the permission ETag via the new generation.
    this.generation += 1;
    const updated = this.currentView(query);
    return { value: structuredClone(updated.view), etag: updated.etag };
  }

  private directRoleAt(
    userId: string,
    query: PermissionScopeQuery,
  ): PermissionRole | null {
    if (query.documentId) {
      return this.documentGrants.get(query.documentId)?.get(userId) ?? null;
    }
    if (query.spaceId) {
      return this.spaceGrants.get(query.spaceId)?.get(userId) ?? null;
    }
    return this.projectMemberships.get(userId) ?? null;
  }

  async explainPermissions(
    projectId: string,
    userId: string,
    query: PermissionScopeQuery = {},
  ): Promise<CoreEffectivePermissionExplanation> {
    if (projectId !== this.projectId) {
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    const scope = this.resolveScope(query);
    if (!ID_PATTERN.test(userId)) {
      throw permissionHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/userId" }] },
        "fixture",
      );
    }
    // The target must be an admitted identity; a non-member is masked exactly
    // like an absent scope.
    if (!this.orgMembers.has(userId)) {
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    const actor = this.currentView(query);
    if (!actor.view.actions.includes("read")) {
      throw permissionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    if (!actor.view.actions.includes("manage_permissions")) {
      throw permissionHttpError(403, { code: "FORBIDDEN" }, "fixture");
    }
    const target = this.viewFor(userId, query);
    const effectiveProjectRole = this.projectSource(userId)?.role ?? null;
    const admins = this.effectiveAdministrators();
    const mode: CoreEffectivePermissionExplanation["mode"] = scope.document
      ? scope.document.mode
      : scope.space
        ? scope.space.mode
        : "inherit";
    let blockedReason: CoreEffectivePermissionExplanation["blockedReason"] =
      null;
    if (!target.view.actions.includes("read")) {
      if (scope.document?.mode === "custom") blockedReason = "DOCUMENT_CUSTOM";
      else if (scope.space?.mode === "restricted")
        blockedReason = "SPACE_RESTRICTED";
      else blockedReason = "NO_PROJECT_ACCESS";
    }
    const sources: CoreEffectivePermissionSource[] = [
      {
        kind: "organization",
        scope: "organization",
        scopeId: this.organizationId,
        role: this.orgRoles.get(userId) ?? "viewer",
        inherited: false,
      },
      ...target.view.sources.map((source) => ({
        kind: source.teamId ? ("team" as const) : ("direct" as const),
        scope: source.scope,
        scopeId: source.scopeId,
        role: source.role,
        inherited: source.inherited,
        ...(source.teamId
          ? { teamId: source.teamId, teamName: source.teamName ?? null }
          : {}),
      })),
    ];
    return structuredClone({
      userId,
      displayName: userId,
      organizationId: this.organizationId,
      projectId: this.projectId,
      spaceId: scope.space?.id ?? null,
      documentId: scope.document?.id ?? null,
      mode,
      organizationRole: this.orgRoles.get(userId) ?? "viewer",
      effectiveProjectRole,
      effectiveActions: target.view.actions,
      sources,
      directRole: this.directRoleAt(userId, query),
      blockedReason,
      lastAdministrator:
        effectiveProjectRole === "administrator" && admins.length === 1,
    });
  }
}

export type SourceScope = CorePermissionSource["scope"];

const DEFAULT_FIXTURE_DOCUMENTS: FixtureDocument[] = [
  {
    id: "doc-security-audit",
    spaceId: "space-user-guide",
    name: "安全审计操作手册",
    mode: "custom",
  },
  {
    id: "doc-getting-started",
    spaceId: "space-user-guide",
    name: "快速上手",
    mode: "inherit",
  },
];

export interface FixtureDocument {
  id: string;
  spaceId: string;
  name: string;
  mode: "inherit" | "custom";
}

const DEFAULT_FIXTURE_SPACES: FixtureSpace[] = [
  {
    id: "space-user-guide",
    name: "用户指南",
    mode: "inherit",
    lifecycle: "active",
  },
  {
    id: "space-api-spec",
    name: "API 规范",
    mode: "restricted",
    lifecycle: "active",
  },
];

export interface FixtureSpace {
  id: string;
  name: string;
  mode: "inherit" | "restricted";
  lifecycle: "active" | "archived";
}

export interface FixturePermissionsOptions {
  projectId?: string;
  organizationId?: string;
  actorId?: string;
  actorRole?: PermissionRole | null;
  members?: { userId: string; role: PermissionRole }[];
  orgMembers?: string[];
  orgRoles?: Record<string, PermissionRole>;
  spaces?: FixtureSpace[];
  documents?: FixtureDocument[];
  spaceGrants?: { spaceId: string; userId: string; role: PermissionRole }[];
  documentGrants?: {
    documentId: string;
    userId: string;
    role: PermissionRole;
  }[];
  teams?: FixtureTeam[];
  projectTeamGrants?: { teamId: string; role: PermissionRole }[];
  spaceTeamGrants?: {
    spaceId: string;
    teamId: string;
    role: PermissionRole;
  }[];
}

export interface FixtureTeam {
  teamId: string;
  name: string;
  userIds: string[];
}
