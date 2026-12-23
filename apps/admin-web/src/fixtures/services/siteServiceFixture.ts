// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { SiteRuntime } from "../../services/siteRuntimeService.ts";
import { FIXTURE_SITE_RUNTIMES } from "./siteRuntimeServiceFixture.ts";
import type { Tagged } from "../../services/editorService.ts";
import type {
  SiteEntrypointService,
  Site,
  SiteEntrypoint,
  EntrypointProblem,
  SiteEntrypointList,
  CreateSiteEntrypoint,
  Schemas,
  SiteEntrypointScheme,
  SiteDraft,
} from "../../services/siteService.ts";
import { SiteEntrypointError } from "../../services/siteService.ts";
import { derivePlatformAddress } from "../../services/siteService.ts";

import {
  siteSlugError,
  entrypointDraftErrors,
  entrypointDraftFrom,
  sortSiteEntrypoints,
} from "../../services/siteService.ts";

export class FixtureSiteEntrypointService implements SiteEntrypointService {
  readonly demo = true;
  private readonly readOnly: boolean;
  private readonly archived: boolean;
  private site: Site;
  private entries: Map<string, SiteEntrypoint>;
  private runtimes: Map<string, SiteRuntime>;
  private version = 1;
  private sequence = 1;

  constructor(options: FixtureSiteEntrypointOptions = {}) {
    this.readOnly = options.readOnly ?? false;
    this.archived = options.archived ?? false;
    this.site = structuredClone(options.site ?? fixtureSite());
    this.entries = new Map(
      (options.entrypoints ?? FIXTURE_ENTRYPOINTS).map((item) => [
        item.entrypointId,
        structuredClone(item),
      ]),
    );
    this.runtimes = new Map(
      (options.runtimes ?? FIXTURE_SITE_RUNTIMES).map((runtime) => [
        runtime.runtimeId,
        structuredClone(runtime),
      ]),
    );
    this.refreshPrimary();
  }

  private fail(status: number, code?: string, pointer?: string): never {
    throw new SiteEntrypointError(status, {
      type: `urn:docfabric:problem:${(code ?? "error").toLowerCase()}`,
      title: "Fixture failure",
      status,
      code: code ?? "ERROR",
      traceId: "fixture",
      ...(pointer ? { errors: [{ pointer, code: "invalid" }] } : {}),
    } as EntrypointProblem);
  }

  private requireWritable() {
    if (this.readOnly) this.fail(403, "FORBIDDEN");
    if (this.archived) this.fail(409, "ARCHIVED");
  }

  private etag(): string {
    return `"entrypoints-fixture-v${this.version}"`;
  }

  private summary(item: SiteEntrypoint): SiteEntrypointSummary {
    return {
      entrypointId: item.entrypointId,
      url: item.url,
      scheme: item.scheme,
      host: item.host,
      basePath: item.basePath,
      kind: item.kind,
      runtimeId: item.runtimeId,
      runtimeName: item.runtimeName,
      runtimeKind: item.runtimeKind,
      verified: item.verified,
    };
  }

  private refreshPrimary() {
    const primary =
      [...this.entries.values()].find(
        (item) => item.state === "active" && item.isPrimary && item.verified,
      ) ?? null;
    this.site.primaryEntrypoint = primary ? this.summary(primary) : null;
    const managed = this.managedRow();
    this.site.defaultEntrypoint =
      managed && managed.state === "active" && managed.verified
        ? this.summary(managed)
        : null;
    this.site.servingReady =
      this.site.servingState === "serving" &&
      this.site.currentPublicationId !== null &&
      (primary !== null || this.site.defaultEntrypoint !== null);
  }

  private managedRow(): SiteEntrypoint | null {
    return (
      [...this.entries.values()].find(
        (item) => item.kind === "managed_default" && item.state !== "released",
      ) ?? null
    );
  }

  private requireManagedRuntime(runtimeId: string): SiteRuntime {
    const runtime = this.runtimes.get(runtimeId);
    if (
      !runtime ||
      runtime.kind !== "managed_multi_site" ||
      runtime.state !== "active"
    )
      this.fail(422, "VALIDATION_FAILED", "/runtimeId");
    return runtime;
  }

