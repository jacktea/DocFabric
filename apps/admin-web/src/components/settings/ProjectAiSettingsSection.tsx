import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Label,
  Switch,
} from "@docfabric/ui";
import {
  aiService,
  AiServiceError,
  FixtureAiService,
  type AiJob,
  type AiService,
  type ProjectAiSettings,
  type TaggedAi,
} from "../../services/aiService.ts";
import {
  createAiCrossEntityService,
  parseApiGuideResultPayload,
  type AiCrossEntityService,
} from "../../services/aiCrossEntityService.ts";
import {
  FixtureApiDefinitionService,
  HttpApiDefinitionService,
  type ApiDefinitionService,
} from "../../services/apiDefinitionService.ts";
import {
  FixtureAssetService,
  HttpAssetService,
  type AssetService,
} from "../../services/assetService.ts";
import {
  defaultDocumentService,
  HttpDocumentService,
  type DocumentService,
} from "../../services/documentService.ts";
import {
  FixtureFaqService,
  HttpFaqService,
  type FaqService,
} from "../../services/faqService.ts";
import {
  FixtureSnippetService,
  HttpSnippetService,
  type SnippetService,
} from "../../services/snippetService.ts";
import {
  DefaultSpaceService,
  HttpSpaceService,
  type SpaceService,
} from "../../services/spaceService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  AsyncState,
  ConfirmAction,
  FormActions,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { AiUsageSummaryCard } from "../ai/AiUsageSummaryCard.tsx";
import { ApiGuideAiJobsBanner } from "../ai/ApiGuideAiJobsBanner.tsx";
import { FaqAiJobsBanner } from "../ai/FaqAiJobsBanner.tsx";
import { GenerateApiGuideModal } from "../ai/GenerateApiGuideModal.tsx";
import { GenerateFaqDraftsModal } from "../ai/GenerateFaqDraftsModal.tsx";

