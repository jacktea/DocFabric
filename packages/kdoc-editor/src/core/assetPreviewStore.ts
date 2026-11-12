// 素材图片真实预览的纯逻辑（P2-T016），随编辑器引擎迁入 core。
// Core 字节端点 GET /assets/{assetId}/versions/{version}/content 返回 JSON
// {mediaType, byteSize, sha256, content: base64}，且 <img> 元素发出的请求无法
// 携带 Authorization 头——因此必须经 service fetch 后转 Blob URL，严禁把端点
// URL 直接塞进 <img src>。字节转换与既有 handleDownload 路径共用同一条
// base64→Blob 实现。版本按契约不可变：(assetId, version) 的字节与 sha256
// 永不改变，可安全按 key 去重缓存。
//
// 本模块不依赖 React 或宿主服务实现：调用方把已授权的 fetch 结果
// （正文 KdocAssetVersionContent 或宿主衍生预览的 content/mediaType）交给
// store，store 只管理 objectURL 生命周期。

/** 浏览器 <img> 可解码的媒体类型（image/*，含 image/svg+xml；PDF 等归占位）。 */
export function isImageMediaType(
  mediaType: string | undefined | null,
): boolean {
  return (
    typeof mediaType === "string" &&
    mediaType.toLowerCase().startsWith("image/")
  );
}

/** 标准 padded base64 → Blob（精确字节；下载与预览共用此转换）。 */
export function base64ToBlob(content: string, mediaType: string): Blob {
  const binary = atob(content);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mediaType });
}

export interface AssetPreviewEntry {
  url: string;
  mediaType: string;
}

/**
 * 预览 store 只关心“可解码的 base64 字节 + 媒体类型”。正文原件读取返回
 * KdocAssetVersionContent，宿主衍生预览只返回 content/mediaType，两者都可直接
 * 交给 store，无需伪造创建时间或摘要。
 */
export interface PreviewBytes {
  content: string;
  mediaType: string;
}

export interface AssetPreviewStore {
  /** 已存在共享 objectURL 时返回它（不增加引用计数）。 */
  peek(key: string): AssetPreviewEntry | undefined;
  /**
   * 读取版本内容并解码为 Blob；同一 key 的并发读取合并为一次。
   * 失败不缓存；所有等待者取消后中止共享读取，下一次调用重新请求。
   */
  load(
    key: string,
    fetchContent: (signal: AbortSignal) => Promise<PreviewBytes>,
    signal?: AbortSignal,
  ): Promise<{ mediaType: string }>;
  /** 引用计数 +1；首次获取时创建 objectURL。无缓存字节时返回 undefined。 */
  acquire(key: string): AssetPreviewEntry | undefined;
  /** 引用计数 -1；最后一个引用释放时撤销 objectURL（字节缓存保留供复用）。 */
  release(key: string): void;
  size(): number;
  /** 仅测试使用：撤销并清空全部状态。 */
  reset(): void;
}

export function createAssetPreviewStore(
  createUrl: (blob: Blob) => string = (blob) => URL.createObjectURL(blob),
  revokeUrl: (url: string) => void = (url) => URL.revokeObjectURL(url),
): AssetPreviewStore {
  interface PendingPreview {
    controller: AbortController;
    promise: Promise<{ mediaType: string }>;
    consumers: number;
  }
  interface Slot {
    blob?: Blob;
    mediaType?: string;
    url?: string;
    pending?: PendingPreview;
    refs: number;
  }
  const slots = new Map<string, Slot>();
  const slotOf = (key: string): Slot => {
    let slot = slots.get(key);
    if (!slot) {
      slot = { refs: 0 };
      slots.set(key, slot);
    }
    return slot;
  };
  return {
    peek(key) {
      const slot = slots.get(key);
      return slot?.url && slot.mediaType
        ? { url: slot.url, mediaType: slot.mediaType }
        : undefined;
    },
    load(key, fetchContent, signal) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      const slot = slotOf(key);
      if (slot.blob) return Promise.resolve({ mediaType: slot.mediaType! });
      if (!slot.pending) {
        const controller = new AbortController();
        const promise = fetchContent(controller.signal)
          .then((content) => {
            controller.signal.throwIfAborted();
            slot.blob = base64ToBlob(content.content, content.mediaType);
            slot.mediaType = content.mediaType;
            return { mediaType: content.mediaType };
          })
          .finally(() => {
            if (slot.pending?.controller !== controller) return;
            slot.pending = undefined;
            if (!slot.blob) slots.delete(key);
          });
        slot.pending = { controller, promise, consumers: 0 };
      }
      const pending = slot.pending;
      pending.consumers += 1;
      if (!signal) return pending.promise;

      return new Promise((resolve, reject) => {
        const onAbort = () => {
          pending.consumers -= 1;
          if (pending.consumers === 0 && slot.pending === pending) {
            slot.pending = undefined;
            if (!slot.blob) slots.delete(key);
            pending.controller.abort();
          }
          reject(signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        void pending.promise.then(
          (result) => {
            signal.removeEventListener("abort", onAbort);
            resolve(result);
          },
          (error: unknown) => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
          },
        );
      });
    },
    acquire(key) {
      const slot = slots.get(key);
      if (!slot?.blob) return undefined;
      slot.refs = Math.max(slot.refs, 0) + 1;
      if (!slot.url) slot.url = createUrl(slot.blob);
      return { url: slot.url, mediaType: slot.mediaType! };
    },
    release(key) {
      const slot = slots.get(key);
      if (!slot || slot.refs <= 0) return;
      slot.refs -= 1;
      if (slot.refs === 0 && slot.url) {
        revokeUrl(slot.url);
        slot.url = undefined;
      }
    },
    size() {
      return slots.size;
    },
    reset() {
      for (const slot of slots.values()) {
        if (slot.url) revokeUrl(slot.url);
      }
      slots.clear();
    },
  };
}

/**
 * 进程级共享 store：素材网格 / 检查器 / 选择器 / 编辑器 NodeView 对同一不可变
 * (assetId, version) 复用同一 objectURL；宿主与引擎共用这一个单例。
 */
export const assetPreviews = createAssetPreviewStore();
