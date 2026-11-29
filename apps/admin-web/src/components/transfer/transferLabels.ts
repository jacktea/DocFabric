import type {
  ExportWarningCode,
  TransferJob,
  TransferJobStatus,
  TransferJobType,
} from "../../services/transferService.ts";
import type { StatusTone } from "../patterns/index.ts";

export function transferJobTypeLabel(jobType: TransferJobType): string {
  switch (jobType) {
    case "export_document_pdf":
      return "单篇 PDF 导出";
    case "export_space_pdf":
      return "整库 PDF 手册导出";
    case "export_space_docx_zip":
      return "整库 Word 压缩包导出";
    case "export_space_markdown_zip":
      return "整库 Markdown 压缩包导出";
    case "import_markdown_zip":
      return "Markdown ZIP 批量导入";
  }
}

export function transferJobStatusMeta(status: TransferJobStatus): {
  label: string;
  tone: StatusTone;
  dot: boolean;
} {
  switch (status) {
    case "pending_confirm":
      return { label: "待确认", tone: "warning", dot: true };
    case "queued":
      return { label: "排队中", tone: "info", dot: true };
    case "running":
      return { label: "生成中", tone: "info", dot: true };
    case "succeeded":
      return { label: "已完成", tone: "success", dot: true };
    case "failed":
      return { label: "失败", tone: "danger", dot: true };
    case "cancelled":
      return { label: "已取消", tone: "neutral", dot: false };
    case "expired":
      return { label: "已过期 (24h)", tone: "neutral", dot: false };
  }
}

export function exportWarningLabel(code: ExportWarningCode): string {
  switch (code) {
    case "missing_locale":
      return "缺少目标语种（已跳过）";
    case "no_approved_revision":
      return "尚无已批准修订（已跳过）";
    case "snippet_unavailable":
      return "片段引用不可用（已渲染占位）";
    case "document_ref_unavailable":
      return "跨文档引用不可用或无权（已渲染中性占位）";
    case "image_unavailable":
      return "部分图片素材不可用（已跳过）";
    case "table_merged_cells_flattened":
      return "含合并单元格的表格已按规范展平";
    case "math_degraded":
      return "部分复杂数学公式已降级为源码块";
    case "link_target_outside_scope":
      return "部分跨文档链接目标不在导出范围内（保留作者文字）";
    case "attachment_metadata_only":
      return "附件节点仅保留元数据卡片";
    case "filename_normalized":
      return "部分文件名已做跨平台字符规范化或重名去重";
  }
}

export function formatTransferByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function isTransferArtifactExpired(
  job: Pick<TransferJob, "status" | "expiresAt" | "artifact">,
  nowMs = Date.now(),
): boolean {
  if (job.status === "expired") return true;
  if (job.artifact && !job.artifact.downloadAvailable) return true;
  const deadline = Date.parse(job.expiresAt);
  if (Number.isFinite(deadline) && deadline <= nowMs) return true;
  return false;
}

export function formatRetentionRemaining(
  expiresAt: string,
  nowMs = Date.now(),
): string {
  const deadline = Date.parse(expiresAt);
  if (!Number.isFinite(deadline)) return "留存期 24 小时";
  const diffMs = deadline - nowMs;
  if (diffMs <= 0) return "已超过 24 小时留存期";
  const hours = Math.floor(diffMs / (60 * 60 * 1000));
  const mins = Math.floor((diffMs % (60 * 60 * 1000)) / (60 * 1000));
  if (hours >= 1) return `剩余留存 ${hours} 小时 ${mins} 分钟`;
  return `剩余留存 ${Math.max(1, mins)} 分钟`;
}

export function formatTransferFailureReason(
  job: Pick<TransferJob, "errorCode" | "errorMessage">,
): string {
  if (job.errorCode === "EXPORT_EMPTY_SCOPE") {
    return "所选范围内无可见可导出的文档（已批准修订为空、缺目标语种或内容为空）。";
  }
  if (job.errorCode === "EXPORT_RENDERER_UNAVAILABLE") {
    return "PDF 渲染引擎（Typst）不可用，请改用 Markdown / Word 导出或联系管理员。";
  }
  if (job.errorMessage && job.errorMessage.trim()) {
    return job.errorCode
      ? `${job.errorMessage}（${job.errorCode}）`
      : job.errorMessage;
  }
  if (job.errorCode) {
    return `导出失败（${job.errorCode}）`;
  }
  return "导出执行失败，请重试或查看服务端日志。";
}

export function canCancelTransferJob(job: TransferJob): boolean {
  return (
    job.status === "queued" ||
    job.status === "running" ||
    job.status === "pending_confirm"
  );
}

export function canDownloadTransferJob(
  job: TransferJob,
  nowMs = Date.now(),
): boolean {
  if (job.status !== "succeeded" || !job.artifact) return false;
  return !isTransferArtifactExpired(job, nowMs);
}
