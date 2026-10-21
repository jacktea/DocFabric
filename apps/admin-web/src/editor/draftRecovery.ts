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
    Array.isArray(d.applicableProductVersionIds) &&
    d.applicableProductVersionIds.every((id) => typeof id === "string") &&
    (d.expectedApprovedRevision === null ||
      (Number.isInteger(d.expectedApprovedRevision) &&
        d.expectedApprovedRevision! > 0)) &&
    kdocToTiptap(d.body).ok
  );
}

/** Separate writer keys prevent tabs from erasing each other's unsaved inputs. */
export class DraftRecoveryStore {
  readonly scope: string;
  readonly writer = crypto.randomUUID();
  readonly prefix: string;
  warning = "";
  private storage: Storage | null;
  private lastKey?: string;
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
    try {
      const result: CachedDraft[] = [];
      if (!this.storage) return result;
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
            validDraft(r.draft)
          )
            result.push(r);
          else throw new Error("invalid cache");
        } catch {
          this.warning = "发现损坏的本地缓存，已忽略；未覆盖当前输入。";
        }
      }
      return result.sort((a, b) => b.savedAt - a.savedAt);
    } catch {
      this.warning = "无法读取本地缓存，请保留页面并复制草稿。";
      return [];
    }
  }
  write(draft: SaveDraft, etag: string, generation: number) {
    try {
      if (!this.storage) throw new Error("unavailable");
      const value: CachedDraft = {
        schema: 1,
        scope: this.scope,
        writer: this.writer,
        entryId: crypto.randomUUID(),
        generation,
        savedAt: Date.now(),
        etag,
        draft: structuredClone(draft),
      };
      // Each replacement has a unique immutable key. A consuming page can
      // delete the exact old entry without racing a newer write in its owner.
      const key = this.prefix + this.writer + ":" + value.entryId;
      const previous = this.lastKey;
      this.storage.setItem(key, JSON.stringify(value));
      this.lastKey = key;
      if (previous) this.storage.removeItem(previous);
      this.warning = "";
    } catch {
      this.warning =
        "本地缓存写入失败（容量或浏览器限制）；输入仍在页面中，请复制草稿。";
    }
  }
  remove(record?: CachedDraft) {
    try {
      if (!this.storage) return;
      if (record && record.scope !== this.scope) return;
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
  for (const key of [
    "title",
    "audience",
    "applicableProductVersionIds",
  ] as const) {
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

  for (const key of [
    "title",
    "audience",
    "applicableProductVersionIds",
  ] as const) {
    const baseVal = base[key] ?? null;
    const targetVal = target[key] ?? null;
    const baseStr = JSON.stringify(
      Array.isArray(baseVal) ? [...baseVal].sort() : baseVal,
    );
    const targetStr = JSON.stringify(
      Array.isArray(targetVal) ? [...targetVal].sort() : targetVal,
    );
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
