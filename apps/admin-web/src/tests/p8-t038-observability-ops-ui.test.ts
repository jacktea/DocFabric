// P8-T038 — Admin-web Audit Logs, Outbox DLQ & Webhook Delivery Replay UI invariants & service contracts.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { documentEditorSource } from "./documentEditorSource.ts";
import { loadDemoServices } from "../services/demoServices.ts";
import {
  AUDIT_COVERAGE_NOTICE,
  AuditLogError,
  HttpAuditLogService,
  buildAuditDateBounds,
  buildAuditExportQuery,
  describeAuditLogProblem,
  extractSafeAuditVersions,
  type AuditLogTarget,
} from "../services/auditLogService.ts";
import { FixtureAuditLogService } from "../fixtures/services/auditLogServiceFixture.ts";
import {
  HttpOutboxDlqService,
  OUTBOX_DISCARD_REASON_MAX,
  OUTBOX_DLQ_BULK_MAX,
  OutboxDlqError,
  describeNonReplayableReason,
  describeOutboxBulkItemCode,
  describeOutboxDlqProblem,
  validateDiscardReason,
  validateOutboxBulkSelection,
} from "../services/outboxDlqService.ts";
import { FixtureOutboxDlqService } from "../fixtures/services/outboxDlqServiceFixture.ts";
import {
  HttpWebhookService,
  WEBHOOK_REPLAY_BULK_MAX,
  WebhookError,
  describeWebhookBulkItemCode,
  describeWebhookProblem,
  isWebhookDeliveryReplayable,
  validateWebhookBulkReplaySelection,
  type WebhookDelivery,
  type WebhookScope,
  type WebhookSubscription,
} from "../services/webhookService.ts";
import { FixtureWebhookService } from "../fixtures/services/webhookServiceFixture.ts";
import { ORG_NAV_ITEMS, PROJECT_NAV_ITEMS } from "../constants/navigation.ts";

await loadDemoServices();

const adminSrcRoot = path.resolve(import.meta.dirname, "..");

function readAdminSrc(relative: string): string {
  return documentEditorSource(path.join(adminSrcRoot, relative));
}

interface RecordedCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body?: unknown;
}

