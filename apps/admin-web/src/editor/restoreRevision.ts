import { hasRetiredAssetIssue, retiredAssetMessage } from "../services/http.ts";

/**
 * Shared error copy for restoring an immutable Revision into the mutable
 * WorkingCopy draft. Kept in a plain module so the mapping is unit-testable
 * without a DOM.
 */
export function formatRestoreRevisionError(err: unknown): string {
  const status = (err as { status?: number } | null)?.status;
  const body =
    (err as { body?: unknown; problem?: unknown } | null)?.body ??
    (err as { problem?: unknown } | null)?.problem;
  if (hasRetiredAssetIssue(body)) {
    return retiredAssetMessage;
  }
  if (status === 409 || status === 412) {
    return "当前草稿或批准基线已被并发修改（409/412），请关闭后先比较或刷新服务器草稿。";
  }
  if (status === 422) {
    return "该历史修订包含已失效的引用或素材（422），无法直接还原为草稿；可先「查看全文」复制所需内容。";
  }
  return err instanceof Error ? err.message : "还原修订到草稿失败";
}
