// 编辑器内图片直传（P2-T025）。能力吸收自 air-editor 的 uploadFun 上传链路
// （src/helpers/upload.ts：先校验后上传、失败不产生半截内容），但落点不同：
// KDoc 的 image attrs 是 additionalProperties:false 的封闭合同，air-editor
// 把 uploading/progress 写进节点 attrs 的做法在这里会被适配器 fail-closed
// 拒绝。因此采用"上传成功才落节点"的顺序——上传期状态是编辑器浮层（React
// 态），不进文档 JSON；失败零文档残留（比 air-editor 的"失败留错误节点"更
// 强的不变量：任何时刻文档都是合法 KDoc）。
// 直传产物 = 标准 createAsset（name + mediaType + base64 content，
// Idempotency-Key 由 HttpAssetService 缺省补 crypto.randomUUID()），素材
// 终身归属当前 Project（ADR-017），插入的 image 节点只携带 assetId。
import type { CoreCreateAsset } from "../services/assetService.ts";

/** 契约上限：CreateAsset content 为标准 base64，字节上限与内容端点一致
 * （8 MiB，openapi AssetVersionContent/资产写入描述）。 */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export const isImageFile = (file: File): boolean =>
  file.type.startsWith("image/") ||
  /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(file.name);

/** 过滤出可直传为图片素材的文件（粘贴/拖入共用）。 */
export const imageFilesOf = (files: ArrayLike<File>): File[] =>
  Array.from(files).filter(isImageFile);

export type UploadValidation =
  | { ok: true }
  | { ok: false; reason: "empty" | "too-large" | "non-image" };

/** 先校验后上传（air-editor checkFile 语义）：超限/非图片在占位前拒绝。 */
export function validateUploadFile(file: File): UploadValidation {
  if (file.size === 0) return { ok: false, reason: "empty" };
  if (file.size > MAX_UPLOAD_BYTES) return { ok: false, reason: "too-large" };
  if (!isImageFile(file)) return { ok: false, reason: "non-image" };
  return { ok: true };
}

const base64Of = (bytes: Uint8Array): string => {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
};

/** File → CreateAsset 请求体（标准 base64，byteSize/sha256 由服务端推导）。 */
export async function fileToCreateAssetInput(
  file: File,
): Promise<CoreCreateAsset> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return {
    name: file.name || "pasted-image",
    mediaType: file.type || "application/octet-stream",
    content: base64Of(bytes),
  };
}

/** 面向用户的失败原因文案（警告码留宿主 i18n 的口径与 air-editor 一致）。 */
export function describeUploadFailure(err: unknown): string {
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: unknown }).status)
      : 0;
  if (status === 401 || status === 403) return "没有在该项目创建素材的权限";
  if (status === 413) return "图片超过 8 MiB 上限";
  if (status >= 500) return "服务器暂时不可用，请稍后重试";
  return err instanceof Error && err.message ? err.message : "上传失败";
}
