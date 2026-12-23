// Shared helpers for frozen file/board resource delivery, security headers,
// and RFC 9110 single-range byte serving across public and restricted modes.
// Pure and Node/DOM-free so middleware, loaders, Astro templates, and tests
// share one contract.
import type {
  FilePreviewKind,
  PublicationBoardDocument,
  PublicationFileDocument,
  PublicationManifest,
} from "../types";

export const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024; // 2 MiB

export const FORCE_ATTACHMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  ".html",
  ".htm",
  ".xhtml",
  ".xml",
  ".js",
  ".mjs",
  ".cjs",
]);

export interface ParsedByteRange {
  start: number;
  end: number;
}

export type ByteRangeParseResult =
  | { kind: "none" }
  | { kind: "range"; range: ParsedByteRange }
  | { kind: "unsatisfiable" };

/**
 * Parse a single RFC 9110 `bytes=` Range header against a known total byte size.
 * Multi-range requests, non-bytes units, empty totals, and out-of-bounds spans
 * return `unsatisfiable` so callers answer `416 Range Not Satisfiable`.
 */
export function parseSingleByteRangeHeader(
  header: string | null | undefined,
  total: number,
): ByteRangeParseResult {
  const trimmed = (header ?? "").trim();
  if (!trimmed) return { kind: "none" };
  if (!trimmed.startsWith("bytes=")) return { kind: "unsatisfiable" };
  const spec = trimmed.slice("bytes=".length).trim();
  if (!spec || spec.includes(",")) return { kind: "unsatisfiable" };
  const dash = spec.indexOf("-");
  if (dash < 0 || !Number.isInteger(total) || total <= 0) {
    return { kind: "unsatisfiable" };
  }
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();
  if (!startStr && !endStr) return { kind: "unsatisfiable" };
  if (!startStr) {
    if (!/^\d+$/.test(endStr)) return { kind: "unsatisfiable" };
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { kind: "unsatisfiable" };
    }
    return {
      kind: "range",
      range: { start: Math.max(0, total - suffix), end: total - 1 },
    };
  }
  if (!/^\d+$/.test(startStr)) return { kind: "unsatisfiable" };
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= total) {
    return { kind: "unsatisfiable" };
  }
  if (!endStr) {
    return { kind: "range", range: { start, end: total - 1 } };
  }
  if (!/^\d+$/.test(endStr)) return { kind: "unsatisfiable" };
  const rawEnd = Number(endStr);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) {
    return { kind: "unsatisfiable" };
  }
  return {
    kind: "range",
    range: { start, end: Math.min(rawEnd, total - 1) },
  };
}

export function normalizeExtension(
  extension: string | null | undefined,
  filename?: string | null,
): string {
  const raw = (extension ?? "").trim().toLowerCase();
  if (raw) return raw.startsWith(".") ? raw : `.${raw}`;
  const name = (filename ?? "").trim().toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot) : "";
}

export function isForceAttachmentExtension(
  extension: string | null | undefined,
  filename?: string | null,
): boolean {
  return FORCE_ATTACHMENT_EXTENSIONS.has(
    normalizeExtension(extension, filename),
  );
}

export function attachmentContentDisposition(filename: string): string {
  const cleaned = (filename || "download")
    .replaceAll("\\", "/")
    .split("/")
    .pop()!
    .replace(/[\x00\r\n]/g, "")
    .trim();
  const safe = cleaned && cleaned !== "." ? cleaned : "download";
  let ascii = "";
  for (const ch of safe) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code >= 0x20 &&
      code <= 0x7e &&
      ch !== '"' &&
      ch !== "\\" &&
      ch !== ";"
    ) {
      ascii += ch;
    } else {
      ascii += "_";
    }
  }
  const safeExt = normalizeExtension(undefined, safe);
  const safeFallbackExt = /^\.[a-z0-9]{1,31}$/.test(safeExt) ? safeExt : "";
  const rawFallback = ascii.trim();
  const asciiBase = safeFallbackExt
    ? rawFallback.slice(0, rawFallback.length - safeFallbackExt.length)
    : rawFallback;
  const fallback = asciiBase.replace(/^[_.\s]+$/, "")
    ? rawFallback
    : `download${safeFallbackExt}`;
  const encoded = encodeURIComponent(safe);
  return `attachment; filename="${fallback.slice(0, 200)}"; filename*=UTF-8''${encoded}`;
}

export interface ManifestResourceMeta {
  kind: "file" | "board_svg" | "board_png";
  filename: string;
  extension: string;
  mediaType: string;
  previewKind?: FilePreviewKind;
}

