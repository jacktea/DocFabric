import type {
  BulkClearField,
  BulkDocumentAction,
  BulkDocumentOperation,
  BulkDocumentOperationItem,
  BulkDocumentOperationResult,
} from "../../services/documentService.ts";
import type { DocumentItem } from "../../types.ts";

export const BULK_MAX_DOCUMENTS = 50;

export type BulkTriState = "keep" | "set" | "clear";

export interface BulkGovernanceDatesDraft {
  reviewMode: BulkTriState;
  reviewDate: string;
  expirationMode: BulkTriState;
  expirationDate: string;
}

export interface BulkAudienceDraft {
  audience: string;
  localeMode: "one" | "all";
  locale: string;
}

export interface BulkSubmitReviewDraft {
  locale: string;
  reviewerUserId: string;
}

export interface BulkFailure {
  documentId: string;
  title: string;
  locale?: string;
  status: number;
  code?: string;
  detail: string;
}

export const BULK_ACTION_LABELS: Record<BulkDocumentAction, string> = {
  assign_owner: "更改负责人",
  set_governance_dates: "设置治理日期",
  set_audience: "更改受众",
  move_to_node: "移动目录",
  submit_review: "批量提审",
  move_to_trash: "移入回收站",
};

export function validateBulkSelection(
  documentIds: readonly string[],
): string | null {
  const unique = new Set(documentIds);
  if (documentIds.length === 0) return "请先勾选至少 1 篇文档。";
  if (unique.size !== documentIds.length)
    return "所选文档包含重复项，请刷新后重试。";
  if (documentIds.length > BULK_MAX_DOCUMENTS) {
    return `单次最多批量操作 ${BULK_MAX_DOCUMENTS} 篇文档（当前已选 ${documentIds.length} 篇）。`;
  }
  return null;
}

export function moveTargetSpace(
  documents: readonly Pick<DocumentItem, "spaceId" | "spaceName">[],
):
  | { enabled: true; spaceId: string; spaceName: string }
  | { enabled: false; reason: string } {
  if (documents.length === 0) {
    return { enabled: false, reason: "请先勾选至少 1 篇文档。" };
  }
  const spaceIds = new Set(documents.map((doc) => doc.spaceId));
  if (spaceIds.size !== 1) {
    return {
      enabled: false,
      reason:
        "所选文档位于不同知识空间，移动目录仅支持同一知识空间内的文档；请缩小勾选范围。",
    };
  }
  const first = documents[0]!;
  return {
    enabled: true,
    spaceId: first.spaceId,
    spaceName: first.spaceName,
  };
}

export function buildAssignOwnerPayload(
  documentIds: readonly string[],
  ownerUserId: string | null,
): BulkDocumentOperation {
  if (ownerUserId) {
    return {
      action: "assign_owner",
      documentIds: [...documentIds],
      ownerUserId,
    };
  }
  return {
    action: "assign_owner",
    documentIds: [...documentIds],
    clearFields: ["owner_user_id"],
  };
}

const BUSINESS_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function buildGovernanceDatesPayload(
  documentIds: readonly string[],
  draft: BulkGovernanceDatesDraft,
): { payload?: BulkDocumentOperation; error?: string } {
  if (draft.reviewMode === "set" && !BUSINESS_DATE_RE.test(draft.reviewDate)) {
    return { error: "请为复审日选择有效日期。" };
  }
  if (
    draft.expirationMode === "set" &&
    !BUSINESS_DATE_RE.test(draft.expirationDate)
  ) {
    return { error: "请为过期日选择有效日期。" };
  }
  if (draft.reviewMode === "keep" && draft.expirationMode === "keep") {
    return { error: "请至少更新或清空一个治理日期。" };
  }
  const payload: BulkDocumentOperation = {
    action: "set_governance_dates",
    documentIds: [...documentIds],
  };
  const clearFields: BulkClearField[] = [];
  if (draft.reviewMode === "set") payload.reviewDate = draft.reviewDate;
  if (draft.reviewMode === "clear") clearFields.push("review_date");
  if (draft.expirationMode === "set") {
    payload.expirationDate = draft.expirationDate;
  }
  if (draft.expirationMode === "clear") {
    clearFields.push("expiration_date");
  }
  if (clearFields.length > 0) payload.clearFields = clearFields;
  return { payload };
}

