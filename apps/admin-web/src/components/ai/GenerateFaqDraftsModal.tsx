import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  ConsoleIcon,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from "@docfabric/ui";
import {
  AiCrossEntityError,
  type AiCrossEntityService,
  type AiFaqAudience,
  type AiFaqDraftBasis,
  type CommitAiFaqDraftsResult,
  type StagedFaqDraftsPayload,
  parseFaqDraftsResultPayload,
} from "../../services/aiCrossEntityService.ts";
import type { AiJob } from "../../services/aiService.ts";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import type { DocumentService } from "../../services/documentService.ts";
import type { CoreFaqCategory, FaqService } from "../../services/faqService.ts";
import type { DocumentItem } from "../../types.ts";
import { randomId } from "../../utils/randomId.ts";
import { LOCALE_PRESETS } from "../common/localeCatalog.ts";
import { TranslationProgressCard } from "../editor/TranslationProgressCard.tsx";
import {
  sortCategoriesForDisplay,
  splitCategoriesByLifecycle,
} from "../faqs/faqList.ts";
import {
  FormField,
  HelpTip,
  ModalDialog,
  StatusBadge,
} from "../patterns/index.ts";
import { AUDIENCE_LABELS } from "../sites/siteAccess.ts";
import { filterKdocDocuments } from "../spaces/fileDocumentModel.ts";
import {
  buildCommitFaqDraftsPayload,
  DEFAULT_FAQ_ITEMS,
  FAQ_AUDIENCE_OPTIONS,
  MAX_FAQ_GUIDANCE_LENGTH,
  MAX_FAQ_ITEMS,
  MAX_FAQ_SOURCE_DOCUMENTS,
  MIN_FAQ_ITEMS,
  toEditableFaqDraftItems,
  validateEditableFaqDraftItem,
  validateSourceDocumentSelection,
  type EditableFaqDraftItem,
} from "./faqDraftGenerationModel.ts";

export interface SourceDocumentSummary {
  id: string;
  title: string;
  spaceName?: string;
  locales: string[];
  hasApprovedRevision?: boolean;
}

export interface GenerateFaqDraftsModalProps {
  projectId: string;
  projectName?: string;
  defaultLocale?: string;
  initialSourceDocuments?: SourceDocumentSummary[];
  /** true 时直接展示入参源文档摘要（来自编辑器单篇或台账批量多选），否则提供项目文档多选检索器。 */
  allowDocumentPicker?: boolean;
  initialJob?: AiJob | null;
  categories?: CoreFaqCategory[];
  aiCrossEntityService: AiCrossEntityService;
  faqService: FaqService;
  documentService: DocumentService;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onJobUpdated?: (job: AiJob) => void;
  onCommitted?: (result: CommitAiFaqDraftsResult) => void;
  onNavigateFaqList?: () => void;
  onNavigateFaqEditor?: (faqId: string, locale: string) => void;
}

type ModalStep = "configure" | "progress" | "preview" | "committed";

function toSourceSummary(doc: DocumentItem): SourceDocumentSummary {
  return {
    id: doc.id,
    title: doc.title,
    spaceName: doc.spaceName,
    locales: doc.locales,
    hasApprovedRevision: doc.variants.some((v) => v.approvedRevision !== null),
  };
}

function initialStepForJob(job: AiJob | null | undefined): ModalStep {
  if (!job) return "configure";
  if (job.status === "queued" || job.status === "running") return "progress";
  if (
    job.status === "succeeded" &&
    parseFaqDraftsResultPayload(job.resultPayload)
  ) {
    return "preview";
  }
  return "progress";
}

