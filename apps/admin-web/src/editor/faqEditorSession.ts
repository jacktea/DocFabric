import { randomId } from "../utils/randomId.ts";
import { faqSubmissionState } from "../utils/editorialSync.ts";
import type { Tagged } from "../services/editorService.ts";
import { hasRetiredAssetIssue, retiredAssetMessage } from "../services/http.ts";
import {
  faqConflictOf,
  faqVariantOf,
  idempotencyKey,
  type CoreEditorialAction,
  type CoreFaq,
  type CoreFaqCategory,
  type CoreFaqCategoryAssignments,
  type CoreFaqEditorial,
  type CoreFaqRelatedDocument,
  type CoreFaqRevision,
  type CoreFaqVariantSummary,
  type CoreFaqWorkingCopy,
  type FaqAnswer,
  type FaqConflictContext,
  type FaqService,
} from "../services/faqService.ts";
import type { TrashService } from "../services/trashService.ts";
import { pickFallbackLocaleAfterDelete } from "../components/trash/trashFormatters.ts";
import type { Project } from "../types.ts";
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

const makeFaqBlockId = () => `b_${randomId().replace(/-/g, "").slice(0, 12)}`;

export type FaqSaveState = "saved" | "saving" | "error" | "conflict";

export interface FaqEditorSessionOptions {
  projectId: string;
  faqId: string;
  initialLocale?: string;
  defaultLocale?: string;
  service: FaqService;
  projectRole?: Project["role"];
  projectArchived?: boolean;
}

export class FaqEditorSession extends DualChannelNotifier {
  readonly projectId: string;
  readonly faqId: string;
  readonly defaultLocale: string;
  service: FaqService;
  projectRole?: Project["role"];
  projectArchived: boolean;
  locale: string;

  faq: CoreFaq | null = null;
  faqEtag = "";
  draft: CoreFaqWorkingCopy | null = null;
  draftEtag = "";
  editorial: Tagged<CoreFaqEditorial> | null = null;
  revisions: CoreFaqRevision[] = [];
  assignments: Tagged<CoreFaqCategoryAssignments> | null = null;
  allCategories: CoreFaqCategory[] = [];
  relatedDocs: { loading: boolean; items: CoreFaqRelatedDocument[] } = {
    loading: false,
    items: [],
  };

  loading = true;
  error = "";
  loadErrorStatus: number | undefined = undefined;
  notice = "";
  invalidContent = "";
  dirty = false;
  saveState: FaqSaveState = "saved";
  busy = false;
  question = "";
  answer: FaqAnswer | null = null;
  audience = "Customer";
  conflict: FaqConflictContext | null = null;
  reloadToken = 0;

  review: ReviewSelectionState<CoreFaqRevision> = {
    targetKind: "revision",
    targetRev: null,
    baseRev: null,
    switchError: "",
  };
  reviewInitialView: ReviewViewMode = "diff";
  reviewComment = "";
  reviewActionError = "";
  reviewActionSuccess = "";
  reviewMutated = false;

  restoreBusy = false;
  restoreError = "";

  private generation = 0;
  private loadSeq = 0;
  private saving: Promise<CoreFaqWorkingCopy | null> | null = null;
  private savedSignature = "";
  private pendingSubmit: {
    freezeKey: string;
    submitKey: string;
    input: {
      expectedWorkingCopyVersion: string;
      expectedApprovedRevision: number | null;
    };
    revision?: CoreFaqRevision;
  } | null = null;

  constructor(options: FaqEditorSessionOptions) {
    super();
    this.projectId = options.projectId;
    this.faqId = options.faqId;
    this.locale = options.initialLocale ?? "zh-CN";
    this.defaultLocale = options.defaultLocale ?? "zh-CN";
    this.service = options.service;
    this.projectRole = options.projectRole;
    this.projectArchived = Boolean(options.projectArchived);
  }

