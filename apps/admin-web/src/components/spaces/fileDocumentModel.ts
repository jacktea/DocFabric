import type { DocumentKind, SpaceTreeNodeItem } from "../../types.ts";

export const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024; // 100 MiB
export const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024; // 2 MiB

export const DEFAULT_BLOCKED_FILE_EXTENSIONS = [
  ".exe",
  ".msi",
  ".bat",
  ".cmd",
  ".com",
  ".scr",
  ".sh",
  ".dll",
  ".so",
  ".dylib",
] as const;

const WORD_EXTS = new Set([".doc", ".docx", ".rtf", ".odt"]);
const EXCEL_EXTS = new Set([".xls", ".xlsx", ".csv", ".ods"]);
const PPT_EXTS = new Set([".ppt", ".pptx", ".key", ".odp"]);
const IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".bmp",
  ".avif",
]);
const TEXT_EXTS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".html",
  ".htm",
  ".css",
  ".js",
  ".ts",
  ".sql",
  ".log",
  ".ini",
  ".conf",
]);

export function fileExtensionOf(filename: string): string {
  const clean = filename.trim().split(/[\\/]/).pop() ?? "";
  const idx = clean.lastIndexOf(".");
  if (idx <= 0 || idx === clean.length - 1) return "";
  return clean.slice(idx).toLowerCase();
}

export function defaultTitleFromFilename(filename: string): string {
  const clean = (filename.trim().split(/[\\/]/).pop() ?? "").trim();
  const ext = fileExtensionOf(clean);
  const base = ext ? clean.slice(0, -ext.length).trim() : clean;
  return (base || clean || "未命名文件").slice(0, 200);
}

export function isBlockedFileExtension(
  filename: string,
  blocked: readonly string[] = DEFAULT_BLOCKED_FILE_EXTENSIONS,
): boolean {
  const ext = fileExtensionOf(filename);
  if (!ext) return false;
  return blocked.includes(ext);
}

export function isFileConvertibleToKdoc(extension: string): boolean {
  const ext = extension.trim().toLowerCase();
  return ext === ".docx" || ext === ".md";
}

export function resolveFileIconName(extension: string): string {
  const ext = extension.trim().toLowerCase();
  if (ext === ".pdf") return "picture_as_pdf";
  if (WORD_EXTS.has(ext)) return "description";
  if (EXCEL_EXTS.has(ext)) return "table_chart";
  if (PPT_EXTS.has(ext)) return "slideshow";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (TEXT_EXTS.has(ext)) return "code";
  return "attach_file";
}

export function resolveTreeNodeIconName(
  node: Pick<SpaceTreeNodeItem, "kind" | "documentKind" | "file">,
  isExpanded: boolean,
): string {
  if (node.kind === "folder") {
    return isExpanded ? "folder_open" : "folder";
  }
  if (node.documentKind === "board") {
    return "drawing";
  }
  if (node.documentKind === "file") {
    return resolveFileIconName(node.file?.extension ?? "");
  }
  return "article";
}

export function resolveNodeKindLabel(
  node: Pick<SpaceTreeNodeItem, "kind" | "documentKind" | "file">,
): string {
  if (node.kind === "folder") return "文件夹";
  if (node.documentKind === "board") return "画板";
  if (node.documentKind === "file") {
    return resolveFileTypeLabel(node.file?.extension ?? "");
  }
  return "文档";
}

