import {
  EditorProperties,
  EditorPropertiesToggle,
  useEditorProperties,
} from "../editor/EditorProperties.tsx";
import { EditorWidthToggle } from "../editor/EditorWidthToggle.tsx";
import { EditorZenControls } from "../editor/EditorZenControls.tsx";
import {
  getEditorPageWidthClass,
  useLayoutPreferencesOptional,
  type EditorWidthMode,
} from "../layout/layoutPreferences.tsx";
import {
  importEditorExternalImage,
  uploadEditorImage,
} from "../../services/adminAssetUpload.ts";
import {
  hasRetiredAssetIssue,
  retiredAssetMessage,
} from "../../services/http.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { ConfirmAction } from "../patterns/ConfirmAction.tsx";
import { ModalDialog } from "../patterns/ModalDialog.tsx";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { Alert, AlertDescription } from "@docfabric/ui/components/alert";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  toast,
} from "@docfabric/ui";
import { faqSubmissionState } from "../../utils/editorialSync.ts";
import { Input } from "@docfabric/ui/components/input";
import { Label } from "@docfabric/ui/components/label";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import { Textarea } from "@docfabric/ui/components/textarea";
import {
  FixtureTrashService,
  HttpTrashService,
  type TrashService,
} from "../../services/trashService.ts";
import { DeleteFaqModal } from "../trash/DeleteDocumentModal.tsx";
import { DeleteVariantModal } from "../trash/DeleteVariantModal.tsx";
import { PurgeConfirmDialog } from "../trash/TrashConfirmDialogs.tsx";
import {
  formatTrashDateTime,
  pickFallbackLocaleAfterDelete,
} from "../trash/trashFormatters.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { getSchema } from "@tiptap/core";
import { errorStatus } from "../common/listStates.ts";
import {
  tiptapToKdoc,
  kdocToTiptap,
  type TiptapDocument,
} from "@docfabric/kdoc-tiptap";
import {
  analyzeSnippetSchemaCompatibility,
  createAttachmentDisplayRef,
  createFaqEditorExtensions,
  createImageDisplayRef,
  newBlockId,
  FAQ_ANSWER_RESTRICTION,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import {
  KdocEditor,
  type KdocAssetRequest,
  type KdocEditorHandle,
} from "@docfabric/kdoc-editor";
import { KdocDiffView } from "@docfabric/kdoc-editor/react";
import { useInlineDocumentLinks } from "../editor/useInlineDocumentLinks.tsx";
import { createPreviewHost } from "../../editor/previewHost.ts";
import type { EditorService, Tagged } from "../../services/editorService.ts";
import { HttpEditorService } from "../../services/editorService.ts";
import type { AssetService } from "../../services/assetService.ts";
import {
  FixtureAssetService,
  HttpAssetService,
} from "../../services/assetService.ts";
import {
  FixtureSnippetService,
  HttpSnippetService,
} from "../../services/snippetService.ts";
import { AssetPickerModal } from "../assets/AssetPickerModal.tsx";
import { SnippetPickerModal } from "../snippets/SnippetPickerModal.tsx";
import { formatDegradedKinds } from "../snippets/snippetPickerModel.ts";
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
} from "../../services/faqService.ts";
import {
  FixtureFaqService,
  HttpFaqService,
  FAQ_STATE_LABELS,
  faqConflictOf,
  faqVariantOf,
  idempotencyKey,
} from "../../services/faqService.ts";
import { CategoryManagerDialog, FaqStateChip } from "./FaqManagementView.tsx";
import { AUDIENCE_LABELS } from "../sites/siteAccess.ts";
import { sortCategoriesForDisplay } from "./faqList.ts";
import { LOCALE_PRESETS } from "../common/localeCatalog.ts";
import { localePattern } from "../spaces/SpaceMetadataFields.tsx";
import {
  aiService as defaultAiService,
  FixtureAiService,
  type AiService,
  type OrganizationAiSettings,
  type ProjectAiSettings,
} from "../../services/aiService.ts";
import type { Project } from "../../types.ts";
import { buildKdocAiAssistant } from "../editor/createKdocAiAssistant.ts";
import "@docfabric/kdoc-editor/styles.css";

const AUDIENCES = [
  "Customer",
  "Partner",
  "Internal",
  "Public",
  "Private",
] as const;

/**
 * FAQ 答案插入项：由 FAQ_ANSWER_RESTRICTION 推导，不放宽允许块集合。
 * 2026-11-27 P2-T097：新增「复用内容 (Snippet)」入口，但仅开放可编辑副本模式；
 * 文档摘录（documentRef 只承接既有内容）与 API 引用仍不入目录。
 */
const FAQ_INSERT_KINDS = [
  ["paragraph", "正文文本"],
  ["heading-1", "标题 1"],
  ["heading-2", "标题 2"],
  ["heading-3", "标题 3"],
  ["heading-4", "标题 4"],
  ["bulletList", "无序列表"],
  ["orderedList", "有序列表"],
  ["taskList", "任务列表"],
  ["blockquote", "引用"],
  ["callout", "提示 Callout"],
  ["codeBlock", "代码块"],
  ["table", "表格"],
  ["mathBlock", "数学公式 (LaTeX)"],
  ["steps", "步骤条 Steps"],
  ["tabs", "标签页 Tabs"],
  ["image", "图片引用 (Asset)"],
  ["image-upload", "上传图片…"],
  ["attachment", "附件 (Asset)"],
  ["snippetRef", "复用内容 (Snippet)"],
  ["horizontalRule", "分隔线"],
] as const;

type ParsedFaqAnswer =
  { ok: true; value: TiptapDocument } | { ok: false; message: string };

/** 语言变体 chip 内的状态圆点（与 FaqStateChip 同色系）。 */
const FAQ_STATE_DOTS: Record<string, string> = {
  draft: "bg-warning",
  in_review: "bg-info",
  approved: "bg-success",
  archived: "bg-muted-foreground",
};
const faqStateDot = (state: string) =>
  FAQ_STATE_DOTS[state] ?? "bg-muted-foreground";

/** 关联文档状态：面向作者的短标签，不显示契约枚举值。 */
const RELATED_DOC_STATE_LABELS: Record<string, string> = {
  available: "可用",
  archived: "已归档",
  unavailable: "不可用",
  missing: "缺失",
};

/** Adapter boundary: fail closed on unknown/invalid KDoc instead of rendering guesses. */
function faqAnswerToTiptap(answer: FaqAnswer): TiptapDocument {
  const r = kdocToTiptap(answer);
  if (!r.ok)
    throw new Error(
      "答案不符合 KDoc：" +
        r.issues.map((i) => i.path + " " + i.message).join("; "),
    );
  return r.value;
}