  updateContext(next: {
    service?: FaqService;
    projectRole?: Project["role"];
    projectArchived?: boolean;
  }): void {
    let changed = false;
    if (next.service && next.service !== this.service) {
      this.service = next.service;
      changed = true;
    }
    if (next.projectRole !== this.projectRole) {
      this.projectRole = next.projectRole;
      changed = true;
    }
    const archived = Boolean(next.projectArchived);
    if (archived !== this.projectArchived) {
      this.projectArchived = archived;
      changed = true;
    }
    if (changed) this.notify();
  }

  private computeSignature(
    q = this.question,
    aud = this.audience,
    ans = this.answer,
  ): string {
    return JSON.stringify([q, aud, ans]);
  }

  get writable(): boolean {
    return (
      this.editorial?.value.editorialState !== "archived" &&
      !this.projectArchived &&
      this.projectRole !== "viewer" &&
      this.projectRole !== "reviewer" &&
      !this.busy
    );
  }

  get editorialState(): "draft" | "in_review" | "approved" | "archived" {
    return this.editorial?.value.editorialState ?? "draft";
  }

  get reviewRevision(): number | null {
    return this.editorial?.value.reviewRevision ?? null;
  }

  get approvedRevision(): number | null {
    return this.editorial?.value.approvedRevision ?? null;
  }

  get currentVariant(): CoreFaqVariantSummary | null {
    return this.faq ? faqVariantOf(this.faq, this.locale) : null;
  }

  get approvedSnapshot(): CoreFaqRevision | null {
    const rev = this.approvedRevision;
    return rev !== null
      ? (this.revisions.find((r) => r.revision === rev) ?? null)
      : null;
  }

  get sortedRevisionsAsc(): CoreFaqRevision[] {
    return sortRevisionsAsc(this.revisions);
  }

  get orderedVariants(): CoreFaqVariantSummary[] {
    const baseVariants: CoreFaqVariantSummary[] = this.faq?.variants?.length
      ? this.faq.variants
      : (this.faq?.locales ?? [this.locale]).map((loc) => ({
          locale: loc,
          question: loc === this.locale ? this.question : "",
          editorialState:
            loc === this.locale ? this.editorialState : ("draft" as const),
          approvedRevision: loc === this.locale ? this.approvedRevision : null,
          reviewRevision: loc === this.locale ? this.reviewRevision : null,
        }));
    return [...baseVariants].sort((a, b) => {
      const aCurr = a.locale === this.locale ? 0 : 1;
      const bCurr = b.locale === this.locale ? 0 : 1;
      return aCurr - bCurr;
    });
  }

  get assignedIds(): string[] {
    return this.assignments?.value.categories.map((c) => c.categoryId) ?? [];
  }