export function resolveFileTypeLabel(extension: string): string {
  const ext = extension.trim().toLowerCase();
  if (ext === ".pdf") return "PDF 文档";
  if (ext === ".doc" || ext === ".docx") return "Word 文档";
  if (ext === ".xls" || ext === ".xlsx" || ext === ".csv") return "Excel 表格";
  if (ext === ".ppt" || ext === ".pptx" || ext === ".key")
    return "PowerPoint 演示文稿";
  if (ext === ".md" || ext === ".markdown") return "Markdown 文件";
  if (ext === ".txt") return "纯文本文件";
  if (ext === ".xmind") return "XMind 思维导图";
  if (ext === ".vsdx" || ext === ".drawio") return "流程图文件";
  if (IMAGE_EXTS.has(ext)) return "图片文件";
  if (ext === ".zip" || ext === ".tar" || ext === ".gz" || ext === ".7z")
    return "压缩包";
  if (ext) return `${ext.slice(1).toUpperCase()} 文件`;
  return "通用文件";
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const val = (bytes / 1024).toFixed(1).replace(/\.0$/, "");
    return `${val} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    const val = (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "");
    return `${val} MB`;
  }
  const val = (bytes / (1024 * 1024 * 1024)).toFixed(2).replace(/\.00$/, "");
  return `${val} GB`;
}

export function validateUploadCandidate(
  file: { name: string; size: number },
  maxBytes: number = DEFAULT_MAX_FILE_BYTES,
): string | null {
  if (file.size <= 0) {
    return "文件内容为空，无法上传";
  }
  if (isBlockedFileExtension(file.name)) {
    const ext = fileExtensionOf(file.name);
    return `出于安全考虑，不允许上传 ${ext} 可执行或脚本文件`;
  }
  if (file.size > maxBytes) {
    return `文件大小（${formatFileSize(file.size)}）超过当前上限 ${formatFileSize(maxBytes)}，请压缩或拆分后重试`;
  }
  return null;
}

export function buildFileContentUrl(
  documentId: string,
  options: {
    version?: number;
    download?: boolean;
    disposition?: "inline" | "attachment";
  } = {},
  baseUrl = "/api/v1",
): string {
  const params = new URLSearchParams();
  if (options.version && options.version >= 1) {
    params.set("version", String(options.version));
  }
  if (options.download) {
    params.set("download", "true");
  }
  if (options.disposition) {
    params.set("disposition", options.disposition);
  }
  const qs = params.toString();
  return `${baseUrl}/documents/${encodeURIComponent(documentId)}/file/content${qs ? `?${qs}` : ""}`;
}

export type TextPreviewValidationResult =
  { ok: true; text: string } | { ok: false; reason: string };

/**
 * Guard client-side text preview rendering against oversized or binary/non-UTF-8
 * payloads. Mirrors the server-side 2 MiB UTF-8 safety rule.
 */
export function validateTextPreviewPayload(
  bytes: Uint8Array,
): TextPreviewValidationResult {
  if (bytes.byteLength === 0) {
    return { ok: true, text: "" };
  }
  if (bytes.byteLength > MAX_TEXT_PREVIEW_BYTES) {
    return {
      ok: false,
      reason: "文件超过 2 MB 在线预览上限，请下载后使用本地编辑器打开。",
    };
  }
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0 || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d)) {
      return {
        ok: false,
        reason: "文件包含二进制控制字符，已切换为仅下载模式。",
      };
    }
  }
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    return { ok: true, text: decoder.decode(bytes) };
  } catch {
    return {
      ok: false,
      reason: "文件不是有效的 UTF-8 文本编码，已切换为仅下载模式。",
    };
  }
}

export function isNonKdocDocumentKind(kind?: DocumentKind): boolean {
  return kind === "file" || kind === "board";
}

export const MAX_FILE_VERSION_NOTE_LENGTH = 500;

export function isFileExtensionChanged(
  previousExtOrFilename: string,
  nextFilename: string,
): boolean {
  const prev = previousExtOrFilename.startsWith(".")
    ? previousExtOrFilename.trim().toLowerCase()
    : fileExtensionOf(previousExtOrFilename);
  const next = fileExtensionOf(nextFilename);
  return prev !== next;
}

export function validateFileVersionNote(note: string): string | null {
  if ([...note.trim()].length > MAX_FILE_VERSION_NOTE_LENGTH) {
    return `版本说明不能超过 ${MAX_FILE_VERSION_NOTE_LENGTH} 个字符`;
  }
  return null;
}

export interface FileVersionMetadataComparable {
  version: number;
  originalFilename: string;
  extension: string;
  byteSize: number;
  sha256: string;
  note: string;
}

export interface FileVersionDiffRow {
  field: "originalFilename" | "extension" | "byteSize" | "sha256" | "note";
  label: string;
  previous: string;
  current: string;
  changed: boolean;
}

export function diffFileVersionMetadata(
  candidate: FileVersionMetadataComparable,
  baseline: FileVersionMetadataComparable | null,
): FileVersionDiffRow[] {
  const fmt = (value: string | undefined | null, fallback = "（无）") =>
    value && value.trim().length > 0 ? value : fallback;
  return [
    {
      field: "originalFilename",
      label: "原始文件名",
      previous: baseline ? baseline.originalFilename : "—（首次提交）",
      current: candidate.originalFilename,
      changed: baseline
        ? baseline.originalFilename !== candidate.originalFilename
        : true,
    },
    {
      field: "extension",
      label: "文件扩展名",
      previous: baseline ? baseline.extension || "（无）" : "—",
      current: candidate.extension || "（无）",
      changed: baseline ? baseline.extension !== candidate.extension : false,
    },
    {
      field: "byteSize",
      label: "文件大小",
      previous: baseline ? formatFileSize(baseline.byteSize) : "—",
      current: formatFileSize(candidate.byteSize),
      changed: baseline ? baseline.byteSize !== candidate.byteSize : true,
    },
    {
      field: "sha256",
      label: "校验指纹（SHA-256）",
      previous: baseline ? baseline.sha256 : "—",
      current: candidate.sha256,
      changed: baseline ? baseline.sha256 !== candidate.sha256 : true,
    },
    {
      field: "note",
      label: "版本说明",
      previous: baseline ? fmt(baseline.note) : "—",
      current: fmt(candidate.note),
      changed: baseline
        ? baseline.note !== candidate.note
        : candidate.note.length > 0,
    },
  ];
}

export function shortSha256(sha: string): string {
  if (!sha || sha.length <= 16) return sha;
  return `${sha.slice(0, 8)}…${sha.slice(-8)}`;
}

export function isWholeDocumentOnlyTarget(
  documentKind?: DocumentKind,
): boolean {
  return documentKind === "file" || documentKind === "board";
}

export function filterKdocDocuments<T extends { documentKind?: DocumentKind }>(
  items: readonly T[],
): T[] {
  return items.filter(
    (item) => !item.documentKind || item.documentKind === "kdoc",
  );
}

export function filterReferenceCandidatesByMode<
  T extends { documentKind?: DocumentKind },
>(items: readonly T[], allowWholeDocument: boolean): T[] {
  if (allowWholeDocument) return [...items];
  return filterKdocDocuments(items);
}