  private derivedAddress(runtime: SiteRuntime, slug: string) {
    const address = derivePlatformAddress(runtime, slug);
    if (!address) this.fail(422, "VALIDATION_FAILED", "/runtimeId");
    return address;
  }

  private assertAddressFree(
    host: string,
    basePath: string,
    exceptEntrypointId?: string,
  ) {
    const occupied = [...this.entries.values()].some(
      (item) =>
        item.entrypointId !== exceptEntrypointId &&
        item.state !== "released" &&
        item.host === host &&
        item.basePath === basePath,
    );
    if (occupied) this.fail(409, "ENTRYPOINT_CONFLICT");
  }

  private applyManagedAddress(
    item: SiteEntrypoint,
    runtime: SiteRuntime,
    slug: string,
  ) {
    const address = this.derivedAddress(runtime, slug);
    item.scheme = address.scheme;
    item.host = address.host;
    item.basePath = address.basePath;
    item.url = address.url;
    item.runtimeId = runtime.runtimeId;
    item.runtimeName = runtime.name;
    item.runtimeKind = runtime.kind;
    item.runtimeState = runtime.state;
    item.state = "active";
    item.verified = true;
    item.priority = 100;
    item.verificationToken = null;
    item.revokedAt = null;
    item.releasedAt = null;
  }

  private requireEntry(entrypointId: string): SiteEntrypoint {
    const item = this.entries.get(entrypointId);
    if (!item) this.fail(404, "NOT_FOUND");
    return item;
  }

  private clearPrimary() {
    for (const item of this.entries.values()) item.isPrimary = false;
  }

  async list(siteId: string): Promise<SiteEntrypointList> {
    if (siteId !== this.site.siteId) this.fail(404, "NOT_FOUND");
    return {
      siteId,
      projectId: this.site.projectId,
      siteSlug: this.site.slug ?? "help-center",
      items: sortSiteEntrypoints([...this.entries.values()]).map((item) =>
        structuredClone(item),
      ),
    };
  }

  async create(
    siteId: string,
    input: CreateSiteEntrypoint,
  ): Promise<Tagged<SiteEntrypoint>> {
    this.requireWritable();
    if (siteId !== this.site.siteId) this.fail(404, "NOT_FOUND");
    const draft = entrypointDraftFrom({
      kind: input.kind,
      runtimeId: input.runtimeId ?? "",
      scheme: input.scheme ?? "https",
      host: input.host ?? "",
      basePath: input.basePath ?? "",
      setAsPrimary: input.setAsPrimary ?? false,
    });
    const errors = entrypointDraftErrors(draft);
    if (errors.host) this.fail(422, "VALIDATION_FAILED", "/host");
    if (errors.basePath) this.fail(422, "VALIDATION_FAILED", "/basePath");
    if (errors.runtimeId) this.fail(422, "VALIDATION_FAILED", "/runtimeId");

    const now = new Date().toISOString();
    if (draft.kind === "managed_default") {
      // 0.75.0: a derived platform address is created only for the first-ever
      // binding; later rebinds go through setSiteDefaultRuntime.
      if (this.managedRow()) this.fail(409, "ENTRYPOINT_MANAGED_DERIVED");
      const runtime = this.requireManagedRuntime(draft.runtimeId);
      const address = this.derivedAddress(
        runtime,
        this.site.slug ?? "help-center",
      );
      this.assertAddressFree(address.host, address.basePath);
      const isPrimary =
        draft.setAsPrimary ||
        ![...this.entries.values()].some(
          (item) => item.state === "active" && item.isPrimary,
        );
      if (isPrimary) this.clearPrimary();
      const item: SiteEntrypoint = {
        entrypointId: `ept-fixture-${this.sequence++}`,
        siteId: this.site.siteId,
        projectId: this.site.projectId,
        kind: "managed_default",
        scheme: address.scheme,
        host: address.host,
        basePath: address.basePath,
        url: address.url,
        runtimeId: runtime.runtimeId,
        runtimeName: runtime.name,
        runtimeKind: runtime.kind,
        runtimeState: runtime.state,
        priority: 100,
        verified: true,
        isPrimary,
        state: "active",
        verificationToken: null,
        createdAt: now,
        verifiedAt: now,
        revokedAt: null,
        releasedAt: null,
      };
      this.entries.set(item.entrypointId, item);
      this.version += 1;
      this.refreshPrimary();
      return { value: structuredClone(item), etag: this.etag() };
    }

    const host = draft.host.trim();
    const basePath = draft.basePath.trim();
    this.assertAddressFree(host, basePath);
    if (draft.setAsPrimary) this.fail(409, "ENTRYPOINT_NOT_VERIFIED");
    const boundRuntime = draft.runtimeId
      ? (this.runtimes.get(draft.runtimeId) ?? null)
      : null;
    const item: SiteEntrypoint = {
      entrypointId: `ept-fixture-${this.sequence++}`,
      siteId: this.site.siteId,
      projectId: this.site.projectId,
      kind: draft.kind,
      scheme: draft.scheme,
      host,
      basePath,
      url: `${draft.scheme}://${host}${basePath}`,
      runtimeId: draft.runtimeId || null,
      runtimeName: boundRuntime?.name ?? null,
      runtimeKind:
        draft.kind === "external"
          ? "external_static"
          : (boundRuntime?.kind ?? null),
      runtimeState: boundRuntime?.state ?? null,
      priority: 50,
      verified: false,
      isPrimary: false,
      state: "active",
      verificationToken: "fixture-token",
      createdAt: now,
      verifiedAt: null,
      revokedAt: null,
      releasedAt: null,
    };
    this.entries.set(item.entrypointId, item);
    this.version += 1;
    this.refreshPrimary();
    return { value: structuredClone(item), etag: this.etag() };
  }

