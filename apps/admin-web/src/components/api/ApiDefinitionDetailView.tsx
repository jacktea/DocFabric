import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Project, SpaceItem } from "../../types.ts";
import type {
  ApiDefinitionService,
  CoreApiDefinition,
  CoreApiDefinitionRevision,
  CoreApiDefinitionRevisionSummary,
  FixtureApiDefinitionScenario,
} from "../../services/apiDefinitionService.ts";
import { HttpApiDefinitionService } from "../../services/apiDefinitionService.ts";
import {
  aiService as defaultAiService,
  type AiJob,
  type AiService,
  type ProjectAiSettings,
} from "../../services/aiService.ts";
import {
  createAiCrossEntityService,
  type AiCrossEntityService,
} from "../../services/aiCrossEntityService.ts";
import {
  HttpSpaceService,
  type SpaceService,
} from "../../services/spaceService.ts";
import {
  HttpAssetService,
  type AssetService,
} from "../../services/assetService.ts";
import {
  HttpSnippetService,
  type SnippetService,
} from "../../services/snippetService.ts";
import {
  HttpProjectAdminService,
  type CoreProject,
  type ProjectAdminService,
} from "../../services/projectAdminService.ts";
import type { Tagged } from "../../services/editorService.ts";
import {
  apiDefinitionForm,
  apiDefinitionFormError,
  apiDefinitionUpdateDiff,
  apiDefinitionWritable,
  apiDefinitionDeleteBlockedReason,
  formatBytes,
  formatDateTime,
  formatDelta,
  isApiDefinitionFormDirty,
  revisionDiff,
  revisionSummaryMatchesDetail,
  totalDiagnostics,
  validationLabel,
  type ApiDefinitionForm,
  type ApiDefinitionRole,
} from "./apiDefinitionList.ts";
import {
  HttpTrashService,
  type TrashService,
} from "../../services/trashService.ts";
import { DeleteApiDefinitionModal } from "../trash/DeleteDocumentModal.tsx";
import { ApiGuideAiJobsBanner } from "../ai/ApiGuideAiJobsBanner.tsx";
import { GenerateApiGuideModal } from "../ai/GenerateApiGuideModal.tsx";
import {
  canUseApiGuideGeneration,
  filterEditableActiveSpaces,
} from "../ai/apiGuideGenerationModel.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import {
  LifecycleChip,
  StatsDeltaLine,
  StatsLine,
  ValidationChip,
} from "./ApiDefinitionChips.tsx";
import { ApiDefinitionRevisionsTab } from "./ApiDefinitionRevisionsTab.tsx";
import { ImportRevisionDialog } from "./ImportRevisionDialog.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import {
  HttpTeamService,
  type CoreProjectMember,
  type CoreTeamSummary,
  type TeamService,
} from "../../services/teamService.ts";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Textarea,
  toast,
} from "@docfabric/ui";
import {
  AsyncState,
  ConfirmAction,
  DetailPage,
  FormActions,
  FormField,
  Section,
  type DetailTabItem,
} from "../patterns/index.ts";
import { buildDisambiguatedLabels } from "../patterns/patternHelpers.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { ApiContractReader } from "./ApiContractReader.tsx";
import { demoServices } from "../../services/demoServices.ts";

const TAB_KEYS = [
  "overview",
  "revisions",
  "interfaces",
  "models",
  "security",
  "settings",
] as const;
type DetailTab = (typeof TAB_KEYS)[number];

const DETAIL_TABS: readonly DetailTabItem<DetailTab>[] = [
  { id: "overview", label: "概览" },
  { id: "revisions", label: "修订记录" },
  { id: "interfaces", label: "接口" },
  { id: "models", label: "数据模型" },
  { id: "security", label: "安全方案" },
  { id: "settings", label: "设置" },
];

export interface OwnerDirectory {
  members: CoreProjectMember[];
  teams: CoreTeamSummary[];
}

interface ApiDefinitionDetailViewProps {
  currentProject: Project;
  apiDefinitionId: string;
  demo?: boolean;
  demoRole?: ApiDefinitionRole;
  demoScenario?: FixtureApiDefinitionScenario;
  initialTab?: string;
  projectAiSettings?: ProjectAiSettings | null;
  trashService?: TrashService;
  onBack: () => void;
}

/**
 * P6-T003 API 定义概览 / 修订 / 设置（原型 33fdcd0a6b354a5a99cd40169e3b8a08、
 * af237d437d9c4e8eab235e17cafc5371、cf08eb88ee664609b5e4f7f599868ea5）
 * 与 P6-T004 只读契约阅读（接口 / 数据模型 / 安全方案）。
 * 不读取运行指标；站点来源固定与 Publication 快照在发布站点页完成。
 */
