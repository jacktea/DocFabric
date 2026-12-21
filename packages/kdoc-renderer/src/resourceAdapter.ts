// Framework-agnostic external resource adapter contract and built-in
// strategies (ADR-066 §D4). Zero React, zero Tiptap runtime dependencies.

import type { KdocApiRefResolution } from "./context.ts";

export type KdocImageSourceMode = "asset-only" | "external-allowed";

export const MAX_HOST_UPLOAD_BYTES = 8 * 1024 * 1024;
export const DEFAULT_INLINE_BASE64_MAX_BYTES = 2 * 1024 * 1024;

export const ALLOWED_INLINE_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);

export interface KdocImageRef {
  assetId?: string;
  assetVersion?: number;
  src?: string;
  altText?: string;
}

export interface KdocResolvedImage {
  status: "ready" | "unavailable" | "denied" | "failed";
  src?: string;
  altText?: string;
  name?: string;
  mediaType?: string;
  width?: number;
  height?: number;
  release?: () => void;
}

export interface KdocUploadContext {
  blockId?: string;
  altText?: string;
  purpose?: "image" | "attachment";
}

export interface KdocUploadedImage {
  assetId?: string;
  assetVersion?: number;
  src?: string;
  altText?: string;
  mediaType?: string;
  width?: number;
  height?: number;
}

export interface KdocAttachmentRef {
  assetId: string;
  assetVersion?: number;
}

export interface KdocResolvedAttachment {
  name: string;
  mediaType?: string;
  byteSize?: number;
  href?: string;
  release?: () => void;
}

export interface KdocImageSrcPolicy {
  /** 仅放行回环地址（127.0.0.1 / [::1] / localhost）的 http:// 图片地址，默认 false。 */
  allowLoopbackHttp?: boolean;
  /** 显式放行的图片协议白名单（如 ["mygo"]，不含冒号、不区分大小写）；永远拦截 javascript/vbscript/file。 */
  allowedImageSchemes?: readonly string[];
}

export interface KdocResourceAdapter extends KdocImageSrcPolicy {
  /** 图片来源策略：DocFabric Core 强制 "asset-only"；外部集成可选 "external-allowed"。 */
  imageSourceMode?: KdocImageSourceMode;
  resolveImage(
    ref: KdocImageRef,
    signal?: AbortSignal,
  ): KdocResolvedImage | Promise<KdocResolvedImage>;
  uploadImage?(
    file: File,
    contextOrSignal?: KdocUploadContext | AbortSignal,
    signal?: AbortSignal,
  ): Promise<KdocUploadedImage>;
  importExternalImage?(
    input: { url: string; altText?: string },
    signal?: AbortSignal,
  ): Promise<KdocUploadedImage | null>;
  resolveAttachment?(
    ref: KdocAttachmentRef,
    signal?: AbortSignal,
  ): KdocResolvedAttachment | null | Promise<KdocResolvedAttachment | null>;
  resolveDocumentTitle?(
    documentId: string,
    locale: string,
  ): Promise<{ title: string } | null>;
  resolveSnippet?(
    snippetId: string,
    locale: string,
    revision: number,
  ): Promise<{ name?: string; body: { content: unknown[] } } | null>;
  resolveDrawing?(
    drawingId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<{ src: string; title?: string; release?: () => void } | null>;
  resolveApiRef?(
    apiDefinitionId: string,
    operationId: string,
  ): KdocApiRefResolution | null | Promise<KdocApiRefResolution | null>;
}

export interface ExternalImageSrcValidationOptions extends KdocImageSrcPolicy {
  allowHttp?: boolean;
  allowRelative?: boolean;
  allowDataUrl?: boolean;
  allowBlobUrl?: boolean;
  allowSvg?: boolean;
  maxDataBytes?: number;
  allowedDataMimeTypes?: ReadonlySet<string>;
}

export interface InlineImageDataUrlValidationOptions {
  maxBytes?: number;
  allowSvg?: boolean;
  allowedMimeTypes?: ReadonlySet<string>;
}

export type InlineImageDataUrlResult =
  | {
      ok: true;
      mediaType: string;
      byteSize: number;
      normalized: string;
    }
  | {
      ok: false;
      reason: string;
    };

function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  if (typeof DOMException !== "undefined") {
    return new DOMException(
      typeof reason === "string" && reason
        ? reason
        : "The operation was aborted",
      "AbortError",
    );
  }
  const err = new Error(
    typeof reason === "string" && reason ? reason : "The operation was aborted",
  );
  err.name = "AbortError";
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortError(signal);
  }
}

function isAbortSignalLike(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    "aborted" in value &&
    typeof (value as AbortSignal).aborted === "boolean" &&
    typeof (value as AbortSignal).addEventListener === "function"
  );
}

