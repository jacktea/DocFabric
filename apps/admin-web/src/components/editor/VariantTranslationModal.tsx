import { randomId } from "../../utils/randomId.ts";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import { KdocEditor } from "@docfabric/kdoc-editor";
import {
  createAttachmentDisplayRef,
  createImageDisplayRef,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import { KdocDiffView } from "@docfabric/kdoc-diff";
import "@docfabric/kdoc-diff/styles.css";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@docfabric/ui";
import {
  AiServiceError,
  isAiVariantTranslationPreview,
  type AiJob,
  type AiService,
  type AiVariantTranslationBasis,
  type AiVariantTranslationPreview,
  type AiWorkingCopy,
} from "../../services/aiService.ts";
import {
  HttpAssetService,
  type AssetService,
} from "../../services/assetService.ts";
import {
  HttpSnippetService,
  type SnippetService,
} from "../../services/snippetService.ts";

import { createPreviewHost } from "../../editor/previewHost.ts";
import type {
  ReferenceDocument,
  SaveDraft,
} from "../../services/editorService.ts";
import {
  FormField,
  HelpTip,
  ModalDialog,
  StatusBadge,
} from "../patterns/index.ts";
import { TranslationProgressCard } from "./TranslationProgressCard.tsx";
import {
  demoServices,
  demoServicesReady,
} from "../../services/demoServices.ts";

export interface VariantTranslationModalProps {
  document: ReferenceDocument;
  currentLocale: string;
  currentDraft: SaveDraft;
  currentDraftEtag: string;
  dirty?: boolean;
  frozen?: boolean;
  aiService: AiService;
  assetService?: AssetService;
  previewHost?: KdocPreviewHostRef;
  initialJob?: AiJob | null;
  onClose: () => void;
  onJobUpdated?: (job: AiJob) => void;
  onRefreshDraftBasis: () => Promise<{
    draft: SaveDraft;
    etag: string;
    frozen?: boolean;
  }>;
  onApplied: (updatedDraft: AiWorkingCopy, newEtag: string) => void;
}

function toBlocks(body: unknown): JSONContent[] | null {
  const res = kdocToTiptap(body);
  if (!res.ok) return null;
  return (res.value.content ?? []) as JSONContent[];
}

export const VariantTranslationModal: React.FC<
  VariantTranslationModalProps
> = ({
  document,
  currentLocale,
  currentDraft,
  currentDraftEtag,
  dirty = false,
  frozen = false,
  aiService,
  assetService,
  previewHost,
  initialJob = null,
  onClose,
  onJobUpdated,
  onRefreshDraftBasis,
  onApplied,
}) => {
  const sourceCandidates = useMemo(
    () => document.variants.filter((v) => v.locale !== currentLocale),
    [document.variants, currentLocale],
  );
  const [sourceLocale, setSourceLocale] = useState<string>(
    sourceCandidates[0]?.locale ?? "",
  );
  const [basis, setBasis] = useState<AiVariantTranslationBasis>("working_copy");

  const [job, setJob] = useState<AiJob | null>(initialJob);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [applying, setApplying] = useState(false);
  const [refreshingBasis, setRefreshingBasis] = useState(false);
  const [error, setError] = useState("");
  const [conflictActive, setConflictActive] = useState(false);
  const [conflictNotice, setConflictNotice] = useState("");

  const [basisDraft, setBasisDraft] = useState<SaveDraft>(currentDraft);
  const [basisEtag, setBasisEtag] = useState<string>(currentDraftEtag);
  const [basisFrozen, setBasisFrozen] = useState<boolean>(frozen);
  const [previewTab, setPreviewTab] = useState<"diff" | "read">("diff");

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
      demoServicesReady() ? demoServices().snippet() : new HttpSnippetService(),
    [],
  );
  const fallbackPreviewHost = useMemo<KdocPreviewHostRef>(
    () =>
      previewHost ?? {
        current: createPreviewHost({
          locale: currentLocale,
          projectId: document.projectId,
          assetService: effectiveAssetService,
          snippetService: fallbackSnippetService,
        }),
      },
    [
      currentLocale,
      document.projectId,
      effectiveAssetService,
      fallbackSnippetService,
      previewHost,
    ],
  );

  const lastRequest = useRef<{ body: string; key: string } | null>(null);
  const onJobUpdatedRef = useRef(onJobUpdated);
  onJobUpdatedRef.current = onJobUpdated;

  useEffect(() => {
    setBasisDraft(currentDraft);
    setBasisEtag(currentDraftEtag);
    setBasisFrozen(frozen);
  }, [currentDraft, currentDraftEtag, frozen]);

  const selectedSourceVariant = useMemo(
    () => sourceCandidates.find((v) => v.locale === sourceLocale),
    [sourceCandidates, sourceLocale],
  );
  const sourceHasApproved = selectedSourceVariant?.approvedRevision != null;
  const effectiveBasis: AiVariantTranslationBasis =
    basis === "approved_revision" && !sourceHasApproved
      ? "working_copy"
      : basis;

  // 轮询异步翻译作业直到终态
  const activeJobId =
    job && (job.status === "queued" || job.status === "running")
      ? job.jobId
      : null;

  useEffect(() => {
    if (!activeJobId) return;
    let live = true;
    const controller = new AbortController();
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: 500,
      maxDelayMs: 5000,
      poll: async () => {
        const latest = await aiService.getAiJob(activeJobId, controller.signal);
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
  }, [activeJobId, aiService]);

  const stagedPreview: AiVariantTranslationPreview | null = useMemo(() => {
    if (!job || job.status !== "succeeded") return null;
    if (!isAiVariantTranslationPreview(job.resultPayload)) return null;
    return job.resultPayload;
  }, [job]);

  const currentBlocks = useMemo(
    () => toBlocks(basisDraft.body),
    [basisDraft.body],
  );
  const translatedTiptap = useMemo(
    () => (stagedPreview ? kdocToTiptap(stagedPreview.body) : null),
    [stagedPreview],
  );
  const translatedBlocks = useMemo(
    () =>
      translatedTiptap?.ok
        ? ((translatedTiptap.value.content ?? []) as JSONContent[])
        : null,
    [translatedTiptap],
  );

  const handleStartTranslation = async () => {
    if (!sourceLocale || basisFrozen || submitting) return;
    const payload = {
      sourceLocale,
      targetLocale: currentLocale,
      basis: effectiveBasis,
    };
    const bodyKey = JSON.stringify(payload);
    if (!lastRequest.current || lastRequest.current.body !== bodyKey) {
      lastRequest.current = { body: bodyKey, key: randomId() };
    }
    setSubmitting(true);
    setError("");
    setConflictActive(false);
    setConflictNotice("");
    try {
      const created = await aiService.translateDocumentVariant(
        document.documentId,
        payload,
        lastRequest.current.key,
      );
      lastRequest.current = null;
      setJob(created);
      onJobUpdated?.(created);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "启动整篇 AI 翻译任务失败。",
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
      const cancelled = await aiService.cancelAiJob(job.jobId);
      setJob(cancelled);
      onJobUpdated?.(cancelled);
    } catch (err) {
      setError(err instanceof Error ? err.message : "取消翻译任务失败。");
    } finally {
      setCancelling(false);
    }
  };

  const handleRefreshBasis = useCallback(async () => {
    setRefreshingBasis(true);
    setError("");
    try {
      const latest = await onRefreshDraftBasis();
      setBasisDraft(latest.draft);
      setBasisEtag(latest.etag);
      if (latest.frozen !== undefined) setBasisFrozen(latest.frozen);
      setConflictActive(false);
      setConflictNotice(
        `已拉取服务器最新草稿（ETag ${latest.etag.slice(0, 14)}…），请核对最新差异后确认应用。`,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "刷新服务器最新草稿失败，请重试。",
      );
    } finally {
      setRefreshingBasis(false);
    }
  }, [onRefreshDraftBasis]);

  const handleApply = async () => {
    if (!job || !stagedPreview || basisFrozen || applying || conflictActive) {
      return;
    }
    setApplying(true);
    setError("");
    setConflictNotice("");
    try {
      const applied = await aiService.applyAiJob(
        job.jobId,
        {
          expectedApprovedRevision: basisDraft.expectedApprovedRevision ?? null,
        },
        basisEtag,
      );
      onApplied(applied.value, applied.etag);
    } catch (err) {
      if (
        err instanceof AiServiceError &&
        (err.status === 412 || err.code === "DOCUMENT_CONFLICT")
      ) {
        setConflictActive(true);
        setError(
          "目标草稿已被其他会话修改（412 并发冲突），翻译预览结果已保留。请点击「刷新草稿并重新对比」后再确认应用。",
        );
      } else if (
        err instanceof AiServiceError &&
        err.status === 409 &&
        err.code === "ARCHIVED"
      ) {
        setBasisFrozen(true);
        setError(err.message);
      } else {
        setError(
          err instanceof Error ? err.message : "应用翻译结果到草稿失败。",
        );
      }
    } finally {
      setApplying(false);
    }
  };

  const isRunning =
    job !== null && (job.status === "queued" || job.status === "running");
  const isStagedReady =
    job !== null &&
    job.status === "succeeded" &&
    job.appliedAt === null &&
    stagedPreview !== null;

  return (
    <ModalDialog
      label="整篇 AI 结构化翻译"
      title={
        isStagedReady
          ? `预览并应用 AI 译文（→ ${currentLocale}）`
          : `从其他语言 AI 译入「${currentLocale}」`
      }
      titleAction={
        <HelpTip
          label="查看 AI 译入说明"
          side="bottom"
          content={`将所选来源语言变体整篇翻译为当前语言「${currentLocale}」，保留代码块、图片/附件引用、文档/片段链接与表格属性；结果暂存后仅在你确认时写入「${currentLocale}」草稿，绝不自动提审或发布。`}
        />
      }
      layout="panel"
      size={isStagedReady ? "4xl" : "lg"}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={applying}
          >
            {isStagedReady ? "暂不应用" : "关闭"}
          </Button>
          {isRunning && (
            <Button
              type="button"
              variant="outline"
              data-testid="variant-translate-cancel-job"
              disabled={cancelling}
              onClick={() => void handleCancelJob()}
            >
              {cancelling ? "正在取消…" : "取消翻译任务"}
            </Button>
          )}
          {!isRunning && !isStagedReady && sourceCandidates.length > 0 && (
            <Button
              type="button"
              data-testid="variant-translate-start-btn"
              disabled={submitting || basisFrozen || !sourceLocale}
              onClick={() => void handleStartTranslation()}
            >
              <ConsoleIcon name="translate" size={14} />
              {submitting ? "正在入队…" : "开始 AI 翻译"}
            </Button>
          )}
          {isStagedReady && conflictActive && (
            <Button
              type="button"
              variant="outline"
              data-testid="translation-refresh-draft-btn"
              disabled={refreshingBasis}
              onClick={() => void handleRefreshBasis()}
            >
              <ConsoleIcon name="refresh" size={14} />
              {refreshingBasis ? "正在刷新…" : "刷新草稿并重新对比"}
            </Button>
          )}
          {isStagedReady && (
            <Button
              type="button"
              data-testid="translation-apply-confirm-btn"
              disabled={
                applying || basisFrozen || conflictActive || refreshingBasis
              }
              onClick={() => void handleApply()}
            >
              {applying ? "正在应用…" : "确认应用到草稿"}
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {basisFrozen && (
          <Alert variant="warning" role="alert">
            <ConsoleIcon name="lock" size={16} />
            <AlertDescription className="text-xs">
              当前文档、空间或项目已归档（409 冻结），禁止触发或应用 AI 翻译。
            </AlertDescription>
          </Alert>
        )}

        {error && (
          <Alert
            variant="destructive"
            role="alert"
            data-testid={
              conflictActive
                ? "translation-apply-conflict-alert"
                : "translation-error-alert"
            }
          >
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        )}

        {conflictNotice && (
          <Alert variant="info" role="status">
            <ConsoleIcon name="info" size={16} />
            <AlertDescription className="text-xs">
              {conflictNotice}
            </AlertDescription>
          </Alert>
        )}

        {!isRunning && !isStagedReady && (
          <>
            {sourceCandidates.length === 0 ? (
              <Alert variant="info" role="status">
                <ConsoleIcon name="info" size={16} />
                <AlertDescription className="text-xs">
                  当前文档仅有单一语言变体（{currentLocale}
                  ）。如需翻译为其他语言，请使用「添加语言变体」并选择 AI
                  翻译初始化。
                </AlertDescription>
              </Alert>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
                  <span className="text-muted-foreground">翻译方向：</span>
                  <Badge variant="outline">{sourceLocale}</Badge>
                  <span className="text-muted-foreground">→</span>
                  <Badge variant="default">
                    {currentLocale}（当前语言草稿）
                  </Badge>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField
                    id="translate-source-locale"
                    label={`来源语言变体（将译入 ${currentLocale}）`}
                  >
                    <Select
                      value={sourceLocale}
                      onValueChange={(next) => {
                        setSourceLocale(next);
                        const v = sourceCandidates.find(
                          (item) => item.locale === next,
                        );
                        if (v?.approvedRevision == null) {
                          setBasis("working_copy");
                        }
                      }}
                      disabled={submitting || basisFrozen}
                    >
                      <SelectTrigger id="translate-source-locale">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {sourceCandidates.map((v) => (
                          <SelectItem key={v.locale} value={v.locale}>
                            {v.locale} · {v.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormField>

                  <FormField id="translate-source-basis" label="来源内容版本">
                    <Select
                      value={effectiveBasis}
                      onValueChange={(v) =>
                        setBasis(v as AiVariantTranslationBasis)
                      }
                      disabled={submitting || basisFrozen}
                    >
                      <SelectTrigger id="translate-source-basis">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="working_copy">
                          当前工作副本草稿 (WorkingCopy)
                        </SelectItem>
                        <SelectItem
                          value="approved_revision"
                          disabled={!sourceHasApproved}
                        >
                          最新已批准修订
                          {sourceHasApproved
                            ? ` (#${selectedSourceVariant?.approvedRevision})`
                            : "（暂无）"}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </FormField>
                </div>
              </div>
            )}

            {job?.status === "failed" && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="text-xs">
                  上次翻译任务失败：
                  {job.errorMessage ||
                    job.errorCode ||
                    "请检查模型配置后重试。"}
                </AlertDescription>
              </Alert>
            )}
            {job?.status === "cancelled" && (
              <Alert variant="info" role="status">
                <ConsoleIcon name="info" size={16} />
                <AlertDescription className="text-xs">
                  翻译任务已取消，可调整来源选项后重新发起。
                </AlertDescription>
              </Alert>
            )}
          </>
        )}

        {isRunning && job && (
          <TranslationProgressCard
            job={job}
            progressLabel="AI 翻译进度"
            testId="variant-translation-progress"
            note={`翻译完成前不会改动当前「${currentLocale}」草稿；你可以随时取消任务。`}
          />
        )}

        {isStagedReady && stagedPreview && (
          <div className="space-y-3" data-testid="translation-staged-preview">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="accent">
                来源：{stagedPreview.sourceLocale}（
                {stagedPreview.sourceBasis === "approved_revision"
                  ? `已批准修订 #${stagedPreview.sourceRevision}`
                  : "工作副本草稿"}
                ） → 目标：{stagedPreview.targetLocale}
              </StatusBadge>
              <Badge variant="outline">仅更新草稿 · 不自动提审/发布</Badge>
            </div>

            {dirty && (
              <Alert variant="warning" role="status">
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription className="text-xs">
                  当前编辑器有未保存修改；确认应用后将以翻译结果更新服务器草稿并刷新当前编辑器视图。
                </AlertDescription>
              </Alert>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border bg-muted/30 p-3">
                <div className="text-[11px] text-muted-foreground mb-1">
                  当前目标草稿标题
                </div>
                <div className="text-sm font-medium text-foreground break-words">
                  {basisDraft.title || "（无标题）"}
                </div>
              </div>
              <div className="rounded-lg border border-primary/30 bg-accent/30 p-3">
                <div className="text-[11px] text-primary mb-1">
                  AI 翻译标题（待应用）
                </div>
                <div className="text-sm font-medium text-foreground break-words">
                  {stagedPreview.title}
                </div>
              </div>
            </div>

            <Tabs
              value={previewTab}
              onValueChange={(v) => setPreviewTab(v as "diff" | "read")}
            >
              <TabsList>
                <TabsTrigger value="diff">块级对比</TabsTrigger>
                <TabsTrigger value="read">译文只读预览</TabsTrigger>
              </TabsList>
              <TabsContent value="diff" className="mt-2">
                {currentBlocks && translatedBlocks ? (
                  <KdocDiffView
                    left={{ label: "当前目标草稿", blocks: currentBlocks }}
                    right={{
                      label: "AI 翻译结果（待应用）",
                      blocks: translatedBlocks,
                    }}
                    defaultViewMode="split"
                    previewHost={fallbackPreviewHost}
                    emptyCopy="翻译结果与当前目标草稿正文完全一致。"
                  />
                ) : (
                  <Alert variant="warning" role="alert">
                    <ConsoleIcon name="warning" size={16} />
                    <AlertDescription className="text-xs">
                      部分 KDoc
                      结构无法转换为差异视图，可切换「译文只读预览」查看。
                    </AlertDescription>
                  </Alert>
                )}
              </TabsContent>
              <TabsContent value="read" className="mt-2">
                <div
                  className="max-h-72 overflow-y-auto rounded-lg border border-border bg-surface p-4"
                  tabIndex={0}
                  role="group"
                  aria-label="只读预览滚动区"
                >
                  {translatedTiptap?.ok ? (
                    <KdocEditor
                      value={translatedTiptap.value}
                      editable={false}
                      mode="preview"
                      imageSourceMode="asset-only"
                      chrome={{ toc: false }}
                      ariaLabel="AI 翻译结果只读预览"
                      locale={stagedPreview.targetLocale}
                      imageDisplay={fallbackImageDisplay}
                      attachmentDisplay={fallbackAttachmentDisplay}
                      previewHost={fallbackPreviewHost}
                    />
                  ) : (
                    <Alert variant="destructive" role="alert">
                      <AlertDescription className="text-xs">
                        翻译结果不符合 KDoc V1 规范，已阻止应用。
                      </AlertDescription>
                    </Alert>
                  )}
                </div>
              </TabsContent>
            </Tabs>
          </div>
        )}
      </div>
    </ModalDialog>
  );
};
