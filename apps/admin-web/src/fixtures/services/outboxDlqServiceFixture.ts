import {
  OutboxDlqError,
  type OpsBulkItemResult,
  type OpsBulkResult,
  type OutboxDlqEvent,
  type OutboxDlqFilter,
  type OutboxDlqList,
  type OutboxDlqProblem,
  type OutboxDlqReplayResult,
  type OutboxDlqService,
} from "../../services/outboxDlqService.ts";

const FIXTURE_OUTBOX_DLQ_EVENTS: OutboxDlqEvent[] = [
  {
    eventId: "obx-fix-dead-1",
    projectId: "project-airplm",
    eventType: "core.change.v1",
    aggregateId: "doc-airplm-auth",
    state: "dead",
    attempts: 5,
    replayCount: 0,
    lastReplayedAt: null,
    lastReplayedByUserId: null,
    discardedAt: null,
    discardedByUserId: null,
    discardReason: null,
    lastError: "Search engine projection timeout (status 503)",
    replayable: true,
    nonReplayableReason: null,
    occurredAt: "2026-12-20T07:15:00Z",
    targetKind: "document",
    targetId: "doc-airplm-auth",
    operation: "document-working-copy-update",
    change: "updated",
  },
  {
    eventId: "obx-fix-dead-2",
    projectId: "project-airplm",
    eventType: "notification.event.v1",
    aggregateId: "wh-prj-airplm-review",
    state: "dead",
    attempts: 5,
    replayCount: 1,
    lastReplayedAt: "2026-12-19T16:10:00Z",
    lastReplayedByUserId: "usr-admin",
    discardedAt: null,
    discardedByUserId: null,
    discardReason: null,
    lastError: "Notification fanout transient lock timeout",
    replayable: true,
    nonReplayableReason: null,
    occurredAt: "2026-12-19T12:00:00Z",
    targetKind: "webhook_subscription",
    targetId: "wh-prj-airplm-review",
    operation: null,
    change: null,
  },
  {
    eventId: "obx-fix-dead-build",
    projectId: "project-airplm",
    eventType: "core.change.v1",
    aggregateId: "bld-airplm-9",
    state: "dead",
    attempts: 5,
    replayCount: 0,
    lastReplayedAt: null,
    lastReplayedByUserId: null,
    discardedAt: null,
    discardedByUserId: null,
    discardReason: null,
    lastError: "Publication build terminal failure: site payload too large",
    replayable: false,
    nonReplayableReason: "PUBLICATION_BUILD_TERMINAL",
    occurredAt: "2026-12-18T19:00:00Z",
    targetKind: "publication_build",
    targetId: "bld-airplm-9",
    operation: "publication-build-create",
    change: "created",
  },
  {
    eventId: "obx-fix-dead-ai",
    projectId: "project-airplm",
    eventType: "ai.job.v1",
    aggregateId: "aij-fix-44",
    state: "dead",
    attempts: 5,
    replayCount: 0,
    lastReplayedAt: null,
    lastReplayedByUserId: null,
    discardedAt: null,
    discardedByUserId: null,
    discardReason: null,
    lastError: "Upstream provider returned 429 rate limit exhausted",
    replayable: false,
    nonReplayableReason: "AI_JOB_TERMINAL",
    occurredAt: "2026-12-18T15:30:00Z",
    targetKind: "ai_job",
    targetId: "aij-fix-44",
    operation: null,
    change: null,
  },
  {
    eventId: "obx-fix-discarded-1",
    projectId: "project-airplm",
    eventType: "transfer.job.v1",
    aggregateId: "trj-fix-12",
    state: "discarded",
    attempts: 5,
    replayCount: 0,
    lastReplayedAt: null,
    lastReplayedByUserId: null,
    discardedAt: "2026-12-17T10:00:00Z",
    discardedByUserId: "usr-admin",
    discardReason: "已通知作者重新发起导出任务，旧终态死信安全核销。",
    lastError: "Transfer export worker lease expired",
    replayable: false,
    nonReplayableReason: "TRANSFER_JOB_TERMINAL",
    occurredAt: "2026-12-17T08:00:00Z",
    targetKind: "transfer_job",
    targetId: "trj-fix-12",
    operation: null,
    change: null,
  },
];

export interface FixtureOutboxDlqServiceOptions {
  readOnly?: boolean;
  archivedProjectIds?: readonly string[];
  events?: OutboxDlqEvent[];
}