function json(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function problem(
  status: number,
  code: string,
  extra: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({
      type: `urn:docfabric:problem:${code.toLowerCase().replace(/_/g, "-")}`,
      title: code,
      status,
      code,
      traceId: "trace-p8-t038",
      ...extra,
    }),
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
}

async function withFetch<T>(
  handler: (call: RecordedCall) => Response | Promise<Response>,
  run: (calls: RecordedCall[]) => Promise<T>,
): Promise<T> {
  const calls: RecordedCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const headers: Record<string, string> = {};
    new Headers(request?.headers ?? init?.headers).forEach(
      (value, key) => (headers[key.toLowerCase()] = value),
    );
    const method = request?.method ?? init?.method ?? "GET";
    let body: unknown;
    if (request && method !== "GET" && method !== "HEAD") {
      try {
        body = await request.clone().json();
      } catch {
        body = undefined;
      }
    } else if (init?.body) {
      body = JSON.parse(String(init.body));
    }
    const call: RecordedCall = {
      method,
      url: new URL(request?.url ?? String(input), "http://console.test"),
      headers,
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

const ORG_TARGET: AuditLogTarget = {
  kind: "organization",
  organizationId: "org-1",
};
const PROJECT_TARGET: AuditLogTarget = {
  kind: "project",
  organizationId: "org-1",
  projectId: "project-airplm",
};
const ORG_SCOPE: WebhookScope = {
  kind: "organization",
  organizationId: "org-1",
};
const PROJECT_SCOPE: WebhookScope = {
  kind: "project",
  organizationId: "org-1",
  projectId: "project-airplm",
};

test("P8-T038 navigation: org & project entries, permission gating, and lazy routes are wired", () => {
  const orgAudit = ORG_NAV_ITEMS.find((item) => item.id === "audit-logs");
  assert.deepEqual(orgAudit, {
    id: "audit-logs",
    label: "审计日志",
    icon: "history",
    section: "settings",
    path: "audit-logs",
  });
  const orgDlq = ORG_NAV_ITEMS.find((item) => item.id === "outbox-dlq");
  assert.deepEqual(orgDlq, {
    id: "outbox-dlq",
    label: "后台队列",
    icon: "hourglass",
    section: "settings",
    path: "outbox-dlq",
  });
  const projectAudit = PROJECT_NAV_ITEMS.find(
    (item) => item.id === "audit-logs",
  );
  assert.deepEqual(projectAudit, {
    id: "audit-logs",
    label: "审计日志",
    icon: "history",
    section: "management",
    path: "audit-logs",
  });

  const orgSidebar = readAdminSrc("components/layout/OrgSidebar.tsx");
  assert.match(orgSidebar, /isOrganizationAdmin \?\? user\.role === "admin"/);
  assert.match(
    orgSidebar,
    /item\.id !== "audit-logs" && item\.id !== "outbox-dlq"/,
  );

  const projectSidebar = readAdminSrc("components/layout/ProjectSidebar.tsx");
  assert.match(projectSidebar, /currentProject\.role === "administrator"/);
  assert.match(projectSidebar, /organizationAdministrator/);
  assert.match(projectSidebar, /item\.id !== "audit-logs"/);

  const orgSettings = readAdminSrc(
    "components/organizations/OrganizationSettings.tsx",
  );
  assert.match(
    orgSettings,
    /canWrite \|\| \(id !== "audit-logs" && id !== "outbox-dlq"\)/,
  );

  const commandPalette = readAdminSrc("components/shell/CommandPalette.tsx");
  assert.match(
    commandPalette,
    /canViewAuditLogs \|\| item\.id !== "audit-logs"/,
  );
  assert.doesNotMatch(
    readAdminSrc("components/search/ProjectQuickSearch.tsx"),
    /audit-logs|outbox-dlq/,
    "ProjectQuickSearch shortcut contract remains untouched",
  );

  const appRoot = readAdminSrc("AppRoot.tsx");
  assert.match(appRoot, /activeOrgNav === "audit-logs"/);
  assert.match(appRoot, /activeOrgNav === "outbox-dlq"/);
  assert.match(appRoot, /auth\.session\?\.role === "administrator"/);

  const slot = readAdminSrc("components/shell/WorkspaceSlot.tsx");
  assert.match(slot, /activeRoute === "audit-logs"/);
  assert.match(slot, /currentProject\.role === "administrator"/);

  const shell = readAdminSrc("components/shell/ProjectAppShell.tsx");
  assert.match(shell, /activeRoute === "audit-logs"/);
  assert.match(shell, /"审计日志"/);
});

test("P8-T038 HttpAuditLogService: queries, export, 422 AUDIT_EXPORT_LIMIT_EXCEEDED, 403 and AbortSignal", async () => {
  const service = new HttpAuditLogService("http://console.test/api/v1");

  await withFetch(
    (call) => {
      if (call.url.pathname.endsWith("/audit-logs/export")) {
        return new Response("id,scope\naud-1,organization\n", {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition":
              'attachment; filename="docfabric-audit-organization-20261221.csv"',
          },
        });
      }
      return json({
        items: [
          {
            id: "aud-1",
            scope: "organization",
            organizationId: "org-1",
            projectId: null,
            actorId: "usr-1",
            actorDisplayName: "Admin",
            operation: "audit-log-export",
            targetKind: null,
            targetId: null,
            mutationId: "mut-1",
            occurredAt: "2026-12-21T00:00:00Z",
            change: null,
            versions: { metadataVersion: "v1" },
          },
        ],
        nextCursor: "cur-2",
        total: 1,
      });
    },
    async (calls) => {
      const listRes = await service.list(ORG_TARGET, {
        scope: "project",
        projectId: "prj-1",
        actorId: "usr-1",
        operation: "revision-approve",
        targetKind: "document",
        targetId: "doc-1",
        mutationId: "mut-1",
        from: "2026-12-01T00:00:00Z",
        to: "2026-12-21T00:00:00Z",
        limit: 50,
      });
      assert.equal(listRes.items.length, 1);
      assert.equal(listRes.nextCursor, "cur-2");
      assert.equal(
        calls[0]?.url.pathname,
        "/api/v1/organizations/org-1/audit-logs",
      );
      assert.equal(calls[0]?.url.searchParams.get("scope"), "project");
      assert.equal(calls[0]?.url.searchParams.get("projectId"), "prj-1");
      assert.equal(calls[0]?.url.searchParams.get("mutationId"), "mut-1");

      const exported = await service.exportLogs(
        ORG_TARGET,
        { scope: "all", operation: "audit-log-export" },
        "csv",
      );
      assert.equal(
        exported.filename,
        "docfabric-audit-organization-20261221.csv",
      );
      assert.equal(exported.mediaType, "text/csv");
      assert.equal(
        calls[1]?.url.pathname,
        "/api/v1/organizations/org-1/audit-logs/export",
      );
      assert.equal(calls[1]?.url.searchParams.get("format"), "csv");

      await service.list(PROJECT_TARGET, { limit: 20 });
      assert.equal(
        calls[2]?.url.pathname,
        "/api/v1/projects/project-airplm/audit-logs",
      );
      assert.equal(calls[2]?.url.searchParams.has("scope"), false);
    },
  );

  // 422 AUDIT_EXPORT_LIMIT_EXCEEDED
  await assert.rejects(
    () =>
      withFetch(
        () => problem(422, "AUDIT_EXPORT_LIMIT_EXCEEDED"),
        () => service.exportLogs(PROJECT_TARGET, {}, "json"),
      ),
    (err: unknown) =>
      err instanceof AuditLogError &&
      err.status === 422 &&
      err.code === "AUDIT_EXPORT_LIMIT_EXCEEDED",
  );

  // 403 Forbidden
  await assert.rejects(
    () =>
      withFetch(
        () => problem(403, "FORBIDDEN"),
        () => service.list(ORG_TARGET, {}),
      ),
    (err: unknown) =>
      err instanceof AuditLogError &&
      err.status === 403 &&
      err.code === "FORBIDDEN",
  );

  // Pre-aborted signal rejects without issuing fetch
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      withFetch(
        () => {
          throw new Error("must not call fetch when aborted");
        },
        () => service.list(ORG_TARGET, {}, controller.signal),
      ),
    (err: unknown) => err instanceof Error && err.name === "AbortError",
  );
});

test("P8-T038 FixtureAuditLogService & pure helpers: CSV formula escaping, archived readable, 422 limit, safe versions", async () => {
  const fixture = new FixtureAuditLogService({
    entries: [
      {
        id: "aud-formula",
        scope: "project",
        organizationId: "org-1",
        projectId: "project-archived-demo",
        actorId: "usr-1",
        actorDisplayName: "=SUM(1,2)",
        operation: "project-archive",
        targetKind: "project",
        targetId: "project-archived-demo",
        mutationId: "+cmd",
        occurredAt: "2026-12-20T00:00:00Z",
        change: "updated",
        versions: {
          metadataVersion: "v2",
          secretLeakAttempt: "should-be-dropped",
        },
      },
    ],
  });

  // Archived project stays readable and exportable
  const projectList = await fixture.list({
    kind: "project",
    organizationId: "org-1",
    projectId: "project-archived-demo",
  });
  assert.equal(projectList.items.length, 1);

  const csvRes = await fixture.exportLogs(
    {
      kind: "project",
      organizationId: "org-1",
      projectId: "project-archived-demo",
    },
    {},
    "csv",
  );
  const csvText = await csvRes.blob.text();
  assert.match(csvText, /"'=SUM\(1,2\)"/);
  assert.match(csvText, /"'\+cmd"/);

  // Safe version whitelist drops unexpected keys
  const safeVersions = extractSafeAuditVersions(projectList.items[0]!.versions);
  assert.deepEqual(safeVersions, [
    { key: "metadataVersion", label: "元数据版本", value: "v2" },
  ]);

  // 422 limit exceeded copy
  const limitedFixture = new FixtureAuditLogService({
    simulateExportLimitExceeded: true,
  });
  await assert.rejects(
    () => limitedFixture.exportLogs(ORG_TARGET, {}, "csv"),
    (err: unknown) =>
      err instanceof AuditLogError &&
      err.status === 422 &&
      err.code === "AUDIT_EXPORT_LIMIT_EXCEEDED",
  );
  assert.match(
    describeAuditLogProblem(422, "AUDIT_EXPORT_LIMIT_EXCEEDED"),
    /10,000.*缩小时间范围/,
  );

  // Read-only (403)
  const forbiddenFixture = new FixtureAuditLogService({ readOnly: true });
  await assert.rejects(
    () => forbiddenFixture.list(ORG_TARGET),
    (err: unknown) => err instanceof AuditLogError && err.status === 403,
  );

  // Date bounds & export query builder
  const bounds = buildAuditDateBounds("2026-12-01", "2026-12-20");
  assert.ok(bounds.from && bounds.to && !bounds.error);
  const invalidBounds = buildAuditDateBounds("2026-12-21", "2026-12-20");
  assert.match(invalidBounds.error ?? "", /不能晚于/);
  const qs = buildAuditExportQuery(
    ORG_TARGET,
    { scope: "project", projectId: "prj-1", operation: "revision-approve" },
    "json",
  );
  assert.equal(qs.get("format"), "json");
  assert.equal(qs.get("scope"), "project");
  assert.equal(qs.get("projectId"), "prj-1");
});

test("P8-T038 HttpOutboxDlqService & FixtureOutboxDlqService: replayability, bulk partial success, Idempotency-Key & discard", async () => {
  const service = new HttpOutboxDlqService("http://console.test/api/v1");

  await withFetch(
    (call) => {
      if (call.url.pathname.endsWith("/outbox-dlq")) {
        return json({ items: [], nextCursor: null, total: 0 });
      }
      if (call.url.pathname.endsWith("/bulk-replay")) {
        return json({
          action: "replay",
          total: 2,
          succeeded: 1,
          failed: 1,
          items: [
            { id: "obx-1", ok: true, status: 200, code: null },
            {
              id: "obx-2",
              ok: false,
              status: 409,
              code: "OUTBOX_REPLAY_UNSUPPORTED_EVENT",
            },
          ],
        });
      }
      if (call.url.pathname.endsWith("/discard")) {
        return json({
          eventId: "obx-2",
          action: "discard",
          attempts: 5,
          replayCount: 0,
          lastReplayedAt: null,
          discardedAt: "2026-12-21T01:00:00Z",
          discardReason: "已手动重新构建",
        });
      }
      return json({
        eventId: "obx-1",
        action: "replay",
        attempts: 0,
        replayCount: 1,
        lastReplayedAt: "2026-12-21T01:00:00Z",
        discardedAt: null,
        discardReason: null,
      });
    },
    async (calls) => {
      await service.list("org-1", {
        state: "dead",
        projectId: "prj-1",
        replayable: true,
      });
      assert.equal(
        calls[0]?.url.pathname,
        "/api/v1/organizations/org-1/outbox-dlq",
      );
      assert.equal(calls[0]?.url.searchParams.get("state"), "dead");
      assert.equal(calls[0]?.url.searchParams.get("replayable"), "true");

      await service.replayEvent("org-1", "obx-1", "idem-1");
      assert.equal(calls[1]?.headers["idempotency-key"], "idem-1");
      assert.equal(
        calls[1]?.url.pathname,
        "/api/v1/organizations/org-1/outbox-dlq/obx-1/replay",
      );

      const bulkRes = await service.bulkReplay(
        "org-1",
        ["obx-1", "obx-2"],
        "idem-2",
      );
      assert.equal(calls[2]?.headers["idempotency-key"], "idem-2");
      assert.deepEqual(calls[2]?.body, { eventIds: ["obx-1", "obx-2"] });
      assert.equal(bulkRes.succeeded, 1);
      assert.equal(bulkRes.failed, 1);

      const discardRes = await service.discardEvent(
        "org-1",
        "obx-2",
        "  已手动重新构建  ",
        "idem-3",
      );
      assert.equal(calls[3]?.headers["idempotency-key"], "idem-3");
      assert.deepEqual(calls[3]?.body, { reason: "已手动重新构建" });
      assert.equal(discardRes.action, "discard");
    },
  );

  // Fixture partial success + discard + non-replayable error
  const fixture = new FixtureOutboxDlqService();
  const deadList = await fixture.list("org-1", { state: "dead" });
  assert.ok(deadList.items.some((e) => e.replayable));
  assert.ok(
    deadList.items.some(
      (e) =>
        !e.replayable && e.nonReplayableReason === "PUBLICATION_BUILD_TERMINAL",
    ),
  );

  // Non-replayable single replay fails with 409 OUTBOX_REPLAY_UNSUPPORTED_EVENT
  await assert.rejects(
    () => fixture.replayEvent("org-1", "obx-fix-dead-build", "k-non"),
    (err: unknown) =>
      err instanceof OutboxDlqError &&
      err.status === 409 &&
      err.code === "OUTBOX_REPLAY_UNSUPPORTED_EVENT" &&
      err.nonReplayableReason === "PUBLICATION_BUILD_TERMINAL",
  );

  // Bulk partial success: 1 replayable + 1 non-replayable
  const partial = await fixture.bulkReplay(
    "org-1",
    ["obx-fix-dead-1", "obx-fix-dead-build"],
    "k-bulk",
  );
  assert.equal(partial.succeeded, 1);
  assert.equal(partial.failed, 1);
  assert.equal(partial.items[0]?.ok, true);
  assert.equal(partial.items[1]?.ok, false);
  assert.equal(partial.items[1]?.code, "OUTBOX_REPLAY_UNSUPPORTED_EVENT");

  // Non-replayable event CAN be explicitly discarded
  const discarded = await fixture.discardEvent(
    "org-1",
    "obx-fix-dead-build",
    "已在发布站点页手动发起新构建",
    "k-discard",
  );
  assert.equal(discarded.action, "discard");
  assert.equal(discarded.discardReason, "已在发布站点页手动发起新构建");

  // Validation & guidance helpers
  assert.match(validateDiscardReason("   ") ?? "", /必填/);
  assert.match(
    validateDiscardReason("x".repeat(OUTBOX_DISCARD_REASON_MAX + 1)) ?? "",
    /500/,
  );
  assert.equal(validateDiscardReason("合法核销说明"), null);
  assert.match(
    validateOutboxBulkSelection(
      Array.from({ length: OUTBOX_DLQ_BULK_MAX + 1 }, (_, i) => `id-${i}`),
    ) ?? "",
    /50/,
  );
  assert.match(
    describeNonReplayableReason("PUBLICATION_BUILD_TERMINAL").guidance,
    /发布站点/,
  );
  assert.match(
    describeOutboxBulkItemCode("OUTBOX_REPLAY_UNSUPPORTED_EVENT"),
    /禁止原地重放/,
  );
  assert.match(
    describeOutboxDlqProblem(
      409,
      "OUTBOX_REPLAY_UNSUPPORTED_EVENT",
      "AI_JOB_TERMINAL",
    ),
    /AI/,
  );
});

test("P8-T038 Webhook delivery replay: Http & Fixture parity, dead non-test guard, disabled sub & archived 409", async () => {
  const service = new HttpWebhookService("http://console.test/api/v1");
  await withFetch(
    (call) => {
      if (call.url.pathname.endsWith("/bulk-replay")) {
        return json({
          action: "replay",
          total: 2,
          succeeded: 1,
          failed: 1,
          items: [
            { id: "whd-1", ok: true, status: 200, code: null },
            {
              id: "whd-2",
              ok: false,
              status: 409,
              code: "SUBSCRIPTION_DISABLED",
            },
          ],
        });
      }
      return json({
        deliveryId: "whd-1",
        state: "pending",
        replayCount: 2,
        lastReplayedAt: "2026-12-21T02:00:00Z",
      });
    },
    async (calls) => {
      const singleOrg = await service.replayDelivery(
        ORG_SCOPE,
        "whd-1",
        "wh-k1",
      );
      assert.equal(singleOrg.state, "pending");
      assert.equal(singleOrg.replayCount, 2);
      assert.equal(calls[0]?.headers["idempotency-key"], "wh-k1");
      assert.equal(
        calls[0]?.url.pathname,
        "/api/v1/organizations/org-1/webhook-deliveries/whd-1/replay",
      );

      const bulkPrj = await service.bulkReplayDeliveries(
        PROJECT_SCOPE,
        ["whd-1", "whd-2"],
        "wh-k2",
      );
      assert.equal(bulkPrj.succeeded, 1);
      assert.equal(bulkPrj.failed, 1);
      assert.equal(calls[1]?.headers["idempotency-key"], "wh-k2");
      assert.deepEqual(calls[1]?.body, { deliveryIds: ["whd-1", "whd-2"] });
      assert.equal(
        calls[1]?.url.pathname,
        "/api/v1/projects/project-airplm/webhook-deliveries/bulk-replay",
      );
    },
  );

  // Eligibility & bulk validation
  const baseDelivery: WebhookDelivery = {
    deliveryId: "d-1",
    subscriptionId: "sub-1",
    organizationId: "org-1",
    projectId: null,
    eventType: "notification.event.v1",
    eventKind: "revision.approved",
    state: "dead",
    attempts: 8,
    maxAttempts: 8,
    availableAt: "2026-12-20T00:00:00Z",
    isTest: false,
    createdAt: "2026-12-20T00:00:00Z",
  };
  assert.equal(isWebhookDeliveryReplayable(baseDelivery), true);
  assert.equal(
    isWebhookDeliveryReplayable({ ...baseDelivery, isTest: true }),
    false,
  );
  assert.equal(
    isWebhookDeliveryReplayable({ ...baseDelivery, state: "succeeded" }),
    false,
  );
  assert.equal(
    isWebhookDeliveryReplayable({ ...baseDelivery, state: "pending" }),
    false,
  );
  assert.match(
    validateWebhookBulkReplaySelection(
      Array.from({ length: WEBHOOK_REPLAY_BULK_MAX + 1 }, (_, i) => `d-${i}`),
    ) ?? "",
    /50/,
  );
  assert.match(describeWebhookBulkItemCode("SUBSCRIPTION_DISABLED"), /停用/);
  assert.match(describeWebhookProblem(409, "SUBSCRIPTION_DISABLED"), /停用/);
  assert.match(
    describeWebhookProblem(409, "WEBHOOK_DELIVERY_NOT_REPLAYABLE"),
    /非测试/,
  );

  // Fixture partial success with disabled subscription & archived project
  const disabledSub: WebhookSubscription = {
    subscriptionId: "sub-disabled",
    organizationId: "org-1",
    projectId: "project-airplm",
    name: "已停用订阅",
    channel: "webhook",
    targetUrl: "https://hooks.example.com/disabled",
    recipients: null,
    eventFilters: { business: ["revision.approved"], raw: false },
    enabled: false,
    secretPrefix: "whsec_1234",
    hasSecret: true,
    metadataVersion: "v1",
    createdByUserId: "usr-1",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  };
  const enabledSub: WebhookSubscription = {
    ...disabledSub,
    subscriptionId: "sub-enabled",
    name: "启用订阅",
    enabled: true,
  };
  const fixture = new FixtureWebhookService({
    scope: PROJECT_SCOPE,
    subscriptions: [enabledSub, disabledSub],
    deliveries: [
      {
        ...baseDelivery,
        deliveryId: "d-ok",
        subscriptionId: "sub-enabled",
        projectId: "project-airplm",
      },
      {
        ...baseDelivery,
        deliveryId: "d-dis",
        subscriptionId: "sub-disabled",
        projectId: "project-airplm",
      },
      {
        ...baseDelivery,
        deliveryId: "d-test",
        subscriptionId: "sub-enabled",
        projectId: "project-airplm",
        isTest: true,
      },
    ],
  });

  await assert.rejects(
    () => fixture.replayDelivery(PROJECT_SCOPE, "d-test", "k-test"),
    (err: unknown) =>
      err instanceof WebhookError &&
      err.status === 409 &&
      err.code === "WEBHOOK_DELIVERY_NOT_REPLAYABLE",
  );

  const bulk = await fixture.bulkReplayDeliveries(
    PROJECT_SCOPE,
    ["d-ok", "d-dis"],
    "k-bulk",
  );
  assert.equal(bulk.succeeded, 1);
  assert.equal(bulk.failed, 1);
  assert.equal(bulk.items[0]?.ok, true);
  assert.equal(bulk.items[1]?.code, "SUBSCRIPTION_DISABLED");

  const archivedFixture = new FixtureWebhookService({
    scope: PROJECT_SCOPE,
    archived: true,
  });
  await assert.rejects(
    () =>
      archivedFixture.replayDelivery(
        PROJECT_SCOPE,
        "whd-fixture-prj-dead",
        "k-arch",
      ),
    (err: unknown) => err instanceof WebhookError && err.code === "ARCHIVED",
  );
});

test("P8-T038 views: security boundaries, UI hygiene, partial-failure retention, and no secret/body exposure", () => {
  const auditView = readAdminSrc("components/audit/AuditLogsView.tsx");
  const auditDrawer = readAdminSrc("components/audit/AuditLogDetailDrawer.tsx");
  const dlqView = readAdminSrc("components/ops/OutboxDlqView.tsx");
  const dlqDetail = readAdminSrc("components/ops/OutboxDlqDetailDialog.tsx");
  const dlqDiscard = readAdminSrc("components/ops/OutboxDlqDiscardDialog.tsx");
  const notifView = readAdminSrc(
    "components/notifications/notification-parts/NotificationsView.tsx",
  );
  const notifHook = readAdminSrc(
    "components/notifications/notification-parts/useNotificationsData.tsx",
  );

  // 403 unauthorized guard before rendering data
  for (const src of [auditView, dlqView]) {
    assert.match(src, /state="unauthorized"/);
    assert.match(src, /unauthorizedKind="forbidden"/);
    assert.match(src, /if \(!canManage\) return/);
  }

  // Coverage notice + 422 limit alert + archived readonly export
  assert.match(auditView, /AUDIT_COVERAGE_NOTICE/);
  assert.match(AUDIT_COVERAGE_NOTICE, /v1\.2-B/);
  assert.match(auditView, /AUDIT_EXPORT_LIMIT_EXCEEDED/);
  assert.match(auditView, /已归档 · 只读可导出/);
  assert.match(auditDrawer, /extractSafeAuditVersions/);

  // DLQ non-replayable disabled + guidance + discard 1..500 + failed selection retention
  assert.match(dlqView, /!canReplay \|\|/);
  assert.match(dlqView, /OUTBOX_DLQ_BULK_MAX/);
  assert.match(
    dlqView,
    /result\.items\s*\n\s*\.filter\(\(item\) => !item\.ok\)/,
  );
  assert.match(dlqDetail, /describeNonReplayableReason/);
  assert.match(dlqDetail, /lastReplayedByUserId/);
  assert.match(dlqDetail, /discardedByUserId/);
  assert.match(dlqDetail, /已移除成员/);
  assert.match(dlqDetail, /titleAction=/);
  assert.match(dlqDetail, /HelpTip/);
  assert.doesNotMatch(dlqDetail, /\bdescription=/);
  assert.doesNotMatch(dlqDetail, /size="sm"/);
  assert.match(dlqDiscard, /OUTBOX_DISCARD_REASON_MAX/);
  assert.match(dlqDiscard, /DialogBody/);
  assert.match(dlqDiscard, /DialogFooter/);
  assert.match(dlqDiscard, /flex min-h-0 flex-1 flex-col overflow-hidden/);
  assert.match(dlqDiscard, /text-\[13px\]/);
  assert.doesNotMatch(dlqDiscard, /text-\[11px\]/);
  assert.match(dlqDiscard, /titleAction=/);
  assert.match(dlqDiscard, /HelpTip/);
  assert.doesNotMatch(dlqDiscard, /\bdescription=/);
  assert.doesNotMatch(dlqDiscard, /size="sm"/);
  // OutboxDlqView actions use TableRowActions (no flex-wrap, no native title).
  assert.match(dlqView, /TableRowActions/);
  const dlqActionsBlock = dlqView.slice(dlqView.indexOf('id: "actions"'));
  assert.doesNotMatch(dlqActionsBlock.slice(0, 1400), /flex-wrap/);
  assert.doesNotMatch(dlqActionsBlock.slice(0, 1400), /\btitle=/);
  // AuditLogsView actions column uses canonical header "操作".
  const auditActionsBlock = auditView.slice(auditView.indexOf('id: "actions"'));
  assert.match(auditActionsBlock.slice(0, 120), /header: "操作"/);
  // Single-item 404 refreshes locally instead of locking the entire page as 403.
  assert.equal((dlqView.match(/err\.status === 404/g) ?? []).length >= 2, true);
  assert.equal(
    (dlqView.match(/\[401, 403, 404\]\.includes\(err\.status\)/g) ?? []).length,
    2,
    "only list fetch and bulk replay may treat 404 as org-scope restricted",
  );
  const replayOneBlock = notifHook.slice(
    notifHook.indexOf("async function replayOneDelivery"),
    notifHook.indexOf("async function replaySelectedDeliveries"),
  );
  assert.match(replayOneBlock, /failure\.status === 404/);
  assert.match(replayOneBlock, /refreshCurrentDeliveries\(\)/);
  assert.doesNotMatch(replayOneBlock, /restrict\(\)/);

  // Webhook delivery replay enhancement: dead non-test only, replayCount/lastReplayedAt, failed kept checked
  assert.match(notifHook, /isWebhookDeliveryReplayable/);
  assert.match(notifHook, /delivery\.replayCount/);
  assert.match(notifHook, /delivery\.lastReplayedAt/);
  assert.match(
    notifHook,
    /result\.items\s*\n\s*\.filter\(\(item\) => !item\.ok\)/,
  );
  assert.match(notifView, /webhook-deliveries-bulk-bar/);
  assert.match(notifView, /OpsBulkReplayReceiptAlert/);
  assert.match(notifView, /webhook-bulk-replay-receipt/);

  // No native HTML controls, no transition-all, no Web Storage secret persistence
  for (const src of [
    auditView,
    auditDrawer,
    dlqView,
    dlqDetail,
    dlqDiscard,
    notifView,
    notifHook,
  ]) {
    assert.doesNotMatch(
      src,
      /<(?:input|button|select|table|textarea)[\s>]/,
      "views must use @docfabric/ui controls",
    );
    assert.doesNotMatch(src, /\btransition-all\b/);
    assert.doesNotMatch(src, /\b(?:localStorage|sessionStorage|indexedDB)\b/);
  }
});
