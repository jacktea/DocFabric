import { randomId } from "../utils/randomId.ts";
import { snippetSubmissionState } from "../utils/editorialSync.ts";
import type { Tagged } from "../services/editorService.ts";
import { hasRetiredAssetIssue } from "../services/http.ts";
import {
  snippetDisplayStateFrom,
  type CoreSnippet,
  type CoreSnippetDraft,
  type CoreSnippetReference,
  type CoreSnippetRevision,
  type SnippetBody,
  type SnippetDisplayState,
  type SnippetService,
} from "../services/snippetService.ts";
import { errorStatus } from "../components/common/listStates.ts";
import type { ReviewViewMode } from "../components/editor/revisionFullText.ts";
import { formatRestoreRevisionError } from "./restoreRevision.ts";
import {
  DualChannelNotifier,
  computeInitialReviewSelection,
  selectReviewBase,
  selectReviewTarget,
  sortRevisionsAsc,
  type ReviewSelectionState,
} from "./contentSessionPrimitives.ts";

const snippetIdempotencyKey = (prefix: string) =>
  `${prefix}-${randomId().replace(/-/g, "").slice(0, 24)}`;

export type SnippetSaveState = "saved" | "saving" | "error" | "conflict";

export interface SnippetEditorSessionOptions {
  projectId: string;
  snippetId: string;
  initialLocale?: string;
  defaultLocale?: string;
  service: SnippetService;
}

export class SnippetEditorSession extends DualChannelNotifier {
  readonly projectId: string;
  readonly snippetId: string;
  service: SnippetService;
  locale: string;

  snippet: CoreSnippet | null = null;
  identityEtag = "";
  draft: CoreSnippetDraft | null = null;
  draftEtag = "";
  display: SnippetDisplayState | null = null;
  revisions: CoreSnippetRevision[] = [];
  references: CoreSnippetReference[] = [];
  otherLocales: string[] = [];

  loading = true;
  error = "";
  loadErrorStatus: number | undefined = undefined;
  notice = "";
  invalidContent = "";
  dirty = false;
  retiredAsset = false;
  saveState: SnippetSaveState = "saved";
  busy = false;
  reloadToken = 0;
  body: SnippetBody | null = null;

  conflictServerDraft: Tagged<CoreSnippetDraft> | null = null;
  conflictComparisonLoading = false;
  conflictComparisonError = "";

  review: ReviewSelectionState<CoreSnippetRevision> = {
    targetKind: "revision",
    targetRev: null,
    baseRev: null,
    switchError: "",
  };
  reviewInitialView: ReviewViewMode = "diff";
  reviewActionError = "";
  reviewActionSuccess = "";
  reviewMutated = false;

  restoreBusy = false;
  restoreError = "";

  private generation = 0;
  private loadSeq = 0;
  private saving: Promise<CoreSnippetDraft | null> | null = null;
  private savedBodySignature = "";
  private pendingFreeze: {
    freezeKey: string;
    input: {
      expectedWorkingCopyVersion: string;
      expectedApprovedRevision: number | null;
    };
  } | null = null;

  constructor(options: SnippetEditorSessionOptions) {
    super();
    this.projectId = options.projectId;
    this.snippetId = options.snippetId;
    this.locale = options.initialLocale ?? options.defaultLocale ?? "zh-CN";
    this.service = options.service;
  }

  updateService(service: SnippetService): void {
    if (service !== this.service) {
      this.service = service;
      this.notify();
    }
  }

  get availableLocales(): string[] {
    return [this.locale, ...this.otherLocales];
  }

  get canEditSnippet(): boolean {
    return (
      this.snippet?.authorization?.role !== "viewer" &&
      this.snippet?.authorization?.role !== "reviewer"
    );
  }

  get writable(): boolean {
    return (
      this.display?.lifecycle !== "archived" &&
      this.canEditSnippet &&
      (this.saveState !== "error" || this.retiredAsset) &&
      !this.busy
    );
  }

  get sortedRevisionsAsc(): CoreSnippetRevision[] {
    return sortRevisionsAsc(this.revisions);
  }

  get latestRevisionObj(): CoreSnippetRevision | null {
    return this.revisions.reduce<CoreSnippetRevision | null>(
      (best, r) => (!best || r.revision > best.revision ? r : best),
      null,
    );
  }

