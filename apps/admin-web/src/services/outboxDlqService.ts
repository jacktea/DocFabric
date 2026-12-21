import type { components } from "@docfabric/core-client";
import {
  createManagedCoreClient,
  DEFAULT_API_BASE_URL,
  parseProblem,
  type HttpProblem,
  type ManagedCoreClient,
} from "./http.ts";

export type OutboxDlqState = components["schemas"]["OutboxDlqState"];
export type OutboxDlqEventState = components["schemas"]["OutboxDlqEventState"];
export type OutboxDlqNonReplayableReason =
  components["schemas"]["OutboxDlqNonReplayableReason"];
export type OutboxDlqEvent = components["schemas"]["OutboxDlqEvent"];
export type OutboxDlqList = components["schemas"]["OutboxDlqList"];
export type OutboxDlqReplayResult =
  components["schemas"]["OutboxDlqReplayResult"];
export type DiscardOutboxDlqRequest =
  components["schemas"]["DiscardOutboxDlqRequest"];
export type OpsBulkItemResult = components["schemas"]["OpsBulkItemResult"];
export type OpsBulkResult = components["schemas"]["OpsBulkResult"];

export type OutboxDlqProblem = HttpProblem & {
  nonReplayableReason?: OutboxDlqNonReplayableReason;
};

export interface OutboxDlqFilter {
  state?: OutboxDlqState;
  projectId?: string;
  eventType?: string;
  targetKind?: string;
  replayable?: boolean;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

export const OUTBOX_DLQ_BULK_MAX = 50;
export const OUTBOX_DISCARD_REASON_MAX = 500;

export class OutboxDlqError extends Error {
  readonly status: number;
  readonly problem: OutboxDlqProblem | undefined;

  constructor(status: number, problem: OutboxDlqProblem | undefined) {
    super(`Outbox DLQ request failed (${status})`);
    this.name = "OutboxDlqError";
    this.status = status;
    this.problem = problem;
  }

  get code(): string | undefined {
    return this.problem?.code;
  }

