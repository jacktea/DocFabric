import type {
  ExportWarningCode,
  ImportBlockingCode,
  ImportBlockingError,
  ImportWarningCode,
  TransferJob,
  TransferJobStatus,
  TransferJobType,
} from "../../services/transferService.ts";
import type { StatusTone } from "../patterns/index.ts";

export const IMPORT_WARNING_LABELS: Record<ImportWarningCode, string> = {
  html_stripped: "已移除不受支持的原始 HTML 标签",
  front_matter_removed: "已移除文档头部 Front Matter 元数据",
  style_ignored: "已忽略无法映射的文档内联样式",
  comment_removed: "已移除 Word 文档批注",
  tracked_changes_flattened: "已将修订追踪展平为最终文本",
  text_box_flattened: "已将浮动文本框展平为正文段落",
  header_footer_ignored: "已忽略页眉与页脚内容",
  macro_ignored: "已忽略文档宏或脚本内容",
  math_degraded: "复杂数学公式已降级为源码块",
  table_merged_cells_flattened: "复杂合并单元格已按规范展平",
  image_unavailable: "部分图片缺失或格式不受支持（已降级占位）",
  image_deduplicated: "图片内容命中项目素材库并自动去重复用",
  external_image_skipped: "已跳过外链图片转存并保留普通超链接",
  external_image_fetch_failed:
    "外链图片抓取失败或被安全策略拦截（已降级为超链接）",
  link_target_unresolved: "同包相对路径链接目标未找到（已降级为纯文本）",
  link_target_outside_archive: "链接指向压缩包外部路径（已降级保留文本）",
  path_normalized: "路径或文件名已做跨平台安全规范化",
  system_file_ignored: "已忽略系统隐藏文件（如 __MACOSX / .DS_Store）",
  empty_folder_skipped: "已跳过不包含有效文档的空目录",
  dangling_document_link_flattened: "部分指向外部缺失文档的链接已转为普通文本",
  unresolved_document_ref: "部分跨文档内容摘录在目标环境中未找到对应文档",
  unresolved_api_ref: "部分接口引用在目标环境中未找到对应接口定义",
  unresolved_mention: "部分成员提及在目标环境中未找到对应账号",
  unresolved_owner_cleared: "目标环境中不存在的负责人信息已自动置空",
  slug_disambiguated: "路径标识与已有内容冲突，已自动追加数字后缀避让",
  snippet_inline_expanded: "缺失的复用内容片段已按确认选择展开为普通正文块",
};

export function importWarningLabel(code: ImportWarningCode): string {
  return IMPORT_WARNING_LABELS[code] ?? code;
}

export function importBlockingCodeLabel(code: ImportBlockingCode): string {
  switch (code) {
    case "IMPORT_UNSUPPORTED_FORMAT":
      return "文件格式不受支持";
    case "IMPORT_ARCHIVE_UNSAFE":
      return "压缩包安全校验未通过";
    case "IMPORT_TREE_DEPTH_EXCEEDED":
      return "目录树深度超过 10 层上限";
    case "IMPORT_PREVIEW_EXPIRED":
      return "预检暂存已过期";
    case "IMPORT_PAYLOAD_TOO_LARGE":
      return "文件或解压体积超出限制";
    case "PACKAGE_INTEGRITY_FAILED":
      return "原生包内容完整性校验未通过";
    case "INVALID_PACKAGE_STRUCTURE":
      return "原生包目录或文件结构不合法";
    case "UNSUPPORTED_PACKAGE_VERSION":
      return "原生包版本高于当前系统支持范围，请先升级系统";
    case "INVALID_PACKAGE_KIND":
      return "原生包类型与当前导入入口不匹配";
    case "TRANSFER_LIMIT_EXCEEDED":
      return "导入规模超过系统允许的上限";
    case "SNIPPET_APPROVAL_FORBIDDEN":
      return "导入包含缺失的复用内容片段，需要审校员或管理员角色批准";
  }
}

export function formatImportBlockingError(err: ImportBlockingError): string {
  const title = importBlockingCodeLabel(err.code);
  const pathPart = err.path ? ` [${err.path}]` : "";
  return `${title}${pathPart}：${err.message}`;
}