export function ApiDefinitionDetailView({
  currentProject,
  apiDefinitionId,
  demo = false,
  demoRole,
  demoScenario = "",
  initialTab,
  projectAiSettings: propProjectAiSettings,
  trashService: injectedTrashService,
  onBack,
}: ApiDefinitionDetailViewProps) {
  const demoMode = demo;
  const effectiveTrashService = useMemo<TrashService>(
    () =>
      injectedTrashService ??
      (demoMode
        ? demoServices().trash()
        : new HttpTrashService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedTrashService, demoMode],
  );
  const service = useMemo<ApiDefinitionService>(
    () =>
      demoMode
        ? demoServices().apiDefinition({
            role: demoRole,
            scenario: demoScenario,
          })
        : new HttpApiDefinitionService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode, demoRole, demoScenario],
  );
  const projectAdminService = useMemo<ProjectAdminService>(() => {
    if (!demoMode)
      return new HttpProjectAdminService(DEFAULT_API_BASE_URL, NO_HEADERS);
    const fixture = demoServices().projectAdmin();
    if (demoRole) fixture.setActorRole(demoRole);
    return fixture;
  }, [demoMode, demoRole]);
  const teamService = useMemo<TeamService>(
    () =>
      demoMode
        ? demoServices().team()
        : new HttpTeamService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const spaceService = useMemo<SpaceService>(
    () =>
      demoMode
        ? demoServices().space()
        : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const aiSettingsService = useMemo<AiService>(
    () => (demoMode ? demoServices().ai() : defaultAiService),
    [demoMode],
  );
  const crossEntityService = useMemo<AiCrossEntityService>(
    () => createAiCrossEntityService(demoMode),
    [demoMode],
  );
  const assetService = useMemo<AssetService>(
    () => (demoMode ? demoServices().asset() : new HttpAssetService()),
    [demoMode],
  );
  const snippetService = useMemo<SnippetService>(
    () => (demoMode ? demoServices().snippet() : new HttpSnippetService()),
    [demoMode],
  );
  const [directory, setDirectory] = useState<OwnerDirectory | null>(null);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [fetchedAiSettings, setFetchedAiSettings] =
    useState<ProjectAiSettings | null>(null);
  const [guideJobs, setGuideJobs] = useState<AiJob[]>([]);
  const [guideModalOpen, setGuideModalOpen] = useState(false);
  const [reopenGuideJob, setReopenGuideJob] = useState<AiJob | null>(null);
  const generateGuideTriggerRef = useRef<HTMLButtonElement>(null);

  const [tab, setTab] = useState<DetailTab>(
    TAB_KEYS.includes(initialTab as DetailTab)
      ? (initialTab as DetailTab)
      : "overview",
  );
  const [definition, setDefinition] =
    useState<Tagged<CoreApiDefinition> | null>(null);
  const [project, setProject] = useState<CoreProject | null>(null);
  const [recentRevisions, setRecentRevisions] = useState<
    CoreApiDefinitionRevisionSummary[]
  >([]);
  const [latestDetail, setLatestDetail] =
    useState<CoreApiDefinitionRevision | null>(null);
  const [latestDetailError, setLatestDetailError] = useState<string | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [headerDeleteOpen, setHeaderDeleteOpen] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const loadSeq = useRef(0);

  const load = async (quiet = false) => {
    const seq = ++loadSeq.current;
    if (!quiet) setLoading(true);
    setError(null);
    const readMembers = async () => {
      const items: Awaited<
        ReturnType<typeof teamService.listProjectMembers>
      >["items"] = [];
      let cursor: string | undefined;
      do {
        const page = await teamService.listProjectMembers(currentProject.id, {
          limit: 100,
          cursor,
        });
        items.push(...page.items);
        if (!page.nextCursor || page.nextCursor === cursor) break;
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    };
    const readTeams = async () => {
      const items: Awaited<ReturnType<typeof teamService.listTeams>>["items"] =
        [];
      let cursor: string | undefined;
      do {
        const page = await teamService.listTeams(currentProject.orgId, {
          limit: 100,
          cursor,
        });
        items.push(...page.items);
        if (!page.nextCursor || page.nextCursor === cursor) break;
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    };
    if (!quiet) setLoading(true);
    setError(null);
    try {
      // Independent reads start together: directory, spaces, AI settings and
      // guide jobs no longer wait for the definition/latest-detail chain.
      const spacesPromise = spaceService
        .listSpaces(currentProject.id, { status: "active" })
        .then((res) => res.spaces)
        .catch(() => []);
      const aiSettingsPromise =
        propProjectAiSettings === undefined
          ? aiSettingsService
              .getProjectAiSettings(currentProject.id)
              .then((res) => res.value)
              .catch(() => null)
          : Promise.resolve(undefined);
      const jobsPromise = crossEntityService
        .listProjectAiJobs(currentProject.id, {
          jobType: "generate_api_guide",
          limit: 10,
        })
        .then((res) => res.items)
        .catch(() => []);
      const directoryPromise = Promise.all([readMembers(), readTeams()])
        .then(([members, teams]) => ({ members, teams, error: null }))
        .catch((err: unknown) => ({
          members: [],
          teams: [],
          error: (err as Error).message,
        }));

      const [
        tagged,
        projectTagged,
        revisionPage,
        spaces,
        aiSettings,
        jobs,
        directoryResult,
      ] = await Promise.all([
        service.getApiDefinition(apiDefinitionId),
        projectAdminService.getProject(currentProject.id),
        service.listApiDefinitionRevisions(apiDefinitionId, { limit: 5 }),
        spacesPromise,
        aiSettingsPromise,
        jobsPromise,
        directoryPromise,
      ]);
      if (seq !== loadSeq.current) return;
      setDefinition(tagged);
      setProject(projectTagged.value);
      setRecentRevisions(revisionPage.items);
      setLatestDetail(null);
      setLatestDetailError(null);
      setSpaces(spaces);
      if (aiSettings !== undefined) setFetchedAiSettings(aiSettings);
      setGuideJobs(jobs);
      if (directoryResult.error) {
        setDirectory(null);
        setDirectoryError(directoryResult.error);
      } else {
        setDirectory({
          members: directoryResult.members,
          teams: directoryResult.teams,
        });
        setDirectoryError(null);
      }
      if (tagged.value.latestRevision) {
        try {
          const detail = await service.getApiDefinitionRevision(
            apiDefinitionId,
            tagged.value.latestRevision.revision,
          );
          if (seq === loadSeq.current) setLatestDetail(detail);
        } catch (err) {
          if (seq === loadSeq.current)
            setLatestDetailError((err as Error).message);
        }
      }
      if (quiet && seq === loadSeq.current)
        setRefreshToken((value) => value + 1);
    } catch (err) {
      if (seq === loadSeq.current) setError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeq.current && !quiet) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    apiDefinitionId,
    service,
    projectAdminService,
    teamService,
    spaceService,
    aiSettingsService,
    crossEntityService,
    currentProject.id,
  ]);

  const role: ApiDefinitionRole =
    project?.authorization.role ?? demoRole ?? "viewer";
  const effectiveAiSettings = propProjectAiSettings ?? fetchedAiSettings;
  const editableSpaces = useMemo(
    () =>
      filterEditableActiveSpaces(spaces, { projectRole: role, demo: demoMode }),
    [demoMode, role, spaces],
  );
  const canGenerateGuide =
    definition && project
      ? canUseApiGuideGeneration({
          projectStatus: project.lifecycle,
          projectRole: role,
          definitionLifecycle: definition.value.lifecycle,
          latestRevision: definition.value.latestRevision,
          organizationAiEnabled: effectiveAiSettings?.organizationAiEnabled,
          authoringEnabled: effectiveAiSettings?.authoringEnabled,
          editableSpaceCount: editableSpaces.length,
          demo: demoMode,
        })
      : false;
  const writable =
    definition && project
      ? apiDefinitionWritable(
          role,
          project.lifecycle,
          definition.value.lifecycle,
        )
      : false;
  const readOnlyReason =
    definition && project
      ? project.lifecycle === "archived"
        ? "项目已归档：API 定义只读。"
        : definition.value.lifecycle === "archived"
          ? "该 API 定义已归档：不可编辑或导入新修订。"
          : role === "viewer"
            ? "当前角色为 viewer，只能查看 API 定义、修订与验证结果。"
            : null
      : null;

  if (loading) {
    return (
      <AsyncState
        state="loading"
        variant="page"
        loadingLabel="正在加载 API 定义…"
      />
    );
  }
  if (error || !definition || !project) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error ?? viewErrorFrom(new Error("API 定义不可用。"))}
        title="API 定义加载失败"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
        secondaryAction={
          demoMode
            ? { label: "返回 API 定义列表", onClick: onBack }
            : {
                label: "重新登录",
                onClick: () => (window.location.hash = "#/login"),
              }
        }
      />
    );
  }

  const definitionValue = definition.value;
  const deleteBlockedReason = apiDefinitionDeleteBlockedReason(
    role,
    project.lifecycle,
    definitionValue,
  );
  const latestSummary = definitionValue.latestRevision
    ? (recentRevisions.find(
        (item) => item.revision === definitionValue.latestRevision?.revision,
      ) ?? null)
    : null;
  const previousSummary = latestSummary
    ? (recentRevisions.find((item) => item.revision < latestSummary.revision) ??
      null)
    : null;
  const summaryMatchesLatest =
    latestSummary && latestDetail
      ? revisionSummaryMatchesDetail(latestSummary, latestDetail)
      : null;
  const latestDiff =
    summaryMatchesLatest === false
      ? null
      : revisionDiff(previousSummary, latestSummary);

  const handleImported = (revision: CoreApiDefinitionRevision) => {
    setImportOpen(false);
    setFeedback(
      `已创建定义修订 #${revision.revision}（${validationLabel(
        revision.validation.state,
      )}）。既有修订与当前激活的发布版本未改变。`,
    );
    void load(true);
  };

  const handleUpdated = (
    tagged: Tagged<CoreApiDefinition>,
    message: string,
  ) => {
    setDefinition(tagged);
    setFeedback(message);
  };

  return (
    <DetailPage
      as="main"
      header={{
        projectName: currentProject.name,
        parentLabel: "API 定义",
        currentLabel: definitionValue.name,
        hideBreadcrumb: true,
        onBack,
        backLabel: "返回 API 定义列表",
        icon: "api",
        archived: definitionValue.lifecycle === "archived",
        title: definitionValue.name,
        badges: (
          <>
            {latestSummary && (
              <span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                v{latestSummary.apiVersion}
              </span>
            )}
            {latestSummary && (
              <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                OpenAPI {latestSummary.openapiVersion} ·{" "}
                {latestSummary.sourceFormat.toUpperCase()}
              </span>
            )}
            {latestSummary && (
              <ValidationChip
                state={latestSummary.validationState}
                validation={latestDetail?.validation}
              />
            )}
            <LifecycleChip lifecycle={definitionValue.lifecycle} />
          </>
        ),
        description: definitionValue.description || "暂无描述。",
        meta: (
          <>
            <span>
              当前选定修订{" "}
              <span className="font-mono text-secondary-foreground">
                {latestSummary ? `#${latestSummary.revision}` : "尚无"}
              </span>
            </span>
            {latestSummary && (
              <span>
                接口规模 <StatsLine stats={latestSummary.stats} />
              </span>
            )}
            <span>最近更新 {formatDateTime(definitionValue.updatedAt)}</span>
            <span>负责人：{ownerLabel(definitionValue, directory)}</span>
          </>
        ),
        actions: (
          <div className="flex flex-wrap items-center gap-2">
            {canGenerateGuide && (
              <Button
                ref={generateGuideTriggerRef}
                type="button"
                variant="outline"
                size="sm"
                data-testid="api-detail-generate-guide-btn"
                onClick={() => {
                  setReopenGuideJob(null);
                  setGuideModalOpen(true);
                }}
              >
                <ConsoleIcon name="snippet" size={14} />
                AI 生成入门指南
              </Button>
            )}
            {writable && (
              <Button
                type="button"
                size="sm"
                onClick={() => setImportOpen(true)}
              >
                导入新修订
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={moreTriggerRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="更多操作"
                  data-testid="api-detail-more-btn"
                >
                  <ConsoleIcon name="more_horiz" size={16} />
                  更多
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={Boolean(deleteBlockedReason)}
                  className="text-destructive focus:text-destructive"
                  data-testid="api-detail-delete-menu-item"
                  onSelect={() => setHeaderDeleteOpen(true)}
                >
                  <ConsoleIcon name="delete" size={14} />
                  删除 API 文档
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      }}
      tabs={{
        ariaLabel: "API 定义详情页签",
        tabs: DETAIL_TABS.map((item) =>
          item.id === "revisions"
            ? { ...item, count: definitionValue.revisionCount }
            : item,
        ),
        activeTab: tab,
        onChange: setTab,
      }}
      banners={
        <>
          {readOnlyReason && (
            <Alert variant="warning">
              <ConsoleIcon name="warning" size={18} />
              <AlertTitle>只读访问</AlertTitle>
              <AlertDescription>{readOnlyReason}</AlertDescription>
            </Alert>
          )}
          {feedback && (
            <div
              role="status"
              className="flex items-center justify-between gap-2 rounded-xl border border-info-border bg-info-surface px-4 py-2.5 text-xs text-info-surface-foreground"
            >
              <span>{feedback}</span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="underline"
                onClick={() => setFeedback(null)}
              >
                关闭
              </Button>
            </div>
          )}
          {role !== "viewer" &&
            project.lifecycle !== "archived" &&
            definitionValue.lifecycle !== "archived" && (
              <ApiGuideAiJobsBanner
                jobs={guideJobs}
                apiDefinitionId={apiDefinitionId}
                onOpenJob={(job) => {
                  setReopenGuideJob(job);
                  setGuideModalOpen(true);
                }}
              />
            )}
        </>
      }
    >
      {tab === "overview" && (
        <OverviewTab
          definition={definitionValue}
          project={project}
          directory={directory}
          latestSummary={latestSummary}
          previousSummary={previousSummary}
          latestDetail={latestDetail}
          latestDetailError={latestDetailError}
          latestDiff={latestDiff}
          summaryMatchesLatest={summaryMatchesLatest}
          writable={writable}
          onImport={() => setImportOpen(true)}
          onOpenRevisions={() => setTab("revisions")}
          onOpenContract={(target) => setTab(target)}
        />
      )}
      {tab === "revisions" && (
        <ApiDefinitionRevisionsTab
          definition={definitionValue}
          service={service}
          writable={writable}
          refreshToken={refreshToken}
          onImportRequested={() => setImportOpen(true)}
        />
      )}
      {(tab === "interfaces" || tab === "models" || tab === "security") && (
        <ApiContractReader
          service={service}
          apiDefinitionId={apiDefinitionId}
          tab={
            tab === "interfaces"
              ? "operations"
              : tab === "models"
                ? "schemas"
                : "security"
          }
          latestRevision={definitionValue.latestRevision?.revision ?? null}
          onNavigateTab={(target) =>
            setTab(
              target === "operations"
                ? "interfaces"
                : target === "schemas"
                  ? "models"
                  : "security",
            )
          }
        />
      )}
      {tab === "settings" && (
        <SettingsTab
          definition={definition}
          service={service}
          trashService={effectiveTrashService}
          directory={directory}
          directoryError={directoryError}
          writable={writable}
          projectArchived={project.lifecycle === "archived"}
          deleteBlockedReason={deleteBlockedReason}
          onUpdated={handleUpdated}
          onDeleted={onBack}
        />
      )}

      {headerDeleteOpen && (
        <DeleteApiDefinitionModal
          open
          definition={definitionValue}
          etag={definition.etag}
          loadLatestEtag={() =>
            service.getApiDefinition(apiDefinitionId).then((res) => res.etag)
          }
          trashService={effectiveTrashService}
          fallbackFocusElement={moreTriggerRef.current}
          onClose={() => setHeaderDeleteOpen(false)}
          onDeleted={() => {
            notifyNavCountsChanged("api");
            setHeaderDeleteOpen(false);
            toast.success(`已将 API 文档「${definitionValue.name}」移入回收站`);
            onBack();
          }}
        />
      )}

      {importOpen && writable && (
        <ImportRevisionDialog
          definition={definitionValue}
          service={service}
          demo={demoMode}
          onClose={() => setImportOpen(false)}
          onImported={handleImported}
        />
      )}

      {guideModalOpen &&
        (reopenGuideJob || (canGenerateGuide && latestSummary)) && (
          <GenerateApiGuideModal
            projectId={currentProject.id}
            projectName={currentProject.name}
            projectRole={role}
            apiDefinitionId={apiDefinitionId}
            apiDefinitionName={definitionValue.name}
            revision={
              typeof reopenGuideJob?.inputPayload?.revision === "number"
                ? reopenGuideJob.inputPayload.revision
                : (latestSummary?.revision ?? 1)
            }
            defaultLocale={currentProject.defaultLocale || "zh-CN"}
            initialSpaces={spaces}
            initialJob={reopenGuideJob}
            aiCrossEntityService={crossEntityService}
            apiDefinitionService={service}
            spaceService={spaceService}
            assetService={assetService}
            snippetService={snippetService}
            demo={demoMode}
            fallbackFocusRef={generateGuideTriggerRef}
            onClose={() => {
              setGuideModalOpen(false);
              setReopenGuideJob(null);
            }}
            onJobUpdated={(updatedJob) => {
              setGuideJobs((prev) => {
                const exists = prev.some((j) => j.jobId === updatedJob.jobId);
                return exists
                  ? prev.map((j) =>
                      j.jobId === updatedJob.jobId ? updatedJob : j,
                    )
                  : [updatedJob, ...prev];
              });
            }}
            onCommitted={(result) => {
              setFeedback(
                `已根据修订 #${
                  typeof reopenGuideJob?.inputPayload?.revision === "number"
                    ? reopenGuideJob.inputPayload.revision
                    : (latestSummary?.revision ?? 1)
                } 创建入门指南草稿「${result.title}」。`,
              );
            }}
            onNavigateDocumentEditor={(result) => {
              window.location.hash = buildSpaceDocHash({
                projectId: currentProject.id,
                spaceId: result.spaceId,
                documentId: result.documentId,
                locale: result.locale,
                demo: demoMode ? "fixture" : false,
              });
            }}
          />
        )}
    </DetailPage>
  );
}

function OverviewTab({
  definition,
  project,
  directory,
  latestSummary,
  previousSummary,
  latestDetail,
  latestDetailError,
  latestDiff,
  summaryMatchesLatest,
  writable,
  onImport,
  onOpenRevisions,
  onOpenContract,
}: {
  definition: CoreApiDefinition;
  project: CoreProject;
  directory: OwnerDirectory | null;
  latestSummary: CoreApiDefinitionRevisionSummary | null;
  previousSummary: CoreApiDefinitionRevisionSummary | null;
  latestDetail: CoreApiDefinitionRevision | null;
  latestDetailError: string | null;
  latestDiff: ReturnType<typeof revisionDiff>;
  summaryMatchesLatest: boolean | null;
  writable: boolean;
  onImport: () => void;
  onOpenRevisions: () => void;
  onOpenContract: (target: "interfaces" | "models" | "security") => void;
}) {
  const validation = latestDetail?.validation;
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-info-border bg-info-surface px-3 py-2 text-xs text-info-surface-foreground">
        当前选定修订是不可变契约快照。导入新文件会生成新的定义修订，绝不覆盖既有修订；
        导入不等于发布，也不会改变当前激活的发布版本。
      </div>

      {!latestSummary ? (
        <Section ariaLabel="尚无修订">
          <div className="py-6 text-center">
            <p className="text-sm font-medium text-secondary-foreground">
              尚无修订
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              该定义已创建，但还没有导入任何 OpenAPI 文档。
            </p>
            {writable && (
              <Button
                type="button"
                size="sm"
                className="mt-3"
                onClick={onImport}
              >
                导入首个修订
              </Button>
            )}
          </div>
        </Section>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[1fr_minmax(280px,360px)]">
          <div className="space-y-3">
            <Section
              title="契约与业务定义"
              description="API Contract Specification"
            >
              <div className="grid gap-3 text-[13px] sm:grid-cols-2">
                <OverviewField label="API 标题">
                  {definition.name}
                </OverviewField>
                <OverviewField label="API 语义版本">
                  <span className="font-mono">{latestSummary.apiVersion}</span>
                </OverviewField>
                <OverviewField label="规范格式">
                  OpenAPI {latestSummary.openapiVersion} ·{" "}
                  {latestSummary.sourceFormat.toUpperCase()}
                </OverviewField>
                <OverviewField label="接口规模">
                  <StatsLine stats={latestSummary.stats} />
                </OverviewField>
                <OverviewField label="文档大小">
                  {formatBytes(latestSummary.byteSize)}
                </OverviewField>
                <div className="sm:col-span-2">
                  <OverviewField label="契约描述">
                    {definition.description || "暂无描述"}
                  </OverviewField>
                </div>
              </div>
              <div className="pt-3">
                <div className="text-xs tracking-wide uppercase text-muted-foreground">
                  本修订验证结果
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <ValidationChip
                    state={latestSummary.validationState}
                    validation={validation}
                  />
                  {validation ? (
                    <span className="text-xs text-muted-foreground">
                      {validation.errorCount} 错误 · {validation.warningCount}{" "}
                      告警 · {validation.suggestionCount} 建议 · 共{" "}
                      {totalDiagnostics(validation)} 条诊断
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      正在加载精确修订的诊断计数…
                    </span>
                  )}
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto p-0 text-xs underline"
                    onClick={onOpenRevisions}
                  >
                    查看修订与验证
                  </Button>
                </div>
                {latestDetailError && (
                  <p role="alert" className="mt-1 text-xs text-destructive">
                    精确修订加载失败：{latestDetailError}
                  </p>
                )}
              </div>
            </Section>

            <Section title="修订上下文与变更差异">
              <div className="space-y-2 text-[13px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    当前修订{" "}
                    <span className="font-mono">#{latestSummary.revision}</span>
                  </span>
                  <span className="text-muted-foreground">·</span>
                  <span>
                    前序基线{" "}
                    {previousSummary ? (
                      <span className="font-mono">
                        #{previousSummary.revision}
                      </span>
                    ) : (
                      "无"
                    )}
                  </span>
                  <span className="text-muted-foreground">·</span>
                  <span>{formatDateTime(latestSummary.createdAt)}</span>
                </div>
                {latestDiff ? (
                  <>
                    <div className="rounded-lg border border-border bg-muted/40 px-3 py-2">
                      <div className="text-xs tracking-wide uppercase text-muted-foreground">
                        存储摘要差异
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-3">
                        <StatsDeltaLine stats={latestDiff.stats} />
                        <span className="text-muted-foreground">
                          验证{" "}
                          {validationLabel(latestDiff.validationState.from)} →{" "}
                          {validationLabel(latestDiff.validationState.to)}
                        </span>
                        <span className="text-muted-foreground">
                          大小 {formatDelta(latestDiff.byteSizeDelta)} B
                        </span>
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      差异来自存储的
                      RevisionSummary，不重新解析文档；端点级差异与
                      破坏性判定不在本页计算，请到「接口」页查看只读规范化快照。
                    </p>
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    {summaryMatchesLatest === false
                      ? "修订摘要与精确详情不一致，已停止差异计算。"
                      : "这是首个修订，暂无可比较的前序基线。"}
                  </p>
                )}
              </div>
            </Section>

            <Section
              title="接口分组与代表性端点"
              description="只读规范化快照 · 不重新解析原始文档"
            >
              <div className="grid gap-2 sm:grid-cols-3">
                <ContractShortcut
                  label="接口"
                  count={latestSummary.stats.operations}
                  hint="按 Tag 分组阅读"
                  onClick={() => onOpenContract("interfaces")}
                />
                <ContractShortcut
                  label="数据模型"
                  count={latestSummary.stats.schemas}
                  hint="Schema 属性与约束"
                  onClick={() => onOpenContract("models")}
                />
                <ContractShortcut
                  label="安全方案"
                  count={null}
                  hint="Security Scheme 与作用域"
                  onClick={() => onOpenContract("security")}
                />
              </div>
              <p className="pt-3 text-xs text-muted-foreground">
                本页沿用冻结的存储统计，接口、模型与安全方案的实际阅读在对应页签完成，避免产生第二套计数。
              </p>
            </Section>
          </div>

          <div className="space-y-3">
            <Section title="站点发布与版本锁定">
              <p className="text-xs leading-relaxed text-muted-foreground">
                该定义的最新修订不会自动进入任何站点。站点在内容来源中选择 API
                定义后， 发布版本构建会固定精确的 Definition
                Revision；已激活的线上发布版本
                保持旧修订，导入新修订不会回溯改写。
              </p>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                发布与激活由站点负责人在「发布站点」中显式完成；本页不展示运行监控、调用量或发布状态。
              </p>
              <div className="mt-3 rounded-lg border border-info-border bg-info-surface px-3 py-2 text-xs leading-relaxed text-info-surface-foreground">
                定义修订不可变；无效修订保留为历史且不可用于发布。本页不提供 Try
                It、密钥输入或运行时调用。
              </div>
            </Section>
            <Section title="定义设置">
              <p className="mt-1 text-xs text-muted-foreground">
                标识：<span className="font-mono">{definition.slug}</span>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                生命周期：
                {definition.lifecycle === "archived" ? "已归档" : "使用中"}
                ；归属项目：{project.name}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                负责人：{ownerLabel(definition, directory)}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                负责人/团队只是责任元数据，不授予项目、空间或文档权限。
              </p>
            </Section>
          </div>
        </div>
      )}
    </div>
  );
}

function OverviewField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="text-xs tracking-wide uppercase text-muted-foreground">
        {label}
      </div>
      <div className="mt-0.5 text-secondary-foreground">{children}</div>
    </div>
  );
}

