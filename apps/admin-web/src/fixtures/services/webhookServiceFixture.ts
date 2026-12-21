// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import { randomId } from "../../utils/randomId.ts";
import type {
  WebhookService,
  WebhookScope,
  WebhookDelivery,
  WebhookSubscription,
  WebhookProblem,
  NotificationSmtpSettings,
  WebhookSubscriptionPageOptions,
  WebhookSubscriptionList,
  TaggedSubscription,
  WebhookSubscriptionCreateRequest,
  CreatedSubscription,
  WebhookSubscriptionUpdateRequest,
  WebhookEventFilters,
  RotatedWebhookSecret,
  WebhookTestDelivery,
  WebhookDeliveryFilter,
  WebhookDeliveryList,
  WebhookDeliveryReplayResult,
  OpsBulkItemResult,
  OpsBulkResult,
  TaggedSmtpSettings,
  NotificationSmtpSettingsUpdateRequest,
} from "../../services/webhookService.ts";
import { WebhookError } from "../../services/webhookService.ts";
import {
  webhookTargetUrlError,
  EMAIL_PATTERN,
  channelCapabilities,
  trimWebhookUrl,
} from "../../services/webhookService.ts";

const FIXTURE_ORG_ID = "org-1";

const FIXTURE_PROJECT_ID = "project-airplm";

export class FixtureWebhookService implements WebhookService {
  readonly demo = true;
  private readonly scope: WebhookScope;
  private readonly readOnly: boolean;
  private readonly archived: boolean;
  private readonly rows: Map<string, FixtureSubscriptionRow>;
  private readonly deliveries: WebhookDelivery[];
  private readonly idempotency: Map<string, FixtureIdempotencyEntry>;
  private readonly replayIdempotency = new Map<
    string,
    {
      fingerprint: string;
      response: WebhookDeliveryReplayResult | OpsBulkResult;
    }
  >();
  private smtpRow: FixtureSmtpRow;
  private readonly testDelayMs: number;
  private sequence = 1;

  constructor(options: FixtureWebhookServiceOptions) {
    this.scope = options.scope;
    this.readOnly = options.readOnly ?? false;
    this.archived = options.archived ?? false;
    this.testDelayMs = options.testDelayMs ?? 0;
    this.rows = new Map();
    for (const subscription of options.subscriptions ??
      FIXTURE_WEBHOOK_SUBSCRIPTIONS) {
      if (!this.inScope(subscription)) continue;
      this.rows.set(subscription.subscriptionId, {
        subscription: structuredClone(subscription),
        secret: subscription.hasSecret
          ? `whsec_fixture_${subscription.subscriptionId}`
          : null,
        version: 1,
      });
    }
    this.deliveries = (options.deliveries ?? FIXTURE_WEBHOOK_DELIVERIES)
      .filter((delivery) => this.deliveryInScope(delivery))
      .map((delivery) => structuredClone(delivery));
    this.idempotency = options.idempotency ?? new Map();
    const smtp = options.smtp ?? FIXTURE_SMTP_SETTINGS;
    this.smtpRow = {
      settings: structuredClone(smtp),
      password:
        smtp.hasPassword && smtp.organizationId === this.scope.organizationId
          ? "fixture-smtp-password"
          : null,
      version: 1,
    };
  }

  private inScope(subscription: WebhookSubscription): boolean {
    if (subscription.organizationId !== this.scope.organizationId) return false;
    return this.scope.kind === "organization"
      ? subscription.projectId === null
      : subscription.projectId === this.scope.projectId;
  }

  private deliveryInScope(delivery: WebhookDelivery): boolean {
    if (delivery.organizationId !== this.scope.organizationId) return false;
    return this.scope.kind === "organization"
      ? delivery.projectId === null
      : delivery.projectId === this.scope.projectId;
  }

  private fail(status: number, problem?: WebhookProblem): never {
    throw new WebhookError(status, problem);
  }

