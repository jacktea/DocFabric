import { randomId } from "../utils/randomId.ts";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import type {
  EditorSnapshot,
  SaveDraft,
  Revision,
} from "../services/editorService.ts";

export interface CachedDraft {
  schema: 1;
  scope: string;
  writer: string;
  entryId: string;
  generation: number;
  savedAt: number;
  etag: string;
  draft: SaveDraft;
}
export function recoveryScope(source: string, snapshot: EditorSnapshot) {
  const d = snapshot.document;
  return JSON.stringify([
    source,
    d.authorization.organizationId,
    d.projectId,
    d.authorization.principalId,
    d.documentId,
    snapshot.draft.value.locale,
  ]);
}
export function validDraft(value: unknown): value is SaveDraft {
  if (!value || typeof value !== "object") return false;
  const d = value as SaveDraft;
  return (
    typeof d.title === "string" &&
    ["Public", "Customer", "Partner", "Internal", "Private"].includes(
      d.audience,
    ) &&
    (d.expectedApprovedRevision === null ||
      (Number.isInteger(d.expectedApprovedRevision) &&
        d.expectedApprovedRevision! > 0)) &&
    kdocToTiptap(d.body).ok
  );
}

/**
 * Cheap structural check for listing caches. Full KDoc conversion (the
 * expensive part) only runs in `restore`, so opening a document never
 * re-serializes every zombie draft found in localStorage.
 */
function isCachedDraftShape(value: unknown): value is SaveDraft {
  if (!value || typeof value !== "object") return false;
  const d = value as SaveDraft;
  const body = d.body as {
    schema?: unknown;
    version?: unknown;
    content?: unknown;
  };
  return (
    typeof d.title === "string" &&
    ["Public", "Customer", "Partner", "Internal", "Private"].includes(
      d.audience,
    ) &&
    (d.expectedApprovedRevision === null ||
      (Number.isInteger(d.expectedApprovedRevision) &&
        d.expectedApprovedRevision! > 0)) &&
    Boolean(body) &&
    body.schema === "kdoc" &&
    body.version === 1 &&
    Array.isArray(body.content)
  );
}

/** Cross-session zombie drafts older than this are purged on read/write. */
export const DRAFT_RECOVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Upper bound of recoverable entries per document scope. */
export const DRAFT_RECOVERY_MAX_ENTRIES = 20;