export function transferJobTypeLabel(jobType: TransferJobType): string {
  switch (jobType) {
    case "export_document_pdf":
      return "单篇 PDF 导出";
    case "export_space_pdf":
      return "整库 PDF 手册导出";
    case "export_space_docx":
      return "整库单篇 Word 导出";
    case "export_space_docx_zip":
      return "整库 Word 压缩包导出";
    case "export_space_markdown_zip":
      return "整库 Markdown 压缩包导出";
    case "export_space_epub":
      return "整库 EPUB 电子书导出";
    case "export_space_native":
      return "整库 DocFabric 原生包导出";
    case "import_markdown_zip":
      return "Markdown ZIP 批量导入";
    case "import_space_native":
      return "DocFabric 原生包导入到当前空间";
    case "import_new_space_native":
      return "DocFabric 原生包导入为新知识空间";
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
    case "mermaid_degraded":
      return "部分 Mermaid 图表已降级为源码卡片";
    case "link_target_outside_scope":
      return "部分跨文档链接目标不在导出范围内（保留作者文字）";
    case "attachment_metadata_only":
      return "附件节点仅保留元数据卡片";
    case "filename_normalized":
      return "部分文件名已做跨平台字符规范化或重名去重";
    case "render_block_degraded":
      return "部分内容块因 PDF 排版兼容问题已简化展示";
    case "render_document_degraded":
      return "部分文档正文因 PDF 排版兼容问题已降级为纯文本展示";
    case "non_kdoc_skipped":
      return "已自动忽略文件或独立画板（不支持此导出格式）";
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
  job: Pick<TransferJob, "errorCode" | "errorMessage" | "skippedNonKdocCount">,
): string {
  if (job.errorCode === "EXPORT_EMPTY_SCOPE") {
    const skipped = job.skippedNonKdocCount ?? 0;
    if (skipped > 0) {
      return `所选范围内仅包含 ${skipped} 个文件或独立画板，暂无可导出的在线文档；如需无损迁移请改用 DocFabric 原生包（.dfpkg）。`;
    }
    return "所选范围内无可见可导出的文档（已批准修订为空、缺目标语种或内容为空）。";
  }
  if (job.errorCode === "EXPORT_RENDERER_UNAVAILABLE") {
    return "PDF 渲染引擎（Typst）不可用，请改用 Markdown / Word 导出或联系管理员。";
  }
  if (job.errorCode === "IMPORT_PREVIEW_EXPIRED") {
    return "批量导入预检暂存包已超过 1 小时留存期并被清理，请重新上传 ZIP 压缩包。";
  }
  if (job.errorCode === "IMPORT_ARCHIVE_UNSAFE") {
    return "压缩包未通过安全校验（路径穿越、体积或数量超限），请修正后重新导入。";
  }
  if (job.errorCode === "IMPORT_TREE_DEPTH_EXCEEDED") {
    return "目标目录加上压缩包内层级超过 10 层最大树深度限制。";
  }
  if (job.errorCode === "PACKAGE_INTEGRITY_FAILED") {
    return "DocFabric 原生包内容完整性校验未通过，请重新导出后再试。";
  }
  if (job.errorCode === "INVALID_PACKAGE_STRUCTURE") {
    return "DocFabric 原生包目录或文件结构不合法，请确认文件来源后重试。";
  }
  if (job.errorCode === "UNSUPPORTED_PACKAGE_VERSION") {
    return "DocFabric 原生包版本高于当前系统支持范围，请先升级系统。";
  }
  if (job.errorCode === "INVALID_PACKAGE_KIND") {
    return "原生包类型与当前导入入口不匹配，请更换对应的导入入口。";
  }
  if (job.errorCode === "TRANSFER_LIMIT_EXCEEDED") {
    return "导入规模超过系统允许的上限，请拆分后分批导入。";
  }
  if (job.errorCode === "SNIPPET_APPROVAL_FORBIDDEN") {
    return "包含当前角色无法批准的复用内容片段，请由审校员或管理员批准，或选择展开为普通正文后重试。";
  }
  if (job.errorCode === "IMPORT_JOB_INTERRUPTED") {
    return "批量导入任务在执行期间中断，请检查后重新导入。";
  }
  if (job.errorCode === "ARCHIVED") {
    return "所属项目或知识空间已归档，无法继续执行导入写入。";
  }
  if (job.errorMessage && job.errorMessage.trim()) {
    return job.errorCode
      ? `${job.errorMessage}（${job.errorCode}）`
      : job.errorMessage;
  }
  if (job.errorCode) {
    return `任务失败（${job.errorCode}）`;
  }
  return "任务执行失败，请重试或查看服务端日志。";
}

export function canCancelTransferJob(job: TransferJob): boolean {
  return (
    job.status === "queued" ||
    job.status === "running" ||
    job.status === "pending_confirm"
  );
}

/** Only a terminal record (never one the Worker still updates) can be deleted. */
export function canDeleteTransferJob(job: TransferJob): boolean {
  return (
    job.status === "succeeded" ||
    job.status === "failed" ||
    job.status === "cancelled" ||
    job.status === "expired"
  );
}

export function canDownloadTransferJob(
  job: TransferJob,
  nowMs = Date.now(),
): boolean {
  if (job.status !== "succeeded" || !job.artifact) return false;
  return !isTransferArtifactExpired(job, nowMs);
}
