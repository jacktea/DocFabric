// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Tagged } from "../../services/editorService.ts";
import { randomId } from "../../utils/randomId.ts";
import type {
  SiteDistributionService,
  SiteDistributionSettings,
  SiteRedirect,
  Schemas,
  ReplaceSiteDistributionSettings,
  SiteRedirectList,
  CreateSiteRedirect,
  UpdateSiteRedirect,
} from "../../services/siteDistributionService.ts";
import { SiteDistributionError } from "../../services/siteDistributionService.ts";
import {
  normalizeRedirectSourcePath,
  normalizeRedirectTargetPath,
  SITE_REDIRECT_STATUS_CODES,
  MAX_REDIRECT_NOTE_LENGTH,
  MAX_SITE_REDIRECTS_PER_SITE,
} from "../../services/siteDistributionService.ts";
import {
  detectRedirectCycle,
  validateLlmsFullMaxBytes,
  validateRobotsExtraRules,
} from "../../services/siteDistributionService.ts";
import { DEFAULT_LLMS_FULL_MAX_BYTES } from "../../services/siteDistributionService.ts";

export class FixtureSiteDistributionService implements SiteDistributionService {
  readonly demo = true;
  private readOnly: boolean;
  private archived: boolean;
  private readonly defaultSiteId: string;
  private readonly strictSiteId: boolean;
  private readonly projectId: string;
  private readonly initialSettingsOverrides?: Partial<SiteDistributionSettings>;
  private readonly initialRedirects?: SiteRedirect[];
  private readonly buckets = new Map<string, FixtureSiteBucket>();

  constructor(options: FixtureSiteDistributionOptions = {}) {
    this.readOnly = options.readOnly ?? false;
    this.archived = options.archived ?? false;
    this.defaultSiteId = options.siteId ?? "site-fixture-help";
    this.strictSiteId = options.strictSiteId ?? false;
    this.projectId = options.projectId ?? "project-airplm";
    this.initialSettingsOverrides = options.settings;
    this.initialRedirects = options.redirects;
    this.ensureBucket(this.defaultSiteId);
  }

  setReadOnly(readOnly: boolean) {
    this.readOnly = readOnly;
  }

  setArchived(archived: boolean) {
    this.archived = archived;
  }

  private fail(
    status: number,
    code: string,
    pointer?: string,
    issueCode: Schemas["InputIssue"]["code"] = "invalid",
  ): never {
    throw new SiteDistributionError(status, {
      type: `urn:docfabric:problem:${code.toLowerCase()}`,
      title: "Fixture failure",
      status,
      code,
      traceId: "fixture",
      ...(pointer ? { errors: [{ pointer, code: issueCode }] } : {}),
    });
  }

  private requireWritable() {
    if (this.readOnly) this.fail(403, "FORBIDDEN");
    if (this.archived) this.fail(409, "ARCHIVED");
  }

  private ensureBucket(siteId: string): FixtureSiteBucket {
    if (this.strictSiteId && siteId !== this.defaultSiteId) {
      this.fail(404, "NOT_FOUND");
    }
    let bucket = this.buckets.get(siteId);
    if (!bucket) {
      const redirects = new Map<string, SiteRedirect>();
      const redirectVersion = new Map<string, number>();
      const seedRedirects =
        this.initialRedirects ??
        defaultFixtureRedirects(siteId, this.projectId);
      for (const row of seedRedirects) {
        const cloned = structuredClone({
          ...row,
          siteId,
          projectId: row.projectId || this.projectId,
        });
        redirects.set(cloned.redirectId, cloned);
        redirectVersion.set(cloned.redirectId, 1);
      }
      bucket = {
        settings: defaultFixtureSettings(
          siteId,
          this.projectId,
          this.initialSettingsOverrides,
        ),
        settingsVersion: 1,
        redirects,
        redirectVersion,
        idempotency: new Map(),
        seq: seedRedirects.length + 1,
      };
      this.buckets.set(siteId, bucket);
    }
    return bucket;
  }

  private settingsEtag(siteId: string, version: number): string {
    return `"dist-${siteId}-v${version}"`;
  }