  get latestRevision(): number {
    return this.latestRevisionObj?.revision ?? 0;
  }

  get latestPendingRevision(): CoreSnippetRevision | null {
    return (
      [...this.revisions]
        .filter((r) => r.approvedAt === null)
        .sort((a, b) => b.revision - a.revision)[0] ?? null
    );
  }

  get approvedRevision(): number | null {
    return this.draft?.approvedRevision ?? null;
  }

  get approvedSnapshot(): CoreSnippetRevision | null {
    const rev = this.approvedRevision;
    return rev !== null
      ? (this.revisions.find((r) => r.revision === rev) ?? null)
      : null;
  }

  get currentBody(): SnippetBody | null {
    return this.body ?? this.draft?.body ?? null;
  }

  get sameBasis(): boolean {
    const serverDraft = this.conflictServerDraft?.value ?? null;
    return (
      serverDraft !== null &&
      (this.draft?.approvedRevision ?? null) ===
        (serverDraft.approvedRevision ?? null)
    );
  }

  get canApproveReview(): boolean {
    const isDraftTarget = this.review.targetKind === "draft";
    const isArchived = this.display?.lifecycle === "archived";
    return (
      !isDraftTarget &&
      !isArchived &&
      this.canEditSnippet &&
      this.review.targetRev?.approvedAt === null &&
      !this.busy
    );
  }

  get canRestoreHistory(): boolean {
    return (
      this.display?.lifecycle !== "archived" &&
      this.canEditSnippet &&
      this.saveState !== "conflict" &&
      this.saveState !== "saving" &&
      !this.busy &&
      !this.restoreBusy
    );
  }

  get restoreDisabledReason(): string | undefined {
    if (this.display?.lifecycle === "archived") {
      return "Snippet 已归档，所有写操作已冻结。";
    }
    if (!this.canEditSnippet) {
      return "当前账号无复用内容编辑权限，无法修改草稿。";
    }
    if (this.saveState === "conflict") {
      return "当前草稿存在并发冲突，请先比较或重新加载后再还原。";
    }
    if (this.saveState === "saving") {
      return "当前草稿正在保存，请稍候再还原。";
    }
    if (this.busy || this.restoreBusy) {
      return "当前有操作正在进行，请稍候。";
    }
    return undefined;
  }

  submissionState(previewMode: boolean) {
    return snippetSubmissionState({
      approvedRevision: this.approvedRevision,
      approvedSnapshot: this.approvedSnapshot,
      latestRevision: this.latestRevisionObj,
      currentBody: this.currentBody,
      dirty: this.dirty,
      fallbackDirty: this.display?.draftDirty,
      writable: this.writable,
      previewMode,
    });
  }

  setNotice(message: string): void {
    this.notice = message;
    this.notify();
  }

  clearConflictState(): void {
    this.conflictServerDraft = null;
    this.conflictComparisonError = "";
    this.notify();
  }

  async probeOtherLocales(
    except: string,
    signal?: AbortSignal,
  ): Promise<string[]> {
    try {
      const summary = await this.service.getSnippetSummary(
        this.projectId,
        this.snippetId,
        signal,
      );
      return (summary?.locales ?? []).filter(
        (candidate) => candidate !== except,
      );
    } catch {
      return [];
    }
  }

  async refreshOtherLocales(signal?: AbortSignal): Promise<void> {
    const found = await this.probeOtherLocales(this.locale, signal);
    if (!signal?.aborted) {
      this.otherLocales = found;
      this.notify();
    }
  }