export class FixtureOutboxDlqService implements OutboxDlqService {
  readonly demo = true;
  private readonly readOnly: boolean;
  private readonly archivedProjectIds: Set<string>;
  private readonly events: OutboxDlqEvent[];
  private readonly idempotency = new Map<
    string,
    { fingerprint: string; response: unknown }
  >();

  constructor(options: FixtureOutboxDlqServiceOptions = {}) {
    this.readOnly = options.readOnly ?? false;
    this.archivedProjectIds = new Set(options.archivedProjectIds ?? []);
    this.events = (options.events ?? FIXTURE_OUTBOX_DLQ_EVENTS).map((item) =>
      structuredClone(item),
    );
  }

  private problem(
    status: number,
    code: string,
    extra: Partial<OutboxDlqProblem> = {},
  ): OutboxDlqProblem {
    return {
      type: `urn:docfabric:problem:${code.toLowerCase().replace(/_/g, "-")}`,
      title: code,
      status,
      code,
      traceId: "fixture-outbox-dlq",
      ...extra,
    };
  }

  private requireAdmin(organizationId: string) {
    if (this.readOnly) {
      throw new OutboxDlqError(403, this.problem(403, "FORBIDDEN"));
    }
    if (organizationId !== "org-1") {
      throw new OutboxDlqError(404, this.problem(404, "NOT_FOUND"));
    }
  }

