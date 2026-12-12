import {
  ADMIN_MEDIA_TYPES,
  type AdminMediaType,
} from "../../../services/adminAssetUpload.ts";
import { ADMIN_IMAGE_TYPES } from "../../../services/adminAssetUpload.ts";
import type { AssetQueryItem } from "../../../services/assetService.ts";

export function acceptForMediaTypes(types: readonly AdminMediaType[]): string {
  const extensions: Record<AdminMediaType, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg,.jpeg",
    "image/webp": ".webp",
    "image/svg+xml": ".svg",
    "application/pdf": ".pdf",
  };
  return types.flatMap((type) => [extensions[type], type]).join(",");
}

export const mediaTypeLabel: Record<AdminMediaType, string> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
  "image/svg+xml": "SVG",
  "application/pdf": "PDF",
};

export function replaceMediaTypes(
  version: AssetQueryItem["currentVersion"] | undefined,
): readonly AdminMediaType[] {
  const kind = version?.image?.inspection.kind;
  if (kind === "pdf") return ["application/pdf"];
  if (kind === "raster" || kind === "vector") return ADMIN_IMAGE_TYPES;
  if (version?.mediaType === "application/pdf") return ["application/pdf"];
  if (version?.mediaType.startsWith("image/")) return ADMIN_IMAGE_TYPES;
  return ADMIN_MEDIA_TYPES;
}

export type UploadSubmission =
  | { replaceTargetId: string }
  | { folderId: string | null; defaultAltText: string };

export type UploadQueueStatus =
  "pending" | "reading" | "uploading" | "completed" | "failed";

/** 批量上传的逐文件记录；retry 复用同一 idempotencyKey，不重复创建。 */
export interface UploadQueueItem {
  id: string;
  file: File;
  fileName: string;
  fileSize: number;
  mediaType: AdminMediaType | null;
  status: UploadQueueStatus;
  progress: number;
  error?: string;
  idempotencyKey: string;
  /** 显式替换绑定的既有素材 ID；空值表示新建独立素材。 */
  replaceTargetId?: string;
  replaceTargetName?: string;
  /** 同文件夹同名提示（默认仍保留独立素材）。 */
  duplicateId?: string;
  duplicateName?: string;
  duplicateCanReplace?: boolean;
  submission?: UploadSubmission;
  resultVersion?: number;
}