  async load(localeOverride?: string): Promise<void> {
    if (localeOverride !== undefined) {
      this.locale = localeOverride;
    }
    const targetLocale = this.locale;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.error = "";
    this.loadErrorStatus = undefined;
    this.notify();

    // 404 回退到另一个语言时保持 loading，避免短暂闪出错误页。
    let switchingLocale = false;
    try {
      const identity = await this.service.getSnippet(this.snippetId);
      const [draftTagged, revs, refs] = await Promise.all([
        this.service.getSnippetDraft(this.snippetId, targetLocale),
        this.service.listSnippetRevisions(this.snippetId, targetLocale),
        this.service.listSnippetReferences(this.snippetId),
      ]);
      if (seq !== this.loadSeq) return;

      this.snippet = identity.value;
      this.identityEtag = identity.etag;
      this.draft = draftTagged.value;
      this.draftEtag = draftTagged.etag;
      this.display = snippetDisplayStateFrom(
        identity.value,
        draftTagged.value,
        revs,
      );
      this.revisions = revs;
      this.references = refs;
      this.body = structuredClone(draftTagged.value.body);
      this.savedBodySignature = JSON.stringify(draftTagged.value.body);
      this.dirty = false;
      this.invalidContent = "";
      this.retiredAsset = false;
      this.saveState = "saved";
      this.pendingFreeze = null;
      this.conflictServerDraft = null;
      this.conflictComparisonError = "";
      this.reloadToken += 1;
      void this.refreshOtherLocales();
    } catch (e) {
      if (seq !== this.loadSeq) return;
      const status = errorStatus(e);
      if (status === 404) {
        // 深链指向的语言没有工作副本时，回退到确实存在的那个语言。
        const [alternative] = await this.probeOtherLocales(targetLocale);
        if (seq !== this.loadSeq) return;
        if (alternative) {
          switchingLocale = true;
          this.locale = alternative;
          await this.load(alternative);
          return;
        }
      }
      this.loadErrorStatus = status;
      this.error =
        status === 404
          ? `该语言 (${targetLocale}) 尚无工作副本；Snippet 创建时仅开启一个 Locale，其余语言后续开放。`
          : e instanceof Error
            ? e.message
            : "加载失败";
    } finally {
      if (seq === this.loadSeq && !switchingLocale) {
        this.loading = false;
        this.notify();
      }
    }
  }

  switchLocale(nextLocale: string): void {
    if (nextLocale === this.locale) return;
    this.conflictServerDraft = null;
    this.conflictComparisonError = "";
    this.dirty = false;
    this.invalidContent = "";
    this.saveState = "saved";
    this.pendingFreeze = null;
    void this.load(nextLocale);
  }

  changeBody(nextBody: SnippetBody | null, invalid: string): void {
    const prevInvalid = this.invalidContent;
    const prevDirty = this.dirty;
    const prevRetired = this.retiredAsset;
    const prevSaveState = this.saveState;
    this.invalidContent = invalid;
    if (!nextBody) {
      if (prevInvalid !== invalid) this.notify();
      return;
    }

    const nextSig = JSON.stringify(nextBody);
    const prevBodySig = this.body ? JSON.stringify(this.body) : "";
    this.body = nextBody;
    this.generation += 1;
    // Editor normalization on mount must not count as an edit.
    if (nextSig !== this.savedBodySignature) {
      this.dirty = true;
      if (this.retiredAsset && nextSig !== prevBodySig) {
        this.retiredAsset = false;
        this.saveState = "saved";
      }
    }
    if (
      prevDirty !== this.dirty ||
      prevInvalid !== invalid ||
      prevRetired !== this.retiredAsset ||
      prevSaveState !== this.saveState
    ) {
      this.notify();
    } else {
      this.notifyContent();
    }
  }

  save(): Promise<CoreSnippetDraft | null> {
    if (this.saving) return this.saving;
    const currentDraft = this.draft;
    if (!currentDraft || !this.body) return Promise.resolve(null);
    const sentBody = structuredClone(this.body);
    const generation = this.generation;
    const saveLocale = this.locale;

    this.saveState = "saving";
    this.notify();

    this.saving = (async () => {
      try {
        const saved = await this.service.saveSnippetDraft(
          this.snippetId,
          saveLocale,
          {
            body: sentBody,
            expectedApprovedRevision: currentDraft.approvedRevision,
          },
          this.draftEtag,
        );
        this.draft = saved.value;
        this.draftEtag = saved.etag;
        this.savedBodySignature = JSON.stringify(saved.value.body);
        this.retiredAsset = false;
        this.saveState = "saved";
        if (generation === this.generation) {
          this.dirty = false;
        }
        this.conflictServerDraft = null;
        this.conflictComparisonError = "";
        this.display = snippetDisplayStateFrom(
          this.snippet ?? { lifecycle: "active" },
          saved.value,
          this.revisions,
        );
        return saved.value;
      } catch (e) {
        this.retiredAsset = hasRetiredAssetIssue(
          (e as { body?: unknown }).body,
        );
        const status = (e as { status?: number }).status;
        this.saveState =
          status === 412 || status === 409 ? "conflict" : "error";
        this.notice =
          status === 412
            ? "草稿已被其他会话更新 (412)；本地输入已保留，请比较后重新加载。"
            : status === 409
              ? "批准基线已变化 (409)；请刷新草稿后继续编辑。"
              : e instanceof Error
                ? e.message
                : "保存失败";
        return null;
      } finally {
        this.saving = null;
        this.notify();
      }
    })();
    return this.saving;
  }

