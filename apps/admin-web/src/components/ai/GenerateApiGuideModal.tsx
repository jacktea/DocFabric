import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { KdocEditor } from "@docfabric/kdoc-editor";
import {
  createAttachmentDisplayRef,
  createImageDisplayRef,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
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
  Textarea,
  toast,
} from "@docfabric/ui";
import { createPreviewHost } from "../../editor/previewHost.ts";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import {
  AiCrossEntityError,
  type AiCrossEntityService,
  type AiFaqAudience,
  type AiGuideStyle,
  type CommitAiApiGuideResult,
  type StagedApiGuidePayload,
  parseApiGuideResultPayload,
} from "../../services/aiCrossEntityService.ts";
import type { AiJob } from "../../services/aiService.ts";
import type { ApiDefinitionContract } from "../../services/apiContractTypes.ts";
import type { ApiDefinitionService } from "../../services/apiDefinitionService.ts";
import {
  HttpAssetService,
  type AssetService,
} from "../../services/assetService.ts";
import { contentSlugHint } from "../../services/contentSlug.ts";
import {
  HttpSnippetService,
  type SnippetService,
} from "../../services/snippetService.ts";
import type { SpaceService } from "../../services/spaceService.ts";
import type { Project, SpaceItem, SpaceTreeNodeItem } from "../../types.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import { randomId } from "../../utils/randomId.ts";
import { MethodBadge } from "../api/ApiContractOperationsTab.tsx";
import { LOCALE_PRESETS } from "../common/localeCatalog.ts";
import { TranslationProgressCard } from "../editor/TranslationProgressCard.tsx";
import {
  FormField,
  HelpTip,
  ModalDialog,
  StatusBadge,
} from "../patterns/index.ts";
import { AUDIENCE_LABELS } from "../sites/siteAccess.ts";
import {
  GUIDE_AUDIENCE_OPTIONS,
  GUIDE_STYLE_OPTIONS,
  MAX_GUIDE_GUIDANCE_LENGTH,
  MAX_GUIDE_OPERATIONS,
  MAX_GUIDE_TITLE_LENGTH,
  buildCommitApiGuidePayload,
  buildGenerateApiGuidePayload,
  buildGuideParentOptions,
  extractSelectableContractOperations,
  filterContractOperations,
  filterEditableActiveSpaces,
  resolveApiRefFromContract,
  validateGuideCommitInput,
  validateGuideOperationSelection,
} from "./apiGuideGenerationModel.ts";
import {
  demoServices,
  demoServicesReady,
} from "../../services/demoServices.ts";

const ROOT_PARENT_VALUE = "__space_root__";

export interface GenerateApiGuideModalProps {
  projectId: string;
  projectName?: string;
  projectRole?: Project["role"];
  apiDefinitionId: string;
  apiDefinitionName?: string;
  revision: number;
  defaultLocale?: string;
  initialSpaces?: SpaceItem[];
  initialContract?: ApiDefinitionContract | null;
  initialJob?: AiJob | null;
  aiCrossEntityService: AiCrossEntityService;
  apiDefinitionService: ApiDefinitionService;
  spaceService: SpaceService;
  assetService?: AssetService;
  snippetService?: SnippetService;
  demo?: boolean;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onJobUpdated?: (job: AiJob) => void;
  onCommitted?: (result: CommitAiApiGuideResult) => void;
  onNavigateDocumentEditor?: (result: CommitAiApiGuideResult) => void;
}

type ModalStep = "configure" | "progress" | "preview" | "committed";

function initialStepForJob(job: AiJob | null | undefined): ModalStep {
  if (!job) return "configure";
  if (job.status === "queued" || job.status === "running") return "progress";
  if (
    job.status === "succeeded" &&
    parseApiGuideResultPayload(job.resultPayload)
  ) {
    return "preview";
  }
  return "progress";
}

function warningTitle(code: string): string {
  switch (code) {
    case "contract_truncated":
      return "契约已按操作边界截断";
    case "invalid_api_ref_stripped":
      return "已剥离非法 apiRef 引用";
    default:
      return "生成提示";
  }
}