  private problem(status: number, code: string): WebhookProblem {
    return {
      type: `urn:docfabric:problem:${code.toLowerCase()}`,
      title: "Request failed",
      status,
      code,
      traceId: "fixture-webhook",
    };
  }

  private invalid(pointer: string): never {
    this.fail(422, {
      ...this.problem(422, "VALIDATION_FAILED"),
      errors: [{ pointer, code: "invalid" }],
    });
  }

  private requireManage() {
    if (this.readOnly) this.fail(403, this.problem(403, "FORBIDDEN"));
  }

  private requireWritable() {
    this.requireManage();
    if (this.archived) this.fail(409, this.problem(409, "ARCHIVED"));
  }

  private requireSmtpScope(organizationId: string) {
    this.requireManage();
    if (this.scope.kind !== "organization")
      this.fail(404, this.problem(404, "NOT_FOUND"));
    if (organizationId !== this.scope.organizationId)
      this.fail(404, this.problem(404, "NOT_FOUND"));
  }

  private subscriptionEtag(row: FixtureSubscriptionRow): string {
    return `"wh-sub-${row.subscription.subscriptionId}-${row.version}"`;
  }

  private smtpEtag(): string {
    return `"wh-smtp-${this.smtpRow.version}"`;
  }

  private view(row: FixtureSubscriptionRow): WebhookSubscription {
    const secretPrefix = row.secret === null ? null : row.secret.slice(0, 10);
    return {
      ...structuredClone(row.subscription),
      secretPrefix,
      hasSecret: row.secret !== null,
      metadataVersion: row.subscription.metadataVersion,
    };
  }

  private smtpView(): NotificationSmtpSettings {
    return {
      ...structuredClone(this.smtpRow.settings),
      hasPassword: this.smtpRow.password !== null,
      metadataVersion: this.smtpRow.settings.metadataVersion,
    };
  }

  private requireRow(subscriptionId: string): FixtureSubscriptionRow {
    const row = this.rows.get(subscriptionId);
    if (!row) this.fail(404, this.problem(404, "NOT_FOUND"));
    return row;
  }

  private assertTargetUrl(targetUrl: string) {
    if (webhookTargetUrlError(targetUrl)) this.invalid("/targetUrl");
  }

  private assertRecipients(recipients: string[] | null | undefined) {
    if (!recipients || recipients.length === 0) this.invalid("/recipients");
    if (recipients.length > 20) this.invalid("/recipients");
    if (recipients.some((recipient) => !EMAIL_PATTERN.test(recipient)))
      this.invalid("/recipients");
  }

  private assertSmtpConfigured() {
    if (!this.smtpRow.settings.enabled || !this.smtpRow.settings.host)
      this.invalid("/smtp");
  }

  async listSubscriptions(
    _scope: WebhookScope,
    options: WebhookSubscriptionPageOptions = {},
  ): Promise<WebhookSubscriptionList> {
    this.requireManage();
    const items = [...this.rows.values()]
      .map((row) => this.view(row))
      .sort((left, right) =>
        left.subscriptionId.localeCompare(right.subscriptionId),
      );
    const limit = Math.max(1, Math.min(options.limit ?? 100, 100));
    const start = options.cursor
      ? Math.max(0, Number(options.cursor.replace("fixture-", "")) || 0)
      : 0;
    const page = items.slice(start, start + limit);
    const next =
      start + limit < items.length ? `fixture-${start + limit}` : null;
    return { items: page, nextCursor: next };
  }

  async getSubscription(
    _scope: WebhookScope,
    subscriptionId: string,
  ): Promise<TaggedSubscription> {
    this.requireManage();
    const row = this.requireRow(subscriptionId);
    return { subscription: this.view(row), etag: this.subscriptionEtag(row) };
  }

