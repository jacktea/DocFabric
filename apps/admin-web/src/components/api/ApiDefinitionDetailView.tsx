import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Project } from "../../types.ts";
import type {
  ApiDefinitionService,
  CoreApiDefinition,
  CoreApiDefinitionRevision,
  CoreApiDefinitionRevisionSummary,
  FixtureApiDefinitionScenario,
} from "../../services/apiDefinitionService.ts";
import {
  FixtureApiDefinitionService,
  HttpApiDefinitionService,
} from "../../services/apiDefinitionService.ts";
import {
  FixtureProjectAdminService,
  HttpProjectAdminService,
  versionStatusLabel,
  type CoreProject,
  type CoreProjectVersion,
  type ProjectAdminService,
} from "../../services/projectAdminService.ts";
import type { Tagged } from "../../services/editorService.ts";
import {
  apiDefinitionForm,
  apiDefinitionFormError,
  apiDefinitionUpdateDiff,
  apiDefinitionWritable,
  apiDefinitionDeleteBlockedReason,
  API_DEFINITION_DELETE_CONFIRMATION,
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
  LifecycleChip,
  StatsDeltaLine,
  StatsLine,
  ValidationChip,
} from "./ApiDefinitionChips.tsx";
import { ApiDefinitionRevisionsTab } from "./ApiDefinitionRevisionsTab.tsx";
import { ImportRevisionDialog } from "./ImportRevisionDialog.tsx";
import { Icon } from "../common/Icon.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { CoreConnectDialog } from "../common/CoreConnectDialog.tsx";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import {
  FixtureTeamService,
  HttpTeamService,
  type CoreProjectMember,
  type CoreTeamSummary,
  type TeamService,
} from "../../services/teamService.ts";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { ApiContractReader } from "./ApiContractReader.tsx";

const TAB_KEYS = [
  "overview",
  "revisions",
  "interfaces",
  "models",
  "security",
  "settings",
] as const;
type DetailTab = (typeof TAB_KEYS)[number];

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
  onBack: () => void;
}

/**
 * P6-T003 API 定义概览 / 修订 / 设置（原型 33fdcd0a6b354a5a99cd40169e3b8a08、
 * af237d437d9c4e8eab235e17cafc5371、cf08eb88ee664609b5e4f7f599868ea5）
 * 与 P6-T004 只读契约阅读（接口 / 数据模型 / 安全方案）。
 * 不读取 Publication 或运行指标；这些属于 P6-T005。
 */