export const GenerateApiGuideModal: React.FC<GenerateApiGuideModalProps> = ({
  projectId,
  projectName,
  projectRole,
  apiDefinitionId,
  apiDefinitionName,
  revision,
  defaultLocale = "zh-CN",
  initialSpaces,
  initialContract = null,
  initialJob = null,
  aiCrossEntityService,
  apiDefinitionService,
  spaceService,
  assetService,
  snippetService,
  demo = false,
  fallbackFocusRef,
  fallbackFocusElement,
  onClose,
  onJobUpdated,
  onCommitted,
  onNavigateDocumentEditor,
}) => {
  const [job, setJob] = useState<AiJob | null>(initialJob);
  const [step, setStep] = useState<ModalStep>(() =>
    initialStepForJob(initialJob),
  );

  // 目标知识空间与树父节点
  const [spaces, setSpaces] = useState<SpaceItem[]>(initialSpaces ?? []);
  const [spacesError, setSpacesError] = useState<string | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [spacesLoading, setSpacesLoading] = useState(!initialSpaces);
  const editableSpaces = useMemo(
    () => filterEditableActiveSpaces(spaces, { projectRole, demo }),
    [spaces, projectRole, demo],
  );

  const [targetSpaceId, setTargetSpaceId] = useState<string>(() => {
    const fromJob =
      typeof initialJob?.inputPayload?.targetSpaceId === "string"
        ? initialJob.inputPayload.targetSpaceId
        : "";
    if (fromJob) return fromJob;
    const pre = filterEditableActiveSpaces(initialSpaces ?? [], {
      projectRole,
      demo,
    });
    return pre[0]?.id ?? "";
  });
  const [parentNodeId, setParentNodeId] = useState<string | null>(() => {
    const fromJob = initialJob?.inputPayload?.parentNodeId;
    return typeof fromJob === "string" && fromJob.trim() ? fromJob : null;
  });
  const [treeNodes, setTreeNodes] = useState<SpaceTreeNodeItem[]>([]);
  const [treeLoading, setTreeLoading] = useState(false);

  // Step 1 配置状态
  const [contract, setContract] = useState<ApiDefinitionContract | null>(
    initialContract,
  );
  const [contractLoading, setContractLoading] = useState(!initialContract);
  const [contractError, setContractError] = useState("");
  const [opSearch, setOpSearch] = useState("");
  const [selectedOpIds, setSelectedOpIds] = useState<string[]>(() => {
    const raw = initialJob?.inputPayload?.operationIds;
    return Array.isArray(raw)
      ? raw.filter((v): v is string => typeof v === "string")
      : [];
  });
  const [opLimitHint, setOpLimitHint] = useState("");
  const [locale, setLocale] = useState<string>(() => {
    const jobLocale =
      typeof initialJob?.inputPayload?.locale === "string"
        ? initialJob.inputPayload.locale
        : null;
    return jobLocale || defaultLocale || "zh-CN";
  });
  const [guideStyle, setGuideStyle] = useState<AiGuideStyle>(() => {
    const raw = initialJob?.inputPayload?.guideStyle;
    if (
      raw === "integration" ||
      raw === "reference_overview" ||
      raw === "quickstart"
    ) {
      return raw;
    }
    return "quickstart";
  });
  const [guidance, setGuidance] = useState("");

  // 请求 / 提交状态
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState("");
  const [slugServerError, setSlugServerError] = useState("");
  const [alreadyAppliedConflict, setAlreadyAppliedConflict] = useState(
    Boolean(initialJob?.appliedAt),
  );

  // Step 3 预览与元数据微调状态
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [audience, setAudience] = useState<AiFaqAudience>("Public");
  const [commitResult, setCommitResult] =
    useState<CommitAiApiGuideResult | null>(null);

  const enqueueKeyRef = useRef<{ body: string; key: string } | null>(null);
  const commitKeyRef = useRef<{ body: string; key: string } | null>(null);
  const hydratedJobKeyRef = useRef<string | null>(null);
  const onJobUpdatedRef = useRef(onJobUpdated);
  onJobUpdatedRef.current = onJobUpdated;

  const stagedPayload: StagedApiGuidePayload | null = useMemo(() => {
    if (!job || job.status !== "succeeded") return null;
    return parseApiGuideResultPayload(job.resultPayload);
  }, [job]);

  const effectiveRevision = stagedPayload?.sourceRevision ?? revision;

  // 加载可写知识空间列表
  useEffect(() => {
    let live = true;
    setSpacesError(null);
    setSpacesLoading(true);
    void spaceService
      .listSpaces(projectId, { status: "active" })
      .then((res) => {
        if (!live) return;
        setSpaces(res.spaces);
      })
      .catch((failure: unknown) => {
        if (!live) return;
        if (initialSpaces) setSpaces(initialSpaces);
        else setSpaces([]);
        setSpacesError(optionalLoadFailure(failure, "可写知识空间") ?? null);
      })
      .finally(() => {
        if (live) setSpacesLoading(false);
      });
    return () => {
      live = false;
    };
  }, [initialSpaces, projectId, spaceService]);

  // 确保 targetSpaceId 默认指向一个有效的未归档可写空间
  useEffect(() => {
    if (editableSpaces.length === 0) return;
    if (!targetSpaceId || !editableSpaces.some((s) => s.id === targetSpaceId)) {
      const preferred =
        editableSpaces.find((s) => s.id === "space-dev-knowledge") ??
        editableSpaces[0];
      if (preferred) {
        setTargetSpaceId(preferred.id);
        setParentNodeId(null);
        if (!initialJob && preferred.defaultLocale) {
          setLocale(preferred.defaultLocale);
        }
      }
    }
  }, [editableSpaces, initialJob, targetSpaceId]);

  // 加载所选 Space 树节点供 parentNodeId 选择
  useEffect(() => {
    if (!targetSpaceId) {
      setTreeNodes([]);
      return;
    }
    let live = true;
    const controller = new AbortController();
    setTreeError(null);
    setTreeLoading(true);
    void spaceService
      .getSpaceTree(targetSpaceId, undefined, controller.signal)
      .then((tree) => {
        if (!live) return;
        setTreeNodes(tree.nodes);
      })
      .catch((failure: unknown) => {
        if (!live || controller.signal.aborted) return;
        setTreeNodes([]);
        setTreeError(optionalLoadFailure(failure, "目标空间目录树") ?? null);
      })
      .finally(() => {
        if (live) setTreeLoading(false);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [spaceService, targetSpaceId]);

  const parentOptions = useMemo(
    () => buildGuideParentOptions(treeNodes),
    [treeNodes],
  );

  useEffect(() => {
    if (
      parentNodeId &&
      !treeLoading &&
      treeNodes.length > 0 &&
      !parentOptions.some((o) => o.nodeId === parentNodeId)
    ) {
      setParentNodeId(null);
    }
  }, [parentNodeId, parentOptions, treeLoading, treeNodes.length]);

  // 加载精确 Revision 的规范化契约（用于操作多选与 apiRef 端点卡片解析）
  useEffect(() => {
    if (
      initialContract &&
      initialContract.apiDefinitionId === apiDefinitionId &&
      initialContract.revision === effectiveRevision
    ) {
      setContract(initialContract);
      setContractLoading(false);
      setContractError("");
      return;
    }
    let live = true;
    setContractLoading(true);
    setContractError("");
    void apiDefinitionService
      .getApiDefinitionContract(apiDefinitionId, effectiveRevision)
      .then((loaded) => {
        if (!live) return;
        setContract(loaded);
      })
      .catch((err) => {
        if (!live) return;
        setContract(null);
        setContractError(
          err instanceof Error ? err.message : "加载 API 契约操作列表失败",
        );
      })
      .finally(() => {
        if (live) setContractLoading(false);
      });
    return () => {
      live = false;
    };
  }, [
    apiDefinitionId,
    apiDefinitionService,
    effectiveRevision,
    initialContract,
  ]);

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

  // 任务成功完成时初始化 Step 3 预览表单状态
  useEffect(() => {
    if (!job || job.status !== "succeeded" || !stagedPayload) return;
    const hydrationKey = `${job.jobId}:${job.updatedAt}`;
    if (hydratedJobKeyRef.current !== hydrationKey) {
      hydratedJobKeyRef.current = hydrationKey;
      setTitle((prev) => prev || stagedPayload.title);
      setSlug((prev) => prev || stagedPayload.suggestedSlug);
      if (stagedPayload.targetSpaceId) {
        setTargetSpaceId(stagedPayload.targetSpaceId);
      }
      setParentNodeId(stagedPayload.parentNodeId);
      if (job.appliedAt !== null) {
        setAlreadyAppliedConflict(true);
      }
    }
    if (step === "progress") {
      setStep("preview");
    }
  }, [job, stagedPayload, step]);

  const selectableOps = useMemo(
    () => extractSelectableContractOperations(contract),
    [contract],
  );
  const filteredOps = useMemo(
    () => filterContractOperations(selectableOps, opSearch),
    [opSearch, selectableOps],
  );
  const selectedOpSet = useMemo(() => new Set(selectedOpIds), [selectedOpIds]);
  const opSelectionValidation = useMemo(
    () => validateGuideOperationSelection(selectedOpIds),
    [selectedOpIds],
  );

  const localeOptions = useMemo(() => {
    const known = new Map<string, string>();
    for (const preset of LOCALE_PRESETS) {
      known.set(preset.value, preset.label);
    }
    if (defaultLocale && !known.has(defaultLocale)) {
      known.set(defaultLocale, defaultLocale);
    }
    for (const s of editableSpaces) {
      if (s.defaultLocale && !known.has(s.defaultLocale)) {
        known.set(s.defaultLocale, s.defaultLocale);
      }
    }
    return [...known.entries()].map(([value, label]) => ({ value, label }));
  }, [defaultLocale, editableSpaces]);

  const handleToggleOperation = (operationId: string) => {
    setError("");
    if (selectedOpSet.has(operationId)) {
      setOpLimitHint("");
      setSelectedOpIds((prev) => prev.filter((id) => id !== operationId));
      return;
    }
    if (selectedOpIds.length >= MAX_GUIDE_OPERATIONS) {
      setOpLimitHint(
        `单次最多选择 ${MAX_GUIDE_OPERATIONS} 个操作，请先取消其他操作后再添加。`,
      );
      return;
    }
    setOpLimitHint("");
    setSelectedOpIds((prev) => [...prev, operationId]);
  };

  const handleStartGeneration = async () => {
    if (
      submitting ||
      !targetSpaceId ||
      !locale.trim() ||
      !opSelectionValidation.valid
    ) {
      return;
    }
    const trimmedGuidance = guidance.trim();
    if (trimmedGuidance.length > MAX_GUIDE_GUIDANCE_LENGTH) {
      setError(`补充指令长度不能超过 ${MAX_GUIDE_GUIDANCE_LENGTH} 个字符。`);
      return;
    }

    const payload = buildGenerateApiGuidePayload({
      targetSpaceId,
      parentNodeId,
      locale,
      operationIds: opSelectionValidation.uniqueIds,
      guideStyle,
      guidance: trimmedGuidance,
    });
    const serialized = JSON.stringify(payload);
    if (!enqueueKeyRef.current || enqueueKeyRef.current.body !== serialized) {
      enqueueKeyRef.current = { body: serialized, key: randomId() };
    }

    setSubmitting(true);
    setError("");
    setSlugServerError("");
    setAlreadyAppliedConflict(false);
    setCommitResult(null);
    setTitle("");
    setSlug("");
    hydratedJobKeyRef.current = null;
    try {
      const created = await aiCrossEntityService.generateApiDefinitionGuide(
        apiDefinitionId,
        revision,
        payload,
        enqueueKeyRef.current.key,
      );
      enqueueKeyRef.current = null;
      setJob(created);
      onJobUpdated?.(created);
      setStep("progress");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "启动 API 入门指南生成任务失败。",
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

  const commitValidation = useMemo(
    () => validateGuideCommitInput({ title, slug, targetSpaceId }),
    [slug, targetSpaceId, title],
  );

  const handleCommit = async () => {
    if (
      !job ||
      !stagedPayload ||
      committing ||
      alreadyAppliedConflict ||
      job.appliedAt !== null ||
      !commitValidation.valid
    ) {
      return;
    }

    const payload = buildCommitApiGuidePayload({
      title,
      slug,
      audience,
      targetSpaceId,
      parentNodeId,
      staged: stagedPayload,
    });
    const serialized = JSON.stringify(payload);
    if (!commitKeyRef.current || commitKeyRef.current.body !== serialized) {
      commitKeyRef.current = { body: serialized, key: randomId() };
    }

    setCommitting(true);
    setError("");
    setSlugServerError("");
    try {
      const result = await aiCrossEntityService.commitAiApiGuideJob(
        job.jobId,
        payload,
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
      notifyNavCountsChanged("documents", "spaces");
      toast.success(`已创建入门指南文档草稿「${result.title}」`);
      onCommitted?.(result);
      if (onNavigateDocumentEditor) {
        onClose();
        onNavigateDocumentEditor(result);
        return;
      }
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
      } else if (
        err instanceof AiCrossEntityError &&
        err.status === 422 &&
        err.errors?.some(
          (entry) => entry.code === "slug_taken" || entry.pointer === "/slug",
        )
      ) {
        setSlugServerError(err.message);
      }
      setError(
        err instanceof Error
          ? err.message
          : "创建入门指南文档草稿失败，请重试。",
      );
    } finally {
      setCommitting(false);
    }
  };

  // KDoc V1 只读预览宿主（支持真实解析 apiRef 端点卡片）
  // P8 评审修复：fallback 只在演示会话读 fixture；真实会话回退到 HTTP 服务。
  // useMemo 工厂在首次渲染必然执行，不能无守卫地调用 demoServices()。
  const fallbackAssetService = useMemo<AssetService>(
    () =>
      demoServicesReady() ? demoServices().asset() : new HttpAssetService(),
    [],
  );
  const effectiveAssetService = assetService ?? fallbackAssetService;
  const fallbackImageDisplay = useMemo(
    () => createImageDisplayRef(effectiveAssetService),
    [effectiveAssetService],
  );
  const fallbackAttachmentDisplay = useMemo(
    () => createAttachmentDisplayRef(effectiveAssetService),
    [effectiveAssetService],
  );
  const fallbackSnippetService = useMemo<SnippetService>(
    () =>
      snippetService ??
      (demoServicesReady()
        ? demoServices().snippet()
        : new HttpSnippetService()),
    [snippetService],
  );
  const previewHost = useMemo<KdocPreviewHostRef>(
    () => ({
      current: {
        ...createPreviewHost({
          locale: stagedPayload?.locale ?? locale,
          projectId,
          assetService: effectiveAssetService,
          snippetService: fallbackSnippetService,
        }),
        apiRefs: {
          resolve: (refApiId, opId) =>
            resolveApiRefFromContract(
              contract,
              refApiId,
              opId,
              apiDefinitionName,
            ),
        },
      },
    }),
    [
      apiDefinitionName,
      contract,
      effectiveAssetService,
      fallbackSnippetService,
      locale,
      projectId,
      stagedPayload?.locale,
    ],
  );

  const previewTiptap = useMemo(
    () => (stagedPayload ? kdocToTiptap(stagedPayload.body) : null),
    [stagedPayload],
  );

  const isRunning =
    job !== null && (job.status === "queued" || job.status === "running");
  const isTerminalFailedOrCancelled =
    job !== null && (job.status === "failed" || job.status === "cancelled");
  const modalSize = step === "preview" || step === "committed" ? "4xl" : "lg";
  const activeStepNum = step === "configure" ? 1 : step === "progress" ? 2 : 3;

  const stepItems: Array<{ id: ModalStep; num: number; label: string }> = [
    { id: "configure", num: 1, label: "配置修订与操作" },
    { id: "progress", num: 2, label: "后台生成进度" },
    { id: "preview", num: 3, label: "结构化预览并建文" },
  ];

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  return (
    <ModalDialog
      label="OpenAPI AI 生成入门指南"
      title={
        step === "committed"
          ? "入门指南草稿已创建"
          : step === "preview"
            ? "预览入门指南并创建文档草稿"
            : step === "progress"
              ? "正在生成 OpenAPI 入门指南"
              : "AI 生成 OpenAPI 入门指南"
      }
      titleAction={
        <HelpTip
          label="查看入门指南生成说明"
          side="bottom"
          content={
            projectName
              ? `锁定「${projectName}」API 修订 #${effectiveRevision} 契约生成结构化指南；生成后需人工预览确认才会新建文档草稿，绝不覆盖已有草稿或自动发布。`
              : `锁定 API 修订 #${effectiveRevision} 契约生成结构化指南；生成后需人工预览确认才会新建文档草稿，绝不覆盖已有草稿或自动发布。`
          }
        />
      }
      layout="panel"
      size={modalSize}
      fallbackFocusRef={fallbackFocusRef}
      fallbackFocusElement={fallbackFocusElement}
      onClose={handleClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-muted-foreground">
            {step === "preview" && stagedPayload
              ? `来源修订 #${stagedPayload.sourceRevision} · 引用 ${stagedPayload.referencedOperationIds.length} 个端点`
              : `锁定修订 #${effectiveRevision}`}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {step === "committed" && commitResult ? (
              <>
                {onNavigateDocumentEditor && (
                  <Button
                    type="button"
                    data-testid="guide-gen-goto-editor-btn"
                    onClick={() => {
                      onClose();
                      onNavigateDocumentEditor(commitResult);
                    }}
                  >
                    <ConsoleIcon name="open_in_new" size={14} />
                    打开新文档编辑器
                  </Button>
                )}
                <Button type="button" variant="outline" onClick={handleClose}>
                  完成
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleClose}
                  disabled={submitting || committing}
                >
                  {step === "preview" ? "暂不提交" : "取消"}
                </Button>

                {step === "configure" && (
                  <Button
                    type="button"
                    data-testid="guide-gen-start-btn"
                    disabled={
                      submitting ||
                      spacesLoading ||
                      editableSpaces.length === 0 ||
                      !targetSpaceId ||
                      !locale.trim() ||
                      !opSelectionValidation.valid ||
                      guidance.trim().length > MAX_GUIDE_GUIDANCE_LENGTH
                    }
                    onClick={() => void handleStartGeneration()}
                  >
                    <ConsoleIcon name="snippet" size={14} />
                    {submitting ? "正在入队…" : "开始生成入门指南"}
                  </Button>
                )}

                {step === "progress" && isRunning && (
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="guide-gen-cancel-btn"
                    disabled={cancelling}
                    onClick={() => void handleCancelJob()}
                  >
                    {cancelling ? "正在取消…" : "取消任务"}
                  </Button>
                )}

                {step === "progress" && isTerminalFailedOrCancelled && (
                  <Button
                    type="button"
                    data-testid="guide-gen-retry-btn"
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
                      data-testid="guide-gen-commit-btn"
                      disabled={committing || !commitValidation.valid}
                      onClick={() => void handleCommit()}
                    >
                      <ConsoleIcon name="check" size={14} />
                      {committing ? "正在创建…" : "创建为文档草稿"}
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
          data-testid="guide-gen-steps"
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
                ? "guide-gen-409-alert"
                : "guide-gen-error-alert"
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

        {/* Step 1: 配置锁定修订、目标空间/位置、风格与操作子集 */}
        {step === "configure" && (
          <div className="space-y-4" data-testid="guide-gen-step-configure">
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-xs"
              data-testid="guide-gen-locked-revision"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ConsoleIcon name="api" size={15} className="text-primary" />
                <span className="font-medium text-foreground">
                  {apiDefinitionName || apiDefinitionId}
                </span>
                <Badge variant="outline" className="font-mono text-[11px]">
                  {apiDefinitionId}
                </Badge>
              </div>
              <StatusBadge tone="info" className="font-mono">
                锁定修订 #{effectiveRevision}
              </StatusBadge>
            </div>

            {spacesError && (
              <Alert variant="warning" role="status">
                <AlertDescription className="text-xs">
                  {spacesError}
                </AlertDescription>
              </Alert>
            )}
            {editableSpaces.length === 0 && !spacesLoading ? (
              <Alert variant="warning" role="alert">
                <ConsoleIcon name="lock" size={15} />
                <AlertDescription className="text-xs">
                  当前项目下暂无处于活跃态且具备编辑权限的知识空间，无法发起生成。
                </AlertDescription>
              </Alert>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField id="guide-gen-space" label="目标知识空间" required>
                  {(control) => (
                    <Select
                      value={targetSpaceId}
                      onValueChange={(nextSpace) => {
                        setTargetSpaceId(nextSpace);
                        setParentNodeId(null);
                      }}
                      disabled={spacesLoading || editableSpaces.length === 0}
                    >
                      <SelectTrigger
                        id={control.id}
                        data-testid="guide-gen-space-select"
                      >
                        <SelectValue placeholder="选择未归档可写空间" />
                      </SelectTrigger>
                      <SelectContent>
                        {editableSpaces.map((sp) => (
                          <SelectItem key={sp.id} value={sp.id}>
                            {sp.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>

                <FormField
                  id="guide-gen-parent"
                  label="目标目录位置（可选父节点）"
                >
                  {(control) => (
                    <>
                      {treeError && (
                        <p
                          role="status"
                          className="mb-1 text-xs text-warning-surface-foreground"
                        >
                          {treeError}
                        </p>
                      )}
                      <Select
                        value={parentNodeId ?? ROOT_PARENT_VALUE}
                        onValueChange={(v) =>
                          setParentNodeId(v === ROOT_PARENT_VALUE ? null : v)
                        }
                        disabled={!targetSpaceId || treeLoading}
                      >
                        <SelectTrigger
                          id={control.id}
                          data-testid="guide-gen-parent-select"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ROOT_PARENT_VALUE}>
                            知识空间根目录
                          </SelectItem>
                          {parentOptions.map((opt) => (
                            <SelectItem key={opt.nodeId} value={opt.nodeId}>
                              {`${"· ".repeat(Math.max(0, opt.depth - 1))}${opt.kind === "folder" ? "[目录] " : "[文档] "}${opt.label}`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </>
                  )}
                </FormField>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField id="guide-gen-locale" label="目标语言" required>
                {(control) => (
                  <Select value={locale} onValueChange={setLocale}>
                    <SelectTrigger
                      id={control.id}
                      data-testid="guide-gen-locale-select"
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

              <FormField id="guide-gen-style" label="指南写作风格" required>
                {(control) => (
                  <Select
                    value={guideStyle}
                    onValueChange={(v) => setGuideStyle(v as AiGuideStyle)}
                  >
                    <SelectTrigger
                      id={control.id}
                      data-testid="guide-gen-style-select"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {GUIDE_STYLE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            </div>

            <p className="text-[11px] text-muted-foreground">
              {
                GUIDE_STYLE_OPTIONS.find((opt) => opt.value === guideStyle)
                  ?.description
              }
            </p>

            {/* 可选操作子集多选（1..30 个） */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs font-medium text-foreground">
                  聚焦操作子集（可选，最多 {MAX_GUIDE_OPERATIONS}{" "}
                  个；不选则自动选取核心操作）
                </Label>
                <div className="flex items-center gap-2">
                  {selectedOpIds.length > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid="guide-gen-clear-ops-btn"
                      onClick={() => {
                        setSelectedOpIds([]);
                        setOpLimitHint("");
                      }}
                    >
                      清空已选
                    </Button>
                  )}
                  <StatusBadge
                    tone={
                      !opSelectionValidation.valid
                        ? "warning"
                        : selectedOpIds.length > 0
                          ? "info"
                          : "neutral"
                    }
                  >
                    {selectedOpIds.length > 0
                      ? `已选 ${selectedOpIds.length} / ${MAX_GUIDE_OPERATIONS}`
                      : "自动选取核心操作"}
                  </StatusBadge>
                </div>
              </div>

              {(opLimitHint || !opSelectionValidation.valid) && (
                <Alert
                  variant="warning"
                  role="alert"
                  data-testid="guide-gen-max-ops-alert"
                >
                  <ConsoleIcon name="warning" size={15} />
                  <AlertDescription className="text-xs">
                    {opLimitHint || opSelectionValidation.error}
                  </AlertDescription>
                </Alert>
              )}

              <div className="space-y-2 rounded-lg border border-border p-3">
                <Input
                  value={opSearch}
                  onChange={(e) => setOpSearch(e.target.value)}
                  placeholder="按 operationId、路径、方法、Tag 或摘要筛选…"
                  aria-label="筛选 API 操作"
                  data-testid="guide-gen-op-search"
                />
                {contractError && (
                  <Alert variant="warning" role="status">
                    <ConsoleIcon name="warning" size={14} />
                    <AlertDescription className="text-xs">
                      {contractError}
                      （仍可留空操作子集，由服务端自动抽取核心端点）
                    </AlertDescription>
                  </Alert>
                )}
                <div
                  className="max-h-48 space-y-1 overflow-y-auto pr-1"
                  tabIndex={0}
                  role="group"
                  aria-label="可选 API 操作列表"
                >
                  {contractLoading ? (
                    <p className="py-4 text-center text-xs text-muted-foreground">
                      正在加载修订 #{effectiveRevision} 操作列表…
                    </p>
                  ) : filteredOps.length === 0 ? (
                    <p className="py-4 text-center text-xs text-muted-foreground">
                      {selectableOps.length === 0
                        ? "当前修订暂无声明 operationId 的操作，将由服务端自动生成概览。"
                        : "未找到匹配的 API 操作。"}
                    </p>
                  ) : (
                    filteredOps.map((op) => {
                      const checked = selectedOpSet.has(op.operationId);
                      return (
                        <label
                          key={op.operationId}
                          className="flex cursor-pointer items-start gap-2.5 rounded-md border border-transparent px-2 py-1.5 text-xs hover:border-border hover:bg-muted/40"
                        >
                          <Checkbox
                            checked={checked}
                            aria-label={`选择操作 ${op.method} ${op.path} (${op.operationId})`}
                            data-testid={`guide-gen-pick-op-${op.operationId}`}
                            onCheckedChange={() =>
                              handleToggleOperation(op.operationId)
                            }
                          />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <MethodBadge method={op.method} />
                              <code className="font-mono text-[11px] text-foreground [overflow-wrap:anywhere]">
                                {op.path}
                              </code>
                              <Badge
                                variant="outline"
                                className="font-mono text-[10px]"
                              >
                                {op.operationId}
                              </Badge>
                              {op.deprecated && (
                                <StatusBadge tone="warning">已弃用</StatusBadge>
                              )}
                            </div>
                            {op.summary && (
                              <div className="text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
                                {op.summary}
                              </div>
                            )}
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            <FormField
              id="guide-gen-guidance"
              label={`补充生成指令（可选，${guidance.length}/${MAX_GUIDE_GUIDANCE_LENGTH} 字符）`}
            >
              {(control) => (
                <Textarea
                  id={control.id}
                  rows={2}
                  maxLength={MAX_GUIDE_GUIDANCE_LENGTH}
                  value={guidance}
                  data-testid="guide-gen-guidance-input"
                  placeholder="例如：优先说明 OAuth2 鉴权步骤，并给出错误码排查建议…"
                  onChange={(e) => setGuidance(e.target.value)}
                />
              )}
            </FormField>
          </div>
        )}

        {/* Step 2: 后台生成进度 */}
        {step === "progress" && job && (
          <div className="space-y-3" data-testid="guide-gen-step-progress">
            {isRunning && (
              <TranslationProgressCard
                job={job}
                progressLabel="AI 入门指南生成进度"
                testId="guide-gen-progress-card"
                note="正在分析 OpenAPI 规范化契约并生成受控 KDoc V1 指南（白名单校验 apiRef 节点）；取消后不会创建任何文档。"
              />
            )}

            {job.status === "failed" && (
              <Alert
                variant="destructive"
                role="alert"
                data-testid="guide-gen-failed-alert"
              >
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="text-xs [overflow-wrap:anywhere]">
                  任务失败（{job.errorCode || "ERROR"}）：
                  {job.errorMessage || "模型生成未成功，请返回调整参数后重试。"}
                </AlertDescription>
              </Alert>
            )}

            {job.status === "cancelled" && (
              <Alert
                variant="warning"
                role="status"
                data-testid="guide-gen-cancelled-alert"
              >
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription className="text-xs">
                  该入门指南生成任务已取消，未创建任何文档或草稿。
                </AlertDescription>
              </Alert>
            )}

            {job.status === "succeeded" && !stagedPayload && (
              <Alert variant="warning" role="alert">
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription className="text-xs">
                  任务已完成但未返回可预览的指南载荷，请返回重新生成。
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}

        {/* Step 3: 告警展示 + KDoc 结构化只读预览 + 元数据/目标位置微调 */}
        {step === "preview" && stagedPayload && (
          <div className="space-y-4" data-testid="guide-gen-step-preview">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone="info" className="font-mono">
                  修订 #{stagedPayload.sourceRevision}
                </StatusBadge>
                <Badge variant="outline">{stagedPayload.locale}</Badge>
                <Badge variant="outline">{stagedPayload.guideStyle}</Badge>
                {stagedPayload.model && (
                  <span className="text-[11px] text-muted-foreground">
                    模型：{stagedPayload.model}
                  </span>
                )}
              </div>
              {(alreadyAppliedConflict || job?.appliedAt !== null) && (
                <StatusBadge
                  tone="success"
                  data-testid="guide-gen-already-applied-badge"
                >
                  已采纳
                </StatusBadge>
              )}
            </div>

            {stagedPayload.warnings.length > 0 && (
              <div
                className="space-y-2"
                data-testid="guide-gen-warnings-banner"
                role="region"
                aria-label="生成告警"
              >
                {stagedPayload.warnings.map((w, idx) => (
                  <Alert
                    key={`${w.code}-${idx}`}
                    variant="warning"
                    role="status"
                    data-testid={`guide-gen-warning-${w.code}`}
                  >
                    <ConsoleIcon name="warning" size={15} />
                    <AlertDescription className="text-xs [overflow-wrap:anywhere]">
                      <span className="font-medium">
                        {warningTitle(w.code)}：
                      </span>
                      {w.message}
                    </AlertDescription>
                  </Alert>
                ))}
              </div>
            )}

            {/* 结构化 KDoc 只读预览（含 apiRef 端点卡片） */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs font-medium text-foreground">
                  结构化 KDoc V1 正文预览（只读）
                </Label>
                <span className="text-[11px] text-muted-foreground">
                  包含 {stagedPayload.referencedOperationIds.length} 个白名单
                  apiRef 引用
                </span>
              </div>
              <div
                className="max-h-72 overflow-y-auto rounded-lg border border-border bg-surface p-4"
                tabIndex={0}
                role="region"
                aria-label="入门指南正文只读预览"
                data-testid="guide-gen-kdoc-preview"
              >
                {previewTiptap?.ok ? (
                  <KdocEditor
                    value={previewTiptap.value}
                    editable={false}
                    mode="preview"
                    imageSourceMode="asset-only"
                    chrome={{ toc: false }}
                    ariaLabel="入门指南正文只读预览"
                    locale={stagedPayload.locale}
                    imageDisplay={fallbackImageDisplay}
                    attachmentDisplay={fallbackAttachmentDisplay}
                    previewHost={previewHost}
                  />
                ) : (
                  <Alert variant="destructive" role="alert">
                    <ConsoleIcon name="error" size={15} />
                    <AlertDescription className="text-xs">
                      暂存正文未通过 KDoc V1 结构校验，无法预览或提交。
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            </div>

            {/* 文档标题 / Slug / 受众 / 目标空间与父节点微调 */}
            <div className="space-y-3 rounded-lg border border-border bg-card p-3.5">
              <div className="text-xs font-medium text-foreground">
                新建文档草稿参数（仅新建草稿，不覆盖已有文档，不自动提审）
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField
                  id="guide-commit-title"
                  label={`文档标题（1–${MAX_GUIDE_TITLE_LENGTH} 字符）`}
                  required
                  error={commitValidation.titleError ?? undefined}
                >
                  {(control) => (
                    <Input
                      id={control.id}
                      value={title}
                      maxLength={MAX_GUIDE_TITLE_LENGTH}
                      disabled={committing || alreadyAppliedConflict}
                      data-testid="guide-gen-title-input"
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  )}
                </FormField>

                <FormField
                  id="guide-commit-slug"
                  label="文档 Slug（可选）"
                  description={contentSlugHint}
                  error={
                    slugServerError || commitValidation.slugError || undefined
                  }
                >
                  {(control) => (
                    <Input
                      id={control.id}
                      value={slug}
                      disabled={committing || alreadyAppliedConflict}
                      data-testid="guide-gen-slug-input"
                      placeholder="留空则由服务端自动生成唯一 Slug"
                      onChange={(e) => {
                        setSlug(e.target.value);
                        setSlugServerError("");
                        setError("");
                      }}
                    />
                  )}
                </FormField>
              </div>

              {slugServerError && (
                <p
                  data-testid="guide-gen-slug-error"
                  className="text-xs text-destructive"
                  role="status"
                >
                  {slugServerError}
                </p>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <FormField id="guide-commit-audience" label="可见受众">
                  {(control) => (
                    <Select
                      value={audience}
                      onValueChange={(v) => setAudience(v as AiFaqAudience)}
                      disabled={committing || alreadyAppliedConflict}
                    >
                      <SelectTrigger
                        id={control.id}
                        data-testid="guide-gen-audience-select"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {GUIDE_AUDIENCE_OPTIONS.map((aud) => (
                          <SelectItem key={aud} value={aud}>
                            {AUDIENCE_LABELS[aud.toLowerCase()] ?? aud}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>

                <FormField
                  id="guide-commit-space"
                  label="目标知识空间"
                  required
                  error={commitValidation.spaceError ?? undefined}
                >
                  {(control) => (
                    <Select
                      value={targetSpaceId}
                      onValueChange={(nextSpace) => {
                        setTargetSpaceId(nextSpace);
                        setParentNodeId(null);
                      }}
                      disabled={
                        committing ||
                        alreadyAppliedConflict ||
                        editableSpaces.length === 0
                      }
                    >
                      <SelectTrigger
                        id={control.id}
                        data-testid="guide-gen-commit-space-select"
                      >
                        <SelectValue placeholder="选择未归档可写空间" />
                      </SelectTrigger>
                      <SelectContent>
                        {editableSpaces.map((sp) => (
                          <SelectItem key={sp.id} value={sp.id}>
                            {sp.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>

                <FormField id="guide-commit-parent" label="目标父节点（可选）">
                  {(control) => (
                    <>
                      {treeError && (
                        <p
                          role="status"
                          className="mb-1 text-xs text-warning-surface-foreground"
                        >
                          {treeError}
                        </p>
                      )}
                      <Select
                        value={parentNodeId ?? ROOT_PARENT_VALUE}
                        onValueChange={(v) =>
                          setParentNodeId(v === ROOT_PARENT_VALUE ? null : v)
                        }
                        disabled={
                          committing ||
                          alreadyAppliedConflict ||
                          !targetSpaceId ||
                          treeLoading
                        }
                      >
                        <SelectTrigger
                          id={control.id}
                          data-testid="guide-gen-commit-parent-select"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ROOT_PARENT_VALUE}>
                            知识空间根目录
                          </SelectItem>
                          {parentOptions.map((opt) => (
                            <SelectItem key={opt.nodeId} value={opt.nodeId}>
                              {`${"· ".repeat(Math.max(0, opt.depth - 1))}${opt.kind === "folder" ? "[目录] " : "[文档] "}${opt.label}`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </>
                  )}
                </FormField>
              </div>
            </div>
          </div>
        )}

        {/* Step 4 (Fallback when no onNavigateDocumentEditor callback) */}
        {step === "committed" && commitResult && (
          <div className="space-y-3" data-testid="guide-gen-step-committed">
            <Alert variant="info" role="status">
              <ConsoleIcon name="check_circle" size={16} />
              <AlertDescription className="text-xs">
                已成功在目标空间创建全新文档草稿「{commitResult.title}」（Slug：
                {commitResult.slug} · {commitResult.locale}
                ），未自动提审或发布。
              </AlertDescription>
            </Alert>
          </div>
        )}
      </div>
    </ModalDialog>
  );
};