  async loadConflictComparison(): Promise<void> {
    this.conflictComparisonLoading = true;
    this.conflictComparisonError = "";
    this.notify();
    try {
      this.conflictServerDraft = await this.service.getSnippetDraft(
        this.snippetId,
        this.locale,
      );
    } catch (e) {
      this.conflictComparisonError =
        e instanceof Error ? e.message : "读取服务器最新草稿失败";
    } finally {
      this.conflictComparisonLoading = false;
      this.notify();
    }
  }

  applyMergedConflict(mergedBody: SnippetBody): boolean {
    if (!this.conflictServerDraft || !this.sameBasis || this.busy) {
      return false;
    }
    const server = this.conflictServerDraft;
    this.draft = structuredClone(server.value);
    this.draftEtag = server.etag;
    this.savedBodySignature = JSON.stringify(server.value.body);
    this.conflictServerDraft = null;
    this.conflictComparisonError = "";
    this.body = structuredClone(mergedBody);
    this.invalidContent = "";
    this.retiredAsset = false;
    this.generation += 1;
    this.dirty = JSON.stringify(this.body) !== this.savedBodySignature;
    this.saveState = "saved";
    this.reloadToken += 1;
    this.notice = "已将合并结果载入编辑器，可继续微调后保存。";
    this.notify();
    return true;
  }

  async saveConflictMerged(mergedBody: SnippetBody): Promise<{
    ok: boolean;
    conflicted: boolean;
  }> {
    if (!this.conflictServerDraft || !this.sameBasis || this.busy) {
      return { ok: false, conflicted: false };
    }
    this.busy = true;
    this.notify();
    try {
      const saved = await this.service.saveSnippetDraft(
        this.snippetId,
        this.locale,
        {
          body: structuredClone(mergedBody),
          expectedApprovedRevision:
            this.conflictServerDraft.value.approvedRevision,
        },
        this.conflictServerDraft.etag,
      );
      this.draft = saved.value;
      this.draftEtag = saved.etag;
      this.body = structuredClone(saved.value.body);
      this.savedBodySignature = JSON.stringify(saved.value.body);
      this.saveState = "saved";
      this.dirty = false;
      this.retiredAsset = false;
      this.conflictServerDraft = null;
      this.conflictComparisonError = "";
      this.notice = "已保存合并后的复用内容草稿（未生成修订）。";
      this.busy = false;
      await this.load();
      return { ok: true, conflicted: false };
    } catch (e) {
      const status = (e as { status?: number }).status;
      const isConflict = status === 412 || status === 409;
      this.body = structuredClone(mergedBody);
      this.dirty = true;
      this.reloadToken += 1;
      this.notice = isConflict
        ? "服务器草稿在合并期间再次变化，已保留合并结果并刷新对比。"
        : e instanceof Error
          ? e.message
          : "保存合并结果失败";
      if (isConflict) {
        this.saveState = "conflict";
        void this.loadConflictComparison();
      }
      return { ok: false, conflicted: isConflict };
    } finally {
      if (this.busy) {
        this.busy = false;
        this.notify();
      }
    }
  }

