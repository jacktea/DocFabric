import {
  MAX_UPLOAD_BYTES,
  fileToCreateAssetInput,
} from "@docfabric/kdoc-editor/core";
import type {
  Asset,
  AssetService,
  CoreAssetVersionDetails,
} from "./assetService.ts";

export { MAX_UPLOAD_BYTES };

/** 管理端明确支持的五种上传类型（P2-T040）；服务端严格模式同口径。 */
export const ADMIN_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
  "application/pdf",
] as const;
export type AdminMediaType = (typeof ADMIN_MEDIA_TYPES)[number];
export const ADMIN_IMAGE_TYPES: AdminMediaType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
];

export function adminMediaTypeOf(file: File): AdminMediaType | null {
  const declared = file.type.toLowerCase();
  if ((ADMIN_MEDIA_TYPES as readonly string[]).includes(declared))
    return declared as AdminMediaType;
  const name = file.name.toLowerCase();
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".webp")) return "image/webp";
  if (name.endsWith(".svg")) return "image/svg+xml";
  if (name.endsWith(".pdf")) return "application/pdf";
  return null;
}

/** 服务端 errors[] 的 code → 可操作的中文失败原因。 */
function mediaValidationMessage(err: unknown): string | undefined {
  const body = (err as { body?: { errors?: { code?: string }[] } } | null)
    ?.body;
  const code =
    body?.errors?.[0]?.code ?? (err as { code?: string } | null)?.code;
  if (code === "unsupported_media_type")
    return "仅支持 PNG、JPEG、WebP、SVG 与 PDF";
  if (code === "media_type_mismatch") return "文件内容与声明的媒体类型不符";
  if (code === "content_corrupt") return "文件无法解码或已损坏";
  if (code === "invalid_url") return "图片链接地址无效";
  if (code === "ssrf_blocked")
    return "该图片地址不允许从服务端访问（受安全策略限制）";
  if (code === "fetch_failed") return "外部图片下载失败或来源无法访问";
  if (code === "file_too_large") return "外部图片超过 8 MiB 上限";
}

export function uploadFailureMessage(err: unknown): string {
  return (
    mediaValidationMessage(err) ??
    (err instanceof Error ? err.message : String(err))
  );
}

async function uploadAdminMediaAsset(
  service: AssetService,
  projectId: string,
  file: File,
  options: {
    mode: "image" | "attachment";
    folderId?: string | null;
    onProgress?: (fraction: number) => void;
  },
): Promise<{ asset: Asset; mediaType: AdminMediaType; assetVersion: number }> {
  if (file.size === 0) {
    throw new Error("空文件无法上传");
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error("文件超过 8 MiB 上限");
  }
  const mediaType = adminMediaTypeOf(file);
  if (options.mode === "image") {
    if (!mediaType || !ADMIN_IMAGE_TYPES.includes(mediaType)) {
      throw new Error("图片上传仅支持 PNG、JPEG、WebP 与 SVG");
    }
  } else if (mediaType !== "application/pdf") {
    throw new Error("附件上传仅支持 PDF 文件");
  }
  try {
    const input = await fileToCreateAssetInput(file);
    const asset = await service.createAsset(
      projectId,
      {
        ...input,
        mediaType,
        ...(options.folderId !== undefined
          ? { folderId: options.folderId }
          : {}),
        validation: "adminMedia",
      },
      undefined,
      options.onProgress,
    );
    return {
      asset,
      mediaType,
      assetVersion: asset.currentVersion || 1,
    };
  } catch (err) {
    const message = mediaValidationMessage(err);
    if (message) throw new Error(message, { cause: err });
    const status = (err as { status?: unknown } | null)?.status;
    if (status === 401 || status === 403) {
      throw new Error("没有在该项目上传素材的权限", { cause: err });
    }
    throw err;
  }
}

export async function uploadEditorImage(
  service: AssetService,
  projectId: string,
  file: File,
) {
  const { asset, mediaType, assetVersion } = await uploadAdminMediaAsset(
    service,
    projectId,
    file,
    { mode: "image" },
  );
  let width: number | undefined;
  let height: number | undefined;
  if (mediaType === "image/svg+xml") {
    try {
      const details = await service.getAssetVersion(
        asset.assetId,
        assetVersion,
      );
      width = details.image.inspection.width;
      height = details.image.inspection.height;
    } catch {
      // 读取尺寸元数据失败时仍按无尺寸 SVG 处理（应用默认半宽）。
    }
  }
  return {
    assetId: asset.assetId,
    assetVersion,
    mediaType,
    width,
    height,
  };
}

export async function uploadPickerAsset(
  service: AssetService,
  projectId: string,
  file: File,
  options: {
    mode: "image" | "attachment";
    folderId?: string | null;
    onProgress?: (fraction: number) => void;
  },
): Promise<{ asset: Asset; version: CoreAssetVersionDetails }> {
  const { asset, mediaType, assetVersion } = await uploadAdminMediaAsset(
    service,
    projectId,
    file,
    options,
  );
  let version: CoreAssetVersionDetails;
  try {
    version = await service.getAssetVersion(asset.assetId, assetVersion);
  } catch {
    const isSvg = mediaType === "image/svg+xml";
    version = {
      assetId: asset.assetId,
      version: assetVersion,
      mediaType,
      byteSize: asset.byteSize ?? file.size,
      sha256: "",
      createdAt: asset.updatedAt ?? new Date().toISOString(),
      image: {
        previewState: isSvg ? "unavailable" : "pending",
        inspection: {
          kind:
            options.mode === "image" ? (isSvg ? "vector" : "raster") : "pdf",
          contentStatus: "pending",
          canInsertImage: false,
        },
      },
    };
  }
  return { asset, version };
}

export async function importEditorExternalImage(
  service: AssetService,
  projectId: string,
  input: { url: string; altText?: string },
) {
  try {
    const asset = await service.importAssetFromUrl(projectId, {
      url: input.url,
      ...(input.altText ? { defaultAltText: input.altText } : {}),
    });
    const assetVersion = asset.currentVersion || 1;
    let mediaType = asset.mediaType;
    let width: number | undefined;
    let height: number | undefined;
    if (
      mediaType === "image/svg+xml" ||
      asset.name.toLowerCase().endsWith(".svg")
    ) {
      try {
        const details = await service.getAssetVersion(
          asset.assetId,
          assetVersion,
        );
        mediaType = details.mediaType;
        width = details.image.inspection.width;
        height = details.image.inspection.height;
      } catch {
        // 读取尺寸元数据失败时保持正常插入。
      }
    }
    return {
      assetId: asset.assetId,
      assetVersion,
      mediaType,
      width,
      height,
    };
  } catch (err) {
    const message = mediaValidationMessage(err);
    if (message) throw new Error(message, { cause: err });
    throw err;
  }
}
