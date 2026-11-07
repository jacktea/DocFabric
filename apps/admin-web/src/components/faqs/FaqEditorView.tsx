import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { CoreConnectDialog } from "../common/CoreConnectDialog.tsx";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import { errorStatus } from "../common/listStates.ts";
import {
  tiptapToKdoc,
  kdocToTiptap,
  type TiptapDocument,
} from "@docfabric/kdoc-tiptap";
import {
  createAttachmentDisplayRef,
  createImageDisplayRef,
  fileToCreateAssetInput,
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
  | { ok: true; value: TiptapDocument }
  | { ok: false; message: string };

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
  faqService,
  demo = false,
  onBack,
  onOpenDocument,
}) => {
  const { connection, connect } = useCoreConnection();
  const demoMode = demo && connection === null;
  const baseService = useMemo(
    () =>
      faqService ??
      (demoMode
        ? new FixtureFaqService()
        : new HttpFaqService(coreBaseUrl(connection), coreHeaders(connection))),
    [faqService, demoMode, connection],
  );
  const [service, setService] = useState<FaqService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  // 显示期上下文（documentRef 标题 / image NodeView）：与 DocumentEditor 同款稳定 ref。
  const editorService = useMemo<EditorService>(
    () =>
      new HttpEditorService(coreBaseUrl(connection), connection?.token ?? ""),
    [connection],
  );
  const assetService = useMemo<AssetService>(
    () =>
      demoMode
        ? new FixtureAssetService()
        : new HttpAssetService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          ),
    [demoMode, connection],
  );
  const snippetService = useMemo(
    () =>
      demoMode
        ? new FixtureSnippetService()
        : new HttpSnippetService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          ),
    [demoMode, connection],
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
        : new HttpProjectAdminService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          ),
    [demoMode, connection],
  );

  const [connectOpen, setConnectOpen] = useState(false);
  const [locale, setLocale] = useState("zh-CN");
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
      await refreshDerived(locale);
      return saved.value;
    } catch (e) {
      const conflictContext = faqConflictOf(e);
      if (conflictContext) {
        setConflict(conflictContext);
        setSaveState("conflict");
        return null;
      }
      setSaveState("error");
      const status = (e as { status?: number }).status;
      setNotice(
        status === 422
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
    return <ViewSkeleton variant="compact" label="正在加载 FAQ 编辑器…" />;
  if (!draft)
    return (
      <div className="flex-1 flex flex-col bg-white">
        <ViewErrorState
          error={{
            message: error || "FAQ 不存在或不可见",
            err:
              loadErrorStatus !== undefined
                ? { status: loadErrorStatus }
                : undefined,
          }}
          title="无法打开 FAQ 编辑器"
          onRetry={() => void reload()}
          secondary={{
            label:
              loadErrorStatus === 401 || loadErrorStatus === 403
                ? "连接 Core API"
                : "← 返回 FAQ 列表",
            onClick: () => {
              if (loadErrorStatus === 401 || loadErrorStatus === 403) {
                setConnectOpen(true);
              } else {
                onBack();
              }
            },
          }}
        />
        {connectOpen && (
          <CoreConnectDialog
            onClose={() => setConnectOpen(false)}
            onConnect={(next) => {
              connect(next);
              setConnectOpen(false);
            }}
            note="FAQ 编辑器按当前 FAQ 与 Locale 读取工作副本；保存不生成修订。连接在整个管理端会话共享。"
          />
        )}
      </div>
    );

  const parsedAnswer = parseFaqAnswer(draft.answer);

  return (
    <div className="flex flex-col flex-1 h-full overflow-hidden bg-white">
      {/* Editor Action Bar */}
      <div className="h-12 flex items-center gap-3 px-4 border-b border-slate-200 flex-shrink-0 overflow-x-auto">
        <button
          type="button"
          onClick={() => {
            if (
              dirty &&
              !window.confirm("存在未保存修改，离开将丢失本地输入，确定继续？")
            )
              return;
            onBack();
          }}
          className="text-xs text-slate-600 hover:text-indigo-700 hover:underline whitespace-nowrap flex items-center gap-1"
        >
          <span className="material-symbols-outlined text-[16px]">
            arrow_back
          </span>
          返回 FAQ 列表
        </button>
        <span className="text-sm font-semibold text-slate-800 truncate max-w-[280px]">
          {draft.question}
        </span>
        <span
          data-testid="faq-save-status"
          className="text-[11px] text-slate-500 flex items-center gap-1 whitespace-nowrap"
        >
          {saveState === "saving" ? (
            <>自动保存中…</>
          ) : saveState === "conflict" ? (
            <span className="text-rose-600">并发冲突；本地输入已保留</span>
          ) : saveState === "error" ? (
            <span className="text-rose-600">保存失败；本地输入已保留</span>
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
        <select
          aria-label="编辑语言"
          value={locale}
          onChange={(e) => {
            if (
              dirty &&
              !window.confirm("切换语言将离开当前未保存草稿，确定继续？")
            )
              return;
            setLocale(e.target.value);
          }}
          className="h-7 px-2 text-xs border border-slate-200 rounded-md bg-white outline-none"
        >
          {(faq?.locales ?? [locale]).map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
        <div className="flex-1" />
        <button
          type="button"
          aria-pressed={previewMode}
          onClick={() => setPreviewMode(!previewMode)}
          className="h-7 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium flex items-center gap-1"
        >
          <span className="material-symbols-outlined text-[15px]">
            visibility
          </span>
          预览
        </button>
        <button
          type="button"
          disabled={!writable}
          onClick={() => setSubmitOpen(true)}
          title="把已保存草稿冻结为不可变修订并提交审核"
          className="h-7 px-3 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
        >
          <span className="material-symbols-outlined text-[15px]">send</span>
          提交审核
        </button>
        <button
          type="button"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen(!historyOpen)}
          className="h-7 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium flex items-center gap-1"
        >
          <span className="material-symbols-outlined text-[15px]">history</span>
          修订历史
        </button>
        <button
          type="button"
          disabled={editorial?.value.editorialState === "archived"}
          onClick={() => setArchiveOpen(true)}
          title={
            editorial?.value.editorialState === "archived"
              ? "已归档：写路径已冻结"
              : "归档此语言变体（终态）"
          }
          className="h-7 px-2 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 disabled:opacity-40"
          aria-label="归档此 FAQ 语言变体"
        >
          <span className="material-symbols-outlined text-[15px]">archive</span>
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className="mx-4 mt-2 text-xs text-indigo-900 bg-indigo-50 border border-indigo-200 rounded-md px-3 py-2 flex items-start justify-between gap-3"
        >
          <span>{notice}</span>
          <button
            type="button"
            className="text-slate-400 hover:text-slate-600"
            onClick={() => setNotice("")}
            aria-label="关闭提示"
          >
            <span className="material-symbols-outlined text-[15px]">close</span>
          </button>
        </div>
      )}
      {invalidContent && (
        <div
          role="alert"
          className="mx-4 mt-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md px-3 py-2"
        >
          {invalidContent}
        </div>
      )}

      <div className="flex-1 flex overflow-hidden">
        {/* Editor canvas */}
        <div className="flex-1 overflow-y-auto min-w-0">
          {/* editor-page 提供块轨/菜单的定位舞台；左侧 64px 为块手柄槽，须与文档编辑器一致 */}
          <div
            className="editor-page max-w-3xl mx-auto py-6"
            style={{ paddingLeft: 64, paddingRight: 32 }}
          >
            {/* 问题：纯文本轻字段（冻结设计） */}
            <div className="mb-5">
              <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                问题（QUESTION · 纯文本）
              </div>
              <input
                type="text"
                aria-label="FAQ 问题"
                value={question}
                maxLength={200}
                disabled={!writable || previewMode}
                onChange={(e) => updateQuestion(e.target.value)}
                className="w-full text-lg font-semibold text-slate-900 bg-transparent border-b border-slate-200 focus:border-indigo-600 outline-none pb-1 disabled:opacity-60"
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
              <button
                type="button"
                disabled={!writable || previewMode}
                onClick={() => setDocumentPickerOpen(true)}
                className="h-7 px-2 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-600 disabled:opacity-40"
              >
                + 相关文档
              </button>
              <button
                type="button"
                disabled={approvedRevision === null || answer === null}
                onClick={() => setCompareOpen(true)}
                className="h-7 px-2 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-600 disabled:opacity-40"
              >
                与已批准修订对比
              </button>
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
                  restriction={FAQ_ANSWER_RESTRICTION}
                  insertKinds={FAQ_INSERT_KINDS}
                  ariaLabel="FAQ 答案"
                  locale={locale}
                  resetKey={reloadToken}
                  imageDisplay={imageDisplay}
                  attachmentDisplay={attachmentDisplay}
                  previewHost={previewHost}
                  uploadImage={async (file) => {
                    const input = await fileToCreateAssetInput(file);
                    const asset = await assetService.createAsset(
                      projectId,
                      input,
                    );
                    return {
                      assetId: asset.assetId,
                      assetVersion: asset.currentVersion || 1,
                    };
                  }}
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
        <aside
          className="w-[300px] flex-shrink-0 border-l border-slate-200 bg-slate-50/60 overflow-y-auto p-4 space-y-5"
          aria-label="FAQ 属性"
        >
          {/* 编校 */}
          <section>
            <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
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
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="flex-1 h-7 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium"
              >
                查看历史
              </button>
              {reviewRevision !== null && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={approveReview}
                    className="flex-1 h-7 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold disabled:opacity-40"
                  >
                    批准 #{reviewRevision}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setReturnOpen(true)}
                    className="flex-1 h-7 rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-medium disabled:opacity-40"
                  >
                    退回
                  </button>
                </>
              )}
            </div>
            <p className="text-[10px] text-slate-400 mt-2">
              批准不发布、不显示“已发布/已索引”；发布与站点消费由后续阶段显式执行。
            </p>
          </section>

          {/* 组织：分类 0..N */}
          <section>
            <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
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
                    <button
                      type="button"
                      aria-label={`移除分类 ${c.name}`}
                      disabled={busy}
                      onClick={() => void toggleCategory(c.categoryId)}
                      className="text-slate-400 hover:text-rose-600"
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
              {(assignments?.value.categories ?? []).length === 0 && (
                <span className="text-[11px] text-slate-400 italic">
                  未分类
                </span>
              )}
            </div>
            {writable && categoriesNotAssigned.length > 0 && (
              <select
                aria-label="添加分类"
                value=""
                disabled={busy}
                onChange={(e) => {
                  if (e.target.value) void toggleCategory(e.target.value);
                }}
                className="mt-2 w-full h-7 px-2 text-[11px] border border-slate-200 rounded-md bg-white outline-none"
              >
                <option value="">+ 添加分类…</option>
                {categoriesNotAssigned.map((c) => (
                  <option key={c.categoryId} value={c.categoryId}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            <p className="text-[10px] text-slate-400 mt-1.5">
              分类仅用于组织与筛选；分类归档会解除其全部 FAQ 关联。
            </p>
          </section>

          {/* 适用范围 */}
          <section>
            <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
              适用范围与受众
            </h3>
            <label className="block text-[11px] text-slate-500 mb-1">
              目标受众（Audience）
            </label>
            <select
              aria-label="目标受众"
              value={audience}
              disabled={!writable || previewMode}
              onChange={(e) => updateAudience(e.target.value)}
              className="w-full h-7 px-2 text-[11px] border border-slate-200 rounded-md bg-white outline-none disabled:opacity-50"
            >
              {AUDIENCES.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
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
                  <span className="text-[11px] text-slate-400 italic">
                    项目尚未定义产品版本
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* 语言与变体 */}
          <section>
            <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
              语言与变体（同一 identity）
            </h3>
            <ul className="space-y-1">
              {(faq?.variants ?? []).map((v) => (
                <li
                  key={v.locale}
                  className={`flex items-center justify-between rounded-md border px-2 py-1.5 text-[11px] ${
                    v.locale === locale
                      ? "border-indigo-300 bg-indigo-50/60"
                      : "border-slate-200 bg-white"
                  }`}
                >
                  <span className="text-slate-700">
                    {v.locale}
                    {v.locale === locale && (
                      <span className="ml-1 text-[10px] text-indigo-700 font-medium">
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
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setAddLocaleTarget(l);
                        setAddLocaleOpen(true);
                      }}
                      className="text-indigo-700 hover:underline"
                    >
                      + 添加实体
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-[10px] text-slate-400 mt-1.5">
              多语言是同一 FAQ identity 的内容变体；分类是 identity
              级共享，不分语言。
            </p>
          </section>

          {/* 站点使用（P5-T004 前显式未接入） */}
          <section>
            <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
              站点使用
            </h3>
            <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-500 flex items-center gap-2">
              <span className="material-symbols-outlined text-[15px] text-slate-400">
                link_off
              </span>
              未接入（FAQ 发布与站点消费将在后续阶段开放）
            </div>
          </section>

          {/* 关联文档解析状态 */}
          <section>
            <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
              关联文档（{relatedDocs.items.length}）
            </h3>
            {relatedDocs.loading ? (
              <div className="text-[11px] text-slate-400 italic">解析中…</div>
            ) : relatedDocs.items.length === 0 ? (
              <div className="text-[11px] text-slate-400 italic">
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
                        className={`text-[10px] px-1 py-0.5 rounded flex-shrink-0 border ${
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
                        <div className="text-[10px] text-slate-400 mt-0.5 line-clamp-2">
                          {item.summary}
                        </div>
                      )}
                    {(item.state === "unavailable" ||
                      item.state === "missing") && (
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        无标题/摘要（同掩码 404 口径，不显示目标信息）
                      </div>
                    )}
                    {item.state === "available" && (
                      <button
                        type="button"
                        className="text-[10px] text-indigo-700 hover:underline mt-1"
                        onClick={() => onOpenDocument?.(item.documentId)}
                      >
                        打开文档
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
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
            <OverlayDialog
              label="与已批准修订对比"
              onClose={() => setCompareOpen(false)}
              panelClassName="w-full max-w-4xl max-h-[85vh] bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col"
            >
              <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between flex-shrink-0">
                <h3 className="font-semibold text-slate-800 text-sm">
                  当前草稿 vs 已批准修订（{locale}）
                </h3>
                <button
                  type="button"
                  onClick={() => setCompareOpen(false)}
                  className="text-slate-400 hover:text-slate-600"
                  aria-label="关闭内容对比"
                >
                  <span className="material-symbols-outlined text-[18px]">
                    close
                  </span>
                </button>
              </div>
              <div className="p-4 overflow-y-auto text-xs space-y-3">
                {approvedRevision === null ? (
                  <p className="text-slate-500">尚无已批准修订，无法对比。</p>
                ) : !approved ? (
                  <p role="alert" className="comparison-warning">
                    修订 #{approvedRevision}{" "}
                    不在当前已加载的修订列表中，无法对比。
                  </p>
                ) : !approvedAnswer?.ok || !currentAnswer?.ok ? (
                  <p role="alert" className="comparison-warning">
                    答案结构无法转换为编辑视图，请人工核对。
                  </p>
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
            </OverlayDialog>
          );
        })()}

      {/* 修订历史（只读全文 + 对审核目标显式批准/退回） */}
      {historyOpen && (
        <OverlayDialog
          label="修订历史"
          onClose={() => setHistoryOpen(false)}
          panelClassName="w-full max-w-2xl max-h-[85vh] bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col"
        >
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between flex-shrink-0">
            <h3 className="font-semibold text-slate-800 text-sm">
              修订历史（{locale}）
            </h3>
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              className="text-slate-400 hover:text-slate-600"
              aria-label="关闭修订历史"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <div className="overflow-y-auto p-4 space-y-3">
            {revisions.length === 0 ? (
              <div className="text-xs text-slate-400 italic text-center py-6">
                尚无任何修订；编辑草稿后点击「提交审核」冻结第一个不可变修订。
              </div>
            ) : (
              revisions.map((rev) => {
                const isApprovedPointer = approvedRevision === rev.revision;
                const isReviewTarget = reviewRevision === rev.revision;
                const parsedRevision = parseFaqAnswer(rev.answer);
                return (
                  <div
                    key={rev.revision}
                    className={`rounded-lg border p-3 space-y-2 ${
                      isReviewTarget
                        ? "border-sky-300 bg-sky-50/40"
                        : isApprovedPointer
                          ? "border-emerald-300 bg-emerald-50/40"
                          : "border-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800">
                        修订 #{rev.revision}
                        {isApprovedPointer && (
                          <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 border border-emerald-200">
                            当前批准指针
                          </span>
                        )}
                        {isReviewTarget && (
                          <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 border border-sky-200">
                            审核中（精确目标）
                          </span>
                        )}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {FAQ_STATE_LABELS[
                          currentVariant?.editorialState ?? "draft"
                        ] === "已归档"
                          ? "变体已归档"
                          : ""}
                      </span>
                    </div>
                    <div className="border border-slate-100 rounded-md p-2 bg-slate-50/50 max-h-40 overflow-y-auto">
                      {parsedRevision.ok ? (
                        <KdocEditor
                          value={parsedRevision.value}
                          editable={false}
                          mode="preview"
                          restriction={FAQ_ANSWER_RESTRICTION}
                          ariaLabel={`修订 #${rev.revision} 答案预览`}
                          imageDisplay={imageDisplay}
                          attachmentDisplay={attachmentDisplay}
                          previewHost={previewHost}
                        />
                      ) : (
                        <div
                          role="alert"
                          className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md p-2"
                        >
                          {parsedRevision.message}
                        </div>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      冻结自工作副本版本 {rev.sourceWorkingCopyVersion}
                      ；修订一经创建不可修改。
                    </div>
                  </div>
                );
              })
            )}
          </div>
          <div className="px-5 py-3 border-t border-slate-100 text-[10px] text-slate-400 flex-shrink-0">
            批准/退回只针对当前审核目标（精确修订）；历史修订与既有发布制品不被追写。
          </div>
        </OverlayDialog>
      )}

      {/* 提交审核确认 */}
      {submitOpen && (
        <OverlayDialog
          label="提交审核确认"
          onClose={() => setSubmitOpen(false)}
        >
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
              <button
                type="button"
                onClick={() => setSubmitOpen(false)}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void submitForReview()}
                disabled={busy}
                className="h-8 px-3.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white font-semibold disabled:opacity-40"
              >
                冻结并提交
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}

      {/* 退回（需理由） */}
      {returnOpen && (
        <OverlayDialog label="退回审核" onClose={() => setReturnOpen(false)}>
          <div className="px-5 py-3.5 border-b border-slate-100">
            <h3 className="font-semibold text-slate-800 text-sm">
              退回审核目标 #{reviewRevision}
            </h3>
          </div>
          <div className="p-5 text-xs text-slate-600 space-y-3">
            <p>退回把该语言变体置回草稿；审核目标清空，必须填写理由。</p>
            <textarea
              aria-label="退回理由"
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              rows={3}
              placeholder="说明退回原因（1..4000 字）"
              className="w-full px-2 py-1.5 border border-slate-200 rounded-md outline-none focus:border-indigo-600"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReturnOpen(false)}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                取消
              </button>
              <button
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
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}

      {/* 归档确认 */}
      {archiveOpen && (
        <OverlayDialog label="归档确认" onClose={() => setArchiveOpen(false)}>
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
              <button
                type="button"
                onClick={() => setArchiveOpen(false)}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void archiveFaq()}
                className="h-8 px-3.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-semibold disabled:opacity-40"
              >
                确认归档
              </button>
            </div>
          </div>
        </OverlayDialog>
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

      {/* 并发冲突面板：保留本地输入 + 三条出路 */}
      {conflict && (
        <OverlayDialog
          label="保存冲突"
          onClose={() => setConflict(null)}
          panelClassName="w-full max-w-3xl max-h-[85vh] bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col"
        >
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between flex-shrink-0">
            <h3 className="font-semibold text-slate-800 text-sm">
              FAQ 已被其他会话修改（{conflict.locale}）
            </h3>
            <button
              type="button"
              onClick={() => setConflict(null)}
              className="text-slate-400 hover:text-slate-600"
              aria-label="关闭冲突面板"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <div className="p-4 space-y-3 overflow-y-auto text-xs">
            <p className="text-slate-600">
              服务器在您编辑期间接受了新的工作副本或批准基线变化。下面是三方对比；您的本地输入仍保留在编辑器中。
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="border border-slate-200 rounded-md p-2">
                <div className="text-[11px] font-semibold text-slate-500 mb-1">
                  服务器最新工作副本（ETag {conflict.latestETag.slice(0, 18)}…）
                </div>
                <div className="font-medium text-slate-800">
                  Q: {conflict.latestWorkingCopy.question}
                </div>
                <div className="text-[10px] text-slate-400">
                  批准基线：
                  {conflict.latestWorkingCopy.approvedRevision ?? "无"}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-2">
                <div className="text-[11px] font-semibold text-slate-500 mb-1">
                  已批准基准（
                  {conflict.approvedBase
                    ? `修订 #${conflict.approvedBase.revision}`
                    : "无"}
                  ）
                </div>
                {conflict.approvedBase ? (
                  <div className="font-medium text-slate-800">
                    Q: {conflict.approvedBase.question}
                  </div>
                ) : (
                  <div className="text-slate-400 italic text-[11px]">
                    尚无已批准修订
                  </div>
                )}
                <div className="text-[10px] text-slate-400">
                  您提交时的批准基线：
                  {conflict.expectedApprovedRevision ?? "无"}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(questionRef.current)
                    .catch(() => {});
                  setNotice("本地问题已复制到剪贴板；重新载入后可粘贴。");
                  setConflict(null);
                  void reload();
                }}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
                title="复制本地问题文本，然后放弃本地修改并载入服务器最新版本"
              >
                复制本地并重新载入
              </button>
              <button
                type="button"
                onClick={() => {
                  setConflict(null);
                  void reload();
                }}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
                title="放弃本地输入，载入服务器最新工作副本"
              >
                重新载入（服务器为准）
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  // 保留本地：以冲突上下文携带的最新 ETag 重新保存本地内容
                  // （last-write-wins，覆盖服务器最新草稿；批准基线取冲突上下文）。
                  if (!answerRef.current) return;
                  setBusy(true);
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
                        answer: structuredClone(answerRef.current),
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
                    setNotice("已保留本地输入并覆盖服务器草稿。");
                    await reload();
                  } catch (e) {
                    const again = faqConflictOf(e);
                    if (again) {
                      setConflict(again);
                    } else {
                      setNotice(
                        e instanceof Error ? e.message : "覆盖保存失败",
                      );
                    }
                  } finally {
                    setBusy(false);
                  }
                }}
                className="h-8 px-3.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white font-semibold disabled:opacity-40"
                title="以服务器最新 ETag 重新提交本地内容（覆盖服务器草稿）"
              >
                保留本地（覆盖服务器草稿）
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}

      {/* 图片选择（复用素材库选择器）；插入/更换结果经统一 handle 回填 */}
      {assetPickerRequest && (
        <AssetPickerModal
          projectId={projectId}
          assetService={assetService}
          demo={demoMode}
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
            if (request.mode === "insert") {
              if (request.kind === "image")
                handle?.insertImage(
                  result.assetId,
                  result.altText,
                  result.assetVersion,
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
              );
            else handle?.replaceAsset(request.blockId, result.assetId);
          }}
          onClose={() => setAssetPickerRequest(null)}
        />
      )}

      {/* 相关文档选择（同 Project 文档）；插入锚点由引擎 handle 保留 */}
      {documentPickerOpen && (
        <RelatedDocumentPicker
          projectId={projectId}
          connection={connection}
          demo={demoMode}
          onPick={(documentId) => {
            setDocumentPickerOpen(false);
            kdocRef.current?.insertDocumentRef(documentId);
          }}
          onClose={() => setDocumentPickerOpen(false)}
        />
      )}
      {connectOpen && (
        <CoreConnectDialog
          onClose={() => setConnectOpen(false)}
          onConnect={(next) => {
            connect(next);
            setConnectOpen(false);
          }}
          note="FAQ 编辑器按当前 FAQ 与 Locale 读取工作副本；保存不生成修订。连接在整个管理端会话共享。"
        />
      )}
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
    <OverlayDialog label="添加语言实体" onClose={onClose}>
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
          <select
            aria-label="新语言"
            value={locale}
            onChange={(e) => setLocale(e.target.value)}
            className="w-full h-8 px-2 border border-slate-200 rounded-md bg-white outline-none"
          >
            <option value="zh-CN">简体中文 (zh-CN)</option>
            <option value="en-US">English (en-US)</option>
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-500">
            问题（必填）
          </span>
          <input
            type="text"
            aria-label="新语言问题"
            value={question}
            maxLength={200}
            onChange={(e) => setQuestion(e.target.value)}
            className="w-full h-8 px-2 border border-slate-200 rounded-md bg-white outline-none focus:border-indigo-600"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-500">
            答案首段（必填）
          </span>
          <textarea
            aria-label="新语言答案首段"
            value={firstParagraph}
            onChange={(e) => setFirstParagraph(e.target.value)}
            rows={3}
            className="w-full px-2 py-1.5 border border-slate-200 rounded-md bg-white outline-none focus:border-indigo-600"
          />
        </label>
        <p className="text-[10px] text-slate-400">
          受众沿用当前值（{defaultAudience}）；可在保存后按语言分别调整。
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!valid || busy}
            onClick={() => onConfirm(locale, question, firstParagraph)}
            className="h-8 px-3.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white font-semibold disabled:opacity-40"
          >
            添加实体
          </button>
        </div>
      </div>
    </OverlayDialog>
  );
};

/**
 * 相关文档选择：同 Project、当前主体可读的 Document（listProjectDocuments，
 * P2-T015 语义）。documentRef 不复制内容、不改目标文档所属 Space。
 */
const RelatedDocumentPicker: React.FC<{
  projectId: string;
  connection: { baseUrl: string; token: string } | null;
  demo: boolean;
  onPick: (documentId: string) => void;
  onClose: () => void;
}> = ({ projectId, connection, demo, onPick, onClose }) => {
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
          : new HttpDocumentService(
              coreBaseUrl(connection),
              coreHeaders(connection),
            );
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
  }, [projectId, connection, demo]);
  const filtered = (items ?? []).filter((d) =>
    d.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <OverlayDialog
      label="选择相关文档"
      onClose={onClose}
      panelClassName="w-full max-w-md max-h-[70vh] bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col"
    >
      <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
        <h3 className="font-semibold text-slate-800 text-sm">插入相关文档</h3>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-slate-600"
          aria-label="关闭文档选择"
        >
          <span className="material-symbols-outlined text-[18px]">close</span>
        </button>
      </div>
      <div className="p-3 border-b border-slate-100">
        <input
          type="text"
          aria-label="搜索文档"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索同 Project 文档标题"
          className="w-full h-8 px-2 text-xs border border-slate-200 rounded-md outline-none focus:border-indigo-600"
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
          <button
            key={d.id}
            type="button"
            onClick={() => onPick(d.id)}
            className="w-full text-left px-3 py-2 rounded-md border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/40 text-xs"
          >
            <span className="font-medium text-slate-800">
              {d.title || d.id}
            </span>
          </button>
        ))}
      </div>
      <div className="px-5 py-2.5 border-t border-slate-100 text-[10px] text-slate-400">
        相关文档引用固定同 Project；unavailable/missing 状态不显示标题与摘要。
      </div>
    </OverlayDialog>
  );
};
