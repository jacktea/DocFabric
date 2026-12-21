import {
  AuditLogError,
  type AuditLogEntry,
  type AuditLogExportFormat,
  type AuditLogExportResult,
  type AuditLogFilter,
  type AuditLogList,
  type AuditLogProblem,
  type AuditLogService,
  type AuditLogTarget,
} from "../../services/auditLogService.ts";

const FIXTURE_AUDIT_LOGS: AuditLogEntry[] = [
  {
    id: "aud-fix-01",
    scope: "organization",
    organizationId: "org-1",
    projectId: null,
    actorId: "usr-admin",
    actorDisplayName: "张敏",
    operation: "notification-subscription-create",
    targetKind: "webhook_subscription",
    targetId: "wh-org-release",
    mutationId: "mut-org-001",
    occurredAt: "2026-12-20T09:30:00Z",
    change: "created",
    versions: { metadataVersion: "v1" },
  },
  {
    id: "aud-fix-02",
    scope: "project",
    organizationId: "org-1",
    projectId: "project-airplm",
    actorId: "usr-admin",
    actorDisplayName: "张敏",
    operation: "revision-approve",
    targetKind: "document_revision",
    targetId: "doc-airplm-auth",
    mutationId: "mut-prj-102",
    occurredAt: "2026-12-20T08:45:00Z",
    change: "updated",
    versions: {
      editorialVersion: "ev-4",
      approvedRevision: 4,
      workingCopyVersion: "wc-9",
    },
  },
  {
    id: "aud-fix-03",
    scope: "project",
    organizationId: "org-1",
    projectId: "project-airplm",
    actorId: "usr-editor",
    actorDisplayName: "李想",
    operation: "publication-site-activate",
    targetKind: "site",
    targetId: "site-airplm-docs",
    mutationId: "mut-prj-099",
    occurredAt: "2026-12-19T18:20:00Z",
    change: "updated",
    versions: { metadataVersion: "v6", sequence: 12 },
  },
  {
    id: "aud-fix-04",
    scope: "organization",
    organizationId: "org-1",
    projectId: null,
    actorId: "usr-admin",
    actorDisplayName: "张敏",
    operation: "site-runtime-update",
    targetKind: "site_runtime",
    targetId: "rt-managed-1",
    mutationId: "mut-org-000",
    occurredAt: "2026-12-18T11:10:00Z",
    change: "updated",
    versions: { metadataVersion: "v3" },
  },
  {
    id: "aud-fix-05",
    scope: "project",
    organizationId: "org-1",
    projectId: "project-archived-demo",
    actorId: "usr-admin",
    actorDisplayName: null,
    operation: "project-archive",
    targetKind: "project",
    targetId: "project-archived-demo",
    mutationId: "mut-prj-050",
    occurredAt: "2026-12-15T14:00:00Z",
    change: "updated",
    versions: { metadataVersion: "v2" },
  },
];

function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export interface FixtureAuditLogServiceOptions {
  readOnly?: boolean;
  entries?: AuditLogEntry[];
  simulateExportLimitExceeded?: boolean;
}

export class FixtureAuditLogService implements AuditLogService {
  readonly demo = true;
  private readonly readOnly: boolean;
  private readonly entries: AuditLogEntry[];
  private readonly simulateExportLimitExceeded: boolean;

  constructor(options: FixtureAuditLogServiceOptions = {}) {
    this.readOnly = options.readOnly ?? false;
    this.entries = (options.entries ?? FIXTURE_AUDIT_LOGS).map((entry) =>
      structuredClone(entry),
    );
    this.simulateExportLimitExceeded =
      options.simulateExportLimitExceeded ?? false;
  }

  private problem(status: number, code: string): AuditLogProblem {
    return {
      type: `urn:docfabric:problem:${code.toLowerCase().replace(/_/g, "-")}`,
      title: code,
      status,
      code,
      traceId: "fixture-audit",
    };
  }