  async createSubscription(
    _scope: WebhookScope,
    input: WebhookSubscriptionCreateRequest,
    idempotencyKey: string,
  ): Promise<CreatedSubscription> {
    this.requireWritable();
    if (!idempotencyKey) this.fail(400, this.problem(400, "MALFORMED_REQUEST"));
    const fingerprint = JSON.stringify(input);
    const existing = this.idempotency.get(idempotencyKey);
    if (existing) {
      if ("inProgress" in existing)
        this.fail(409, this.problem(409, "IDEMPOTENCY_IN_PROGRESS"));
      if (existing.fingerprint !== fingerprint)
        this.fail(409, this.problem(409, "IDEMPOTENCY_KEY_REUSED"));
      const row = this.requireRow(existing.subscriptionId);
      return {
        subscription: this.view(row),
        secret: row.secret,
        etag: this.subscriptionEtag(row),
      };
    }

    const capabilities = channelCapabilities(input.channel);
    if (!input.name.trim()) this.invalid("/name");
    if (capabilities.requiresTargetUrl && !input.targetUrl)
      this.invalid("/targetUrl");
    if (input.targetUrl) this.assertTargetUrl(input.targetUrl);
    if (capabilities.requiresRecipients)
      this.assertRecipients(input.recipients);
    if (!capabilities.requiresRecipients && input.recipients)
      this.invalid("/recipients");
    if (capabilities.secretRequirement === "required" && !input.secret)
      this.invalid("/secret");
    if (capabilities.secretRequirement === "forbidden" && input.secret)
      this.invalid("/secret");
    if (input.channel === "smtp") this.assertSmtpConfigured();

    const subscriptionId = `wh-fixture-${this.sequence++}`;
    const secret =
      capabilities.secretRequirement === "forbidden"
        ? null
        : input.secret?.trim() || null;
    if (capabilities.secretRequirement === "required" && !secret)
      this.invalid("/secret");
    const now = new Date().toISOString();
    const subscription: WebhookSubscription = {
      subscriptionId,
      organizationId: this.scope.organizationId,
      projectId: this.scope.kind === "project" ? this.scope.projectId : null,
      name: input.name.trim(),
      channel: input.channel,
      targetUrl: capabilities.requiresTargetUrl
        ? trimWebhookUrl(input.targetUrl ?? "")
        : null,
      recipients: capabilities.requiresRecipients
        ? [...(input.recipients ?? [])]
        : null,
      eventFilters: {
        business: [...(input.eventFilters?.business ?? [])],
        raw: Boolean(input.eventFilters?.raw),
      },
      enabled: input.enabled ?? true,
      secretPrefix: secret === null ? null : secret.slice(0, 10),
      hasSecret: secret !== null,
      metadataVersion: "v1",
      createdByUserId: "user-fixture-admin",
      createdAt: now,
      updatedAt: now,
    };
    const row: FixtureSubscriptionRow = { subscription, secret, version: 1 };
    this.rows.set(subscriptionId, row);
    this.idempotency.set(idempotencyKey, { fingerprint, subscriptionId });
    return {
      subscription: this.view(row),
      secret,
      etag: this.subscriptionEtag(row),
    };
  }

