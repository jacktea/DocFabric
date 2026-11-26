import type { AiVariantTranslationBasis } from "../../services/aiService.ts";

export interface PendingLiveVariantTranslation {
  documentId: string;
  sourceLocale: string;
  targetLocale: string;
  basis: AiVariantTranslationBasis;
  createdAtMs: number;
}

const STORAGE_PREFIX = "docfabric:pending-ai-translate:";
const TTL_MS = 2 * 60 * 1000;
const memoryQueue = new Map<string, PendingLiveVariantTranslation>();

function queueKey(documentId: string, targetLocale: string): string {
  return `${documentId}:${targetLocale.toLowerCase()}`;
}

/**
 * 登记一条新建语言变体后的草稿内实时翻译意图，跨语言切换重挂载后消费一次。
 */
export function queuePendingLiveTranslation(
  documentId: string,
  targetLocale: string,
  opts: {
    sourceLocale: string;
    basis: AiVariantTranslationBasis;
  },
): void {
  const entry: PendingLiveVariantTranslation = {
    documentId,
    sourceLocale: opts.sourceLocale,
    targetLocale,
    basis: opts.basis,
    createdAtMs: Date.now(),
  };
  const key = queueKey(documentId, targetLocale);
  memoryQueue.set(key, entry);
  try {
    window.sessionStorage?.setItem(
      `${STORAGE_PREFIX}${key}`,
      JSON.stringify(entry),
    );
  } catch {
    /* ignore storage quota / SSR errors */
  }
}

/**
 * 消费一次待执行的草稿内实时翻译意图（过期或不存在则返回 null）。
 */
export function consumePendingLiveTranslation(
  documentId: string,
  targetLocale: string,
): PendingLiveVariantTranslation | null {
  const key = queueKey(documentId, targetLocale);
  let entry = memoryQueue.get(key) ?? null;
  memoryQueue.delete(key);
  try {
    const raw = window.sessionStorage?.getItem(`${STORAGE_PREFIX}${key}`);
    window.sessionStorage?.removeItem(`${STORAGE_PREFIX}${key}`);
    if (!entry && raw) {
      entry = JSON.parse(raw) as PendingLiveVariantTranslation;
    }
  } catch {
    /* ignore */
  }
  if (!entry) return null;
  if (Date.now() - entry.createdAtMs > TTL_MS) return null;
  return entry;
}