export function ApiDefinitionDetailView({
  currentProject,
  apiDefinitionId,
  demo = false,
  demoRole,
  demoScenario = "",
  initialTab,
  onBack,
}: ApiDefinitionDetailViewProps) {
  const { connection, connect } = useCoreConnection();
  const demoMode = demo && connection === null;
  const service = useMemo<ApiDefinitionService>(
    () =>
      demoMode
        ? new FixtureApiDefinitionService({
            role: demoRole,
            scenario: demoScenario,
          })
        : new HttpApiDefinitionService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          ),
    [demoMode, demoRole, demoScenario, connection],
  );
  const versionService = useMemo<ProjectAdminService>(() => {
    if (!demoMode)
      return new HttpProjectAdminService(
        coreBaseUrl(connection),
        coreHeaders(connection),
      );
    const fixture = new FixtureProjectAdminService();
    if (demoRole) fixture.setActorRole(demoRole);
    return fixture;
  }, [demoMode, demoRole, connection]);
  const teamService = useMemo<TeamService>(
    () =>
      demoMode
        ? new FixtureTeamService()
        : new HttpTeamService(coreBaseUrl(connection), coreHeaders(connection)),
    [demoMode, connection],
  );
  const [directory, setDirectory] = useState<OwnerDirectory | null>(null);
  const [directoryError, setDirectoryError] = useState<string | null>(null);

  const [tab, setTab] = useState<DetailTab>(
    TAB_KEYS.includes(initialTab as DetailTab)
      ? (initialTab as DetailTab)
      : "overview",
  );
  const [definition, setDefinition] =
    useState<Tagged<CoreApiDefinition> | null>(null);
  const [project, setProject] = useState<CoreProject | null>(null);
  const [versions, setVersions] = useState<CoreProjectVersion[]>([]);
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
  const [connectOpen, setConnectOpen] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const [tagged, projectTagged, versionPage, revisionPage] =
        await Promise.all([
          service.getApiDefinition(apiDefinitionId),
          versionService.getProject(currentProject.id),
          versionService.listVersions(currentProject.id),
          service.listApiDefinitionRevisions(apiDefinitionId, { limit: 5 }),
        ]);
      setDefinition(tagged);
      setProject(projectTagged.value);
      setVersions(versionPage.items);
      setRecentRevisions(revisionPage.items);
      setLatestDetail(null);
      setLatestDetailError(null);
      if (tagged.value.latestRevision) {
        try {
          const detail = await service.getApiDefinitionRevision(
            apiDefinitionId,
            tagged.value.latestRevision.revision,
          );
          setLatestDetail(detail);
        } catch (err) {
          setLatestDetailError((err as Error).message);
        }
      }
      try {
        const [membersPage, teamsPage] = await Promise.all([
          teamService.listProjectMembers(currentProject.id, { limit: 100 }),
          teamService.listTeams(currentProject.orgId, { limit: 100 }),
        ]);
        setDirectory({
          members: membersPage.items,
          teams: teamsPage.items,
        });
        setDirectoryError(null);
      } catch (err) {
        setDirectory(null);
        setDirectoryError((err as Error).message);
      }
      if (quiet) setRefreshToken((value) => value + 1);
    } catch (err) {
      setError(viewErrorFrom(err));
    } finally {
      if (!quiet) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    apiDefinitionId,
    service,
    versionService,
    teamService,
    currentProject.id,
  ]);

  const role: ApiDefinitionRole =
    project?.authorization.role ?? demoRole ?? "viewer";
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

  if (loading) return <ViewSkeleton label="正在加载 API 定义…" />;
  if (error || !definition || !project) {
    return (
      <ViewErrorState
        error={error ?? viewErrorFrom(new Error("API 定义不可用。"))}
        title="API 定义加载失败"
        onRetry={() => void load()}
        secondary={
          demoMode
            ? { label: "返回 API 定义列表", onClick: onBack }
            : { label: "连接 Core API", onClick: () => setConnectOpen(true) }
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
      )}）。既有修订与当前激活 Publication 未改变。`,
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
    <main className="flex-1 bg-slate-50/50 flex flex-col overflow-auto">
      <div className="px-6 py-4 border-b border-slate-200 bg-white">
        <button
          type="button"
          className="text-[11px] text-slate-500 hover:text-slate-800 inline-flex items-center gap-1"
          onClick={onBack}
        >
          <Icon name="arrow_forward" size={12} className="rotate-180" />
          API 定义
        </button>
        <div className="max-w-[1280px] mx-auto mt-2 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold text-slate-900 tracking-tight">
                {definitionValue.name}
              </h1>
              {latestSummary && (
                <span className="font-mono text-[10px] text-slate-500 border border-slate-200 bg-slate-50 rounded px-1.5 py-0.5">
                  v{latestSummary.apiVersion}
                </span>
              )}
              {latestSummary && (
                <span className="text-[10px] text-slate-500 border border-slate-200 rounded px-1.5 py-0.5">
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
            </div>
            <p className="text-xs text-slate-500 mt-1 max-w-3xl">
              {definitionValue.description || "暂无描述。"}
            </p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-slate-500 mt-2">
              <span>
                当前选定修订{" "}
                <span className="font-mono text-slate-700">
                  {latestSummary ? `#${latestSummary.revision}` : "尚无"}
                </span>
              </span>
              {latestSummary && (
                <span>
                  接口规模 <StatsLine stats={latestSummary.stats} />
                </span>
              )}
              <span>
                适用版本{" "}
                {definitionValue.applicableProductVersionIds.length
                  ? `${definitionValue.applicableProductVersionIds.length} 个`
                  : "未指定"}
              </span>
              <span>最近更新 {formatDateTime(definitionValue.updatedAt)}</span>
              <span className="text-slate-400">
                负责人：{ownerLabel(definitionValue, directory)}
              </span>
            </div>
          </div>
          {writable && (
            <button
              type="button"
              className="px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold shadow-sm"
              onClick={() => setImportOpen(true)}
            >
              导入新修订
            </button>
          )}
        </div>
        {readOnlyReason && (
          <div className="max-w-[1280px] mx-auto mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
            {readOnlyReason}
          </div>
        )}
        {feedback && (
          <div
            role="status"
            className="max-w-[1280px] mx-auto mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800 flex items-center justify-between gap-2"
          >
            <span>{feedback}</span>
            <button
              type="button"
              className="text-emerald-700 underline"
              onClick={() => setFeedback(null)}
            >
              关闭
            </button>
          </div>
        )}
      </div>

      <div className="border-b border-slate-200 bg-white">
        <div className="max-w-[1280px] mx-auto px-6 flex items-center gap-1 overflow-x-auto">
          {(
            [
              ["overview", "概览", undefined],
              [
                "revisions",
                `修订记录 ${definitionValue.revisionCount}`,
                undefined,
              ],
              ["interfaces", "接口", undefined],
              ["models", "数据模型", undefined],
              ["security", "安全方案", undefined],
              ["settings", "设置", undefined],
            ] as const
          ).map(([key, label, pending]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                disabled={Boolean(pending)}
                title={pending ? `${pending} 交付后可用` : undefined}
                className={`px-3 py-2.5 text-xs font-medium border-b-2 whitespace-nowrap ${
                  active
                    ? "border-brand-600 text-brand-700"
                    : pending
                      ? "border-transparent text-slate-300 cursor-not-allowed"
                      : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
                onClick={() => setTab(key as DetailTab)}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 px-6 py-4 overflow-auto">
        <div className="max-w-[1280px] mx-auto">
          {tab === "overview" && (
            <OverviewTab
              definition={definitionValue}
              project={project}
              versions={versions}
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
            />
          )}
          {tab === "settings" && (
            <SettingsTab
              definition={definition}
              versions={versions}
              service={service}
              directory={directory}
              directoryError={directoryError}
              writable={writable}
              projectArchived={project.lifecycle === "archived"}
              deleteBlockedReason={deleteBlockedReason}
              onUpdated={handleUpdated}
              onDeleted={onBack}
            />
          )}
        </div>
      </div>

      {importOpen && writable && (
        <ImportRevisionDialog
          definition={definitionValue}
          service={service}
          demo={demoMode}
          onClose={() => setImportOpen(false)}
          onImported={handleImported}
        />
      )}
      {connectOpen && (
        <CoreConnectDialog
          requireOrganization
          onClose={() => setConnectOpen(false)}
          onConnect={(next) => {
            connect(next);
            setConnectOpen(false);
          }}
        />
      )}
    </main>
  );
}

function OverviewTab({
  definition,
  project,
  versions,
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
}: {
  definition: CoreApiDefinition;
  project: CoreProject;
  versions: CoreProjectVersion[];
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
}) {
  const versionNames = definition.applicableProductVersionIds.map((id) => {
    const version = versions.find((item) => item.versionId === id);
    return version ? `${version.name} (${version.key})` : id;
  });
  const validation = latestDetail?.validation;
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] text-sky-900">
        当前选定修订是不可变契约快照。导入新文件会生成新的定义修订，绝不覆盖既有修订；
        导入不等于发布，也不会改变当前激活 Publication。
      </div>

      {!latestSummary ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <p className="text-sm font-medium text-slate-700">尚无修订</p>
          <p className="text-[11px] text-slate-500 mt-1">
            该定义已创建，但还没有导入任何 OpenAPI 文档。
          </p>
          {writable && (
            <button
              type="button"
              className="mt-3 px-3 py-1.5 rounded-lg bg-brand-600 text-white text-xs font-semibold"
              onClick={onImport}
            >
              导入首个修订
            </button>
          )}
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[1fr_minmax(280px,360px)]">
          <div className="space-y-3">
            <section className="rounded-xl border border-slate-200 bg-white">
              <div className="px-4 py-3 border-b border-slate-100">
                <h2 className="text-xs font-semibold text-slate-800">
                  契约与业务定义
                </h2>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  API Contract Specification
                </p>
              </div>
              <div className="px-4 py-3 grid gap-3 sm:grid-cols-2 text-[11px]">
                <Field label="API 标题">{definition.name}</Field>
                <Field label="API 语义版本">
                  <span className="font-mono">{latestSummary.apiVersion}</span>
                </Field>
                <Field label="规范格式">
                  OpenAPI {latestSummary.openapiVersion} ·{" "}
                  {latestSummary.sourceFormat.toUpperCase()}
                </Field>
                <Field label="接口规模">
                  <StatsLine stats={latestSummary.stats} />
                </Field>
                <Field label="文档大小">
                  {formatBytes(latestSummary.byteSize)}
                </Field>
                <Field label="适用产品版本">
                  {versionNames.length ? versionNames.join("、") : "未指定"}
                </Field>
                <div className="sm:col-span-2">
                  <Field label="契约描述">
                    {definition.description || "暂无描述"}
                  </Field>
                </div>
              </div>
              <div className="px-4 pb-3">
                <div className="text-[10px] uppercase tracking-wide text-slate-400">
                  本修订验证结果
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-1">
                  <ValidationChip
                    state={latestSummary.validationState}
                    validation={validation}
                  />
                  {validation ? (
                    <span className="text-[11px] text-slate-500">
                      {validation.errorCount} 错误 · {validation.warningCount}{" "}
                      告警 · {validation.suggestionCount} 建议 · 共{" "}
                      {totalDiagnostics(validation)} 条诊断
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-400">
                      正在加载精确修订的诊断计数…
                    </span>
                  )}
                  <button
                    type="button"
                    className="text-[11px] text-brand-700 underline"
                    onClick={onOpenRevisions}
                  >
                    查看修订与验证
                  </button>
                </div>
                {latestDetailError && (
                  <p role="alert" className="text-[11px] text-rose-700 mt-1">
                    精确修订加载失败：{latestDetailError}
                  </p>
                )}
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white">
              <div className="px-4 py-3 border-b border-slate-100">
                <h2 className="text-xs font-semibold text-slate-800">
                  修订上下文与变更差异
                </h2>
              </div>
              <div className="px-4 py-3 text-[11px] space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    当前修订{" "}
                    <span className="font-mono">#{latestSummary.revision}</span>
                  </span>
                  <span className="text-slate-400">·</span>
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
                  <span className="text-slate-400">·</span>
                  <span>{formatDateTime(latestSummary.createdAt)}</span>
                </div>
                {latestDiff ? (
                  <>
                    <div className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2">
                      <div className="text-[10px] uppercase tracking-wide text-slate-400">
                        存储摘要差异
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-3">
                        <StatsDeltaLine stats={latestDiff.stats} />
                        <span className="text-slate-500">
                          验证{" "}
                          {validationLabel(latestDiff.validationState.from)} →{" "}
                          {validationLabel(latestDiff.validationState.to)}
                        </span>
                        <span className="text-slate-500">
                          大小 {formatDelta(latestDiff.byteSizeDelta)} B
                        </span>
                      </div>
                    </div>
                    <p className="text-[10px] text-slate-400">
                      差异来自存储的
                      RevisionSummary，不重新解析文档；端点级差异与
                      破坏性判定不在本页计算，请到「接口」页查看只读规范化快照。
                    </p>
                  </>
                ) : (
                  <p className="text-slate-500">
                    {summaryMatchesLatest === false
                      ? "修订摘要与精确详情不一致，已停止差异计算。"
                      : "这是首个修订，暂无可比较的前序基线。"}
                  </p>
                )}
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <h2 className="text-xs font-semibold text-slate-800">
                接口分组与代表性端点
              </h2>
              <p className="text-[11px] text-slate-500 mt-1">
                接口、数据模型与安全方案的只读规范化阅读见「接口」「数据模型」「安全方案」页；
                本页不重新解析原始文档，避免与冻结的存储统计产生第二套计数。
              </p>
            </section>
          </div>

          <div className="space-y-3">
            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <h2 className="text-xs font-semibold text-slate-800">
                站点发布与版本锁定
              </h2>
              <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                未接入。站点来源与 Publication 固定修订由 P6-T005
                交付；本页不显示
                运行监控、调用量或发布状态，也不会把导入当作发布。
              </p>
            </section>
            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <h2 className="text-xs font-semibold text-slate-800">定义设置</h2>
              <p className="text-[11px] text-slate-500 mt-1">
                标识：<span className="font-mono">{definition.slug}</span>
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                生命周期：
                {definition.lifecycle === "archived" ? "已归档" : "使用中"}
                ；归属项目：{project.name}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                负责人：{ownerLabel(definition, directory)}
              </p>
              <p className="text-[11px] text-slate-400 mt-2">
                负责人/团队只是责任元数据，不授予项目、空间或文档权限。
              </p>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-slate-400">
        {label}
      </div>
      <div className="text-slate-700 mt-0.5">{children}</div>
    </div>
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
  versions,
  service,
  directory,
  directoryError,
  writable,
  projectArchived,
  deleteBlockedReason,
  onUpdated,
  onDeleted,
}: {
  definition: Tagged<CoreApiDefinition>;
  versions: CoreProjectVersion[];
  service: ApiDefinitionService;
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
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setForm(apiDefinitionForm(definition.value));
    setProblem(null);
    setConflict(false);
  }, [definition.value.updatedAt, definition.value.apiDefinitionId]);

  const dirty = isApiDefinitionFormDirty(definition.value, form);
  const formError = apiDefinitionFormError(form);
  const canSave = writable && dirty && !formError && !saving;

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

  const remove = async () => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await service.deleteApiDefinition(definition.value.apiDefinitionId);
      setDeleteOpen(false);
      onDeleted();
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-3 max-w-3xl">
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="px-4 py-3 border-b border-slate-100">
          <h2 className="text-xs font-semibold text-slate-800">基本设置</h2>
          <p className="text-[10px] text-slate-400 mt-0.5">
            仅修改名称、描述与适用版本；保存使用 ETag 乐观锁。
          </p>
        </div>
        <form
          className="px-4 py-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="block">
            <span className="text-[11px] text-slate-500">名称</span>
            <input
              value={form.name}
              disabled={!writable}
              onChange={(event) =>
                setForm({ ...form, name: event.target.value })
              }
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs disabled:bg-slate-50"
            />
            {formError && (
              <span className="text-[10px] text-rose-700">{formError}</span>
            )}
          </label>
          <label className="block">
            <span className="text-[11px] text-slate-500">描述</span>
            <textarea
              value={form.description}
              disabled={!writable}
              rows={3}
              onChange={(event) =>
                setForm({ ...form, description: event.target.value })
              }
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs disabled:bg-slate-50"
            />
          </label>
          <div>
            <span className="text-[11px] text-slate-500">负责人 / 团队</span>
            <select
              value={
                form.ownerTeamId
                  ? `team:${form.ownerTeamId}`
                  : form.ownerUserId
                    ? `user:${form.ownerUserId}`
                    : ""
              }
              disabled={!writable || !directory}
              onChange={(event) => {
                const value = event.target.value;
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
                else setForm({ ...form, ownerUserId: null, ownerTeamId: null });
              }}
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs disabled:bg-slate-50"
            >
              <option value="">未指定（仅责任元数据）</option>
              {directory?.members.length ? (
                <optgroup label="项目成员">
                  {directory.members.map((member) => (
                    <option key={member.userId} value={`user:${member.userId}`}>
                      {member.displayName}（{member.userId}）
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {directory?.teams.length ? (
                <optgroup label="组织团队">
                  {directory.teams.map((team) => (
                    <option key={team.teamId} value={`team:${team.teamId}`}>
                      {team.name}（{team.teamId}）
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
            <span className="text-[10px] text-slate-400">
              {directoryError
                ? `负责人目录不可用：${directoryError}`
                : "负责人不授予权限；团队必须属于当前组织，用户需具备项目访问。"}
            </span>
          </div>
          <div>
            <span className="text-[11px] text-slate-500">适用产品版本</span>
            {versions.length === 0 ? (
              <p className="text-[11px] text-slate-400 mt-1">
                版本列表不可用；当前已选{" "}
                {form.applicableProductVersionIds.length} 个。
              </p>
            ) : (
              <div className="mt-1 max-h-40 overflow-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
                {versions.map((version) => {
                  const checked = form.applicableProductVersionIds.includes(
                    version.versionId,
                  );
                  return (
                    <label
                      key={version.versionId}
                      className="flex items-start gap-2 px-3 py-1.5 text-[11px] hover:bg-slate-50"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!writable}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            applicableProductVersionIds: event.target.checked
                              ? [
                                  ...form.applicableProductVersionIds,
                                  version.versionId,
                                ]
                              : form.applicableProductVersionIds.filter(
                                  (id) => id !== version.versionId,
                                ),
                          })
                        }
                      />
                      <span>
                        <span className="font-mono text-slate-700">
                          {version.key}
                        </span>{" "}
                        <span className="text-slate-500">
                          {version.name} · {versionStatusLabel(version.status)}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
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
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800 flex flex-wrap items-center justify-between gap-2"
            >
              <span>{problem}</span>
              {conflict && (
                <button
                  type="button"
                  className="underline"
                  onClick={() => window.location.reload()}
                >
                  重新载入
                </button>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={!dirty || saving}
              className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-500 disabled:opacity-50"
              onClick={() => setForm(apiDefinitionForm(definition.value))}
            >
              撤销修改
            </button>
            <button
              type="submit"
              disabled={!canSave}
              className="px-3 py-1.5 rounded-lg bg-brand-600 text-white text-xs font-semibold disabled:opacity-50"
            >
              {saving ? "正在保存…" : "保存设置"}
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-rose-200 bg-white">
        <div className="px-4 py-3 border-b border-rose-100">
          <h2 className="text-xs font-semibold text-rose-800">归档定义</h2>
          <p className="text-[10px] text-slate-500 mt-0.5">
            归档后冻结编辑与导入；定义不可恢复。既有修订保留，Publication 由
            P6-T005。
          </p>
        </div>
        <div className="px-4 py-3 text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <span>
            当前状态：
            {definition.value.lifecycle === "archived"
              ? "已归档（终态）"
              : "使用中"}
            {projectArchived ? " · 项目已归档，操作不可用" : ""}
          </span>
          {definition.value.lifecycle === "active" && (
            <button
              type="button"
              disabled={!writable || archiving}
              className="px-3 py-1.5 rounded-lg border border-rose-300 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
              onClick={() => setArchiveOpen(true)}
            >
              归档定义
            </button>
          )}
        </div>
        {archiveError && (
          <p role="alert" className="px-4 pb-3 text-[11px] text-rose-700">
            {archiveError}
          </p>
        )}
      </section>

      <section className="rounded-xl border border-rose-200 bg-white">
        <div className="px-4 py-3 border-b border-rose-100">
          <h2 className="text-xs font-semibold text-rose-800">删除定义</h2>
          <p className="text-[10px] text-slate-500 mt-0.5">
            仅在没有任何修订时可物理删除；删除不可恢复，slug
            会被释放。已有修订或已被站点 Publication 固定的定义只能归档。
          </p>
        </div>
        <div className="px-4 py-3 text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <span>
            当前修订数：{definition.value.revisionCount}
            {deleteBlockedReason ? ` · ${deleteBlockedReason}` : ""}
            {!deleteBlockedReason && definition.value.lifecycle === "archived"
              ? " · 已归档且无修订，仍可删除"
              : ""}
          </span>
          <button
            type="button"
            disabled={Boolean(deleteBlockedReason) || deleting}
            title={deleteBlockedReason ?? undefined}
            className="px-3 py-1.5 rounded-lg border border-rose-300 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 disabled:cursor-not-allowed"
            onClick={() => setDeleteOpen(true)}
          >
            删除定义
          </button>
        </div>
      </section>

      {deleteOpen && (
        <OverlayDialog
          label="删除 API 定义"
          onClose={() => setDeleteOpen(false)}
        >
          <div className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">
              删除 {definition.value.name}？
            </h2>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              {API_DEFINITION_DELETE_CONFIRMATION}
            </p>
            {deleteError && (
              <p role="alert" className="text-[11px] text-rose-700">
                {deleteError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600"
                onClick={() => setDeleteOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleting}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold disabled:opacity-50"
                onClick={() => void remove()}
              >
                {deleting ? "正在删除…" : "确认删除"}
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}

      {archiveOpen && (
        <OverlayDialog
          label="归档 API 定义"
          onClose={() => setArchiveOpen(false)}
        >
          <div className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">
              归档 {definition.value.name}？
            </h2>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              归档后不可编辑、不可导入新修订，且无法撤销。既有修订会保留；本操作不改变
              任何站点 Publication。
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600"
                onClick={() => setArchiveOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                disabled={archiving}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold disabled:opacity-50"
                onClick={() => void archive()}
              >
                {archiving ? "正在归档…" : "确认归档"}
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}
    </div>
  );
}