  async updateSubscription(
    _scope: WebhookScope,
    subscriptionId: string,
    etag: string,
    input: WebhookSubscriptionUpdateRequest,
  ): Promise<TaggedSubscription> {
    this.requireWritable();
    const row = this.requireRow(subscriptionId);
    if (!etag) this.fail(428, this.problem(428, "PRECONDITION_REQUIRED"));
    if (etag !== this.subscriptionEtag(row))
      this.fail(412, this.problem(412, "RESOURCE_CONFLICT"));
    const raw = input as WebhookSubscriptionUpdateRequest & {
      channel?: unknown;
      secret?: unknown;
    };
    if (raw.channel !== undefined) this.invalid("/channel");
    if (raw.secret !== undefined) this.invalid("/secret");
    if (Object.keys(input).length === 0) this.invalid("");

    const current = row.subscription;
    const capabilities = channelCapabilities(current.channel);
    if (input.targetUrl !== undefined) {
      if (!capabilities.requiresTargetUrl) this.invalid("/targetUrl");
      this.assertTargetUrl(input.targetUrl);
    }
    if (input.recipients !== undefined) {
      if (!capabilities.requiresRecipients) this.invalid("/recipients");
      this.assertRecipients(input.recipients);
    }
    if (input.name !== undefined && !input.name.trim()) this.invalid("/name");

    let changed = false;
    if (input.name !== undefined && input.name.trim() !== current.name) {
      current.name = input.name.trim();
      changed = true;
    }
    if (input.enabled !== undefined && input.enabled !== current.enabled) {
      current.enabled = input.enabled;
      changed = true;
    }
    if (input.eventFilters !== undefined) {
      const next: WebhookEventFilters = {
        business: [...input.eventFilters.business],
        raw: input.eventFilters.raw,
      };
      if (
        next.raw !== current.eventFilters.raw ||
        [...next.business].sort().join("|") !==
          [...current.eventFilters.business].sort().join("|")
      ) {
        current.eventFilters = next;
        changed = true;
      }
    }
    if (input.targetUrl !== undefined) {
      const nextUrl = trimWebhookUrl(input.targetUrl);
      if (nextUrl !== (current.targetUrl ?? "")) {
        current.targetUrl = nextUrl;
        changed = true;
      }
    }
    if (input.recipients !== undefined) {
      const nextRecipients = [...input.recipients];
      if (
        nextRecipients.length !== (current.recipients ?? []).length ||
        nextRecipients.some(
          (recipient, index) => recipient !== (current.recipients ?? [])[index],
        )
      ) {
        current.recipients = nextRecipients;
        changed = true;
      }
    }
    if (changed) {
      row.version += 1;
      current.metadataVersion = `v${row.version}`;
      current.updatedAt = new Date().toISOString();
    }
    return { subscription: this.view(row), etag: this.subscriptionEtag(row) };
  }

  async deleteSubscription(
    _scope: WebhookScope,
    subscriptionId: string,
  ): Promise<void> {
    this.requireWritable();
    if (!this.rows.delete(subscriptionId))
      this.fail(404, this.problem(404, "NOT_FOUND"));
    for (let index = this.deliveries.length - 1; index >= 0; index -= 1) {
      if (this.deliveries[index]?.subscriptionId === subscriptionId)
        this.deliveries.splice(index, 1);
    }
  }

  async rotateSecret(
    _scope: WebhookScope,
    subscriptionId: string,
  ): Promise<RotatedWebhookSecret> {
    this.requireWritable();
    const row = this.requireRow(subscriptionId);
    if (!channelCapabilities(row.subscription.channel).canRotateSecret)
      this.invalid("/channel");
    const secret = `whsec_fixture_${randomId().slice(0, 12)}`;
    row.secret = secret;
    row.version += 1;
    row.subscription.metadataVersion = `v${row.version}`;
    row.subscription.updatedAt = new Date().toISOString();
    return {
      subscriptionId,
      secret,
      secretPrefix: secret.slice(0, 10),
      metadataVersion: row.subscription.metadataVersion,
      etag: this.subscriptionEtag(row),
    };
  }

  async testSubscription(
    _scope: WebhookScope,
    subscriptionId: string,
  ): Promise<WebhookTestDelivery> {
    this.requireWritable();
    const row = this.requireRow(subscriptionId);
    if (row.subscription.channel === "smtp") this.assertSmtpConfigured();
    const now = new Date().toISOString();
    const deliveryId = `whd-fixture-test-${this.sequence++}`;
    const delivery: WebhookDelivery = {
      deliveryId,
      subscriptionId,
      organizationId: this.scope.organizationId,
      projectId: row.subscription.projectId,
      eventType: "notification.event.v1",
      eventKind: "subscription.test",
      state: "pending",
      attempts: 0,
      maxAttempts: 1,
      availableAt: now,
      lastAttemptAt: null,
      completedAt: null,
      responseStatus: null,
      errorCode: null,
      errorMessage: null,
      durationMs: null,
      isTest: true,
      createdAt: now,
    };
    this.deliveries.unshift(delivery);
    if (this.testDelayMs > 0) {
      setTimeout(() => {
        delivery.state = "succeeded";
        delivery.attempts = 1;
        delivery.lastAttemptAt = new Date().toISOString();
        delivery.completedAt = delivery.lastAttemptAt;
        delivery.responseStatus = 200;
        delivery.durationMs = 40;
      }, this.testDelayMs);
    }
    return { deliveryId, state: "pending" };
  }

