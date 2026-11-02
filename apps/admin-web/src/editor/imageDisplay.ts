// 编辑器图片显示期解析（P2-T017，纯逻辑，node:test 可测）。
//
// 根因：image 叶子节点此前只渲染"引用保留"文本卡，编辑器内不存在任何
// 运行期字节解析。Core 字节端点 GET /assets/{id}/versions/{v}/content
// 返回 JSON base64 且 <img> 元素发出的请求无法携带 Authorization 头，
// 因此显示必须经 assetService.getAssetVersionContent → P2-T016 共享
// assetPreviews store（不可变 (assetId, version) 缓存）→ Blob URL，
// 严禁把端点 URL 直接塞进 <img src>。
//
// 显示版本口径（本任务的核心设计决策）：
// - 插入/更换素材时，把选择器返回的 assetVersion 记录为该块 id 的
//   "会话内显示版本"（记录是显示口径，绝不写入文档 JSON——KDoc schema
//   对 image attrs 为 additionalProperties:false，持久化 src/version 会
//   被判 schema 错误）。
// - 记录随编辑器会话存活；保存→重开后记录为空，显示口径回退到
//   "素材最新版本"（编辑器是"最新/指定版本实时解析"口径，与发布端
//   manifest 固定 (assetId, version) 快照口径不混用），该回退在界面
//   （块标签与 contextual toolbar）明示，可与"替换生成新版本、旧
//   Publication 固定旧版本"的素材语义自洽。
// - 记录同时绑定 assetId：撤销/重做把节点换回另一素材时，旧版本记录
//   不跨素材误用。

import {
  assetPreviews,
  isImageMediaType,
} from "../components/assets/assetPreview.ts";
import type { AssetService } from "../services/assetService.ts";

/** <img alt> 的三种语义来源（素材默认值 / 文档覆写 / 显式空）。 */
export type ImageAltSource = "default" | "override" | "explicit-empty";

export function imageAltSemantics(
  altText: string | undefined | null,
  defaultAltText: string,
): { alt: string; source: ImageAltSource } {
  if (altText === undefined || altText === null)
    return { alt: defaultAltText, source: "default" };
  if (altText === "") return { alt: "", source: "explicit-empty" };
  return { alt: altText, source: "override" };
}

export type ImageDisplayState =
  | { kind: "loading" }
  | {
      kind: "image";
      url: string;
      mediaType: string;
      /** 实际显示的不可变版本号。 */
      version: number;
      /** true=本次会话所选（插入/更换时记录）；false=回退素材最新版本口径。 */
      pinned: boolean;
      alt: string;
      altSource: ImageAltSource;
    }
  | {
      kind: "placeholder";
      /**
       * unavailable=素材不存在或不可见（含归档的同形 404）；denied=401/403；
       * failed=其余读取失败；non-image=非图片 mediaType。
       */
      reason: "unavailable" | "denied" | "failed" | "non-image";
      version?: number;
      pinned: boolean;
      alt?: string;
      altSource?: ImageAltSource;
    };

/** 会话级显示版本记录：块 id → 选择器所选 (assetId, version)。 */
export interface ImageDisplayRecord {
  pin(blockId: string, assetId: string, version: number): void;
  /** 仅当记录与当前节点的 assetId 一致时返回版本，否则 undefined。 */
  pinnedVersion(blockId: string, assetId: string): number | undefined;
}

export function createImageDisplayRecord(): ImageDisplayRecord {
  const versions = new Map<string, { assetId: string; version: number }>();
  return {
    pin: (blockId, assetId, version) => {
      if (Number.isSafeInteger(version) && version >= 1)
        versions.set(blockId, { assetId, version });
    },
    pinnedVersion: (blockId, assetId) => {
      const pinned = versions.get(blockId);
      return pinned && pinned.assetId === assetId ? pinned.version : undefined;
    },
  };
}

/**
 * 编辑器实例级解析上下文：assetService 随共享连接变化（可变槽位，由
 * DocumentEditor 保持最新），record 随编辑器会话存活、重开文档即重置。
 * onPreview 由 React 侧每渲染覆写：只读态点击图片时打开 lightbox（P2-T025）；
 * 未接线（测试/离线路径）时 NodeView 不响应点击预览。
 */
export interface ImageDisplayContext {
  assetService: AssetService;
  record: ImageDisplayRecord;
  onPreview?: (info: {
    assetId: string;
    altText?: string;
    blockId: string;
  }) => void;
}

/** 稳定引用，使扩展工厂闭包不随渲染重建仍读到最新 service。 */
export interface ImageDisplayRef {
  current: ImageDisplayContext;
}

export function createImageDisplayRef(
  assetService: AssetService,
): ImageDisplayRef {
  return { current: { assetService, record: createImageDisplayRecord() } };
}

const errorStatus = (err: unknown): number =>
  typeof err === "object" &&
  err !== null &&
  "status" in err &&
  Number.isFinite(Number((err as { status?: unknown }).status))
    ? Number((err as { status?: unknown }).status)
    : 0;

const deniedStatus = (status: number) => status === 401 || status === 403;

/**
 * 解析一个 image 节点的显示状态。版本口径：会话记录优先，否则读素材
 * currentVersion（最新）。元数据与内容都经授权的 service fetch；内容读取
 * 的并发与缓存由共享 assetPreviews store 按 (assetId, version) 去重。
 */
export async function resolveImageDisplay(
  context: ImageDisplayContext,
  assetId: string,
  altText: string | undefined,
  blockId: string | null,
): Promise<ImageDisplayState> {
  const pinnedVersion = blockId
    ? context.record.pinnedVersion(blockId, assetId)
    : undefined;
  const pinned = pinnedVersion !== undefined;
  let defaultAltText: string;
  let version: number;
  try {
    const asset = (await context.assetService.getAsset(assetId)).value;
    defaultAltText = asset.defaultAltText;
    version = pinnedVersion ?? asset.currentVersion;
  } catch (err) {
    const status = errorStatus(err);
    return {
      kind: "placeholder",
      reason: deniedStatus(status)
        ? "denied"
        : status === 404
          ? "unavailable"
          : "failed",
      pinned,
    };
  }
  const semantics = imageAltSemantics(altText, defaultAltText);
  const key = `${assetId}:${version}`;
  try {
    const { mediaType } = await assetPreviews.load(key, () =>
      context.assetService.getAssetVersionContent(assetId, version),
    );
    if (!isImageMediaType(mediaType))
      return {
        kind: "placeholder",
        reason: "non-image",
        version,
        pinned,
        alt: semantics.alt,
        altSource: semantics.source,
      };
    const entry = assetPreviews.acquire(key);
    if (!entry)
      return { kind: "placeholder", reason: "failed", version, pinned };
    return {
      kind: "image",
      url: entry.url,
      mediaType: entry.mediaType,
      version,
      pinned,
      alt: semantics.alt,
      altSource: semantics.source,
    };
  } catch (err) {
    const status = errorStatus(err);
    return {
      kind: "placeholder",
      reason: deniedStatus(status)
        ? "denied"
        : status === 404
          ? "unavailable"
          : "failed",
      version,
      pinned,
    };
  }
}