export const GenerateFaqDraftsModal: React.FC<GenerateFaqDraftsModalProps> = ({
  projectId,
  projectName,
  defaultLocale = "zh-CN",
  initialSourceDocuments = [],
  allowDocumentPicker = false,
  initialJob = null,
  categories: preloadedCategories,
  aiCrossEntityService,
  faqService,
  documentService,
  fallbackFocusRef,
  fallbackFocusElement,
  onClose,
  onJobUpdated,
  onCommitted,
  onNavigateFaqList,
  onNavigateFaqEditor,
}) => {
  const [job, setJob] = useState<AiJob | null>(initialJob);
  const [step, setStep] = useState<ModalStep>(() =>
    initialStepForJob(initialJob),
  );

  // Step 1: 配置状态
  const [availableDocs, setAvailableDocs] = useState<SourceDocumentSummary[]>(
    initialSourceDocuments,
  );
  const [docsLoading, setDocsLoading] = useState(
    allowDocumentPicker && !initialJob,
  );
  const [docsLoadingMore, setDocsLoadingMore] = useState(false);
  const [docsNextCursor, setDocsNextCursor] = useState<string | null>(null);
  const [docsError, setDocsError] = useState("");
  const [docSearch, setDocSearch] = useState("");
  const [appliedDocSearch, setAppliedDocSearch] = useState("");
  const [knownDocsById, setKnownDocsById] = useState<
    Record<string, SourceDocumentSummary>
  >(() => {
    const initial: Record<string, SourceDocumentSummary> = {};
    for (const d of initialSourceDocuments) initial[d.id] = d;
    return initial;
  });
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>(() =>
    initialSourceDocuments.slice(0, MAX_FAQ_SOURCE_DOCUMENTS).map((d) => d.id),
  );
  const [selectionLimitHint, setSelectionLimitHint] = useState("");

  const [locale, setLocale] = useState<string>(() => {
    const jobLocale =
      typeof initialJob?.inputPayload?.locale === "string"
        ? initialJob.inputPayload.locale
        : null;
    return jobLocale || defaultLocale || "zh-CN";
  });
  const [basis, setBasis] = useState<AiFaqDraftBasis>("working_copy");
  const [maxItems, setMaxItems] = useState<number>(DEFAULT_FAQ_ITEMS);
  const [defaultCategoryIds, setDefaultCategoryIds] = useState<string[]>([]);
  const [guidance, setGuidance] = useState("");

  const [categories, setCategories] = useState<CoreFaqCategory[]>(
    preloadedCategories ?? [],
  );
  const [categoriesError, setCategoriesError] = useState<string | null>(null);
  const [categoriesLoading, setCategoriesLoading] =
    useState(!preloadedCategories);

  // 请求 / 提交状态
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState("");
  const [alreadyAppliedConflict, setAlreadyAppliedConflict] = useState(
    Boolean(initialJob?.appliedAt),
  );

  // Step 3: 预览勾选与行内编辑状态
  const [editableItems, setEditableItems] = useState<EditableFaqDraftItem[]>(
    [],
  );
  const [linkSourceDocuments, setLinkSourceDocuments] = useState(true);
  const [commitResult, setCommitResult] =
    useState<CommitAiFaqDraftsResult | null>(null);

  const enqueueKeyRef = useRef<{ body: string; key: string } | null>(null);
  const commitKeyRef = useRef<{ body: string; key: string } | null>(null);
  const hydratedJobKeyRef = useRef<string | null>(null);
  const onJobUpdatedRef = useRef(onJobUpdated);
  onJobUpdatedRef.current = onJobUpdated;

  const activeCategories = useMemo(
    () =>
      sortCategoriesForDisplay(splitCategoriesByLifecycle(categories).active),
    [categories],
  );
  const activeCategoryIdSet = useMemo(
    () => new Set(activeCategories.map((c) => c.categoryId)),
    [activeCategories],
  );

  // 加载活跃 FAQ 分类
  useEffect(() => {
    if (preloadedCategories) {
      setCategories(preloadedCategories);
      setCategoriesLoading(false);
      return;
    }
    let live = true;
    setCategoriesError(null);
    setCategoriesLoading(true);
    void faqService
      .listFaqCategories(projectId, { includeArchived: false })
      .then((list) => {
        if (live) setCategories(list);
      })
      .catch((failure: unknown) => {
        if (!live) return;
        setCategories([]);
        setCategoriesError(optionalLoadFailure(failure, "FAQ 分类") ?? null);
      })
      .finally(() => {
        if (live) setCategoriesLoading(false);
      });
    return () => {
      live = false;
    };
  }, [faqService, preloadedCategories, projectId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedDocSearch(docSearch.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [docSearch]);

  // 分页按需加载项目文档供 FAQ 管理页入口检索多选（禁止全量拉取）
  useEffect(() => {
    if (!allowDocumentPicker && initialSourceDocuments.length > 0) return;
    let live = true;
    const controller = new AbortController();
    setDocsLoading(true);
    setDocsError("");
    void documentService
      .listDocumentsPage(
        projectId,
        {
          view: "all",
          limit: 50,
          ...(appliedDocSearch ? { search: appliedDocSearch } : {}),
        },
        controller.signal,
      )
      .then((res) => {
        if (!live) return;
        const activeDocs = filterKdocDocuments(res.documents)
          .filter(
            (doc) =>
              doc.editorialState !== "archived" &&
              doc.spaceLifecycle !== "archived",
          )
          .map(toSourceSummary);
        setAvailableDocs(activeDocs);
        setDocsNextCursor(res.nextCursor ?? null);
        setKnownDocsById((prev) => {
          const next = { ...prev };
          for (const d of activeDocs) next[d.id] = d;
          return next;
        });
      })
      .catch((err) => {
        if (!live || controller.signal.aborted) return;
        setDocsError(
          err instanceof Error ? err.message : "加载项目文档列表失败",
        );
      })
      .finally(() => {
        if (live) setDocsLoading(false);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [
    allowDocumentPicker,
    appliedDocSearch,
    documentService,
    initialSourceDocuments.length,
    projectId,
  ]);

  const loadMoreDocs = async () => {
    if (!docsNextCursor || docsLoadingMore) return;
    setDocsLoadingMore(true);
    setDocsError("");
    try {
      const res = await documentService.listDocumentsPage(projectId, {
        view: "all",
        limit: 50,
        cursor: docsNextCursor,
        ...(appliedDocSearch ? { search: appliedDocSearch } : {}),
      });
      const activeDocs = filterKdocDocuments(res.documents)
        .filter(
          (doc) =>
            doc.editorialState !== "archived" &&
            doc.spaceLifecycle !== "archived",
        )
        .map(toSourceSummary);
      setAvailableDocs((prev) => {
        const seen = new Set(prev.map((d) => d.id));
        const merged = [...prev];
        for (const d of activeDocs) {
          if (!seen.has(d.id)) {
            seen.add(d.id);
            merged.push(d);
          }
        }
        return merged;
      });
      setDocsNextCursor(res.nextCursor ?? null);
      setKnownDocsById((prev) => {
        const next = { ...prev };
        for (const d of activeDocs) next[d.id] = d;
        return next;
      });
    } catch (err) {
      setDocsError(err instanceof Error ? err.message : "加载更多项目文档失败");
    } finally {
      setDocsLoadingMore(false);
    }
  };

  // 轮询异步生成任务进度直到终态
  const pollingJobId =
    job && (job.status === "queued" || job.status === "running")
      ? job.jobId
      : null;

  useEffect(() => {
    if (!pollingJobId) return;
    let live = true;
    const controller = new AbortController();
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: 500,
      maxDelayMs: 5000,
      poll: async () => {
        const latest = await aiCrossEntityService.getAiJob(
          pollingJobId,
          controller.signal,
        );
        if (!live) return false;
        setJob(latest);
        onJobUpdatedRef.current?.(latest);
        return latest.status === "queued" || latest.status === "running";
      },
    });
    return () => {
      live = false;
      stop();
      controller.abort();
    };
  }, [aiCrossEntityService, pollingJobId]);

  const stagedPayload: StagedFaqDraftsPayload | null = useMemo(() => {
    if (!job || job.status !== "succeeded") return null;
    return parseFaqDraftsResultPayload(job.resultPayload);
  }, [job]);

  // 当任务进入 succeeded 并拥有有效 stagedPayload 时自动初始化预览列表
  useEffect(() => {
    if (!job || job.status !== "succeeded" || !stagedPayload) return;
    const hydrationKey = `${job.jobId}:${job.updatedAt}`;
    if (hydratedJobKeyRef.current !== hydrationKey) {
      hydratedJobKeyRef.current = hydrationKey;
      setEditableItems((prev) =>
        prev.length > 0 &&
        prev[0]?.draftKey === stagedPayload.items[0]?.draftKey
          ? prev
          : toEditableFaqDraftItems(
              stagedPayload,
              defaultCategoryIds,
              activeCategoryIdSet.size > 0 ? activeCategoryIdSet : undefined,
            ),
      );
      if (job.appliedAt !== null) {
        setAlreadyAppliedConflict(true);
      }
    }
    if (step === "progress") {
      setStep("preview");
    }
  }, [activeCategoryIdSet, defaultCategoryIds, job, stagedPayload, step]);

  const selectedDocSet = useMemo(
    () => new Set(selectedDocIds),
    [selectedDocIds],
  );
  const selectedDocDetails = useMemo(
    () =>
      selectedDocIds
        .map((id) => knownDocsById[id])
        .filter((d): d is SourceDocumentSummary => Boolean(d)),
    [knownDocsById, selectedDocIds],
  );
  const docTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of Object.values(knownDocsById)) map.set(d.id, d.title);
    return map;
  }, [knownDocsById]);

  const filteredDocs = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    if (!q) return availableDocs;
    return availableDocs.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.id.toLowerCase().includes(q) ||
        (d.spaceName ?? "").toLowerCase().includes(q),
    );
  }, [availableDocs, docSearch]);

  const localeOptions = useMemo(() => {
    const known = new Map<string, string>();
    for (const preset of LOCALE_PRESETS) {
      known.set(preset.value, preset.label);
    }
    if (defaultLocale && !known.has(defaultLocale)) {
      known.set(defaultLocale, defaultLocale);
    }
    for (const doc of selectedDocDetails) {
      for (const loc of doc.locales) {
        if (!known.has(loc)) known.set(loc, loc);
      }
    }
    return [...known.entries()].map(([value, label]) => ({ value, label }));
  }, [defaultLocale, selectedDocDetails]);

  const docsMissingLocale = useMemo(() => {
    if (!locale) return [];
    return selectedDocDetails.filter(
      (doc) => doc.locales.length > 0 && !doc.locales.includes(locale),
    );
  }, [locale, selectedDocDetails]);

  const sourceSelectionValidation = useMemo(
    () => validateSourceDocumentSelection(selectedDocIds),
    [selectedDocIds],
  );

  const handleToggleSourceDoc = (docId: string) => {
    setError("");
    if (selectedDocSet.has(docId)) {
      setSelectionLimitHint("");
      setSelectedDocIds((prev) => prev.filter((id) => id !== docId));
      return;
    }
    if (selectedDocIds.length >= MAX_FAQ_SOURCE_DOCUMENTS) {
      setSelectionLimitHint(
        `单次最多选择 ${MAX_FAQ_SOURCE_DOCUMENTS} 篇文档，请先取消勾选其他文档后再添加。`,
      );
      return;
    }
    setSelectionLimitHint("");
    setSelectedDocIds((prev) => [...prev, docId]);
  };

  const handleToggleDefaultCategory = (categoryId: string) => {
    setDefaultCategoryIds((prev) =>
      prev.includes(categoryId)
        ? prev.filter((id) => id !== categoryId)
        : [...prev, categoryId],
    );
  };

  const handleStartGeneration = async () => {
    if (submitting || !sourceSelectionValidation.valid || !locale.trim()) {
      return;
    }
    const clampedMax = Math.max(
      MIN_FAQ_ITEMS,
      Math.min(MAX_FAQ_ITEMS, Math.trunc(maxItems || DEFAULT_FAQ_ITEMS)),
    );
    const trimmedGuidance = guidance.trim();
    if (trimmedGuidance.length > MAX_FAQ_GUIDANCE_LENGTH) {
      setError(`补充指令长度不能超过 ${MAX_FAQ_GUIDANCE_LENGTH} 个字符。`);
      return;
    }

    const payload = {
      sourceDocumentIds: sourceSelectionValidation.uniqueIds,
      locale: locale.trim(),
      basis,
      maxItems: clampedMax,
      ...(defaultCategoryIds.length > 0 ? { defaultCategoryIds } : {}),
      ...(trimmedGuidance ? { guidance: trimmedGuidance } : {}),
    };
    const serialized = JSON.stringify(payload);
    if (!enqueueKeyRef.current || enqueueKeyRef.current.body !== serialized) {
      enqueueKeyRef.current = { body: serialized, key: randomId() };
    }

    setSubmitting(true);
    setError("");
    setAlreadyAppliedConflict(false);
    setCommitResult(null);
    setEditableItems([]);
    hydratedJobKeyRef.current = null;
    try {
      const created = await aiCrossEntityService.generateProjectFaqDrafts(
        projectId,
        payload,
        enqueueKeyRef.current.key,
      );
      enqueueKeyRef.current = null;
      setJob(created);
      onJobUpdated?.(created);
      setStep("progress");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "启动 AI FAQ 生成任务失败。",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelJob = async () => {
    if (!job || cancelling) return;
    setCancelling(true);
    setError("");
    try {
      const cancelled = await aiCrossEntityService.cancelAiJob(job.jobId);
      setJob(cancelled);
      onJobUpdated?.(cancelled);
    } catch (err) {
      setError(err instanceof Error ? err.message : "取消任务失败，请重试。");
    } finally {
      setCancelling(false);
    }
  };

  const updateDraftItem = useCallback(
    (
      draftKey: string,
      updater: (item: EditableFaqDraftItem) => EditableFaqDraftItem,
    ) => {
      setEditableItems((prev) =>
        prev.map((item) => (item.draftKey === draftKey ? updater(item) : item)),
      );
    },
    [],
  );

  const selectedDraftCount = useMemo(
    () => editableItems.filter((item) => item.selected).length,
    [editableItems],
  );
  const itemValidations = useMemo(
    () =>
      new Map(
        editableItems.map((item) => [
          item.draftKey,
          validateEditableFaqDraftItem(item),
        ]),
      ),
    [editableItems],
  );
  const hasInvalidSelectedDraft = useMemo(
    () =>
      editableItems.some(
        (item) => item.selected && !itemValidations.get(item.draftKey)?.valid,
      ),
    [editableItems, itemValidations],
  );

  const handleSelectAllDrafts = (selected: boolean) => {
    setEditableItems((prev) => prev.map((item) => ({ ...item, selected })));
  };

  const handleCommit = async () => {
    if (
      !job ||
      committing ||
      alreadyAppliedConflict ||
      job.appliedAt !== null ||
      selectedDraftCount === 0 ||
      hasInvalidSelectedDraft
    ) {
      return;
    }

    const requestBody = buildCommitFaqDraftsPayload(
      editableItems,
      linkSourceDocuments,
    );
    const serialized = JSON.stringify(requestBody);
    if (!commitKeyRef.current || commitKeyRef.current.body !== serialized) {
      commitKeyRef.current = { body: serialized, key: randomId() };
    }

    setCommitting(true);
    setError("");
    try {
      const result = await aiCrossEntityService.commitAiFaqDraftsJob(
        job.jobId,
        requestBody,
        commitKeyRef.current.key,
      );
      commitKeyRef.current = null;
      const appliedAt = new Date().toISOString();
      const updatedJob: AiJob = {
        ...job,
        appliedAt,
        updatedAt: appliedAt,
      };
      setJob(updatedJob);
      onJobUpdated?.(updatedJob);
      setCommitResult(result);
      onCommitted?.(result);
      setStep("committed");
    } catch (err) {
      if (
        err instanceof AiCrossEntityError &&
        err.status === 409 &&
        err.code === "AI_JOB_ALREADY_APPLIED"
      ) {
        const appliedAt = job.appliedAt ?? new Date().toISOString();
        const updatedJob: AiJob = {
          ...job,
          appliedAt,
          updatedAt: appliedAt,
        };
        setJob(updatedJob);
        onJobUpdated?.(updatedJob);
        setAlreadyAppliedConflict(true);
      }
      setError(
        err instanceof Error ? err.message : "批量创建 FAQ 草稿失败，请重试。",
      );
    } finally {
      setCommitting(false);
    }
  };

  const isRunning =
    job !== null && (job.status === "queued" || job.status === "running");
  const isTerminalFailedOrCancelled =
    job !== null && (job.status === "failed" || job.status === "cancelled");

  const modalSize = step === "preview" || step === "committed" ? "4xl" : "lg";

  const stepItems: Array<{ id: ModalStep; num: number; label: string }> = [
    { id: "configure", num: 1, label: "配置生成参数" },
    { id: "progress", num: 2, label: "后台生成进度" },
    { id: "preview", num: 3, label: "预览与批量提交" },
  ];

  const activeStepNum = step === "configure" ? 1 : step === "progress" ? 2 : 3;

  return (
    <ModalDialog
      label="从文档 AI 生成 FAQ 草稿"
      title={
        step === "committed"
          ? "FAQ 草稿已批量创建"
          : step === "preview"
            ? "预览并确认 FAQ 草稿"
            : step === "progress"
              ? "正在生成候选 FAQ 草稿"
              : "从文档 AI 生成 FAQ 草稿"
      }
      titleAction={
        <HelpTip
          label="查看 FAQ 草稿生成说明"
          side="bottom"
          content={
            projectName
              ? `基于「${projectName}」文档正文提取常见问题与答案（仅读正文，不读取批注）；生成后需人工预览勾选才会创建草稿，绝不自动提审或发布。`
              : "基于所选文档正文提取常见问题与答案（仅读正文，不读取批注）；生成后需人工预览勾选才会创建草稿，绝不自动提审或发布。"
          }
        />
      }
      layout="panel"
      size={modalSize}
      fallbackFocusRef={fallbackFocusRef}
      fallbackFocusElement={fallbackFocusElement}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-muted-foreground">
            {step === "preview" &&
              `已选 ${selectedDraftCount} / ${editableItems.length} 条`}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {step === "committed" ? (
              <>
                {onNavigateFaqList && (
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="faq-gen-goto-list-btn"
                    onClick={() => {
                      onClose();
                      onNavigateFaqList();
                    }}
                  >
                    <ConsoleIcon name="open_in_new" size={14} />
                    查看 FAQ 列表
                  </Button>
                )}
                <Button type="button" onClick={onClose}>
                  完成
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={onClose}
                  disabled={submitting || committing}
                >
                  {step === "preview" ? "暂不提交" : "取消"}
                </Button>

                {step === "configure" && (
                  <Button
                    type="button"
                    data-testid="faq-gen-start-btn"
                    disabled={
                      submitting ||
                      !sourceSelectionValidation.valid ||
                      !locale.trim() ||
                      guidance.trim().length > MAX_FAQ_GUIDANCE_LENGTH
                    }
                    onClick={() => void handleStartGeneration()}
                  >
                    <ConsoleIcon name="snippet" size={14} />
                    {submitting ? "正在入队…" : "开始生成 FAQ 草稿"}
                  </Button>
                )}

                {step === "progress" && isRunning && (
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="faq-gen-cancel-btn"
                    disabled={cancelling}
                    onClick={() => void handleCancelJob()}
                  >
                    {cancelling ? "正在取消…" : "取消任务"}
                  </Button>
                )}

                {step === "progress" && isTerminalFailedOrCancelled && (
                  <Button
                    type="button"
                    data-testid="faq-gen-retry-btn"
                    onClick={() => {
                      setJob(null);
                      setError("");
                      setStep("configure");
                    }}
                  >
                    <ConsoleIcon name="refresh" size={14} />
                    返回修改并重试
                  </Button>
                )}

                {step === "preview" &&
                  !alreadyAppliedConflict &&
                  job?.appliedAt === null && (
                    <Button
                      type="button"
                      data-testid="faq-gen-commit-btn"
                      disabled={
                        committing ||
                        selectedDraftCount === 0 ||
                        hasInvalidSelectedDraft
                      }
                      onClick={() => void handleCommit()}
                    >
                      <ConsoleIcon name="check" size={14} />
                      {committing
                        ? "正在创建…"
                        : `批量创建为 FAQ 草稿 (${selectedDraftCount})`}
                    </Button>
                  )}

                {step === "preview" &&
                  (alreadyAppliedConflict || job?.appliedAt !== null) &&
                  onNavigateFaqList && (
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="faq-gen-refresh-list-btn"
                      onClick={() => {
                        onClose();
                        onNavigateFaqList();
                      }}
                    >
                      <ConsoleIcon name="refresh" size={14} />
                      查看 FAQ 列表
                    </Button>
                  )}
              </>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* 步骤指示条 */}
        <ol
          aria-label="生成步骤"
          data-testid="faq-gen-steps"
          className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-muted/30 p-2.5 sm:grid-cols-3"
        >
          {stepItems.map((item) => {
            const current = activeStepNum === item.num;
            const completed = activeStepNum > item.num || step === "committed";
            return (
              <li
                key={item.id}
                aria-current={current ? "step" : undefined}
                className="flex min-w-0 items-center gap-2 text-xs"
              >
                <Badge
                  variant={
                    completed ? "default" : current ? "secondary" : "outline"
                  }
                  className="size-5 shrink-0 justify-center px-0 tabular-nums"
                >
                  {completed ? "✓" : item.num}
                </Badge>
                <span
                  className={
                    current
                      ? "truncate font-medium text-foreground"
                      : "truncate text-muted-foreground"
                  }
                >
                  {item.label}
                </span>
              </li>
            );
          })}
        </ol>

        {error && (
          <Alert
            variant={alreadyAppliedConflict ? "warning" : "destructive"}
            role="alert"
            data-testid={
              alreadyAppliedConflict
                ? "faq-gen-409-alert"
                : "faq-gen-error-alert"
            }
          >
            <ConsoleIcon
              name={alreadyAppliedConflict ? "warning" : "error"}
              size={16}
            />
            <AlertDescription className="text-xs [overflow-wrap:anywhere]">
              {error}
            </AlertDescription>
          </Alert>
        )}

        {/* Step 1: 配置生成参数 */}
        {step === "configure" && (
          <div className="space-y-4" data-testid="faq-gen-step-configure">
            {/* 源文档选择或展示 */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs font-medium text-foreground">
                  源文档（1–{MAX_FAQ_SOURCE_DOCUMENTS} 篇）
                </Label>
                <StatusBadge
                  tone={sourceSelectionValidation.valid ? "info" : "warning"}
                >
                  已选 {sourceSelectionValidation.uniqueIds.length} /{" "}
                  {MAX_FAQ_SOURCE_DOCUMENTS} 篇
                </StatusBadge>
              </div>

              {(selectionLimitHint ||
                (!sourceSelectionValidation.valid &&
                  selectedDocIds.length > MAX_FAQ_SOURCE_DOCUMENTS)) && (
                <Alert
                  variant="warning"
                  role="alert"
                  data-testid="faq-gen-max-docs-alert"
                >
                  <ConsoleIcon name="warning" size={15} />
                  <AlertDescription className="text-xs">
                    {selectionLimitHint || sourceSelectionValidation.error}
                  </AlertDescription>
                </Alert>
              )}

              {allowDocumentPicker ? (
                <div className="space-y-2 rounded-lg border border-border p-3">
                  <div className="relative">
                    <Input
                      value={docSearch}
                      onChange={(e) => setDocSearch(e.target.value)}
                      placeholder="按文档标题、空间或 ID 检索…"
                      aria-label="检索源文档"
                      data-testid="faq-gen-doc-search"
                    />
                  </div>
                  {docsError && (
                    <Alert variant="destructive" role="alert">
                      <ConsoleIcon name="error" size={14} />
                      <AlertDescription className="text-xs">
                        {docsError}
                      </AlertDescription>
                    </Alert>
                  )}
                  <div
                    className="max-h-48 space-y-1 overflow-y-auto pr-1"
                    tabIndex={0}
                    role="group"
                    aria-label="可选源文档列表"
                  >
                    {docsLoading && availableDocs.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        正在加载项目文档…
                      </p>
                    ) : filteredDocs.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        未找到匹配的可用文档（已归档文档已自动过滤）。
                      </p>
                    ) : (
                      filteredDocs.map((doc) => {
                        const checked = selectedDocSet.has(doc.id);
                        return (
                          <label
                            key={doc.id}
                            className="flex cursor-pointer items-start gap-2.5 rounded-md border border-transparent px-2 py-1.5 text-xs hover:border-border hover:bg-muted/40"
                          >
                            <Checkbox
                              checked={checked}
                              aria-label={`选择源文档 ${doc.title}`}
                              data-testid={`faq-gen-pick-doc-${doc.id}`}
                              onCheckedChange={() =>
                                handleToggleSourceDoc(doc.id)
                              }
                            />
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-foreground [overflow-wrap:anywhere]">
                                {doc.title}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {doc.spaceName ? `${doc.spaceName} · ` : ""}
                                {doc.locales.length > 0
                                  ? `语言：${doc.locales.join(" / ")}`
                                  : doc.id}
                              </div>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                  {docsNextCursor && (
                    <div className="pt-1 text-center">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={docsLoadingMore}
                        onClick={() => void loadMoreDocs()}
                      >
                        {docsLoadingMore ? "加载中…" : "加载更多文档"}
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3"
                  data-testid="faq-gen-selected-docs-summary"
                >
                  {selectedDocDetails.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                        <ConsoleIcon name="article" size={14} />
                        <span className="truncate">{doc.title}</span>
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {doc.locales.join(" / ") || doc.id}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {docsMissingLocale.length > 0 && (
                <Alert variant="info" role="status">
                  <ConsoleIcon name="info" size={15} />
                  <AlertDescription className="text-xs">
                    注意：
                    {docsMissingLocale
                      .map((d) => `「${d.title}」`)
                      .join("、")}{" "}
                    当前未包含「{locale}」语言变体，入队时将被服务端安全拦截。
                  </AlertDescription>
                </Alert>
              )}
            </div>

            {/* 语言、基线与数量上限 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <FormField id="faq-gen-locale" label="目标语言" required>
                {(control) => (
                  <Select value={locale} onValueChange={setLocale}>
                    <SelectTrigger
                      id={control.id}
                      data-testid="faq-gen-locale-select"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {localeOptions.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>

              <FormField id="faq-gen-basis" label="抽取内容基线" required>
                {(control) => (
                  <Select
                    value={basis}
                    onValueChange={(v) => setBasis(v as AiFaqDraftBasis)}
                  >
                    <SelectTrigger
                      id={control.id}
                      data-testid="faq-gen-basis-select"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="working_copy">
                        当前工作草稿 (working_copy)
                      </SelectItem>
                      <SelectItem value="approved_revision">
                        已批准修订 (approved_revision)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </FormField>

              <FormField id="faq-gen-max-items" label="生成数量上限 (1–15)">
                {(control) => (
                  <Select
                    value={String(maxItems)}
                    onValueChange={(v) => setMaxItems(Number(v))}
                  >
                    <SelectTrigger
                      id={control.id}
                      data-testid="faq-gen-max-items-select"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[3, 5, 6, 8, 10, 12, 15].map((n) => (
                        <SelectItem key={n} value={String(n)}>
                          最多 {n} 条 FAQ
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            </div>

            {/* 默认 FAQ 分类 */}
            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-foreground">
                默认 FAQ 分类（可选，0..N 个；可在下一步逐条微调）
              </Label>
              {categoriesError && (
                <p
                  role="status"
                  className="rounded-lg border border-warning-border bg-warning-surface px-2 py-1 text-xs text-warning-surface-foreground"
                >
                  {categoriesError}
                </p>
              )}
              {categoriesLoading ? (
                <p className="text-xs text-muted-foreground">正在加载分类…</p>
              ) : activeCategories.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  当前项目暂无可用 FAQ 分类，将生成为未分类草稿。
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {activeCategories.map((cat) => {
                    const active = defaultCategoryIds.includes(cat.categoryId);
                    return (
                      <Button
                        key={cat.categoryId}
                        type="button"
                        size="xs"
                        variant={active ? "secondary" : "outline"}
                        aria-pressed={active}
                        data-testid={`faq-gen-default-cat-${cat.categoryId}`}
                        onClick={() =>
                          handleToggleDefaultCategory(cat.categoryId)
                        }
                      >
                        <ConsoleIcon name="category" size={12} />
                        <span>{cat.name}</span>
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 补充指令 */}
            <FormField
              id="faq-gen-guidance"
              label={`补充生成指令（可选，${guidance.length}/${MAX_FAQ_GUIDANCE_LENGTH} 字符）`}
              description="例如：面向终端用户、侧重权限排查与操作前置条件。"
            >
              {(control) => (
                <Textarea
                  {...control}
                  value={guidance}
                  maxLength={MAX_FAQ_GUIDANCE_LENGTH}
                  rows={3}
                  placeholder="可选：填写目标受众、语言风格或重点提取方向…"
                  data-testid="faq-gen-guidance-input"
                  onChange={(e) => setGuidance(e.target.value)}
                />
              )}
            </FormField>
          </div>
        )}

        {/* Step 2: 异步任务进度 */}
        {step === "progress" && job && (
          <div className="space-y-3" data-testid="faq-gen-step-progress">
            {isRunning && (
              <TranslationProgressCard
                job={job}
                progressLabel="正在基于文档正文提取候选 FAQ"
                testId="faq-gen-progress-card"
                note="只读取目标基线的 KDoc V1 正文，绝不读取批注或评论；结果暂存后供您预览编辑。"
              />
            )}
            {job.status === "cancelled" && (
              <Alert variant="warning" role="status">
                <ConsoleIcon name="block" size={16} />
                <AlertDescription className="text-xs">
                  该 AI 生成任务已取消，未写入任何 FAQ
                  草稿。您可以修改参数后重新发起。
                </AlertDescription>
              </Alert>
            )}
            {job.status === "failed" && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="text-xs [overflow-wrap:anywhere]">
                  AI 生成失败：
                  {job.errorMessage ?? job.errorCode ?? "后台任务未完成"}
                  。请检查模型配置或调整源文档后重试。
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}

        {/* Step 3: 预览、勾选、行内编辑与关联开关 */}
        {step === "preview" && stagedPayload && (
          <div className="space-y-4" data-testid="faq-gen-step-preview">
            {(alreadyAppliedConflict || job?.appliedAt !== null) && (
              <Alert variant="info" role="status">
                <ConsoleIcon name="check_circle" size={16} />
                <AlertDescription className="flex flex-wrap items-center gap-2 text-xs">
                  <StatusBadge
                    tone="success"
                    data-testid="faq-gen-already-applied-badge"
                  >
                    已采纳
                  </StatusBadge>
                  <span>
                    该任务的结果已提交生成 FAQ
                    草稿，当前仅可只读查看，不可重复提交。
                  </span>
                </AlertDescription>
              </Alert>
            )}

            {stagedPayload.warnings.length > 0 && (
              <Alert
                variant="warning"
                role="alert"
                data-testid="faq-gen-warnings-alert"
              >
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription className="space-y-1 text-xs">
                  <div className="font-medium">源内容截断 / 处理提示</div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {stagedPayload.warnings.map((w, idx) => (
                      <li
                        key={`${w.code}-${idx}`}
                        className="[overflow-wrap:anywhere]"
                      >
                        {w.documentId && docTitleById.get(w.documentId)
                          ? `【${docTitleById.get(w.documentId)}】`
                          : ""}
                        {w.message}
                      </li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}

            {/* 批量控制条与关联源文档开关 */}
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={alreadyAppliedConflict || job?.appliedAt !== null}
                  onClick={() => handleSelectAllDrafts(true)}
                  data-testid="faq-gen-select-all-btn"
                >
                  全选 ({editableItems.length})
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={alreadyAppliedConflict || job?.appliedAt !== null}
                  onClick={() => handleSelectAllDrafts(false)}
                  data-testid="faq-gen-deselect-all-btn"
                >
                  取消全选
                </Button>
                <span className="text-xs text-muted-foreground tabular-nums">
                  目标语言：{stagedPayload.locale}
                  {stagedPayload.model ? ` · 模型：${stagedPayload.model}` : ""}
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <Switch
                  id="faq-gen-link-sources"
                  data-testid="faq-gen-link-sources-switch"
                  checked={linkSourceDocuments}
                  disabled={alreadyAppliedConflict || job?.appliedAt !== null}
                  onCheckedChange={setLinkSourceDocuments}
                />
                <Label
                  htmlFor="faq-gen-link-sources"
                  className="cursor-pointer text-xs text-foreground"
                >
                  关联源文档（在答案末尾附带文档链接）
                </Label>
              </div>
            </div>

            {/* 候选 FAQ 列表 */}
            <div className="max-h-[420px] space-y-3 overflow-y-auto pr-1">
              {editableItems.map((item, idx) => {
                const validation = itemValidations.get(item.draftKey);
                const readonly =
                  alreadyAppliedConflict || job?.appliedAt !== null;
                return (
                  <div
                    key={item.draftKey}
                    data-testid={`faq-draft-card-${item.draftKey}`}
                    className={`space-y-3 rounded-lg border p-3.5 transition-colors ${
                      item.selected
                        ? "border-primary/40 bg-card"
                        : "border-border bg-muted/20 opacity-75"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                        <Checkbox
                          checked={item.selected}
                          disabled={readonly}
                          aria-label={`采纳候选 FAQ #${idx + 1}`}
                          data-testid={`faq-draft-select-${item.draftKey}`}
                          onCheckedChange={(checked) =>
                            updateDraftItem(item.draftKey, (prev) => ({
                              ...prev,
                              selected: checked === true,
                            }))
                          }
                        />
                        <span>候选 #{idx + 1}</span>
                      </label>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.suggestedSourceDocumentIds.map((docId) => (
                          <Badge
                            key={docId}
                            variant="outline"
                            className="max-w-52 truncate text-[11px]"
                            title={docTitleById.get(docId) ?? docId}
                          >
                            <ConsoleIcon name="link" size={11} />
                            <span className="truncate">
                              {docTitleById.get(docId) ?? docId}
                            </span>
                          </Badge>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        <FormField
                          id={`faq-q-${item.draftKey}`}
                          label="问题（1–300 字符）"
                          required={item.selected}
                          error={validation?.questionError ?? undefined}
                        >
                          {(control) => (
                            <Input
                              {...control}
                              value={item.question}
                              disabled={readonly || !item.selected}
                              data-testid={`faq-draft-question-${item.draftKey}`}
                              onChange={(e) =>
                                updateDraftItem(item.draftKey, (prev) => ({
                                  ...prev,
                                  question: e.target.value,
                                }))
                              }
                            />
                          )}
                        </FormField>
                      </div>

                      <FormField
                        id={`faq-aud-${item.draftKey}`}
                        label="受众分类"
                      >
                        {(control) => (
                          <Select
                            value={item.audience}
                            disabled={readonly || !item.selected}
                            onValueChange={(value) =>
                              updateDraftItem(item.draftKey, (prev) => ({
                                ...prev,
                                audience: value as AiFaqAudience,
                              }))
                            }
                          >
                            <SelectTrigger
                              id={control.id}
                              data-testid={`faq-draft-audience-${item.draftKey}`}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {FAQ_AUDIENCE_OPTIONS.map((aud) => (
                                <SelectItem key={aud} value={aud}>
                                  {AUDIENCE_LABELS[aud] ?? aud}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </FormField>
                    </div>

                    <FormField
                      id={`faq-a-${item.draftKey}`}
                      label="答案内容（换行分隔段落；编辑后将按段落重建合法 KDoc）"
                      required={item.selected}
                      error={validation?.answerError ?? undefined}
                    >
                      {(control) => (
                        <Textarea
                          {...control}
                          rows={3}
                          value={item.answerText}
                          disabled={readonly || !item.selected}
                          data-testid={`faq-draft-answer-${item.draftKey}`}
                          onChange={(e) =>
                            updateDraftItem(item.draftKey, (prev) => ({
                              ...prev,
                              answerText: e.target.value,
                              answerEdited: true,
                            }))
                          }
                        />
                      )}
                    </FormField>

                    {activeCategories.length > 0 && (
                      <div className="space-y-1">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          所属分类（0..N）：
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {activeCategories.map((cat) => {
                            const selectedCat = item.categoryIds.includes(
                              cat.categoryId,
                            );
                            return (
                              <Button
                                key={cat.categoryId}
                                type="button"
                                size="xs"
                                variant={selectedCat ? "secondary" : "outline"}
                                aria-pressed={selectedCat}
                                disabled={readonly || !item.selected}
                                data-testid={`faq-draft-cat-${item.draftKey}-${cat.categoryId}`}
                                onClick={() =>
                                  updateDraftItem(item.draftKey, (prev) => ({
                                    ...prev,
                                    categoryIds: prev.categoryIds.includes(
                                      cat.categoryId,
                                    )
                                      ? prev.categoryIds.filter(
                                          (id) => id !== cat.categoryId,
                                        )
                                      : [...prev.categoryIds, cat.categoryId],
                                  }))
                                }
                              >
                                {cat.name}
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Step 4 / Committed: 创建成功反馈 */}
        {step === "committed" && commitResult && (
          <div className="space-y-3" data-testid="faq-gen-commit-success">
            <Alert variant="success" role="status" aria-live="polite">
              <ConsoleIcon name="check_circle" size={16} />
              <AlertDescription className="text-xs">
                已成功创建 {commitResult.items.length} 条 FAQ
                草稿（仅草稿状态，未生成
                Revision、未提交审核、未发布且不进入搜索索引）。
                {linkSourceDocuments
                  ? "每条答案末尾均已附加受控源文档引用链接。"
                  : ""}
              </AlertDescription>
            </Alert>

            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {commitResult.items.map((created) => (
                <div
                  key={created.faqId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-3 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-medium text-foreground [overflow-wrap:anywhere]">
                      Q: {created.question}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      <StatusBadge tone="warning" dot>
                        草稿
                      </StatusBadge>
                      <Badge variant="outline">{created.locale}</Badge>
                      <Badge variant="outline">
                        {AUDIENCE_LABELS[created.audience] ?? created.audience}
                      </Badge>
                    </div>
                  </div>

                  {onNavigateFaqEditor && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid={`open-created-faq-${created.faqId}`}
                      onClick={() => {
                        onClose();
                        onNavigateFaqEditor(created.faqId, created.locale);
                      }}
                    >
                      <ConsoleIcon name="open_in_new" size={12} />
                      打开编辑器
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </ModalDialog>
  );
};