const AUDIENCES = ["Public", "Customer", "Partner", "Internal", "Private"];

export function buildAudiencePayload(
  documentIds: readonly string[],
  draft: BulkAudienceDraft,
): { payload?: BulkDocumentOperation; error?: string } {
  if (!AUDIENCES.includes(draft.audience)) {
    return { error: "请选择目标受众。" };
  }
  if (draft.localeMode === "one" && !draft.locale.trim()) {
    return { error: "请选择要修改受众的目标语言。" };
  }
  const payload: BulkDocumentOperation = {
    action: "set_audience",
    documentIds: [...documentIds],
    audience: draft.audience as BulkDocumentOperation["audience"],
  };
  if (draft.localeMode === "all") payload.applyAllVariants = true;
  else payload.locale = draft.locale.trim();
  return { payload };
}

export function buildMoveToNodePayload(
  documentIds: readonly string[],
  targetParentNodeId: string | null,
): BulkDocumentOperation {
  return {
    action: "move_to_node",
    documentIds: [...documentIds],
    targetParentNodeId,
  };
}

export function buildSubmitReviewPayload(
  documentIds: readonly string[],
  draft: BulkSubmitReviewDraft,
): { payload?: BulkDocumentOperation; error?: string } {
  if (!draft.locale.trim()) {
    return { error: "请选择要提交审核的语言。" };
  }
  const payload: BulkDocumentOperation = {
    action: "submit_review",
    documentIds: [...documentIds],
    locale: draft.locale.trim(),
  };
  if (draft.reviewerUserId) payload.reviewerUserId = draft.reviewerUserId;
  return { payload };
}

export function buildMoveToTrashPayload(
  documentIds: readonly string[],
): BulkDocumentOperation {
  return { action: "move_to_trash", documentIds: [...documentIds] };
}

export function bulkItemFailureDetail(item: BulkDocumentOperationItem): string {
  switch (item.code) {
    case "NOT_FOUND":
      return "文档不存在或不可见（无权访问或跨项目）";
    case "FORBIDDEN":
      return "当前账号无权操作该文档";
    case "ARCHIVED":
      return "文档或目标语言已归档，整篇已跳过";
    case "NODE_IN_USE":
      return "文档正被活跃站点引用，已跳过且不会强制断开线上站点";
    case "EDITORIAL_CONFLICT":
      return "文档不在可提交审核状态（例如已在审核中）";
    case "IDEMPOTENCY_KEY_REUSED":
      return "请求标识已被不同内容使用，请重新提交";
    case "IDEMPOTENCY_IN_PROGRESS":
      return "同一请求正在处理中，请稍后核对结果";
    case "VALIDATION_FAILED":
      if (item.detail?.includes("document_kind_not_supported")) {
        return "文件文档不支持受众标签批量修改，已跳过";
      }
      return item.detail?.trim()
        ? `参数校验失败（${item.detail.trim()}）`
        : "参数校验失败，请检查所选目标（受限文档的审阅人可能无权）";
    case "ALREADY_IN_TRASH":
      return "文档已在回收站中";
    default:
      if (item.detail?.trim()) return item.detail.trim();
      if (item.code) return item.code;
      return `HTTP ${item.status}`;
  }
}

export function collectBulkFailures(
  result: BulkDocumentOperationResult,
  documents: readonly Pick<DocumentItem, "id" | "title">[],
): BulkFailure[] {
  const titles = new Map(documents.map((doc) => [doc.id, doc.title]));
  return result.items
    .filter((item) => !item.ok)
    .map((item) => ({
      documentId: item.documentId,
      title: titles.get(item.documentId) ?? item.documentId,
      ...(item.locale ? { locale: item.locale } : {}),
      status: item.status,
      ...(item.code ? { code: item.code } : {}),
      detail: bulkItemFailureDetail(item),
    }));
}

export function failedDocumentIds(
  result: BulkDocumentOperationResult,
): string[] {
  return result.items.filter((item) => !item.ok).map((item) => item.documentId);
}

export function bulkActionSummary(result: BulkDocumentOperationResult): string {
  return `「${BULK_ACTION_LABELS[result.action] ?? result.action}」完成：成功 ${result.succeeded} 篇，失败 ${result.failed} 篇。`;
}
