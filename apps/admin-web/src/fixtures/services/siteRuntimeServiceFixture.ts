// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type {
  SiteRuntimeService,
  RuntimeProblem,
  SiteRuntime,
  SiteRuntimeList,
  TaggedSiteRuntime,
  CreateSiteRuntime,
  SiteRuntimeDraft,
  UpdateSiteRuntime,
  SiteRuntimeHealthResult,
} from "../../services/siteRuntimeService.ts";
import { SiteRuntimeError } from "../../services/siteRuntimeService.ts";
import {
  runtimeDraftErrors,
  runtimeDraftFrom,
  maskSiteRuntimeForViewer,
} from "../../services/siteRuntimeService.ts";

export class FixtureSiteRuntimeService implements SiteRuntimeService {
  readonly demo = true;
  private organizationId: string;
  private readOnly: boolean;
  private rows: Map<string, FixtureRuntimeRow>;
  private sequence = 1;

  constructor(options: FixtureSiteRuntimeOptions = {}) {
    this.organizationId = options.organizationId ?? "org-1";
    this.readOnly = options.readOnly ?? false;
    this.rows = new Map(
      (options.runtimes ?? FIXTURE_SITE_RUNTIMES).map((runtime) => [
        runtime.runtimeId,
        { runtime: structuredClone(runtime), version: 1 },
      ]),
    );
  }

  private fail(status: number, problem?: RuntimeProblem): never {
    throw new SiteRuntimeError(status, problem);
  }

  private requireOrganization(organizationId: string) {
    if (organizationId !== this.organizationId)
      this.fail(404, {
        type: "urn:docfabric:problem:not-found",
        title: "Not found",
        status: 404,
        code: "NOT_FOUND",
        traceId: "fixture",
      });
  }

  private requireAdministrator() {
    if (this.readOnly)
      this.fail(403, {
        type: "urn:docfabric:problem:forbidden",
        title: "Forbidden",
        status: 403,
        code: "FORBIDDEN",
        traceId: "fixture",
      });
  }

  private etag(row: FixtureRuntimeRow): string {
    return `"rt-fixture-${row.runtime.runtimeId}-${row.version}"`;
  }

  private view(runtime: SiteRuntime): SiteRuntime {
    return maskSiteRuntimeForViewer(runtime, !this.readOnly);
  }

  private requireRow(runtimeId: string): FixtureRuntimeRow {
    const row = this.rows.get(runtimeId);
    if (!row) this.fail(404, undefined);
    return row;
  }

  private invalid(pointer: string): never {
    this.fail(422, {
      type: "urn:docfabric:problem:validation-failed",
      title: "Invalid input",
      status: 422,
      code: "VALIDATION_FAILED",
      traceId: "fixture",
      errors: [{ pointer, code: "invalid" }],
    });
  }

  async list(organizationId: string): Promise<SiteRuntimeList> {
    this.requireOrganization(organizationId);
    const items = [...this.rows.values()]
      .map((row) => row.runtime)
      .sort((a, b) =>
        a.isDefault === b.isDefault
          ? a.createdAt.localeCompare(b.createdAt)
          : a.isDefault
            ? -1
            : 1,
      )
      .map((runtime) => this.view(runtime));
    return { organizationId, items };
  }

  async get(
    organizationId: string,
    runtimeId: string,
  ): Promise<TaggedSiteRuntime> {
    this.requireOrganization(organizationId);
    const row = this.requireRow(runtimeId);
    return { runtime: this.view(row.runtime), etag: this.etag(row) };
  }

