import { useEditorProperties } from "../../editor/EditorProperties.tsx";
import { useDrawingEditorHost } from "../../editor/useDrawingEditorHost.tsx";
("../editor/ContentEditorHeader.tsx");
("../editor/RevisionHistoryModal.tsx");
("../editor/RestoreRevisionDialog.tsx");
import { formatRestoreRevisionError } from "../../../editor/restoreRevision.ts";
("../editor/ContentConflictDialog.tsx");
import type { ReviewViewMode } from "../../editor/revisionFullText.ts";
import {
  loadEditorVariantPreference,
  saveEditorVariantPreference,
  useLayoutPreferencesOptional,
  type EditorWidthMode,
} from "../../layout/layoutPreferences.tsx";
import {
  hasRetiredAssetIssue,
  retiredAssetMessage,
} from "../../../services/http.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
("../patterns/AsyncState.tsx");
("../patterns/ConfirmAction.tsx");
("../patterns/CopyableId.tsx");
("../patterns/HelpTip.tsx");
("../patterns/ModalDialog.tsx");
("../patterns/StatusBadge.tsx");
import { toast } from "@docfabric/ui";
import { faqSubmissionState } from "../../../utils/editorialSync.ts";
("@docfabric/ui/components/input");
("@docfabric/ui/components/label");
("@docfabric/ui/components/icon");
("@docfabric/ui/components/textarea");
import {
  HttpTrashService,
  type TrashService,
} from "../../../services/trashService.ts";
("../trash/DeleteDocumentModal.tsx");
("../trash/DeleteVariantModal.tsx");
("../trash/TrashConfirmDialogs.tsx");
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../../services/http";
import { getSchema } from "@tiptap/core";
import { errorStatus } from "../../common/listStates.ts";
import { optionalLoadFailure } from "../../../utils/optionalLoad.ts";
import {
  createAttachmentDisplayRef,
  createFaqEditorExtensions,
  createImageDisplayRef,
  newBlockId,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import {
  type KdocAssetRequest,
  type KdocEditorHandle,
  type KdocEditorVariant,
} from "@docfabric/kdoc-editor";
import { useInlineDocumentLinks } from "../../editor/useInlineDocumentLinks.tsx";
import { createPreviewHost } from "../../../editor/previewHost.ts";
import type { EditorService, Tagged } from "../../../services/editorService.ts";
import { HttpEditorService } from "../../../services/editorService.ts";
import type { AssetService } from "../../../services/assetService.ts";
import { HttpAssetService } from "../../../services/assetService.ts";
import { HttpSnippetService } from "../../../services/snippetService.ts";
("../assets/AssetPickerModal.tsx");
("../snippets/SnippetPickerModal.tsx");
("../snippets/snippetPickerModel.ts");
import type {
  CoreEditorialAction,
  CoreFaq,
  CoreFaqCategoryAssignments,
  CoreFaqEditorial,
  CoreFaqRevision,
  CoreFaqWorkingCopy,
  FaqAnswer,
  FaqConflictContext,
  FaqService,
} from "../../../services/faqService.ts";
import {
  HttpFaqService,
  faqConflictOf,
  faqVariantOf,
  idempotencyKey,
} from "../../../services/faqService.ts";
("../sites/siteAccess.ts");
import { sortCategoriesForDisplay } from "../faqList.ts";
("./faq-parts/AddLocaleDialog.tsx");
("../common/localeCatalog.ts");
("../spaces/SpaceMetadataFields.tsx");
import {
  aiService as defaultAiService,
  type AiService,
  type OrganizationAiSettings,
  type ProjectAiSettings,
} from "../../../services/aiService.ts";
import type { Project } from "../../../types.ts";
import { buildKdocAiAssistant } from "../../editor/createKdocAiAssistant.ts";
import "@docfabric/kdoc-editor/styles.css";
import { demoServices } from "../../../services/demoServices.ts";

/**
 * FAQ 答案插入项：由 FAQ_ANSWER_RESTRICTION 推导，不放宽允许块集合。
 * 2026-11-27 P2-T097：新增「复用内容 (Snippet)」入口，但仅开放可编辑副本模式；
 * 文档摘录（documentRef 只承接既有内容）与 API 引用仍不入目录。
 */
/** 语言变体 chip 内的状态圆点（与 FaqStateChip 同色系）。 */
/** 关联文档状态：面向作者的短标签，不显示契约枚举值。 */
/** Adapter boundary: fail closed on unknown/invalid KDoc instead of rendering guesses. */

/** 编辑器与预览共用：解析失败时不渲染猜测内容。 */
export function useFaqEditorData({
  projectId,
  faqId,
  initialLocale = "zh-CN",
  projectRole,
  projectArchived = false,
  demo = false,
  faqService,
  injectedTrashService,
  injectedAiService,
}: {
  projectId: string;
  faqId: string;
  initialLocale?: string;
  projectRole?: Project["role"];
  projectArchived?: boolean;
  demo?: boolean;
  faqService?: FaqService;
  injectedTrashService?: TrashService;
  injectedAiService?: AiService;
}) {
  const demoMode = demo;
  const effectiveTrashService = useMemo<TrashService>(
    () =>
      injectedTrashService ??
      (demoMode
        ? demoServices().trash()
        : new HttpTrashService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedTrashService, demoMode],
  );
  const effectiveAiService = useMemo<AiService>(
    () =>
      injectedAiService ?? (demoMode ? demoServices().ai() : defaultAiService),
    [injectedAiService, demoMode],
  );
  const [aiSettingsError, setAiSettingsError] = useState<string | null>(null);
  const [projectAiSettings, setProjectAiSettings] =
    useState<ProjectAiSettings | null>(null);
  const [orgAiSettings, setOrgAiSettings] =
    useState<OrganizationAiSettings | null>(null);
  useEffect(() => {
    let live = true;
    effectiveAiService
      .getProjectAiSettings(projectId)
      .then(async (settings) => {
        if (!live) return;
        setAiSettingsError(null);
        setProjectAiSettings(settings.value);
        try {
          const orgRes = await effectiveAiService.getOrganizationAiSettings(
            settings.value.organizationId,
          );
          if (live) setOrgAiSettings(orgRes.value);
        } catch (failure: unknown) {
          if (!live) return;
          setOrgAiSettings(null);
          setAiSettingsError(
            optionalLoadFailure(failure, "组织 AI 设置") ?? null,
          );
        }
      })
      .catch((failure: unknown) => {
        if (!live) return;
        setProjectAiSettings(null);
        setOrgAiSettings(null);
        setAiSettingsError(optionalLoadFailure(failure, "项目 AI 设置"));
      });
    return () => {
      live = false;
    };
  }, [effectiveAiService, projectId]);
  const baseService = useMemo(
    () =>
      faqService ??
      (demoMode
        ? demoServices().faq()
        : new HttpFaqService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [faqService, demoMode],
  );
  const [service, setService] = useState<FaqService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  // 显示期上下文（documentRef 标题 / image NodeView）：与 DocumentEditor 同款稳定 ref。
  const editorService = useMemo<EditorService>(
    () => new HttpEditorService(DEFAULT_API_BASE_URL, ""),
    [],
  );
  const assetService = useMemo<AssetService>(
    () =>
      demoMode
        ? demoServices().asset()
        : new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const snippetService = useMemo(
    () =>
      demoMode
        ? demoServices().snippet()
        : new HttpSnippetService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const drawingHost = useDrawingEditorHost({
    projectId,
    demo: service.demo,
  });
  const previewHost = useMemo<KdocPreviewHostRef>(
    () => ({ current: null }),
    [],
  );
  const imageDisplay = useMemo(() => createImageDisplayRef(assetService), []);
  imageDisplay.current.assetService = assetService;
  // 附件显示上下文：FAQ 限制集不含 attachment，仍按引擎契约传入同一适配器。
  const attachmentDisplay = useMemo(
    () => createAttachmentDisplayRef(assetService),
    [],
  );
  attachmentDisplay.current.assetService = assetService;

  const [locale, setLocale] = useState(initialLocale);
  previewHost.current = useMemo(
    () =>
      createPreviewHost({
        locale,
        projectId,
        assetService,
        drawings: drawingHost.kdocDrawingService,
        editorService,
        snippetService,
      }),
    [
      assetService,
      drawingHost.kdocDrawingService,
      editorService,
      locale,
      projectId,
      snippetService,
    ],
  );
  const [faq, setFaq] = useState<CoreFaq | null>(null);
  const [faqEtag, setFaqEtag] = useState("");
  const [draft, setDraft] = useState<CoreFaqWorkingCopy | null>(null);
  const [draftEtag, setDraftEtag] = useState("");
  const [deleteFaqOpen, setDeleteFaqOpen] = useState(false);
  const [deleteVariantLocale, setDeleteVariantLocale] = useState<string | null>(
    null,
  );
  const [deletedVariantsExpanded, setDeletedVariantsExpanded] = useState(false);
  const [restoreVariantBusyLocale, setRestoreVariantBusyLocale] = useState<
    string | null
  >(null);
  const [purgeVariantLocale, setPurgeVariantLocale] = useState<string | null>(
    null,
  );
  const [purgeVariantBusy, setPurgeVariantBusy] = useState(false);
  const [purgeVariantError, setPurgeVariantError] = useState<string | null>(
    null,
  );
  const faqMoreTriggerRef = useRef<HTMLButtonElement>(null);
  const [editorial, setEditorial] = useState<Tagged<CoreFaqEditorial> | null>(
    null,
  );
  const [revisions, setRevisions] = useState<CoreFaqRevision[]>([]);
  const [assignments, setAssignments] =
    useState<Tagged<CoreFaqCategoryAssignments> | null>(null);
  const [allCategories, setAllCategories] = useState<
    Awaited<ReturnType<FaqService["listFaqCategories"]>>
  >([]);
  const [relatedDocs, setRelatedDocs] = useState<{
    loading: boolean;
    items: Awaited<ReturnType<FaqService["getFaqRelatedDocuments"]>>;
  }>({ loading: false, items: [] });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [loadErrorStatus, setLoadErrorStatus] = useState<number | undefined>(
    undefined,
  );
  const [notice, setNotice] = useState("");
  const [invalidContent, setInvalidContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<
    "saved" | "saving" | "error" | "conflict"
  >("saved");
  const [busy, setBusy] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackZen, setFallbackZen] = useState(false);
  const [fallbackWidthMode, setFallbackWidthMode] =
    useState<EditorWidthMode>("standard");
  const [fallbackEditorVariant, setFallbackEditorVariant] =
    useState<KdocEditorVariant>(() => loadEditorVariantPreference());
  const zenMode = layoutPrefs ? layoutPrefs.zenMode : fallbackZen;
  const setZenMode = layoutPrefs ? layoutPrefs.setZenMode : setFallbackZen;
  const editorWidthMode = layoutPrefs
    ? layoutPrefs.editorWidthMode
    : fallbackWidthMode;
  const setEditorWidthMode = layoutPrefs
    ? layoutPrefs.setEditorWidthMode
    : setFallbackWidthMode;
  const editorVariant = layoutPrefs
    ? layoutPrefs.editorVariant
    : fallbackEditorVariant;
  const setEditorVariant = useCallback(
    (next: KdocEditorVariant) => {
      if (layoutPrefs) {
        layoutPrefs.setEditorVariant(next);
      } else {
        setFallbackEditorVariant(next);
        saveEditorVariantPreference(next);
      }
    },
    [layoutPrefs],
  );
  const workspaceRef = useRef<HTMLDivElement>(null);
  const properties = useEditorProperties(!zenMode, false, workspaceRef);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"editor" | "review">("editor");
  const [reviewTargetKind, setReviewTargetKind] = useState<
    "revision" | "draft"
  >("revision");
  const [reviewTargetRev, setReviewTargetRev] =
    useState<CoreFaqRevision | null>(null);
  const [reviewBaseRev, setReviewBaseRev] = useState<CoreFaqRevision | null>(
    null,
  );
  const [reviewInitialView, setReviewInitialView] =
    useState<ReviewViewMode>("diff");
  const [reviewComment, setReviewComment] = useState("");
  const [reviewActionError, setReviewActionError] = useState("");
  const [reviewActionSuccess, setReviewActionSuccess] = useState("");
  const [reviewSwitchError, setReviewSwitchError] = useState("");
  const reviewMutatedRef = useRef(false);
  const [addLocaleOpen, setAddLocaleOpen] = useState(false);
  const [addLocaleTarget, setAddLocaleTarget] = useState<string | null>(null);
  const [assetPickerRequest, setAssetPickerRequest] =
    useState<KdocAssetRequest | null>(null);
  const [snippetPickerOpen, setSnippetPickerOpen] = useState(false);
  const faqSchema = useMemo(() => getSchema(createFaqEditorExtensions()), []);
  const [conflict, setConflict] = useState<FaqConflictContext | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [pendingNavConfirm, setPendingNavConfirm] = useState<
    { type: "back" } | { type: "locale"; locale: string } | null
  >(null);
  const [discardConfirmMode, setDiscardConfirmMode] = useState<
    "reload" | "copy-and-reload" | null
  >(null);
  const [overwriteConfirmOpen, setOverwriteConfirmOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<CoreFaqRevision | null>(
    null,
  );
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const kdocRef = useRef<KdocEditorHandle>(null);

  // 本地编辑态：question 独立轻字段；answer 为受限 KDoc。
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<FaqAnswer | null>(null);
  const [audience, setAudience] = useState<string>("Customer");
  const saveTimer = useRef<number | null>(null);
  const answerRef = useRef<FaqAnswer | null>(null);
  answerRef.current = answer;
  const questionRef = useRef("");
  questionRef.current = question;
  const savedSignatureRef = useRef("");
  const [reloadToken, setReloadToken] = useState(0);

  const writable =
    editorial?.value.editorialState !== "archived" &&
    !projectArchived &&
    projectRole !== "viewer" &&
    projectRole !== "reviewer" &&
    !busy;
  const kdocAiAssistant = useMemo(
    () =>
      buildKdocAiAssistant({
        projectId,
        targetType: "faq",
        entityId: faqId,
        locale,
        aiService: effectiveAiService,
        projectAiSettings,
        orgAiSettings,
        writable,
        previewMode,
      }),
    [
      projectId,
      faqId,
      locale,
      effectiveAiService,
      projectAiSettings,
      orgAiSettings,
      writable,
      previewMode,
    ],
  );
  /** 语言切换（与文档编辑器一致）：有未保存修改时先确认再切。 */
  const requestLocaleSwitch = (next: string) => {
    if (next === locale) return;
    if (dirty) {
      setPendingNavConfirm({ type: "locale", locale: next });
      return;
    }
    setLocale(next);
  };
  const inlineLinks = useInlineDocumentLinks(
    editorService,
    projectId,
    locale,
    writable && !previewMode && !demoMode,
    undefined,
    previewHost,
  );

  const refreshDerived = useCallback(
    async (activeLocale: string) => {
      setRelatedDocs((prev) => ({ ...prev, loading: true }));
      try {
        const items = await service.getFaqRelatedDocuments(faqId, activeLocale);
        setRelatedDocs({ loading: false, items });
      } catch {
        setRelatedDocs({ loading: false, items: [] });
      }
    },
    [faqId, service],
  );

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    setLoadErrorStatus(undefined);
    // 先读 identity 再读 per-Locale 面：两者同为掩码 404，但 UI 文案必须
    // 区分「FAQ 不存在」与「该语言实体缺失」，不能混为一谈。
    let identityResolved = false;
    try {
      const faqTagged = await service.getFaq(faqId);
      identityResolved = true;
      const [
        draftTagged,
        editorialTagged,
        revs,
        assignmentTagged,
        categoryRes,
      ] = await Promise.all([
        service.getFaqWorkingCopy(faqId, locale),
        service.getFaqEditorial(faqId, locale),
        service.listFaqRevisions(faqId, locale),
        service.getFaqCategoryAssignments(faqId),
        service.listFaqCategories(projectId),
      ]);
      setFaq(faqTagged.value);
      setFaqEtag(faqTagged.etag);
      setDraft(draftTagged.value);
      setDraftEtag(draftTagged.etag);
      setEditorial(editorialTagged);
      setRevisions(revs);
      setAssignments(assignmentTagged);
      setAllCategories(categoryRes);
      setQuestion(draftTagged.value.question);
      setAudience(draftTagged.value.audience);
      setAnswer(structuredClone(draftTagged.value.answer));
      setDirty(false);
      setSaveState("saved");
      setConflict(null);
      setConflictOpen(false);
      savedSignatureRef.current = JSON.stringify([
        draftTagged.value.question,
        draftTagged.value.audience,
        draftTagged.value.answer,
      ]);
      setReloadToken((t) => t + 1);
      // previewHost is a memoized stable host; reload must not rebuild it.
      void refreshDerived(locale);
    } catch (e) {
      setLoadErrorStatus(errorStatus(e));
      const status = (e as { status?: number }).status;
      setError(
        status === 404 && identityResolved
          ? `该语言 (${locale}) 尚无草稿；请先添加该语言变体。`
          : status === 404
            ? "FAQ 不存在或不可见。"
            : e instanceof Error
              ? e.message
              : "加载失败",
      );
    } finally {
      setLoading(false);
    }
  }, [
    assetService,
    drawingHost.kdocDrawingService,
    editorService,
    faqId,
    locale,
    previewHost,
    projectId,
    refreshDerived,
    service,
    snippetService,
  ]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const save = useCallback(async (): Promise<CoreFaqWorkingCopy | null> => {
    if (!draft || !answerRef.current) return null;
    setSaveState("saving");
    try {
      const saved = await service.saveFaqWorkingCopy(
        faqId,
        locale,
        {
          expectedApprovedRevision: draft.approvedRevision,
          question: questionRef.current.trim(),
          audience: audience as CoreFaqWorkingCopy["audience"],
          answer: structuredClone(answerRef.current),
        },
        draftEtag,
      );
      setDraft(saved.value);
      setDraftEtag(saved.etag);
      savedSignatureRef.current = JSON.stringify([
        saved.value.question,
        saved.value.audience,
        saved.value.answer,
      ]);
      setSaveState("saved");
      setDirty(false);
      setConflict(null);
      setConflictOpen(false);
      await refreshDerived(locale);
      return saved.value;
    } catch (e) {
      const conflictContext = faqConflictOf(e);
      if (conflictContext) {
        setConflict(conflictContext);
        setConflictOpen(true);
        setSaveState("conflict");
        return null;
      }
      setSaveState("error");
      const status = (e as { status?: number }).status;
      setNotice(
        status === 422 && hasRetiredAssetIssue((e as { body?: unknown }).body)
          ? retiredAssetMessage
          : status === 422
            ? "保存被拒绝 (422)：请检查答案中的关联文档引用是否有效。本地输入已保留。"
            : status === 428
              ? "缺少 If-Match 前置条件 (428)；请重新载入后再保存。"
              : e instanceof Error
                ? e.message
                : "保存失败",
      );
      return null;
    }
  }, [audience, draft, draftEtag, faqId, locale, refreshDerived, service]);

  // Debounced autosave；冲突/错误态暂停（由用户显式处理）。
  useEffect(() => {
    if (!dirty || saveState === "error" || saveState === "conflict" || busy)
      return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void save();
    }, 1200);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [dirty, answer, question, audience, save, saveState, busy]);

  const handleAnswerChange = useCallback(
    (next: FaqAnswer | null, invalid: string) => {
      setInvalidContent(invalid);
      if (!next) return;
      setAnswer(next);
      if (
        JSON.stringify([questionRef.current, audience, next]) !==
        savedSignatureRef.current
      )
        setDirty(true);
    },
    [audience],
  );

  const updateQuestion = (value: string) => {
    setQuestion(value);
    if (
      JSON.stringify([value, audience, answerRef.current]) !==
      savedSignatureRef.current
    )
      setDirty(true);
  };

  const updateAudience = (value: string) => {
    setAudience(value);
    if (
      JSON.stringify([questionRef.current, value, answerRef.current]) !==
      savedSignatureRef.current
    )
      setDirty(true);
  };

  // 提交审核：先冲刷待保存草稿，再用保存响应里的精确 wire token 冻结修订。
  const submitForReview = useCallback(async () => {
    setBusy(true);
    setSubmitOpen(false);
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    try {
      let basis: CoreFaqWorkingCopy | null = draft;
      if (dirty) basis = await save();
      if (!basis) {
        // save() 已经把具体失败（403 无权限 / 412 冲突 / 422 校验）写进提示；
        // 不再覆盖为笼统文案，保留可操作的错误。
        return;
      }
      const revision = await service.createFaqRevision(
        faqId,
        locale,
        {
          expectedWorkingCopyVersion: basis.workingCopyVersion,
          expectedApprovedRevision: basis.approvedRevision,
        },
        idempotencyKey("faqfreeze"),
      );
      // 冻结后必须显式 applyFaqEditorialAction(submit) 把编校状态推进到
      // in_review 并绑定精确审核目标（两步是两个契约操作，缺一则审核
      // 目标不存在、批准/退回无从谈起）。
      const currentEditorial = await service.getFaqEditorial(faqId, locale);
      await service.applyFaqEditorialAction(
        faqId,
        locale,
        {
          action: "submit",
          revision: revision.revision,
          expectedApprovedRevision: basis.approvedRevision,
        },
        currentEditorial.etag,
        idempotencyKey("faqed"),
      );
      setNotice(
        `修订 #${revision.revision} 已冻结并提交审核；可在属性面板批准或退回。`,
      );
      await reload();
    } catch (e) {
      const status = (e as { status?: number }).status;
      setNotice(
        status === 409
          ? "提交失败 (409)：草稿或批准基线已变化，请重新加载后重试。"
          : e instanceof Error
            ? e.message
            : "提交审核失败",
      );
    } finally {
      setBusy(false);
    }
  }, [dirty, draft, faqId, locale, reload, save, service]);

  const editorialAction = useCallback(
    async (action: CoreEditorialAction, successMessage: string) => {
      if (!editorial) return;
      setBusy(true);
      try {
        await service.applyFaqEditorialAction(
          faqId,
          locale,
          action,
          editorial.etag,
          idempotencyKey("faqed"),
        );
        setNotice(successMessage);
        setHistoryOpen(false);
        await reload();
      } catch (e) {
        const status = (e as { status?: number }).status;
        setNotice(
          status === 409
            ? "操作被拒绝 (409)：编校状态或审核目标已变化，请刷新后重试。"
            : status === 412
              ? "操作失败 (412)：编校上下文已变化，请刷新后重试。"
              : e instanceof Error
                ? e.message
                : "操作失败",
        );
      } finally {
        setBusy(false);
      }
    },
    [editorial, faqId, locale, reload, service],
  );

  const archiveFaq = async () => {
    if (!editorial) return;
    setBusy(true);
    setArchiveOpen(false);
    await editorialAction(
      {
        action: "archive",
        revision: null,
        expectedApprovedRevision: editorial.value.approvedRevision,
      },
      "已归档：该语言变体不可再编辑，且不可恢复。",
    );
  };

  const addLocale = async (
    newLocale: string,
    localeQuestion: string,
    firstParagraph: string,
  ) => {
    setBusy(true);
    try {
      const input = {
        locale: newLocale,
        question: localeQuestion.trim(),
        audience: audience as CoreFaqWorkingCopy["audience"],
        answer: {
          schema: "kdoc" as const,
          version: 1 as const,
          type: "document" as const,
          content: [
            {
              type: "paragraph" as const,
              id: newBlockId(),
              content: [{ type: "text" as const, text: firstParagraph.trim() }],
            },
          ],
        },
      };
      let created: CoreFaq;
      if (service.createFaqVariant) {
        const tagged = await service.createFaqVariant(
          faqId,
          input,
          idempotencyKey("faqlocale"),
        );
        created = tagged.value;
        if (tagged.etag) setFaqEtag(tagged.etag);
      } else {
        created = await service.createFaqLocale(
          faqId,
          input,
          idempotencyKey("faqlocale"),
        );
      }
      setAddLocaleOpen(false);
      // 与文档「添加语言变体」一致：chip 立即出现并切到新语言；有未保存
      // 修改时不静默丢弃本地输入，保存后再手动切换。
      setFaq((prev) =>
        prev
          ? {
              ...prev,
              locales: created.locales,
              variants: created.variants,
              deletedVariants: created.deletedVariants,
            }
          : created,
      );
      if (dirty) {
        setNotice(
          `已添加语言变体 ${newLocale}；当前草稿有未保存修改，保存后再切换到该语言。`,
        );
        return;
      }
      setNotice(`已添加语言变体 ${newLocale}，拥有独立的草稿与编校状态。`);
      setLocale(newLocale);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setNotice(
        status === 409
          ? "该语言已存在 (409)。"
          : e instanceof Error
            ? e.message
            : "添加语言失败",
      );
    } finally {
      setBusy(false);
    }
  };

  // —— 分类（0..N 普通 memberships，整体替换 + ETag）——
  const assignedIds =
    assignments?.value.categories.map((c) => c.categoryId) ?? [];
  const categoriesNotAssigned = useMemo(
    () =>
      sortCategoriesForDisplay(
        allCategories.filter((c) => !assignedIds.includes(c.categoryId)),
      ),
    [allCategories, assignedIds],
  );
  const toggleCategory = async (categoryId: string) => {
    if (!assignments) return;
    const next = assignedIds.includes(categoryId)
      ? assignedIds.filter((id) => id !== categoryId)
      : [...assignedIds, categoryId];
    try {
      const updated = await service.replaceFaqCategoryAssignments(
        faqId,
        next,
        assignments.etag,
        idempotencyKey("faqassign"),
      );
      setAssignments(updated);
      setFaq((prev) =>
        prev ? { ...prev, categories: updated.value.categories } : prev,
      );
    } catch (e) {
      const status = (e as { status?: number }).status;
      setNotice(
        status === 422
          ? "分类保存失败 (422)：只能关联本项目的可用分类。"
          : status === 412
            ? "分类已变化 (412)，请刷新后重试。"
            : e instanceof Error
              ? e.message
              : "分类保存失败",
      );
    }
  };

  // 分类管理（创建/重命名/归档）后重读可用分类与当前关联；归档在同一事务里
  // 解除关联，不能只更新本地 chips。
  const refreshCategories = useCallback(async () => {
    try {
      const [assignmentTagged, categoryRes] = await Promise.all([
        service.getFaqCategoryAssignments(faqId),
        service.listFaqCategories(projectId),
      ]);
      setAssignments(assignmentTagged);
      setAllCategories(categoryRes);
      setFaq((prev) =>
        prev
          ? { ...prev, categories: assignmentTagged.value.categories }
          : prev,
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "分类刷新失败");
    }
  }, [faqId, projectId, service]);

  // 修订历史数据与提交就绪状态（与 DocumentEditor 同口径）
  const editorialState = editorial?.value.editorialState ?? "draft";
  const reviewRevision = editorial?.value.reviewRevision ?? null;
  const approvedRevision = editorial?.value.approvedRevision ?? null;
  const currentVariant = faq ? faqVariantOf(faq, locale) : null;
  const approvedSnapshot = useMemo(
    () =>
      approvedRevision !== null
        ? (revisions.find((r) => r.revision === approvedRevision) ?? null)
        : null,
    [approvedRevision, revisions],
  );
  const faqSubmitState = useMemo(
    () =>
      faqSubmissionState({
        editorialState,
        approvedRevision,
        approvedSnapshot,
        draft: { question, audience, answer },
        writable,
        previewMode,
      }),
    [
      editorialState,
      approvedRevision,
      approvedSnapshot,
      question,
      audience,
      answer,
      writable,
      previewMode,
    ],
  );
  const orderedVariants = useMemo(() => {
    const baseVariants = faq?.variants?.length
      ? faq.variants
      : (faq?.locales ?? [locale]).map((loc) => ({
          locale: loc,
          question: loc === locale ? question : "",
          editorialState: loc === locale ? editorialState : ("draft" as const),
          approvedRevision: loc === locale ? approvedRevision : null,
          reviewRevision: loc === locale ? reviewRevision : null,
        }));
    return [...baseVariants].sort((a, b) => {
      const aCurr = a.locale === locale ? 0 : 1;
      const bCurr = b.locale === locale ? 0 : 1;
      return aCurr - bCurr;
    });
  }, [
    faq?.variants,
    faq?.locales,
    locale,
    question,
    editorialState,
    approvedRevision,
    reviewRevision,
  ]);

  const sortedRevisionsAsc = useMemo(
    () => [...revisions].sort((a, b) => a.revision - b.revision),
    [revisions],
  );

  const openFaqReview = useCallback(
    (opts: {
      targetKind: "revision" | "draft";
      revisionNumber?: number;
      baseRevisionNumber?: number | null;
      initialView?: ReviewViewMode;
    }) => {
      setReviewSwitchError("");
      setReviewActionError("");
      setReviewActionSuccess("");
      setReviewInitialView(opts.initialView ?? "diff");
      if (opts.targetKind === "draft") {
        setReviewTargetKind("draft");
        setReviewTargetRev(null);
        const fallbackBase =
          opts.baseRevisionNumber !== undefined
            ? opts.baseRevisionNumber
            : (approvedRevision ??
              (sortedRevisionsAsc.length > 0
                ? sortedRevisionsAsc[sortedRevisionsAsc.length - 1].revision
                : null));
        setReviewBaseRev(
          fallbackBase !== null
            ? (revisions.find((r) => r.revision === fallbackBase) ?? null)
            : null,
        );
      } else {
        const targetNum =
          opts.revisionNumber ??
          reviewRevision ??
          approvedRevision ??
          (sortedRevisionsAsc.length > 0
            ? sortedRevisionsAsc[sortedRevisionsAsc.length - 1].revision
            : undefined);
        const target = targetNum
          ? (revisions.find((r) => r.revision === targetNum) ?? null)
          : null;
        setReviewTargetKind("revision");
        setReviewTargetRev(target);
        let baseNum = opts.baseRevisionNumber;
        if (baseNum === undefined) {
          if (approvedRevision !== null && approvedRevision !== targetNum) {
            baseNum = approvedRevision;
          } else if (target) {
            const idx = sortedRevisionsAsc.findIndex(
              (r) => r.revision === target.revision,
            );
            baseNum = idx > 0 ? sortedRevisionsAsc[idx - 1].revision : null;
          } else {
            baseNum = null;
          }
        }
        setReviewBaseRev(
          baseNum !== null && baseNum !== undefined
            ? (revisions.find((r) => r.revision === baseNum) ?? null)
            : null,
        );
      }
      setViewMode("review");
    },
    [approvedRevision, reviewRevision, revisions, sortedRevisionsAsc],
  );

  const handleSelectReviewTarget = useCallback(
    (nextValue: string) => {
      setReviewSwitchError("");
      setReviewActionError("");
      setReviewActionSuccess("");
      if (nextValue === "__draft__") {
        setReviewTargetKind("draft");
        setReviewTargetRev(null);
        if (!reviewBaseRev) {
          const fallbackNum =
            approvedRevision ??
            (sortedRevisionsAsc.length > 0
              ? sortedRevisionsAsc[sortedRevisionsAsc.length - 1].revision
              : null);
          setReviewBaseRev(
            fallbackNum !== null
              ? (revisions.find((r) => r.revision === fallbackNum) ?? null)
              : null,
          );
        }
        return;
      }
      const nextNum = Number(nextValue);
      if (!Number.isInteger(nextNum) || nextNum <= 0) return;
      const nextTarget = revisions.find((r) => r.revision === nextNum) ?? null;
      if (!nextTarget) {
        setReviewSwitchError(`未找到修订 #${nextNum}`);
        return;
      }
      setReviewTargetKind("revision");
      setReviewTargetRev(nextTarget);
      let nextBaseNum: number | null = null;
      if (approvedRevision !== null && approvedRevision !== nextNum) {
        nextBaseNum = approvedRevision;
      } else {
        const idx = sortedRevisionsAsc.findIndex((r) => r.revision === nextNum);
        if (idx > 0) nextBaseNum = sortedRevisionsAsc[idx - 1].revision;
      }
      setReviewBaseRev(
        nextBaseNum !== null
          ? (revisions.find((r) => r.revision === nextBaseNum) ?? null)
          : null,
      );
    },
    [approvedRevision, reviewBaseRev, revisions, sortedRevisionsAsc],
  );

  const handleSelectReviewBase = useCallback(
    (nextValue: string) => {
      setReviewSwitchError("");
      if (nextValue === "__initial__") {
        setReviewBaseRev(null);
        return;
      }
      const nextNum = Number(nextValue);
      if (!Number.isInteger(nextNum) || nextNum <= 0) return;
      const nextBase = revisions.find((r) => r.revision === nextNum) ?? null;
      if (!nextBase) {
        setReviewSwitchError(`未找到基准修订 #${nextNum}`);
        return;
      }
      setReviewBaseRev(nextBase);
    },
    [revisions],
  );

  const handleReviewApprove = useCallback(async () => {
    if (
      reviewTargetKind !== "revision" ||
      !editorial ||
      !reviewTargetRev ||
      busy
    )
      return;
    setBusy(true);
    setReviewActionError("");
    setReviewActionSuccess("");
    try {
      const updated = await service.applyFaqEditorialAction(
        faqId,
        locale,
        {
          action: "approve",
          revision: reviewTargetRev.revision,
          expectedApprovedRevision: editorial.value.approvedRevision,
          ...(reviewComment.trim() ? { reason: reviewComment.trim() } : {}),
        },
        editorial.etag,
        idempotencyKey("faqed"),
      );
      setEditorial(updated);
      reviewMutatedRef.current = true;
      setReviewActionSuccess(
        `已批准不可变修订 #${reviewTargetRev.revision}。批准只让该修订成为后续快照与构建可选取的候选，不直接发布；线上站点继续使用原快照。`,
      );
    } catch (e) {
      const status = (e as { status?: number }).status;
      setReviewActionError(
        status === 409 || status === 412
          ? "审核上下文已变化（409/412 并发冲突），请核对最新状态；您的审校批注已保留。"
          : status === 403
            ? "无权执行批准操作（403 禁止访问）；您的审校批注已保留。"
            : e instanceof Error
              ? `${e.message}；您的审校批注已保留。`
              : "批准失败，本地输入已保留。",
      );
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    editorial,
    faqId,
    locale,
    reviewComment,
    reviewTargetKind,
    reviewTargetRev,
    service,
  ]);

  const handleReviewReturn = useCallback(async () => {
    if (
      reviewTargetKind !== "revision" ||
      !editorial ||
      !reviewTargetRev ||
      busy
    )
      return;
    if (!reviewComment.trim()) {
      setReviewActionError("退回修改必须填写退回理由 / 审校批注。");
      return;
    }
    setBusy(true);
    setReviewActionError("");
    setReviewActionSuccess("");
    try {
      const updated = await service.applyFaqEditorialAction(
        faqId,
        locale,
        {
          action: "return",
          revision: reviewTargetRev.revision,
          expectedApprovedRevision: editorial.value.approvedRevision,
          reason: reviewComment.trim(),
        },
        editorial.etag,
        idempotencyKey("faqed"),
      );
      setEditorial(updated);
      reviewMutatedRef.current = true;
      setReviewActionSuccess(
        `已退回修订 #${reviewTargetRev.revision} 至草稿状态，历史已批准基准保持不变。`,
      );
    } catch (e) {
      const status = (e as { status?: number }).status;
      setReviewActionError(
        status === 409 || status === 412
          ? "审核上下文已变化（409/412 并发冲突），请核对最新状态；您的审校批注已保留。"
          : status === 403
            ? "无权执行退回操作（403 禁止访问）；您的审校批注已保留。"
            : e instanceof Error
              ? `${e.message}；您的审校批注已保留。`
              : "退回失败，本地输入已保留。",
      );
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    editorial,
    faqId,
    locale,
    reviewComment,
    reviewTargetKind,
    reviewTargetRev,
    service,
  ]);

  useEffect(() => {
    if (viewMode !== "editor" || !previewMode || typeof window === "undefined")
      return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !document.querySelector('[role="dialog"], [role="alertdialog"], dialog')
      ) {
        event.preventDefault();
        setPreviewMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewMode, previewMode]);

  const handleConfirmRestore = useCallback(async () => {
    if (!draft || !restoreTarget || restoreBusy) return;
    const target = restoreTarget;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    setRestoreBusy(true);
    setRestoreError("");
    try {
      const saved = await service.saveFaqWorkingCopy(
        faqId,
        locale,
        {
          expectedApprovedRevision: draft.approvedRevision,
          question: target.question,
          audience: target.audience,
          answer: structuredClone(target.answer),
        },
        draftEtag,
      );
      setDraft(saved.value);
      setDraftEtag(saved.etag);
      setQuestion(saved.value.question);
      setAudience(saved.value.audience);
      setAnswer(structuredClone(saved.value.answer));
      savedSignatureRef.current = JSON.stringify([
        saved.value.question,
        saved.value.audience,
        saved.value.answer,
      ]);
      setDirty(false);
      setInvalidContent("");
      setSaveState("saved");
      setConflict(null);
      setConflictOpen(false);
      setReloadToken((t) => t + 1);
      try {
        await refreshDerived(locale);
      } catch {
        // Restore already persisted; derived refresh failure must not look like
        // a failed restore. The next reload recomputes lists/revisions.
      }
      setRestoreTarget(null);
      setHistoryOpen(false);
      if (viewMode === "review") {
        setViewMode("editor");
      }
      const msg = `已将修订 #${target.revision} 还原为当前草稿（未生成新修订）。`;
      setNotice(msg);
      toast.success(msg);
    } catch (e) {
      const conflictContext = faqConflictOf(e);
      if (conflictContext) {
        // Keep the error inline; after closing the dialog the standard conflict
        // banner exposes "compare server draft" against this exact basis.
        setConflict(conflictContext);
        setSaveState("conflict");
      }
      setRestoreError(formatRestoreRevisionError(e));
    } finally {
      setRestoreBusy(false);
    }
  }, [
    draft,
    draftEtag,
    faqId,
    locale,
    refreshDerived,
    restoreBusy,
    restoreTarget,
    service,
    viewMode,
  ]);

  const canRestoreHistory =
    editorial?.value.editorialState !== "archived" &&
    !projectArchived &&
    projectRole !== "viewer" &&
    projectRole !== "reviewer" &&
    saveState !== "conflict" &&
    saveState !== "saving" &&
    !busy &&
    !restoreBusy;

  const restoreDisabledReason =
    editorial?.value.editorialState === "archived" || projectArchived
      ? "当前项目或 FAQ 语言变体已归档冻结，无法还原草稿。"
      : projectRole === "viewer" || projectRole === "reviewer"
        ? "当前账号无 FAQ 编辑权限，无法修改草稿。"
        : saveState === "conflict"
          ? "当前草稿存在并发冲突，请先比较或重新加载后再还原。"
          : saveState === "saving"
            ? "当前草稿正在保存，请稍候再还原。"
            : busy || restoreBusy
              ? "当前有操作正在进行，请稍候。"
              : undefined;
  return {
    addLocale,
    addLocaleOpen,
    addLocaleTarget,
    aiSettingsError,
    allCategories,
    answer,
    answerRef,
    approvedRevision,
    approvedSnapshot,
    archiveFaq,
    archiveOpen,
    assetPickerRequest,
    assetService,
    assignedIds,
    assignments,
    attachmentDisplay,
    audience,
    baseService,
    busy,
    canRestoreHistory,
    categoriesNotAssigned,
    categoryManagerOpen,
    conflict,
    conflictOpen,
    currentVariant,
    deleteFaqOpen,
    deleteVariantLocale,
    deletedVariantsExpanded,
    demoMode,
    dirty,
    discardConfirmMode,
    draft,
    draftEtag,
    drawingHost,
    editorService,
    editorVariant,
    editorWidthMode,
    editorial,
    editorialAction,
    editorialState,
    effectiveAiService,
    effectiveTrashService,
    error,
    fallbackEditorVariant,
    fallbackWidthMode,
    fallbackZen,
    faq,
    faqEtag,
    faqMoreTriggerRef,
    faqSchema,
    faqSubmitState,
    handleAnswerChange,
    handleConfirmRestore,
    handleReviewApprove,
    handleReviewReturn,
    handleSelectReviewBase,
    handleSelectReviewTarget,
    historyOpen,
    imageDisplay,
    inlineLinks,
    invalidContent,
    kdocAiAssistant,
    kdocRef,
    layoutPrefs,
    loadErrorStatus,
    loading,
    locale,
    notice,
    openFaqReview,
    orderedVariants,
    orgAiSettings,
    overwriteConfirmOpen,
    pendingNavConfirm,
    previewHost,
    previewMode,
    projectAiSettings,
    properties,
    purgeVariantBusy,
    purgeVariantError,
    purgeVariantLocale,
    question,
    questionRef,
    refreshCategories,
    refreshDerived,
    relatedDocs,
    reload,
    reloadToken,
    requestLocaleSwitch,
    restoreBusy,
    restoreDisabledReason,
    restoreError,
    restoreTarget,
    restoreVariantBusyLocale,
    reviewActionError,
    reviewActionSuccess,
    reviewBaseRev,
    reviewComment,
    reviewInitialView,
    reviewMutatedRef,
    reviewRevision,
    reviewSwitchError,
    reviewTargetKind,
    reviewTargetRev,
    revisions,
    save,
    saveState,
    saveTimer,
    savedSignatureRef,
    service,
    setAddLocaleOpen,
    setAddLocaleTarget,
    setAiSettingsError,
    setAllCategories,
    setAnswer,
    setArchiveOpen,
    setAssetPickerRequest,
    setAssignments,
    setAudience,
    setBusy,
    setCategoryManagerOpen,
    setConflict,
    setConflictOpen,
    setDeleteFaqOpen,
    setDeleteVariantLocale,
    setDeletedVariantsExpanded,
    setDirty,
    setDiscardConfirmMode,
    setDraft,
    setDraftEtag,
    setEditorVariant,
    setEditorWidthMode,
    setEditorial,
    setError,
    setFallbackEditorVariant,
    setFallbackWidthMode,
    setFallbackZen,
    setFaq,
    setFaqEtag,
    setHistoryOpen,
    setInvalidContent,
    setLoadErrorStatus,
    setLoading,
    setLocale,
    setNotice,
    setOrgAiSettings,
    setOverwriteConfirmOpen,
    setPendingNavConfirm,
    setPreviewMode,
    setProjectAiSettings,
    setPurgeVariantBusy,
    setPurgeVariantError,
    setPurgeVariantLocale,
    setQuestion,
    setRelatedDocs,
    setReloadToken,
    setRestoreBusy,
    setRestoreError,
    setRestoreTarget,
    setRestoreVariantBusyLocale,
    setReviewActionError,
    setReviewActionSuccess,
    setReviewBaseRev,
    setReviewComment,
    setReviewInitialView,
    setReviewSwitchError,
    setReviewTargetKind,
    setReviewTargetRev,
    setRevisions,
    setSaveState,
    setService,
    setSnippetPickerOpen,
    setSubmitOpen,
    setViewMode,
    setZenMode,
    snippetPickerOpen,
    snippetService,
    sortedRevisionsAsc,
    submitForReview,
    submitOpen,
    toggleCategory,
    updateAudience,
    updateQuestion,
    viewMode,
    workspaceRef,
    writable,
    zenMode,
  };
}
