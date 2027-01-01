import { randomId } from "../utils/randomId.ts";
import {
  kdocToTiptap,
  tiptapToKdoc,
  type KDocDocument,
  type TiptapDocument,
} from "@jacktea/kdoc-tiptap";
import type {
  DocumentGovernance,
  EditorService,
  EditorSnapshot,
  ReplaceDocumentGovernance,
  SaveDraft,
  SaveDraftResult,
  Revision,
} from "../services/editorService.ts";
import { EditorError } from "../services/editorService.ts";
import {
  DraftRecoveryStore,
  validDraft,
  type CachedDraft,
} from "./draftRecovery.ts";
import { canonicalJsonString } from "../utils/canonicalJson.ts";
import {
  emitDocumentMutation,
  type DocumentMutationEvent,
  type DocumentMutationKind,
} from "./contentSessionPrimitives.ts";

function draftMatchesRevision(draft: SaveDraft, revision: Revision): boolean {
  return (
    draft.title === revision.title &&
    draft.audience === revision.audience &&
    canonicalJsonString(draft.body) === canonicalJsonString(revision.body)
  );
}

export class EditorSession {
  readonly service: EditorService;
  snapshot: EditorSnapshot;
  draft: SaveDraft;
  dirty = false;
  blocked = false;
  busy = false;
  error = "";
  offline = false;
  conflict = false;
  recoveryPending = false;
  recoveries: CachedDraft[] = [];
  comparison: EditorSnapshot | null = null;
  private approvedRevisionSnapshot: Revision | null = null;
  private recovery?: DraftRecoveryStore;
  private restored?: CachedDraft;
  private comparisonRequest = 0;
  private cacheDiscarded = false;
  private invalidContent = false;
  private listeners = new Set<() => void>();
  /** Body-keystroke subscribers (throttled visual indicators only). */
  private contentListeners = new Set<() => void>();
  private mutationListeners = new Set<(event: DocumentMutationEvent) => void>();
  private generation = 0;
  private persistedBaseline: {
    title: string;
    audience: SaveDraft["audience"];
    blockCount: number;
    bodyCanonical: string;
  };
  private unapprovedCache: {
    draft: SaveDraft;
    approved: Revision | null;
    value: boolean;
  } | null = null;
  private saving: Promise<void> | null = null;
  private pending: {
    freezeKey: string;
    submitKey: string;
    input: {
      expectedWorkingCopyVersion: string;
      expectedApprovedRevision: number | null;
    };
    reviewerUserId: string | null;
    revision?: Revision;
    editorialEtag: string;
  } | null = null;
  private archiveKey: string | null = null;
  /** Reference-keyed cache: draft.body is always replaced immutably on change. */
  private contentCache: {
    body: SaveDraft["body"];
    value: TiptapDocument;
  } | null = null;
  constructor(
    service: EditorService,
    snapshot: EditorSnapshot,
    _context?: string | null,
    recovery?: DraftRecoveryStore,
  ) {
    this.service = service;
    this.snapshot = structuredClone(snapshot);
    this.approvedRevisionSnapshot = snapshot.approvedRevisionSnapshot
      ? structuredClone(snapshot.approvedRevisionSnapshot)
      : null;
    const d = snapshot.draft.value;
    this.draft = {
      title: d.title,
      audience: d.audience,
      body: structuredClone(d.body),
      expectedApprovedRevision: d.approvedRevision,
    };
    this.persistedBaseline = this.computeBaseline(this.draft);
    this.content(); // fail closed before editing unknown/invalid KDoc
    this.recovery = recovery;
    this.recoveries = recovery?.list() ?? [];
    this.recoveryPending = this.recoveries.length > 0;
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  /**
   * P8-T019: body keystrokes only feed counters/badges. Subscribers here are
   * refreshed with the caller's own throttle and never re-render the whole
   * 6.8k-line DocumentEditor tree synchronously.
   */
  subscribeContent(listener: () => void) {
    this.contentListeners.add(listener);
    return () => {
      this.contentListeners.delete(listener);
    };
  }
  subscribeMutation(listener: (event: DocumentMutationEvent) => void) {
    this.mutationListeners.add(listener);
    return () => {
      this.mutationListeners.delete(listener);
    };
  }
  private notify() {
    for (const listener of this.listeners) listener();
  }
  private notifyContent() {
    for (const listener of this.contentListeners) listener();
  }
  private emitMutation(kind: DocumentMutationKind) {
    const event: DocumentMutationEvent = {
      projectId: this.snapshot.document.projectId,
      spaceId: this.snapshot.document.spaceId,
      documentId: this.snapshot.document.documentId,
      locale: this.snapshot.draft.value.locale,
      kind,
    };
    for (const listener of [...this.mutationListeners]) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber error so session completion is unaffected.
      }
    }
    emitDocumentMutation(event);
  }
  private syncCurrentVariantEditorial() {
    const loc = this.snapshot.draft.value.locale;
    const ed = this.snapshot.editorial.value;
    const computedUnapproved =
      ed.approvedRevision === null
        ? true
        : this.approvedRevisionSnapshot
          ? !draftMatchesRevision(this.draft, this.approvedRevisionSnapshot)
          : this.dirty
            ? true
            : undefined;
    this.snapshot.document = {
      ...this.snapshot.document,
      variants: this.snapshot.document.variants.map((v) =>
        v.locale === loc
          ? {
              ...v,
              editorialState: ed.editorialState,
              approvedRevision: ed.approvedRevision,
              reviewRevision: ed.reviewRevision,
              ...(ed.assignedReviewerUserId !== undefined
                ? { assignedReviewerUserId: ed.assignedReviewerUserId }
                : {}),
              ...(ed.assignedReviewerDisplayName !== undefined
                ? {
                    assignedReviewerDisplayName: ed.assignedReviewerDisplayName,
                  }
                : {}),
              ...(ed.assignedAt !== undefined
                ? { assignedAt: ed.assignedAt }
                : {}),
              ...(ed.unresolvedAnnotationCount !== undefined
                ? {
                    unresolvedAnnotationCount: ed.unresolvedAnnotationCount,
                  }
                : {}),
              ...(computedUnapproved !== undefined
                ? { hasUnapprovedChanges: computedUnapproved }
                : {}),
            }
          : v,
      ),
    };
  }
  updateDocumentSnapshot(document: EditorSnapshot["document"], etag: string) {
    this.snapshot.document = structuredClone(document);
    if (etag) {
      this.snapshot.documentEtag = etag;
    }
    this.unapprovedCache = null;
    this.notify();
  }
  syncExternalDocument(
    document: EditorSnapshot["document"],
    etag: string,
    kind: DocumentMutationKind = "variant_changed",
  ) {
    this.snapshot.document = structuredClone(document);
    if (etag) {
      this.snapshot.documentEtag = etag;
    }
    this.unapprovedCache = null;
    this.notify();
    this.emitMutation(kind);
  }
  notifyExternalMutation(kind: DocumentMutationKind = "document_changed") {
    this.emitMutation(kind);
  }
  discardWorkingChanges() {
    this.dirty = false;
    this.blocked = false;
    this.conflict = false;
    this.comparison = null;
    this.error = "";
    if (!this.saving && !this.busy && !this.pendingOperation) {
      try {
        this.discardLocalCache();
      } catch {
        /* ignore */
      }
    }
    this.notify();
  }
  get cacheWarning() {
    return this.recovery?.warning ?? "";
  }
  /** Flush the recovery debounce on unmount/locale switch (P8-T019). */
  flushRecovery() {
    this.recovery?.flush();
  }
  private cache(contentChanged = false) {
    if (this.dirty && !this.cacheDiscarded)
      this.recovery?.write(
        this.draft,
        this.snapshot.draft.etag,
        this.generation,
      );
    if (contentChanged) this.notifyContent();
    else this.notify();
  }
  setOffline(offline: boolean) {
    if (this.offline === offline) return;
    this.offline = offline;
    if (this.dirty) {
      this.blocked = true;
      this.error = offline
        ? "网络已断开；自动保存暂停，本地输入已保留。"
        : "网络已恢复；请比较服务器草稿后继续保存。";
    }
    this.cache();
  }
  restore(record: CachedDraft) {
    if (
      !this.writable ||
      this.saving ||
      this.busy ||
      this.pendingOperation ||
      record.scope !== this.recovery?.scope ||
      !validDraft(record.draft)
    )
      throw new Error("当前不能恢复此缓存；本地输入已保留");
    this.draft = structuredClone(record.draft);
    this.unapprovedCache = null;
    this.invalidContent = false;
    this.snapshot.draft.etag = record.etag;
    this.generation = Math.max(this.generation + 1, record.generation);
    this.dirty = true;
    this.blocked = true;
    this.conflict = true;
    this.recoveryPending = false;
    this.restored = record;
    this.comparison = null;
    this.error = "已恢复本地缓存；请先比较服务器草稿，未自动写入。";
    this.cache();
  }
  discardLocalCache() {
    if (this.saving || this.busy || this.pendingOperation)
      throw new Error("请等待当前操作完成");
    this.cacheDiscarded = true;
    this.recovery?.remove();
    if (this.restored) this.recovery?.remove(this.restored);
    if (this.recoveryPending)
      for (const r of this.recoveries) this.recovery?.remove(r);
  }
  async readComparison() {
    if (this.saving || this.busy || this.pendingOperation)
      throw new Error("请等待当前保存或编校操作完成，再比较服务器草稿");
    const request = ++this.comparisonRequest;
    this.comparison = null;
    this.blocked = true;
    this.notify();
    try {
      const current = await this.service.load(
        this.snapshot.document.documentId,
        this.snapshot.draft.value.locale,
        this.snapshot.document.projectId,
      );
      if (request !== this.comparisonRequest) return;
      const d = current.draft.value;
      if (
        d.documentId !== this.snapshot.document.documentId ||
        d.locale !== this.snapshot.draft.value.locale ||
        current.document.documentId !== d.documentId ||
        current.document.projectId !== this.snapshot.document.projectId ||
        current.document.authorization.principalId !==
          this.snapshot.document.authorization.principalId ||
        current.document.authorization.organizationId !==
          this.snapshot.document.authorization.organizationId ||
        current.draft.etag !== '"' + d.workingCopyVersion + '"' ||
        !validDraft({ ...d, expectedApprovedRevision: d.approvedRevision })
      )
        throw new Error("服务器比较上下文无效，已停止比较与写入");
      if (current.frozen) this.snapshot.frozen = true;
      this.snapshot.actions = current.actions;
      this.comparison = current;
      this.notify();
    } catch (error) {
      this.fail(error);
    }
  }
  get hasRestoredLocalCache(): boolean {
    return Boolean(this.restored);
  }
  get comparable() {
    return (
      !!this.comparison &&
      this.comparison.draft.value.approvedRevision ===
        this.draft.expectedApprovedRevision
    );
  }
  private adoptComparisonBasis() {
    if (
      !this.comparable ||
      !this.writable ||
      !this.comparison ||
      this.comparison.frozen ||
      !this.comparison.actions.includes("edit") ||
      this.offline ||
      this.saving ||
      this.busy ||
      this.pendingOperation ||
      this.recoveryPending ||
      this.invalidContent
    )
      throw new Error("不能使用此比较基准保存，请保留本地输入");
    this.snapshot.draft = structuredClone(this.comparison.draft);
    this.snapshot.document = structuredClone(this.comparison.document);
    this.snapshot.documentEtag = this.comparison.documentEtag;
    if (this.comparison.approvedRevisionSnapshot !== undefined) {
      this.approvedRevisionSnapshot = this.comparison.approvedRevisionSnapshot
        ? structuredClone(this.comparison.approvedRevisionSnapshot)
        : null;
    }
    this.comparison = null;
    this.conflict = false;
    this.blocked = false;
    this.error = "";
    this.unapprovedCache = null;
    this.persistedBaseline = this.computeBaseline({
      title: this.snapshot.draft.value.title,
      audience: this.snapshot.draft.value.audience,
      body: this.snapshot.draft.value.body,
      expectedApprovedRevision: this.snapshot.draft.value.approvedRevision,
    });
  }
  private validateMergedBody(body: SaveDraft["body"]) {
    const check = kdocToTiptap(body);
    if (!check.ok) {
      throw new Error(
        "合并结果不符合 KDoc V1：" +
          check.issues.map((i) => i.path + " " + i.message).join("; "),
      );
    }
  }
  async saveCompared() {
    this.adoptComparisonBasis();
    await this.save();
  }
  applyMergedCompared(merged: {
    title: string;
    audience: SaveDraft["audience"];
    body: SaveDraft["body"];
  }) {
    this.validateMergedBody(merged.body);
    this.adoptComparisonBasis();
    this.clearRecoveryEntries();
    this.draft = {
      title: merged.title,
      audience: merged.audience,
      body: structuredClone(merged.body),
      expectedApprovedRevision: this.snapshot.draft.value.approvedRevision,
    };
    this.contentCache = null;
    this.unapprovedCache = null;
    this.invalidContent = false;
    this.generation++;
    this.dirty = !this.matchesPersistedBaseline(this.draft);
    if (this.dirty) {
      this.cache();
    } else {
      this.notify();
    }
  }
  async saveMergedCompared(merged: {
    title: string;
    audience: SaveDraft["audience"];
    body: SaveDraft["body"];
  }) {
    this.validateMergedBody(merged.body);
    this.adoptComparisonBasis();
    this.draft = {
      title: merged.title,
      audience: merged.audience,
      body: structuredClone(merged.body),
      expectedApprovedRevision: this.snapshot.draft.value.approvedRevision,
    };
    this.contentCache = null;
    this.unapprovedCache = null;
    this.invalidContent = false;
    this.generation++;
    this.dirty = !this.matchesPersistedBaseline(this.draft);
    if (!this.dirty) {
      this.clearRecoveryEntries();
      this.notify();
      return;
    }
    await this.save();
  }
  adoptExternalMergedDraft(
    merged: {
      title: string;
      audience: SaveDraft["audience"];
      body: SaveDraft["body"];
    },
    serverDraft: EditorSnapshot["draft"]["value"],
    serverEtag: string,
  ) {
    if (
      !this.writable ||
      this.busy ||
      this.saving ||
      this.pendingOperation ||
      this.recoveryPending
    ) {
      throw new Error("当前不能载入合并结果，请保留本地输入");
    }
    this.validateMergedBody(merged.body);
    this.snapshot.draft = {
      value: structuredClone(serverDraft),
      etag: serverEtag,
    };
    this.comparison = null;
    this.conflict = false;
    this.blocked = false;
    this.error = "";
    this.clearRecoveryEntries();
    this.persistedBaseline = this.computeBaseline({
      title: serverDraft.title,
      audience: serverDraft.audience,
      body: serverDraft.body,
      expectedApprovedRevision: serverDraft.approvedRevision,
    });
    this.draft = {
      title: merged.title,
      audience: merged.audience,
      body: structuredClone(merged.body),
      expectedApprovedRevision: serverDraft.approvedRevision,
    };
    this.contentCache = null;
    this.unapprovedCache = null;
    this.invalidContent = false;
    this.generation++;
    this.dirty = !this.matchesPersistedBaseline(this.draft);
    if (this.dirty) {
      this.cache();
    } else {
      this.notify();
    }
  }
  private computeBaseline(draft: SaveDraft) {
    return {
      title: draft.title,
      audience: draft.audience,
      blockCount: Array.isArray(draft.body?.content)
        ? draft.body.content.length
        : 0,
      bodyCanonical: canonicalJsonString(draft.body),
    };
  }
  private matchesPersistedBaseline(draft: SaveDraft): boolean {
    const blockCount = Array.isArray(draft.body?.content)
      ? draft.body.content.length
      : 0;
    if (
      draft.title !== this.persistedBaseline.title ||
      draft.audience !== this.persistedBaseline.audience ||
      blockCount !== this.persistedBaseline.blockCount
    ) {
      return false;
    }
    return (
      canonicalJsonString(draft.body) === this.persistedBaseline.bodyCanonical
    );
  }
  private clearRecoveryEntries() {
    this.recovery?.remove();
    if (this.restored) this.recovery?.remove(this.restored);
    this.restored = undefined;
  }
  private canShortCircuitClean(): boolean {
    return (
      this.saving === null &&
      !this.conflict &&
      !this.restored &&
      !this.offline &&
      this.matchesPersistedBaseline(this.draft)
    );
  }
  private applySavedDraftResponse(saved: SaveDraftResult) {
    this.snapshot.draft = {
      value: saved.value,
      etag: saved.etag,
    };
    if (saved.documentEtag) {
      this.snapshot.documentEtag = saved.documentEtag;
    }
    if (saved.governanceEtag) {
      this.snapshot.governance = {
        ...this.snapshot.governance,
        etag: saved.governanceEtag,
      };
    }
    const syncedDraft: SaveDraft = {
      title: saved.value.title,
      audience: saved.value.audience,
      body: saved.value.body,
      expectedApprovedRevision: saved.value.approvedRevision,
    };
    this.persistedBaseline = this.computeBaseline(syncedDraft);
    const hasUnapproved =
      saved.value.approvedRevision === null
        ? true
        : this.approvedRevisionSnapshot
          ? !draftMatchesRevision(syncedDraft, this.approvedRevisionSnapshot)
          : true;
    this.snapshot.document = {
      ...this.snapshot.document,
      variants: this.snapshot.document.variants.map((v) =>
        v.locale === saved.value.locale
          ? {
              ...v,
              title: saved.value.title,
              audience: saved.value.audience,
              approvedRevision: saved.value.approvedRevision,
              hasUnapprovedChanges: hasUnapproved,
            }
          : v,
      ),
    };
    this.unapprovedCache = null;
  }
  get editGeneration(): number {
    return this.generation;
  }
  get writable() {
    return !this.snapshot.frozen && this.snapshot.actions.includes("edit");
  }
  get canSubmit() {
    return (
      this.writable &&
      this.snapshot.actions.includes("submit_review") &&
      ["draft", "approved"].includes(
        this.snapshot.editorial.value.editorialState,
      )
    );
  }
  get canApprove() {
    return (
      !this.snapshot.frozen &&
      this.snapshot.actions.includes("approve") &&
      this.snapshot.editorial.value.editorialState === "in_review" &&
      this.snapshot.editorial.value.reviewRevision !== null
    );
  }
  get isInReview() {
    return this.snapshot.editorial.value.editorialState === "in_review";
  }
  get isApproved() {
    return this.snapshot.editorial.value.editorialState === "approved";
  }
  get editorialState() {
    return this.snapshot.editorial.value.editorialState;
  }
  get reviewRevision() {
    return this.snapshot.editorial.value.reviewRevision;
  }
  get approvedRevision() {
    return this.snapshot.editorial.value.approvedRevision;
  }
  get approvedSnapshot(): Revision | null {
    return this.approvedRevisionSnapshot;
  }
  get hasUnapprovedChanges(): boolean {
    const approvedSnapshot = this.approvedRevisionSnapshot;
    const cached = this.unapprovedCache;
    if (
      cached &&
      cached.draft === this.draft &&
      cached.approved === approvedSnapshot
    ) {
      return cached.value;
    }
    const approvedRev = this.approvedRevision;
    let value: boolean;
    if (approvedRev === null) value = true;
    else if (approvedSnapshot) {
      value = !draftMatchesRevision(this.draft, approvedSnapshot);
    } else if (this.dirty) {
      value = true;
    } else {
      const currentVariant = this.snapshot.document.variants.find(
        (v) => v.locale === this.snapshot.draft.value.locale,
      );
      value = currentVariant?.hasUnapprovedChanges ?? true;
    }
    this.unapprovedCache = {
      draft: this.draft,
      approved: approvedSnapshot,
      value,
    };
    return value;
  }
  get submitReady(): boolean {
    return this.canSubmit && this.hasUnapprovedChanges;
  }
  get decisions() {
    return this.snapshot.editorial.value.decisions;
  }
  get governance() {
    return this.snapshot.governance;
  }
  content(): TiptapDocument {
    // Called on every DocumentEditor render for the KdocEditor value prop;
    // skip the full kdocToTiptap pass while the body is unchanged.
    const cached = this.contentCache;
    if (cached && cached.body === this.draft.body) return cached.value;
    const r = kdocToTiptap(this.draft.body);
    if (!r.ok)
      throw new Error(
        "KDoc 无法安全加载：" +
          r.issues.map((i) => i.path + " " + i.message).join("; "),
      );
    this.contentCache = { body: this.draft.body, value: r.value };
    return r.value;
  }
  change(title: string, content: unknown) {
    if (
      !this.writable ||
      this.busy ||
      this.pending ||
      this.archiveKey ||
      this.recoveryPending
    )
      return;
    const result = tiptapToKdoc(content);
    if (!result.ok) {
      this.invalidContent = true;
      this.error =
        "内容不符合 KDoc：" +
        result.issues.map((i) => i.path + " " + i.message).join("; ");
      this.blocked = true;
      throw new Error(this.error);
    }
    const wasDirty = this.dirty;
    this.draft = {
      ...this.draft,
      title,
      body: result.value as SaveDraft["body"],
    };
    this.unapprovedCache = null;
    this.invalidContent = false;
    this.generation++;
    if (this.canShortCircuitClean()) {
      this.dirty = false;
      this.blocked = false;
      this.error = "";
      try {
        this.recovery?.remove();
      } catch {
        /* ignore */
      }
      this.notifyContent();
      if (wasDirty) this.notify();
      return;
    }
    this.dirty = true;
    this.error = "";
    this.cache(true);
    // The first edit changes dirty/indicator state; later keystrokes only
    // refresh the throttled content listeners.
    if (!wasDirty) this.notify();
  }
  setAudience(audience: SaveDraft["audience"]) {
    if (
      !this.writable ||
      this.busy ||
      this.pending ||
      this.archiveKey ||
      this.recoveryPending
    )
      return;
    const allowed = ["Public", "Customer", "Partner", "Internal", "Private"];
    if (!allowed.includes(audience)) {
      this.error = "非法受众类型: " + audience;
      throw new Error(this.error);
    }
    if (this.draft.audience === audience) return;
    this.draft = {
      ...this.draft,
      audience,
    };
    this.unapprovedCache = null;
    this.generation++;
    if (this.canShortCircuitClean()) {
      this.dirty = false;
      this.blocked = false;
      this.error = "";
      try {
        this.recovery?.remove();
      } catch {
        /* ignore */
      }
      this.notify();
      return;
    }
    this.dirty = true;
    this.error = "";
    this.cache();
  }
  async updateGovernance(
    input: ReplaceDocumentGovernance,
  ): Promise<DocumentGovernance> {
    if (!this.writable || this.archiveKey || this.blocked || this.offline) {
      throw new Error(this.error || "当前为只读状态");
    }
    if (this.busy || this.pending) {
      throw new Error("上一项操作正在处理中，请稍候");
    }
    if (this.saving) {
      await this.saving;
    }
    this.busy = true;
    try {
      const res = await this.service.updateGovernance(
        this.snapshot.document.documentId,
        input,
        this.snapshot.governance.etag,
      );
      this.snapshot.governance = res;
      this.snapshot.document = {
        ...this.snapshot.document,
        ownerUserId: res.value.ownerUserId,
        slug: res.value.slug,
      };
      this.error = "";
      this.emitMutation("governance_updated");
      return res.value;
    } catch (error) {
      // A rejected governance value (400/422) did not consume the ETag or
      // change any context: keep the panel editable so the user can correct it.
      if (
        !(error instanceof EditorError) ||
        ![400, 422].includes(error.status)
      ) {
        this.fail(error);
      }
      throw error;
    } finally {
      this.busy = false;
      this.notify();
    }
  }
  private fail(error: unknown) {
    this.error =
      error instanceof Error ? error.message : "请求失败，本地输入已保留";
    // Never silently acquire a new concurrency basis or retry over a conflict.
    this.blocked = true;
    if (error instanceof EditorError && [409, 412].includes(error.status))
      this.conflict = true;
    if (error instanceof EditorError && [401, 403, 404].includes(error.status))
      this.snapshot.actions = [];
    this.cache();
    throw error;
  }
  save(): Promise<void> {
    if (this.saving) return this.saving;
    if (!this.dirty) return Promise.resolve();
    if (
      !this.writable ||
      this.blocked ||
      this.offline ||
      this.recoveryPending ||
      this.invalidContent
    )
      return Promise.reject(new Error(this.error || "当前为只读状态"));
    const generation = this.generation,
      sent = structuredClone(this.draft);
    this.saving = (async () => {
      try {
        const saved = await this.service.save(
          this.snapshot.document.documentId,
          this.snapshot.draft.value.locale,
          sent,
          this.snapshot.draft.etag,
        );
        // Single-roundtrip token synchronization (P8-T030): derive updated
        // document/governance ETags directly from PUT /draft headers instead of
        // issuing a second GET /documents/{id}.
        this.applySavedDraftResponse(saved);
        if (
          generation === this.generation ||
          (!this.conflict &&
            !this.restored &&
            !this.offline &&
            this.matchesPersistedBaseline(this.draft))
        ) {
          this.dirty = false;
        }
        if (!this.dirty) {
          if (!this.conflict && !this.invalidContent && !this.recoveryPending) {
            this.blocked = false;
          }
          this.error = "";
          this.clearRecoveryEntries();
        } else {
          if (!this.offline && !this.conflict) {
            this.error = "";
          }
          this.cache();
        }
        this.emitMutation("draft_saved");
      } catch (error) {
        this.fail(error);
      } finally {
        this.saving = null;
        this.notify();
      }
    })();
    return this.saving;
  }
  async flushSave(): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (this.saving) {
        await this.saving;
      }
      if (!this.dirty) return;
      await this.save();
    }
  }
  retrySave() {
    if (this.conflict || this.offline || this.recoveryPending)
      return Promise.reject(new Error("请先比较服务器草稿，自动重试已暂停"));
    this.blocked = false;
    return this.save();
  }
  get savingDraft() {
    return this.saving !== null;
  }
  get canRestoreRevision(): boolean {
    return (
      this.writable &&
      !this.offline &&
      !this.recoveryPending &&
      !this.conflict &&
      !(this.blocked && !this.invalidContent) &&
      !this.busy &&
      !this.pending &&
      !this.archiveKey
    );
  }
  async restoreFromRevision(revision: Revision): Promise<void> {
    if (!this.canRestoreRevision) {
      throw new Error(this.error || "当前状态不可还原历史修订到草稿");
    }
    if (
      revision.documentId !== this.snapshot.document.documentId ||
      revision.locale !== this.snapshot.draft.value.locale
    ) {
      throw new Error("只能还原当前文档、当前语言的历史修订");
    }
    if (this.saving) {
      await this.saving;
      if (!this.canRestoreRevision) {
        throw new Error(
          this.error || "当前草稿存在未解决状态，请先核对后再还原",
        );
      }
    }
    this.busy = true;
    this.notify();
    try {
      const saved = await this.service.save(
        this.snapshot.document.documentId,
        this.snapshot.draft.value.locale,
        {
          title: revision.title,
          audience: revision.audience,
          body: structuredClone(revision.body),
          expectedApprovedRevision: this.snapshot.draft.value.approvedRevision,
        },
        this.snapshot.draft.etag,
      );
      this.applySavedDraftResponse(saved);
      this.draft = {
        title: saved.value.title,
        audience: saved.value.audience,
        body: structuredClone(saved.value.body),
        expectedApprovedRevision: saved.value.approvedRevision,
      };
      this.unapprovedCache = null;
      this.invalidContent = false;
      this.dirty = false;
      this.error = "";
      this.conflict = false;
      this.blocked = false;
      this.generation++;
      this.clearRecoveryEntries();
      this.emitMutation("restored_from_revision");
    } catch (error) {
      if (
        error instanceof EditorError &&
        [401, 403, 404, 409, 412].includes(error.status)
      ) {
        this.fail(error);
      }
      throw error;
    } finally {
      this.busy = false;
      this.notify();
    }
  }
  async submit(reviewerUserId?: string | null) {
    if (
      !this.canSubmit ||
      this.blocked ||
      this.busy ||
      this.offline ||
      this.recoveryPending
    )
      return;
    this.busy = true;
    try {
      await this.save();
      if (this.dirty) await this.save();
      const d = this.snapshot.draft.value;
      const nextReviewerId = reviewerUserId?.trim()
        ? reviewerUserId.trim()
        : null;
      if (this.pending && this.pending.reviewerUserId !== nextReviewerId) {
        this.pending.reviewerUserId = nextReviewerId;
        this.pending.submitKey = randomId();
      }
      this.pending ??= {
        freezeKey: randomId(),
        submitKey: randomId(),
        input: {
          expectedWorkingCopyVersion: d.workingCopyVersion,
          expectedApprovedRevision: d.approvedRevision,
        },
        reviewerUserId: nextReviewerId,
        editorialEtag: this.snapshot.editorial.etag,
      };
      const p = this.pending;
      p.revision ??= await this.service.freeze(
        d.documentId,
        d.locale,
        p.input,
        p.freezeKey,
      );
      this.snapshot.editorial = await this.service.decide(
        d.documentId,
        d.locale,
        {
          action: "submit",
          revision: p.revision.revision,
          expectedApprovedRevision: p.input.expectedApprovedRevision,
          ...(p.reviewerUserId ? { reviewerUserId: p.reviewerUserId } : {}),
        },
        p.editorialEtag,
        p.submitKey,
      );
      this.pending = null;
      this.error = "";
      this.syncCurrentVariantEditorial();
      this.emitMutation("submitted");
    } catch (error) {
      if (
        error instanceof EditorError &&
        error.status === 422 &&
        error.pointer === "/reviewerUserId"
      ) {
        throw error;
      }
      this.fail(error);
    } finally {
      this.busy = false;
      this.notify();
    }
  }
  get pendingSubmission() {
    return this.pending !== null;
  }
  get pendingOperation() {
    return this.pending !== null || this.archiveKey !== null;
  }
  get pendingArchive() {
    return this.archiveKey !== null;
  }
  retryArchive() {
    this.blocked = false;
    return this.archive();
  }
  retrySubmit() {
    this.blocked = false;
    return this.submit();
  }
  async archive() {
    if (
      !this.writable ||
      this.busy ||
      this.pending ||
      this.blocked ||
      this.offline ||
      this.recoveryPending
    )
      return;
    this.busy = true;
    try {
      await this.save();
      // An earlier save may have been in flight when the latest edit was made.
      if (this.dirty) await this.save();
      this.archiveKey ??= randomId();
      const d = this.snapshot.draft.value;
      this.snapshot.editorial = await this.service.decide(
        d.documentId,
        d.locale,
        {
          action: "archive",
          revision: null,
          expectedApprovedRevision: d.approvedRevision,
        },
        this.snapshot.editorial.etag,
        this.archiveKey,
      );
      this.snapshot.frozen = true;
      this.archiveKey = null;
      this.syncCurrentVariantEditorial();
      this.emitMutation("archived");
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy = false;
      this.notify();
    }
  }
  async approve(reason?: string) {
    if (
      !this.canApprove ||
      this.busy ||
      this.pending ||
      this.archiveKey ||
      this.blocked ||
      this.offline ||
      this.recoveryPending
    )
      return;
    this.busy = true;
    try {
      const ed = this.snapshot.editorial.value;
      const key = randomId();
      this.snapshot.editorial = await this.service.decide(
        this.snapshot.document.documentId,
        ed.locale,
        {
          action: "approve",
          revision: ed.reviewRevision,
          expectedApprovedRevision: ed.approvedRevision,
          ...(reason ? { reason } : {}),
        },
        this.snapshot.editorial.etag,
        key,
      );
      this.unapprovedCache = null;
      this.draft.expectedApprovedRevision =
        this.snapshot.editorial.value.approvedRevision;
      const newApproved = this.snapshot.editorial.value.approvedRevision;
      if (newApproved !== null) {
        const rev = await this.service
          .getRevision(
            this.snapshot.document.documentId,
            ed.locale,
            newApproved,
          )
          .catch(() => null);
        this.approvedRevisionSnapshot = rev;
      } else {
        this.approvedRevisionSnapshot = null;
      }
      this.syncCurrentVariantEditorial();
      this.error = "";
      this.emitMutation("approved");
    } catch (error) {
      if (
        error instanceof EditorError &&
        error.code === "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL"
      ) {
        throw error;
      }
      this.fail(error);
    } finally {
      this.busy = false;
      this.notify();
    }
  }
  async returnReview(reason: string) {
    if (
      !this.canApprove ||
      this.busy ||
      this.pending ||
      this.archiveKey ||
      this.blocked ||
      this.offline ||
      this.recoveryPending
    )
      return;
    if (!reason || !reason.trim()) {
      throw new Error("退回修改必须填写退回理由");
    }
    this.busy = true;
    try {
      const ed = this.snapshot.editorial.value;
      const key = randomId();
      this.snapshot.editorial = await this.service.decide(
        this.snapshot.document.documentId,
        ed.locale,
        {
          action: "return",
          revision: ed.reviewRevision,
          expectedApprovedRevision: ed.approvedRevision,
          reason: reason.trim(),
        },
        this.snapshot.editorial.etag,
        key,
      );
      this.syncCurrentVariantEditorial();
      this.error = "";
      this.emitMutation("returned");
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy = false;
      this.notify();
    }
  }
  async assignReviewer(reviewerUserId: string | null) {
    if (this.offline) {
      throw new Error("离线状态无法更新审阅指派。");
    }
    if (this.busy || this.pending || this.archiveKey) {
      throw new Error("请等待当前操作完成后再更新审阅指派。");
    }
    if (!this.isInReview) {
      throw new Error("仅审核中的文档可以指派审阅人。");
    }
    if (!this.service.assignEditorialReviewer) {
      throw new Error("当前编辑服务不支持审阅指派。");
    }
    this.busy = true;
    this.notify();
    try {
      const locale = this.snapshot.draft.value.locale;
      const documentId = this.snapshot.document.documentId;
      const nextReviewer = reviewerUserId?.trim()
        ? reviewerUserId.trim()
        : null;
      const result = await this.service.assignEditorialReviewer(
        documentId,
        locale,
        { reviewerUserId: nextReviewer },
        this.snapshot.editorial.etag,
        randomId(),
      );
      this.snapshot.editorial = result;
      this.syncCurrentVariantEditorial();
      this.error = "";
      this.emitMutation("variant_changed");
      return result.value;
    } catch (error) {
      if (
        !(error instanceof EditorError) ||
        ![400, 422].includes(error.status)
      ) {
        this.fail(error);
      }
      throw error;
    } finally {
      this.busy = false;
      this.notify();
    }
  }
  exportDraft(): KDocDocument {
    return structuredClone(this.draft.body) as KDocDocument;
  }
}
