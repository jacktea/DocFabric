// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Tagged } from "../../services/editorService.ts";
import type {
  ProjectAdminService,
  CoreProject,
  CoreUpdateProject,
  ProjectEditorialSettings,
  ReplaceProjectEditorialSettings,
  RejectionTemplate,
} from "../../services/projectAdminService.ts";
import { adminHttpError } from "../../services/projectAdminService.ts";

export class FixtureProjectAdminService implements ProjectAdminService {
  readonly demo = true;
  private project: CoreProject;
  private actorRole: CoreProject["authorization"]["role"];
  private projectEtag: string;
  private etagCounter = 0;
  private editorialEtagCounter = 0;
  private editorialSettings = new Map<
    string,
    { value: ProjectEditorialSettings; etag: string }
  >();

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

  private requireEditorialIfMatch(etag: string, current: string) {
    if (!etag)
      throw adminHttpError(428, { code: "PRECONDITION_REQUIRED" }, "fixture");
    if (etag !== current)
      throw adminHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
  }

  private normalizeEditorialSettings(
    input: ReplaceProjectEditorialSettings,
  ): ReplaceProjectEditorialSettings {
    if (
      input.unresolvedAnnotationPolicy !== "off" &&
      input.unresolvedAnnotationPolicy !== "warn" &&
      input.unresolvedAnnotationPolicy !== "block"
    ) {
      throw adminHttpError(
        422,
        {
          code: "VALIDATION_FAILED",
          errors: [{ pointer: "/unresolvedAnnotationPolicy" }],
        },
        "fixture",
      );
    }
    if (
      !Array.isArray(input.rejectionTemplates) ||
      input.rejectionTemplates.length > 20
    ) {
      throw adminHttpError(
        422,
        {
          code: "VALIDATION_FAILED",
          errors: [{ pointer: "/rejectionTemplates" }],
        },
        "fixture",
      );
    }
    const seen = new Set<string>();
    const templates: RejectionTemplate[] = input.rejectionTemplates.map(
      (item, index) => {
        const id = typeof item.id === "string" ? item.id.trim() : "";
        const title = typeof item.title === "string" ? item.title.trim() : "";
        const body = typeof item.body === "string" ? item.body.trim() : "";
        const invalidPointer = (field: string) =>
          adminHttpError(
            422,
            {
              code: "VALIDATION_FAILED",
              errors: [{ pointer: `/rejectionTemplates/${index}/${field}` }],
            },
            "fixture",
          );
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) || seen.has(id)) {
          throw invalidPointer("id");
        }
        if (title.length < 1 || title.length > 60)
          throw invalidPointer("title");
        if (body.length < 1 || body.length > 1000) throw invalidPointer("body");
        seen.add(id);
        return { id, title, body };
      },
    );
    return {
      unresolvedAnnotationPolicy: input.unresolvedAnnotationPolicy,
      rejectionTemplates: templates,
    };
  }

  private editorialStateFor(projectId: string): {
    value: ProjectEditorialSettings;
    etag: string;
  } {
    const existing = this.editorialSettings.get(projectId);
    if (existing) return existing;
    const initial = {
      value: {
        projectId,
        unresolvedAnnotationPolicy: "warn" as const,
        rejectionTemplates: [],
        updatedAt: null,
      },
      etag: '"editorial-settings-empty"',
    };
    this.editorialSettings.set(projectId, initial);
    return initial;
  }

  async getProjectEditorialSettings(
    projectId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<ProjectEditorialSettings>> {
    const current = this.editorialStateFor(projectId);
    return {
      value: structuredClone(current.value),
      etag: current.etag,
    };
  }

  async updateProjectEditorialSettings(
    projectId: string,
    input: ReplaceProjectEditorialSettings,
    etag: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<ProjectEditorialSettings>> {
    this.assertGovernance();
    this.assertProjectWritable();
    const current = this.editorialStateFor(projectId);
    this.requireEditorialIfMatch(etag, current.etag);
    const normalized = this.normalizeEditorialSettings(input);
    const unchanged =
      current.value.unresolvedAnnotationPolicy ===
        normalized.unresolvedAnnotationPolicy &&
      JSON.stringify(current.value.rejectionTemplates) ===
        JSON.stringify(normalized.rejectionTemplates);
    if (unchanged) {
      return {
        value: structuredClone(current.value),
        etag: current.etag,
      };
    }
    this.editorialEtagCounter += 1;
    const next: ProjectEditorialSettings = {
      projectId,
      unresolvedAnnotationPolicy: normalized.unresolvedAnnotationPolicy,
      rejectionTemplates: normalized.rejectionTemplates,
      updatedAt: new Date().toISOString(),
    };
    const nextEtag = `"editorial-settings-${this.editorialEtagCounter}"`;
    this.editorialSettings.set(projectId, { value: next, etag: nextEtag });
    return { value: structuredClone(next), etag: nextEtag };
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