  private redirectEtag(redirectId: string, version: number): string {
    return `"${redirectId}-v${version}"`;
  }

  async getSiteDistributionSettings(
    siteId: string,
  ): Promise<Tagged<SiteDistributionSettings>> {
    const bucket = this.ensureBucket(siteId);
    return {
      value: structuredClone(bucket.settings),
      etag: this.settingsEtag(siteId, bucket.settingsVersion),
    };
  }

  async replaceSiteDistributionSettings(
    siteId: string,
    input: ReplaceSiteDistributionSettings,
    etag: string,
  ): Promise<Tagged<SiteDistributionSettings>> {
    this.requireWritable();
    const bucket = this.ensureBucket(siteId);
    if (!etag) this.fail(428, "PRECONDITION_REQUIRED");
    const expected = this.settingsEtag(siteId, bucket.settingsVersion);
    if (etag !== expected) this.fail(412, "RESOURCE_CONFLICT");

    const rulesCheck = validateRobotsExtraRules(input.robotsExtraRules);
    if (!rulesCheck.valid) {
      this.fail(422, "VALIDATION_FAILED", "/robotsExtraRules");
    }
    if (validateLlmsFullMaxBytes(input.llmsFullMaxBytes)) {
      this.fail(422, "VALIDATION_FAILED", "/llmsFullMaxBytes");
    }

    bucket.settingsVersion += 1;
    bucket.settings = {
      siteId,
      projectId: bucket.settings.projectId,
      robotsDisallowAll: Boolean(input.robotsDisallowAll),
      robotsExtraRules: rulesCheck.normalized,
      llmsTxtEnabled: Boolean(input.llmsTxtEnabled),
      llmsFullTxtEnabled: Boolean(input.llmsFullTxtEnabled),
      llmsFullMaxBytes: input.llmsFullMaxBytes,
      markdownEndpointsEnabled: Boolean(input.markdownEndpointsEnabled),
      mcpEnabled:
        input.mcpEnabled !== undefined ? Boolean(input.mcpEnabled) : true,
      updatedAt: new Date().toISOString(),
    };
    return {
      value: structuredClone(bucket.settings),
      etag: this.settingsEtag(siteId, bucket.settingsVersion),
    };
  }