  async listDeliveries(
    _scope: WebhookScope,
    filter: WebhookDeliveryFilter = {},
  ): Promise<WebhookDeliveryList> {
    this.requireManage();
    let items = [...this.deliveries].sort((left, right) => {
      const byDate = right.createdAt.localeCompare(left.createdAt);
      return byDate !== 0
        ? byDate
        : right.deliveryId.localeCompare(left.deliveryId);
    });
    if (filter.state)
      items = items.filter((item) => item.state === filter.state);
    if (filter.subscriptionId)
      items = items.filter(
        (item) => item.subscriptionId === filter.subscriptionId,
      );
    if (filter.channel)
      items = items.filter((item) => {
        const row = this.rows.get(item.subscriptionId);
        return row?.subscription.channel === filter.channel;
      });
    const limit = Math.max(1, Math.min(filter.limit ?? 20, 100));
    const start = filter.cursor
      ? Math.max(0, Number(filter.cursor.replace("fixture-", "")) || 0)
      : 0;
    const page = items.slice(start, start + limit);
    const next =
      start + limit < items.length ? `fixture-${start + limit}` : null;
    return { items: page, nextCursor: next };
  }

  private replayDeliveryOne(deliveryId: string): WebhookDeliveryReplayResult {
    const delivery = this.deliveries.find(
      (item) => item.deliveryId === deliveryId,
    );
    if (!delivery) this.fail(404, this.problem(404, "NOT_FOUND"));
    const subRow = this.rows.get(delivery.subscriptionId);
    if (!subRow) this.fail(404, this.problem(404, "NOT_FOUND"));
    if (!subRow.subscription.enabled) {
      this.fail(409, this.problem(409, "SUBSCRIPTION_DISABLED"));
    }
    if (delivery.state !== "dead" || delivery.isTest) {
      this.fail(409, this.problem(409, "WEBHOOK_DELIVERY_NOT_REPLAYABLE"));
    }
    if (subRow.subscription.channel === "smtp") {
      this.assertSmtpConfigured();
    }
    const now = new Date().toISOString();
    delivery.state = "pending";
    delivery.attempts = 0;
    delivery.availableAt = now;
    delivery.completedAt = null;
    delivery.errorCode = null;
    delivery.errorMessage = null;
    delivery.responseStatus = null;
    delivery.durationMs = null;
    delivery.replayCount = (delivery.replayCount ?? 0) + 1;
    delivery.lastReplayedAt = now;
    return {
      deliveryId: delivery.deliveryId,
      state: delivery.state,
      replayCount: delivery.replayCount,
      lastReplayedAt: delivery.lastReplayedAt,
    };
  }

  async replayDelivery(
    _scope: WebhookScope,
    deliveryId: string,
    idempotencyKey: string,
  ): Promise<WebhookDeliveryReplayResult> {
    this.requireWritable();
    if (!idempotencyKey) this.fail(400, this.problem(400, "MALFORMED_REQUEST"));
    const key = `replay:${deliveryId}:${idempotencyKey}`;
    const existing = this.replayIdempotency.get(key);
    if (existing) {
      if (existing.fingerprint !== deliveryId) {
        this.fail(409, this.problem(409, "IDEMPOTENCY_KEY_REUSED"));
      }
      return structuredClone(existing.response as WebhookDeliveryReplayResult);
    }
    const result = this.replayDeliveryOne(deliveryId);
    this.replayIdempotency.set(key, {
      fingerprint: deliveryId,
      response: result,
    });
    return structuredClone(result);
  }

