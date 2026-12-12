// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Tagged } from "../../services/editorService.ts";
import type {
  ProjectAdminService,
  CoreProject,
  CoreUpdateProject,
} from "../../services/projectAdminService.ts";
import { adminHttpError } from "../../services/projectAdminService.ts";

export class FixtureProjectAdminService implements ProjectAdminService {
  readonly demo = true;
  private project: CoreProject;
  private actorRole: CoreProject["authorization"]["role"];
  private projectEtag: string;
  private etagCounter = 0;

  constructor(project: CoreProject = structuredClone(FIXTURE_CORE_PROJECT)) {
    this.project = project;
    this.actorRole = project.authorization.role;
    this.projectEtag = this.rotateEtag();
  }

  /** Test seam: exercises the administrator-only governance boundary. */
  setActorRole(role: CoreProject["authorization"]["role"]) {
    this.actorRole = role;
    this.project.authorization = {
      ...this.project.authorization,
      role: this.actorRole,
    };
  }

  private rotateEtag(): string {
    this.etagCounter += 1;
    return `"admin-etag-${this.etagCounter}"`;
  }

  private assertGovernance() {
    if (this.actorRole !== "administrator") {
      throw adminHttpError(403, { code: "FORBIDDEN" }, "fixture");
    }
  }

  private assertProjectWritable() {
    if (this.project.lifecycle === "archived") {
      throw adminHttpError(409, { code: "ARCHIVED" }, "fixture");
    }
  }

  private requireIfMatch(etag: string, current: string) {
    if (!etag)
      throw adminHttpError(428, { code: "PRECONDITION_REQUIRED" }, "fixture");
    if (etag !== current)
      throw adminHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
  }

  async getProject(
    _projectId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreProject>> {
    return { value: structuredClone(this.project), etag: this.projectEtag };
  }

  async updateProject(
    _projectId: string,
    input: CoreUpdateProject,
    etag: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreProject>> {
    this.assertGovernance();
    this.assertProjectWritable();
    this.requireIfMatch(etag, this.projectEtag);
    if (input.name !== undefined && !input.name.trim()) {
      throw adminHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/name" }] },
        "fixture",
      );
    }
    if (input.name !== undefined) this.project.name = input.name;
    if (input.defaultLocale !== undefined)
      this.project.defaultLocale = input.defaultLocale;
    this.projectEtag = this.rotateEtag();
    return { value: structuredClone(this.project), etag: this.projectEtag };
  }

  async archiveProject(
    projectId: string,
    idempotencyKey?: string,
    _signal?: AbortSignal,
  ): Promise<CoreProject> {
    this.assertGovernance();
    if (!idempotencyKey) {
      throw adminHttpError(428, { code: "PRECONDITION_REQUIRED" }, "fixture");
    }
    if (this.project.lifecycle === "archived") {
      // Authorized no-op returning the current representation.
      return structuredClone(this.project);
    }
    if (projectId !== this.project.projectId) {
      throw adminHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    this.project.lifecycle = "archived";
    this.projectEtag = this.rotateEtag();
    return structuredClone(this.project);
  }
}

export const FIXTURE_CORE_PROJECT: CoreProject = {
  projectId: "project-airplm",
  organizationId: "org-1",
  name: "AirPLM",
  lifecycle: "active",
  defaultLocale: "zh-CN",
  authorization: {
    principalId: "user-admin",
    organizationId: "org-1",
    projectId: "project-airplm",
    spaceId: null,
    role: "administrator",
  },
};