  async saveConflictOverwrite(): Promise<{
    ok: boolean;
    conflicted: boolean;
  }> {
    if (
      !this.conflictServerDraft ||
      !this.sameBasis ||
      !this.body ||
      this.busy
    ) {
      return { ok: false, conflicted: false };
    }
    this.busy = true;
    this.notify();
    try {
      const saved = await this.service.saveSnippetDraft(
        this.snippetId,
        this.locale,
        {
          body: structuredClone(this.body),
          expectedApprovedRevision:
            this.conflictServerDraft.value.approvedRevision,
        },
        this.conflictServerDraft.etag,
      );
      this.draft = saved.value;
      this.draftEtag = saved.etag;
      this.savedBodySignature = JSON.stringify(saved.value.body);
      this.saveState = "saved";
      this.dirty = false;
      this.retiredAsset = false;
      this.conflictServerDraft = null;
      this.conflictComparisonError = "";
      this.notice = "已核对并使用本地内容替换服务器草稿。";
      this.busy = false;
      await this.load();
      return { ok: true, conflicted: false };
    } catch (e) {
      const status = (e as { status?: number }).status;
      const isConflict = status === 412 || status === 409;
      this.notice = isConflict
        ? "服务器草稿在确认期间再次变化，请重新读取比较；本地输入已保留。"
        : e instanceof Error
          ? e.message
          : "替换服务器草稿失败";
      if (isConflict) {
        this.saveState = "conflict";
        void this.loadConflictComparison();
      }
      return { ok: false, conflicted: isConflict };
    } finally {
      if (this.busy) {
        this.busy = false;
        this.notify();
      }
    }
  }