/** Separate writer keys prevent tabs from erasing each other's unsaved inputs. */
export class DraftRecoveryStore {
  readonly scope: string;
  readonly writer = randomId();
  readonly prefix: string;
  warning = "";
  private storage: Storage | null;
  private lastKey?: string;
  private pending: {
    draft: SaveDraft;
    etag: string;
    generation: number;
  } | null = null;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private unloadHooked = false;
  constructor(scope: string, storage?: Storage) {
    this.scope = scope;
    this.prefix = "docfabric:draft:v1:" + encodeURIComponent(scope) + ":";
    try {
      this.storage = storage ?? globalThis.localStorage;
      if (!this.storage) throw new Error("unavailable");
    } catch {
      this.storage = null;
      this.warning = "本地缓存不可用；关闭页面可能丢失未保存输入，请复制草稿。";
    }
  }
  list(): CachedDraft[] {
    // Reading flush makes recovery visible to callers/tests without waiting
    // for the debounce window.
    this.flush();
    try {
      const result: CachedDraft[] = [];
      if (!this.storage) return result;
      const now = Date.now();
      const staleKeys: string[] = [];
      for (let i = 0; i < this.storage.length; i++) {
        const key = this.storage.key(i);
        if (!key?.startsWith(this.prefix)) continue;
        try {
          const r = JSON.parse(
            this.storage.getItem(key) ?? "null",
          ) as CachedDraft;
          if (
            r?.schema === 1 &&
            r.scope === this.scope &&
            typeof r.writer === "string" &&
            typeof r.entryId === "string" &&
            key === this.prefix + r.writer + ":" + r.entryId &&
            Number.isSafeInteger(r.generation) &&
            r.generation >= 0 &&
            Number.isFinite(r.savedAt) &&
            typeof r.etag === "string" &&
            /^"[^"\r\n]+"$/.test(r.etag) &&
            isCachedDraftShape(r.draft)
          ) {
            if (now - r.savedAt > DRAFT_RECOVERY_TTL_MS) staleKeys.push(key);
            else result.push(r);
          } else throw new Error("invalid cache");
        } catch {
          this.warning = "发现损坏的本地缓存，已忽略；未覆盖当前输入。";
        }
      }
      for (const key of staleKeys) {
        try {
          this.storage.removeItem(key);
        } catch {
          // Best-effort cleanup; never fail the listing.
        }
      }
      result.sort((a, b) => b.savedAt - a.savedAt);
      const kept = result.slice(0, DRAFT_RECOVERY_MAX_ENTRIES);
      for (const old of result.slice(DRAFT_RECOVERY_MAX_ENTRIES)) {
        try {
          this.storage.removeItem(this.prefix + old.writer + ":" + old.entryId);
        } catch {
          // ignore
        }
      }
      return kept;
    } catch {
      this.warning = "无法读取本地缓存，请保留页面并复制草稿。";
      return [];
    }
  }
  /** 800–1000ms debounce: keystrokes no longer block on synchronous storage. */
  write(draft: SaveDraft, etag: string, generation: number) {
    if (!this.storage) {
      this.warning =
        "本地缓存写入失败（容量或浏览器限制）；输入仍在页面中，请复制草稿。";
      return;
    }
    this.pending = { draft, etag, generation };
    this.hookUnload();
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.writePending();
    }, 900);
  }
  /** Flush any debounced write immediately (unmount, locale switch, page hide). */
  flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    this.writePending();
  }
  private writePending() {
    const pending = this.pending;
    if (!pending || !this.storage) return;
    this.pending = null;
    try {
      this.purgeStale();
      const value: CachedDraft = {
        schema: 1,
        scope: this.scope,
        writer: this.writer,
        entryId: randomId(),
        generation: pending.generation,
        savedAt: Date.now(),
        etag: pending.etag,
        // JSON.stringify below snapshots the draft synchronously.
        draft: pending.draft,
      };
      const key = this.prefix + this.writer + ":" + value.entryId;
      const previous = this.lastKey;
      try {
        this.storage.setItem(key, JSON.stringify(value));
      } catch (error) {
        // Quota: delete the previous generation (and any stale scope entries)
        // before retrying the newest complete snapshot.
        try {
          if (previous) this.storage.removeItem(previous);
          this.purgeStale(true);
        } catch {
          // fall through to the retry below
        }
        try {
          this.storage.setItem(key, JSON.stringify(value));
        } catch {
          throw error;
        }
      }
      this.lastKey = key;
      if (previous && previous !== key) this.storage.removeItem(previous);
      this.warning = "";
    } catch {
      this.warning =
        "本地缓存写入失败（容量或浏览器限制）；输入仍在页面中，请复制草稿。";
    }
  }
  /** Delete expired entries, and optionally half of the newest ones on quota. */
  private purgeStale(aggressive = false) {
    if (!this.storage) return;
    const now = Date.now();
    const entries: { key: string; savedAt: number }[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (!key?.startsWith(this.prefix)) continue;
      try {
        const r = JSON.parse(
          this.storage.getItem(key) ?? "null",
        ) as CachedDraft;
        if (Number.isFinite(r?.savedAt)) {
          if (now - r.savedAt > DRAFT_RECOVERY_TTL_MS) {
            this.storage.removeItem(key);
            continue;
          }
          entries.push({ key, savedAt: r.savedAt });
        }
      } catch {
        // Corrupt entries are ignored and left untouched.
      }
    }
    if (!aggressive) return;
    entries.sort((a, b) => b.savedAt - a.savedAt);
    for (const entry of entries.slice(Math.floor(entries.length / 2))) {
      try {
        this.storage.removeItem(entry.key);
      } catch {
        // ignore
      }
    }
  }
  private hookUnload() {
    if (this.unloadHooked || typeof window === "undefined") return;
    this.unloadHooked = true;
    const flush = () => this.flush();
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.flush();
    });
  }
  remove(record?: CachedDraft) {
    try {
      if (!this.storage) return;
      if (record && record.scope !== this.scope) return;
      if (!record) {
        if (this.flushTimer) {
          clearTimeout(this.flushTimer);
          this.flushTimer = undefined;
        }
        this.pending = null;
      }
      const key = record
        ? this.prefix + record.writer + ":" + record.entryId
        : this.lastKey;
      if (!key) return;
      this.storage.removeItem(key);
      if (key === this.lastKey) this.lastKey = undefined;
    } catch {
      this.warning = "本地缓存清理失败；再次进入可能仍提示恢复。";
    }
  }
}

