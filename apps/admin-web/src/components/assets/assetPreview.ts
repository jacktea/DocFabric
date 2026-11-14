// 素材预览能力的宿主入口：字节/objectURL 存储实现随编辑器引擎在
// @docfabric/kdoc-editor/core，保证素材网格、检查器、选择器与编辑器 NodeView
// 共用同一引用计数实现（不产生第二套缓存逻辑）。
//
// P2-T038 起素材库不再读取原件渲染缩略图：列表/网格/选择器读服务端
// `currentVersion.image`（inspection + previewState），只有
// previewState=ready 才按精确版本请求 thumbnail/large 衍生预览。尺寸来自
// inspection 的源宽高，不在浏览器解码图片。
import {
  assetPreviews,
  base64ToBlob,
  createAssetPreviewStore,
  isImageMediaType,
} from "@docfabric/kdoc-editor/core";
import type {
  AssetPreviewVariant,
  CoreAssetImageInfo,
  CoreAssetPreviewResponse,
} from "../../services/assetService.ts";

export {
  assetPreviews,
  base64ToBlob,
  createAssetPreviewStore,
  isImageMediaType,
};
export type {
  AssetPreviewEntry,
  AssetPreviewStore,
} from "@docfabric/kdoc-editor/core";

/** 衍生预览的独立 store：键含规格，与正文原件预览互不复用。 */
export const assetDerivedPreviews = createAssetPreviewStore();

/** 预览缓存键：素材 + 精确版本 + 规格（缩略图与大图字节不同）。 */
export function previewKey(
  assetId: string,
  version: number,
  variant: AssetPreviewVariant,
): string {
  return `${assetId}:${version}:${variant}`;
}

/** 预览字节 → 共享 store 需要的形状（不伪造创建时间或摘要）。 */
export function previewBytes(
  response: CoreAssetPreviewResponse,
): { content: string; mediaType: string } | null {
  if (!response.preview) return null;
  return {
    content: response.preview.content,
    mediaType: response.preview.mediaType,
  };
}

export type PreviewPlaceholderReason =
  | "pending"
  | "failed"
  | "pdf"
  | "vector"
  | "unsupported"
  | "unknown";

export interface PreviewDescriptor {
  /** preview：可请求衍生预览；placeholder：直接呈现可辨识占位。 */
  mode: "preview" | "placeholder";
  reason?: PreviewPlaceholderReason;
  /** 占位图标下的短标签。 */
  label: string;
  /** 悬停说明，包含实际状态来源，便于区分“生成中/失败/非图片”。 */
  title: string;
  /** 占位图标（material symbol name，与 Icon 组件一致）。 */
  icon: string;
}

/** 精确版本原件缓存键（与编辑器 NodeView 共用 `assetPreviews` store）。 */
export function vectorPreviewKey(assetId: string, version: number): string {
  return `${assetId}:${version}`;
}

/**
 * 判断是否应直接渲染 SVG 原图而不经过服务端栅格转换：
 * - 仅在服务端未判定为损坏/MIME 不符时放行；
 * - 由浏览器在 <img> Blob URL 沙箱中直接呈现完整矢量图。
 */
export function isDirectVectorPreview(
  image: CoreAssetImageInfo | null | undefined,
  mediaType?: string,
): boolean {
  const status = image?.inspection.contentStatus;
  if (status === "corrupt" || status === "mimeMismatch") return false;
  if (image?.inspection.kind === "vector") return true;
  return mediaType?.toLowerCase().split(";")[0]?.trim() === "image/svg+xml";
}

/**
 * 由服务端 `image` 状态决定呈现方式，绝不猜测扩展名、也不回退原件。
 * ready 才请求预览；pending/retrying/failed/unavailable 与 PDF 一律占位。
 */
