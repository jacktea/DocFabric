import { FixtureWebhookService } from "../fixtures/services/webhookServiceFixture.ts";
import { loadDemoServices } from "../services/demoServices.ts";
// P3-T068 — Organization/Project notification console service and view invariants.
//
// Covers the 18 formal OpenAPI 0.98.0 notification operations (scope paths,
// Idempotency-Key, exact If-Match, strong ETag, 204, SMTP PUT without
// If-Match), problem mapping (400/409/412/422/428), the offline fixture
// authority parity (scope filters, 403/409, once-only secret, idempotent
// replay, SMTP masking), pure draft/update builders, and the structural
// invariants the real browser pass (P3-T069/S12) will re-run at 1440/390 with
// axe. This suite never claims those browser results.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import {
  BUSINESS_EVENT_KINDS,
  HttpWebhookService,
  WebhookError,
  channelCapabilities,
  createSubscriptionBody,
  deliveryChannel,
  describeEventFilters,
  describeWebhookProblem,
  emptySubscriptionDraft,
  mergeLatestDelivery,
  smtpDraftErrors,
  smtpDraftFrom,
  smtpFieldErrorsFromProblem,
  subscriptionDraftErrors,
  subscriptionDraftFrom,
  subscriptionFieldErrorsFromProblem,
  updateSmtpBody,
  updateSubscriptionBody,
  webhookTargetUrlError,
  type NotificationSmtpSettings,
  type SubscriptionDraft,
  type WebhookDelivery,
  type WebhookScope,
  type WebhookService,
  type WebhookSubscription,
} from "../services/webhookService.ts";
import { ORG_NAV_ITEMS, PROJECT_NAV_ITEMS } from "../fixtures/mockData.ts";

await loadDemoServices();

const adminSrcRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(adminSrcRoot, "../../..");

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
  errors?: { pointer: string; code: string }[],
): Response {
  return new Response(
    JSON.stringify({
      type: `urn:docfabric:problem:${code.toLowerCase()}`,
      title: "Request failed",
      status,
      code,
      traceId: "trace-p3-t068",
      ...(errors ? { errors } : {}),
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
    let body: unknown = undefined;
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

const ORG_SCOPE: WebhookScope = {
  kind: "organization",
  organizationId: "org-1",
};
const PROJECT_SCOPE: WebhookScope = {
  kind: "project",
  organizationId: "org-1",
  projectId: "prj-1",
};
const FIXTURE_PROJECT_SCOPE: WebhookScope = {
  kind: "project",
  organizationId: "org-1",
  projectId: "project-airplm",
};

function sampleSubscription(
  overrides: Partial<WebhookSubscription> = {},
): WebhookSubscription {
  return {
    subscriptionId: "wh-1",
    organizationId: "org-1",
    projectId: null,
    name: "发布回调",
    channel: "webhook",
    targetUrl: "https://hooks.example.com/docfabric",
    recipients: null,
    eventFilters: {
      business: ["revision.approved", "site.activated"],
      raw: false,
    },
    enabled: true,
    secretPrefix: "whsec_abc1",
    hasSecret: true,
    metadataVersion: "m1",
    createdByUserId: "user-admin",
    createdAt: "2026-12-01T08:00:00Z",
    updatedAt: "2026-12-02T08:00:00Z",
    ...overrides,
  };
}

function sampleSmtp(
  overrides: Partial<NotificationSmtpSettings> = {},
): NotificationSmtpSettings {
  return {
    organizationId: "org-1",
    host: "smtp.example.com",
    port: 587,
    username: "mailer@example.com",
    hasPassword: true,
    fromAddress: "notifications@example.com",
    fromName: "DocFabric",
    security: "starttls",
    enabled: true,
    metadataVersion: "smtp-m1",
    updatedAt: "2026-12-01T08:00:00Z",
    ...overrides,
  };
}

function sampleDelivery(
  overrides: Partial<WebhookDelivery> = {},
): WebhookDelivery {
  return {
    deliveryId: "whd-1",
    subscriptionId: "wh-1",
    organizationId: "org-1",
    projectId: null,
    eventType: "notification.event.v1",
    eventKind: "revision.approved",
    state: "succeeded",
    attempts: 1,
    maxAttempts: 8,
    availableAt: "2026-12-03T08:00:00Z",
    lastAttemptAt: "2026-12-03T08:00:01Z",
    completedAt: "2026-12-03T08:00:01Z",
    responseStatus: 200,
    errorCode: null,
    errorMessage: null,
    durationMs: 120,
    isTest: false,
    createdAt: "2026-12-03T08:00:00Z",
    ...overrides,
  };
}

test("P3-T068 service: organization subscription CRUD uses formal paths, Idempotency-Key, exact If-Match and strong ETag", async () => {
  const service = new HttpWebhookService("http://console.test/api/v1");
  await withFetch(
    (call) => {
      if (
        call.method === "GET" &&
        call.url.pathname.endsWith("/webhook-subscriptions")
      )
        return json({ items: [sampleSubscription()], nextCursor: null });
      if (call.method === "POST")
        return json(
          { subscription: sampleSubscription(), secret: "whsec_plaintext" },
          201,
          { ETag: '"wh-1-v1"' },
        );
      if (call.method === "PATCH")
        return json(sampleSubscription({ name: "发布回调 2" }), 200, {
          ETag: '"wh-1-v2"',
        });
      if (call.method === "DELETE") return new Response(null, { status: 204 });
      return json(sampleSubscription(), 200, { ETag: '"wh-1-v1"' });
    },
    async (calls) => {
      const list = await service.listSubscriptions(ORG_SCOPE, { limit: 50 });
      assert.equal(list.items.length, 1);
      assert.equal(calls[0].method, "GET");
      assert.equal(
        calls[0].url.pathname,
        "/api/v1/organizations/org-1/webhook-subscriptions",
      );
      assert.equal(calls[0].url.searchParams.get("limit"), "50");

      const tagged = await service.getSubscription(ORG_SCOPE, "wh-1");
      assert.equal(tagged.etag, '"wh-1-v1"');
      assert.equal(
        calls[1].url.pathname,
        "/api/v1/organizations/org-1/webhook-subscriptions/wh-1",
      );

      const created = await service.createSubscription(
        ORG_SCOPE,
        {
          name: "发布回调",
          channel: "webhook",
          targetUrl: "https://hooks.example.com/docfabric",
          eventFilters: { business: ["revision.approved"], raw: false },
          secret: "whsec_plaintext",
          enabled: true,
        },
        "idem-key-1",
      );
      assert.equal(created.secret, "whsec_plaintext");
      assert.equal(created.etag, '"wh-1-v1"');
      assert.equal(calls[2].method, "POST");
      assert.equal(calls[2].headers["idempotency-key"], "idem-key-1");
      assert.equal(
        calls[2].url.pathname,
        "/api/v1/organizations/org-1/webhook-subscriptions",
      );

      const updated = await service.updateSubscription(
        ORG_SCOPE,
        "wh-1",
        '"wh-1-v1"',
        { name: "发布回调 2" },
      );
      assert.equal(updated.etag, '"wh-1-v2"');
      assert.equal(calls[3].method, "PATCH");
      assert.equal(calls[3].headers["if-match"], '"wh-1-v1"');
      assert.deepEqual(calls[3].body, { name: "发布回调 2" });

      await service.deleteSubscription(ORG_SCOPE, "wh-1");
      assert.equal(calls[4].method, "DELETE");
      assert.equal(
        calls[4].url.pathname,
        "/api/v1/organizations/org-1/webhook-subscriptions/wh-1",
      );
    },
  );
});

test("P3-T068 service: project scope rotates, tests, lists deliveries and updates SMTP without If-Match", async () => {
  const service = new HttpWebhookService("http://console.test/api/v1");
  await withFetch(
    (call) => {
      if (call.url.pathname.endsWith("/secret-rotations"))
        return json(
          {
            subscriptionId: "wh-1",
            secret: "whsec_rotated",
            secretPrefix: "whsec_rota",
            metadataVersion: "m2",
          },
          200,
          { ETag: '"wh-1-v2"' },
        );
      if (call.url.pathname.endsWith("/tests"))
        return json({ deliveryId: "whd-test-1", state: "pending" }, 202);
      if (call.url.pathname.endsWith("/webhook-deliveries"))
        return json({
          items: [sampleDelivery({ isTest: true })],
          nextCursor: null,
        });
      if (call.url.pathname.endsWith("/notification-smtp-settings"))
        return json(sampleSmtp(), 200, { ETag: '"smtp-v2"' });
      return json(sampleSubscription({ projectId: "prj-1" }), 200, {
        ETag: '"wh-1-v1"',
      });
    },
    async (calls) => {
      const rotated = await service.rotateSecret(PROJECT_SCOPE, "wh-1");
      assert.equal(rotated.secret, "whsec_rotated");
      assert.equal(rotated.etag, '"wh-1-v2"');
      assert.equal(
        calls[0].url.pathname,
        "/api/v1/projects/prj-1/webhook-subscriptions/wh-1/secret-rotations",
      );

      const test = await service.testSubscription(PROJECT_SCOPE, "wh-1");
      assert.equal(test.state, "pending");
      assert.equal(
        calls[1].url.pathname,
        "/api/v1/projects/prj-1/webhook-subscriptions/wh-1/tests",
      );

      const deliveries = await service.listDeliveries(PROJECT_SCOPE, {
        state: "pending",
        channel: "feishu",
        subscriptionId: "wh-1",
        limit: 20,
      });
      assert.equal(deliveries.items[0].isTest, true);
      assert.equal(
        calls[2].url.pathname,
        "/api/v1/projects/prj-1/webhook-deliveries",
      );
      assert.equal(calls[2].url.searchParams.get("state"), "pending");
      assert.equal(calls[2].url.searchParams.get("channel"), "feishu");
      assert.equal(calls[2].url.searchParams.get("subscriptionId"), "wh-1");

      const smtp = await service.getSmtpSettings("org-1");
      assert.equal(smtp.etag, '"smtp-v2"');
      assert.equal(smtp.settings.hasPassword, true);
      assert.equal(
        calls[3].url.pathname,
        "/api/v1/organizations/org-1/notification-smtp-settings",
      );

      const updated = await service.updateSmtpSettings("org-1", {
        host: "smtp.example.com",
        port: 587,
        username: "mailer@example.com",
        password: "secret",
        fromAddress: "notifications@example.com",
        security: "starttls",
        enabled: true,
      });
      assert.equal(updated.etag, '"smtp-v2"');
      assert.equal(calls[4].method, "PUT");
      assert.equal(calls[4].headers["if-match"], undefined);
      assert.equal(
        calls[4].url.pathname,
        "/api/v1/organizations/org-1/notification-smtp-settings",
      );
    },
  );
});

test("P3-T068 service: 400/409/412/422/428 problems map to actionable copy and field pointers", async () => {
  const service = new HttpWebhookService("http://console.test/api/v1");
  for (const [status, code, expected] of [
    [400, "INVALID_CURSOR", "游标已失效"],
    [409, "ARCHIVED", "项目已归档"],
    [409, "IDEMPOTENCY_KEY_REUSED", "幂等键已用于另一次创建"],
    [409, "IDEMPOTENCY_IN_PROGRESS", "仍在处理中"],
    [412, "RESOURCE_CONFLICT", "输入已保留"],
    [428, "PRECONDITION_REQUIRED", "缺少 If-Match"],
  ] as const) {
    await withFetch(
      () => problem(status, code),
      async () => {
        await assert.rejects(
          status === 428
            ? service.updateSubscription(ORG_SCOPE, "wh-1", "", {})
            : service.getSubscription(ORG_SCOPE, "wh-1"),
          (failure: unknown) => {
            assert.ok(failure instanceof WebhookError);
            assert.equal(failure.status, status);
            assert.match(
              describeWebhookProblem(failure.status, failure.problem?.code),
              new RegExp(expected),
            );
            return true;
          },
        );
      },
    );
  }

  for (const [pointer, expected] of [
    ["/targetUrl", "目标 URL 未通过校验"],
    ["/recipients", "有效邮箱地址"],
    ["/channel", "渠道与配置不匹配"],
    ["/smtp", "已配置并启用"],
    ["/secret", "签名密钥不符合渠道要求"],
    ["/host", "SMTP 主机未通过安全校验"],
    ["/password", "用户名与密码必须成对"],
    ["/username", "SMTP 用户名"],
    ["", "未知字段"],
  ] as const) {
    await withFetch(
      () => problem(422, "VALIDATION_FAILED", [{ pointer, code: "invalid" }]),
      async () => {
        await assert.rejects(
          service.updateSubscription(ORG_SCOPE, "wh-1", '"m1"', {
            name: "x",
          }),
          (failure: unknown) => {
            assert.ok(failure instanceof WebhookError);
            assert.match(
              describeWebhookProblem(
                failure.status,
                failure.problem?.code,
                failure.problem?.errors?.[0]?.pointer,
              ),
              new RegExp(expected),
            );
            return true;
          },
        );
      },
    );
  }

  await withFetch(
    () =>
      problem(422, "VALIDATION_FAILED", [
        { pointer: "/targetUrl", code: "invalid" },
        { pointer: "/recipients", code: "invalid" },
        { pointer: "/secret", code: "invalid" },
      ]),
    async () => {
      let failure: unknown = null;
      try {
        await service.createSubscription(
          ORG_SCOPE,
          { name: "x", channel: "webhook", enabled: true },
          "key",
        );
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof WebhookError);
      const fields = subscriptionFieldErrorsFromProblem(failure.problem);
      assert.match(fields.targetUrl ?? "", /目标 URL/);
      assert.match(fields.recipients ?? "", /邮箱/);
      assert.match(fields.secret ?? "", /签名密钥/);
    },
  );

  await withFetch(
    () =>
      problem(422, "VALIDATION_FAILED", [
        { pointer: "/host", code: "invalid" },
        { pointer: "/password", code: "invalid" },
        { pointer: "/username", code: "invalid" },
      ]),
    async () => {
      let failure: unknown = null;
      try {
        await service.updateSmtpSettings("org-1", {
          host: "bad host",
          port: 587,
          fromAddress: "n@example.com",
          security: "starttls",
          enabled: true,
        });
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof WebhookError);
      const fields = smtpFieldErrorsFromProblem(failure.problem);
      assert.match(fields.host ?? "", /SMTP 主机/);
      assert.match(fields.password ?? "", /成对/);
      assert.match(fields.username ?? "", /用户名/);
    },
  );
});

test("P3-T068 fixture: organization and project scope filters never mix subscriptions or deliveries", async () => {
  const org = new FixtureWebhookService({ scope: ORG_SCOPE });
  const project = new FixtureWebhookService({ scope: FIXTURE_PROJECT_SCOPE });

  const orgSubscriptions = await org.listSubscriptions(ORG_SCOPE);
  assert.ok(orgSubscriptions.items.length >= 2);
  assert.ok(
    orgSubscriptions.items.every(
      (subscription) => subscription.projectId === null,
    ),
    "organization fixture lists only organization-scoped subscriptions",
  );
  const orgDeliveries = await org.listDeliveries(ORG_SCOPE);
  assert.ok(
    orgDeliveries.items.every((delivery) => delivery.projectId === null),
    "organization deliveries never include project events",
  );

  const projectSubscriptions = await project.listSubscriptions(
    FIXTURE_PROJECT_SCOPE,
  );
  assert.ok(projectSubscriptions.items.length >= 2);
  assert.ok(
    projectSubscriptions.items.every(
      (subscription) => subscription.projectId === "project-airplm",
    ),
    "project fixture lists only its own subscriptions",
  );
  const projectDeliveries = await project.listDeliveries(
    FIXTURE_PROJECT_SCOPE,
    {
      channel: "feishu",
    },
  );
  assert.ok(
    projectDeliveries.items.every(
      (delivery) => delivery.projectId === "project-airplm",
    ),
  );

  const filtered = await org.listDeliveries(ORG_SCOPE, {
    state: "succeeded",
    channel: "webhook",
  });
  assert.ok(filtered.items.length >= 1);
  assert.ok(filtered.items.every((delivery) => delivery.state === "succeeded"));
  assert.ok(filtered.items.some((delivery) => delivery.isTest === false));
});

test("P3-T068 fixture: members receive 403 on every read and write", async () => {
  const service = new FixtureWebhookService({
    scope: ORG_SCOPE,
    readOnly: true,
  });
  for (const action of [
    () => service.listSubscriptions(ORG_SCOPE),
    () => service.getSubscription(ORG_SCOPE, "wh-org-release"),
    () =>
      service.createSubscription(
        ORG_SCOPE,
        {
          name: "x",
          channel: "webhook",
          targetUrl: "https://hooks.example.com/x",
          secret: "s",
          enabled: true,
        },
        "key",
      ),
    () => service.listDeliveries(ORG_SCOPE),
    () => service.getSmtpSettings("org-1"),
    () => service.testSubscription(ORG_SCOPE, "wh-org-release"),
  ]) {
    await assert.rejects(action, (failure: unknown) => {
      assert.ok(failure instanceof WebhookError);
      assert.equal(failure.status, 403);
      return true;
    });
  }
});

test("P3-T068 fixture: archived projects keep reads but freeze every write with 409", async () => {
  const service = new FixtureWebhookService({
    scope: FIXTURE_PROJECT_SCOPE,
    archived: true,
    subscriptions: [sampleSubscription({ projectId: "project-airplm" })],
    deliveries: [sampleDelivery({ projectId: "project-airplm" })],
  });
  const list = await service.listSubscriptions(FIXTURE_PROJECT_SCOPE);
  assert.equal(list.items.length, 1);
  assert.equal(
    (await service.listDeliveries(FIXTURE_PROJECT_SCOPE)).items.length,
    1,
  );
  for (const action of [
    () =>
      service.createSubscription(
        PROJECT_SCOPE,
        {
          name: "x",
          channel: "webhook",
          targetUrl: "https://hooks.example.com/x",
          secret: "s",
          enabled: true,
        },
        "key",
      ),
    async () => {
      const tagged = await service.getSubscription(
        FIXTURE_PROJECT_SCOPE,
        "wh-1",
      );
      return service.updateSubscription(
        FIXTURE_PROJECT_SCOPE,
        "wh-1",
        tagged.etag,
        {
          enabled: false,
        },
      );
    },
    () => service.testSubscription(FIXTURE_PROJECT_SCOPE, "wh-1"),
    () => service.deleteSubscription(FIXTURE_PROJECT_SCOPE, "wh-1"),
  ]) {
    await assert.rejects(action, (failure: unknown) => {
      assert.ok(failure instanceof WebhookError);
      assert.equal(failure.status, 409);
      assert.equal(failure.problem?.code, "ARCHIVED");
      return true;
    });
  }
});

test("P3-T068 fixture: plaintext secret appears once, replay is idempotent, rotation replaces the prefix", async () => {
  const service = new FixtureWebhookService({ scope: ORG_SCOPE });
  const body = {
    name: "新订阅",
    channel: "webhook" as const,
    targetUrl: "https://hooks.example.com/new",
    eventFilters: { business: ["revision.approved" as const], raw: false },
    secret: "whsec_one_time",
    enabled: true,
  };
  const created = await service.createSubscription(ORG_SCOPE, body, "idem-1");
  assert.equal(created.secret, "whsec_one_time");
  assert.ok(created.subscription.subscriptionId);
  assert.equal(created.subscription.hasSecret, true);
  assert.ok(created.subscription.secretPrefix);
  assert.equal("secret" in created.subscription, false);
  assert.equal("secret" in created, true);

  const read = await service.getSubscription(
    ORG_SCOPE,
    created.subscription.subscriptionId,
  );
  assert.equal("secret" in read.subscription, false);
  assert.equal(read.subscription.hasSecret, true);
  assert.equal(
    read.subscription.secretPrefix,
    created.subscription.secretPrefix,
  );
  const listed = await service.listSubscriptions(ORG_SCOPE);
  const listedRow = listed.items.find(
    (item) => item.subscriptionId === created.subscription.subscriptionId,
  );
  assert.ok(listedRow);
  assert.equal("secret" in listedRow!, false);

  const replay = await service.createSubscription(ORG_SCOPE, body, "idem-1");
  assert.equal(
    replay.subscription.subscriptionId,
    created.subscription.subscriptionId,
  );
  assert.equal(replay.secret, "whsec_one_time");

  await assert.rejects(
    service.createSubscription(
      ORG_SCOPE,
      { ...body, name: "另一个订阅" },
      "idem-1",
    ),
    (failure: unknown) => {
      assert.ok(failure instanceof WebhookError);
      assert.equal(failure.status, 409);
      assert.equal(failure.problem?.code, "IDEMPOTENCY_KEY_REUSED");
      return true;
    },
  );

  const rotated = await service.rotateSecret(
    ORG_SCOPE,
    created.subscription.subscriptionId,
  );
  assert.notEqual(rotated.secret, "whsec_one_time");
  const afterRotate = await service.getSubscription(
    ORG_SCOPE,
    created.subscription.subscriptionId,
  );
  assert.equal(afterRotate.subscription.secretPrefix, rotated.secretPrefix);
  assert.equal(afterRotate.subscription.hasSecret, true);

  await assert.rejects(
    service.rotateSecret(ORG_SCOPE, "wh-org-email"),
    (failure: unknown) => {
      assert.ok(failure instanceof WebhookError);
      assert.equal(failure.status, 422);
      assert.equal(failure.problem?.errors?.[0]?.pointer, "/channel");
      return true;
    },
  );
});

test("P3-T068 fixture: SMTP password is masked and credential clearing is all-or-nothing", async () => {
  const service = new FixtureWebhookService({ scope: ORG_SCOPE });
  const initial = await service.getSmtpSettings("org-1");
  assert.equal(initial.settings.hasPassword, true);
  assert.equal("password" in initial.settings, false);
  assert.equal(
    JSON.stringify(initial.settings).includes("fixture-smtp-password"),
    false,
  );

  const saved = await service.updateSmtpSettings("org-1", {
    host: "smtp.example.com",
    port: 465,
    username: "mailer@example.com",
    password: "new-password",
    fromAddress: "notifications@example.com",
    fromName: "通知",
    security: "tls",
    enabled: true,
  });
  assert.equal(saved.settings.hasPassword, true);
  assert.equal("password" in saved.settings, false);
  assert.equal(saved.settings.port, 465);

  const cleared = await service.updateSmtpSettings("org-1", {
    host: "smtp.example.com",
    port: 465,
    username: null,
    password: null,
    fromAddress: "notifications@example.com",
    security: "tls",
    enabled: true,
  });
  assert.equal(cleared.settings.hasPassword, false);
  assert.equal(cleared.settings.username, null);

  await assert.rejects(
    service.updateSmtpSettings("org-1", {
      host: "smtp.example.com",
      port: 465,
      username: "mailer@example.com",
      password: null,
      fromAddress: "notifications@example.com",
      security: "tls",
      enabled: true,
    }),
    (failure: unknown) => {
      assert.ok(failure instanceof WebhookError);
      assert.equal(failure.status, 422);
      assert.equal(failure.problem?.errors?.[0]?.pointer, "/password");
      return true;
    },
  );
});

test("P3-T068 fixture: smtp subscription without enabled SMTP is rejected at /smtp", async () => {
  const service = new FixtureWebhookService({
    scope: ORG_SCOPE,
    subscriptions: [],
    deliveries: [],
    smtp: sampleSmtp({ host: "", enabled: false, hasPassword: false }),
  });
  await assert.rejects(
    service.createSubscription(
      ORG_SCOPE,
      {
        name: "邮件提醒",
        channel: "smtp",
        recipients: ["docs@example.com"],
        eventFilters: { business: ["document.expired"], raw: false },
        enabled: true,
      },
      "smtp-key",
    ),
    (failure: unknown) => {
      assert.ok(failure instanceof WebhookError);
      assert.equal(failure.status, 422);
      assert.equal(failure.problem?.errors?.[0]?.pointer, "/smtp");
      return true;
    },
  );
});

test("P3-T068 pure functions: channel capabilities, draft validation and update bodies", () => {
  assert.deepEqual(channelCapabilities("webhook"), {
    requiresTargetUrl: true,
    requiresRecipients: false,
    secretRequirement: "required",
    canRotateSecret: true,
  });
  assert.equal(channelCapabilities("feishu").secretRequirement, "optional");
  assert.equal(channelCapabilities("slack").canRotateSecret, false);
  assert.equal(channelCapabilities("smtp").requiresRecipients, true);
  assert.equal(channelCapabilities("smtp").secretRequirement, "forbidden");

  assert.match(
    webhookTargetUrlError("http://localhost:8080/x") ?? "",
    /环回|私网/,
  );
  assert.match(webhookTargetUrlError("http://10.0.0.2/x") ?? "", /环回|私网/);
  assert.match(
    webhookTargetUrlError("http://user:pw@example.com/x") ?? "",
    /用户名|密码/,
  );
  assert.match(
    webhookTargetUrlError("https://example.com/x#frag") ?? "",
    /片段/,
  );
  assert.equal(
    webhookTargetUrlError(
      "https://open.feishu.cn/open-apis/bot/v2/hook/token?sign=abc",
    ),
    null,
  );

  const draft = emptySubscriptionDraft();
  const missing = subscriptionDraftErrors(draft, "create");
  assert.ok(missing.name);
  assert.ok(missing.targetUrl);
  assert.ok(missing.secret);

  const slackDraft: SubscriptionDraft = {
    ...draft,
    name: "Slack",
    channel: "slack",
    targetUrl: "https://hooks.slack.com/services/T/B/X",
    secret: "should-not-be-here",
  };
  const slackErrors = subscriptionDraftErrors(slackDraft, "create");
  assert.equal(slackErrors.secret, "该渠道不接受签名密钥。");
  const slackBody = createSubscriptionBody(slackDraft);
  assert.equal(slackBody.secret, undefined);
  assert.equal(slackBody.targetUrl, "https://hooks.slack.com/services/T/B/X");

  const smtpDraft: SubscriptionDraft = {
    ...emptySubscriptionDraft(),
    name: "邮件",
    channel: "smtp",
    targetUrl: "https://ignored.example.com/x",
    recipients: "docs@example.com\nnot-an-email",
  };
  assert.ok(subscriptionDraftErrors(smtpDraft, "create").recipients);
  smtpDraft.recipients = "docs@example.com\nowners@example.com";
  const smtpBody = createSubscriptionBody(smtpDraft);
  assert.equal(smtpBody.targetUrl, undefined);
  assert.deepEqual(smtpBody.recipients, [
    "docs@example.com",
    "owners@example.com",
  ]);
  assert.equal(smtpBody.secret, undefined);

  const basis = sampleSubscription();
  const unchanged = subscriptionDraftFrom(basis);
  assert.deepEqual(updateSubscriptionBody(unchanged, basis), {});
  const changed: SubscriptionDraft = {
    ...unchanged,
    name: "改名",
    enabled: false,
    targetUrl: "https://hooks.example.com/new",
    rawEvents: true,
    secret: "must-not-leak",
  };
  const body = updateSubscriptionBody(changed, basis);
  assert.equal("channel" in body, false);
  assert.equal("secret" in body, false);
  assert.equal(body.name, "改名");
  assert.equal(body.enabled, false);
  assert.equal(body.targetUrl, "https://hooks.example.com/new");
  assert.equal(body.eventFilters?.raw, true);

  assert.equal(
    describeEventFilters({
      business: [...BUSINESS_EVENT_KINDS],
      raw: true,
    }),
    `全部业务事件（8） + 原始变更`,
  );
  assert.equal(
    describeEventFilters({ business: [], raw: false }),
    "未选择事件",
  );
});

test("P3-T068 pure functions: SMTP draft semantics and delivery merge/channel join", () => {
  const settings = sampleSmtp();
  const draft = smtpDraftFrom(settings);
  assert.equal(draft.password, "");
  assert.equal(draft.passwordMode, "keep");
  assert.equal(draft.username, "mailer@example.com");

  const keep = updateSmtpBody({
    ...draft,
    port: "465",
    security: "tls",
  });
  assert.equal("password" in keep, false);
  assert.equal(keep.port, 465);
  assert.equal(keep.security, "tls");
  assert.equal(keep.username, "mailer@example.com");

  const set = updateSmtpBody({ ...draft, passwordMode: "set", password: "p" });
  assert.equal(set.password, "p");
  const clear = updateSmtpBody({ ...draft, passwordMode: "clear" });
  assert.equal(clear.password, null);
  assert.equal(clear.username, null);

  assert.ok(
    smtpDraftErrors({ ...draft, passwordMode: "set", password: "" }, settings)
      .password,
  );
  assert.ok(
    smtpDraftErrors({ ...draft, username: "", passwordMode: "keep" }, settings)
      .username,
  );
  assert.ok(
    smtpDraftErrors({ ...draft, passwordMode: "clear" }, settings).username,
  );

  const smtpError = smtpFieldErrorsFromProblem({
    type: "urn:docfabric:problem:validation-failed",
    title: "Invalid",
    status: 422,
    code: "VALIDATION_FAILED",
    traceId: "t",
    errors: [{ pointer: "/password", code: "invalid" }],
  });
  assert.match(smtpError.password ?? "", /成对/);

  const subscriptions = [
    sampleSubscription(),
    sampleSubscription({
      subscriptionId: "wh-2",
      channel: "feishu",
      targetUrl: "https://open.feishu.cn/x",
      projectId: "prj-1",
    }),
    sampleSubscription({ subscriptionId: "wh-3", channel: "smtp" }),
  ];
  assert.equal(deliveryChannel(sampleDelivery(), subscriptions), "webhook");
  assert.equal(
    deliveryChannel(sampleDelivery({ subscriptionId: "wh-2" }), subscriptions),
    "feishu",
  );
  assert.equal(
    deliveryChannel(
      sampleDelivery({ subscriptionId: "missing" }),
      subscriptions,
    ),
    null,
  );

  const first = sampleDelivery();
  const second = sampleDelivery({
    deliveryId: "whd-2",
    createdAt: "2026-12-04T08:00:00Z",
  });
  assert.deepEqual(
    mergeLatestDelivery([first], second).map((item) => item.deliveryId),
    ["whd-2", "whd-1"],
  );
  const replacement = sampleDelivery({ state: "dead", attempts: 8 });
  assert.deepEqual(
    mergeLatestDelivery([first, second], replacement).map(
      (item) => item.deliveryId,
    ),
    ["whd-1", "whd-2"],
  );
  assert.equal(
    mergeLatestDelivery([first, second], replacement)[0].state,
    "dead",
  );
});

test("P3-T068 view: page structure uses shared patterns and never stores secrets in Web Storage", () => {
  const view = readAdminSrc(
    "components/notifications/OrganizationNotificationsView.tsx",
  );
  const service = readAdminSrc("services/webhookService.ts");

  for (const primitive of [
    "ListPage",
    "Section",
    "DataTable",
    "AsyncState",
    "ConfirmAction",
    "OverlayFocusRestorer",
    "CopyableId",
    "FilterToolbar",
    "FormField",
    "FormActions",
    "StatusBadge",
  ]) {
    assert.ok(
      view.includes(primitive),
      `view must reuse the ${primitive} pattern primitive`,
    );
  }

  assert.match(view, /data-testid="webhook-onetime-secret"/);
  assert.match(view, /setOneTimeSecret\(null\)/);
  assert.match(view, /我已保存/);
  assert.match(view, /setOneTimeSecret/);
  assert.doesNotMatch(
    `${view}\n${service}`,
    /\b(?:localStorage|sessionStorage|indexedDB)\b/,
    "signing secrets must never be persisted to Web Storage",
  );
  assert.doesNotMatch(
    view,
    /<(?:input|button|select|table)[\s>]/,
    "the view must use @docfabric/ui controls, not native input/button/select/table",
  );
  assert.doesNotMatch(view, /\btransition-all\b/);
  assert.doesNotMatch(view, /console-panel|console-page-title/);

  // 412 keeps the draft: the editor failure path only flips the conflict
  // banner and never rewrites the form; only explicit reload installs latest.
  const handlerStart = view.indexOf("function handleEditorFailure");
  const handlerEnd = view.indexOf("async function readLatest", handlerStart);
  assert.ok(handlerStart > -1 && handlerEnd > handlerStart);
  const handler = view.slice(handlerStart, handlerEnd);
  assert.match(handler, /failure\.status === 412/);
  assert.match(handler, /setConflict\(true\)/);
  assert.doesNotMatch(handler, /setDraft\(/);
  assert.match(view, /重新载入最新版本/);
  assert.match(view, /当前表单输入完整保留/);

  // 428/409/422 are surfaced with explicit copy and field focus.
  assert.match(view, /describeWebhookProblem/);
  assert.match(view, /subscriptionFieldErrorsFromProblem/);
  assert.match(view, /focusFirstError/);
  assert.match(service, /清除密码时必须同时清空用户名/);

  // Enable/disable must read the current ETag before PATCH.
  const toggleStart = view.indexOf("async function toggleEnabled");
  const toggleEnd = view.indexOf(
    "function describeWebhookFailure",
    toggleStart,
  );
  assert.ok(toggleStart > -1 && toggleEnd > toggleStart);
  const toggle = view.slice(toggleStart, toggleEnd);
  assert.match(toggle, /getSubscription/);
  assert.match(toggle, /tagged\.etag/);
  assert.match(toggle, /updateSubscription/);

  // One-shot test polling is bounded, visibility-aware, and cancelled by
  // filters/unmount (adaptivePoll owns timers and backoff).
  assert.match(view, /maxAttempts: 15/);
  assert.match(view, /startAdaptivePoll/);
  assert.match(view, /pollSeq\.current/);
  assert.match(view, /pollControllerRef\.current\?\.abort/);
  assert.doesNotMatch(view, /pollTimer\.current/);

  // The project view references the Organization SMTP setting read-only and
  // does not request it.
  assert.match(view, /使用组织级 SMTP 配置/);
  assert.match(view, /本页不读取组织 SMTP/);
});

test("P3-T068 service: scope paths are literal, strong ETag is enforced and SMTP PUT has no If-Match", () => {
  const source = readAdminSrc("services/webhookService.ts");
  for (const literal of [
    "/organizations/{organizationId}/webhook-subscriptions",
    "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
    "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/secret-rotations",
    "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/tests",
    "/organizations/{organizationId}/webhook-deliveries",
    "/organizations/{organizationId}/notification-smtp-settings",
    "/projects/{projectId}/webhook-subscriptions",
    "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
    "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/secret-rotations",
    "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/tests",
    "/projects/{projectId}/webhook-deliveries",
  ]) {
    assert.ok(source.includes(literal), `service must call ${literal}`);
  }
  assert.match(source, /"Idempotency-Key": idempotencyKey/);
  assert.match(source, /"If-Match": etag/);
  assert.match(source, /response\.headers\.get\("ETag"\)/);
  assert.ok(
    source.includes('/^"[^"]*"$/'),
    "strong ETag regex must be enforced",
  );

  const smtpStart = source.indexOf("async updateSmtpSettings(");
  const smtpEnd = source.indexOf("/* ----", smtpStart);
  assert.ok(smtpStart > -1 && smtpEnd > smtpStart);
  const smtpSlice = source.slice(smtpStart, smtpEnd);
  assert.doesNotMatch(smtpSlice, /"If-Match"\s*:/);
  assert.match(smtpSlice, /this\.client\.PUT/);
});

test("P3-T068 navigation: both nav entries, App branch, project lazy branch, title and inventory are wired", () => {
  const orgItem = ORG_NAV_ITEMS.find((item) => item.id === "notifications");
  assert.deepEqual(orgItem, {
    id: "notifications",
    label: "通知与 Webhooks",
    icon: "notifications",
    section: "settings",
    path: "notifications",
  });
  const projectItem = PROJECT_NAV_ITEMS.find(
    (item) => item.id === "notifications",
  );
  assert.deepEqual(projectItem, {
    id: "notifications",
    label: "通知",
    icon: "notifications",
    section: "management",
    path: "notifications",
  });

  const app = readAdminSrc("AppRoot.tsx");
  assert.match(app, /OrganizationNotificationsView/);
  assert.match(app, /activeOrgNav === "notifications"/);

  const slot = readAdminSrc("components/shell/WorkspaceSlot.tsx");
  assert.match(slot, /ProjectNotificationsView/);
  assert.match(slot, /activeRoute === "notifications"/);
  assert.match(slot, /currentProject\.role === "administrator"/);
  assert.match(slot, /organizationAdministrator/);

  const shell = readAdminSrc("components/shell/ProjectAppShell.tsx");
  assert.match(shell, /activeRoute === "notifications"/);
  assert.match(shell, /"通知"/);

  const inventory = JSON.parse(
    fs.readFileSync(
      path.join(repoRoot, "docs/design/admin-ui-migration-inventory.json"),
      "utf8",
    ),
  );
  const entry = (
    inventory.files as {
      path: string;
      status?: string;
      evidence?: string;
      baseline_sha256?: string | null;
    }[]
  ).find(
    (item) =>
      item.path ===
      "apps/admin-web/src/components/notifications/OrganizationNotificationsView.tsx",
  );
  assert.ok(
    entry,
    "new notifications view must be registered in the inventory",
  );
  assert.equal(entry!.status, "Done");
  assert.equal(entry!.evidence, "docs/issues/evidence/P3-T068.md");
  const actualHash = createHash("sha256")
    .update(
      fs.readFileSync(
        path.join(
          adminSrcRoot,
          "components/notifications/OrganizationNotificationsView.tsx",
        ),
        "utf8",
      ),
    )
    .digest("hex");
  assert.equal(entry!.baseline_sha256, actualHash);
});

test("P3-T068 service exposes the same interface shape for Http and Fixture", () => {
  const http: WebhookService = new HttpWebhookService(
    "http://console.test/api/v1",
  );
  const fixture: WebhookService = new FixtureWebhookService({
    scope: ORG_SCOPE,
  });
  for (const method of [
    "listSubscriptions",
    "getSubscription",
    "createSubscription",
    "updateSubscription",
    "deleteSubscription",
    "rotateSecret",
    "testSubscription",
    "listDeliveries",
    "getSmtpSettings",
    "updateSmtpSettings",
  ] as const) {
    assert.equal(typeof http[method], "function");
    assert.equal(typeof fixture[method], "function");
  }
  assert.equal(http.demo, false);
  assert.equal(fixture.demo, true);
});