function ContractShortcut({
  label,
  count,
  hint,
  onClick,
}: {
  label: string;
  count: number | null;
  hint: string;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      onClick={onClick}
      className="group flex h-auto min-h-[92px] flex-col items-start justify-between px-3 py-2.5 text-left"
    >
      <span className="w-full">
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-[13px] font-semibold text-foreground">
            {label}
          </span>
          <span className="font-mono text-lg font-semibold tabular-nums text-primary">
            {count === null ? "—" : count}
          </span>
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {hint}
        </span>
      </span>
      <span className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary">
        打开只读阅读
        <ConsoleIcon name="arrow_forward" size={11} />
      </span>
    </Button>
  );
}

function ownerLabel(
  value: CoreApiDefinition,
  directory: OwnerDirectory | null,
): string {
  if (value.ownerUserId) {
    const member = directory?.members.find(
      (m) => m.userId === value.ownerUserId,
    );
    return member ? `用户 ${member.displayName}` : `用户 ${value.ownerUserId}`;
  }
  if (value.ownerTeamId) {
    const team = directory?.teams.find((t) => t.teamId === value.ownerTeamId);
    return team ? `团队 ${team.name}` : `团队 ${value.ownerTeamId}`;
  }
  return "未指定";
}

function SettingsTab({
  definition,
  service,
  trashService,
  directory,
  directoryError,
  writable,
  projectArchived,
  deleteBlockedReason,
  onUpdated,
  onDeleted,
}: {
  definition: Tagged<CoreApiDefinition>;
  service: ApiDefinitionService;
  trashService: TrashService;
  directory: OwnerDirectory | null;
  directoryError: string | null;
  writable: boolean;
  projectArchived: boolean;
  deleteBlockedReason: string | null;
  onUpdated: (tagged: Tagged<CoreApiDefinition>, message: string) => void;
  onDeleted: () => void;
}) {
  const [form, setForm] = useState<ApiDefinitionForm>(
    apiDefinitionForm(definition.value),
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const settingsDeleteBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setForm(apiDefinitionForm(definition.value));
    setProblem(null);
    setConflict(false);
  }, [definition.value.updatedAt, definition.value.apiDefinitionId]);

  const dirty = isApiDefinitionFormDirty(definition.value, form);
  const formError = apiDefinitionFormError(form);
  const canSave = writable && dirty && !formError && !saving;

  const ownerValue = form.ownerTeamId
    ? `team:${form.ownerTeamId}`
    : form.ownerUserId
      ? `user:${form.ownerUserId}`
      : "";
  const ownerOptions = useMemo(() => {
    const memberLabels = buildDisambiguatedLabels(
      (directory?.members ?? []).map((member) => ({
        id: member.userId,
        label: member.displayName,
      })),
    );
    const teamLabels = buildDisambiguatedLabels(
      (directory?.teams ?? []).map((team) => ({
        id: team.teamId,
        label: team.name,
      })),
    );
    return [
      { value: "", label: "未指定（仅责任元数据）" },
      ...(directory?.members.length
        ? [
            {
              value: "__members__",
              label: "—— 项目成员 ——",
              disabled: true,
            },
            ...directory.members.map((member) => ({
              value: `user:${member.userId}`,
              label: `成员：${memberLabels.get(member.userId) ?? member.displayName}`,
            })),
          ]
        : []),
      ...(directory?.teams.length
        ? [
            { value: "__teams__", label: "—— 组织团队 ——", disabled: true },
            ...directory.teams.map((team) => ({
              value: `team:${team.teamId}`,
              label: `团队：${teamLabels.get(team.teamId) ?? team.name}`,
            })),
          ]
        : []),
    ];
  }, [directory]);

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setProblem(null);
    setConflict(false);
    try {
      const diff = apiDefinitionUpdateDiff(definition.value, form);
      const next = await service.updateApiDefinition(
        definition.value.apiDefinitionId,
        diff,
        definition.etag,
      );
      onUpdated(next, "定义已保存。");
      setForm(apiDefinitionForm(next.value));
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 412) {
        setConflict(true);
        setProblem("定义已在其他地方更新，保存被拒绝。请重新加载后再提交。");
      } else {
        setProblem((err as Error).message);
      }
    } finally {
      setSaving(false);
    }
  };

  const archive = async () => {
    if (archiving) return;
    setArchiving(true);
    setArchiveError(null);
    try {
      const next = await service.archiveApiDefinition(
        definition.value.apiDefinitionId,
      );
      setArchiveOpen(false);
      onUpdated(next, "API 定义已归档；既有修订保留，操作不可逆。");
    } catch (err) {
      setArchiveError((err as Error).message);
    } finally {
      setArchiving(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-3">
      <Section
        title="基本设置"
        description="仅修改名称、描述与负责人；保存使用 ETag 乐观锁。"
      >
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <FormField id="api-definition-settings-name" label="名称">
            {(controlProps) => (
              <Input
                {...controlProps}
                value={form.name}
                disabled={!writable}
                onChange={(event) =>
                  setForm({ ...form, name: event.target.value })
                }
              />
            )}
          </FormField>
          <FormField id="api-definition-settings-description" label="描述">
            {(controlProps) => (
              <Textarea
                {...controlProps}
                value={form.description}
                disabled={!writable}
                rows={3}
                onChange={(event) =>
                  setForm({ ...form, description: event.target.value })
                }
              />
            )}
          </FormField>
          <FormField
            id="api-definition-settings-owner"
            label="负责人 / 团队"
            description={
              directoryError
                ? `负责人目录不可用：${directoryError}`
                : "负责人不授予权限；团队必须属于当前组织，用户需具备项目访问。"
            }
          >
            {(controlProps) => (
              <SelectControl
                {...controlProps}
                value={ownerValue}
                disabled={!writable || !directory}
                onChange={(value) => {
                  if (value.startsWith("user:"))
                    setForm({
                      ...form,
                      ownerUserId: value.slice(5),
                      ownerTeamId: null,
                    });
                  else if (value.startsWith("team:"))
                    setForm({
                      ...form,
                      ownerUserId: null,
                      ownerTeamId: value.slice(5),
                    });
                  else
                    setForm({ ...form, ownerUserId: null, ownerTeamId: null });
                }}
                options={ownerOptions}
              />
            )}
          </FormField>
          <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <div>
              标识：<span className="font-mono">{definition.value.slug}</span>
              （不可变）
            </div>
            <div className="mt-1">
              负责人 / 团队：{ownerLabel(definition.value, directory)}
              （仅责任元数据，不授予权限）
            </div>
          </div>

          {problem && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-xs text-destructive-surface-foreground"
            >
              <span>{problem}</span>
              {conflict && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="underline"
                  onClick={() => window.location.reload()}
                >
                  重新载入
                </Button>
              )}
            </div>
          )}

          <FormActions
            dirty={dirty}
            dirtyHint="设置有未保存的修改。"
            saving={saving}
            submitLabel={saving ? "正在保存…" : "保存设置"}
            cancelLabel="撤销修改"
            submitDisabled={!canSave}
            cancelDisabled={!dirty || saving}
            onSubmit={() => void save()}
            onCancel={() => setForm(apiDefinitionForm(definition.value))}
            hideActions={!writable}
          />
        </form>
      </Section>

      <Section
        title="归档定义"
        description="归档后冻结编辑与导入；定义不可恢复。既有修订保留，且不改变任何站点发布版本。"
        className="border-destructive-border"
        actions={
          definition.value.lifecycle === "active" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!writable || archiving}
              className="border-destructive-border font-medium text-destructive hover:bg-destructive-surface"
              onClick={() => setArchiveOpen(true)}
            >
              归档定义
            </Button>
          ) : undefined
        }
      >
        <p className="text-xs text-muted-foreground">
          当前状态：
          {definition.value.lifecycle === "archived"
            ? "已归档（终态）"
            : "使用中"}
          {projectArchived ? " · 项目已归档，操作不可用" : ""}
        </p>
        {archiveError && (
          <p role="alert" className="pt-2 text-xs text-destructive">
            {archiveError}
          </p>
        )}
      </Section>

      <Section
        title="删除 API 文档"
        description="删除后将移入项目 API 回收站并释放内部标识（slug）；不会影响已激活的线上站点与历史发布快照，可随时还原。"
        className="border-destructive-border"
        actions={
          <Button
            ref={settingsDeleteBtnRef}
            type="button"
            variant="outline"
            size="sm"
            disabled={Boolean(deleteBlockedReason)}
            title={deleteBlockedReason ?? undefined}
            className="border-destructive-border font-medium text-destructive hover:bg-destructive-surface"
            data-testid="api-settings-delete-btn"
            onClick={() => setDeleteOpen(true)}
          >
            删除 API 文档
          </Button>
        }
      >
        <p className="text-xs text-muted-foreground">
          当前修订数：{definition.value.revisionCount}
          {deleteBlockedReason ? ` · ${deleteBlockedReason}` : ""}
          {!deleteBlockedReason && definition.value.lifecycle === "archived"
            ? " · 已归档定义仍可移入回收站，或在站点未绑定时强制解绑"
            : ""}
        </p>
      </Section>

      {deleteOpen && (
        <DeleteApiDefinitionModal
          open
          definition={definition.value}
          etag={definition.etag}
          loadLatestEtag={() =>
            service
              .getApiDefinition(definition.value.apiDefinitionId)
              .then((res) => res.etag)
          }
          trashService={trashService}
          fallbackFocusElement={settingsDeleteBtnRef.current}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => {
            setDeleteOpen(false);
            toast.success(
              `已将 API 文档「${definition.value.name}」移入回收站`,
            );
            onDeleted();
          }}
        />
      )}

      {archiveOpen && (
        <ConfirmAction
          open
          ariaLabel="归档 API 定义"
          title={`归档 ${definition.value.name}？`}
          description="归档后不可编辑、不可导入新修订，且无法撤销。既有修订会保留；本操作不改变任何站点发布版本。"
          details={
            archiveError ? (
              <span role="alert" className="text-destructive">
                {archiveError}
              </span>
            ) : undefined
          }
          confirmLabel={archiving ? "正在归档…" : "确认归档"}
          confirming={archiving}
          onConfirm={() => void archive()}
          onCancel={() => setArchiveOpen(false)}
        />
      )}
    </div>
  );
}
