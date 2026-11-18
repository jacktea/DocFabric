import {
  EditorProperties,
  EditorPropertiesToggle,
  useEditorProperties,
} from "../editor/EditorProperties.tsx";
import { uploadEditorImage } from "../../services/adminAssetUpload.ts";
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
import { Button } from "@docfabric/ui/components/button";
import { Input } from "@docfabric/ui/components/input";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import { Textarea } from "@docfabric/ui/components/textarea";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { errorStatus } from "../common/listStates.ts";
import {
  tiptapToKdoc,
  kdocToTiptap,
  type TiptapDocument,
} from "@docfabric/kdoc-tiptap";
import {
  createAttachmentDisplayRef,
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
import {
  HttpDocumentService,
  defaultDocumentService,
} from "../../services/documentService.ts";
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
import { FaqStateChip } from "./FaqManagementView.tsx";
import { sortCategoriesForDisplay } from "./faqList.ts";
import {
  FixtureProjectAdminService,
  HttpProjectAdminService,
  type CoreProjectVersion,
} from "../../services/projectAdminService.ts";
import "@docfabric/kdoc-editor/styles.css";

const AUDIENCES = [
  "Customer",
  "Partner",
  "Internal",
  "Public",
  "Private",
] as const;

/** FAQ 答案插入项：由 FAQ_ANSWER_RESTRICTION 推导，不放宽允许块集合。 */
const FAQ_INSERT_KINDS = [
  ["paragraph", "正文文本"],
  ["bulletList", "无序列表"],
  ["orderedList", "有序列表"],
  ["blockquote", "引用"],
  ["callout", "提示 Callout"],
  ["codeBlock", "代码块"],
  ["image", "图片引用 (Asset)"],
  ["image-upload", "上传图片…"],
] as const;

type ParsedFaqAnswer =
  { ok: true; value: TiptapDocument } | { ok: false; message: string };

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
  faqService?: FaqService;
  demo?: boolean;
  onBack: () => void;
  onOpenDocument?: (documentId: string) => void;
}

/**
 * P5-T003 FAQ 编辑器（对应选定原型 40155919caa34f0285b7c49a3212501d + 冻结修正）：
 * 问题为纯文本字段；答案只用受限块集合（同一扩展工厂 + 白名单）；右侧
 * FAQ 属性面板承载编校/组织/适用范围/语言变体/站点使用（未接入）。
 * 保存走 saveFaqWorkingCopy（If-Match + expectedApprovedRevision），普通保存
 * 零 Revision；提交审核冻结精确修订；批准/退回绑定 reviewRevision；归档终态。
 * 无内部 ID、无“Reviewed”、无“已索引/站点使用=已发布”（冻结修正）。
 */