  async list(
    organizationId: string,
    filter: OutboxDlqFilter = {},
  ): Promise<OutboxDlqList> {
    this.requireAdmin(organizationId);
    const state = filter.state ?? "dead";
    let items = this.events.filter((event) => {
      if (state !== "all" && event.state !== state) return false;
      if (filter.projectId && event.projectId !== filter.projectId) {
        return false;
      }
      if (filter.eventType && event.eventType !== filter.eventType) {
        return false;
      }
      if (filter.targetKind && event.targetKind !== filter.targetKind) {
        return false;
      }
      if (
        filter.replayable !== undefined &&
        event.replayable !== filter.replayable
      ) {
        return false;
      }
      if (filter.from) {
        const fromMs = Date.parse(filter.from);
        if (!Number.isNaN(fromMs) && Date.parse(event.occurredAt) < fromMs) {
          return false;
        }
      }
      if (filter.to) {
        const toMs = Date.parse(filter.to);
        if (!Number.isNaN(toMs) && Date.parse(event.occurredAt) >= toMs) {
          return false;
        }
      }
      return true;
    });
    items = [...items].sort((a, b) => {
      const byTime = b.occurredAt.localeCompare(a.occurredAt);
      return byTime !== 0 ? byTime : b.eventId.localeCompare(a.eventId);
    });
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 100));
    const start = filter.cursor
      ? Math.max(0, Number(filter.cursor.replace("fixture-", "")) || 0)
      : 0;
    const page = items.slice(start, start + limit);
    const nextCursor =
      start + limit < items.length ? `fixture-${start + limit}` : null;
    return { items: page, nextCursor, total: items.length };
  }

  private replayOne(eventId: string): OutboxDlqReplayResult {
    const idx = this.events.findIndex((item) => item.eventId === eventId);
    if (idx < 0) {
      throw new OutboxDlqError(404, this.problem(404, "NOT_FOUND"));
    }
    const event = this.events[idx]!;
    if (this.archivedProjectIds.has(event.projectId)) {
      throw new OutboxDlqError(409, this.problem(409, "ARCHIVED"));
    }
    if (event.state !== "dead" || event.attempts < 5) {
      throw new OutboxDlqError(409, this.problem(409, "OUTBOX_EVENT_NOT_DEAD"));
    }
    if (!event.replayable) {
      throw new OutboxDlqError(
        409,
        this.problem(409, "OUTBOX_REPLAY_UNSUPPORTED_EVENT", {
          nonReplayableReason:
            event.nonReplayableReason ?? "UNKNOWN_EVENT_TYPE",
        }),
      );
    }
    const now = new Date().toISOString();
    event.attempts = 0;
    event.replayCount += 1;
    event.lastReplayedAt = now;
    event.lastReplayedByUserId = "usr-admin";
    return {
      eventId: event.eventId,
      action: "replay",
      attempts: event.attempts,
      replayCount: event.replayCount,
      lastReplayedAt: event.lastReplayedAt,
      discardedAt: null,
      discardReason: null,
    };
  }

  async replayEvent(
    organizationId: string,
    eventId: string,
    idempotencyKey: string,
  ): Promise<OutboxDlqReplayResult> {
    this.requireAdmin(organizationId);
    if (!idempotencyKey) {
      throw new OutboxDlqError(400, this.problem(400, "MALFORMED_REQUEST"));
    }
    const cacheKey = `replay:${eventId}:${idempotencyKey}`;
    const fingerprint = `replay:${eventId}`;
    const existing = this.idempotency.get(cacheKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new OutboxDlqError(
          409,
          this.problem(409, "IDEMPOTENCY_KEY_REUSED"),
        );
      }
      return structuredClone(existing.response as OutboxDlqReplayResult);
    }
    const result = this.replayOne(eventId);
    this.idempotency.set(cacheKey, { fingerprint, response: result });
    return structuredClone(result);
  }

  async bulkReplay(
    organizationId: string,
    eventIds: readonly string[],
    idempotencyKey: string,
  ): Promise<OpsBulkResult> {
    this.requireAdmin(organizationId);
    if (!idempotencyKey) {
      throw new OutboxDlqError(400, this.problem(400, "MALFORMED_REQUEST"));
    }
    if (
      eventIds.length === 0 ||
      eventIds.length > 50 ||
      new Set(eventIds).size !== eventIds.length
    ) {
      throw new OutboxDlqError(
        422,
        this.problem(422, "VALIDATION_FAILED", {
          errors: [{ pointer: "/eventIds", code: "invalid" }],
        }),
      );
    }
    const cacheKey = `bulk:${idempotencyKey}`;
    const fingerprint = JSON.stringify(eventIds);
    const existing = this.idempotency.get(cacheKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new OutboxDlqError(
          409,
          this.problem(409, "IDEMPOTENCY_KEY_REUSED"),
        );
      }
      return structuredClone(existing.response as OpsBulkResult);
    }
    const items: OpsBulkItemResult[] = [];
    let succeeded = 0;
    let failed = 0;
    for (const id of eventIds) {
      try {
        this.replayOne(id);
        succeeded += 1;
        items.push({ id, ok: true, status: 200, code: null });
      } catch (err) {
        failed += 1;
        if (err instanceof OutboxDlqError) {
          items.push({
            id,
            ok: false,
            status: err.status,
            code: err.code ?? "INTERNAL_ERROR",
          });
        } else {
          items.push({ id, ok: false, status: 500, code: "INTERNAL_ERROR" });
        }
      }
    }
    const result: OpsBulkResult = {
      action: "replay",
      total: eventIds.length,
      succeeded,
      failed,
      items,
    };
    this.idempotency.set(cacheKey, { fingerprint, response: result });
    return structuredClone(result);
  }

  async discardEvent(
    organizationId: string,
    eventId: string,
    reason: string,
    idempotencyKey: string,
  ): Promise<OutboxDlqReplayResult> {
    this.requireAdmin(organizationId);
    if (!idempotencyKey) {
      throw new OutboxDlqError(400, this.problem(400, "MALFORMED_REQUEST"));
    }
    const trimmed = reason.trim();
    if (!trimmed || [...trimmed].length > 500) {
      throw new OutboxDlqError(
        422,
        this.problem(422, "VALIDATION_FAILED", {
          errors: [{ pointer: "/reason", code: "invalid" }],
        }),
      );
    }
    const cacheKey = `discard:${eventId}:${idempotencyKey}`;
    const fingerprint = `${eventId}:${trimmed}`;
    const existing = this.idempotency.get(cacheKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new OutboxDlqError(
          409,
          this.problem(409, "IDEMPOTENCY_KEY_REUSED"),
        );
      }
      return structuredClone(existing.response as OutboxDlqReplayResult);
    }
    const event = this.events.find((item) => item.eventId === eventId);
    if (!event) {
      throw new OutboxDlqError(404, this.problem(404, "NOT_FOUND"));
    }
    if (this.archivedProjectIds.has(event.projectId)) {
      throw new OutboxDlqError(409, this.problem(409, "ARCHIVED"));
    }
    if (event.state !== "dead" || event.attempts < 5) {
      throw new OutboxDlqError(409, this.problem(409, "OUTBOX_EVENT_NOT_DEAD"));
    }
    const now = new Date().toISOString();
    event.state = "discarded";
    event.discardedAt = now;
    event.discardedByUserId = "usr-admin";
    event.discardReason = trimmed;
    const result: OutboxDlqReplayResult = {
      eventId: event.eventId,
      action: "discard",
      attempts: event.attempts,
      replayCount: event.replayCount,
      lastReplayedAt: event.lastReplayedAt,
      discardedAt: event.discardedAt,
      discardReason: event.discardReason,
    };
    this.idempotency.set(cacheKey, { fingerprint, response: result });
    return structuredClone(result);
  }
}