  async submitForReview(): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.notify();
    try {
      // Freeze binds the exact saved wire token: flush pending edits first and
      // take the basis from the save response, never from a stale closure.
      let basis: CoreSnippetDraft | null = this.draft;
      if (this.dirty || this.saving) {
        basis = await this.save();
      }
      if (!basis) throw new Error("草稿尚未成功保存，未冻结修订");
      if (
        !this.pendingFreeze ||
        this.pendingFreeze.input.expectedWorkingCopyVersion !==
          basis.workingCopyVersion ||
        this.pendingFreeze.input.expectedApprovedRevision !==
          basis.approvedRevision
      ) {
        this.pendingFreeze = {
          freezeKey: snippetIdempotencyKey("snpfreeze"),
          input: {
            expectedWorkingCopyVersion: basis.workingCopyVersion,
            expectedApprovedRevision: basis.approvedRevision,
          },
        };
      }
      const revision = await this.service.createSnippetRevision(
        this.snippetId,
        this.locale,
        this.pendingFreeze.input,
        this.pendingFreeze.freezeKey,
      );
      this.pendingFreeze = null;
      this.notice = `已冻结为不可变修订 #${revision.revision}（未批准）；请在修订历史中选择批准。消费者引用不受影响。`;
      await this.load();
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.notice =
        status === 409
          ? "冻结失败 (409)：草稿或批准基线已变化，请重新加载后重试。"
          : e instanceof Error
            ? e.message
            : "提交审核失败";
      return false;
    } finally {
      this.busy = false;
      this.notify();
    }
  }

  openReview(opts: {
    targetKind: "revision" | "draft";
    revisionNumber?: number;
    baseRevisionNumber?: number | null;
    initialView?: ReviewViewMode;
  }): void {
    this.reviewActionError = "";
    this.reviewActionSuccess = "";
    this.reviewInitialView = opts.initialView ?? "diff";
    this.review = computeInitialReviewSelection(this.revisions, {
      targetKind: opts.targetKind,
      revisionNumber: opts.revisionNumber,
      baseRevisionNumber: opts.baseRevisionNumber,
      approvedRevision: this.approvedRevision,
      preferredTargetRevision: this.latestPendingRevision?.revision ?? null,
    }).state;
    this.notify();
  }

  selectReviewTarget(nextValue: string): void {
    this.reviewActionError = "";
    this.reviewActionSuccess = "";
    this.review = selectReviewTarget(
      this.review,
      this.revisions,
      nextValue,
      this.approvedRevision,
    );
    this.notify();
  }

  selectReviewBase(nextValue: string): void {
    this.review = selectReviewBase(this.review, this.revisions, nextValue);
    this.notify();
  }

  // 批准精确修订：一次性 approvedAt/approvedBy 对；批准指针移动到该修订（ADR-018：无退回动作）。
  async approveReview(): Promise<boolean> {
    if (
      this.review.targetKind !== "revision" ||
      !this.review.targetRev ||
      this.busy
    ) {
      return false;
    }
    const revNum = this.review.targetRev.revision;
    this.busy = true;
    this.reviewActionError = "";
    this.reviewActionSuccess = "";
    this.notify();
    try {
      await this.service.approveSnippetRevision(
        this.snippetId,
        this.locale,
        revNum,
        { expectedApprovedRevision: this.draft?.approvedRevision ?? null },
        this.identityEtag,
        snippetIdempotencyKey("snpapprove"),
      );
      const [identity, draftTagged, revs] = await Promise.all([
        this.service.getSnippet(this.snippetId),
        this.service.getSnippetDraft(this.snippetId, this.locale),
        this.service.listSnippetRevisions(this.snippetId, this.locale),
      ]);
      this.snippet = identity.value;
      this.identityEtag = identity.etag;
      this.draft = draftTagged.value;
      this.draftEtag = draftTagged.etag;
      this.display = snippetDisplayStateFrom(
        identity.value,
        draftTagged.value,
        revs,
      );
      this.revisions = revs;
      this.review = {
        ...this.review,
        targetRev: revs.find((r) => r.revision === revNum) ?? null,
      };
      this.reviewMutated = true;
      this.reviewActionSuccess = `修订 #${revNum} 已批准；批准指针已移动，历史修订与既有消费者引用保持不变。`;
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.reviewActionError =
        status === 409
          ? "批准失败 (409)：该修订已批准或批准基线已变化。"
          : status === 412
            ? "批准失败 (412)：Snippet 标识已变化，请刷新后重试。"
            : e instanceof Error
              ? e.message
              : "批准失败";
      return false;
    } finally {
      this.busy = false;
      this.notify();
    }
  }

  async archive(): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.notify();
    try {
      await this.service.archiveSnippet(
        this.snippetId,
        this.identityEtag,
        snippetIdempotencyKey("snparchive"),
      );
      this.notice =
        "已归档：该 Snippet 的全部写路径已冻结；既有已批准引用仍可读取。";
      await this.load();
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.notice =
        status === 412
          ? "归档失败 (412)：Snippet 标识已变化，请刷新后重试。"
          : e instanceof Error
            ? e.message
            : "归档失败";
      return false;
    } finally {
      this.busy = false;
      this.notify();
    }
  }

  async restoreFromRevision(
    target: CoreSnippetRevision,
  ): Promise<{ ok: boolean; message?: string }> {
    if (!this.draft || this.restoreBusy || this.busy) {
      return { ok: false };
    }
    if (!this.canRestoreHistory) {
      this.restoreError =
        this.restoreDisabledReason ?? "当前状态不可还原历史修订到草稿";
      this.notify();
      return { ok: false };
    }
    this.restoreBusy = true;
    this.restoreError = "";
    this.notify();
    try {
      const saved = await this.service.saveSnippetDraft(
        this.snippetId,
        this.locale,
        {
          body: structuredClone(target.body),
          expectedApprovedRevision: this.draft.approvedRevision,
        },
        this.draftEtag,
      );
      this.draft = saved.value;
      this.draftEtag = saved.etag;
      this.body = structuredClone(saved.value.body);
      this.savedBodySignature = JSON.stringify(saved.value.body);
      this.dirty = false;
      this.invalidContent = "";
      this.retiredAsset = false;
      this.saveState = "saved";
      this.conflictServerDraft = null;
      this.conflictComparisonError = "";
      this.generation += 1;
      this.reloadToken += 1;
      try {
        this.display = snippetDisplayStateFrom(
          this.snippet ?? { lifecycle: "active" },
          saved.value,
          this.revisions,
        );
      } catch {
        // Restore already persisted; display refresh failure must not look like
        // a failed restore.
      }
      const msg = `已将修订 #${target.revision} 还原为当前草稿（未生成新修订）。`;
      this.notice = msg;
      return { ok: true, message: msg };
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 409 || status === 412) {
        this.saveState = "conflict";
      }
      this.restoreError = formatRestoreRevisionError(e);
      return { ok: false };
    } finally {
      this.restoreBusy = false;
      this.notify();
    }
  }

  consumeReviewMutated(): boolean {
    if (!this.reviewMutated) return false;
    this.reviewMutated = false;
    return true;
  }
}