  async listSiteRedirects(
    siteId: string,
    options: {
      q?: string;
      cursor?: string;
      limit?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<SiteRedirectList> {
    const bucket = this.ensureBucket(siteId);
    const q = (options.q ?? "").trim().toLowerCase();
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const allSorted = [...bucket.redirects.values()].sort((a, b) => {
      if (a.updatedAt !== b.updatedAt) {
        return b.updatedAt.localeCompare(a.updatedAt);
      }
      return a.redirectId.localeCompare(b.redirectId);
    });
    const matched = q
      ? allSorted.filter(
          (item) =>
            item.sourcePath.toLowerCase().includes(q) ||
            item.targetPath.toLowerCase().includes(q),
        )
      : allSorted;
    const offset = options.cursor ? Number(options.cursor) || 0 : 0;
    const slice = matched.slice(offset, offset + limit);
    const nextCursor =
      offset + limit < matched.length ? String(offset + limit) : null;
    return {
      siteId,
      projectId: bucket.settings.projectId,
      total: matched.length,
      items: slice.map((item) => structuredClone(item)),
      nextCursor,
    };
  }

  async listAllSiteRedirects(
    siteId: string,
    options: { q?: string; signal?: AbortSignal } = {},
  ): Promise<SiteRedirect[]> {
    const all: SiteRedirect[] = [];
    let cursor: string | undefined = undefined;
    do {
      options.signal?.throwIfAborted();
      const page = await this.listSiteRedirects(siteId, {
        q: options.q,
        cursor,
        limit: 100,
        signal: options.signal,
      });
      all.push(...page.items);
      if (page.nextCursor === cursor) break;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return all;
  }

  async createSiteRedirect(
    siteId: string,
    input: CreateSiteRedirect,
    idempotencyKey = randomId(),
  ): Promise<Tagged<SiteRedirect>> {
    this.requireWritable();
    const bucket = this.ensureBucket(siteId);

    const src = normalizeRedirectSourcePath(input.sourcePath);
    if (!src.ok) this.fail(422, "VALIDATION_FAILED", "/sourcePath");
    const tgt = normalizeRedirectTargetPath(input.targetPath);
    if (!tgt.ok) this.fail(422, "VALIDATION_FAILED", "/targetPath");

    const statusCode = input.statusCode ?? 301;
    if (!SITE_REDIRECT_STATUS_CODES.includes(statusCode)) {
      this.fail(422, "VALIDATION_FAILED", "/statusCode");
    }
    const note = input.note ?? "";
    if ([...note].length > MAX_REDIRECT_NOTE_LENGTH) {
      this.fail(422, "VALIDATION_FAILED", "/note");
    }

    const fingerprint = JSON.stringify({
      sourcePath: src.value,
      targetPath: tgt.value,
      statusCode,
      note,
    });
    const replay = bucket.idempotency.get(idempotencyKey);
    if (replay) {
      if (replay.fingerprint !== fingerprint) {
        this.fail(409, "IDEMPOTENCY_KEY_REUSED");
      }
      return {
        value: structuredClone(replay.value),
        etag: replay.value.etag,
      };
    }

    if (bucket.redirects.size >= MAX_SITE_REDIRECTS_PER_SITE) {
      this.fail(422, "SITE_REDIRECT_LIMIT_EXCEEDED");
    }

    const edges = new Map<string, string>();
    for (const item of bucket.redirects.values()) {
      edges.set(item.sourcePath, item.targetPath);
    }
    if (edges.has(src.value)) {
      this.fail(409, "SITE_REDIRECT_CONFLICT");
    }
    if (detectRedirectCycle(src.value, tgt.value, edges)) {
      this.fail(422, "SITE_REDIRECT_CYCLE", "/targetPath", "inconsistent");
    }

    const redirectId = `red-fixture-${bucket.seq++}`;
    const etag = this.redirectEtag(redirectId, 1);
    const now = new Date().toISOString();
    const record: SiteRedirect = {
      redirectId,
      siteId,
      projectId: bucket.settings.projectId,
      sourcePath: src.value,
      targetPath: tgt.value,
      statusCode,
      note,
      etag,
      createdAt: now,
      updatedAt: now,
    };
    bucket.redirects.set(redirectId, record);
    bucket.redirectVersion.set(redirectId, 1);
    bucket.idempotency.set(idempotencyKey, {
      fingerprint,
      value: structuredClone(record),
    });
    return { value: structuredClone(record), etag };
  }

  async updateSiteRedirect(
    siteId: string,
    redirectId: string,
    input: UpdateSiteRedirect,
    etag: string,
  ): Promise<Tagged<SiteRedirect>> {
    this.requireWritable();
    const bucket = this.ensureBucket(siteId);
    const existing = bucket.redirects.get(redirectId);
    if (!existing) this.fail(404, "NOT_FOUND");
    if (!etag) this.fail(428, "PRECONDITION_REQUIRED");
    const version = bucket.redirectVersion.get(redirectId) ?? 1;
    const expected = this.redirectEtag(redirectId, version);
    if (etag !== expected) this.fail(412, "RESOURCE_CONFLICT");

    const nextSourceRaw = input.sourcePath ?? existing.sourcePath;
    const src = normalizeRedirectSourcePath(nextSourceRaw);
    if (!src.ok) this.fail(422, "VALIDATION_FAILED", "/sourcePath");

    const nextTargetRaw = input.targetPath ?? existing.targetPath;
    const tgt = normalizeRedirectTargetPath(nextTargetRaw);
    if (!tgt.ok) this.fail(422, "VALIDATION_FAILED", "/targetPath");

    const nextStatus = input.statusCode ?? existing.statusCode;
    if (!SITE_REDIRECT_STATUS_CODES.includes(nextStatus)) {
      this.fail(422, "VALIDATION_FAILED", "/statusCode");
    }
    const nextNote = input.note ?? existing.note;
    if ([...nextNote].length > MAX_REDIRECT_NOTE_LENGTH) {
      this.fail(422, "VALIDATION_FAILED", "/note");
    }

    const edges = new Map<string, string>();
    for (const item of bucket.redirects.values()) {
      if (item.redirectId !== redirectId) {
        edges.set(item.sourcePath, item.targetPath);
      }
    }
    if (edges.has(src.value)) {
      this.fail(409, "SITE_REDIRECT_CONFLICT");
    }
    if (detectRedirectCycle(src.value, tgt.value, edges)) {
      this.fail(422, "SITE_REDIRECT_CYCLE", "/targetPath", "inconsistent");
    }

    const nextVersion = version + 1;
    const nextEtag = this.redirectEtag(redirectId, nextVersion);
    const updated: SiteRedirect = {
      ...existing,
      sourcePath: src.value,
      targetPath: tgt.value,
      statusCode: nextStatus,
      note: nextNote,
      etag: nextEtag,
      updatedAt: new Date().toISOString(),
    };
    bucket.redirects.set(redirectId, updated);
    bucket.redirectVersion.set(redirectId, nextVersion);
    return { value: structuredClone(updated), etag: nextEtag };
  }

  async deleteSiteRedirect(
    siteId: string,
    redirectId: string,
    etag: string,
  ): Promise<void> {
    this.requireWritable();
    const bucket = this.ensureBucket(siteId);
    const existing = bucket.redirects.get(redirectId);
    if (!existing) this.fail(404, "NOT_FOUND");
    if (!etag) this.fail(428, "PRECONDITION_REQUIRED");
    const version = bucket.redirectVersion.get(redirectId) ?? 1;
    const expected = this.redirectEtag(redirectId, version);
    if (etag !== expected) this.fail(412, "RESOURCE_CONFLICT");

    bucket.redirects.delete(redirectId);
    bucket.redirectVersion.delete(redirectId);
  }
}

export interface RobotsExtraRulesValidation {
  valid: boolean;
  normalized: string;
  hasSitemapDirective: boolean;
  error: string | null;
}

function defaultFixtureSettings(
  siteId: string,
  projectId: string,
  overrides?: Partial<SiteDistributionSettings>,
): SiteDistributionSettings {
  return {
    siteId,
    projectId,
    robotsDisallowAll: false,
    robotsExtraRules: "# Allow search crawlers\nCrawl-delay: 2",
    llmsTxtEnabled: true,
    llmsFullTxtEnabled: true,
    llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
    markdownEndpointsEnabled: true,
    mcpEnabled: true,
    updatedAt: "2026-12-10T00:00:00.000Z",
    ...overrides,
  };
}

function defaultFixtureRedirects(
  siteId: string,
  projectId: string,
): SiteRedirect[] {
  return [
    {
      redirectId: "red-fixture-1",
      siteId,
      projectId,
      sourcePath: "/getting-started",
      targetPath: "/guide/quickstart",
      statusCode: 301,
      note: "旧版入门引导迁移",
      etag: '"red-fixture-1-v1"',
      createdAt: "2026-12-10T01:00:00.000Z",
      updatedAt: "2026-12-10T01:00:00.000Z",
    },
    {
      redirectId: "red-fixture-2",
      siteId,
      projectId,
      sourcePath: "/legacy/faq",
      targetPath: "/faq",
      statusCode: 302,
      note: "FAQ 独立页面临时跳转",
      etag: '"red-fixture-2-v1"',
      createdAt: "2026-12-10T00:30:00.000Z",
      updatedAt: "2026-12-10T00:30:00.000Z",
    },
  ];
}

export interface FixtureSiteDistributionOptions {
  siteId?: string;
  strictSiteId?: boolean;
  projectId?: string;
  readOnly?: boolean;
  archived?: boolean;
  settings?: Partial<SiteDistributionSettings>;
  redirects?: SiteRedirect[];
}

interface FixtureSiteBucket {
  settings: SiteDistributionSettings;
  settingsVersion: number;
  redirects: Map<string, SiteRedirect>;
  redirectVersion: Map<string, number>;
  idempotency: Map<string, { fingerprint: string; value: SiteRedirect }>;
  seq: number;
}