export const FaqEditorView: React.FC<FaqEditorViewProps> = ({
  projectId,
  faqId,
  initialLocale = "zh-CN",
  faqService,
  demo = false,
  onBack,
  onOpenDocument,
}) => {
  const demoMode = demo;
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

  const adminService = useMemo(
    () =>
      demoMode
        ? new FixtureProjectAdminService()
        : new HttpProjectAdminService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const [locale, setLocale] = useState(initialLocale);
  const [faq, setFaq] = useState<CoreFaq | null>(null);
  const [draft, setDraft] = useState<CoreFaqWorkingCopy | null>(null);
  const [draftEtag, setDraftEtag] = useState("");
  const [editorial, setEditorial] = useState<Tagged<CoreFaqEditorial> | null>(
    null,
  );
  const [revisions, setRevisions] = useState<CoreFaqRevision[]>([]);
  const [assignments, setAssignments] =
    useState<Tagged<CoreFaqCategoryAssignments> | null>(null);
  const [allCategories, setAllCategories] = useState<
    Awaited<ReturnType<FaqService["listFaqCategories"]>>
  >([]);
  const [versions, setVersions] = useState<CoreProjectVersion[]>([]);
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
  const properties = useEditorProperties();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [addLocaleOpen, setAddLocaleOpen] = useState(false);
  const [addLocaleTarget, setAddLocaleTarget] = useState<string | null>(null);
  const [assetPickerRequest, setAssetPickerRequest] =
    useState<KdocAssetRequest | null>(null);
  const [documentPickerOpen, setDocumentPickerOpen] = useState(false);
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
  const [applicableVersions, setApplicableVersions] = useState<string[]>([]);
  const saveTimer = useRef<number | null>(null);
  const answerRef = useRef<FaqAnswer | null>(null);
  answerRef.current = answer;
  const questionRef = useRef("");
  questionRef.current = question;
  const savedSignatureRef = useRef("");
  const [reloadToken, setReloadToken] = useState(0);

  const writable = editorial?.value.editorialState !== "archived" && !busy;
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
        versionRes,
        categoryRes,
      ] = await Promise.all([
        service.getFaqWorkingCopy(faqId, locale),
        service.getFaqEditorial(faqId, locale),
        service.listFaqRevisions(faqId, locale),
        service.getFaqCategoryAssignments(faqId),
        adminService.listVersions(projectId),
        service.listFaqCategories(projectId),
      ]);
      setFaq(faqTagged.value);
      setDraft(draftTagged.value);
      setDraftEtag(draftTagged.etag);
      setEditorial(editorialTagged);
      setRevisions(revs);
      setAssignments(assignmentTagged);
      setAllCategories(categoryRes);
      setVersions(versionRes.items);
      setQuestion(draftTagged.value.question);
      setAudience(draftTagged.value.audience);
      setApplicableVersions([...draftTagged.value.applicableProductVersionIds]);
      setAnswer(structuredClone(draftTagged.value.answer));
      setDirty(false);
      setSaveState("saved");
      setConflict(null);
      setConflictOpen(false);
      savedSignatureRef.current = JSON.stringify([
        draftTagged.value.question,
        draftTagged.value.audience,
        draftTagged.value.applicableProductVersionIds,
        draftTagged.value.answer,
      ]);
      setReloadToken((t) => t + 1);
      previewHost.current = createPreviewHost({
        locale,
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
          ? `该语言 (${locale}) 尚无工作副本；请从「语言与变体」添加该语言实体。`
          : status === 404
            ? "FAQ 不存在或不可见（同形 404，不区分无权与缺失）。"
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
          applicableProductVersionIds: applicableVersions,
          answer: structuredClone(answerRef.current),
        },
        draftEtag,
      );
      setDraft(saved.value);
      setDraftEtag(saved.etag);
      savedSignatureRef.current = JSON.stringify([
        saved.value.question,
        saved.value.audience,
        saved.value.applicableProductVersionIds,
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
  }, [
    applicableVersions,
    audience,
    draft,
    draftEtag,
    faqId,
    locale,
    refreshDerived,
    service,
  ]);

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
  }, [
    dirty,
    answer,
    question,
    audience,
    applicableVersions,
    save,
    saveState,
    busy,
  ]);

  const handleAnswerChange = useCallback(
    (next: FaqAnswer | null, invalid: string) => {
      setInvalidContent(invalid);
      if (!next) return;
      setAnswer(next);
      if (
        JSON.stringify([
          questionRef.current,
          audience,
          applicableVersions,
          next,
        ]) !== savedSignatureRef.current
      )
        setDirty(true);
    },
    [applicableVersions, audience],
  );

  const updateQuestion = (value: string) => {
    setQuestion(value);
    if (
      JSON.stringify([
        value,
        audience,
        applicableVersions,
        answerRef.current,
      ]) !== savedSignatureRef.current
    )
      setDirty(true);
  };

  const updateAudience = (value: string) => {
    setAudience(value);
    if (
      JSON.stringify([
        questionRef.current,
        value,
        applicableVersions,
        answerRef.current,
      ]) !== savedSignatureRef.current
    )
      setDirty(true);
  };

  const toggleVersion = (versionId: string) => {
    setApplicableVersions((prev) => {
      const next = prev.includes(versionId)
        ? prev.filter((v) => v !== versionId)
        : [...prev, versionId];
      if (
        JSON.stringify([
          questionRef.current,
          audience,
          next,
          answerRef.current,
        ]) !== savedSignatureRef.current
      )
        setDirty(true);
      return next;
    });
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
        `已冻结为不可变修订 #${revision.revision} 并提交审核（审核目标 #${revision.revision}）；批准/退回在属性面板或修订历史显式操作。`,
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
      `修订 #${editorial.value.reviewRevision} 已批准；批准不发布、不进入读者索引。`,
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
      "已归档：该语言变体的全部写路径已冻结（终态，不可恢复）。",
    );
  };

  const addLocale = async (
    newLocale: string,
    localeQuestion: string,
    firstParagraph: string,
  ) => {
    setBusy(true);
    try {
      await service.createFaqLocale(
        faqId,
        {
          locale: newLocale,
          question: localeQuestion.trim(),
          audience: audience as CoreFaqWorkingCopy["audience"],
          answer: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                type: "paragraph",
                id: newBlockId(),
                content: [{ type: "text", text: firstParagraph.trim() }],
              },
            ],
          },
          applicableProductVersionIds: applicableVersions,
        },
        idempotencyKey("faqlocale"),
      );
      setAddLocaleOpen(false);
      setNotice(`已添加语言实体 ${newLocale}（独立 WorkingCopy 与编校状态）。`);
      await reload();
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
          ? "分类保存失败 (422)：只能关联同 Project 的活动分类。"
          : status === 412
            ? "分类已变化 (412)，请刷新后重试。"
            : e instanceof Error
              ? e.message
              : "分类保存失败",
      );
    }
  };

  // 修订历史数据
  const reviewRevision = editorial?.value.reviewRevision ?? null;
  const approvedRevision = editorial?.value.approvedRevision ?? null;
  const currentVariant = faq ? faqVariantOf(faq, locale) : null;
  const missingLocales = ["zh-CN", "en-US"].filter(
    (l) => faq && !faq.locales.includes(l),
  );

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
      <div className="flex-1 flex flex-col bg-white">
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

  return (
    <div className="editor-workspace console-palette flex min-w-0 flex-1 flex-col overflow-hidden bg-white">
      {/* Editor Action Bar */}
      <div className="editor-actionbar">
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
          className="editor-action"
        >
          <ConsoleIcon name="arrow_back" size={16} />
          返回 FAQ 列表
        </Button>
        <span className="editor-toolbar-title">{draft.question}</span>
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
        <FaqStateChip
          state={editorial?.value.editorialState ?? "draft"}
          revision={approvedRevision}
          reviewRevision={reviewRevision}
        />
        <Select
          value={locale}
          onValueChange={(value) => {
            if (value === locale) return;
            if (dirty) {
              setPendingNavConfirm({ type: "locale", locale: value });
              return;
            }
            setLocale(value);
          }}
        >
          <SelectTrigger
            aria-label="编辑语言"
            size="sm"
            className="editor-action-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(faq?.locales ?? [locale]).map((l) => (
              <SelectItem key={l} value={l}>
                {l}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex-1" />
        <Button
          variant="ghost"
          size="xs"
          type="button"
          aria-pressed={previewMode}
          onClick={() => setPreviewMode(!previewMode)}
          className="editor-action"
        >
          <ConsoleIcon name="visibility" size={15} />
          预览
        </Button>
        <Button
          type="button"
          disabled={!writable}
          onClick={() => setSubmitOpen(true)}
          title="把已保存草稿冻结为不可变修订并提交审核"
          className="editor-primary"
        >
          <ConsoleIcon name="send" size={15} />
          提交审核
        </Button>
        <Button
          variant="ghost"
          size="xs"
          type="button"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen(!historyOpen)}
          className="editor-action"
        >
          <ConsoleIcon name="history" size={15} />
          修订历史
        </Button>
        <Button
          variant="ghost"
          size="xs"
          type="button"
          disabled={editorial?.value.editorialState === "archived"}
          onClick={() => setArchiveOpen(true)}
          title={
            editorial?.value.editorialState === "archived"
              ? "已归档：写路径已冻结"
              : "归档此语言变体（终态）"
          }
          className="editor-action"
          aria-label="归档此 FAQ 语言变体"
        >
          <ConsoleIcon name="archive" size={15} />
        </Button>
        <EditorPropertiesToggle panel={properties} />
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
          <div className="editor-page mx-auto max-w-3xl py-6">
            {/* 问题：纯文本轻字段（冻结设计） */}
            <div className="mb-5">
              <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                问题（QUESTION · 纯文本）
              </div>
              <Input
                type="text"
                aria-label="FAQ 问题"
                value={question}
                maxLength={200}
                disabled={!writable || previewMode}
                onChange={(e) => updateQuestion(e.target.value)}
                className="h-auto w-full border-0 border-b border-border bg-transparent px-0 text-lg font-semibold shadow-none focus:border-primary"
                placeholder="建议使用简洁明了的疑问句式"
              />
            </div>

            {/* 答案：共享 KdocEditor 外壳（受限块集合，编辑/预览同一内容） */}
            <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
              答案（ANSWER · 受限块集合）
            </div>
            <p className="text-[10px] text-slate-400 mb-2">
              可用块：段落、项目符号/编号列表、引用、提示块（callout）、相关文档、图片、代码块；不提供标题/表格/Tabs/API
              引用/步骤。
            </p>
            <div className="mb-2 flex items-center gap-2">
              <Button
                variant="ghost"
                size="xs"
                type="button"
                disabled={!writable || previewMode}
                onClick={() => setDocumentPickerOpen(true)}
                className="h-7 px-2 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-600 disabled:opacity-40"
              >
                + 相关文档
              </Button>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                disabled={approvedRevision === null || answer === null}
                onClick={() => setCompareOpen(true)}
                className="h-7 px-2 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-600 disabled:opacity-40"
              >
                与已批准修订对比
              </Button>
            </div>
            {parsedAnswer.ok ? (
              <div
                className={
                  previewMode
                    ? "border border-slate-200 rounded-lg p-4 bg-slate-50/50"
                    : undefined
                }
              >
                {previewMode && (
                  <div className="text-[11px] font-semibold text-slate-500 mb-2">
                    预览：当前编辑内容（未保存草稿也以同一渲染层呈现）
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
                  ariaLabel="FAQ 答案"
                  locale={locale}
                  resetKey={reloadToken}
                  imageDisplay={imageDisplay}
                  attachmentDisplay={attachmentDisplay}
                  previewHost={previewHost}
                  uploadImage={(file) =>
                    uploadEditorImage(assetService, projectId, file)
                  }
                  onRequestAsset={(request) => setAssetPickerRequest(request)}
                  onRequestDocumentRef={() => setDocumentPickerOpen(true)}
                />
              </div>
            ) : (
              <div
                role="alert"
                className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md p-2"
              >
                {parsedAnswer.message}
              </div>
            )}
            <div className="mt-3 text-[10px] text-slate-400">
              保存仅更新当前语言工作副本，不生成修订；「提交审核」冻结精确不可变修订；审核中的后续保存不移动审核目标。
            </div>
          </div>
        </div>

        {/* FAQ Properties Panel */}
        <EditorProperties panel={properties} title="FAQ 属性">
          {/* 编校 */}
          <section>
            <h3 className="editor-properties-label mb-2">
              编校状态（{locale}）
            </h3>
            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">当前生命周期</dt>
                <dd>
                  <FaqStateChip
                    state={editorial?.value.editorialState ?? "draft"}
                    revision={approvedRevision}
                    reviewRevision={reviewRevision}
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">工作副本基准</dt>
                <dd className="text-slate-800 font-medium">
                  {approvedRevision !== null
                    ? `修订 #${approvedRevision}`
                    : "无（尚未批准）"}
                </dd>
              </div>
              {reviewRevision !== null && (
                <div className="flex items-center justify-between">
                  <dt className="text-slate-500">审核目标（精确修订）</dt>
                  <dd className="text-sky-700 font-medium">
                    #{reviewRevision}
                  </dd>
                </div>
              )}
            </dl>
            <div className="flex gap-1.5 mt-2">
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="flex-1 h-7 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium"
              >
                查看历史
              </Button>
              {reviewRevision !== null && (
                <>
                  <Button
                    variant="ghost"
                    size="xs"
                    type="button"
                    disabled={busy}
                    onClick={approveReview}
                    className="flex-1 h-7 rounded bg-brand-600 hover:bg-brand-700 text-white text-[11px] font-semibold disabled:opacity-40"
                  >
                    批准 #{reviewRevision}
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    type="button"
                    disabled={busy}
                    onClick={() => setReturnOpen(true)}
                    className="flex-1 h-7 rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-medium disabled:opacity-40"
                  >
                    退回
                  </Button>
                </>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-2">
              批准不发布、不显示“已发布/已索引”；发布与站点消费由后续阶段显式执行。
            </p>
          </section>

          {/* 组织：分类 0..N */}
          <section>
            <h3 className="editor-properties-label mb-2">
              FAQ 分类（0..N，普通关联）
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {(assignments?.value.categories ?? []).map((c) => (
                <span
                  key={c.categoryId}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] text-slate-700"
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
                      className="text-slate-400 hover:text-rose-600"
                    >
                      ×
                    </Button>
                  )}
                </span>
              ))}
              {(assignments?.value.categories ?? []).length === 0 && (
                <span className="text-[11px] text-slate-400">未分类</span>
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
            <p className="text-[11px] text-slate-400 mt-1.5">
              分类仅用于组织与筛选；分类归档会解除其全部 FAQ 关联。
            </p>
          </section>

          {/* 适用范围 */}
          <section>
            <h3 className="editor-properties-label mb-2">适用范围与受众</h3>
            <label className="block text-[11px] text-slate-500 mb-1">
              目标受众（Audience）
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
                    {a}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="mt-2">
              <span className="block text-[11px] text-slate-500 mb-1">
                适用产品版本（空 = 不选，不是 latest）
              </span>
              <div className="space-y-1">
                {versions.map((v) => (
                  <label
                    key={v.versionId}
                    className="flex items-center gap-2 text-[11px] text-slate-700"
                  >
                    <input
                      type="checkbox"
                      disabled={!writable || previewMode}
                      checked={applicableVersions.includes(v.versionId)}
                      onChange={() => toggleVersion(v.versionId)}
                    />
                    {v.name}（{v.key}）
                  </label>
                ))}
                {versions.length === 0 && (
                  <span className="text-[11px] text-slate-400">
                    项目尚未定义产品版本
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* 语言与变体 */}
          <section>
            <h3 className="editor-properties-label mb-2">
              语言与变体（同一 identity）
            </h3>
            <ul className="space-y-1">
              {(faq?.variants ?? []).map((v) => (
                <li
                  key={v.locale}
                  className={`flex items-center justify-between rounded-md border px-2 py-1.5 text-[11px] ${
                    v.locale === locale
                      ? "border-brand-300 bg-brand-50/60"
                      : "border-slate-200 bg-white"
                  }`}
                >
                  <span className="text-slate-700">
                    {v.locale}
                    {v.locale === locale && (
                      <span className="ml-1 text-[11px] text-brand-700 font-medium">
                        当前编辑
                      </span>
                    )}
                  </span>
                  <FaqStateChip
                    state={v.editorialState}
                    revision={v.approvedRevision}
                  />
                </li>
              ))}
              {missingLocales.map((l) => (
                <li
                  key={l}
                  className="flex items-center justify-between rounded-md border border-dashed border-slate-200 px-2 py-1.5 text-[11px]"
                >
                  <span className="text-slate-400">{l}（缺失）</span>
                  {writable && (
                    <Button
                      variant="ghost"
                      size="xs"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setAddLocaleTarget(l);
                        setAddLocaleOpen(true);
                      }}
                      className="text-brand-700 hover:underline"
                    >
                      + 添加实体
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-slate-400 mt-1.5">
              多语言是同一 FAQ identity 的内容变体；分类是 identity
              级共享，不分语言。
            </p>
          </section>

          {/* 站点使用（P5-T004 前显式未接入） */}
          <section>
            <h3 className="editor-properties-label mb-2">站点使用</h3>
            <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-500 flex items-center gap-2">
              <ConsoleIcon
                name="link_off"
                size={15}
                className="text-muted-foreground"
              />
              未接入（FAQ 发布与站点消费将在后续阶段开放）
            </div>
          </section>

          {/* 关联文档解析状态 */}
          <section>
            <h3 className="editor-properties-label mb-2">
              关联文档（{relatedDocs.items.length}）
            </h3>
            {relatedDocs.loading ? (
              <div className="text-[11px] text-slate-400">解析中…</div>
            ) : relatedDocs.items.length === 0 ? (
              <div className="text-[11px] text-slate-400">
                答案中没有 documentRef 引用；使用答案上方「+ 相关文档」插入。
              </div>
            ) : (
              <ul className="space-y-1.5">
                {relatedDocs.items.map((item) => (
                  <li
                    key={`${item.referenceId}-${item.documentId}`}
                    className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-700 truncate">
                        {item.state === "available" || item.state === "archived"
                          ? (item.title ?? item.documentId)
                          : "不可见引用"}
                      </span>
                      <span
                        className={`text-[11px] px-1 py-0.5 rounded flex-shrink-0 border ${
                          item.state === "available"
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : item.state === "archived"
                              ? "bg-slate-100 text-slate-600 border-slate-200"
                              : "bg-rose-50 text-rose-700 border-rose-200"
                        }`}
                      >
                        {item.state}
                      </span>
                    </div>
                    {(item.state === "available" ||
                      item.state === "archived") &&
                      item.summary && (
                        <div className="text-[11px] text-slate-400 mt-0.5 line-clamp-2">
                          {item.summary}
                        </div>
                      )}
                    {(item.state === "unavailable" ||
                      item.state === "missing") && (
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        无标题/摘要（同掩码 404 口径，不显示目标信息）
                      </div>
                    )}
                    {item.state === "available" && (
                      <Button
                        variant="ghost"
                        size="xs"
                        type="button"
                        className="text-[11px] text-brand-700 hover:underline mt-1"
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
              onClose={() => setCompareOpen(false)}
              panelClassName="console-palette w-[min(960px,94vw)] max-h-[85vh] bg-card text-card-foreground rounded-xl shadow-2xl border border-border flex flex-col overflow-hidden"
            >
              <div className="px-5 py-3.5 border-b border-border flex items-center justify-between flex-shrink-0">
                <h3 className="font-semibold text-foreground text-sm">
                  当前草稿 vs 已批准修订（{locale}）
                </h3>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  onClick={() => setCompareOpen(false)}
                  aria-label="关闭内容对比"
                >
                  <ConsoleIcon name="close" size={16} />
                </Button>
              </div>
              <div className="p-4 overflow-y-auto text-xs space-y-3 min-h-0 flex-1">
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
                    emptyCopy="当前草稿与已批准修订内容相同。"
                  />
                )}
              </div>
            </ModalDialog>
          );
        })()}

      {/* 修订历史（只读全文 + 历史修订差异切换） */}
      {historyOpen && (
        <ModalDialog
          label="修订历史"
          onClose={() => {
            setHistoryOpen(false);
            setHistoryDiffRev(null);
          }}
          panelClassName="console-palette w-[min(760px,94vw)] max-h-[85vh] bg-card text-card-foreground rounded-xl shadow-2xl border border-border flex flex-col overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-border flex items-center justify-between flex-shrink-0">
            <h3 className="font-semibold text-foreground text-sm">
              修订历史（{locale}）
            </h3>
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              onClick={() => {
                setHistoryOpen(false);
                setHistoryDiffRev(null);
              }}
              aria-label="关闭修订历史"
            >
              <ConsoleIcon name="close" size={16} />
            </Button>
          </div>
          <div className="overflow-y-auto p-4 space-y-3 min-h-0 flex-1">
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
                            审核中（精确目标）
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
                      <div className="border border-border rounded-md p-2 bg-muted/20 max-h-40 overflow-y-auto">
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
                      冻结自工作副本版本 {rev.sourceWorkingCopyVersion}
                      ；修订一经创建不可修改。
                    </div>
                  </div>
                );
              })
            )}
          </div>
          <div className="px-5 py-3 border-t border-border text-[10px] text-muted-foreground flex-shrink-0">
            批准/退回只针对当前审核目标（精确修订）；历史修订与既有发布制品不被追写。
          </div>
        </ModalDialog>
      )}

      {/* 提交审核确认 */}
      {submitOpen && (
        <ModalDialog label="提交审核确认" onClose={() => setSubmitOpen(false)}>
          <div className="px-5 py-3.5 border-b border-slate-100">
            <h3 className="font-semibold text-slate-800 text-sm">
              提交审核：冻结不可变修订
            </h3>
          </div>
          <div className="p-5 text-xs text-slate-600 space-y-3">
            <p>
              将把 {locale}
              的当前已保存工作副本冻结为不可变修订（编号
              max+1）并进入审核；冻结不等于批准。
            </p>
            <p className="text-[11px] text-slate-400">
              审核中的后续保存仍更新工作副本，但不会移动审核目标；批准需对审核目标显式操作。
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => setSubmitOpen(false)}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                取消
              </Button>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => void submitForReview()}
                disabled={busy}
                className="h-8 px-3.5 rounded-md bg-brand-600 hover:bg-brand-700 text-white font-semibold disabled:opacity-40"
              >
                冻结并提交
              </Button>
            </div>
          </div>
        </ModalDialog>
      )}

      {/* 退回（需理由） */}
      {returnOpen && (
        <ModalDialog label="退回审核" onClose={() => setReturnOpen(false)}>
          <div className="px-5 py-3.5 border-b border-slate-100">
            <h3 className="font-semibold text-slate-800 text-sm">
              退回审核目标 #{reviewRevision}
            </h3>
          </div>
          <div className="p-5 text-xs text-slate-600 space-y-3">
            <p>退回把该语言变体置回草稿；审核目标清空，必须填写理由。</p>
            <Textarea
              aria-label="退回理由"
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              rows={3}
              placeholder="说明退回原因（1..4000 字）"
            />
            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => setReturnOpen(false)}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                取消
              </Button>
              <Button
                variant="ghost"
                size="xs"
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
                className="h-8 px-3.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-semibold disabled:opacity-40"
              >
                确认退回
              </Button>
            </div>
          </div>
        </ModalDialog>
      )}

      {/* 归档确认 */}
      {archiveOpen && (
        <ModalDialog label="归档确认" onClose={() => setArchiveOpen(false)}>
          <div className="px-5 py-3.5 border-b border-slate-100">
            <h3 className="font-semibold text-slate-800 text-sm">
              归档此语言变体（{locale}，单向操作）
            </h3>
          </div>
          <div className="p-5 text-xs text-slate-600 space-y-3">
            <p>
              归档后 {locale}
              变体的草稿保存、修订冻结与批准全部冻结；FAQ identity
              的其他语言变体不受影响。归档不可撤销。
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => setArchiveOpen(false)}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                取消
              </Button>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                disabled={busy}
                onClick={() => void archiveFaq()}
                className="h-8 px-3.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-semibold disabled:opacity-40"
              >
                确认归档
              </Button>
            </div>
          </div>
        </ModalDialog>
      )}

      {/* 添加语言实体 */}
      {addLocaleOpen && (
        <AddLocaleDialog
          targetLocale={addLocaleTarget || missingLocales[0] || "en-US"}
          defaultAudience={audience}
          busy={busy}
          onConfirm={(newLocale, q, p) => void addLocale(newLocale, q, p)}
          onClose={() => setAddLocaleOpen(false)}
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
              onClose={() => setConflictOpen(false)}
              panelClassName="console-palette w-[min(960px,94vw)] max-h-[85vh] bg-card text-card-foreground rounded-xl shadow-2xl border border-border flex flex-col overflow-hidden"
            >
              <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-2 flex-shrink-0">
                <div className="min-w-0">
                  <h3 className="font-semibold text-foreground text-sm">
                    FAQ 已被其他会话修改（{conflict.locale}）
                  </h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    仅比较同一 FAQ、同一语言、同一批准基准的本地输入与服务器最新
                    WorkingCopy；您的本地输入已保留。
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  onClick={() => setConflictOpen(false)}
                  aria-label="关闭冲突面板"
                >
                  <ConsoleIcon name="close" size={16} />
                </Button>
              </div>
              <div className="p-4 space-y-3 overflow-y-auto overflow-x-hidden text-xs min-h-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    tone="accent"
                    className="comparison-basis whitespace-normal text-left"
                  >
                    同一 FAQ · 语言 {conflict.locale} · 本地批准基准：
                    {conflict.expectedApprovedRevision ?? "无"} ·
                    服务器批准基准：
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
                      ● 服务器最新工作副本（ETag{" "}
                      {conflict.latestETag.slice(0, 18)}…）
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
                    重新加载服务器草稿会丢弃本地未保存修改，需再次确认；保存工作副本不会生成修订。
                  </AlertDescription>
                </Alert>

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <Button
                    variant="outline"
                    size="xs"
                    type="button"
                    onClick={() => setDiscardConfirmMode("copy-and-reload")}
                    title="复制本地问题文本，并在确认后放弃本地修改载入服务器最新版本"
                  >
                    复制本地并重新载入
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    type="button"
                    className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
                    onClick={() => setDiscardConfirmMode("reload")}
                    title="确认后放弃本地输入，载入服务器最新工作副本"
                  >
                    重新载入（服务器为准）
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    type="button"
                    onClick={() => setConflictOpen(false)}
                  >
                    返回编辑器（保留本地内容）
                  </Button>
                  {sameBasis && (
                    <Button
                      variant="default"
                      size="xs"
                      type="button"
                      disabled={busy}
                      onClick={() => setOverwriteConfirmOpen(true)}
                      title="确认后以服务器最新 ETag 重新提交本地内容（覆盖服务器草稿）"
                    >
                      保留本地（覆盖服务器草稿）
                    </Button>
                  )}
                </div>
              </div>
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

      {/* 相关文档选择（同 Project 文档）；插入锚点由引擎 handle 保留 */}
      {inlineLinks.picker}
      {documentPickerOpen && (
        <RelatedDocumentPicker
          projectId={projectId}
          demo={demoMode}
          onPick={(documentId) => {
            setDocumentPickerOpen(false);
            kdocRef.current?.insertDocumentRef(documentId);
          }}
          onClose={() => setDocumentPickerOpen(false)}
        />
      )}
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
        description="已核对差异，确认以服务器最新 ETag 提交本地 FAQ 内容？保存工作副本不会生成修订（Revision）。"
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
                  applicableProductVersionIds: applicableVersions,
                  answer: structuredClone(answerRef.current!),
                },
                conflict.latestETag,
              );
              setDraft(saved.value);
              setDraftEtag(saved.etag);
              savedSignatureRef.current = JSON.stringify([
                saved.value.question,
                saved.value.audience,
                saved.value.applicableProductVersionIds,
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

/** 添加语言实体（createFaqLocale）：独立 WorkingCopy，不复制其他语言内容。 */
const AddLocaleDialog: React.FC<{
  targetLocale: string;
  defaultAudience: string;
  busy: boolean;
  onConfirm: (locale: string, question: string, firstParagraph: string) => void;
  onClose: () => void;
}> = ({ targetLocale, defaultAudience, busy, onConfirm, onClose }) => {
  const [locale, setLocale] = useState(targetLocale);
  const [question, setQuestion] = useState("");
  const [firstParagraph, setFirstParagraph] = useState("");
  const valid = question.trim().length > 0 && firstParagraph.trim().length > 0;
  return (
    <ModalDialog label="添加语言实体" onClose={onClose}>
      <div className="px-5 py-3.5 border-b border-slate-100">
        <h3 className="font-semibold text-slate-800 text-sm">
          添加语言实体（{targetLocale}）
        </h3>
      </div>
      <div className="p-5 text-xs text-slate-600 space-y-3">
        <p className="text-[11px] text-slate-400">
          多语言是同一 FAQ identity 的内容变体：新语言获得独立 WorkingCopy
          与编校状态，内容不自动复制。
        </p>
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-500">语言</span>
          <Select value={locale} onValueChange={setLocale}>
            <SelectTrigger
              aria-label="新语言"
              size="sm"
              className="w-full bg-surface"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="zh-CN">简体中文 (zh-CN)</SelectItem>
              <SelectItem value="en-US">English (en-US)</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-500">
            问题（必填）
          </span>
          <Input
            type="text"
            aria-label="新语言问题"
            value={question}
            maxLength={200}
            onChange={(e) => setQuestion(e.target.value)}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-500">
            答案首段（必填）
          </span>
          <Textarea
            aria-label="新语言答案首段"
            value={firstParagraph}
            onChange={(e) => setFirstParagraph(e.target.value)}
            rows={3}
          />
        </label>
        <p className="text-[10px] text-slate-400">
          受众沿用当前值（{defaultAudience}）；可在保存后按语言分别调整。
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <Button
            variant="ghost"
            size="xs"
            type="button"
            onClick={onClose}
            className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
          >
            取消
          </Button>
          <Button
            variant="ghost"
            size="xs"
            type="button"
            disabled={!valid || busy}
            onClick={() => onConfirm(locale, question, firstParagraph)}
            className="h-8 px-3.5 rounded-md bg-brand-600 hover:bg-brand-700 text-white font-semibold disabled:opacity-40"
          >
            添加实体
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
};

/**
 * 相关文档选择：同 Project、当前主体可读的 Document（listProjectDocuments，
 * P2-T015 语义）。documentRef 不复制内容、不改目标文档所属 Space。
 */
const RelatedDocumentPicker: React.FC<{
  projectId: string;
  demo: boolean;
  onPick: (documentId: string) => void;
  onClose: () => void;
}> = ({ projectId, demo, onPick, onClose }) => {
  const [items, setItems] = useState<{ id: string; title: string }[] | null>(
    null,
  );
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        // demo 模式走离线文档种子；真实模式与文档列表页同款 HttpDocumentService。
        const service = demo
          ? defaultDocumentService
          : new HttpDocumentService(DEFAULT_API_BASE_URL, NO_HEADERS);
        const res = await service.listDocuments(projectId, {});
        if (!active) return;
        setItems(res.documents.map((d) => ({ id: d.id, title: d.title })));
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : "加载文档失败");
      }
    })();
    return () => {
      active = false;
    };
  }, [projectId, demo]);
  const filtered = (items ?? []).filter((d) =>
    d.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <ModalDialog
      label="选择相关文档"
      onClose={onClose}
      panelClassName="w-full max-w-md max-h-[70vh] bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col"
    >
      <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
        <h3 className="font-semibold text-slate-800 text-sm">插入相关文档</h3>
        <Button
          variant="ghost"
          size="xs"
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-slate-600"
          aria-label="关闭文档选择"
        >
          <ConsoleIcon name="close" size={18} />
        </Button>
      </div>
      <div className="p-3 border-b border-slate-100">
        <Input
          type="text"
          aria-label="搜索文档"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索同 Project 文档标题"
        />
      </div>
      <div className="overflow-y-auto p-3 space-y-1">
        {error && (
          <div
            role="alert"
            className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2"
          >
            {error}
          </div>
        )}
        {items === null && !error && (
          <div className="text-xs text-slate-400 text-center py-6">
            正在加载文档…
          </div>
        )}
        {items !== null && filtered.length === 0 && (
          <div className="text-xs text-slate-400 italic text-center py-6">
            当前 Project 无可选文档
          </div>
        )}
        {filtered.map((d) => (
          <Button
            variant="ghost"
            size="xs"
            key={d.id}
            type="button"
            onClick={() => onPick(d.id)}
            className="w-full text-left px-3 py-2 rounded-md border border-slate-200 hover:border-brand-300 hover:bg-brand-50/40 text-xs"
          >
            <span className="font-medium text-slate-800">
              {d.title || d.id}
            </span>
          </Button>
        ))}
      </div>
      <div className="px-5 py-2.5 border-t border-slate-100 text-[10px] text-slate-400">
        相关文档引用固定同 Project；unavailable/missing 状态不显示标题与摘要。
      </div>
    </ModalDialog>
  );
};
