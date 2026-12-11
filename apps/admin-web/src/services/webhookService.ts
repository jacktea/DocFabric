import { randomId } from "../utils/randomId.ts";
import { createCoreClient, type components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

/**
 * Organization / Project notification console service (P3-T068 / Spec §4.2).
 *
 * The formal OpenAPI 0.98.0 notification operations are the only write path.
 * Creation carries an `Idempotency-Key`, every subscription PATCH carries the
 * exact strong ETag read before the edit, and SMTP `PUT` deliberately carries
 * no `If-Match` (it has no existing version baseline). Plaintext signing
 * secrets exist only in the `create`/`rotate` responses; reads expose
 * `secretPrefix` and `hasSecret`, and this module never stores a secret in a
 * Web Storage facility.
 *
 * The offline fixture mirrors the Core authority rules (scope filtering,
 * admin-only access, archived freeze, once-only secret, idempotent replay,
 * SMTP credential masking) so `?demo=fixture` can exercise the UI without
 * claiming a real Core integration.
 */

export type WebhookSubscription = components["schemas"]["WebhookSubscription"];
export type WebhookSubscriptionList =
  components["schemas"]["WebhookSubscriptionList"];
export type WebhookSubscriptionChannel =
  components["schemas"]["WebhookSubscriptionChannel"];
export type WebhookSubscriptionCreateRequest =
  components["schemas"]["WebhookSubscriptionCreateRequest"];
export type WebhookSubscriptionUpdateRequest =
  components["schemas"]["WebhookSubscriptionUpdateRequest"];
export type WebhookSubscriptionCreated =
  components["schemas"]["WebhookSubscriptionCreated"];
export type WebhookSubscriptionSecret =
  components["schemas"]["WebhookSubscriptionSecret"];
export type WebhookTestDelivery = components["schemas"]["WebhookTestDelivery"];
export type WebhookDelivery = components["schemas"]["WebhookDelivery"];
export type WebhookDeliveryList = components["schemas"]["WebhookDeliveryList"];
export type WebhookDeliveryState =
  components["schemas"]["WebhookDeliveryState"];
export type WebhookDeliveryEventKind =
  components["schemas"]["WebhookDeliveryEventKind"];
export type WebhookBusinessEventKind =
  components["schemas"]["WebhookBusinessEventKind"];
export type WebhookEventFilters = components["schemas"]["WebhookEventFilters"];
export type NotificationSmtpSettings =
  components["schemas"]["NotificationSmtpSettings"];
export type NotificationSmtpSettingsUpdateRequest =
  components["schemas"]["NotificationSmtpSettingsUpdateRequest"];
export type NotificationSmtpSecurity =
  components["schemas"]["NotificationSmtpSecurity"];

type WebhookProblem = components["schemas"]["Problem"] &
  Partial<Pick<components["schemas"]["InvalidProblem"], "errors">>;

export type WebhookScope =
  | { kind: "organization"; organizationId: string; projectId?: null }
  | { kind: "project"; organizationId: string; projectId: string };

export interface TaggedSubscription {
  subscription: WebhookSubscription;
  etag: string;
}

export interface CreatedSubscription {
  subscription: WebhookSubscription;
  secret: string | null;
  etag: string;
}

export interface RotatedWebhookSecret {
  subscriptionId: string;
  secret: string;
  secretPrefix: string;
  metadataVersion: string;
  etag: string;
}

export interface TaggedSmtpSettings {
  settings: NotificationSmtpSettings;
  etag: string;
}

export interface WebhookSubscriptionPageOptions {
  cursor?: string;
  limit?: number;
}

export interface WebhookDeliveryFilter {
  cursor?: string;
  limit?: number;
  state?: WebhookDeliveryState;
  channel?: WebhookSubscriptionChannel;
  subscriptionId?: string;
}

export class WebhookError extends Error {
  readonly status: number;
  readonly problem: WebhookProblem | undefined;

  constructor(status: number, problem: WebhookProblem | undefined) {
    super(`Webhook request failed (${status})`);
    this.name = "WebhookError";
    this.status = status;
    this.problem = problem;
  }

  get code(): string | undefined {
    return this.problem?.code;
  }
}

/** One strong ETag: no weak tag, wildcard or list. */
export function isStrongETag(value: string | null): value is string {
  return Boolean(value && /^"[^"]*"$/.test(value));
}

function problemOf(error: unknown): WebhookProblem | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { code?: unknown };
  return typeof candidate.code === "string"
    ? (error as WebhookProblem)
    : undefined;
}

function requireStrongETag(response: Response): string {
  const etag = response.headers.get("ETag");
  if (!isStrongETag(etag)) throw new Error("Invalid Webhook ETag response");
  return etag;
}