export interface BlockDifference {
  id: string;
  kind: "added" | "removed" | "changed" | "moved";
  local: string;
  server: string;
}
/** Compare direct KDoc blocks by stable ID; include attributes/marks and order. */
export function compareDrafts(
  local: SaveDraft,
  server: SaveDraft,
): BlockDifference[] {
  const result: BlockDifference[] = [];
  for (const key of ["title", "audience"] as const) {
    if (JSON.stringify(local[key]) !== JSON.stringify(server[key]))
      result.push({
        id: key,
        kind: "changed",
        local: JSON.stringify(local[key]),
        server: JSON.stringify(server[key]),
      });
  }
  const left = new Map(
    local.body.content.map((b, index) => [String(b.id), { b, index }]),
  );
  const right = new Map(
    server.body.content.map((b, index) => [String(b.id), { b, index }]),
  );
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const l = left.get(id),
      r = right.get(id);
    const localText = l ? JSON.stringify(l.b, null, 2) : "";
    const serverText = r ? JSON.stringify(r.b, null, 2) : "";
    const kind = !r
      ? "added"
      : !l
        ? "removed"
        : localText !== serverText
          ? "changed"
          : l.index !== r.index
            ? "moved"
            : null;
    if (kind) result.push({ id, kind, local: localText, server: serverText });
  }
  return result;
}
/** Bounded line diff; long blocks use a safe complete side-by-side fallback. */
export function lineDiff(local: string, server: string) {
  const a = (local ?? "").split("\n"),
    b = (server ?? "").split("\n");
  if (a.length * b.length > 40000) return null;
  const dp = Array.from(
    { length: a.length + 1 },
    () => new Uint32Array(b.length + 1),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i][j] =
        a[i] === b[j]
          ? 1 + dp[i + 1][j + 1]
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const lines: { kind: "same" | "local" | "server"; text: string }[] = [];
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ kind: "same", text: a[i++] });
      j++;
    } else if (i < a.length && (j === b.length || dp[i + 1][j] >= dp[i][j + 1]))
      lines.push({ kind: "local", text: a[i++] });
    else lines.push({ kind: "server", text: b[j++] });
  }
  return lines;
}

/** Compare immutable Revisions by stable block IDs; base may be null for initial revision. */
export function compareRevisions(
  base: Revision | null,
  target: Revision,
): BlockDifference[] {
  const result: BlockDifference[] = [];
  if (!base) {
    result.push({
      id: "title",
      kind: "added",
      local: "",
      server: JSON.stringify(target.title ?? ""),
    });
    for (const [index, b] of (target.body?.content ?? []).entries()) {
      const blockId = b?.id ? String(b.id) : `blk-${index}`;
      result.push({
        id: blockId,
        kind: "added",
        local: "",
        server: JSON.stringify(b, null, 2),
      });
    }
    return result;
  }

  for (const key of ["title", "audience"] as const) {
    const baseVal = base[key] ?? null;
    const targetVal = target[key] ?? null;
    const baseStr = JSON.stringify(baseVal);
    const targetStr = JSON.stringify(targetVal);
    if (baseStr !== targetStr) {
      result.push({
        id: key,
        kind: "changed",
        local: JSON.stringify(baseVal ?? ""),
        server: JSON.stringify(targetVal ?? ""),
      });
    }
  }

  const left = new Map(
    (base.body?.content ?? []).map((b, index) => [
      b?.id ? String(b.id) : `blk-${index}`,
      { b, index },
    ]),
  );
  const right = new Map(
    (target.body?.content ?? []).map((b, index) => [
      b?.id ? String(b.id) : `blk-${index}`,
      { b, index },
    ]),
  );

  const orderedIds: string[] = [];
  for (const id of right.keys()) {
    orderedIds.push(id);
  }
  for (const id of left.keys()) {
    if (!right.has(id)) {
      orderedIds.push(id);
    }
  }

  for (const id of orderedIds) {
    const l = left.get(id),
      r = right.get(id);
    const baseText = l ? JSON.stringify(l.b, null, 2) : "";
    const targetText = r ? JSON.stringify(r.b, null, 2) : "";
    const kind = !l
      ? "added"
      : !r
        ? "removed"
        : baseText !== targetText
          ? "changed"
          : l.index !== r.index
            ? "moved"
            : null;
    if (kind) {
      result.push({ id, kind, local: baseText, server: targetText });
    }
  }
  return result;
}