  get nonReplayableReason(): OutboxDlqNonReplayableReason | undefined {
    return this.problem?.nonReplayableReason;
  }
}

function problemOf(error: unknown): OutboxDlqProblem | undefined {
  if (!error || typeof error !== "object") return undefined;
  const parsed = parseProblem(error);
  if (typeof parsed.code !== "string") return undefined;
  const reason = (error as { nonReplayableReason?: unknown })
    .nonReplayableReason;
  return {
    ...parsed,
    ...(typeof reason === "string"
      ? { nonReplayableReason: reason as OutboxDlqNonReplayableReason }
      : {}),
  };
}

export interface OutboxDlqService {
  readonly demo: boolean;
  list(
    organizationId: string,
    filter?: OutboxDlqFilter,
    signal?: AbortSignal,
  ): Promise<OutboxDlqList>;
  replayEvent(
    organizationId: string,
    eventId: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<OutboxDlqReplayResult>;
  bulkReplay(
    organizationId: string,
    eventIds: readonly string[],
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<OpsBulkResult>;
  discardEvent(
    organizationId: string,
    eventId: string,
    reason: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<OutboxDlqReplayResult>;
}

export interface NonReplayableGuidance {
  label: string;
  reason: string;
  guidance: string;
}

export const NON_REPLAYABLE_GUIDANCE: Record<
  OutboxDlqNonReplayableReason,
  NonReplayableGuidance
> = {
  AI_JOB_TERMINAL: {
    label: "AI 任务已终态失败",
    reason: "对应 AI 作业已由终态处理置为失败，原地重放会导致作业状态分裂。",
    guidance:
      "请前往所属项目的 AI 工具或知识空间重新发起，或填写原因核销此死信。",
  },
  TRANSFER_JOB_TERMINAL: {
    label: "导入导出任务已终态失败",
    reason: "对应导入导出任务已进入终态失败，原地重放无法恢复产物状态。",
    guidance:
      "请前往项目「导出任务」或空间管理重新发起导入导出，或核销此死信。",
  },
  PUBLICATION_BUILD_TERMINAL: {
    label: "站点构建已终态失败",
    reason:
      "站点构建已置为终态失败；为严守编校批准与线上发布分离，禁止原地重放构建事件。",
    guidance:
      "请由站点管理员前往「发布站点」页手动新建候选构建并复核后激活，或核销此死信。",
  },
  UNKNOWN_EVENT_TYPE: {
    label: "未知或不支持的事件类型",
    reason: "系统出于安全防错原则默认禁止原地重放未列入白名单的事件类型。",
    guidance: "请核查脱敏错误摘要，必要时填写原因后显式核销。",
  },
};

export function describeNonReplayableReason(
  reason: OutboxDlqNonReplayableReason | null | undefined,
): NonReplayableGuidance {
  if (!reason || !(reason in NON_REPLAYABLE_GUIDANCE)) {
    return NON_REPLAYABLE_GUIDANCE.UNKNOWN_EVENT_TYPE;
  }
  return NON_REPLAYABLE_GUIDANCE[reason];
}

export const OUTBOX_DLQ_STATE_LABELS: Record<OutboxDlqEventState, string> = {
  dead: "待处理死信",
  discarded: "已核销",
};

export function validateDiscardReason(reason: string): string | null {
  const trimmed = reason.trim();
  if (!trimmed) return "请填写核销原因（必填）。";
  if ([...trimmed].length > OUTBOX_DISCARD_REASON_MAX) {
    return `核销原因不能超过 ${OUTBOX_DISCARD_REASON_MAX} 个字符。`;
  }
  return null;
}

export function validateOutboxBulkSelection(
  eventIds: readonly string[],
): string | null {
  const unique = new Set(eventIds);
  if (eventIds.length === 0) return "请先勾选至少 1 条可重放的死信事件。";
  if (unique.size !== eventIds.length) {
    return "所选事件包含重复项，请刷新列表后重试。";
  }
  if (eventIds.length > OUTBOX_DLQ_BULK_MAX) {
    return `单次最多批量重放 ${OUTBOX_DLQ_BULK_MAX} 条事件（当前已选 ${eventIds.length} 条）。`;
  }
  return null;
}

export function describeOutboxBulkItemCode(
  code: string | null | undefined,
): string {
  switch (code) {
    case "OUTBOX_REPLAY_UNSUPPORTED_EVENT":
      return "该事件类型禁止原地重放";
    case "OUTBOX_EVENT_NOT_DEAD":
      return "事件已非待处理死信（可能已处理、已重放或已核销）";
    case "ARCHIVED":
      return "所属项目已归档，写操作被冻结";
    case "NOT_FOUND":
      return "事件不存在或不属于当前组织";
    default:
      return code ? `重放失败（${code}）` : "重放失败";
  }
}

export function describeOutboxDlqProblem(
  status: number,
  code?: string,
  nonReplayableReason?: OutboxDlqNonReplayableReason,
  pointer?: string,
): string {
  switch (code) {
    case "OUTBOX_REPLAY_UNSUPPORTED_EVENT": {
      const guide = describeNonReplayableReason(nonReplayableReason);
      return `${guide.reason}${guide.guidance}`;
    }
    case "OUTBOX_EVENT_NOT_DEAD":
      return "该事件当前不处于待处理死信状态（可能已处理、已被重放或已核销），请刷新列表（409）。";
    case "ARCHIVED":
      return "所属项目已归档：死信重放与核销操作均被冻结（409）。";
    case "IDEMPOTENCY_KEY_REUSED":
      return "幂等键冲突，请刷新后重试当前操作（409）。";
    case "IDEMPOTENCY_IN_PROGRESS":
      return "相同请求仍在处理中，请稍候再试（409）。";
    case "INVALID_CURSOR":
      return "分页游标已失效或与当前筛选不匹配，请回到第一页重新查询。";
    case "MALFORMED_REQUEST":
      return "请求参数或格式不被接受（400）。";
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录（401）。";
    case "FORBIDDEN":
      return "后台队列仅对组织管理员开放（403）。";
    case "NOT_FOUND":
      return "该死信事件不存在、已被其他管理员处理或已清理，正在刷新列表（404）。";
    case "VALIDATION_FAILED":
      switch (pointer) {
        case "/reason":
          return `核销原因不能为空且不能超过 ${OUTBOX_DISCARD_REASON_MAX} 个字符。`;
        case "/eventIds":
          return `批量重放一次需选择 1–${OUTBOX_DLQ_BULK_MAX} 条去重后的事件。`;
        case "/projectId":
          return "项目 ID 格式无效。";
        default:
          return "请求参数未通过校验，请检查后重试。";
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
      return "当前账号无权操作后台队列。";
    case 404:
      return "该死信事件不存在、已被其他管理员处理或已清理，正在刷新列表（404）。";
    case 409:
      return "事件状态冲突，未执行修改，请刷新后重试。";
    case 422:
      return "输入校验失败，请检查后重试。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

export class HttpOutboxDlqService implements OutboxDlqService {
  readonly demo = false;
  private readonly client: ManagedCoreClient;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.client = createManagedCoreClient({ baseUrl });
  }

  async list(
    organizationId: string,
    filter: OutboxDlqFilter = {},
    signal?: AbortSignal,
  ): Promise<OutboxDlqList> {
    const { data, error, response } = await this.client.GET(
      "/organizations/{organizationId}/outbox-dlq",
      {
        params: {
          path: { organizationId },
          query: {
            state: filter.state,
            projectId: filter.projectId || undefined,
            eventType: filter.eventType || undefined,
            targetKind: filter.targetKind || undefined,
            replayable: filter.replayable,
            from: filter.from || undefined,
            to: filter.to || undefined,
            cursor: filter.cursor || undefined,
            limit: filter.limit,
          },
        },
        signal,
      },
    );
    if (!response.ok) {
      throw new OutboxDlqError(response.status, problemOf(error));
    }
    if (!data || !Array.isArray(data.items)) {
      throw new Error("Invalid Outbox DLQ list response");
    }
    return data;
  }

  async replayEvent(
    organizationId: string,
    eventId: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<OutboxDlqReplayResult> {
    const { data, error, response } = await this.client.POST(
      "/organizations/{organizationId}/outbox-dlq/{eventId}/replay",
      {
        params: {
          path: { organizationId, eventId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        signal,
      },
    );
    if (!response.ok) {
      throw new OutboxDlqError(response.status, problemOf(error));
    }
    if (!data || typeof data.eventId !== "string") {
      throw new Error("Invalid Outbox DLQ replay response");
    }
    return data;
  }

  async bulkReplay(
    organizationId: string,
    eventIds: readonly string[],
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<OpsBulkResult> {
    const { data, error, response } = await this.client.POST(
      "/organizations/{organizationId}/outbox-dlq/bulk-replay",
      {
        params: {
          path: { organizationId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body: { eventIds: [...eventIds] },
        signal,
      },
    );
    if (!response.ok) {
      throw new OutboxDlqError(response.status, problemOf(error));
    }
    if (!data || !Array.isArray(data.items)) {
      throw new Error("Invalid Outbox DLQ bulk replay response");
    }
    return data;
  }

  async discardEvent(
    organizationId: string,
    eventId: string,
    reason: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<OutboxDlqReplayResult> {
    const { data, error, response } = await this.client.POST(
      "/organizations/{organizationId}/outbox-dlq/{eventId}/discard",
      {
        params: {
          path: { organizationId, eventId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body: { reason: reason.trim() },
        signal,
      },
    );
    if (!response.ok) {
      throw new OutboxDlqError(response.status, problemOf(error));
    }
    if (!data || typeof data.eventId !== "string") {
      throw new Error("Invalid Outbox DLQ discard response");
    }
    return data;
  }
}

export const httpOutboxDlqService = new HttpOutboxDlqService();