export interface WebhookService {
  readonly demo: boolean;
  listSubscriptions(
    scope: WebhookScope,
    options?: WebhookSubscriptionPageOptions,
    signal?: AbortSignal,
  ): Promise<WebhookSubscriptionList>;
  getSubscription(
    scope: WebhookScope,
    subscriptionId: string,
    signal?: AbortSignal,
  ): Promise<TaggedSubscription>;
  createSubscription(
    scope: WebhookScope,
    input: WebhookSubscriptionCreateRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<CreatedSubscription>;
  updateSubscription(
    scope: WebhookScope,
    subscriptionId: string,
    etag: string,
    input: WebhookSubscriptionUpdateRequest,
    signal?: AbortSignal,
  ): Promise<TaggedSubscription>;
  deleteSubscription(
    scope: WebhookScope,
    subscriptionId: string,
    signal?: AbortSignal,
  ): Promise<void>;
  rotateSecret(
    scope: WebhookScope,
    subscriptionId: string,
    signal?: AbortSignal,
  ): Promise<RotatedWebhookSecret>;
  testSubscription(
    scope: WebhookScope,
    subscriptionId: string,
    signal?: AbortSignal,
  ): Promise<WebhookTestDelivery>;
  listDeliveries(
    scope: WebhookScope,
    filter?: WebhookDeliveryFilter,
    signal?: AbortSignal,
  ): Promise<WebhookDeliveryList>;
  getSmtpSettings(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<TaggedSmtpSettings>;
  updateSmtpSettings(
    organizationId: string,
    input: NotificationSmtpSettingsUpdateRequest,
    signal?: AbortSignal,
  ): Promise<TaggedSmtpSettings>;
}

type CoreClient = ReturnType<typeof createCoreClient>;

/** Real Core path: the 18 formal notification operations (OpenAPI 0.98.0). */
export class HttpWebhookService implements WebhookService {
  readonly demo = false;
  private readonly client: CoreClient;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.client = createCoreClient({
      baseUrl,
      fetch: (request) => apiFetch(request),
    });
  }

  private subscriptionList(
    data: WebhookSubscriptionList | undefined,
    error: unknown,
    response: Response,
  ): WebhookSubscriptionList {
    if (!response.ok) throw new WebhookError(response.status, problemOf(error));
    if (!data || !Array.isArray(data.items))
      throw new Error("Invalid Webhook subscription list response");
    return data;
  }

  private tagged(
    subscription: WebhookSubscription | undefined,
    error: unknown,
    response: Response,
  ): TaggedSubscription {
    if (!response.ok) throw new WebhookError(response.status, problemOf(error));
    if (!subscription || typeof subscription.subscriptionId !== "string")
      throw new Error("Invalid Webhook subscription response");
    return { subscription, etag: requireStrongETag(response) };
  }

  private created(
    data: WebhookSubscriptionCreated | undefined,
    error: unknown,
    response: Response,
  ): CreatedSubscription {
    if (!response.ok) throw new WebhookError(response.status, problemOf(error));
    if (
      !data?.subscription ||
      typeof data.subscription.subscriptionId !== "string"
    )
      throw new Error("Invalid Webhook creation response");
    return {
      subscription: data.subscription,
      secret: data.secret ?? null,
      etag: requireStrongETag(response),
    };
  }

  async listSubscriptions(
    scope: WebhookScope,
    options: WebhookSubscriptionPageOptions = {},
    signal?: AbortSignal,
  ): Promise<WebhookSubscriptionList> {
    if (scope.kind === "organization") {
      const { data, error, response } = await this.client.GET(
        "/organizations/{organizationId}/webhook-subscriptions",
        {
          params: {
            path: { organizationId: scope.organizationId },
            query: { cursor: options.cursor, limit: options.limit },
          },
          signal,
        },
      );
      return this.subscriptionList(data, error, response);
    }
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/webhook-subscriptions",
      {
        params: {
          path: { projectId: scope.projectId },
          query: { cursor: options.cursor, limit: options.limit },
        },
        signal,
      },
    );
    return this.subscriptionList(data, error, response);
  }