  async bulkReplayDeliveries(
    _scope: WebhookScope,
    deliveryIds: readonly string[],
    idempotencyKey: string,
  ): Promise<OpsBulkResult> {
    this.requireWritable();
    if (!idempotencyKey) this.fail(400, this.problem(400, "MALFORMED_REQUEST"));
    if (
      deliveryIds.length === 0 ||
      deliveryIds.length > 50 ||
      new Set(deliveryIds).size !== deliveryIds.length
    ) {
      this.invalid("/deliveryIds");
    }
    const key = `bulk:${idempotencyKey}`;
    const fingerprint = JSON.stringify(deliveryIds);
    const existing = this.replayIdempotency.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        this.fail(409, this.problem(409, "IDEMPOTENCY_KEY_REUSED"));
      }
      return structuredClone(existing.response as OpsBulkResult);
    }
    const items: OpsBulkItemResult[] = [];
    let succeeded = 0;
    let failed = 0;
    for (const id of deliveryIds) {
      try {
        this.replayDeliveryOne(id);
        succeeded += 1;
        items.push({ id, ok: true, status: 200, code: null });
      } catch (err) {
        failed += 1;
        if (err instanceof WebhookError) {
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
      total: deliveryIds.length,
      succeeded,
      failed,
      items,
    };
    this.replayIdempotency.set(key, { fingerprint, response: result });
    return structuredClone(result);
  }

  async getSmtpSettings(organizationId: string): Promise<TaggedSmtpSettings> {
    this.requireSmtpScope(organizationId);
    return { settings: this.smtpView(), etag: this.smtpEtag() };
  }

  async updateSmtpSettings(
    organizationId: string,
    input: NotificationSmtpSettingsUpdateRequest,
  ): Promise<TaggedSmtpSettings> {
    this.requireSmtpScope(organizationId);
    if (!input.host.trim()) this.invalid("/host");
    if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)
      this.invalid("/port");
    if (!input.fromAddress.trim()) this.invalid("/fromAddress");
    if (!input.security) this.invalid("/security");
    if (
      input.username !== undefined &&
      input.username !== null &&
      !input.username
    )
      this.invalid("/username");
    if (
      input.password !== undefined &&
      input.password !== null &&
      !input.password
    )
      this.invalid("/password");
    if (
      input.username === null &&
      input.password !== null &&
      input.password !== undefined
    )
      this.invalid("/password");
    if (input.password === null) {
      const username =
        input.username !== undefined
          ? input.username
          : this.smtpRow.settings.username;
      if (username !== null) this.invalid("/password");
    }
    if (
      input.password !== undefined &&
      input.password !== null &&
      !input.username &&
      !this.smtpRow.settings.username
    )
      this.invalid("/password");

    const next = this.smtpRow.settings;
    next.host = input.host.trim();
    next.port = input.port;
    next.fromAddress = input.fromAddress.trim();
    next.fromName = input.fromName ?? null;
    next.security = input.security;
    next.enabled = input.enabled;
    if (input.username !== undefined) {
      next.username = input.username;
      if (input.username === null) this.smtpRow.password = null;
    }
    if (input.password !== undefined) {
      this.smtpRow.password = input.password;
      if (input.password === null) next.username = null;
    }
    this.smtpRow.version += 1;
    next.metadataVersion = `smtp-v${this.smtpRow.version}`;
    next.updatedAt = new Date().toISOString();
    return { settings: this.smtpView(), etag: this.smtpEtag() };
  }
}

export const FIXTURE_SMTP_SETTINGS: NotificationSmtpSettings = {
  organizationId: FIXTURE_ORG_ID,
  host: "smtp.example.com",
  port: 587,
  username: "notifications@example.com",
  hasPassword: true,
  fromAddress: "notifications@example.com",
  fromName: "DocFabric 通知",
  security: "starttls",
  enabled: true,
  metadataVersion: "smtp-v1",
  updatedAt: "2026-12-01T08:00:00Z",
};