  async verify(
    siteId: string,
    entrypointId: string,
    _mode: Schemas["VerifySiteEntrypoint"]["mode"],
  ): Promise<SiteEntrypoint> {
    this.requireWritable();
    if (siteId !== this.site.siteId) this.fail(404, "NOT_FOUND");
    const item = this.requireEntry(entrypointId);
    if (item.kind === "managed_default")
      this.fail(409, "ENTRYPOINT_MANAGED_DERIVED");
    if (item.state === "released") this.fail(409, "ENTRYPOINT_RELEASED");
    if (item.state === "revoked") this.fail(409, "ENTRYPOINT_REVOKED");
    item.verified = true;
    item.verifiedAt = new Date().toISOString();
    item.verificationToken = null;
    this.version += 1;
    this.refreshPrimary();
    return structuredClone(item);
  }

  async setPrimary(
    siteId: string,
    entrypointId: string,
  ): Promise<SiteEntrypoint> {
    this.requireWritable();
    if (siteId !== this.site.siteId) this.fail(404, "NOT_FOUND");
    const item = this.requireEntry(entrypointId);
    if (item.state === "released") this.fail(409, "ENTRYPOINT_RELEASED");
    if (item.state === "revoked") this.fail(409, "ENTRYPOINT_REVOKED");
    if (!item.verified) this.fail(409, "ENTRYPOINT_NOT_VERIFIED");
    this.clearPrimary();
    item.isPrimary = true;
    this.version += 1;
    this.refreshPrimary();
    return structuredClone(item);
  }

  async revoke(siteId: string, entrypointId: string): Promise<SiteEntrypoint> {
    this.requireWritable();
    if (siteId !== this.site.siteId) this.fail(404, "NOT_FOUND");
    const item = this.requireEntry(entrypointId);
    if (item.kind === "managed_default")
      this.fail(409, "ENTRYPOINT_MANAGED_DERIVED");
    if (item.state === "released") this.fail(409, "ENTRYPOINT_RELEASED");
    if (item.state !== "revoked") {
      item.state = "revoked";
      item.isPrimary = false;
      item.revokedAt = new Date().toISOString();
      this.version += 1;
      this.refreshPrimary();
    }
    return structuredClone(item);
  }

  async restore(
    siteId: string,
    entrypointId: string,
  ): Promise<Tagged<SiteEntrypoint>> {
    this.requireWritable();
    if (siteId !== this.site.siteId) this.fail(404, "NOT_FOUND");
    const item = this.requireEntry(entrypointId);
    if (item.kind === "managed_default")
      this.fail(409, "ENTRYPOINT_MANAGED_DERIVED");
    if (item.state === "released") this.fail(409, "ENTRYPOINT_RELEASED");
    if (item.state === "active")
      return { value: structuredClone(item), etag: this.etag() };
    item.state = "active";
    item.isPrimary = false;
    item.revokedAt = null;
    item.releasedAt = null;
    item.verified = false;
    item.verifiedAt = null;
    item.verificationToken = "dfv_fixture-restored";
    this.version += 1;
    this.refreshPrimary();
    return { value: structuredClone(item), etag: this.etag() };
  }