export function lookupManifestResourceMeta(
  manifest: PublicationManifest | null | undefined,
  resourcePath: string,
): ManifestResourceMeta | null {
  if (!manifest || manifest.version !== 3) return null;
  if (Array.isArray(manifest.files)) {
    for (const file of manifest.files) {
      if (file.resource?.path === resourcePath) {
        return {
          kind: "file",
          filename: file.originalFilename || file.title || "download",
          extension: normalizeExtension(file.extension, file.originalFilename),
          mediaType: file.mediaType || file.resource.mediaType,
          previewKind: file.previewKind,
        };
      }
    }
  }
  if (Array.isArray(manifest.boards)) {
    for (const board of manifest.boards) {
      const safeTitle = (board.title || "board").trim() || "board";
      if (board.svg?.path === resourcePath) {
        return {
          kind: "board_svg",
          filename: safeTitle.toLowerCase().endsWith(".svg")
            ? safeTitle
            : `${safeTitle}.svg`,
          extension: ".svg",
          mediaType: "image/svg+xml",
        };
      }
      if (board.png?.path === resourcePath) {
        return {
          kind: "board_png",
          filename: safeTitle.toLowerCase().endsWith(".png")
            ? safeTitle
            : `${safeTitle}.png`,
          extension: ".png",
          mediaType: board.png.mediaType || "image/png",
        };
      }
    }
  }
  return null;
}

export interface ResourceSecurityHeaderOptions {
  mediaType: string;
  filename?: string;
  extension?: string;
  previewKind?: FilePreviewKind;
  forceDownload?: boolean;
  isFile?: boolean;
  isBoardAsset?: boolean;
}

/**
 * Compute authoritative response headers for served publication resources.
 * Non-previewable files, active web/script types (HTML/XHTML/XML/JS), and
 * explicit `?download=1` requests always receive `Content-Disposition:
 * attachment`, `X-Content-Type-Options: nosniff`, and
 * `Content-Security-Policy: sandbox`.
 */
export function buildResourceSecurityHeaders(
  options: ResourceSecurityHeaderOptions,
): Record<string, string> {
  const ext = normalizeExtension(options.extension, options.filename);
  const mustAttach =
    options.forceDownload === true ||
    isForceAttachmentExtension(ext, options.filename) ||
    (options.isFile === true && options.previewKind === "download");

  const headers: Record<string, string> = {
    "x-content-type-options": "nosniff",
  };
  if (mustAttach) {
    headers["content-type"] =
      options.isFile || isForceAttachmentExtension(ext, options.filename)
        ? "application/octet-stream"
        : options.mediaType || "application/octet-stream";
    headers["content-disposition"] = attachmentContentDisposition(
      options.filename || "download",
    );
    headers["content-security-policy"] = "sandbox";
    return headers;
  }
  if (options.isFile && options.previewKind === "text") {
    headers["content-type"] = "text/plain; charset=utf-8";
    headers["content-security-policy"] = "sandbox";
    return headers;
  }
  headers["content-type"] = options.mediaType || "application/octet-stream";
  if (
    options.isFile ||
    options.isBoardAsset ||
    headers["content-type"].toLowerCase().startsWith("image/svg+xml")
  ) {
    headers["content-security-policy"] = "sandbox";
  }
  return headers;
}

export function formatFileByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const formatted =
    value >= 100
      ? value.toFixed(0)
      : value >= 10
        ? value.toFixed(1)
        : value.toFixed(2);
  return `${formatted.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "")} ${units[unitIdx]}`;
}

export function fileTypeIconLabel(
  file: Pick<PublicationFileDocument, "extension" | "previewKind">,
): string {
  const ext = normalizeExtension(file.extension);
  if (file.previewKind === "pdf" || ext === ".pdf") return "PDF";
  if (ext === ".doc" || ext === ".docx") return "DOC";
  if (ext === ".xls" || ext === ".xlsx" || ext === ".csv") return "XLS";
  if (ext === ".ppt" || ext === ".pptx" || ext === ".key") return "PPT";
  if (ext === ".zip" || ext === ".tar" || ext === ".gz" || ext === ".7z") {
    return "ZIP";
  }
  if (file.previewKind === "image") return "IMG";
  if (file.previewKind === "text") return "TXT";
  return ext ? ext.slice(1, 5).toUpperCase() : "FILE";
}

export function isSameLocaleBoard(
  board: PublicationBoardDocument,
  locale: string,
): boolean {
  return board.locale.target === locale;
}

export function appendDownloadQuery(url: string): string {
  return url.includes("?") ? `${url}&download=1` : `${url}?download=1`;
}