  private filterEntries(
    target: AuditLogTarget,
    filter: AuditLogFilter,
  ): AuditLogEntry[] {
    if (this.readOnly) {
      throw new AuditLogError(403, this.problem(403, "FORBIDDEN"));
    }
    let items = this.entries.filter((entry) => {
      if (entry.organizationId !== target.organizationId) return false;
      if (target.kind === "project") {
        return (
          entry.scope === "project" && entry.projectId === target.projectId
        );
      }
      if (filter.scope === "organization" && entry.scope !== "organization") {
        return false;
      }
      if (filter.scope === "project" && entry.scope !== "project") {
        return false;
      }
      if (filter.projectId && entry.projectId !== filter.projectId) {
        return false;
      }
      return true;
    });

    if (filter.actorId) {
      items = items.filter((entry) => entry.actorId === filter.actorId);
    }
    if (filter.operation) {
      items = items.filter((entry) => entry.operation === filter.operation);
    }
    if (filter.targetKind) {
      items = items.filter((entry) => entry.targetKind === filter.targetKind);
    }
    if (filter.targetId) {
      items = items.filter((entry) => entry.targetId === filter.targetId);
    }
    if (filter.mutationId) {
      items = items.filter((entry) => entry.mutationId === filter.mutationId);
    }
    if (filter.from) {
      const fromMs = Date.parse(filter.from);
      if (!Number.isNaN(fromMs)) {
        items = items.filter((entry) => Date.parse(entry.occurredAt) >= fromMs);
      }
    }
    if (filter.to) {
      const toMs = Date.parse(filter.to);
      if (!Number.isNaN(toMs)) {
        items = items.filter((entry) => Date.parse(entry.occurredAt) < toMs);
      }
    }
    return items.sort((a, b) => {
      const byTime = b.occurredAt.localeCompare(a.occurredAt);
      return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
    });
  }

  async list(
    target: AuditLogTarget,
    filter: AuditLogFilter = {},
  ): Promise<AuditLogList> {
    const items = this.filterEntries(target, filter);
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 100));
    const start = filter.cursor
      ? Math.max(0, Number(filter.cursor.replace("fixture-", "")) || 0)
      : 0;
    const page = items.slice(start, start + limit);
    const nextCursor =
      start + limit < items.length ? `fixture-${start + limit}` : null;
    return {
      items: page,
      nextCursor,
      total: items.length,
    };
  }

  async exportLogs(
    target: AuditLogTarget,
    filter: AuditLogFilter,
    format: AuditLogExportFormat,
  ): Promise<AuditLogExportResult> {
    const items = this.filterEntries(target, filter);
    if (this.simulateExportLimitExceeded || items.length > 10_000) {
      throw new AuditLogError(
        422,
        this.problem(422, "AUDIT_EXPORT_LIMIT_EXCEEDED"),
      );
    }
    const scopeName =
      target.kind === "organization" ? "organization" : "project";
    const dateSlug = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const filename = `docfabric-audit-${scopeName}-${dateSlug}.${format}`;
    if (format === "json") {
      const body = JSON.stringify(
        { items, nextCursor: null, total: items.length },
        null,
        2,
      );
      return {
        blob: new Blob([body], { type: "application/json; charset=utf-8" }),
        filename,
        mediaType: "application/json",
      };
    }
    const header = [
      "id",
      "scope",
      "organizationId",
      "projectId",
      "actorId",
      "actorDisplayName",
      "operation",
      "targetKind",
      "targetId",
      "mutationId",
      "occurredAt",
      "change",
      "versions",
    ].join(",");
    const rows = items.map((item) =>
      [
        item.id,
        item.scope,
        item.organizationId,
        item.projectId ?? "",
        item.actorId,
        item.actorDisplayName ?? "",
        item.operation,
        item.targetKind ?? "",
        item.targetId ?? "",
        item.mutationId,
        item.occurredAt,
        item.change ?? "",
        item.versions ? JSON.stringify(item.versions) : "",
      ]
        .map(csvCell)
        .join(","),
    );
    return {
      blob: new Blob([[header, ...rows].join("\n")], {
        type: "text/csv; charset=utf-8",
      }),
      filename,
      mediaType: "text/csv",
    };
  }
}
