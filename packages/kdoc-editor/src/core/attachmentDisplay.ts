// 附件块显示期元数据解析（P2-T026，纯逻辑，node:test 可测）。
//
// attachment(assetId) 与 image 同为"引用保留"叶子：KDoc 只存 assetId，卡片
// 展示的文件名/mediaType/字节量都是素材库元数据的运行期读取。版本口径与
// P2-T017 图片一致——按 asset.currentVersion（最新版本）解析并在卡片上明示
// "最新版本口径"；下载走同一版本的 content 端点，名称/扩展名取该版本元数据。
// 元数据按 assetId 会话缓存（素材改名属素材库操作，卡片重开文档即刷新；
// 与 image 的 assetPreviews 字节缓存不同，这里只缓存轻量元数据）。
//
// 与 air-editor attachment 的差异：air-editor 在节点 attrs 里存 fileName/
// fileSize（其 schema 允许）；KDoc 封闭合同不允许，因此卡片元数据全部来自
// 素材库实时读取，文档 JSON 保持只有 id/assetId。
import type { KdocResourceAdapter } from "@docfabric/kdoc-renderer";
import type { KdocAssetService, KdocAssetVersion } from "./services.ts";

export interface AttachmentMeta {
  name: string;
  mediaType: string;
  byteSize?: number;
  version: number;
}

export type AttachmentDisplayState =
  | { kind: "loading" }
  | { kind: "ready"; meta: AttachmentMeta }
  | {
      kind: "placeholder";
      reason: "unavailable" | "denied" | "failed";
    };

const errorStatus = (err: unknown): number =>
  typeof err === "object" &&
  err !== null &&
  "status" in err &&
  Number.isFinite(Number((err as { status?: unknown }).status))
    ? Number((err as { status?: unknown }).status)
    : 0;

export function attachmentPlaceholderReason(err: unknown) {
  const status = errorStatus(err);
  return status === 401 || status === 403
    ? "denied"
    : status === 404
      ? "unavailable"
      : "failed";
}

export interface AttachmentDisplayContext {
  assetService?: KdocAssetService | null;
  resourceAdapter?: KdocResourceAdapter | null;
  /** assetId → 元数据（会话缓存；只有 ready 态入缓存）。 */
  cache: Map<string, AttachmentMeta>;
}

export function createAttachmentDisplayContext(
  assetService?: KdocAssetService | null,
  resourceAdapter?: KdocResourceAdapter | null,
): AttachmentDisplayContext {
  return {
    assetService: assetService ?? null,
    resourceAdapter: resourceAdapter ?? null,
    cache: new Map(),
  };
}

/** 稳定引用，扩展工厂闭包不随渲染重建仍读到最新 service。 */
export interface AttachmentDisplayRef {
  current: AttachmentDisplayContext;
}

export function createAttachmentDisplayRef(
  assetService?: KdocAssetService | null,
  resourceAdapter?: KdocResourceAdapter | null,
): AttachmentDisplayRef {
  return {
    current: createAttachmentDisplayContext(assetService, resourceAdapter),
  };
}

export async function resolveAttachmentMeta(
  context: AttachmentDisplayContext,
  assetId: string,
): Promise<AttachmentDisplayState> {
  const cached = context.cache.get(assetId);
  if (cached) return { kind: "ready", meta: cached };
  if (!context.assetService) {
    if (context.resourceAdapter?.resolveAttachment) {
      try {
        const resolved = await context.resourceAdapter.resolveAttachment({
          assetId,
        });
        if (resolved) {
          const meta: AttachmentMeta = {
            name: resolved.name,
            mediaType: resolved.mediaType ?? "application/octet-stream",
            byteSize: resolved.byteSize,
            version: 1,
          };
          context.cache.set(assetId, meta);
          return { kind: "ready", meta };
        }
      } catch (err) {
        return {
          kind: "placeholder",
          reason: attachmentPlaceholderReason(err),
        };
      }
    }
    return { kind: "placeholder", reason: "unavailable" };
  }
  try {
    const asset = (await context.assetService.getAsset(assetId)).value;
    const version: number = asset.currentVersion;
    let detail: KdocAssetVersion | undefined;
    try {
      detail = await context.assetService.getAssetVersion(assetId, version);
    } catch {
      // 版本级元数据缺失时退化为库名 + 未知类型，不判失败。
    }
    const meta: AttachmentMeta = {
      // 库级 name（版本级元数据无 name 字段——下载文件名取库名）。
      name: asset.name,
      mediaType: detail?.mediaType ?? "application/octet-stream",
      byteSize: detail?.byteSize,
      version,
    };
    context.cache.set(assetId, meta);
    return { kind: "ready", meta };
  } catch (err) {
    return {
      kind: "placeholder",
      reason: attachmentPlaceholderReason(err),
    };
  }
}

/** byteSize → 人类可读（卡片展示；契约无该口径时显示"未知大小"）。 */
export function formatByteSize(byteSize?: number): string {
  if (byteSize === undefined) return "未知大小";
  if (byteSize < 1024) return `${byteSize} B`;
  if (byteSize < 1024 * 1024) return `${(byteSize / 1024).toFixed(1)} KB`;
  return `${(byteSize / 1024 / 1024).toFixed(1)} MB`;
}

/** mediaType → 卡片图标（Material Symbols 连字符名，Icon.tsx 映射兜底）。 */
export function attachmentIconOf(mediaType: string): string {
  if (mediaType.startsWith("image/")) return "image";
  if (mediaType.startsWith("video/")) return "movie";
  if (mediaType.startsWith("audio/")) return "music_note";
  if (mediaType.includes("pdf")) return "picture_as_pdf";
  if (mediaType.includes("zip") || mediaType.includes("compressed"))
    return "folder_zip";
  if (mediaType.includes("word") || mediaType.includes("document"))
    return "description";
  if (mediaType.includes("sheet") || mediaType.includes("excel"))
    return "table_chart";
  if (mediaType.startsWith("text/")) return "article";
  return "draft";
}

/**
 * 下载素材当前版本字节：content 端点（JSON base64，授权 fetch）→ Blob →
 * objectURL → 匿名 <a download> 点击 → 立即 revoke。文件名取素材库名（缺
 * 扩展名时按 mediaType 补全常见后缀）。
 */
export async function downloadAssetContent(
  service: KdocAssetService,
  assetId: string,
): Promise<void> {
  const asset = (await service.getAsset(assetId)).value;
  const version = asset.currentVersion;
  const content = await service.getAssetVersionContent(assetId, version);
  const bytes = Uint8Array.from(atob(content.content), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: content.mediaType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = withExtension(asset.name, content.mediaType);
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

const EXTENSION_BY_MEDIA: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/zip": ".zip",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
};

const withExtension = (name: string, mediaType: string): string =>
  /\.[A-Za-z0-9]{1,8}$/.test(name) ||
  EXTENSION_BY_MEDIA[mediaType] === undefined
    ? name
    : `${name}${EXTENSION_BY_MEDIA[mediaType]}`;