  async release(
    siteId: string,
    entrypointId: string,
    confirmTarget: string,
  ): Promise<Tagged<SiteEntrypoint>> {
    this.requireWritable();
    if (siteId !== this.site.siteId) this.fail(404, "NOT_FOUND");
    const item = this.requireEntry(entrypointId);
    if (item.kind === "managed_default")
      this.fail(409, "ENTRYPOINT_MANAGED_DERIVED");
    if (confirmTarget.trim() !== item.host + item.basePath)
      this.fail(422, "VALIDATION_FAILED", "/confirmTarget");
    if (item.state === "released")
      return { value: structuredClone(item), etag: this.etag() };
    if (item.state !== "revoked") this.fail(409, "ENTRYPOINT_NOT_REVOKED");
    item.state = "released";
    item.releasedAt = new Date().toISOString();
    item.revokedAt = null;
    item.isPrimary = false;
    item.verified = false;
    item.verifiedAt = null;
    item.verificationToken = null;
    this.version += 1;
    this.refreshPrimary();
    return { value: structuredClone(item), etag: this.etag() };
  }

  async updateSlug(
    siteId: string,
    slug: string,
    etag: string,
  ): Promise<Tagged<Site>> {
    this.requireWritable();
    if (siteId !== this.site.siteId) this.fail(404, "NOT_FOUND");
    if (!etag) this.fail(428, "PRECONDITION_REQUIRED");
    if (etag !== this.etag()) this.fail(412, "RESOURCE_CONFLICT");
    const slugProblem = siteSlugError(slug);
    if (slugProblem) this.fail(422, "VALIDATION_FAILED", "/slug");
    const nextSlug = slug.trim();
    const currentSlug = this.site.slug ?? "help-center";
    if (nextSlug !== currentSlug) {
      const managed = this.managedRow();
      const runtime = managed?.runtimeId
        ? (this.runtimes.get(managed.runtimeId) ?? null)
        : null;
      if (managed && runtime) {
        const address = this.derivedAddress(runtime, nextSlug);
        this.assertAddressFree(
          address.host,
          address.basePath,
          managed.entrypointId,
        );
        this.applyManagedAddress(managed, runtime, nextSlug);
      }
      this.site.slug = nextSlug;
      this.version += 1;
      this.refreshPrimary();
    }
    return { value: structuredClone(this.site), etag: this.etag() };
  }

  async setDefaultRuntime(
    siteId: string,
    runtimeId: string,
    etag: string,
  ): Promise<Tagged<Site>> {
    this.requireWritable();
    if (siteId !== this.site.siteId) this.fail(404, "NOT_FOUND");
    if (!etag) this.fail(428, "PRECONDITION_REQUIRED");
    if (etag !== this.etag()) this.fail(412, "RESOURCE_CONFLICT");
    const runtime = this.requireManagedRuntime(runtimeId);
    const slug = this.site.slug ?? "help-center";
    const managed = this.managedRow();
    const address = this.derivedAddress(runtime, slug);
    this.assertAddressFree(
      address.host,
      address.basePath,
      managed?.entrypointId,
    );
    if (managed) {
      // Rebind the same row in place; the primary marker survives.
      this.applyManagedAddress(managed, runtime, slug);
    } else {
      const now = new Date().toISOString();
      const isPrimary = ![...this.entries.values()].some(
        (item) => item.state === "active" && item.isPrimary,
      );
      if (isPrimary) this.clearPrimary();
      const item: SiteEntrypoint = {
        entrypointId: `ept-fixture-${this.sequence++}`,
        siteId: this.site.siteId,
        projectId: this.site.projectId,
        kind: "managed_default",
        scheme: address.scheme,
        host: address.host,
        basePath: address.basePath,
        url: address.url,
        runtimeId: runtime.runtimeId,
        runtimeName: runtime.name,
        runtimeKind: runtime.kind,
        runtimeState: runtime.state,
        priority: 100,
        verified: true,
        isPrimary,
        state: "active",
        verificationToken: null,
        createdAt: now,
        verifiedAt: now,
        revokedAt: null,
        releasedAt: null,
      };
      this.entries.set(item.entrypointId, item);
    }
    this.version += 1;
    this.refreshPrimary();
    return { value: structuredClone(this.site), etag: this.etag() };
  }
}