  async getSubscription(
    scope: WebhookScope,
    subscriptionId: string,
    signal?: AbortSignal,
  ): Promise<TaggedSubscription> {
    if (scope.kind === "organization") {
      const { data, error, response } = await this.client.GET(
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
        {
          params: {
            path: {
              organizationId: scope.organizationId,
              subscriptionId,
            },
          },
          signal,
        },
      );
      return this.tagged(data, error, response);
    }
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
      {
        params: { path: { projectId: scope.projectId, subscriptionId } },
        signal,
      },
    );
    return this.tagged(data, error, response);
  }

  async createSubscription(
    scope: WebhookScope,
    input: WebhookSubscriptionCreateRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<CreatedSubscription> {
    if (scope.kind === "organization") {
      const { data, error, response } = await this.client.POST(
        "/organizations/{organizationId}/webhook-subscriptions",
        {
          params: {
            path: { organizationId: scope.organizationId },
            header: { "Idempotency-Key": idempotencyKey },
          },
          body: input,
          signal,
        },
      );
      return this.created(data, error, response);
    }
    const { data, error, response } = await this.client.POST(
      "/projects/{projectId}/webhook-subscriptions",
      {
        params: {
          path: { projectId: scope.projectId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body: input,
        signal,
      },
    );
    return this.created(data, error, response);
  }

  async updateSubscription(
    scope: WebhookScope,
    subscriptionId: string,
    etag: string,
    input: WebhookSubscriptionUpdateRequest,
    signal?: AbortSignal,
  ): Promise<TaggedSubscription> {
    if (scope.kind === "organization") {
      const { data, error, response } = await this.client.PATCH(
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
        {
          params: {
            path: {
              organizationId: scope.organizationId,
              subscriptionId,
            },
            header: { "If-Match": etag },
          },
          body: input,
          signal,
        },
      );
      return this.tagged(data, error, response);
    }
    const { data, error, response } = await this.client.PATCH(
      "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
      {
        params: {
          path: { projectId: scope.projectId, subscriptionId },
          header: { "If-Match": etag },
        },
        body: input,
        signal,
      },
    );
    return this.tagged(data, error, response);
  }

  async deleteSubscription(
    scope: WebhookScope,
    subscriptionId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (scope.kind === "organization") {
      const { error, response } = await this.client.DELETE(
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
        {
          params: {
            path: {
              organizationId: scope.organizationId,
              subscriptionId,
            },
          },
          signal,
        },
      );
      if (!response.ok)
        throw new WebhookError(response.status, problemOf(error));
      return;
    }
    const { error, response } = await this.client.DELETE(
      "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
      {
        params: {
          path: { projectId: scope.projectId, subscriptionId },
        },
        signal,
      },
    );
    if (!response.ok) throw new WebhookError(response.status, problemOf(error));
  }

  async rotateSecret(
    scope: WebhookScope,
    subscriptionId: string,
    signal?: AbortSignal,
  ): Promise<RotatedWebhookSecret> {
    if (scope.kind === "organization") {
      const { data, error, response } = await this.client.POST(
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/secret-rotations",
        {
          params: {
            path: {
              organizationId: scope.organizationId,
              subscriptionId,
            },
          },
          signal,
        },
      );
      if (!response.ok)
        throw new WebhookError(response.status, problemOf(error));
      if (!data?.secret || !data.subscriptionId)
        throw new Error("Invalid Webhook secret rotation response");
      return { ...data, etag: requireStrongETag(response) };
    }
    const { data, error, response } = await this.client.POST(
      "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/secret-rotations",
      {
        params: { path: { projectId: scope.projectId, subscriptionId } },
        signal,
      },
    );
    if (!response.ok) throw new WebhookError(response.status, problemOf(error));
    if (!data?.secret || !data.subscriptionId)
      throw new Error("Invalid Webhook secret rotation response");
    return { ...data, etag: requireStrongETag(response) };
  }

  async testSubscription(
    scope: WebhookScope,
    subscriptionId: string,
    signal?: AbortSignal,
  ): Promise<WebhookTestDelivery> {
    if (scope.kind === "organization") {
      const { data, error, response } = await this.client.POST(
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/tests",
        {
          params: {
            path: {
              organizationId: scope.organizationId,
              subscriptionId,
            },
          },
          signal,
        },
      );
      if (!response.ok)
        throw new WebhookError(response.status, problemOf(error));
      if (!data?.deliveryId) throw new Error("Invalid Webhook test response");
      return data;
    }
    const { data, error, response } = await this.client.POST(
      "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/tests",
      {
        params: { path: { projectId: scope.projectId, subscriptionId } },
        signal,
      },
    );
    if (!response.ok) throw new WebhookError(response.status, problemOf(error));
    if (!data?.deliveryId) throw new Error("Invalid Webhook test response");
    return data;
  }

  private deliveryList(
    data: WebhookDeliveryList | undefined,
    error: unknown,
    response: Response,
  ): WebhookDeliveryList {
    if (!response.ok) throw new WebhookError(response.status, problemOf(error));
    if (!data || !Array.isArray(data.items))
      throw new Error("Invalid Webhook delivery list response");
    return data;
  }

  async listDeliveries(
    scope: WebhookScope,
    filter: WebhookDeliveryFilter = {},
    signal?: AbortSignal,
  ): Promise<WebhookDeliveryList> {
    if (scope.kind === "organization") {
      const { data, error, response } = await this.client.GET(
        "/organizations/{organizationId}/webhook-deliveries",
        {
          params: {
            path: { organizationId: scope.organizationId },
            query: {
              cursor: filter.cursor,
              limit: filter.limit,
              state: filter.state,
              channel: filter.channel,
              subscriptionId: filter.subscriptionId,
            },
          },
          signal,
        },
      );
      return this.deliveryList(data, error, response);
    }
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/webhook-deliveries",
      {
        params: {
          path: { projectId: scope.projectId },
          query: {
            cursor: filter.cursor,
            limit: filter.limit,
            state: filter.state,
            channel: filter.channel,
            subscriptionId: filter.subscriptionId,
          },
        },
        signal,
      },
    );
    return this.deliveryList(data, error, response);
  }

  private smtpTagged(
    organizationId: string,
    data: NotificationSmtpSettings | undefined,
    error: unknown,
    response: Response,
  ): TaggedSmtpSettings {
    if (!response.ok) throw new WebhookError(response.status, problemOf(error));
    if (!data || data.organizationId !== organizationId)
      throw new Error("Invalid Notification SMTP settings response");
    return { settings: data, etag: requireStrongETag(response) };
  }

  async getSmtpSettings(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<TaggedSmtpSettings> {
    const { data, error, response } = await this.client.GET(
      "/organizations/{organizationId}/notification-smtp-settings",
      { params: { path: { organizationId } }, signal },
    );
    return this.smtpTagged(organizationId, data, error, response);
  }

  async updateSmtpSettings(
    organizationId: string,
    input: NotificationSmtpSettingsUpdateRequest,
    signal?: AbortSignal,
  ): Promise<TaggedSmtpSettings> {
    // The SMTP PUT has no If-Match: the complete desired configuration is sent
    // and the response gives the new metadata basis as an ETag.
    const { data, error, response } = await this.client.PUT(
      "/organizations/{organizationId}/notification-smtp-settings",
      { params: { path: { organizationId } }, body: input, signal },
    );
    return this.smtpTagged(organizationId, data, error, response);
  }
}

/* ------------------------------------------------------------------------- */
/* Channel / event semantics                                                  */
/* ------------------------------------------------------------------------- */

export const CHANNEL_LABELS: Record<WebhookSubscriptionChannel, string> = {
  webhook: "通用 Webhook",
  feishu: "飞书",
  wecom: "企业微信",
  dingtalk: "钉钉",
  slack: "Slack",
  smtp: "邮件 SMTP",
};

export const CHANNELS: readonly WebhookSubscriptionChannel[] = [
  "webhook",
  "feishu",
  "wecom",
  "dingtalk",
  "slack",
  "smtp",
];

export const BUSINESS_EVENT_KINDS: readonly WebhookBusinessEventKind[] = [
  "revision.submitted",
  "revision.returned",
  "revision.approved",
  "annotation.mentioned",
  "site.activated",
  "site.build_failed",
  "document.expiring",
  "document.expired",
];

export const EVENT_KIND_LABELS: Record<WebhookDeliveryEventKind, string> = {
  "revision.submitted": "修订提审",
  "revision.returned": "修订退回",
  "revision.approved": "修订批准",
  "annotation.mentioned": "批注提及",
  "site.activated": "站点激活",
  "site.build_failed": "站点构建失败",
  "document.expiring": "文档即将过期",
  "document.expired": "文档已过期",
  "subscription.test": "订阅测试",
};

export interface ChannelCapabilities {
  requiresTargetUrl: boolean;
  requiresRecipients: boolean;
  /** `required` for webhook, `optional` for IM, `forbidden` for Slack/SMTP. */
  secretRequirement: "required" | "optional" | "forbidden";
  canRotateSecret: boolean;
}

export function channelCapabilities(
  channel: WebhookSubscriptionChannel,
): ChannelCapabilities {
  switch (channel) {
    case "webhook":
      return {
        requiresTargetUrl: true,
        requiresRecipients: false,
        secretRequirement: "required",
        canRotateSecret: true,
      };
    case "feishu":
    case "wecom":
    case "dingtalk":
      return {
        requiresTargetUrl: true,
        requiresRecipients: false,
        secretRequirement: "optional",
        canRotateSecret: true,
      };
    case "smtp":
      return {
        requiresTargetUrl: false,
        requiresRecipients: true,
        secretRequirement: "forbidden",
        canRotateSecret: false,
      };
    case "slack":
    default:
      return {
        requiresTargetUrl: true,
        requiresRecipients: false,
        secretRequirement: "forbidden",
        canRotateSecret: false,
      };
  }
}

/* ------------------------------------------------------------------------- */
/* Subscription draft validation                                              */
/* ------------------------------------------------------------------------- */

export interface SubscriptionDraft {
  name: string;
  channel: WebhookSubscriptionChannel;
  targetUrl: string;
  /** One recipient per line (also accepts comma-separated input). */
  recipients: string;
  secret: string;
  businessEvents: Record<WebhookBusinessEventKind, boolean>;
  rawEvents: boolean;
  enabled: boolean;
}

export type SubscriptionDraftField = keyof SubscriptionDraft;
export type SubscriptionDraftErrors = Partial<
  Record<SubscriptionDraftField, string>
>;

export function emptySubscriptionDraft(): SubscriptionDraft {
  return {
    name: "",
    channel: "webhook",
    targetUrl: "",
    recipients: "",
    secret: "",
    businessEvents: BUSINESS_EVENT_KINDS.reduce(
      (current, kind) => ({ ...current, [kind]: false }),
      {} as Record<WebhookBusinessEventKind, boolean>,
    ),
    rawEvents: false,
    enabled: true,
  };
}

export function subscriptionDraftFrom(
  subscription: WebhookSubscription,
): SubscriptionDraft {
  return {
    name: subscription.name,
    channel: subscription.channel,
    targetUrl: subscription.targetUrl ?? "",
    recipients: (subscription.recipients ?? []).join("\n"),
    secret: "",
    businessEvents: BUSINESS_EVENT_KINDS.reduce(
      (current, kind) => ({
        ...current,
        [kind]: subscription.eventFilters.business.includes(kind),
      }),
      {} as Record<WebhookBusinessEventKind, boolean>,
    ),
    rawEvents: subscription.eventFilters.raw,
    enabled: subscription.enabled,
  };
}

const INVISIBLE_EDGE = /^[\s\u200b-\u200d]+|[\s\u200b-\u200d]+$/g;
const INVISIBLE_INNER = /[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function trimWebhookUrl(raw: string): string {
  return raw.replace(INVISIBLE_EDGE, "");
}

function forbiddenHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "metadata.google.internal" ||
    host === "metadata" ||
    host === "instance-data"
  )
    return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map((part) => Number(part));
    if (octets.some((octet) => octet > 255)) return true;
    const [a, b] = octets;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (host === "[::1]" || host === "::1") return true;
  if (/^(?:fc|fd|fe)[0-9a-f]{2}:/i.test(host)) return true;
  return false;
}

/**
 * Mirror the write-time SSRF checks Core performs on `targetUrl`: absolute
 * http(s), 8–2048 characters, no control/invisible characters, no userinfo or
 * fragment, and no literal loopback/private/metadata host. The query string is
 * preserved because IM bot URLs carry their credential there.
 */
export function webhookTargetUrlError(raw: string): string | null {
  const value = trimWebhookUrl(raw);
  if (!value) return "请填写目标 URL。";
  if (value.length < 8) return "目标 URL 至少 8 个字符。";
  if (value.length > 2048) return "目标 URL 不能超过 2048 个字符。";
  if (INVISIBLE_INNER.test(value))
    return "目标 URL 中间不能包含空格或不可见字符，请重新输入。";
  if (!/^https?:\/\//i.test(value))
    return "目标 URL 必须以 http:// 或 https:// 开头。";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "目标 URL 不是合法的 http/https 地址。";
  }
  if (parsed.username || parsed.password)
    return "目标 URL 不能包含用户名或密码信息。";
  if (parsed.hash) return "目标 URL 不能包含片段（#）。";
  if (!parsed.hostname) return "目标 URL 缺少主机名。";
  if (forbiddenHost(parsed.hostname))
    return "目标 URL 指向环回、私网或云元数据地址，已被安全策略拒绝。";
  return null;
}

export function parseRecipients(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function recipientsError(raw: string): {
  message: string;
  recipients: string[];
} | null {
  const recipients = parseRecipients(raw);
  if (recipients.length === 0) return null;
  if (recipients.length > 20)
    return { message: "收件人最多 20 个。", recipients };
  const invalid = recipients.find(
    (recipient) =>
      recipient.length < 3 ||
      recipient.length > 320 ||
      !EMAIL_PATTERN.test(recipient),
  );
  if (invalid)
    return {
      message: `收件人「${invalid}」不是有效的邮箱地址。`,
      recipients,
    };
  return { message: "", recipients };
}

export function subscriptionDraftErrors(
  draft: SubscriptionDraft,
  mode: "create" | "edit",
): SubscriptionDraftErrors {
  const fields: SubscriptionDraftErrors = {};
  const name = draft.name.trim();
  if (!name || [...draft.name].length > 120 || draft.name.includes("\0"))
    fields.name = "请输入 1～120 个字符的订阅名称。";

  const capabilities = channelCapabilities(draft.channel);
  if (capabilities.requiresTargetUrl) {
    const problem = webhookTargetUrlError(draft.targetUrl);
    if (problem) fields.targetUrl = problem;
  }
  if (capabilities.requiresRecipients) {
    const recipients = parseRecipients(draft.recipients);
    if (recipients.length === 0) {
      fields.recipients = "请填写 1～20 个收件人邮箱。";
    } else {
      const problem = recipientsError(draft.recipients);
      if (problem?.message) fields.recipients = problem.message;
    }
  }

  if (mode === "create") {
    const secret = draft.secret.trim();
    if (capabilities.secretRequirement === "required" && !secret)
      fields.secret = "通用 Webhook 必须填写签名密钥。";
    if (capabilities.secretRequirement === "forbidden" && secret)
      fields.secret = "该渠道不接受签名密钥。";
    if (secret.length > 512) fields.secret = "签名密钥不能超过 512 个字符。";
  }
  return fields;
}

export function subscriptionEventFilters(
  draft: SubscriptionDraft,
): WebhookEventFilters {
  return {
    business: BUSINESS_EVENT_KINDS.filter((kind) => draft.businessEvents[kind]),
    raw: draft.rawEvents,
  };
}

export function createSubscriptionBody(
  draft: SubscriptionDraft,
): WebhookSubscriptionCreateRequest {
  const capabilities = channelCapabilities(draft.channel);
  const body: WebhookSubscriptionCreateRequest = {
    name: draft.name.trim(),
    channel: draft.channel,
    eventFilters: subscriptionEventFilters(draft),
    enabled: draft.enabled,
  };
  if (capabilities.requiresTargetUrl)
    body.targetUrl = trimWebhookUrl(draft.targetUrl);
  if (capabilities.requiresRecipients)
    body.recipients = parseRecipients(draft.recipients);
  if (capabilities.secretRequirement !== "forbidden") {
    const secret = draft.secret.trim();
    if (secret) body.secret = secret;
  }
  return body;
}

function sameFilters(
  left: WebhookEventFilters,
  right: WebhookEventFilters,
): boolean {
  const leftBusiness = [...left.business].sort();
  const rightBusiness = [...right.business].sort();
  return (
    left.raw === right.raw &&
    leftBusiness.length === rightBusiness.length &&
    leftBusiness.every((kind, index) => kind === rightBusiness[index])
  );
}

function sameRecipients(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((recipient, index) => recipient === right[index])
  );
}

/** Update body never carries `channel` or a signing secret. */
export function updateSubscriptionBody(
  draft: SubscriptionDraft,
  basis: WebhookSubscription,
): WebhookSubscriptionUpdateRequest {
  const body: WebhookSubscriptionUpdateRequest = {};
  const name = draft.name.trim();
  if (name !== basis.name) body.name = name;
  if (draft.enabled !== basis.enabled) body.enabled = draft.enabled;
  const filters = subscriptionEventFilters(draft);
  if (!sameFilters(filters, basis.eventFilters)) body.eventFilters = filters;

  const capabilities = channelCapabilities(basis.channel);
  if (capabilities.requiresTargetUrl) {
    const targetUrl = trimWebhookUrl(draft.targetUrl);
    if (targetUrl !== (basis.targetUrl ?? "")) body.targetUrl = targetUrl;
  }
  if (capabilities.requiresRecipients) {
    const recipients = parseRecipients(draft.recipients);
    if (!sameRecipients(recipients, basis.recipients ?? []))
      body.recipients = recipients;
  }
  return body;
}

export function describeEventFilters(filters: WebhookEventFilters): string {
  const selected = filters.business;
  if (selected.length === 0 && !filters.raw) return "未选择事件";
  const business =
    selected.length === 0
      ? "无业务事件"
      : selected.length === BUSINESS_EVENT_KINDS.length
        ? `全部业务事件（${selected.length}）`
        : `${selected.length} 类业务事件`;
  return filters.raw ? `${business} + 原始变更` : business;
}

/* ------------------------------------------------------------------------- */
/* SMTP draft validation                                                      */
/* ------------------------------------------------------------------------- */

export type SmtpPasswordMode = "keep" | "set" | "clear";

export interface SmtpDraft {
  host: string;
  port: string;
  username: string;
  password: string;
  passwordMode: SmtpPasswordMode;
  fromAddress: string;
  fromName: string;
  security: NotificationSmtpSecurity;
  enabled: boolean;
}

export type SmtpDraftField = keyof SmtpDraft;
export type SmtpDraftErrors = Partial<Record<SmtpDraftField, string>>;

export function smtpDraftFrom(settings: NotificationSmtpSettings): SmtpDraft {
  return {
    host: settings.host,
    port: String(settings.port),
    username: settings.username ?? "",
    password: "",
    passwordMode: "keep",
    fromAddress: settings.fromAddress,
    fromName: settings.fromName ?? "",
    security: settings.security,
    enabled: settings.enabled,
  };
}

export function smtpDraftErrors(
  draft: SmtpDraft,
  basis: NotificationSmtpSettings | null,
): SmtpDraftErrors {
  const fields: SmtpDraftErrors = {};
  const host = draft.host.trim();
  if (!host) fields.host = "请填写 SMTP 主机。";
  else if (host.length > 255) fields.host = "SMTP 主机不能超过 255 个字符。";
  else if (INVISIBLE_INNER.test(host) || /\s/.test(host))
    fields.host = "SMTP 主机不能包含空格或不可见字符。";
  const port = Number(draft.port.trim());
  if (!draft.port.trim() || !Number.isInteger(port) || port < 1 || port > 65535)
    fields.port = "端口必须是 1–65535 的整数。";
  const fromAddress = draft.fromAddress.trim();
  if (!fromAddress) fields.fromAddress = "请填写发件人地址。";
  else if (fromAddress.length > 320)
    fields.fromAddress = "发件人地址不能超过 320 个字符。";
  else if (!EMAIL_PATTERN.test(fromAddress))
    fields.fromAddress = "发件人地址不是有效的邮箱地址。";
  if (draft.username.trim().length > 255)
    fields.username = "用户名不能超过 255 个字符。";

  if (draft.passwordMode === "set") {
    if (!draft.username.trim())
      fields.password = "设置密码时必须同时填写用户名（凭据必须成对）。";
    if (!draft.password) fields.password = "请输入要保存的 SMTP 密码。";
    else if (draft.password.length > 512)
      fields.password = "SMTP 密码不能超过 512 个字符。";
  }
  if (draft.passwordMode === "clear" && draft.username.trim())
    fields.username = "清除密码时必须同时清空用户名（凭据必须成对）。";
  if (
    basis?.hasPassword &&
    draft.passwordMode === "keep" &&
    !draft.username.trim()
  )
    fields.username =
      "已保存密码时不能清空用户名；请保留用户名或选择清除凭据。";

  return fields;
}

export function updateSmtpBody(
  draft: SmtpDraft,
): NotificationSmtpSettingsUpdateRequest {
  const username = draft.username.trim();
  const body: NotificationSmtpSettingsUpdateRequest = {
    host: draft.host.trim(),
    port: Number(draft.port.trim()),
    username: username || null,
    fromAddress: draft.fromAddress.trim(),
    fromName: draft.fromName.trim() || null,
    security: draft.security,
    enabled: draft.enabled,
  };
  if (draft.passwordMode === "set") body.password = draft.password;
  if (draft.passwordMode === "clear") {
    // Credentials are all-or-nothing: clearing the password clears the user.
    body.username = null;
    body.password = null;
  }
  return body;
}

/* ------------------------------------------------------------------------- */
/* Delivery helpers                                                           */
/* ------------------------------------------------------------------------- */

export const DELIVERY_STATE_LABELS: Record<WebhookDeliveryState, string> = {
  pending: "待投递",
  succeeded: "成功",
  dead: "已终止",
};

export function deliveryChannel(
  delivery: WebhookDelivery,
  subscriptions: readonly WebhookSubscription[],
): WebhookSubscriptionChannel | null {
  return (
    subscriptions.find(
      (subscription) => subscription.subscriptionId === delivery.subscriptionId,
    )?.channel ?? null
  );
}

export function mergeLatestDelivery(
  items: readonly WebhookDelivery[],
  latest: WebhookDelivery,
): WebhookDelivery[] {
  const index = items.findIndex(
    (item) => item.deliveryId === latest.deliveryId,
  );
  if (index >= 0) {
    const next = [...items];
    next[index] = latest;
    return next;
  }
  return [latest, ...items];
}

export function describeDeliveryEvent(delivery: WebhookDelivery): string {
  if (delivery.isTest) return "订阅测试";
  if (!delivery.eventKind) return "原始变更";
  return EVENT_KIND_LABELS[delivery.eventKind] ?? delivery.eventKind;
}

/* ------------------------------------------------------------------------- */
/* Problem copy                                                               */
/* ------------------------------------------------------------------------- */

export function describeWebhookProblem(
  status: number,
  code?: string,
  pointer?: string,
): string {
  switch (code) {
    case "MALFORMED_REQUEST":
      return "请求参数或格式不被接受（400）。";
    case "INVALID_CURSOR":
      return "分页游标已失效或与当前筛选不匹配，请从第一页重新筛选。";
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录（401）。";
    case "FORBIDDEN":
      return "服务器拒绝：需要组织管理员或项目管理员权限（403）。";
    case "NOT_FOUND":
      return "订阅或通知资源不可见（同形 404）。";
    case "ARCHIVED":
      return "项目已归档：写操作被冻结，订阅与投递记录仍可只读查看（409）。";
    case "IDEMPOTENCY_KEY_REUSED":
      return "该幂等键已用于另一次创建请求。请修改输入后重新提交（409）。";
    case "IDEMPOTENCY_IN_PROGRESS":
      return "相同创建请求仍在处理中，请稍候再试（409）。";
    case "RESOURCE_CONFLICT":
      return "订阅已被其他人修改。当前输入已保留，请核对最新版本后确认重载（412）。";
    case "PRECONDITION_REQUIRED":
      return "缺少 If-Match 版本前置条件，无法安全提交（428）。";
    case "VALIDATION_FAILED":
      switch (pointer) {
        case "":
          return "请求包含未知字段，请检查后重试。";
        case "/targetUrl":
          return "目标 URL 未通过校验：仅支持绝对 http(s)、无凭据/片段，且不能指向环回、私网或云元数据地址。";
        case "/recipients":
          return "收件人必须是 1–20 个有效邮箱地址。";
        case "/channel":
          return "渠道与配置不匹配：渠道创建后不可修改，Slack/SMTP 不支持签名密钥轮换。";
        case "/smtp":
          return "邮件渠道需要组织已配置并启用的 SMTP 服务。";
        case "/secret":
          return "签名密钥不符合渠道要求：Webhook 必填，IM 可选，Slack/SMTP 不接受。";
        case "/host":
          return "SMTP 主机未通过安全校验（不能指向环回、私网或云元数据地址）。";
        case "/password":
          return "用户名与密码必须成对设置或清除。";
        case "/username":
          return "SMTP 用户名不合法。";
        case "/name":
          return "订阅名称必须是 1–120 个字符。";
        case "/port":
          return "SMTP 端口必须是 1–65535 的整数。";
        case "/fromAddress":
          return "发件人地址不是有效的邮箱地址。";
        case "/security":
          return "加密方式只能是 starttls、tls 或 none。";
        default:
          return pointer
            ? "某项输入未通过服务器校验，请检查后重试。"
            : "输入校验失败，请检查各字段。";
      }
    default:
      break;
  }
  switch (status) {
    case 400:
      return "请求格式不被接受（400）。";
    case 401:
      return "登录已失效，请重新登录。";
    case 403:
      return "当前账号没有此操作权限。";
    case 404:
      return "订阅或通知资源不可见。";
    case 409:
      return "资源状态冲突，未执行任何修改。请刷新后重试。";
    case 412:
      return "订阅已被其他人修改。当前输入已保留，请查看最新版本后重载。";
    case 422:
      return "服务器未接受这些输入，请检查标出的字段。";
    case 428:
      return "缺少版本前置条件，无法安全提交。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

export function subscriptionFieldErrorsFromProblem(
  problem: WebhookProblem | undefined,
): SubscriptionDraftErrors {
  const fields: SubscriptionDraftErrors = {};
  for (const issue of problem?.errors ?? []) {
    const pointer = issue?.pointer ?? "";
    const message = describeWebhookProblem(422, problem?.code, pointer);
    if (pointer === "/name") fields.name = message;
    if (pointer === "/targetUrl") fields.targetUrl = message;
    if (pointer === "/recipients") fields.recipients = message;
    if (pointer === "/secret") fields.secret = message;
    if (pointer === "/channel") fields.channel = message;
  }
  return fields;
}

export function smtpFieldErrorsFromProblem(
  problem: WebhookProblem | undefined,
): SmtpDraftErrors {
  const fields: SmtpDraftErrors = {};
  for (const issue of problem?.errors ?? []) {
    const pointer = issue?.pointer ?? "";
    const message = describeWebhookProblem(422, problem?.code, pointer);
    if (pointer === "/host" || pointer === "/smtp") fields.host = message;
    if (pointer === "/port") fields.port = message;
    if (pointer === "/fromAddress") fields.fromAddress = message;
    if (pointer === "/username") fields.username = message;
    if (pointer === "/password") fields.password = message;
    if (pointer === "/security") fields.security = message;
  }
  return fields;
}

/* ------------------------------------------------------------------------- */
/* Offline fixture service                                                    */
/* ------------------------------------------------------------------------- */

const FIXTURE_ORG_ID = "org-1";
const FIXTURE_PROJECT_ID = "project-airplm";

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
    createdAt: "2026-12-09T07:00:00Z",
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

export type FixtureIdempotencyEntry =
  { fingerprint: string; subscriptionId: string } | { inProgress: true };

interface FixtureSubscriptionRow {
  subscription: WebhookSubscription;
  secret: string | null;
  version: number;
}

interface FixtureSmtpRow {
  settings: NotificationSmtpSettings;
  password: string | null;
  version: number;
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

/**
 * Offline mirror of `backend/internal/core/webhook_*` authority semantics.
 * Never the default service; `?demo=fixture` only.
 */
export class FixtureWebhookService implements WebhookService {
  readonly demo = true;
  private readonly scope: WebhookScope;
  private readonly readOnly: boolean;
  private readonly archived: boolean;
  private readonly rows: Map<string, FixtureSubscriptionRow>;
  private readonly deliveries: WebhookDelivery[];
  private readonly idempotency: Map<string, FixtureIdempotencyEntry>;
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