  async create(
    organizationId: string,
    input: CreateSiteRuntime,
  ): Promise<TaggedSiteRuntime> {
    this.requireAdministrator();
    this.requireOrganization(organizationId);
    const draft: SiteRuntimeDraft = {
      name: input.name,
      kind: input.kind,
      publicBaseUrl: input.publicBaseUrl,
      routingMode: input.routingMode ?? "path",
      internalUrl: input.internalUrl ?? "",
      isDefault: input.isDefault ?? false,
      state: "active",
    };
    const errors = runtimeDraftErrors(draft, "create");
    const first = Object.values(errors)[0];
    if (first) {
      const pointer =
        errors.name !== undefined
          ? "/name"
          : errors.publicBaseUrl !== undefined
            ? "/publicBaseUrl"
            : "/internalUrl";
      this.invalid(pointer);
    }
    if (draft.isDefault) {
      for (const row of this.rows.values()) {
        if (row.runtime.isDefault) {
          row.runtime.isDefault = false;
          row.runtime.updatedAt = new Date().toISOString();
          row.version += 1;
        }
      }
    }
    const runtime: SiteRuntime = {
      runtimeId: `rt-fixture-${this.sequence++}`,
      organizationId,
      name: draft.name.trim(),
      kind: draft.kind,
      publicBaseUrl: draft.publicBaseUrl.replace(/\/+$/, ""),
      routingMode: draft.routingMode,
      internalUrl:
        draft.kind === "managed_multi_site" && draft.internalUrl
          ? draft.internalUrl
          : null,
      isDefault: draft.isDefault,
      state: "active",
      siteCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const row: FixtureRuntimeRow = { runtime, version: 1 };
    this.rows.set(runtime.runtimeId, row);
    return { runtime: this.view(runtime), etag: this.etag(row) };
  }

  async update(
    organizationId: string,
    runtimeId: string,
    etag: string,
    input: UpdateSiteRuntime,
  ): Promise<TaggedSiteRuntime> {
    this.requireAdministrator();
    this.requireOrganization(organizationId);
    const row = this.requireRow(runtimeId);
    if (!etag)
      this.fail(428, {
        type: "urn:docfabric:problem:precondition-required",
        title: "Precondition required",
        status: 428,
        code: "PRECONDITION_REQUIRED",
        traceId: "fixture",
      });
    if (etag !== this.etag(row))
      this.fail(412, {
        type: "urn:docfabric:problem:resource-conflict",
        title: "Resource changed",
        status: 412,
        code: "RESOURCE_CONFLICT",
        traceId: "fixture",
      });

    const next = runtimeDraftFrom(row.runtime);
    if (input.name !== undefined) next.name = input.name;
    if (input.publicBaseUrl !== undefined)
      next.publicBaseUrl = input.publicBaseUrl;
    if (input.routingMode !== undefined) next.routingMode = input.routingMode;
    if (input.internalUrl !== undefined)
      next.internalUrl = input.internalUrl ?? "";
    if (input.isDefault !== undefined) next.isDefault = input.isDefault;
    if (input.state !== undefined) next.state = input.state;
    // Mirrors Core: disabling without an explicit isDefault clears the flag
    // before validation, then the DEFAULT_RUNTIME_REQUIRED guard decides.
    if (input.state === "disabled" && input.isDefault === undefined)
      next.isDefault = false;
    const errors = runtimeDraftErrors(next, "edit");
    const first = Object.values(errors)[0];
    if (first) {
      const pointer =
        errors.name !== undefined
          ? "/name"
          : errors.publicBaseUrl !== undefined
            ? "/publicBaseUrl"
            : errors.internalUrl !== undefined
              ? "/internalUrl"
              : errors.isDefault !== undefined
                ? "/isDefault"
                : "/state";
      this.invalid(pointer);
    }

    const current = row.runtime;
    if (
      current.isDefault &&
      current.state === "active" &&
      (!next.isDefault || next.state === "disabled") &&
      current.siteCount > 0
    ) {
      const otherDefault = [...this.rows.values()].some(
        (candidate) =>
          candidate.runtime.runtimeId !== runtimeId &&
          candidate.runtime.isDefault &&
          candidate.runtime.state === "active",
      );
      if (!otherDefault)
        this.fail(409, {
          type: "urn:docfabric:problem:default-runtime-required",
          title: "Default site runtime required",
          status: 409,
          code: "DEFAULT_RUNTIME_REQUIRED",
          traceId: "fixture",
        });
    }
    if (next.isDefault && !current.isDefault) {
      for (const candidate of this.rows.values()) {
        if (
          candidate.runtime.runtimeId !== runtimeId &&
          candidate.runtime.isDefault
        ) {
          candidate.runtime.isDefault = false;
          candidate.runtime.updatedAt = new Date().toISOString();
          candidate.version += 1;
        }
      }
    }

    const changed =
      next.name.trim() !== current.name ||
      next.publicBaseUrl !== current.publicBaseUrl ||
      next.routingMode !== current.routingMode ||
      next.internalUrl !== (current.internalUrl ?? "") ||
      next.isDefault !== current.isDefault ||
      next.state !== current.state;
    if (changed) {
      current.name = next.name.trim();
      current.publicBaseUrl = next.publicBaseUrl.replace(/\/+$/, "");
      current.routingMode = next.routingMode;
      current.internalUrl =
        next.kind === "managed_multi_site" && next.internalUrl
          ? next.internalUrl
          : null;
      current.isDefault = next.isDefault;
      current.state = next.state;
      current.updatedAt = new Date().toISOString();
      row.version += 1;
    }
    return { runtime: this.view(current), etag: this.etag(row) };
  }

  async checkHealth(
    organizationId: string,
    runtimeId: string,
  ): Promise<SiteRuntimeHealthResult> {
    this.requireAdministrator();
    this.requireOrganization(organizationId);
    const row = this.requireRow(runtimeId);
    const checkedAt = new Date().toISOString();
    const base = {
      runtimeId,
      organizationId,
      checkedAt,
      latencyMs: null,
      rendererMode: null,
      version: null,
      diagnosticCode: null,
    };
    if (row.runtime.kind === "external_static")
      return { ...base, status: "external" };
    if (row.runtime.state === "disabled")
      return {
        ...base,
        status: "unhealthy",
        diagnosticCode: "RUNTIME_DISABLED",
      };
    if (!row.runtime.internalUrl)
      return {
        ...base,
        status: "unhealthy",
        diagnosticCode: "INTERNAL_URL_UNCONFIGURED",
      };
    return {
      ...base,
      status: "healthy",
      latencyMs: 12,
      rendererMode: "multi-site",
      version: "0.72.0-fixture",
    };
  }
}

export const FIXTURE_SITE_RUNTIMES: SiteRuntime[] = [
  {
    runtimeId: "rt-fixture-default",
    organizationId: "org-1",
    name: "默认托管渲染器",
    kind: "managed_multi_site",
    publicBaseUrl: "http://localhost:4321",
    routingMode: "path",
    internalUrl: "http://127.0.0.1:4321",
    isDefault: true,
    state: "active",
    siteCount: 2,
    createdAt: "2026-11-19T08:00:00Z",
    updatedAt: "2026-11-20T02:30:00Z",
  },
  {
    runtimeId: "rt-fixture-static",
    organizationId: "org-1",
    name: "外部静态站点 CDN",
    kind: "external_static",
    publicBaseUrl: "https://docs.example.com",
    routingMode: "path",
    internalUrl: null,
    isDefault: false,
    state: "active",
    siteCount: 1,
    createdAt: "2026-11-20T03:00:00Z",
    updatedAt: "2026-11-20T03:00:00Z",
  },
];

export interface FixtureSiteRuntimeOptions {
  organizationId?: string;
  runtimes?: SiteRuntime[];
  /** Demo the non-administrator read-only mask (403 writes, internalUrl null). */
  readOnly?: boolean;
}

interface FixtureRuntimeRow {
  runtime: SiteRuntime;
  version: number;
}