function normalizeUploadArgs(
  contextOrSignal?: KdocUploadContext | AbortSignal,
  explicitSignal?: AbortSignal,
): { context: KdocUploadContext; signal?: AbortSignal } {
  if (isAbortSignalLike(contextOrSignal)) {
    return { context: {}, signal: explicitSignal ?? contextOrSignal };
  }
  return { context: contextOrSignal ?? {}, signal: explicitSignal };
}

function normalizeImageMime(raw: string): string {
  const base = raw.toLowerCase().split(";")[0]?.trim() ?? "";
  return base === "image/jpg" ? "image/jpeg" : base;
}

function extensionToImageMime(fileName: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  switch (match?.[1]?.toLowerCase()) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "svg":
      return "image/svg+xml";
    default:
      return "";
  }
}

function base64ByteLength(payload: string): number | null {
  const compact = payload.replace(/\s+/g, "");
  if (!compact || compact.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null;
  const padding = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
  return (compact.length * 3) / 4 - padding;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function decodeBase64ToBytes(content: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(content, "base64"));
  }
  const binary = atob(content);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * 校验并归一化内联 `data:image/*` Base64 URL。
 * 默认仅允许光栅图片（`png/jpeg/gif/webp/avif`）、拒绝 `image/svg+xml`、默认上限 2 MiB。
 */
export function isSafeInlineImageDataUrl(
  raw: unknown,
  options: InlineImageDataUrlValidationOptions = {},
): InlineImageDataUrlResult {
  if (typeof raw !== "string") {
    return { ok: false, reason: "Data URL must be a string" };
  }
  const trimmed = raw.trim();
  const comma = trimmed.indexOf(",");
  if (comma === -1 || !/^data:/i.test(trimmed)) {
    return { ok: false, reason: "Not a valid data URL" };
  }
  const meta = trimmed.slice(5, comma);
  const payload = trimmed.slice(comma + 1);
  const parts = meta.split(";").map((p) => p.trim());
  const mediaType = normalizeImageMime(parts[0] ?? "");
  if (!mediaType.startsWith("image/")) {
    return {
      ok: false,
      reason: `Unsupported data URL media type: ${mediaType || "unknown"}`,
    };
  }
  const allowSvg = options.allowSvg === true;
  if (mediaType === "image/svg+xml" && !allowSvg) {
    return { ok: false, reason: "SVG data URLs are disabled by default" };
  }
  const allowed = options.allowedMimeTypes
    ? new Set(Array.from(options.allowedMimeTypes, normalizeImageMime))
    : new Set(ALLOWED_INLINE_IMAGE_MIME_TYPES);
  if (allowSvg) allowed.add("image/svg+xml");
  if (!allowed.has(mediaType)) {
    return { ok: false, reason: `Disallowed image media type: ${mediaType}` };
  }
  const isBase64 = parts
    .slice(1)
    .some((part) => part.toLowerCase() === "base64");
  if (!isBase64) {
    return {
      ok: false,
      reason: "Inline image data URL must be base64-encoded",
    };
  }
  const compactPayload = payload.replace(/\s+/g, "");
  const byteSize = base64ByteLength(compactPayload);
  if (byteSize === null || byteSize <= 0) {
    return { ok: false, reason: "Invalid or empty base64 image payload" };
  }
  const maxBytes = options.maxBytes ?? DEFAULT_INLINE_BASE64_MAX_BYTES;
  if (byteSize > maxBytes) {
    return {
      ok: false,
      reason: `Inline base64 image exceeds limit (${byteSize} > ${maxBytes} bytes)`,
    };
  }
  return {
    ok: true,
    mediaType,
    byteSize,
    normalized: `data:${mediaType};base64,${compactPayload}`,
  };
}

// Spec §2.5 only mandates hard-blocking javascript:/vbscript:/file:. Any
// other scheme (including http/https/data/blob/about/filesystem) is allowed
// when the caller explicitly lists it in `allowedImageSchemes`.
const FORBIDDEN_IMAGE_SCHEMES: ReadonlySet<string> = new Set([
  "javascript",
  "vbscript",
  "file",
]);

const CUSTOM_SCHEME_RE = /^[a-z][a-z0-9+.-]*$/;

/**
 * 严格判定主机名是否为回环地址：仅匹配 `localhost`、`127.0.0.1`、`[::1]`、`::1`。
 */
export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "[::1]" ||
    lower === "::1"
  );
}

function normalizeAllowedImageSchemes(
  schemes?: readonly string[],
): ReadonlySet<string> {
  const allowed = new Set<string>();
  if (!schemes || schemes.length === 0) return allowed;
  for (const raw of schemes) {
    if (typeof raw !== "string") continue;
    const normalized = raw.trim().replace(/:$/, "").toLowerCase();
    if (!CUSTOM_SCHEME_RE.test(normalized)) continue;
    if (FORBIDDEN_IMAGE_SCHEMES.has(normalized)) continue;
    allowed.add(normalized);
  }
  return allowed;
}

/**
 * 按优先级（靠前来源优先）合并图片协议白名单策略。
 */