export function describeImagePreview(
  image: CoreAssetImageInfo | null | undefined,
): PreviewDescriptor {
  if (!image) {
    return {
      mode: "placeholder",
      reason: "unknown",
      label: "预览状态未知",
      title: "尚未取得该版本的图片识别与预览状态",
      icon: "image",
    };
  }
  const { inspection, previewState, previewIssue } = image;
  if (previewState === "ready") {
    return {
      mode: "preview",
      label: "预览",
      title: "服务端生成的精确版本预览",
      icon: "image",
    };
  }
  if (previewState === "pending" || previewState === "retrying") {
    return {
      mode: "placeholder",
      reason: "pending",
      label: previewState === "retrying" ? "预览重试中" : "预览生成中",
      title:
        previewState === "retrying"
          ? "衍生预览正在重试生成，稍后刷新可见"
          : "衍生预览尚未生成完成，稍后刷新可见",
      icon: "hourglass",
    };
  }
  if (previewState === "failed") {
    return {
      mode: "placeholder",
      reason: "failed",
      label: "预览生成失败",
      title: `衍生预览生成失败${previewIssue ? `（${previewIssue}）` : ""}；源文件仍可按权限下载`,
      icon: "broken_image",
    };
  }
  // unavailable：按识别结果给出可辨识占位（PDF 附件、矢量图、无法识别）。
  if (inspection.kind === "pdf") {
    return {
      mode: "placeholder",
      reason: "pdf",
      label: "PDF 附件",
      title: "PDF 以附件形式提供，不生成内联图片预览",
      icon: "picture_as_pdf",
    };
  }
  if (inspection.kind === "vector") {
    return {
      mode: "placeholder",
      reason: "vector",
      label: "矢量图",
      title: "矢量图无可用的固定尺寸栅格预览",
      icon: "polyline",
    };
  }
  if (inspection.contentStatus !== "verified") {
    return {
      mode: "placeholder",
      reason: "unsupported",
      label: "无法预览",
      title: `该版本内容无法生成预览（${inspection.contentStatus}）`,
      icon: "image_not_supported",
    };
  }
  return {
    mode: "placeholder",
    reason: "unknown",
    label: "无可用预览",
    title: "该版本没有可用的衍生预览",
    icon: "image",
  };
}

/** 字节数展示：小文件不用 0 KB 掩盖真实大小。 */
export function formatByteSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0)
    return "大小未知";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export interface ImageDimensions {
  width: number;
  height: number;
  dimensions: string; // "1920 × 1080"
  detailed: string; // "1920 × 1080 px (16:9)"
  ratio: string; // "16:9"
}

export function formatDimensions(
  width: number,
  height: number,
): ImageDimensions {
  if (width <= 0 || height <= 0) {
    return {
      width: 0,
      height: 0,
      dimensions: "未知尺寸",
      detailed: "未知尺寸",
      ratio: "未知",
    };
  }
  const divisor = gcd(width, height);
  const rw = width / divisor;
  const rh = height / divisor;
  const ratioStr =
    rw <= 32 && rh <= 32
      ? `${rw}:${rh}`
      : `${(width / height).toFixed(2).replace(/\.00$/, "")}:1`;

  return {
    width,
    height,
    dimensions: `${width} × ${height}`,
    detailed: `${width} × ${height} px (${ratioStr})`,
    ratio: ratioStr,
  };
}

/** 服务端源宽高 → 展示字符串；矢量图与未知尺寸如实标注。 */
export function describeSourceDimensions(
  image: CoreAssetImageInfo | null | undefined,
): string {
  const inspection = image?.inspection;
  if (inspection?.width && inspection.height) {
    return formatDimensions(inspection.width, inspection.height).dimensions;
  }
  if (inspection?.kind === "vector") return "矢量图";
  return "未知尺寸";
}

/** 详情面板的“尺寸与比例”：固定像素时给出比例，否则说明不可用原因。 */
export function describeDimensionsDetailed(
  image: CoreAssetImageInfo | null | undefined,
): string {
  const inspection = image?.inspection;
  if (inspection?.width && inspection.height) {
    return formatDimensions(inspection.width, inspection.height).detailed;
  }
  if (inspection?.kind === "vector") return "矢量图（无固定像素）";
  if (inspection?.kind === "pdf") return "PDF 附件（无像素尺寸）";
  return "未知尺寸";
}