export interface PlatformAddressPreview {
  scheme: SiteEntrypointScheme;
  host: string;
  basePath: string;
  url: string;
}

export type SiteEntrypointSummary = Schemas["SiteEntrypointSummary"];

const FIXTURE_ENTRYPOINTS: SiteEntrypoint[] = [
  fixtureEntrypoint({
    entrypointId: "ept-fixture-managed",
    host: "localhost:4321",
    basePath: "/s/help-center",
    kind: "managed_default",
    scheme: "http",
    priority: 100,
    verified: true,
    isPrimary: true,
    runtimeId: "rt-fixture-default",
    runtimeName: "默认托管渲染器",
    runtimeKind: "managed_multi_site",
    runtimeState: "active",
    verifiedAt: "2026-11-20T00:00:00Z",
  }),
  fixtureEntrypoint({
    entrypointId: "ept-fixture-custom",
    host: "docs.example.com",
    basePath: "",
    scheme: "https",
    runtimeId: "rt-fixture-default",
    runtimeName: "默认托管渲染器",
    runtimeKind: "managed_multi_site",
    runtimeState: "active",
  }),
  fixtureEntrypoint({
    entrypointId: "ept-fixture-revoked",
    host: "old.example.com",
    basePath: "",
    scheme: "https",
    state: "revoked",
    revokedAt: "2026-11-20T01:00:00Z",
  }),
  fixtureEntrypoint({
    entrypointId: "ept-fixture-released",
    host: "released.example.com",
    basePath: "/kb",
    scheme: "https",
    state: "released",
    releasedAt: "2026-11-20T02:00:00Z",
  }),
];

function fixtureEntrypoint(
  overrides: Partial<SiteEntrypoint> & {
    entrypointId: string;
    host: string;
    basePath: string;
  },
): SiteEntrypoint {
  const scheme = overrides.scheme ?? "http";
  return {
    siteId: "site-fixture-help",
    projectId: "project-airplm",
    kind: "custom_domain",
    priority: 50,
    verified: false,
    isPrimary: false,
    state: "active",
    runtimeId: null,
    runtimeName: null,
    runtimeKind: null,
    runtimeState: null,
    verificationToken: "fixture-token",
    createdAt: "2026-11-20T00:00:00Z",
    verifiedAt: null,
    revokedAt: null,
    releasedAt: null,
    url: `${scheme}://${overrides.host}${overrides.basePath}`,
    ...overrides,
    scheme,
  };
}

function fixtureSite(overrides: Partial<Site> = {}): Site {
  return {
    siteId: "site-fixture-help",
    projectId: "project-airplm",
    ownerUserId: "user-admin",
    ownerDisplayName: "管理员",
    lifecycle: "active",
    servingState: "serving",
    currentPublicationId: "pub-fixture-1",
    currentSnapshotNo: 1,
    slug: "help-center",
    primaryEntrypoint: null,
    defaultEntrypoint: null,
    servingReady: false,
    draft: structuredClone(FIXTURE_SITE_DRAFT),
    authorization: {
      principalId: "user-admin",
      organizationId: "org-1",
      projectId: "project-airplm",
      spaceId: null,
      role: "administrator",
    },
    ...overrides,
  };
}

const FIXTURE_SITE_DRAFT: SiteDraft = {
  name: "AirPLM 帮助中心",
  description: "Fixture 站点",
  basePath: "/",
  canonicalUrl: "",
  defaultLocale: "zh-CN",
  enabledLocales: ["zh-CN"],
  missingLocalePolicy: "hide",
  fallbackLocale: null,
  accessMode: "public",
  themePreset: "pine",
  includeNonKdocFiles: true,
};

export interface FixtureSiteEntrypointOptions {
  site?: Site;
  entrypoints?: SiteEntrypoint[];
  /** Organization runtimes the derived platform address may bind to. */
  runtimes?: SiteRuntime[];
  /** Demo non-manager writes (403) while reads stay available. */
  readOnly?: boolean;
  /** Demo archived-project write freeze (409 ARCHIVED). */
  archived?: boolean;
}