export function resolveImageSrcPolicy(
  ...sources: Array<KdocImageSrcPolicy | null | undefined>
): KdocImageSrcPolicy {
  let allowLoopbackHttp: boolean | undefined;
  let allowedImageSchemes: readonly string[] | undefined;
  for (const src of sources) {
    if (!src) continue;
    if (
      allowLoopbackHttp === undefined &&
      src.allowLoopbackHttp !== undefined
    ) {
      allowLoopbackHttp = src.allowLoopbackHttp;
    }
    if (
      allowedImageSchemes === undefined &&
      src.allowedImageSchemes !== undefined
    ) {
      allowedImageSchemes = src.allowedImageSchemes;
    }
  }
  return {
    ...(allowLoopbackHttp !== undefined ? { allowLoopbackHttp } : {}),
    ...(allowedImageSchemes !== undefined ? { allowedImageSchemes } : {}),
  };
}

/**
 * 校验外部图片 `src` 是否满足安全协议与 SVG 防护规则。
 * 拒绝 `javascript:`、`vbscript:`、`file:`、控制字符及未显式允许的 `http:`/相对路径/自定义协议/SVG。
 */
export function isSafeExternalImageSrc(
  raw: unknown,
  options: ExternalImageSrcValidationOptions = {},
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\x00-\x1f\x7f\s<>\\"]/.test(trimmed)) return null;
  const allowedSchemes = normalizeAllowedImageSchemes(
    options.allowedImageSchemes,
  );

  if (/^data:/i.test(trimmed)) {
    if (!options.allowDataUrl && !allowedSchemes.has("data")) return null;
    const checked = isSafeInlineImageDataUrl(trimmed, {
      maxBytes: options.maxDataBytes,
      allowSvg: options.allowSvg,
      allowedMimeTypes: options.allowedDataMimeTypes,
    });
    return checked.ok ? checked.normalized : null;
  }

  if (/^blob:/i.test(trimmed)) {
    if (!options.allowBlobUrl && !allowedSchemes.has("blob")) return null;
    return /^blob:(?!javascript:|vbscript:|data:)[^\s<>"\\]+$/i.test(trimmed)
      ? trimmed
      : null;
  }

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    if (!options.allowRelative) return null;
    if (!options.allowSvg && /\.svg(?:[?#]|$)/i.test(trimmed)) return null;
    return trimmed;
  }

  const normalizedScheme = trimmed.replace(/^(https?:\/\/)/i, (prefix) =>
    prefix.toLowerCase(),
  );
  if (
    normalizedScheme.startsWith("https://") ||
    normalizedScheme.startsWith("http://")
  ) {
    try {
      const parsed = new URL(normalizedScheme);
      if (parsed.protocol === "https:") {
        if (!options.allowSvg && /\.svg$/i.test(parsed.pathname)) {
          return null;
        }
        return normalizedScheme;
      }
      if (parsed.protocol === "http:") {
        const allowPlainHttp =
          options.allowHttp === true || allowedSchemes.has("http");
        const allowLoopback =
          options.allowLoopbackHttp === true &&
          isLoopbackHostname(parsed.hostname) &&
          parsed.username === "" &&
          parsed.password === "";
        if (!allowPlainHttp && !allowLoopback) {
          return null;
        }
        if (!options.allowSvg && /\.svg$/i.test(parsed.pathname)) {
          return null;
        }
        return normalizedScheme;
      }
      return null;
    } catch {
      return null;
    }
  }

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):([\s\S]*)$/.exec(trimmed);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1].toLowerCase();
  const rest = schemeMatch[2];
  if (!allowedSchemes.has(scheme)) return null;
  if (!rest || /^\/\/$/.test(rest)) return null;
  if (/^(?:\/\/)?(?:javascript:|vbscript:|data:|file:)/i.test(rest)) {
    return null;
  }
  const canonical = `${scheme}:${rest}`;
  try {
    const parsed = new URL(canonical);
    if (parsed.protocol !== `${scheme}:`) return null;
    if (
      parsed.pathname === "" &&
      parsed.hostname === "" &&
      parsed.search === "" &&
      parsed.hash === ""
    ) {
      return null;
    }
    if (!options.allowSvg && /\.svg(?:[?#]|$)/i.test(parsed.pathname)) {
      return null;
    }
    return canonical;
  } catch {
    return null;
  }
}

/**
 * 用于渲染层（`render.ts` / `kdocToHtml` / `imageDisplay`）的通用安全图片 `src` 校验。
 * 默认允许 `https://`、安全 `blob:` 与受控光栅 `data:image/*`（拒绝 SVG 与非法协议）。
 */
export function isSafeRenderImageSrc(
  raw: unknown,
  options: ExternalImageSrcValidationOptions = {},
): string | null {
  return isSafeExternalImageSrc(raw, {
    allowDataUrl: true,
    allowBlobUrl: true,
    ...options,
  });
}

interface PreviewCacheSlot<T> {
  value?: T;
  url?: string;
  release?: () => void;
  refs: number;
  pending?: {
    controller: AbortController;
    promise: Promise<T>;
    consumers: number;
  };
}

function createSharedFetchCache<T>(
  createUrl: (
    bytes: Uint8Array,
    mediaType: string,
  ) => { url: string; release?: () => void },
) {
  const slots = new Map<string, PreviewCacheSlot<T>>();

  async function resolveWithDeduplication(
    key: string,
    fetcher: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    throwIfAborted(signal);
    let slot = slots.get(key);
    if (!slot) {
      slot = { refs: 0 };
      slots.set(key, slot);
    }
    if (slot.value !== undefined) {
      return slot.value;
    }
    if (!slot.pending) {
      const controller = new AbortController();
      const promise = fetcher(controller.signal)
        .then((result) => {
          throwIfAborted(controller.signal);
          slot!.value = result;
          return result;
        })
        .finally(() => {
          if (slot?.pending?.controller !== controller) return;
          slot.pending = undefined;
          if (slot.value === undefined) slots.delete(key);
        });
      slot.pending = { controller, promise, consumers: 0 };
    }
    const pending = slot.pending;
    pending.consumers += 1;
    if (!signal) {
      return pending.promise;
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        pending.consumers -= 1;
        if (pending.consumers === 0 && slot?.pending === pending) {
          slot.pending = undefined;
          if (slot.value === undefined) slots.delete(key);
          pending.controller.abort(signal.reason);
        }
        reject(abortError(signal));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      void pending.promise.then(
        (res) => {
          signal.removeEventListener("abort", onAbort);
          resolve(res);
        },
        (err: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  function acquireUrl(
    key: string,
    bytes: Uint8Array,
    mediaType: string,
  ): { url: string; release: () => void } {
    let slot = slots.get(key);
    if (!slot) {
      slot = { refs: 0 };
      slots.set(key, slot);
    }
    slot.refs += 1;
    if (!slot.url) {
      const created = createUrl(bytes, mediaType);
      slot.url = created.url;
      slot.release = created.release;
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const current = slots.get(key);
      if (!current || current.refs <= 0) return;
      current.refs -= 1;
      if (current.refs === 0) {
        current.release?.();
        current.release = undefined;
        current.url = undefined;
      }
    };
    return { url: slot.url, release };
  }

  return { resolveWithDeduplication, acquireUrl };
}

function defaultUrlFactory(
  createObjectUrl?: (blob: Blob) => string,
  revokeObjectUrl?: (url: string) => void,
) {
  const createFn =
    createObjectUrl ??
    (typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? (blob: Blob) => URL.createObjectURL(blob)
      : undefined);
  const revokeFn =
    revokeObjectUrl ??
    (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function"
      ? (url: string) => URL.revokeObjectURL(url)
      : undefined);

  return (bytes: Uint8Array, mediaType: string) => {
    if (createFn && typeof Blob !== "undefined") {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: mediaType });
      const url = createFn(blob);
      return {
        url,
        release: () => revokeFn?.(url),
      };
    }
    const base64 = encodeBytesToBase64(bytes);
    return {
      url: `data:${mediaType};base64,${base64}`,
    };
  };
}

function errorStatusOf(err: unknown): number {
  if (typeof err !== "object" || err === null || !("status" in err)) return 0;
  const num = Number((err as { status?: unknown }).status);
  return Number.isFinite(num) ? num : 0;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

export interface HostAssetResolutionPayload {
  src?: string;
  content?: string;
  mediaType?: string;
  altText?: string;
  name?: string;
  width?: number;
  height?: number;
  release?: () => void;
}

export interface HostUploadResourceAdapterOptions extends KdocImageSrcPolicy {
  imageSourceMode?: KdocImageSourceMode;
  maxUploadBytes?: number;
  allowedMimeTypes?: ReadonlySet<string>;
  upload(
    file: File,
    context: KdocUploadContext,
    signal?: AbortSignal,
  ): Promise<KdocUploadedImage>;
  resolveImageAsset?(
    ref: KdocImageRef,
    signal?: AbortSignal,
  ):
    | KdocResolvedImage
    | HostAssetResolutionPayload
    | null
    | Promise<KdocResolvedImage | HostAssetResolutionPayload | null>;
  importExternalImage?(
    input: { url: string; altText?: string },
    signal?: AbortSignal,
  ): Promise<KdocUploadedImage | null>;
  resolveAttachment?(
    ref: KdocAttachmentRef,
    signal?: AbortSignal,
  ): Promise<KdocResolvedAttachment | null>;
  resolveDocumentTitle?: KdocResourceAdapter["resolveDocumentTitle"];
  resolveSnippet?: KdocResourceAdapter["resolveSnippet"];
  resolveDrawing?: KdocResourceAdapter["resolveDrawing"];
  resolveApiRef?: KdocResourceAdapter["resolveApiRef"];
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
}

/**
 * 策略一：宿主持久化上传适配器（DocFabric Asset Service 或外部 OSS/S3 服务）。
 * 强制校验上传体积上限（默认 8 MiB）与图片 MIME，并支持并发 `AbortSignal` 去重与 `release()` 清理。
 */
export function createHostUploadResourceAdapter(
  options: HostUploadResourceAdapterOptions,
): KdocResourceAdapter {
  const imageSourceMode: KdocImageSourceMode =
    options.imageSourceMode ?? "asset-only";
  const maxUploadBytes = options.maxUploadBytes ?? MAX_HOST_UPLOAD_BYTES;
  const urlFactory = defaultUrlFactory(
    options.createObjectUrl,
    options.revokeObjectUrl,
  );
  const imageCache = createSharedFetchCache<{
    kind: "url" | "bytes";
    resolved?: KdocResolvedImage;
    bytes?: Uint8Array;
    mediaType?: string;
    altText?: string;
    name?: string;
    width?: number;
    height?: number;
  }>(urlFactory);

  const hostImageSrcPolicy = resolveImageSrcPolicy(options);

  return {
    imageSourceMode,
    ...hostImageSrcPolicy,
    async resolveImage(ref, signal) {
      throwIfAborted(signal);
      if (ref.assetId && options.resolveImageAsset) {
        const key = `${ref.assetId}:${ref.assetVersion ?? "latest"}`;
        try {
          const loaded = await imageCache.resolveWithDeduplication(
            key,
            async (sharedSignal) => {
              const res = await options.resolveImageAsset!(ref, sharedSignal);
              if (!res) {
                return {
                  kind: "url",
                  resolved: { status: "unavailable" },
                };
              }
              if ("status" in res) {
                return { kind: "url", resolved: res };
              }
              if (res.content !== undefined && res.mediaType) {
                const bytes = decodeBase64ToBytes(res.content);
                return {
                  kind: "bytes",
                  bytes,
                  mediaType: res.mediaType,
                  altText: res.altText,
                  name: res.name,
                  width: res.width,
                  height: res.height,
                };
              }
              if (res.src) {
                return {
                  kind: "url",
                  resolved: {
                    status: "ready",
                    src: res.src,
                    altText: res.altText,
                    name: res.name,
                    mediaType: res.mediaType,
                    width: res.width,
                    height: res.height,
                    release: res.release,
                  },
                };
              }
              return {
                kind: "url",
                resolved: { status: "unavailable" },
              };
            },
            signal,
          );
          if (loaded.kind === "bytes" && loaded.bytes && loaded.mediaType) {
            if (!loaded.mediaType.toLowerCase().startsWith("image/")) {
              return { status: "failed", mediaType: loaded.mediaType };
            }
            const acquired = imageCache.acquireUrl(
              key,
              loaded.bytes,
              loaded.mediaType,
            );
            return {
              status: "ready",
              src: acquired.url,
              mediaType: loaded.mediaType,
              altText: ref.altText ?? loaded.altText,
              name: loaded.name,
              width: loaded.width,
              height: loaded.height,
              release: acquired.release,
            };
          }
          const resolved = loaded.resolved ?? { status: "unavailable" };
          if (resolved.status === "ready") {
            return {
              ...resolved,
              altText: ref.altText ?? resolved.altText,
            };
          }
          return resolved;
        } catch (err) {
          if (signal?.aborted || isAbortError(err)) throw err;
          const status = errorStatusOf(err);
          if (status === 401 || status === 403) return { status: "denied" };
          if (status === 404) return { status: "unavailable" };
          return { status: "failed" };
        }
      }

      if (imageSourceMode === "external-allowed" && ref.src) {
        const safe = isSafeRenderImageSrc(ref.src, hostImageSrcPolicy);
        if (!safe) return { status: "denied" };
        return {
          status: "ready",
          src: safe,
          ...(ref.altText !== undefined ? { altText: ref.altText } : {}),
        };
      }

      return { status: "unavailable" };
    },
    async uploadImage(file, contextOrSignal, explicitSignal) {
      const { context, signal } = normalizeUploadArgs(
        contextOrSignal,
        explicitSignal,
      );
      throwIfAborted(signal);
      if (file.size === 0) {
        throw new Error("Image file is empty");
      }
      if (file.size > maxUploadBytes) {
        throw new Error(
          `Image exceeds maximum upload size (${file.size} > ${maxUploadBytes} bytes)`,
        );
      }
      const mime =
        normalizeImageMime(file.type) || extensionToImageMime(file.name);
      if (!mime.startsWith("image/")) {
        throw new Error("File is not a supported image type");
      }
      if (
        options.allowedMimeTypes &&
        !new Set(Array.from(options.allowedMimeTypes, normalizeImageMime)).has(
          mime,
        )
      ) {
        throw new Error(`Image media type '${mime}' is not allowed`);
      }
      const uploaded = await options.upload(file, context, signal);
      throwIfAborted(signal);
      return uploaded;
    },
    ...(options.importExternalImage
      ? {
          importExternalImage: (
            input: { url: string; altText?: string },
            signal?: AbortSignal,
          ) => {
            throwIfAborted(signal);
            return options.importExternalImage!(input, signal);
          },
        }
      : {}),
    ...(options.resolveAttachment
      ? { resolveAttachment: options.resolveAttachment }
      : {}),
    ...(options.resolveDocumentTitle
      ? { resolveDocumentTitle: options.resolveDocumentTitle }
      : {}),
    ...(options.resolveSnippet
      ? { resolveSnippet: options.resolveSnippet }
      : {}),
    ...(options.resolveDrawing
      ? { resolveDrawing: options.resolveDrawing }
      : {}),
    ...(options.resolveApiRef ? { resolveApiRef: options.resolveApiRef } : {}),
  };
}

export interface ExternalUrlResourceAdapterOptions extends KdocImageSrcPolicy {
  allowHttp?: boolean;
  allowRelative?: boolean;
  allowSvg?: boolean;
  allowDataUrl?: boolean;
  uploadImage?: KdocResourceAdapter["uploadImage"];
}

/**
 * 策略二：纯外部 URL 直连策略（无后端依赖）。
 * 默认仅接受 `https://` 图片地址；拒绝 `javascript:`、`vbscript:`、`file:`、非图片协议与外链 `.svg`。
 */
export function createExternalUrlResourceAdapter(
  options: ExternalUrlResourceAdapterOptions = {},
): KdocResourceAdapter {
  const imageSrcPolicy = resolveImageSrcPolicy(options);
  const validationOpts: ExternalImageSrcValidationOptions = {
    allowHttp: options.allowHttp === true,
    allowRelative: options.allowRelative === true,
    allowSvg: options.allowSvg === true,
    allowDataUrl: options.allowDataUrl === true,
    ...imageSrcPolicy,
  };

  return {
    imageSourceMode: "external-allowed",
    ...imageSrcPolicy,
    resolveImage(ref, signal) {
      throwIfAborted(signal);
      if (!ref.src) {
        return { status: "unavailable" };
      }
      const safe = isSafeExternalImageSrc(ref.src, validationOpts);
      if (!safe) {
        return { status: "denied" };
      }
      return {
        status: "ready",
        src: safe,
        ...(ref.altText !== undefined ? { altText: ref.altText } : {}),
      };
    },
    async importExternalImage(input, signal) {
      throwIfAborted(signal);
      const safe = isSafeExternalImageSrc(input.url, validationOpts);
      if (!safe) return null;
      return {
        src: safe,
        ...(input.altText !== undefined ? { altText: input.altText } : {}),
      };
    },
    async uploadImage(file, contextOrSignal, explicitSignal) {
      const { context, signal } = normalizeUploadArgs(
        contextOrSignal,
        explicitSignal,
      );
      throwIfAborted(signal);
      if (options.uploadImage) {
        return options.uploadImage(file, context, signal);
      }
      throw new Error(
        "Local file upload is not supported by createExternalUrlResourceAdapter; use external image URL or configure uploadImage",
      );
    },
  };
}

export interface InlineBase64ResourceAdapterOptions extends KdocImageSrcPolicy {
  /** 单图体积上限（字节）；默认 2 MiB。 */
  maxBytes?: number;
  /** 是否允许 `image/svg+xml`；默认 false 防 XSS。 */
  allowSvg?: boolean;
  /** 白名单 MIME 类型集合；默认光栅图片 png/jpeg/gif/webp/avif。 */
  allowedMimeTypes?: ReadonlySet<string>;
  /** 展示阶段是否同时放行 `https://` 外链图片；默认 true。 */
  allowExternalHttps?: boolean;
}

/**
 * 策略三：受控 Base64 内联策略（零后端表单/本地演示）。
 * 仅允许白名单光栅图片 MIME（`png/jpeg/gif/webp/avif`）、默认 2 MiB 上限，默认拒绝 `image/svg+xml`。
 */
export function createInlineBase64ResourceAdapter(
  options: InlineBase64ResourceAdapterOptions = {},
): KdocResourceAdapter {
  const maxBytes = options.maxBytes ?? DEFAULT_INLINE_BASE64_MAX_BYTES;
  const allowSvg = options.allowSvg === true;
  const allowExternalHttps = options.allowExternalHttps !== false;
  const imageSrcPolicy = resolveImageSrcPolicy(options);
  const allowedMimes = options.allowedMimeTypes
    ? new Set(Array.from(options.allowedMimeTypes, normalizeImageMime))
    : new Set(ALLOWED_INLINE_IMAGE_MIME_TYPES);
  if (allowSvg) allowedMimes.add("image/svg+xml");

  return {
    imageSourceMode: "external-allowed",
    ...imageSrcPolicy,
    resolveImage(ref, signal) {
      throwIfAborted(signal);
      if (!ref.src) {
        return { status: "unavailable" };
      }
      const trimmed = ref.src.trim();
      if (/^data:/i.test(trimmed)) {
        const checked = isSafeInlineImageDataUrl(trimmed, {
          maxBytes,
          allowSvg,
          allowedMimeTypes: allowedMimes,
        });
        if (!checked.ok) {
          return { status: "denied" };
        }
        return {
          status: "ready",
          src: checked.normalized,
          mediaType: checked.mediaType,
          ...(ref.altText !== undefined ? { altText: ref.altText } : {}),
        };
      }
      if (
        allowExternalHttps ||
        imageSrcPolicy.allowLoopbackHttp === true ||
        (imageSrcPolicy.allowedImageSchemes?.length ?? 0) > 0
      ) {
        const safeUrl = isSafeExternalImageSrc(trimmed, {
          allowDataUrl: false,
          allowSvg,
          ...imageSrcPolicy,
        });
        if (
          safeUrl &&
          (allowExternalHttps || !safeUrl.startsWith("https://"))
        ) {
          return {
            status: "ready",
            src: safeUrl,
            ...(ref.altText !== undefined ? { altText: ref.altText } : {}),
          };
        }
      }
      return { status: "denied" };
    },
    async uploadImage(file, contextOrSignal, explicitSignal) {
      const { context, signal } = normalizeUploadArgs(
        contextOrSignal,
        explicitSignal,
      );
      throwIfAborted(signal);
      if (file.size === 0) {
        throw new Error("Image file is empty");
      }
      if (file.size > maxBytes) {
        throw new Error(
          `Inline base64 image exceeds limit (${file.size} > ${maxBytes} bytes)`,
        );
      }
      const mime =
        normalizeImageMime(file.type) || extensionToImageMime(file.name);
      if (mime === "image/svg+xml" && !allowSvg) {
        throw new Error("image/svg+xml is rejected by inline Base64 policy");
      }
      if (!allowedMimes.has(mime)) {
        throw new Error(
          `Unsupported inline image media type: ${mime || "unknown"}`,
        );
      }
      const arrayBuffer = await file.arrayBuffer();
      throwIfAborted(signal);
      const bytes = new Uint8Array(arrayBuffer);
      if (bytes.byteLength === 0) {
        throw new Error("Image file is empty");
      }
      if (bytes.byteLength > maxBytes) {
        throw new Error(
          `Inline base64 image exceeds limit (${bytes.byteLength} > ${maxBytes} bytes)`,
        );
      }
      const base64 = encodeBytesToBase64(bytes);
      return {
        src: `data:${mime};base64,${base64}`,
        mediaType: mime,
        ...(context.altText !== undefined ? { altText: context.altText } : {}),
      };
    },
  };
}

/**
 * 与 `packages/kdoc-editor/src/core/services.ts` `KdocPreviewHost` 结构同构的轻量接口，
 * 避免 `@docfabric/kdoc-renderer` 反向依赖 `@docfabric/kdoc-editor`。
 */
export interface KdocPreviewHostLike {
  locale: string;
  assetService: {
    getAsset(assetId: string): Promise<{
      value: {
        name: string;
        defaultAltText: string;
        currentVersion: number;
      };
    }>;
    getAssetVersion?(
      assetId: string,
      version: number,
    ): Promise<{ mediaType: string; byteSize?: number }>;
    getAssetVersionContent(
      assetId: string,
      version: number,
    ): Promise<{
      mediaType: string;
      byteSize?: number;
      content: string;
    }>;
  };
  documentTitles?: {
    getDocumentTitle(
      documentId: string,
      locale: string,
    ): Promise<{ title: string } | null>;
  };
  snippets?: {
    getSnippetRevision(
      snippetId: string,
      locale: string,
      revision: number,
    ): Promise<{ body: { content: unknown[] }; name?: string } | null>;
  };
  apiRefs?: {
    resolve(
      apiDefinitionId: string,
      operationId: string,
    ): KdocApiRefResolution | null | Promise<KdocApiRefResolution | null>;
  };
  drawings?: {
    getRevisionSvgUrl(drawingId: string, version: number): string;
    getDrawingPreview?(
      drawingId: string,
      version: number,
      signal?: AbortSignal,
    ): Promise<{
      src: string;
      title?: string;
      release?: () => void;
    } | null>;
  };
}

export interface KdocUploadServiceLike {
  createAsset(input: {
    name: string;
    mediaType: string;
    content: string;
  }): Promise<{ assetId: string; assetVersion: number }>;
}

export interface PreviewHostResourceAdapterOptions {
  uploadService?: KdocUploadServiceLike | null;
  importExternalImage?: KdocResourceAdapter["importExternalImage"];
  maxUploadBytes?: number;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
}

/**
 * DocFabric `KdocPreviewHost` 兼容桥接：将既有的 `assetService` / `documentTitles` /
 * `snippets` / `drawings` / `apiRefs` 与可选 `uploadService` 适配为统一 `KdocResourceAdapter`。
 * 保持 `imageSourceMode: "asset-only"` 不变。
 */
export function createResourceAdapterFromPreviewHost(
  previewHost: KdocPreviewHostLike,
  options: PreviewHostResourceAdapterOptions = {},
): KdocResourceAdapter {
  const urlFactory = defaultUrlFactory(
    options.createObjectUrl,
    options.revokeObjectUrl,
  );
  const attachmentCache = createSharedFetchCache<{
    name: string;
    mediaType?: string;
    byteSize?: number;
    bytes?: Uint8Array;
  }>(urlFactory);

  return createHostUploadResourceAdapter({
    imageSourceMode: "asset-only",
    maxUploadBytes: options.maxUploadBytes ?? MAX_HOST_UPLOAD_BYTES,
    createObjectUrl: options.createObjectUrl,
    revokeObjectUrl: options.revokeObjectUrl,
    async resolveImageAsset(ref, signal) {
      throwIfAborted(signal);
      if (!ref.assetId) return null;
      const asset = (await previewHost.assetService.getAsset(ref.assetId))
        .value;
      throwIfAborted(signal);
      const version = ref.assetVersion ?? asset.currentVersion;
      const content = await previewHost.assetService.getAssetVersionContent(
        ref.assetId,
        version,
      );
      throwIfAborted(signal);
      return {
        content: content.content,
        mediaType: content.mediaType,
        altText: ref.altText ?? asset.defaultAltText,
        name: asset.name,
      };
    },
    async upload(file, _context, signal) {
      throwIfAborted(signal);
      if (!options.uploadService) {
        throw new Error(
          "No uploadService configured on previewHost resource adapter",
        );
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      throwIfAborted(signal);
      const created = await options.uploadService.createAsset({
        name: file.name || "pasted-image",
        mediaType:
          normalizeImageMime(file.type) ||
          extensionToImageMime(file.name) ||
          "application/octet-stream",
        content: encodeBytesToBase64(bytes),
      });
      throwIfAborted(signal);
      return {
        assetId: created.assetId,
        assetVersion: created.assetVersion,
        mediaType: file.type || undefined,
      };
    },
    ...(options.importExternalImage
      ? { importExternalImage: options.importExternalImage }
      : {}),
    async resolveAttachment(ref, signal) {
      throwIfAborted(signal);
      if (!ref.assetId) return null;
      const key = `${ref.assetId}:${ref.assetVersion ?? "latest"}`;
      try {
        const loaded = await attachmentCache.resolveWithDeduplication(
          key,
          async (sharedSignal) => {
            throwIfAborted(sharedSignal);
            const asset = (await previewHost.assetService.getAsset(ref.assetId))
              .value;
            throwIfAborted(sharedSignal);
            const version = ref.assetVersion ?? asset.currentVersion;
            const content =
              await previewHost.assetService.getAssetVersionContent(
                ref.assetId,
                version,
              );
            throwIfAborted(sharedSignal);
            return {
              name: asset.name,
              mediaType: content.mediaType,
              byteSize: content.byteSize,
              bytes: decodeBase64ToBytes(content.content),
            };
          },
          signal,
        );
        if (!loaded.bytes || !loaded.mediaType) return null;
        const acquired = attachmentCache.acquireUrl(
          key,
          loaded.bytes,
          loaded.mediaType,
        );
        return {
          name: loaded.name,
          mediaType: loaded.mediaType,
          byteSize: loaded.byteSize,
          href: acquired.url,
          release: acquired.release,
        };
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) throw err;
        return null;
      }
    },
    ...(previewHost.documentTitles
      ? {
          resolveDocumentTitle: (documentId, locale) =>
            previewHost.documentTitles!.getDocumentTitle(
              documentId,
              locale || previewHost.locale,
            ),
        }
      : {}),
    ...(previewHost.snippets
      ? {
          resolveSnippet: (snippetId, locale, revision) =>
            previewHost.snippets!.getSnippetRevision(
              snippetId,
              locale || previewHost.locale,
              revision,
            ),
        }
      : {}),
    ...(previewHost.drawings
      ? {
          resolveDrawing: async (drawingId, version, signal) => {
            throwIfAborted(signal);
            if (previewHost.drawings!.getDrawingPreview) {
              return previewHost.drawings!.getDrawingPreview(
                drawingId,
                version,
                signal,
              );
            }
            const src = previewHost.drawings!.getRevisionSvgUrl(
              drawingId,
              version,
            );
            return src ? { src } : null;
          },
        }
      : {}),
    ...(previewHost.apiRefs
      ? {
          resolveApiRef: (apiDefinitionId, operationId) =>
            previewHost.apiRefs!.resolve(apiDefinitionId, operationId),
        }
      : {}),
  });
}