export const FIXTURE_WEBHOOK_DELIVERIES: WebhookDelivery[] = [
  {
    deliveryId: "whd-fixture-org-1",
    subscriptionId: "wh-org-release",
    organizationId: FIXTURE_ORG_ID,
    projectId: null,
    eventType: "notification.event.v1",
    eventKind: "revision.approved",
    state: "succeeded",
    attempts: 1,
    maxAttempts: 8,
    availableAt: "2026-12-10T09:00:00Z",
    lastAttemptAt: "2026-12-10T09:00:01Z",
    completedAt: "2026-12-10T09:00:01Z",
    responseStatus: 200,
    errorCode: null,
    errorMessage: null,
    durationMs: 148,
    isTest: false,
    createdAt: "2026-12-10T09:00:00Z",
  },
  {
    deliveryId: "whd-fixture-org-test",
    subscriptionId: "wh-org-release",
    organizationId: FIXTURE_ORG_ID,
    projectId: null,
    eventType: "notification.event.v1",
    eventKind: "subscription.test",
    state: "succeeded",
    attempts: 1,
    maxAttempts: 1,
    availableAt: "2026-12-10T10:00:00Z",
    lastAttemptAt: "2026-12-10T10:00:01Z",
    completedAt: "2026-12-10T10:00:01Z",
    responseStatus: 204,
    errorCode: null,
    errorMessage: null,
    durationMs: 52,
    isTest: true,
    createdAt: "2026-12-10T10:00:00Z",
  },
  {
    deliveryId: "whd-fixture-org-dead",
    subscriptionId: "wh-org-email",
    organizationId: FIXTURE_ORG_ID,
    projectId: null,
    eventType: "notification.event.v1",
    eventKind: "document.expired",
    state: "dead",
    attempts: 1,
    maxAttempts: 8,
    availableAt: "2026-12-09T07:00:00Z",
    lastAttemptAt: "2026-12-09T07:00:01Z",
    completedAt: "2026-12-09T07:00:01Z",
    responseStatus: null,
    errorCode: "CHANNEL_CONFIG_INVALID",
    errorMessage: "SMTP 服务未启用。",
    durationMs: 4,
    isTest: false,
    replayCount: 0,
    lastReplayedAt: null,
    createdAt: "2026-12-09T07:00:00Z",
  },
  {
    deliveryId: "whd-fixture-prj-dead",
    subscriptionId: "wh-prj-airplm-review",
    organizationId: FIXTURE_ORG_ID,
    projectId: FIXTURE_PROJECT_ID,
    eventType: "notification.event.v1",
    eventKind: "revision.returned",
    state: "dead",
    attempts: 8,
    maxAttempts: 8,
    availableAt: "2026-12-10T11:00:00Z",
    lastAttemptAt: "2026-12-10T11:05:00Z",
    completedAt: "2026-12-10T11:05:00Z",
    responseStatus: 502,
    errorCode: "CHANNEL_UNAVAILABLE",
    errorMessage: "目标网关响应 502 Bad Gateway。",
    durationMs: 312,
    isTest: false,
    replayCount: 1,
    lastReplayedAt: "2026-12-10T12:00:00Z",
    createdAt: "2026-12-10T11:00:00Z",
  },
  {
    deliveryId: "whd-fixture-prj-1",
    subscriptionId: "wh-prj-airplm-review",
    organizationId: FIXTURE_ORG_ID,
    projectId: FIXTURE_PROJECT_ID,
    eventType: "notification.event.v1",
    eventKind: "revision.submitted",
    state: "succeeded",
    attempts: 2,
    maxAttempts: 8,
    availableAt: "2026-12-11T03:00:00Z",
    lastAttemptAt: "2026-12-11T03:02:00Z",
    completedAt: "2026-12-11T03:02:00Z",
    responseStatus: 200,
    errorCode: null,
    errorMessage: null,
    durationMs: 233,
    isTest: false,
    createdAt: "2026-12-11T03:00:00Z",
  },
  {
    deliveryId: "whd-fixture-prj-test",
    subscriptionId: "wh-prj-airplm-failed",
    organizationId: FIXTURE_ORG_ID,
    projectId: FIXTURE_PROJECT_ID,
    eventType: "notification.event.v1",
    eventKind: "subscription.test",
    state: "pending",
    attempts: 0,
    maxAttempts: 1,
    availableAt: "2026-12-11T05:00:00Z",
    lastAttemptAt: null,
    completedAt: null,
    responseStatus: null,
    errorCode: null,
    errorMessage: null,
    durationMs: null,
    isTest: true,
    createdAt: "2026-12-11T05:00:00Z",
  },
];