/** 编辑器与预览共用：解析失败时不渲染猜测内容。 */
function parseFaqAnswer(answer: FaqAnswer): ParsedFaqAnswer {
  try {
    return { ok: true, value: faqAnswerToTiptap(answer) };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

interface FaqEditorViewProps {
  projectId: string;
  faqId: string;
  initialLocale?: string;
  defaultLocale?: string;
  faqService?: FaqService;
  trashService?: TrashService;
  aiService?: AiService;
  projectRole?: Project["role"];
  projectArchived?: boolean;
  demo?: boolean;
  onBack: () => void;
  onOpenDocument?: (documentId: string) => void;
}

/**
 * P5-T003 FAQ 编辑器（对应选定原型 40155919caa34f0285b7c49a3212501d + 冻结修正）：
 * 问题为纯文本字段；答案只用受限块集合（同一扩展工厂 + 白名单）；右侧
 * FAQ 属性面板承载基础状态（编校状态/工作副本基准/语言变体，与文档属性同
 * 布局）、分类、适用范围、站点使用（未接入）。
 * 保存走 saveFaqWorkingCopy（If-Match + expectedApprovedRevision），普通保存
 * 零 Revision；提交审核冻结精确修订；批准/退回绑定 reviewRevision；归档终态。
 * 无内部 ID、无“Reviewed”、无“已索引/站点使用=已发布”（冻结修正）。
 */
export const FaqEditorView: React.FC<FaqEditorViewProps> = ({
  projectId,
  faqId,
  initialLocale = "zh-CN",
  defaultLocale = "zh-CN",
  faqService,
  trashService: injectedTrashService,
  aiService: injectedAiService,
  projectRole,
  projectArchived = false,
  demo = false,
  onBack,
  onOpenDocument,
}) => {
  const demoMode = demo;
  const effectiveTrashService = useMemo<TrashService>(
    () =>
      injectedTrashService ??
      (demoMode
        ? new FixtureTrashService()
        : new HttpTrashService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedTrashService, demoMode],
  );
  const effectiveAiService = useMemo<AiService>(
    () =>
      injectedAiService ??
      (demoMode ? new FixtureAiService() : defaultAiService),
    [injectedAiService, demoMode],
  );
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
        setProjectAiSettings(settings.value);
        try {
          const orgRes = await effectiveAiService.getOrganizationAiSettings(
            settings.value.organizationId,
          );
          if (live) setOrgAiSettings(orgRes.value);
        } catch {
          if (live) setOrgAiSettings(null);
        }
      })
      .catch(() => {
        if (live) {
          setProjectAiSettings(null);
          setOrgAiSettings(null);
        }
      });
    return () => {
      live = false;
    };
  }, [effectiveAiService, projectId]);
  const baseService = useMemo(
    () =>
      faqService ??
      (demoMode
        ? new FixtureFaqService()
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
        ? new FixtureAssetService()
        : new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const snippetService = useMemo(
    () =>
      demoMode
        ? new FixtureSnippetService()
        : new HttpSnippetService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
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
        editorService,
        snippetService,
      }),
    [assetService, editorService, locale, projectId, snippetService],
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
  const zenMode = layoutPrefs ? layoutPrefs.zenMode : fallbackZen;
  const setZenMode = layoutPrefs ? layoutPrefs.setZenMode : setFallbackZen;
  const editorWidthMode = layoutPrefs
    ? layoutPrefs.editorWidthMode
    : fallbackWidthMode;
  const setEditorWidthMode = layoutPrefs
    ? layoutPrefs.setEditorWidthMode
    : setFallbackWidthMode;
  const workspaceRef = useRef<HTMLDivElement>(null);
  const properties = useEditorProperties(!zenMode, false, workspaceRef);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [addLocaleOpen, setAddLocaleOpen] = useState(false);
  const [addLocaleTarget, setAddLocaleTarget] = useState<string | null>(null);
  const [assetPickerRequest, setAssetPickerRequest] =
    useState<KdocAssetRequest | null>(null);
  const [snippetPickerOpen, setSnippetPickerOpen] = useState(false);
  const faqSchema = useMemo(() => getSchema(createFaqEditorExtensions()), []);
  const [compareOpen, setCompareOpen] = useState(false);
  const [conflict, setConflict] = useState<FaqConflictContext | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [historyDiffRev, setHistoryDiffRev] = useState<number | null>(null);
  const [pendingNavConfirm, setPendingNavConfirm] = useState<
    { type: "back" } | { type: "locale"; locale: string } | null
  >(null);
  const [discardConfirmMode, setDiscardConfirmMode] = useState<
    "reload" | "copy-and-reload" | null
  >(null);
  const [overwriteConfirmOpen, setOverwriteConfirmOpen] = useState(false);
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
      previewHost.current = createPreviewHost({
        locale,
        projectId,
        assetService,
        editorService,
        snippetService,
      });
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
        setReturnOpen(false);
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

  const approveReview = () => {
    if (!editorial || editorial.value.reviewRevision === null) return;
    void editorialAction(
      {
        action: "approve",
        revision: editorial.value.reviewRevision,
        expectedApprovedRevision: editorial.value.approvedRevision,
      },
      `修订 #${editorial.value.reviewRevision} 已批准；批准不会自动发布到站点。`,
    );
  };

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

  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在加载 FAQ 编辑器…"
      />
    );
  if (!draft)
    return (
      <div className="flex-1 flex flex-col bg-background text-foreground">
        <AsyncState
          variant="page"
          error={{
            message: error || "FAQ 不存在或不可见",
            err:
              loadErrorStatus !== undefined
                ? { status: loadErrorStatus }
                : undefined,
          }}
          title="无法打开 FAQ 编辑器"
          primaryAction={{ label: "重试", onClick: () => void reload() }}
          secondaryAction={{
            label:
              loadErrorStatus === 401 || loadErrorStatus === 403
                ? "重新登录"
                : "← 返回 FAQ 列表",
            onClick: () => {
              if (loadErrorStatus === 401 || loadErrorStatus === 403) {
                window.location.hash = "#/login";
              } else {
                onBack();
              }
            },
          }}
        />
      </div>
    );

  const parsedAnswer = parseFaqAnswer(draft.answer);
  const hasOpenZenOverlay =
    historyOpen ||
    categoryManagerOpen ||
    archiveOpen ||
    submitOpen ||
    returnOpen ||
    addLocaleOpen ||
    assetPickerRequest !== null ||
    compareOpen ||
    conflictOpen ||
    deleteFaqOpen ||
    deleteVariantLocale !== null ||
    purgeVariantLocale !== null ||
    pendingNavConfirm !== null ||
    discardConfirmMode !== null ||
    overwriteConfirmOpen;

  return (
    <div
      ref={workspaceRef}
      className="editor-workspace console-palette flex min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-zen-mode={zenMode ? "true" : undefined}
    >
      {/* Editor Action Bar */}
      <div className="editor-actionbar">
        {!zenMode && (
          <>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              onClick={() => {
                if (dirty) {
                  setPendingNavConfirm({ type: "back" });
                  return;
                }
                onBack();
              }}
            >
              <ConsoleIcon name="arrow_back" size={16} />
              返回 FAQ 列表
            </Button>
            <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          </>
        )}
        {!previewMode && (
          <>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label="撤销"
              title="撤销"
              disabled={!writable || !kdocRef.current?.canUndo()}
              onClick={() => kdocRef.current?.undo()}
            >
              <ConsoleIcon name="undo" size={14} className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label="重做"
              title="重做"
              disabled={!writable || !kdocRef.current?.canRedo()}
              onClick={() => kdocRef.current?.redo()}
            >
              <ConsoleIcon name="redo" size={14} className="size-3.5" />
            </Button>
          </>
        )}
        <EditorWidthToggle
          mode={editorWidthMode}
          onModeChange={setEditorWidthMode}
        />
        <EditorZenControls
          zenMode={zenMode}
          onZenModeChange={setZenMode}
          previewMode={previewMode}
          hasOpenOverlay={hasOpenZenOverlay}
        />
        {!zenMode && (
          <span className="editor-toolbar-title">{draft.question}</span>
        )}
        <div className="flex-1" />
        <span data-testid="faq-save-status" className="editor-toolbar-status">
          {saveState === "saving" ? (
            <>自动保存中…</>
          ) : saveState === "conflict" ? (
            <span className="text-destructive-surface-foreground font-medium">
              并发冲突；本地输入已保留
            </span>
          ) : saveState === "error" ? (
            <span className="text-destructive-surface-foreground font-medium">
              保存失败；本地输入已保留
            </span>
          ) : dirty ? (
            <>有未保存修改</>
          ) : (
            <>
              ✓ 工作副本已自动保存
              {approvedRevision !== null && ` (基于修订 #${approvedRevision})`}
            </>
          )}
        </span>
        {!zenMode && (
          <>
            <Button
              variant={previewMode ? "secondary" : "ghost"}
              size="xs"
              type="button"
              aria-pressed={previewMode}
              onClick={() => setPreviewMode(!previewMode)}
            >
              <ConsoleIcon name="visibility" size={15} />
              预览
            </Button>
            <Button
              variant={faqSubmitState.submitReady ? "default" : "outline"}
              size="xs"
              type="button"
              disabled={!faqSubmitState.submitReady}
              onClick={() => setSubmitOpen(true)}
              title={
                editorialState === "in_review"
                  ? "当前处于审核中，请先完成当前修订的批准或退回"
                  : !faqSubmitState.canSubmit
                    ? "当前状态不可提交审核"
                    : !faqSubmitState.submitReady && approvedRevision !== null
                      ? `当前内容与已批准修订 #${approvedRevision} 一致，修改后可再次提交审核`
                      : "把已保存草稿冻结为不可变修订并提交审核"
              }
            >
              <ConsoleIcon name="send" size={15} />
              提交审核
            </Button>
            <Button
              variant={historyOpen ? "secondary" : "ghost"}
              size="xs"
              type="button"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen(!historyOpen)}
            >
              <ConsoleIcon name="history" size={15} />
              修订历史
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              disabled={editorial?.value.editorialState === "archived"}
              onClick={() => setArchiveOpen(true)}
              title={
                editorial?.value.editorialState === "archived"
                  ? "已归档：不可再编辑"
                  : "归档此语言变体（不可恢复）"
              }
              aria-label="归档此 FAQ 语言变体"
            >
              <ConsoleIcon name="archive" size={15} />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={faqMoreTriggerRef}
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="更多操作"
                  data-testid="faq-editor-more-btn"
                >
                  <ConsoleIcon name="more_horiz" size={15} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={
                    projectArchived ||
                    projectRole === "viewer" ||
                    projectRole === "reviewer" ||
                    busy
                  }
                  className="text-destructive focus:text-destructive"
                  data-testid="faq-editor-delete-menu-item"
                  onSelect={() => setDeleteFaqOpen(true)}
                >
                  <ConsoleIcon name="delete" size={14} />
                  删除 FAQ
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <EditorPropertiesToggle panel={properties} />
          </>
        )}
      </div>

      {saveState === "conflict" && (
        <Alert
          variant="destructive"
          role="alert"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription className="w-full flex flex-wrap items-center gap-2">
            <span>
              并发冲突：服务器草稿或批准基线已更新；自动保存已暂停，本地输入已保留。
            </span>
            {conflict && (
              <Button
                variant="outline"
                size="xs"
                type="button"
                onClick={() => setConflictOpen(true)}
              >
                比较服务器草稿
              </Button>
            )}
            <Button
              variant="outline"
              size="xs"
              type="button"
              className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
              disabled={busy}
              onClick={() => setDiscardConfirmMode("reload")}
            >
              放弃本地并重新加载
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert
          role="status"
          className="mx-4 mt-2 border-border bg-accent/40 text-foreground"
        >
          <ConsoleIcon name="info" size={16} />
          <AlertDescription className="w-full flex items-start justify-between gap-3 text-xs">
            <span>{notice}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              onClick={() => setNotice("")}
              aria-label="关闭提示"
            >
              <ConsoleIcon name="close" size={15} />
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {invalidContent && (
        <Alert variant="destructive" role="alert" className="mx-4 mt-2">
          <ConsoleIcon name="error" size={16} />
          <AlertDescription className="text-xs">
            {invalidContent}
          </AlertDescription>
        </Alert>
      )}

      <div className="editor-columns flex min-h-0 flex-1 overflow-hidden">
        {/* Editor canvas */}
        <div className="editor-canvas flex-1 overflow-y-auto min-w-0">
          <div
            data-width={editorWidthMode}
            className={`editor-page mx-auto ${getEditorPageWidthClass(editorWidthMode)} py-6`}
          >
            <header className="mb-5 border-b border-border pb-4">
              {/* FAQ 顶部元信息栏：语种切换、编校状态、同步状态、保存态与差异入口（与文档编辑器一致） */}
              <div
                className="mb-3 flex items-start justify-between gap-3 text-xs text-muted-foreground"
                data-testid="faq-locale-bar"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5 min-h-7">
                  {(() => {
                    const activeVariant = orderedVariants.find(
                      (v) => v.locale === locale,
                    );
                    const activeState =
                      activeVariant?.editorialState ?? editorialState;
                    const activeApprovedRev =
                      activeVariant?.approvedRevision ?? approvedRevision;
                    const activePending =
                      activeState === "approved" &&
                      faqSubmitState.hasUnapprovedChanges;
                    const localeSummaryLabel = `${locale} · ${FAQ_STATE_LABELS[activeState]}${
                      activeApprovedRev !== null ? ` #${activeApprovedRev}` : ""
                    }`;
                    const canMutateVariants =
                      !projectArchived &&
                      projectRole !== "viewer" &&
                      projectRole !== "reviewer" &&
                      !busy;
                    return (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            className="h-7 shrink-0 gap-1.5 font-medium text-foreground"
                            title={
                              activePending
                                ? `切换 FAQ 语言（当前 ${locale} 草稿有未提审修改）`
                                : `切换 FAQ 语言（当前 ${locale}）`
                            }
                            aria-label={`${localeSummaryLabel}${activePending ? " · 有新修改" : ""} · 切换 FAQ 语言`}
                            data-testid="faq-locale-dropdown-trigger"
                          >
                            <ConsoleIcon name="translate" size={13} />
                            <span>{localeSummaryLabel}</span>
                            {activePending && (
                              <span
                                aria-hidden="true"
                                className="size-1.5 shrink-0 rounded-full bg-warning"
                              />
                            )}
                            <ConsoleIcon name="expand_more" size={13} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-72">
                          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
                            FAQ 语言变体（{orderedVariants.length}）
                          </DropdownMenuLabel>
                          <TooltipProvider delayDuration={150}>
                            {orderedVariants.map((v) => {
                              const active = v.locale === locale;
                              const canDeleteLocale =
                                canMutateVariants &&
                                !previewMode &&
                                orderedVariants.length > 1;
                              const deleteLocaleReason =
                                orderedVariants.length <= 1
                                  ? "至少保留 1 个活跃语种，如需移除整条请使用「删除 FAQ」"
                                  : !canMutateVariants
                                    ? "只读或已归档状态不可删除语种"
                                    : `删除语言 ${v.locale}`;
                              return (
                                <div
                                  key={v.locale}
                                  className="flex items-center gap-1"
                                >
                                  <DropdownMenuItem
                                    className={
                                      active
                                        ? "min-w-0 flex-1 font-semibold text-foreground"
                                        : "min-w-0 flex-1"
                                    }
                                    aria-current={active ? "page" : undefined}
                                    data-testid={`faq-locale-tab-${v.locale}`}
                                    onSelect={() => {
                                      if (!active)
                                        requestLocaleSwitch(v.locale);
                                    }}
                                  >
                                    <ConsoleIcon
                                      name="check"
                                      size={13}
                                      className={
                                        active
                                          ? "text-primary opacity-100"
                                          : "opacity-0"
                                      }
                                    />
                                    <span className="truncate">
                                      {v.locale} ·{" "}
                                      {FAQ_STATE_LABELS[v.editorialState]}
                                      {v.approvedRevision !== null
                                        ? ` #${v.approvedRevision}`
                                        : ""}
                                      {active &&
                                      v.editorialState === "approved" &&
                                      faqSubmitState.hasUnapprovedChanges
                                        ? " · 有新修改"
                                        : ""}
                                    </span>
                                  </DropdownMenuItem>
                                  {projectRole !== "viewer" &&
                                    projectRole !== "reviewer" &&
                                    !previewMode && (
                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <span className="inline-flex shrink-0">
                                            <DropdownMenuItem
                                              disabled={!canDeleteLocale}
                                              aria-label={`删除语言 ${v.locale}`}
                                              title={deleteLocaleReason}
                                              data-testid={`faq-bar-delete-locale-${v.locale}`}
                                              className="px-1.5 text-muted-foreground focus:bg-destructive-surface focus:text-destructive-surface-foreground"
                                              onSelect={() =>
                                                setDeleteVariantLocale(v.locale)
                                              }
                                            >
                                              <ConsoleIcon
                                                name="delete"
                                                size={13}
                                              />
                                            </DropdownMenuItem>
                                          </span>
                                        </TooltipTrigger>
                                        <TooltipContent>
                                          {deleteLocaleReason}
                                        </TooltipContent>
                                      </Tooltip>
                                    )}
                                </div>
                              );
                            })}
                          </TooltipProvider>
                          {orderedVariants.length <= 1 &&
                            projectRole !== "viewer" &&
                            projectRole !== "reviewer" &&
                            !previewMode && (
                              <p
                                className="px-2 py-1 text-[11px] text-muted-foreground"
                                data-testid="faq-locale-last-variant-hint"
                              >
                                至少保留 1 个活跃语种，如需移除整条请使用「删除
                                FAQ」
                              </p>
                            )}
                          {writable && !previewMode && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                className="text-primary focus:text-primary"
                                onSelect={() => {
                                  setAddLocaleTarget(null);
                                  setAddLocaleOpen(true);
                                }}
                                data-testid="faq-header-add-locale-btn"
                              >
                                <ConsoleIcon name="add" size={13} />
                                <span>添加语言</span>
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    );
                  })()}
                  <div
                    className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1"
                    aria-live="polite"
                  >
                    <StatusBadge
                      tone={
                        editorialState === "approved"
                          ? "success"
                          : editorialState === "in_review"
                            ? "info"
                            : editorialState === "draft"
                              ? "warning"
                              : "neutral"
                      }
                    >
                      {FAQ_STATE_LABELS[editorialState]}
                    </StatusBadge>
                    {editorialState === "approved" &&
                      approvedRevision !== null &&
                      (faqSubmitState.hasUnapprovedChanges ? (
                        <StatusBadge
                          tone="warning"
                          title={`当前已批准修订 #${approvedRevision}，需重新提审并批准后生效`}
                          data-testid="faq-unapproved-changes-badge"
                        >
                          有未提审修改
                        </StatusBadge>
                      ) : (
                        <StatusBadge
                          tone="neutral"
                          variant="outline"
                          data-testid="faq-approved-synced-badge"
                        >
                          已同步
                        </StatusBadge>
                      ))}
                    {!previewMode && (
                      <>
                        <span className="text-muted-foreground/60">·</span>
                        <span
                          data-testid="faq-header-save-status"
                          className="whitespace-nowrap"
                        >
                          {busy
                            ? "处理中…"
                            : saveState === "saving"
                              ? "正在保存…"
                              : saveState === "conflict"
                                ? "保存冲突"
                                : saveState === "error"
                                  ? "保存失败"
                                  : dirty
                                    ? "未保存"
                                    : "已保存"}
                        </span>
                      </>
                    )}
                    <span className="text-muted-foreground/60">·</span>
                    <span
                      className="whitespace-nowrap"
                      title={
                        !previewMode &&
                        approvedRevision !== null &&
                        faqSubmitState.hasUnapprovedChanges
                          ? `当前已批准修订 #${approvedRevision}，需重新提审批准后生效`
                          : undefined
                      }
                    >
                      {previewMode
                        ? "预览为当前草稿内容"
                        : approvedRevision !== null
                          ? faqSubmitState.hasUnapprovedChanges
                            ? `已批准修订 #${approvedRevision}`
                            : `最新批准修订 #${approvedRevision}`
                          : "暂无已批准修订"}
                    </span>
                    {!previewMode &&
                      approvedRevision !== null &&
                      faqSubmitState.hasUnapprovedChanges && (
                        <>
                          <span className="text-muted-foreground/60">·</span>
                          <Button
                            variant="ghost"
                            size="xs"
                            type="button"
                            onClick={() => setCompareOpen(true)}
                            className="h-auto px-0.5 py-0 text-xs font-medium text-primary hover:bg-transparent hover:underline"
                          >
                            对比差异
                          </Button>
                        </>
                      )}
                    {editorialState === "in_review" &&
                      reviewRevision !== null && (
                        <>
                          <span className="text-muted-foreground/60">·</span>
                          <Button
                            variant="ghost"
                            size="xs"
                            type="button"
                            onClick={() => setHistoryOpen(true)}
                            className="h-auto px-0.5 py-0 text-xs font-medium text-primary hover:bg-transparent hover:underline"
                          >
                            待审修订 #{reviewRevision} (查看历史)
                          </Button>
                        </>
                      )}
                  </div>
                </div>
              </div>
              {/* 问题：纯文本轻字段（冻结设计） */}
              <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">
                问题（QUESTION · 纯文本）
              </div>
              <Input
                type="text"
                aria-label="FAQ 问题"
                value={question}
                maxLength={200}
                disabled={!writable || previewMode}
                onChange={(e) => updateQuestion(e.target.value)}
                className="h-auto w-full border-0 bg-transparent px-0 text-2xl font-bold tracking-tight text-foreground shadow-none outline-none"
                placeholder="建议使用简洁明了的疑问句式"
              />
            </header>

            {/* 答案：共享 KdocEditor 外壳（受限块集合，编辑/预览同一内容） */}
            <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">
              答案（ANSWER · 结构化内容）
            </div>
            <p className="text-[10px] text-muted-foreground mb-2">
              支持文档同款内容块与插入复用内容（可编辑副本）；暂不支持关联引用、文档摘录与
              API 引用。
            </p>
            {parsedAnswer.ok ? (
              <div
                className={
                  previewMode
                    ? "border border-border rounded-lg p-4 bg-muted/40"
                    : undefined
                }
              >
                {previewMode && (
                  <div className="text-[11px] font-semibold text-muted-foreground mb-2">
                    预览（包含未保存草稿）
                  </div>
                )}
                <KdocEditor
                  {...(!demoMode && inlineLinks.editorProps)}
                  ref={kdocRef}
                  value={parsedAnswer.value}
                  onChange={(value) => {
                    const result = tiptapToKdoc(value);
                    if (!result.ok) {
                      handleAnswerChange(
                        null,
                        "答案不符合 KDoc：" +
                          result.issues
                            .map((i) => i.path + " " + i.message)
                            .join("; "),
                      );
                      return;
                    }
                    handleAnswerChange(result.value as FaqAnswer, "");
                  }}
                  editable={writable}
                  mode={previewMode ? "preview" : "edit"}
                  chrome={{ toc: false }}
                  restriction={FAQ_ANSWER_RESTRICTION}
                  insertKinds={FAQ_INSERT_KINDS}
                  aiAssistant={kdocAiAssistant}
                  ariaLabel="FAQ 答案"
                  locale={locale}
                  resetKey={reloadToken}
                  imageDisplay={imageDisplay}
                  attachmentDisplay={attachmentDisplay}
                  previewHost={previewHost}
                  uploadImage={(file) =>
                    uploadEditorImage(assetService, projectId, file)
                  }
                  importExternalImage={(input) =>
                    importEditorExternalImage(assetService, projectId, input)
                  }
                  onRequestAsset={(request) => setAssetPickerRequest(request)}
                  onRequestSnippetRef={() => {
                    if (writable && !previewMode) setSnippetPickerOpen(true);
                  }}
                />
              </div>
            ) : (
              <div
                role="alert"
                className="text-xs text-destructive-surface-foreground bg-destructive-surface border border-destructive-border rounded-md p-2"
              >
                {parsedAnswer.message}
              </div>
            )}
          </div>
        </div>

        {/* FAQ Properties Panel */}
        <EditorProperties panel={properties} title="FAQ 属性">
          {/* 基础状态：与文档属性同一布局（编校状态 / 工作副本基准 / 语言变体） */}
          <section>
            <h3 className="editor-properties-label mb-2">基础状态</h3>
            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">编校状态</dt>
                <dd>
                  <FaqStateChip
                    state={editorial?.value.editorialState ?? "draft"}
                    revision={approvedRevision}
                    reviewRevision={reviewRevision}
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">工作副本基准</dt>
                <dd>
                  <span className="font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded border border-border text-xs">
                    {approvedRevision !== null
                      ? `修订 #${approvedRevision}`
                      : "无（尚未批准）"}
                  </span>
                </dd>
              </div>
              {approvedRevision !== null &&
                faqSubmitState.hasUnapprovedChanges && (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-warning-border bg-warning-surface px-2 py-1 text-[11px] text-warning-surface-foreground">
                    <span>草稿相对修订 #{approvedRevision} 有未提审修改</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-auto shrink-0 px-1 py-0 text-[11px] font-semibold underline hover:opacity-80"
                      onClick={() => setCompareOpen(true)}
                    >
                      对比
                    </Button>
                  </div>
                )}
              {reviewRevision !== null && (
                <div className="flex items-center justify-between">
                  <dt className="text-muted-foreground">审核目标</dt>
                  <dd className="text-info-surface-foreground font-medium">
                    #{reviewRevision}
                  </dd>
                </div>
              )}
            </dl>
            <div className="space-y-1.5 mt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">语言变体</span>
                <span className="text-xs font-semibold text-foreground">
                  {locale}
                </span>
              </div>
              <div className="space-y-1">
                <TooltipProvider delayDuration={200}>
                  {(faq?.variants ?? []).map((v) => {
                    const isCurrent = v.locale === locale;
                    const activeCount =
                      faq?.variants?.length ?? faq?.locales.length ?? 0;
                    const canMutateVariants =
                      !projectArchived &&
                      projectRole !== "viewer" &&
                      projectRole !== "reviewer" &&
                      !busy;
                    const isLastActive = activeCount <= 1;
                    const canDeleteVariant = canMutateVariants && !isLastActive;
                    const deleteReason = projectArchived
                      ? "项目已归档，语言变体不可删除"
                      : projectRole === "viewer" || projectRole === "reviewer"
                        ? "当前角色无权删除语言变体"
                        : isLastActive
                          ? "最后一个语言版本不可删除，请使用「删除 FAQ」"
                          : `删除语言变体 ${v.locale}`;
                    return (
                      <div key={v.locale} className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant={isCurrent ? "secondary" : "outline"}
                          size="xs"
                          disabled={isCurrent || busy}
                          className={
                            isCurrent
                              ? "flex-1 justify-start bg-accent text-accent-foreground border-primary/40 font-medium cursor-default"
                              : "flex-1 justify-start text-xs"
                          }
                          title={`${FAQ_STATE_LABELS[v.editorialState] ?? "草稿"}${
                            v.approvedRevision !== null
                              ? ` · 已批准修订 #${v.approvedRevision}`
                              : ""
                          }`}
                          onClick={() => requestLocaleSwitch(v.locale)}
                        >
                          {v.locale}
                          {isCurrent && " (当前编辑)"}
                          <span
                            className={`ml-1 inline-block h-1.5 w-1.5 rounded-full ${faqStateDot(v.editorialState)}`}
                            aria-hidden="true"
                          />
                        </Button>
                        {projectRole !== "viewer" &&
                          projectRole !== "reviewer" && (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="inline-flex shrink-0">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={!canDeleteVariant}
                                    aria-label={`删除语言 ${v.locale}`}
                                    data-testid={`faq-prop-delete-locale-${v.locale}`}
                                    className="text-muted-foreground hover:text-destructive"
                                    onClick={() =>
                                      setDeleteVariantLocale(v.locale)
                                    }
                                  >
                                    <ConsoleIcon name="delete" size={12} />
                                  </Button>
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>{deleteReason}</TooltipContent>
                            </Tooltip>
                          )}
                      </div>
                    );
                  })}
                </TooltipProvider>
              </div>
              {writable && (
                <Button
                  variant="outline"
                  size="xs"
                  type="button"
                  className="w-full mt-2 border-dashed text-primary hover:bg-accent"
                  onClick={() => {
                    setAddLocaleTarget(null);
                    setAddLocaleOpen(true);
                  }}
                >
                  + 添加语言变体
                </Button>
              )}
              {(faq?.deletedVariants?.length ?? 0) > 0 && (
                <div
                  className="mt-3 rounded-lg border border-border bg-muted/40 p-2"
                  data-testid="faq-deleted-variants-section"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-expanded={deletedVariantsExpanded}
                    onClick={() => setDeletedVariantsExpanded((prev) => !prev)}
                    className="w-full justify-between px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                    data-testid="faq-toggle-deleted-variants-btn"
                  >
                    <span>
                      已删除语言（{faq?.deletedVariants?.length ?? 0}）
                    </span>
                    <ConsoleIcon
                      name={
                        deletedVariantsExpanded ? "expand_less" : "expand_more"
                      }
                      size={14}
                    />
                  </Button>
                  {deletedVariantsExpanded && (
                    <ul className="mt-2 space-y-2">
                      {(faq?.deletedVariants ?? []).map((dv) => {
                        const restoring =
                          restoreVariantBusyLocale === dv.locale;
                        const canRestorePurge =
                          !projectArchived &&
                          projectRole !== "viewer" &&
                          projectRole !== "reviewer" &&
                          !busy;
                        return (
                          <li
                            key={dv.locale}
                            className="rounded-md border border-border bg-background p-2 space-y-1.5"
                            data-testid={`faq-deleted-variant-item-${dv.locale}`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <StatusBadge tone="neutral">
                                {dv.locale}
                              </StatusBadge>
                              <span className="text-[10px] text-muted-foreground">
                                {formatTrashDateTime(dv.deletedAt)}
                              </span>
                            </div>
                            <div className="truncate text-[11px] font-medium text-foreground">
                              {dv.question}
                            </div>
                            {canRestorePurge && (
                              <div className="flex items-center gap-1.5 pt-0.5">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  loading={restoring}
                                  disabled={
                                    Boolean(restoreVariantBusyLocale) ||
                                    purgeVariantBusy
                                  }
                                  data-testid={`faq-restore-deleted-variant-${dv.locale}`}
                                  onClick={() => {
                                    setRestoreVariantBusyLocale(dv.locale);
                                    void (async () => {
                                      try {
                                        const etagToUse =
                                          faqEtag ||
                                          (await service.getFaq(faqId)).etag;
                                        const restored =
                                          await effectiveTrashService.restoreFaqVariant(
                                            faqId,
                                            dv.locale,
                                            etagToUse,
                                          );
                                        setFaq(restored.value);
                                        setFaqEtag(restored.etag);
                                        toast.success(
                                          `已恢复语言变体 ${dv.locale}`,
                                        );
                                      } catch (err) {
                                        const msg =
                                          err instanceof Error
                                            ? err.message
                                            : "恢复语言变体失败";
                                        toast.error(msg);
                                        setNotice(msg);
                                      } finally {
                                        setRestoreVariantBusyLocale(null);
                                      }
                                    })();
                                  }}
                                >
                                  <ConsoleIcon name="restore" size={12} />
                                  {restoring ? "恢复中…" : "恢复"}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  className="text-destructive hover:text-destructive"
                                  disabled={
                                    Boolean(restoreVariantBusyLocale) ||
                                    purgeVariantBusy
                                  }
                                  data-testid={`faq-purge-deleted-variant-${dv.locale}`}
                                  onClick={() => {
                                    setPurgeVariantError(null);
                                    setPurgeVariantLocale(dv.locale);
                                  }}
                                >
                                  彻底删除
                                </Button>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
            {reviewRevision !== null && (
              <div className="flex gap-1.5 mt-3">
                <Button
                  variant="default"
                  size="xs"
                  type="button"
                  disabled={busy}
                  onClick={approveReview}
                  className="flex-1"
                >
                  批准 #{reviewRevision}
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  type="button"
                  disabled={busy}
                  onClick={() => setReturnOpen(true)}
                  className="flex-1 border-warning-border bg-warning-surface text-warning-surface-foreground hover:bg-warning-surface/80"
                >
                  退回
                </Button>
              </div>
            )}
          </section>

          {/* 组织：分类（关联入口 + 分类管理） */}
          <section>
            <div className="flex items-center justify-between gap-2 mb-2">
              <h3 className="editor-properties-label">FAQ 分类</h3>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                className="h-auto shrink-0 p-0 text-[11px] text-primary hover:underline"
                onClick={() => setCategoryManagerOpen(true)}
              >
                分类管理
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(assignments?.value.categories ?? []).map((c) => (
                <span
                  key={c.categoryId}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface border border-border text-[11px] text-foreground"
                >
                  {c.name}
                  {writable && (
                    <Button
                      variant="ghost"
                      size="xs"
                      type="button"
                      aria-label={`移除分类 ${c.name}`}
                      disabled={busy}
                      onClick={() => void toggleCategory(c.categoryId)}
                      className="h-auto p-0.5 text-muted-foreground hover:text-destructive-surface-foreground"
                    >
                      ×
                    </Button>
                  )}
                </span>
              ))}
              {(assignments?.value.categories ?? []).length === 0 && (
                <span className="text-[11px] text-muted-foreground">
                  未分类
                </span>
              )}
            </div>
            {writable && categoriesNotAssigned.length > 0 && (
              <Select
                value="__add"
                disabled={busy}
                onValueChange={(value) => {
                  if (value !== "__add") void toggleCategory(value);
                }}
              >
                <SelectTrigger
                  aria-label="添加分类"
                  size="sm"
                  className="mt-2 w-full text-[11px] bg-surface"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__add">+ 添加分类…</SelectItem>
                  {categoriesNotAssigned.map((c) => (
                    <SelectItem key={c.categoryId} value={c.categoryId}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </section>

          {/* 适用范围 */}
          <section>
            <h3 className="editor-properties-label mb-2">适用范围与受众</h3>
            <label className="block text-[11px] text-muted-foreground mb-1">
              目标受众
            </label>
            <Select
              value={audience}
              disabled={!writable || previewMode}
              onValueChange={updateAudience}
            >
              <SelectTrigger
                aria-label="目标受众"
                size="sm"
                className="w-full text-[11px] bg-surface"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AUDIENCES.map((a) => (
                  <SelectItem key={a} value={a}>
                    {AUDIENCE_LABELS[a] ?? a}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </section>

          {/* 站点使用（P5-T004 前显式未接入） */}
          <section>
            <h3 className="editor-properties-label mb-2">站点使用</h3>
            <div className="rounded-md border border-border bg-surface px-3 py-2 text-[11px] text-muted-foreground flex items-center gap-2">
              <ConsoleIcon
                name="link_off"
                size={15}
                className="text-muted-foreground"
              />
              未接入（站点引用读取暂未开放）
            </div>
          </section>

          {/* 关联文档解析状态 */}
          <section>
            <h3 className="editor-properties-label mb-2">
              关联文档（{relatedDocs.items.length}）
            </h3>
            {relatedDocs.loading ? (
              <div className="text-[11px] text-muted-foreground">解析中…</div>
            ) : relatedDocs.items.length === 0 ? (
              <div className="text-[11px] text-muted-foreground">
                答案中引用的文档会显示在这里。
              </div>
            ) : (
              <ul className="space-y-1.5">
                {relatedDocs.items.map((item) => (
                  <li
                    key={`${item.referenceId}-${item.documentId}`}
                    className="rounded-md border border-border bg-surface px-2 py-1.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground truncate">
                        {item.state === "available" || item.state === "archived"
                          ? (item.title ?? item.documentId)
                          : "不可见引用"}
                      </span>
                      <span
                        className={`text-[11px] px-1 py-0.5 rounded flex-shrink-0 border ${
                          item.state === "available"
                            ? "bg-success-surface text-success-surface-foreground border-success-border"
                            : item.state === "archived"
                              ? "bg-muted text-muted-foreground border-border"
                              : "bg-destructive-surface text-destructive-surface-foreground border-destructive-border"
                        }`}
                      >
                        {RELATED_DOC_STATE_LABELS[item.state] ?? item.state}
                      </span>
                    </div>
                    {(item.state === "available" ||
                      item.state === "archived") &&
                      item.summary && (
                        <div className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2">
                          {item.summary}
                        </div>
                      )}
                    {(item.state === "unavailable" ||
                      item.state === "missing") && (
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        目标不可见（无权限或已删除）
                      </div>
                    )}
                    {item.state === "available" && (
                      <Button
                        variant="ghost"
                        size="xs"
                        type="button"
                        className="text-[11px] text-primary hover:underline mt-1"
                        onClick={() => onOpenDocument?.(item.documentId)}
                      >
                        打开文档
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </EditorProperties>
      </div>

      {/* 内容对比：当前草稿 vs 最近已批准修订（宿主查询修订，引擎只做内容 diff） */}
      {compareOpen &&
        (() => {
          const approved = revisions.find(
            (r) => r.revision === approvedRevision,
          );
          const approvedAnswer = approved
            ? parseFaqAnswer(approved.answer)
            : null;
          const currentAnswer = answer ? parseFaqAnswer(answer) : null;
          return (
            <ModalDialog
              label="与已批准修订对比"
              title={`当前草稿 vs 已批准修订（${locale}）`}
              layout="panel"
              size="4xl"
              onClose={() => setCompareOpen(false)}
              footer={
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCompareOpen(false)}
                >
                  关闭
                </Button>
              }
            >
              {approvedRevision === null ? (
                <p className="text-muted-foreground">
                  尚无已批准修订，无法对比。
                </p>
              ) : !approved ? (
                <Alert
                  variant="warning"
                  role="alert"
                  className="comparison-warning"
                >
                  <ConsoleIcon name="warning" size={16} />
                  <AlertDescription>
                    修订 #{approvedRevision}{" "}
                    不在当前已加载的修订列表中，无法对比。
                  </AlertDescription>
                </Alert>
              ) : !approvedAnswer?.ok || !currentAnswer?.ok ? (
                <Alert
                  variant="warning"
                  role="alert"
                  className="comparison-warning"
                >
                  <ConsoleIcon name="warning" size={16} />
                  <AlertDescription>
                    答案结构无法转换为编辑视图，请人工核对。
                  </AlertDescription>
                </Alert>
              ) : (
                <KdocDiffView
                  left={{
                    label: `已批准修订 #${approved.revision}`,
                    blocks: (approvedAnswer.value.content ??
                      []) as JSONContent[],
                  }}
                  right={{
                    label: "当前草稿",
                    blocks: (currentAnswer.value.content ??
                      []) as JSONContent[],
                  }}
                  defaultViewMode="unified"
                  previewHost={previewHost}
                  emptyCopy="当前草稿与已批准修订内容相同。"
                />
              )}
            </ModalDialog>
          );
        })()}

      {/* 修订历史（只读全文 + 历史修订差异切换） */}
      {historyOpen && (
        <ModalDialog
          label="修订历史"
          title={`修订历史（${locale}）`}
          layout="panel"
          size="3xl"
          onClose={() => {
            setHistoryOpen(false);
            setHistoryDiffRev(null);
          }}
          footer={
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                批准/退回只作用于送审的那次修订；历史修订与已发布内容保持不变。
              </span>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setHistoryOpen(false);
                  setHistoryDiffRev(null);
                }}
              >
                关闭
              </Button>
            </div>
          }
        >
          {revisions.length === 0 ? (
            <AsyncState
              state="empty"
              variant="compact"
              title="尚无任何修订"
              description="编辑草稿后点击「提交审核」冻结第一个不可变修订。"
            />
          ) : (
            revisions.map((rev, idx) => {
              const isApprovedPointer = approvedRevision === rev.revision;
              const isReviewTarget = reviewRevision === rev.revision;
              const parsedRevision = parseFaqAnswer(rev.answer);
              const prevRevision =
                idx + 1 < revisions.length ? revisions[idx + 1] : null;
              const parsedPrev = prevRevision
                ? parseFaqAnswer(prevRevision.answer)
                : null;
              const showingDiff = historyDiffRev === rev.revision;
              return (
                <div
                  key={rev.revision}
                  className={`rounded-lg border p-3 space-y-2 ${
                    isReviewTarget
                      ? "border-info-border bg-info-surface/35"
                      : isApprovedPointer
                        ? "border-success-border bg-success-surface/35"
                        : "border-border bg-card"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-foreground">
                      <span>修订 #{rev.revision}</span>
                      {isApprovedPointer && (
                        <StatusBadge tone="success">当前批准指针</StatusBadge>
                      )}
                      {isReviewTarget && (
                        <StatusBadge tone="info" dot>
                          审核中
                        </StatusBadge>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {FAQ_STATE_LABELS[
                        currentVariant?.editorialState ?? "draft"
                      ] === "已归档" && (
                        <StatusBadge tone="neutral">变体已归档</StatusBadge>
                      )}
                      <Button
                        variant="outline"
                        size="xs"
                        type="button"
                        aria-pressed={showingDiff}
                        onClick={() =>
                          setHistoryDiffRev(showingDiff ? null : rev.revision)
                        }
                      >
                        {showingDiff ? "查看只读全文" : "对比差异"}
                      </Button>
                    </div>
                  </div>
                  {showingDiff ? (
                    <div className="border border-border rounded-md p-2.5 bg-muted/20">
                      {parsedRevision.ok ? (
                        <KdocDiffView
                          left={{
                            label: prevRevision
                              ? `修订 #${prevRevision.revision}`
                              : "初始基线",
                            blocks: (parsedPrev?.ok
                              ? (parsedPrev.value.content ?? [])
                              : []) as JSONContent[],
                          }}
                          right={{
                            label: `修订 #${rev.revision}`,
                            blocks: (parsedRevision.value.content ??
                              []) as JSONContent[],
                          }}
                          defaultViewMode="unified"
                          previewHost={previewHost}
                          emptyCopy="与上一修订内容相同。"
                        />
                      ) : (
                        <Alert variant="destructive">
                          <AlertDescription>
                            {parsedRevision.message}
                          </AlertDescription>
                        </Alert>
                      )}
                    </div>
                  ) : (
                    <div
                      className="border border-border rounded-md p-2 bg-muted/20 max-h-40 overflow-y-auto"
                      tabIndex={0}
                      role="group"
                      aria-label={`修订 #${rev.revision} 只读答案滚动区`}
                    >
                      {parsedRevision.ok ? (
                        <KdocEditor
                          value={parsedRevision.value}
                          editable={false}
                          mode="preview"
                          chrome={{ toc: false }}
                          restriction={FAQ_ANSWER_RESTRICTION}
                          ariaLabel={`修订 #${rev.revision} 答案预览`}
                          imageDisplay={imageDisplay}
                          attachmentDisplay={attachmentDisplay}
                          previewHost={previewHost}
                        />
                      ) : (
                        <Alert variant="destructive">
                          <AlertDescription className="text-xs">
                            {parsedRevision.message}
                          </AlertDescription>
                        </Alert>
                      )}
                    </div>
                  )}
                  <div className="text-[10px] text-muted-foreground">
                    由工作副本版本 {rev.sourceWorkingCopyVersion}{" "}
                    冻结生成；修订不可修改。
                  </div>
                </div>
              );
            })
          )}
        </ModalDialog>
      )}

      {/* 提交审核确认 */}
      {submitOpen && (
        <ModalDialog
          label="提交审核确认"
          title="提交审核：冻结不可变修订"
          layout="panel"
          size="md"
          onClose={() => setSubmitOpen(false)}
          footer={
            <>
              <Button
                variant="outline"
                type="button"
                onClick={() => setSubmitOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="default"
                type="button"
                onClick={() => void submitForReview()}
                disabled={busy}
              >
                冻结并提交
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-foreground leading-relaxed">
            将把 {locale} 的当前草稿冻结为不可变修订并进入审核；冻结不等于批准。
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            审核期间仍可继续编辑草稿；批准只作用于送审的那次修订。
          </p>
        </ModalDialog>
      )}

      {/* 退回（需理由） */}
      {returnOpen && (
        <ModalDialog
          label="退回审核"
          title={`退回审核目标 #${reviewRevision}`}
          layout="panel"
          size="md"
          onClose={() => setReturnOpen(false)}
          footer={
            <>
              <Button
                variant="outline"
                type="button"
                onClick={() => setReturnOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="default"
                type="button"
                disabled={!returnReason.trim() || busy}
                onClick={() => {
                  void editorialAction(
                    {
                      action: "return",
                      revision: reviewRevision,
                      expectedApprovedRevision:
                        editorial?.value.approvedRevision ?? null,
                      reason: returnReason.trim(),
                    },
                    `审核目标 #${reviewRevision} 已退回为草稿。`,
                  );
                }}
              >
                确认退回
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-foreground leading-relaxed">
            退回把该语言变体置回草稿；审核目标清空，必须填写理由。
          </p>
          <Textarea
            aria-label="退回理由"
            value={returnReason}
            onChange={(e) => setReturnReason(e.target.value)}
            rows={3}
            placeholder="说明退回原因（1..4000 字）"
          />
        </ModalDialog>
      )}

      {/* 归档确认 */}
      {archiveOpen && (
        <ModalDialog
          label="归档确认"
          title={`归档语言变体（${locale}）`}
          layout="panel"
          size="md"
          onClose={() => setArchiveOpen(false)}
          footer={
            <>
              <Button
                variant="outline"
                type="button"
                onClick={() => setArchiveOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                type="button"
                disabled={busy}
                onClick={() => void archiveFaq()}
              >
                确认归档
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-foreground leading-relaxed">
            归档后 {locale} 将变为只读且不可恢复；其他语言版本不受影响。
          </p>
        </ModalDialog>
      )}

      {/* 添加语言变体（与文档语言变体共用同一语言目录） */}
      {addLocaleOpen && (
        <AddLocaleDialog
          existingLocales={faq?.locales ?? []}
          deletedLocales={(faq?.deletedVariants ?? []).map((v) => v.locale)}
          initialTargetLocale={addLocaleTarget}
          defaultAudience={audience}
          busy={busy}
          onConfirm={(newLocale, q, p) => void addLocale(newLocale, q, p)}
          onClose={() => setAddLocaleOpen(false)}
        />
      )}

      {/* 删除整条 FAQ -> 移入项目 FAQ 回收站 */}
      {faq && (
        <DeleteFaqModal
          open={deleteFaqOpen}
          faq={faq}
          question={question || draft.question}
          etag={faqEtag}
          loadLatestEtag={() =>
            service.getFaq(faqId).then((res) => {
              setFaq(res.value);
              setFaqEtag(res.etag);
              return res.etag;
            })
          }
          trashService={effectiveTrashService}
          fallbackFocusElement={faqMoreTriggerRef.current}
          onClose={() => setDeleteFaqOpen(false)}
          onDeleted={() => {
            setDeleteFaqOpen(false);
            toast.success("已移入 FAQ 回收站");
            onBack();
          }}
        />
      )}

      {/* 删除当前/指定语言变体 */}
      {faq &&
        deleteVariantLocale &&
        (() => {
          const targetVariant = faqVariantOf(faq, deleteVariantLocale);
          return (
            <DeleteVariantModal
              open
              entityKind="faq"
              entityTitle={question || draft.question}
              locale={deleteVariantLocale}
              editorialState={targetVariant?.editorialState ?? "draft"}
              approvedRevision={targetVariant?.approvedRevision ?? null}
              reviewRevision={targetVariant?.reviewRevision ?? null}
              isDefaultLocale={deleteVariantLocale === defaultLocale}
              fallbackFocusElement={faqMoreTriggerRef.current}
              onClose={() => setDeleteVariantLocale(null)}
              onConfirm={async () => {
                const etagToUse = faqEtag || (await service.getFaq(faqId)).etag;
                const updated = await effectiveTrashService.deleteFaqVariant(
                  faqId,
                  deleteVariantLocale,
                  etagToUse,
                );
                const removedLocale = deleteVariantLocale;
                setFaq(updated.value);
                setFaqEtag(updated.etag);
                setDeleteVariantLocale(null);
                toast.success(`已删除语言变体 ${removedLocale}`);
                if (removedLocale === locale) {
                  const fallback = pickFallbackLocaleAfterDelete(
                    updated.value.locales,
                    defaultLocale,
                  );
                  if (fallback) {
                    setDirty(false);
                    setLocale(fallback);
                  } else {
                    onBack();
                  }
                }
              }}
            />
          );
        })()}

      {/* 彻底删除已删除语言变体 */}
      <PurgeConfirmDialog
        open={purgeVariantLocale !== null}
        itemName={
          purgeVariantLocale
            ? `${question || draft.question} (${purgeVariantLocale})`
            : ""
        }
        itemTypeLabel="FAQ 语言变体"
        busy={purgeVariantBusy}
        error={purgeVariantError}
        returnFocusTarget={faqMoreTriggerRef.current}
        onCancel={() => {
          if (!purgeVariantBusy) setPurgeVariantLocale(null);
        }}
        onConfirm={() => {
          if (!purgeVariantLocale || purgeVariantBusy) return;
          setPurgeVariantBusy(true);
          setPurgeVariantError(null);
          void (async () => {
            try {
              const etagToUse = faqEtag || (await service.getFaq(faqId)).etag;
              await effectiveTrashService.purgeFaqVariant(
                faqId,
                purgeVariantLocale,
                etagToUse,
              );
              const fresh = await service.getFaq(faqId);
              setFaq(fresh.value);
              setFaqEtag(fresh.etag);
              toast.success(`已彻底删除语言变体 ${purgeVariantLocale}`);
              setPurgeVariantLocale(null);
            } catch (err) {
              setPurgeVariantError(
                err instanceof Error ? err.message : "彻底删除语言变体失败",
              );
            } finally {
              setPurgeVariantBusy(false);
            }
          })();
        }}
      />

      {/* 分类管理（与 FAQ 列表共用同一对话框）：归档会解除关联，必须重读 */}
      {categoryManagerOpen && (
        <CategoryManagerDialog
          projectId={projectId}
          service={service}
          writable={writable}
          onClose={() => setCategoryManagerOpen(false)}
          onChanged={() => void refreshCategories()}
        />
      )}

      {/* 并发冲突面板：保留本地输入 + 同批准基准比较 + 确认重载/覆盖 */}
      {conflict &&
        conflictOpen &&
        (() => {
          const sameBasis =
            conflict.comparable &&
            conflict.expectedApprovedRevision ===
              conflict.latestWorkingCopy.approvedRevision;
          const localAnswer = answer ? parseFaqAnswer(answer) : null;
          const serverAnswer = parseFaqAnswer(
            conflict.latestWorkingCopy.answer,
          );
          return (
            <ModalDialog
              label="保存冲突"
              title={`FAQ 已被其他会话修改（${conflict.locale}）`}
              description="仅比较同一 FAQ、同一语言、同一批准基准的本地输入与服务器最新草稿；您的本地输入已保留。"
              layout="panel"
              size="4xl"
              onClose={() => setConflictOpen(false)}
              footer={
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                  <Button
                    variant="outline"
                    type="button"
                    onClick={() => setDiscardConfirmMode("copy-and-reload")}
                    title="复制本地问题文本，并在确认后放弃本地修改载入服务器最新版本"
                  >
                    复制本地并重新载入
                  </Button>
                  <Button
                    variant="outline"
                    type="button"
                    className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
                    onClick={() => setDiscardConfirmMode("reload")}
                    title="确认后放弃本地输入，载入服务器最新草稿"
                  >
                    重新载入（服务器为准）
                  </Button>
                  <Button
                    variant="secondary"
                    type="button"
                    onClick={() => setConflictOpen(false)}
                  >
                    返回编辑器（保留本地内容）
                  </Button>
                  {sameBasis && (
                    <Button
                      variant="default"
                      type="button"
                      disabled={busy}
                      onClick={() => setOverwriteConfirmOpen(true)}
                      title="确认后以服务器最新 ETag 重新提交本地内容（覆盖服务器草稿）"
                    >
                      保留本地（覆盖服务器草稿）
                    </Button>
                  )}
                </div>
              }
            >
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  tone="accent"
                  className="comparison-basis whitespace-normal text-left"
                >
                  同一 FAQ · 语言 {conflict.locale} · 本地批准基准：
                  {conflict.expectedApprovedRevision ?? "无"} · 服务器批准基准：
                  {conflict.latestWorkingCopy.approvedRevision ?? "无"}
                </StatusBadge>
              </div>

              {!sameBasis && (
                <Alert
                  variant="warning"
                  role="alert"
                  className="comparison-warning"
                >
                  <ConsoleIcon name="warning" size={16} />
                  <AlertDescription>
                    批准基准已变化，禁止同基准差异比较或自动合并。请复制本地输入后人工核对；未更换保存基准。
                  </AlertDescription>
                </Alert>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <section className="comparison-card comparison-local">
                  <div className="text-[11px] font-semibold mb-1">
                    ● 本地未保存修改
                  </div>
                  <div className="font-medium break-words">Q: {question}</div>
                  <div className="mt-1 text-[11px]">
                    本地批准基线：{conflict.expectedApprovedRevision ?? "无"}
                  </div>
                </section>
                <section className="comparison-card comparison-server">
                  <div className="text-[11px] font-semibold mb-1">
                    ● 服务器最新草稿（ETag {conflict.latestETag.slice(0, 18)}…）
                  </div>
                  <div className="font-medium break-words">
                    Q: {conflict.latestWorkingCopy.question}
                  </div>
                  <div className="mt-1 text-[11px]">
                    服务器批准基线：
                    {conflict.latestWorkingCopy.approvedRevision ?? "无"}
                  </div>
                </section>
              </div>

              {sameBasis &&
                (localAnswer?.ok && serverAnswer.ok ? (
                  <KdocDiffView
                    left={{
                      label: "当前本地答案",
                      blocks: (localAnswer.value.content ??
                        []) as JSONContent[],
                    }}
                    right={{
                      label: "服务器最新答案",
                      blocks: (serverAnswer.value.content ??
                        []) as JSONContent[],
                    }}
                    defaultViewMode="unified"
                    previewHost={previewHost}
                    emptyCopy="答案正文相同（差异位于问题或属性字段）。"
                  />
                ) : (
                  <Alert
                    variant="warning"
                    role="alert"
                    className="comparison-warning"
                  >
                    <ConsoleIcon name="warning" size={16} />
                    <AlertDescription>
                      答案结构无法转换为编辑视图，请复制本地内容人工核对。
                    </AlertDescription>
                  </Alert>
                ))}

              <Alert
                variant="warning"
                role="status"
                className="comparison-warning"
              >
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription>
                  重新加载会丢弃本地未保存修改，需再次确认；保存草稿不会生成修订。
                </AlertDescription>
              </Alert>
            </ModalDialog>
          );
        })()}

      {/* 图片选择（复用素材库选择器）；插入/更换结果经统一 handle 回填 */}
      {assetPickerRequest && (
        <AssetPickerModal
          projectId={projectId}
          assetService={assetService}
          demo={demoMode}
          mode={assetPickerRequest.kind === "image" ? "image" : "attachment"}
          initialAssetId={
            assetPickerRequest.mode === "replace"
              ? assetPickerRequest.assetId
              : undefined
          }
          initialAltText={
            assetPickerRequest.mode === "replace"
              ? assetPickerRequest.altText
              : undefined
          }
          onSelect={(result) => {
            const request = assetPickerRequest;
            setAssetPickerRequest(null);
            const handle = kdocRef.current;
            const sizeHint = {
              mediaType: result.mediaType,
              width: result.width,
              height: result.height,
            };
            if (request.mode === "insert") {
              if (request.kind === "image")
                handle?.insertImage(
                  result.assetId,
                  result.altText,
                  result.assetVersion,
                  sizeHint,
                );
              else handle?.insertAttachment(result.assetId);
              return;
            }
            if (!request.blockId) return;
            if (request.kind === "image")
              handle?.replaceAsset(
                request.blockId,
                result.assetId,
                result.altText,
                result.assetVersion,
                sizeHint,
              );
            else handle?.replaceAsset(request.blockId, result.assetId);
          }}
          onClose={() => setAssetPickerRequest(null)}
        />
      )}

      {snippetPickerOpen && writable && !previewMode && (
        <SnippetPickerModal
          projectId={projectId}
          locale={locale}
          snippetService={snippetService}
          assetService={assetService}
          allowLinkedRef={false}
          schemaCompatibilityCheck={(body) =>
            analyzeSnippetSchemaCompatibility(faqSchema, body)
          }
          onInsertCopy={(body, meta) => {
            const res = kdocRef.current?.insertSnippetCopy(body);
            setSnippetPickerOpen(false);
            if (res?.inserted) {
              if (res.degradedKinds.length > 0) {
                setNotice(
                  `已将「${meta.snippetName}」作为可编辑内容插入；以下受限块已自动转换/降级以符合 FAQ 格式：${formatDegradedKinds(res.degradedKinds)}。`,
                );
              } else {
                setNotice(`已将「${meta.snippetName}」作为可编辑内容插入。`);
              }
            } else if (res?.error) {
              setNotice(res.error);
            }
          }}
          onClose={() => setSnippetPickerOpen(false)}
        />
      )}

      {/* 相关文档选择（同 Project 文档）；插入锚点由引擎 handle 保留 */}
      {inlineLinks.picker}
      <ConfirmAction
        open={pendingNavConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setPendingNavConfirm(null);
        }}
        title={
          pendingNavConfirm?.type === "locale"
            ? "切换语言并放弃未保存更改？"
            : "离开 FAQ 编辑器并放弃未保存更改？"
        }
        description="当前存在未保存修改，继续操作将丢失本地输入。建议先保存或复制需要保留的内容。"
        confirmLabel={
          pendingNavConfirm?.type === "locale" ? "继续切换语言" : "确认离开"
        }
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={() => {
          const next = pendingNavConfirm;
          setPendingNavConfirm(null);
          if (!next) return;
          if (next.type === "locale") {
            setLocale(next.locale);
          } else {
            onBack();
          }
        }}
      />
      <ConfirmAction
        open={discardConfirmMode !== null}
        onOpenChange={(open) => {
          if (!open) setDiscardConfirmMode(null);
        }}
        title="丢弃本地修改并重新加载？"
        description="本地未保存的 FAQ 修改将被丢弃并从服务器重新载入。此操作不可撤销。"
        confirmLabel="丢弃并重新加载"
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={() => {
          const mode = discardConfirmMode;
          setDiscardConfirmMode(null);
          if (mode === "copy-and-reload") {
            void navigator.clipboard
              ?.writeText(questionRef.current)
              .catch(() => {});
            setNotice("本地问题已复制到剪贴板；已载入服务器最新草稿。");
          }
          setConflict(null);
          setConflictOpen(false);
          void reload();
        }}
      />
      <ConfirmAction
        open={overwriteConfirmOpen}
        onOpenChange={setOverwriteConfirmOpen}
        title="用本地内容覆盖服务器草稿？"
        description="已核对差异，确认以服务器最新 ETag 提交本地 FAQ 内容？保存草稿不会生成修订。"
        confirmLabel="确认覆盖服务器草稿"
        cancelLabel="取消"
        confirmVariant="default"
        onConfirm={() => {
          setOverwriteConfirmOpen(false);
          if (!conflict || !answerRef.current) return;
          setBusy(true);
          void (async () => {
            try {
              const saved = await service.saveFaqWorkingCopy(
                faqId,
                locale,
                {
                  expectedApprovedRevision:
                    conflict.latestWorkingCopy.approvedRevision,
                  question: questionRef.current.trim(),
                  audience: audience as CoreFaqWorkingCopy["audience"],
                  answer: structuredClone(answerRef.current!),
                },
                conflict.latestETag,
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
              setNotice("已保留本地输入并覆盖服务器草稿。");
              await reload();
            } catch (e) {
              const again = faqConflictOf(e);
              if (again) {
                setConflict(again);
                setConflictOpen(true);
              } else {
                setNotice(e instanceof Error ? e.message : "覆盖保存失败");
              }
            } finally {
              setBusy(false);
            }
          })();
        }}
      />
    </div>
  );
};

/**
 * 添加语言变体（createFaqLocale）：与文档「添加语言变体」共用语言目录；
 * 新语言获得独立 WorkingCopy 与编校状态，内容不自动复制。
 */
const AddLocaleDialog: React.FC<{
  existingLocales: readonly string[];
  deletedLocales?: readonly string[];
  initialTargetLocale: string | null;
  defaultAudience: string;
  busy: boolean;
  onConfirm: (locale: string, question: string, firstParagraph: string) => void;
  onClose: () => void;
}> = ({
  existingLocales,
  deletedLocales = [],
  initialTargetLocale,
  defaultAudience,
  busy,
  onConfirm,
  onClose,
}) => {
  const existing = new Set(existingLocales.map((l) => l.toLowerCase()));
  const deleted = new Set(deletedLocales.map((l) => l.toLowerCase()));
  const presetAvailable = (value: string) => !existing.has(value.toLowerCase());
  // 2026-11-25 用户直报：不再提供「自定义语言」新增入口；预设之外的存量语言
  // 只在深链指定时作为单个候选项出现。
  const requestedExtra =
    initialTargetLocale &&
    !LOCALE_PRESETS.some((p) => p.value === initialTargetLocale)
      ? initialTargetLocale
      : null;
  const defaultPreset = (() => {
    if (initialTargetLocale && presetAvailable(initialTargetLocale)) {
      return initialTargetLocale;
    }
    return (
      LOCALE_PRESETS.find((p) => presetAvailable(p.value))?.value ??
      requestedExtra ??
      LOCALE_PRESETS[0].value
    );
  })();
  const [preset, setPreset] = useState(defaultPreset);
  const [question, setQuestion] = useState("");
  const [firstParagraph, setFirstParagraph] = useState("");
  const targetLocale = preset;
  const localeValid = new RegExp(`^${localePattern}$`).test(targetLocale);
  const localeExists = existing.has(targetLocale.toLowerCase());
  const valid =
    localeValid &&
    !localeExists &&
    question.trim().length > 0 &&
    firstParagraph.trim().length > 0;
  return (
    <ModalDialog
      label="添加语言变体"
      title="添加语言变体"
      description="同一 FAQ 的不同语言版本各自维护草稿与编校状态，内容不会自动复制。"
      layout="panel"
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" type="button" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="default"
            type="button"
            disabled={!valid || busy}
            onClick={() => onConfirm(targetLocale, question, firstParagraph)}
          >
            添加语言变体
          </Button>
        </>
      }
    >
      <div className="space-y-1.5">
        <Label htmlFor="faq-add-locale-select">目标语言</Label>
        <Select value={preset} onValueChange={setPreset} disabled={busy}>
          <SelectTrigger
            id="faq-add-locale-select"
            aria-label="新语言"
            className="w-full bg-surface"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LOCALE_PRESETS.map((item) => {
              const exists = existing.has(item.value.toLowerCase());
              const wasDeleted = deleted.has(item.value.toLowerCase());
              return (
                <SelectItem
                  key={item.value}
                  value={item.value}
                  disabled={exists}
                >
                  {item.label}
                  {exists
                    ? "（已存在）"
                    : wasDeleted
                      ? "（曾删除，重建为新草稿）"
                      : ""}
                </SelectItem>
              );
            })}
            {requestedExtra && (
              <SelectItem value={requestedExtra}>
                {requestedExtra}（自定义）
              </SelectItem>
            )}
          </SelectContent>
        </Select>
      </div>
      {targetLocale &&
        localeValid &&
        !localeExists &&
        deleted.has(targetLocale.toLowerCase()) && (
          <Alert>
            <ConsoleIcon name="info" size={16} />
            <AlertDescription className="text-xs">
              该语言先前已被删除，重新创建将以全新草稿开始；如需保留历史内容，请先关闭此弹窗，从右侧属性栏「已删除语言」中恢复。
            </AlertDescription>
          </Alert>
        )}
      {targetLocale && !localeValid && (
        <p role="alert" className="text-xs text-destructive-surface-foreground">
          请输入合法的 BCP-47 语言标识（例如 en-US、ja-JP）。
        </p>
      )}
      {targetLocale && localeValid && localeExists && (
        <p role="alert" className="text-xs text-destructive-surface-foreground">
          语言变体 {targetLocale} 已存在，请直接切换到该语言编辑。
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="faq-add-locale-question">问题（必填）</Label>
        <Input
          id="faq-add-locale-question"
          type="text"
          aria-label="新语言问题"
          value={question}
          maxLength={200}
          onChange={(e) => setQuestion(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="faq-add-locale-answer">答案首段（必填）</Label>
        <Textarea
          id="faq-add-locale-answer"
          aria-label="新语言答案首段"
          value={firstParagraph}
          onChange={(e) => setFirstParagraph(e.target.value)}
          rows={3}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        新语言沿用当前受众（{defaultAudience}），之后可单独调整。
      </p>
    </ModalDialog>
  );
};

/**
 * FAQ 答案保留已有 documentRef 的只读渲染；P3-T034 隐藏了整篇文档插入入口，
 * 段落摘录入口按 ADR-055 第一版不在 FAQ 开放。
 */