  get categoriesNotAssigned(): CoreFaqCategory[] {
    const assigned = new Set(this.assignedIds);
    return [...this.allCategories]
      .filter((c) => !assigned.has(c.categoryId))
      .sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
      );
  }

  get sameBasis(): boolean {
    return Boolean(
      this.conflict &&
      this.conflict.comparable &&
      this.conflict.expectedApprovedRevision ===
        this.conflict.latestWorkingCopy.approvedRevision,
    );
  }

  submissionState(previewMode: boolean) {
    return faqSubmissionState({
      editorialState: this.editorialState,
      approvedRevision: this.approvedRevision,
      approvedSnapshot: this.approvedSnapshot,
      draft: {
        question: this.question,
        audience: this.audience,
        answer: this.answer,
      },
      writable: this.writable,
      previewMode,
    });
  }

  get canRestoreHistory(): boolean {
    return (
      this.editorial?.value.editorialState !== "archived" &&
      !this.projectArchived &&
      this.projectRole !== "viewer" &&
      this.projectRole !== "reviewer" &&
      this.saveState !== "conflict" &&
      this.saveState !== "saving" &&
      !this.busy &&
      !this.restoreBusy
    );
  }

  get restoreDisabledReason(): string | undefined {
    if (
      this.editorial?.value.editorialState === "archived" ||
      this.projectArchived
    ) {
      return "当前项目或 FAQ 语言变体已归档冻结，无法还原草稿。";
    }
    if (this.projectRole === "viewer" || this.projectRole === "reviewer") {
      return "当前账号无 FAQ 编辑权限，无法修改草稿。";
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

  get canApproveReview(): boolean {
    const isDraftTarget = this.review.targetKind === "draft";
    const isPending = this.editorialState === "in_review";
    const isArchived =
      this.projectArchived || this.editorialState === "archived";
    const viewingPendingTarget =
      !isDraftTarget &&
      isPending &&
      this.review.targetRev?.revision === this.reviewRevision;
    return (
      !isDraftTarget &&
      !isArchived &&
      this.projectRole !== "viewer" &&
      this.projectRole !== "editor" &&
      viewingPendingTarget &&
      !this.busy
    );
  }

  setNotice(message: string): void {
    this.notice = message;
    this.notify();
  }

  setReviewComment(value: string): void {
    this.reviewComment = value;
    this.notify();
  }

  clearConflict(): void {
    this.conflict = null;
    if (this.saveState === "conflict") {
      this.saveState = "saved";
    }
    this.notify();
  }

  async refreshFaqTag(): Promise<string> {
    if (this.faqEtag) return this.faqEtag;
    const latest = await this.service.getFaq(this.faqId);
    this.faq = latest.value;
    this.faqEtag = latest.etag;
    this.notify();
    return latest.etag;
  }

  async refreshDerived(activeLocale = this.locale): Promise<void> {
    this.relatedDocs = { ...this.relatedDocs, loading: true };
    this.notify();
    try {
      const items = await this.service.getFaqRelatedDocuments(
        this.faqId,
        activeLocale,
      );
      if (this.locale !== activeLocale) return;
      this.relatedDocs = { loading: false, items };
    } catch {
      if (this.locale !== activeLocale) return;
      this.relatedDocs = { loading: false, items: [] };
    }
    this.notify();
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

    // 先读 identity 再读 per-Locale 面：两者同为掩码 404，但 UI 文案必须
    // 区分「FAQ 不存在」与「该语言实体缺失」，不能混为一谈。
    let identityResolved = false;
    try {
      const faqTagged = await this.service.getFaq(this.faqId);
      identityResolved = true;
      const [
        draftTagged,
        editorialTagged,
        revs,
        assignmentTagged,
        categoryRes,
      ] = await Promise.all([
        this.service.getFaqWorkingCopy(this.faqId, targetLocale),
        this.service.getFaqEditorial(this.faqId, targetLocale),
        this.service.listFaqRevisions(this.faqId, targetLocale),
        this.service.getFaqCategoryAssignments(this.faqId),
        this.service.listFaqCategories(this.projectId),
      ]);
      if (seq !== this.loadSeq) return;

      this.faq = faqTagged.value;
      this.faqEtag = faqTagged.etag;
      this.draft = draftTagged.value;
      this.draftEtag = draftTagged.etag;
      this.editorial = editorialTagged;
      this.revisions = revs;
      this.assignments = assignmentTagged;
      this.allCategories = categoryRes;
      this.question = draftTagged.value.question;
      this.audience = draftTagged.value.audience;
      this.answer = structuredClone(draftTagged.value.answer);
      this.savedSignature = this.computeSignature(
        draftTagged.value.question,
        draftTagged.value.audience,
        draftTagged.value.answer,
      );
      this.dirty = false;
      this.invalidContent = "";
      this.saveState = "saved";
      this.conflict = null;
      this.pendingSubmit = null;
      this.reloadToken += 1;
      void this.refreshDerived(targetLocale);
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.loadErrorStatus = errorStatus(e);
      const status = (e as { status?: number }).status;
      this.error =
        status === 404 && identityResolved
          ? `该语言 (${targetLocale}) 尚无草稿；请先添加该语言变体。`
          : status === 404
            ? "FAQ 不存在或不可见。"
            : e instanceof Error
              ? e.message
              : "加载失败";
    } finally {
      if (seq === this.loadSeq) {
        this.loading = false;
        this.notify();
      }
    }
  }

  switchLocale(nextLocale: string): void {
    if (nextLocale === this.locale) return;
    this.conflict = null;
    this.dirty = false;
    this.invalidContent = "";
    this.saveState = "saved";
    this.pendingSubmit = null;
    void this.load(nextLocale);
  }

  changeQuestion(value: string): void {
    this.question = value;
    this.generation += 1;
    if (this.computeSignature() !== this.savedSignature) {
      this.dirty = true;
    }
    this.notify();
  }

  changeAudience(value: string): void {
    if (this.audience === value) return;
    this.audience = value;
    this.generation += 1;
    if (this.computeSignature() !== this.savedSignature) {
      this.dirty = true;
    }
    this.notify();
  }

  changeAnswer(next: FaqAnswer | null, invalid: string): void {
    const prevInvalid = this.invalidContent;
    const prevDirty = this.dirty;
    this.invalidContent = invalid;
    if (!next) {
      if (prevInvalid !== invalid) this.notify();
      return;
    }
    this.answer = next;
    this.generation += 1;
    if (this.computeSignature() !== this.savedSignature) {
      this.dirty = true;
    }
    if (!prevDirty && this.dirty) {
      this.notify();
    } else if (prevInvalid !== invalid) {
      this.notify();
    } else {
      this.notifyContent();
    }
  }

  save(): Promise<CoreFaqWorkingCopy | null> {
    if (this.saving) return this.saving;
    if (!this.draft || !this.answer) return Promise.resolve(null);
    const currentDraft = this.draft;
    const sentQuestion = this.question.trim();
    const sentAudience = this.audience as CoreFaqWorkingCopy["audience"];
    const sentAnswer = structuredClone(this.answer);
    const generation = this.generation;
    const saveLocale = this.locale;

    this.saveState = "saving";
    this.notify();

    this.saving = (async () => {
      try {
        const saved = await this.service.saveFaqWorkingCopy(
          this.faqId,
          saveLocale,
          {
            expectedApprovedRevision: currentDraft.approvedRevision,
            question: sentQuestion,
            audience: sentAudience,
            answer: sentAnswer,
          },
          this.draftEtag,
        );
        this.draft = saved.value;
        this.draftEtag = saved.etag;
        this.savedSignature = this.computeSignature(
          saved.value.question,
          saved.value.audience,
          saved.value.answer,
        );
        this.saveState = "saved";
        if (generation === this.generation) {
          this.dirty = false;
        }
        this.conflict = null;
        await this.refreshDerived(saveLocale);
        return saved.value;
      } catch (e) {
        const conflictContext = faqConflictOf(e);
        if (conflictContext) {
          this.conflict = conflictContext;
          this.saveState = "conflict";
          return null;
        }
        this.saveState = "error";
        const status = (e as { status?: number }).status;
        this.notice =
          status === 422 && hasRetiredAssetIssue((e as { body?: unknown }).body)
            ? retiredAssetMessage
            : status === 422
              ? "保存被拒绝 (422)：请检查答案中的关联文档引用是否有效。本地输入已保留。"
              : status === 428
                ? "缺少 If-Match 前置条件 (428)；请重新载入后再保存。"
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

  applyMergedConflict(merged: {
    question: string;
    audience: string;
    answer: FaqAnswer;
  }): boolean {
    if (!this.conflict || !this.sameBasis || this.busy) {
      return false;
    }
    const server = this.conflict.latestWorkingCopy;
    const serverEtag = this.conflict.latestETag;
    this.draft = structuredClone(server);
    this.draftEtag = serverEtag;
    this.savedSignature = this.computeSignature(
      server.question,
      server.audience,
      server.answer,
    );
    this.conflict = null;
    this.question = merged.question;
    this.audience = merged.audience;
    this.answer = structuredClone(merged.answer);
    this.invalidContent = "";
    this.generation += 1;
    this.dirty = this.computeSignature() !== this.savedSignature;
    this.saveState = "saved";
    this.reloadToken += 1;
    this.notice = "已将合并结果载入编辑器，可继续微调后保存。";
    this.notify();
    return true;
  }

  async saveConflictMerged(merged: {
    question: string;
    audience: string;
    answer: FaqAnswer;
  }): Promise<{
    ok: boolean;
    conflicted: boolean;
  }> {
    if (!this.conflict || !this.sameBasis || this.busy) {
      return { ok: false, conflicted: false };
    }
    const trimmedQuestion = merged.question.trim();
    if (!trimmedQuestion) {
      this.notice = "FAQ 问题不能为空。";
      this.notify();
      return { ok: false, conflicted: false };
    }
    this.busy = true;
    this.notify();
    try {
      const saved = await this.service.saveFaqWorkingCopy(
        this.faqId,
        this.locale,
        {
          expectedApprovedRevision:
            this.conflict.latestWorkingCopy.approvedRevision,
          question: trimmedQuestion,
          audience: merged.audience as CoreFaqWorkingCopy["audience"],
          answer: structuredClone(merged.answer),
        },
        this.conflict.latestETag,
      );
      this.draft = saved.value;
      this.draftEtag = saved.etag;
      this.question = saved.value.question;
      this.audience = saved.value.audience;
      this.answer = structuredClone(saved.value.answer);
      this.savedSignature = this.computeSignature(
        saved.value.question,
        saved.value.audience,
        saved.value.answer,
      );
      this.saveState = "saved";
      this.dirty = false;
      this.conflict = null;
      this.notice = "已保存合并后的 FAQ 草稿（未生成修订）。";
      this.busy = false;
      await this.load();
      return { ok: true, conflicted: false };
    } catch (e) {
      this.question = trimmedQuestion;
      this.audience = merged.audience;
      this.answer = structuredClone(merged.answer);
      this.dirty = true;
      this.reloadToken += 1;
      const again = faqConflictOf(e);
      if (again) {
        this.conflict = again;
        this.saveState = "conflict";
        this.notice =
          "服务器草稿在合并期间再次变化，已保留合并结果并刷新对比。";
        return { ok: false, conflicted: true };
      }
      this.notice = e instanceof Error ? e.message : "保存合并结果失败";
      return { ok: false, conflicted: false };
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
    if (!this.conflict || !this.sameBasis || !this.answer || this.busy) {
      return { ok: false, conflicted: false };
    }
    this.busy = true;
    this.notify();
    try {
      const saved = await this.service.saveFaqWorkingCopy(
        this.faqId,
        this.locale,
        {
          expectedApprovedRevision:
            this.conflict.latestWorkingCopy.approvedRevision,
          question: this.question.trim(),
          audience: this.audience as CoreFaqWorkingCopy["audience"],
          answer: structuredClone(this.answer),
        },
        this.conflict.latestETag,
      );
      this.draft = saved.value;
      this.draftEtag = saved.etag;
      this.savedSignature = this.computeSignature(
        saved.value.question,
        saved.value.audience,
        saved.value.answer,
      );
      this.saveState = "saved";
      this.dirty = false;
      this.conflict = null;
      this.notice = "已保留本地输入并覆盖服务器草稿。";
      this.busy = false;
      await this.load();
      return { ok: true, conflicted: false };
    } catch (e) {
      const again = faqConflictOf(e);
      if (again) {
        this.conflict = again;
        this.saveState = "conflict";
        return { ok: false, conflicted: true };
      }
      this.notice = e instanceof Error ? e.message : "覆盖保存失败";
      return { ok: false, conflicted: false };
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
      let basis: CoreFaqWorkingCopy | null = this.draft;
      if (this.dirty || this.saving) {
        basis = await this.save();
      }
      if (!basis) {
        return false;
      }
      if (
        !this.pendingSubmit ||
        this.pendingSubmit.input.expectedWorkingCopyVersion !==
          basis.workingCopyVersion ||
        this.pendingSubmit.input.expectedApprovedRevision !==
          basis.approvedRevision
      ) {
        this.pendingSubmit = {
          freezeKey: idempotencyKey("faqfreeze"),
          submitKey: idempotencyKey("faqed"),
          input: {
            expectedWorkingCopyVersion: basis.workingCopyVersion,
            expectedApprovedRevision: basis.approvedRevision,
          },
        };
      }
      const p = this.pendingSubmit;
      p.revision ??= await this.service.createFaqRevision(
        this.faqId,
        this.locale,
        p.input,
        p.freezeKey,
      );
      // 冻结后必须显式 applyFaqEditorialAction(submit) 把编校状态推进到
      // in_review 并绑定精确审核目标（两步是两个契约操作，缺一则审核
      // 目标不存在、批准/退回无从谈起）。
      const currentEditorial = await this.service.getFaqEditorial(
        this.faqId,
        this.locale,
      );
      await this.service.applyFaqEditorialAction(
        this.faqId,
        this.locale,
        {
          action: "submit",
          revision: p.revision.revision,
          expectedApprovedRevision: p.input.expectedApprovedRevision,
        },
        currentEditorial.etag,
        p.submitKey,
      );
      const revNum = p.revision.revision;
      this.pendingSubmit = null;
      this.notice = `修订 #${revNum} 已冻结并提交审核；可在属性面板批准或退回。`;
      await this.load();
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.notice =
        status === 409
          ? "提交失败 (409)：草稿或批准基线已变化，请重新加载后重试。"
          : e instanceof Error
            ? e.message
            : "提交审核失败";
      return false;
    } finally {
      this.busy = false;
      this.notify();
    }
  }

  async applyEditorialAction(
    action: CoreEditorialAction,
    successMessage: string,
  ): Promise<boolean> {
    if (!this.editorial) return false;
    this.busy = true;
    this.notify();
    try {
      await this.service.applyFaqEditorialAction(
        this.faqId,
        this.locale,
        action,
        this.editorial.etag,
        idempotencyKey("faqed"),
      );
      this.notice = successMessage;
      await this.load();
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.notice =
        status === 409
          ? "操作被拒绝 (409)：编校状态或审核目标已变化，请刷新后重试。"
          : status === 412
            ? "操作失败 (412)：编校上下文已变化，请刷新后重试。"
            : e instanceof Error
              ? e.message
              : "操作失败";
      return false;
    } finally {
      this.busy = false;
      this.notify();
    }
  }

  archive(): Promise<boolean> {
    if (!this.editorial) return Promise.resolve(false);
    return this.applyEditorialAction(
      {
        action: "archive",
        revision: null,
        expectedApprovedRevision: this.editorial.value.approvedRevision,
      },
      "已归档：该语言变体不可再编辑，且不可恢复。",
    );
  }

  async addLocale(
    newLocale: string,
    localeQuestion: string,
    firstParagraph: string,
  ): Promise<{ ok: boolean; switchedLocale?: string }> {
    if (this.busy) return { ok: false };
    this.busy = true;
    this.notify();
    try {
      const input = {
        locale: newLocale,
        question: localeQuestion.trim(),
        audience: this.audience as CoreFaqWorkingCopy["audience"],
        answer: {
          schema: "kdoc" as const,
          version: 1 as const,
          type: "document" as const,
          content: [
            {
              type: "paragraph" as const,
              id: makeFaqBlockId(),
              content: [{ type: "text" as const, text: firstParagraph.trim() }],
            },
          ],
        },
      };
      let created: CoreFaq;
      if (this.service.createFaqVariant) {
        const tagged = await this.service.createFaqVariant(
          this.faqId,
          input,
          idempotencyKey("faqlocale"),
        );
        created = tagged.value;
        if (tagged.etag) this.faqEtag = tagged.etag;
      } else {
        created = await this.service.createFaqLocale(
          this.faqId,
          input,
          idempotencyKey("faqlocale"),
        );
      }
      this.faq = this.faq
        ? {
            ...this.faq,
            locales: created.locales,
            variants: created.variants,
            deletedVariants: created.deletedVariants,
          }
        : created;
      if (this.dirty) {
        this.notice = `已添加语言变体 ${newLocale}；当前草稿有未保存修改，保存后再切换到该语言。`;
        return { ok: true };
      }
      this.notice = `已添加语言变体 ${newLocale}，拥有独立的草稿与编校状态。`;
      this.busy = false;
      await this.load(newLocale);
      return { ok: true, switchedLocale: newLocale };
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.notice =
        status === 409
          ? "该语言已存在 (409)。"
          : e instanceof Error
            ? e.message
            : "添加语言失败";
      return { ok: false };
    } finally {
      if (this.busy) {
        this.busy = false;
        this.notify();
      }
    }
  }

  async toggleCategory(categoryId: string): Promise<void> {
    if (!this.assignments) return;
    const assigned = this.assignedIds;
    const next = assigned.includes(categoryId)
      ? assigned.filter((id) => id !== categoryId)
      : [...assigned, categoryId];
    try {
      const updated = await this.service.replaceFaqCategoryAssignments(
        this.faqId,
        next,
        this.assignments.etag,
        idempotencyKey("faqassign"),
      );
      this.assignments = updated;
      if (this.faq) {
        this.faq = { ...this.faq, categories: updated.value.categories };
      }
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.notice =
        status === 422
          ? "分类保存失败 (422)：只能关联本项目的可用分类。"
          : status === 412
            ? "分类已变化 (412)，请刷新后重试。"
            : e instanceof Error
              ? e.message
              : "分类保存失败";
    }
    this.notify();
  }

  async refreshCategories(): Promise<void> {
    try {
      const [assignmentTagged, categoryRes] = await Promise.all([
        this.service.getFaqCategoryAssignments(this.faqId),
        this.service.listFaqCategories(this.projectId),
      ]);
      this.assignments = assignmentTagged;
      this.allCategories = categoryRes;
      if (this.faq) {
        this.faq = {
          ...this.faq,
          categories: assignmentTagged.value.categories,
        };
      }
    } catch (e) {
      this.notice = e instanceof Error ? e.message : "分类刷新失败";
    }
    this.notify();
  }

  async deleteVariant(
    trashService: TrashService,
    targetLocale: string,
  ): Promise<{ fallbackLocale: string | null }> {
    const etagToUse = await this.refreshFaqTag();
    const updated = await trashService.deleteFaqVariant(
      this.faqId,
      targetLocale,
      etagToUse,
    );
    this.faq = updated.value;
    if (updated.etag) this.faqEtag = updated.etag;
    if (targetLocale === this.locale) {
      const fallback = pickFallbackLocaleAfterDelete(
        updated.value.locales,
        this.defaultLocale,
      );
      if (fallback) {
        this.dirty = false;
        await this.load(fallback);
      }
      return { fallbackLocale: fallback };
    }
    this.notify();
    return { fallbackLocale: null };
  }

  async restoreVariant(
    trashService: TrashService,
    targetLocale: string,
  ): Promise<void> {
    const etagToUse = await this.refreshFaqTag();
    const restored = await trashService.restoreFaqVariant(
      this.faqId,
      targetLocale,
      etagToUse,
    );
    this.faq = restored.value;
    if (restored.etag) this.faqEtag = restored.etag;
    this.notify();
  }

  async purgeVariant(
    trashService: TrashService,
    targetLocale: string,
  ): Promise<void> {
    const etagToUse = await this.refreshFaqTag();
    await trashService.purgeFaqVariant(this.faqId, targetLocale, etagToUse);
    const fresh = await this.service.getFaq(this.faqId);
    this.faq = fresh.value;
    this.faqEtag = fresh.etag;
    this.notify();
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
      preferredTargetRevision: this.reviewRevision,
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

  async approveReview(): Promise<boolean> {
    if (
      this.review.targetKind !== "revision" ||
      !this.editorial ||
      !this.review.targetRev ||
      this.busy
    ) {
      return false;
    }
    this.busy = true;
    this.reviewActionError = "";
    this.reviewActionSuccess = "";
    this.notify();
    try {
      const updated = await this.service.applyFaqEditorialAction(
        this.faqId,
        this.locale,
        {
          action: "approve",
          revision: this.review.targetRev.revision,
          expectedApprovedRevision: this.editorial.value.approvedRevision,
          ...(this.reviewComment.trim()
            ? { reason: this.reviewComment.trim() }
            : {}),
        },
        this.editorial.etag,
        idempotencyKey("faqed"),
      );
      this.editorial = updated;
      this.reviewMutated = true;
      this.reviewActionSuccess = `已批准不可变修订 #${this.review.targetRev.revision}。批准只让该修订成为后续快照与构建可选取的候选，不直接发布；线上站点继续使用原快照。`;
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.reviewActionError =
        status === 409 || status === 412
          ? "审核上下文已变化（409/412 并发冲突），请核对最新状态；您的审校批注已保留。"
          : status === 403
            ? "无权执行批准操作（403 禁止访问）；您的审校批注已保留。"
            : e instanceof Error
              ? `${e.message}；您的审校批注已保留。`
              : "批准失败，本地输入已保留。";
      return false;
    } finally {
      this.busy = false;
      this.notify();
    }
  }

  async returnReview(): Promise<boolean> {
    if (
      this.review.targetKind !== "revision" ||
      !this.editorial ||
      !this.review.targetRev ||
      this.busy
    ) {
      return false;
    }
    if (!this.reviewComment.trim()) {
      this.reviewActionError = "退回修改必须填写退回理由 / 审校批注。";
      this.notify();
      return false;
    }
    this.busy = true;
    this.reviewActionError = "";
    this.reviewActionSuccess = "";
    this.notify();
    try {
      const updated = await this.service.applyFaqEditorialAction(
        this.faqId,
        this.locale,
        {
          action: "return",
          revision: this.review.targetRev.revision,
          expectedApprovedRevision: this.editorial.value.approvedRevision,
          reason: this.reviewComment.trim(),
        },
        this.editorial.etag,
        idempotencyKey("faqed"),
      );
      this.editorial = updated;
      this.reviewMutated = true;
      this.reviewActionSuccess = `已退回修订 #${this.review.targetRev.revision} 至草稿状态，历史已批准基准保持不变。`;
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.reviewActionError =
        status === 409 || status === 412
          ? "审核上下文已变化（409/412 并发冲突），请核对最新状态；您的审校批注已保留。"
          : status === 403
            ? "无权执行退回操作（403 禁止访问）；您的审校批注已保留。"
            : e instanceof Error
              ? `${e.message}；您的审校批注已保留。`
              : "退回失败，本地输入已保留。";
      return false;
    } finally {
      this.busy = false;
      this.notify();
    }
  }

  async restoreFromRevision(
    target: CoreFaqRevision,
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
      const saved = await this.service.saveFaqWorkingCopy(
        this.faqId,
        this.locale,
        {
          expectedApprovedRevision: this.draft.approvedRevision,
          question: target.question,
          audience: target.audience,
          answer: structuredClone(target.answer),
        },
        this.draftEtag,
      );
      this.draft = saved.value;
      this.draftEtag = saved.etag;
      this.question = saved.value.question;
      this.audience = saved.value.audience;
      this.answer = structuredClone(saved.value.answer);
      this.savedSignature = this.computeSignature(
        saved.value.question,
        saved.value.audience,
        saved.value.answer,
      );
      this.dirty = false;
      this.invalidContent = "";
      this.saveState = "saved";
      this.conflict = null;
      this.generation += 1;
      this.reloadToken += 1;
      try {
        await this.refreshDerived(this.locale);
      } catch {
        // Restore already persisted; derived refresh failure must not look like
        // a failed restore. The next reload recomputes lists/revisions.
      }
      const msg = `已将修订 #${target.revision} 还原为当前草稿（未生成新修订）。`;
      this.notice = msg;
      return { ok: true, message: msg };
    } catch (e) {
      const conflictContext = faqConflictOf(e);
      if (conflictContext) {
        this.conflict = conflictContext;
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