export interface ProjectAiSettingsSectionProps {
  projectId: string;
  isAdmin: boolean;
  isArchived: boolean;
  service?: AiService;
  demo?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

export function ProjectAiSettingsSection({
  projectId,
  isAdmin,
  isArchived,
  service,
  demo = false,
  onDirtyChange,
}: ProjectAiSettingsSectionProps) {
  const effectiveService = useMemo(
    () => service ?? (demo ? new FixtureAiService() : aiService),
    [service, demo],
  );
  const crossEntityService = useMemo<AiCrossEntityService>(
    () => createAiCrossEntityService(demo),
    [demo],
  );
  const faqService = useMemo<FaqService>(
    () =>
      demo
        ? new FixtureFaqService()
        : new HttpFaqService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );
  const documentService = useMemo<DocumentService>(
    () =>
      demo
        ? defaultDocumentService
        : new HttpDocumentService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );
  const apiDefinitionService = useMemo<ApiDefinitionService>(
    () =>
      demo
        ? new FixtureApiDefinitionService()
        : new HttpApiDefinitionService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );
  const spaceService = useMemo<SpaceService>(
    () =>
      demo
        ? new DefaultSpaceService()
        : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );
  const assetService = useMemo<AssetService>(
    () => (demo ? new FixtureAssetService() : new HttpAssetService()),
    [demo],
  );
  const snippetService = useMemo<SnippetService>(
    () => (demo ? new FixtureSnippetService() : new HttpSnippetService()),
    [demo],
  );
  const writable = isAdmin && !isArchived;

  const [basis, setBasis] = useState<TaggedAi<ProjectAiSettings> | null>(null);
  const [authoringEnabled, setAuthoringEnabled] = useState(false);
  const [knowledgeAssistantEnabled, setKnowledgeAssistantEnabled] =
    useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [faqJobs, setFaqJobs] = useState<AiJob[]>([]);
  const [guideJobs, setGuideJobs] = useState<AiJob[]>([]);
  const [reopenFaqJob, setReopenFaqJob] = useState<AiJob | null>(null);
  const [reopenGuideJob, setReopenGuideJob] = useState<AiJob | null>(null);

  const loadCrossEntityJobs = useCallback(async () => {
    try {
      const res = await crossEntityService.listProjectAiJobs(projectId, {
        limit: 20,
      });
      setFaqJobs(
        res.items.filter((job) => job.jobType === "generate_faq_drafts"),
      );
      setGuideJobs(
        res.items.filter((job) => job.jobType === "generate_api_guide"),
      );
    } catch {
      /* 任务列表读取失败不阻断设置页 */
    }
  }, [crossEntityService, projectId]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const tagged = await effectiveService.getProjectAiSettings(projectId);
      setBasis(tagged);
      setAuthoringEnabled(tagged.value.authoringEnabled);
      setKnowledgeAssistantEnabled(tagged.value.knowledgeAssistantEnabled);
      setConflict(false);
    } catch (err) {
      setError(viewErrorFrom(err).message);
    } finally {
      setLoading(false);
    }
  }, [effectiveService, projectId]);

  useEffect(() => {
    void load();
    void loadCrossEntityJobs();
  }, [load, loadCrossEntityJobs]);

  const dirty =
    Boolean(basis) &&
    (authoringEnabled !== basis!.value.authoringEnabled ||
      knowledgeAssistantEnabled !== basis!.value.knowledgeAssistantEnabled);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  async function handleSave() {
    if (!basis || !writable || !dirty || saving || conflict) return;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const updated = await effectiveService.replaceProjectAiSettings(
        projectId,
        { authoringEnabled, knowledgeAssistantEnabled },
        basis.etag,
      );
      setBasis(updated);
      setAuthoringEnabled(updated.value.authoringEnabled);
      setKnowledgeAssistantEnabled(updated.value.knowledgeAssistantEnabled);
      setSaved(true);
      setConflict(false);
    } catch (err) {
      if (err instanceof AiServiceError) {
        setError(err.message);
        if ([409, 412, 428].includes(err.status)) {
          setConflict(true);
        }
      } else {
        setError(viewErrorFrom(err).message);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3.5">
      <Section
        id="project-ai-settings-heading"
        title="AI 能力"
        description="按项目独立控制作者端 AI 写作/翻译与管理端知识助手；均默认关闭，需所属组织同时开启总开关。"
        actions={
          basis ? (
            <StatusBadge
              tone={basis.value.organizationAiEnabled ? "success" : "neutral"}
            >
              {basis.value.organizationAiEnabled
                ? "组织 AI 已开启"
                : "组织 AI 未开启"}
            </StatusBadge>
          ) : undefined
        }
      >
        {loading ? (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在加载项目 AI 能力设置…"
          />
        ) : !basis ? (
          <AsyncState
            state="error"
            variant="compact"
            error={{ message: error || "无法加载项目 AI 设置", err: null }}
            title="无法加载项目 AI 设置"
            primaryAction={{ label: "重试", onClick: () => void load() }}
          />
        ) : (
          <div className="space-y-4">
            {!basis.value.organizationAiEnabled && (
              <Alert variant="info" role="status">
                <ConsoleIcon name="info" size={16} />
                <AlertDescription>
                  所属组织尚未启用 AI 总开关；保存项目开关后，将在组织启用 AI
                  模型时生效。
                </AlertDescription>
              </Alert>
            )}

            {error && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>{error}</span>
                  {conflict && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setReloadOpen(true)}
                    >
                      重新载入最新设置
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}

            <div className="space-y-3">
              <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
                <div className="min-w-0 space-y-1">
                  <Label
                    htmlFor="project-ai-authoring"
                    className="text-sm font-medium text-foreground"
                  >
                    编辑器 AI 写作与变体翻译
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    在 Document 与 FAQ
                    编辑器中启用行内写作/改写/润色，以及文档多语言变体结构化翻译（均通过作者显式采纳写入草稿）。
                  </p>
                </div>
                <Switch
                  id="project-ai-authoring"
                  aria-label="编辑器 AI 写作与变体翻译"
                  checked={authoringEnabled}
                  disabled={!writable || saving}
                  onCheckedChange={(checked) => {
                    setAuthoringEnabled(checked);
                    setSaved(false);
                  }}
                />
              </div>

              <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
                <div className="min-w-0 space-y-1">
                  <Label
                    htmlFor="project-ai-knowledge-assistant"
                    className="text-sm font-medium text-foreground"
                  >
                    管理端知识助手与混合检索
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    为本项目成员启用管理端权限感知的混合语义检索与 AI
                    知识问答抽屉（仅检索当前成员有权访问的空间与文档）。
                  </p>
                </div>
                <Switch
                  id="project-ai-knowledge-assistant"
                  aria-label="管理端知识助手与混合检索"
                  checked={knowledgeAssistantEnabled}
                  disabled={!writable || saving}
                  onCheckedChange={(checked) => {
                    setKnowledgeAssistantEnabled(checked);
                    setSaved(false);
                  }}
                />
              </div>
            </div>

            <FormActions
              dirty={dirty}
              saving={saving}
              hideActions={!writable}
              cancelLabel="取消"
              submitLabel="保存 AI 能力设置"
              // 该区块未包裹 <form>，默认 type="submit" 的按钮点击不会触发任何提交；
              // 必须显式声明 button 模式让 onClick 直连 handleSave（P9-T006 真实栈缺陷修复）。
              submitType="button"
              cancelDisabled={!dirty || saving || conflict}
              submitDisabled={!dirty || saving || conflict}
              onCancel={() => {
                setAuthoringEnabled(basis.value.authoringEnabled);
                setKnowledgeAssistantEnabled(
                  basis.value.knowledgeAssistantEnabled,
                );
                setError("");
                setSaved(false);
              }}
              onSubmit={() => void handleSave()}
              status={
                saving
                  ? "正在保存项目 AI 设置…"
                  : saved
                    ? "项目 AI 能力设置已保存。"
                    : undefined
              }
            />
          </div>
        )}
      </Section>

      {(faqJobs.length > 0 || guideJobs.length > 0) && (
        <Section
          id="project-ai-jobs-heading"
          title="跨实体 AI 生成任务"
          description="查看本项目「文档 → FAQ 草稿」与「OpenAPI → 入门指南」异步任务；已生成但尚未提交的任务可在此重新打开预览确认。"
        >
          <div className="space-y-3">
            <FaqAiJobsBanner
              jobs={faqJobs}
              onOpenJob={(job) => {
                if (!isArchived) setReopenFaqJob(job);
              }}
            />
            <ApiGuideAiJobsBanner
              jobs={guideJobs}
              onOpenJob={(job) => {
                if (!isArchived) setReopenGuideJob(job);
              }}
            />
          </div>
        </Section>
      )}

      <AiUsageSummaryCard
        scope="project"
        targetId={projectId}
        canRead={isAdmin}
        service={effectiveService}
      />

      {reopenFaqJob && !isArchived && (
        <GenerateFaqDraftsModal
          projectId={projectId}
          initialJob={reopenFaqJob}
          allowDocumentPicker={false}
          aiCrossEntityService={crossEntityService}
          faqService={faqService}
          documentService={documentService}
          onClose={() => setReopenFaqJob(null)}
          onJobUpdated={(updatedJob) => {
            setFaqJobs((prev) =>
              prev.map((j) => (j.jobId === updatedJob.jobId ? updatedJob : j)),
            );
          }}
          onCommitted={() => {
            void loadCrossEntityJobs();
          }}
          onNavigateFaqList={() => {
            window.location.hash = `/projects/${encodeURIComponent(projectId)}/faq${demo ? "?demo=fixture" : ""}`;
          }}
          onNavigateFaqEditor={(faqId, faqLocale) => {
            window.location.hash = `/projects/${encodeURIComponent(projectId)}/faq?faqId=${encodeURIComponent(faqId)}&locale=${encodeURIComponent(faqLocale)}${demo ? "&demo=fixture" : ""}`;
          }}
        />
      )}

      {reopenGuideJob && !isArchived && (
        <GenerateApiGuideModal
          projectId={projectId}
          projectRole={isAdmin ? "administrator" : "editor"}
          apiDefinitionId={reopenGuideJob.targetId}
          revision={
            parseApiGuideResultPayload(reopenGuideJob.resultPayload)
              ?.sourceRevision ??
            (typeof reopenGuideJob.inputPayload?.revision === "number"
              ? reopenGuideJob.inputPayload.revision
              : 1)
          }
          initialJob={reopenGuideJob}
          aiCrossEntityService={crossEntityService}
          apiDefinitionService={apiDefinitionService}
          spaceService={spaceService}
          assetService={assetService}
          snippetService={snippetService}
          demo={demo}
          onClose={() => setReopenGuideJob(null)}
          onJobUpdated={(updatedJob) => {
            setGuideJobs((prev) =>
              prev.map((j) => (j.jobId === updatedJob.jobId ? updatedJob : j)),
            );
          }}
          onCommitted={() => {
            void loadCrossEntityJobs();
          }}
          onNavigateDocumentEditor={(result) => {
            window.location.hash = buildSpaceDocHash({
              projectId,
              spaceId: result.spaceId,
              documentId: result.documentId,
              locale: result.locale,
              demo: demo ? "fixture" : false,
            });
          }}
        />
      )}

      <ConfirmAction
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        ariaLabel="确认重新载入项目 AI 设置"
        title="重新载入最新项目 AI 设置？"
        description="重新载入会丢弃当前未保存的开关更改。"
        cancelLabel="保留本地更改"
        confirmLabel="确认重新载入"
        confirmVariant="destructive"
        onConfirm={() => {
          setReloadOpen(false);
          void load();
        }}
      />
    </div>
  );
}