export const FIXTURE_WEBHOOK_SUBSCRIPTIONS: WebhookSubscription[] = [
  fixtureSubscription({
    subscriptionId: "wh-org-release",
    name: "发布与构建回调",
    channel: "webhook",
    targetUrl: "https://hooks.example.com/docfabric/release",
    eventFilters: {
      business: ["revision.approved", "site.activated", "site.build_failed"],
      raw: false,
    },
    secretPrefix: "whsec_fix1",
    hasSecret: true,
  }),
  fixtureSubscription({
    subscriptionId: "wh-org-email",
    name: "文档过期邮件提醒",
    channel: "smtp",
    recipients: ["docs@example.com", "owners@example.com"],
    eventFilters: {
      business: ["document.expiring", "document.expired"],
      raw: false,
    },
  }),
  fixtureSubscription({
    subscriptionId: "wh-prj-airplm-review",
    projectId: FIXTURE_PROJECT_ID,
    name: "AirPLM 评审群提醒",
    channel: "feishu",
    targetUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/fixture-token",
    eventFilters: {
      business: ["revision.submitted", "revision.returned"],
      raw: false,
    },
    secretPrefix: "whsec_fix2",
    hasSecret: true,
  }),
  fixtureSubscription({
    subscriptionId: "wh-prj-airplm-failed",
    projectId: FIXTURE_PROJECT_ID,
    name: "AirPLM 构建失败告警",
    channel: "slack",
    targetUrl: "https://hooks.slack.com/services/T000/B000/fixture",
    eventFilters: { business: ["site.build_failed"], raw: false },
  }),
];

function fixtureSubscription(
  overrides: Partial<WebhookSubscription> &
    Pick<WebhookSubscription, "subscriptionId" | "name" | "channel">,
): WebhookSubscription {
  const projectId = overrides.projectId ?? null;
  return {
    organizationId: FIXTURE_ORG_ID,
    projectId,
    targetUrl: null,
    recipients: null,
    eventFilters: { business: [], raw: false },
    enabled: true,
    secretPrefix: null,
    hasSecret: false,
    metadataVersion: "v1",
    createdByUserId: "user-fixture-admin",
    createdAt: "2026-12-01T08:00:00Z",
    updatedAt: "2026-12-01T08:00:00Z",
    ...overrides,
  };
}

export interface FixtureWebhookServiceOptions {
  scope: WebhookScope;
  /** Demo non-administrator authority: every operation is 403. */
  readOnly?: boolean;
  /** Project archived: reads stay visible, every write is 409 ARCHIVED. */
  archived?: boolean;
  subscriptions?: WebhookSubscription[];
  deliveries?: WebhookDelivery[];
  smtp?: NotificationSmtpSettings;
  /** Pre-seeded idempotency intents (including in-progress replay). */
  idempotency?: Map<string, FixtureIdempotencyEntry>;
  /** Delay before a synthetic test delivery flips to succeeded; 0 leaves it pending. */
  testDelayMs?: number;
}

export type FixtureIdempotencyEntry =
  { fingerprint: string; subscriptionId: string } | { inProgress: true };

interface FixtureSmtpRow {
  settings: NotificationSmtpSettings;
  password: string | null;
  version: number;
}

interface FixtureSubscriptionRow {
  subscription: WebhookSubscription;
  secret: string | null;
  version: number;
}
