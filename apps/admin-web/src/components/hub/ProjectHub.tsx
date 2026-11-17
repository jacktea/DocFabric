import React, { useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  ConsoleIcon,
  toast,
} from "@docfabric/ui";
import type { Organization, Project } from "../../types.ts";
import type { ViewError } from "../common/listStates.ts";
import type { ProjectService } from "../../services/projectService.ts";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { PageHeader, PageShell } from "../patterns/PageHeader.tsx";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { ProjectCard } from "./ProjectCard.tsx";
import { ProjectFilterToolbar } from "./ProjectFilterToolbar.tsx";
import { CreateProjectModal } from "./CreateProjectModal.tsx";

interface ProjectHubProps {
  currentOrg: Organization;
  projects: Project[];
  loading?: boolean;
  error?: ViewError | null;
  enterError?: ViewError | null;
  demo?: boolean;
  onConnectRequest?: () => void;
  initialSearchTerm?: string;
  initialCreateModalOpen?: boolean;
  onEnterProject: (project: Project) => void;
  onProjectCreated?: (project: Project) => void;
  onRetry?: () => void;
  projectService?: ProjectService;
}

export const ProjectHub: React.FC<ProjectHubProps> = ({
  currentOrg,
  projects,
  loading = false,
  error = null,
  enterError = null,
  demo = true,
  onConnectRequest,
  initialSearchTerm = "",
  initialCreateModalOpen = false,
  onEnterProject,
  onProjectCreated,
  onRetry,
  projectService,
}) => {
  const [searchTerm, setSearchTerm] = useState(initialSearchTerm);
  const [statusFilter, setStatusFilter] = useState("all");
  const [teamFilter, setTeamFilter] = useState("all");
  const [sortBy, setSortBy] = useState(demo ? "updated" : "name");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [createModalOpen, setCreateModalOpen] = useState(
    initialCreateModalOpen,
  );

  React.useEffect(() => {
    setSearchTerm(initialSearchTerm);
  }, [initialSearchTerm]);

  React.useEffect(() => {
    setCreateModalOpen(initialCreateModalOpen);
  }, [initialCreateModalOpen]);

  // 获取所有独立团队
  const teams = useMemo(() => {
    if (!demo) return [];
    const set = new Set<string>();
    projects.forEach((p) => {
      if (p.team) set.add(p.team);
    });
    return Array.from(set);
  }, [projects, demo]);

  // 核心指标统计（仅演示模式有口径；真实 Core 契约不提供这些计数）
  const metricsReady = !loading && !error;
  const totalContents = useMemo(
    () =>
      demo && metricsReady
        ? projects.reduce((acc, p) => acc + (p.contentCount || 0), 0)
        : null,
    [projects, demo, metricsReady],
  );
  const totalSites = useMemo(
    () =>
      demo && metricsReady
        ? projects.reduce((acc, p) => acc + (p.sitesCount || 0), 0)
        : null,
    [projects, demo, metricsReady],
  );
  const totalMembers = useMemo(
    () =>
      demo && metricsReady
        ? projects.reduce((acc, p) => acc + (p.membersCount || 0), 0)
        : null,
    [projects, demo, metricsReady],
  );

  // 筛选与排序
  const filteredProjects = useMemo(() => {
    return projects
      .filter((p) => {
        if (statusFilter !== "all" && p.status !== statusFilter) return false;
        if (demo && teamFilter !== "all" && p.team !== teamFilter) return false;
        if (searchTerm.trim()) {
          const term = searchTerm.toLowerCase().trim();
          return (
            p.name.toLowerCase().includes(term) ||
            p.code.toLowerCase().includes(term) ||
            p.description.toLowerCase().includes(term) ||
            (demo &&
              (p.version.toLowerCase().includes(term) ||
                p.team.toLowerCase().includes(term)))
          );
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "name") return a.name.localeCompare(b.name, "zh-CN");
        if (demo && sortBy === "content")
          return b.contentCount - a.contentCount;
        if (demo && sortBy === "sites") return b.sitesCount - a.sitesCount;
        return 0; // 默认最近更新排序（演示模式）／契约顺序（真实模式）
      });
  }, [projects, searchTerm, statusFilter, teamFilter, sortBy, demo]);

  // 最近访问项目（取前 2 个活跃项目）；真实 Core 无访问时间口径，不展示该区块
  const recentProjects = useMemo(() => {
    if (!demo) return [];
    return projects.filter((p) => p.status !== "archived").slice(0, 2);
  }, [projects, demo]);

  const handleCreateSuccess = (newProject: Project) => {
    toast.success(`项目「${newProject.name}」创建成功！`);
    onProjectCreated?.(newProject);
  };

  // 未就绪或失败态不得将项目计数伪造为 0
  const projectCountLabel = loading
    ? "加载中"
    : error
      ? "未就绪"
      : String(projects.length);

  return (
    <PageShell>
      {/* Page Header & Org Stats Card */}
      <div className="space-y-4 border-b border-border pb-4">
        <PageHeader
          title="项目"
          description={currentOrg.fullName}
          actions={
            <Button type="button" onClick={() => setCreateModalOpen(true)}>
              <ConsoleIcon name="add" size={16} />
              <span>新建项目</span>
            </Button>
          }
        />

        {/* Global Org Stats */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-3 text-[13px] tabular-nums text-muted-foreground">
          <div className="flex items-center gap-1.5">
            <span>
              <strong className="font-mono font-semibold text-foreground">
                {projectCountLabel}
              </strong>{" "}
              个项目
            </span>
          </div>
          <span aria-hidden="true" className="text-border">
            ·
          </span>
          <div className="flex items-center gap-1.5">
            <ConsoleIcon name="menu_book" size={16} />
            <span>
              <strong className="font-mono font-semibold text-foreground">
                {totalContents ?? "未提供"}
              </strong>{" "}
              项知识内容
            </span>
          </div>
          <span aria-hidden="true" className="text-border">
            ·
          </span>
          <div className="flex items-center gap-1.5">
            <ConsoleIcon name="public" size={16} />
            <span>
              <strong className="font-mono font-semibold text-foreground">
                {totalSites ?? "未提供"}
              </strong>{" "}
              个发布站点
            </span>
          </div>
          <span aria-hidden="true" className="text-border">
            ·
          </span>
          <div className="flex items-center gap-1.5">
            <ConsoleIcon name="groups" size={16} />
            <span>
              <strong className="font-mono font-semibold text-foreground">
                {totalMembers ?? "未提供"}
              </strong>{" "}
              位成员
            </span>
          </div>
          {!demo && (
            <span className="text-xs text-muted-foreground">
              内容、站点及成员统计暂不可用
            </span>
          )}
        </div>
      </div>

      {/* Loading State */}
      {loading && (
        <AsyncState
          state="loading"
          variant="page"
          loadingLabel="正在加载项目列表"
          className="px-0 py-0"
        />
      )}

      {/* 共享 401/403/网络状态 */}
      {error && !loading && (
        <AsyncState
          error={error}
          title="加载项目列表失败"
          primaryAction={
            onRetry ? { label: "重试", onClick: onRetry } : undefined
          }
          secondaryAction={
            onConnectRequest
              ? { label: "重新登录", onClick: onConnectRequest }
              : undefined
          }
          className="p-0"
        />
      )}

      {/* 进入项目被拒绝（同形 404 / 403） */}
      {enterError && !loading && (
        <Alert variant="destructive">
          <ConsoleIcon name="error" size={16} />
          <AlertDescription>{enterError.message}</AlertDescription>
        </Alert>
      )}

      {/* Normal Content Flow */}
      {!loading && !error && (
        <div className="space-y-6">
          {/* Empty State: 组织下完全没有项目 */}
          {projects.length === 0 ? (
            <Card className="border-2 border-dashed shadow-xs">
              <CardContent className="p-4">
                <AsyncState
                  state="empty"
                  icon="folder_open"
                  title="当前组织暂无项目"
                  description={`在「${currentOrg.name}」中创建您的第一个项目，统一管理领域文档、FAQ、API 规范以及多端发布渠道。`}
                  primaryAction={{
                    label: "立即新建项目",
                    onClick: () => setCreateModalOpen(true),
                  }}
                />
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Recent Projects Section */}
              {recentProjects.length > 0 && (
                <section aria-label="最近访问" className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                      <ConsoleIcon
                        name="history"
                        size={18}
                        className="text-muted-foreground"
                      />
                      <span>最近访问</span>
                    </h2>
                    <span className="text-xs text-muted-foreground">
                      按近期编辑与浏览时间排序
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {recentProjects.map((p) => (
                      <Card
                        key={`recent-${p.id}`}
                        className="group gap-0 py-0 shadow-xs transition-colors hover:border-input"
                      >
                        <CardContent className="flex items-start justify-between gap-2 p-4">
                          <div className="flex min-w-0 flex-1 items-start gap-3 pr-2">
                            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-sm font-semibold text-foreground">
                              {p.code}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-bold text-foreground transition-colors group-hover:text-primary">
                                  {p.name}
                                </span>
                                {p.version && (
                                  <StatusBadge
                                    tone="neutral"
                                    className="px-1.5 py-0 font-mono text-[11px]"
                                  >
                                    {p.version}
                                  </StatusBadge>
                                )}
                              </div>
                              {p.description && (
                                <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                                  {p.description}
                                </p>
                              )}
                              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <span className="font-mono">
                                  {p.contentCount} 项内容
                                </span>
                                <span>·</span>
                                <span className="font-mono">
                                  {p.sitesCount} 个站点
                                </span>
                                <span>·</span>
                                <span>{p.lastVisited}</span>
                              </div>
                            </div>
                          </div>

                          <div className="ml-2 flex shrink-0 items-center">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => onEnterProject(p)}
                            >
                              <span>进入项目</span>
                              <ConsoleIcon name="arrow_forward" size={14} />
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </section>
              )}

              {/* Filter & View Toolbar */}
              <ProjectFilterToolbar
                searchTerm={searchTerm}
                onSearchChange={setSearchTerm}
                statusFilter={statusFilter}
                onStatusFilterChange={setStatusFilter}
                teamFilter={teamFilter}
                onTeamFilterChange={setTeamFilter}
                sortBy={sortBy}
                onSortByChange={setSortBy}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                teams={teams}
                metricsAvailable={demo}
              />

              {/* All Projects Cards Section */}
              <section aria-label="全部项目" className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                    <span>全部项目</span>
                    <StatusBadge
                      tone="neutral"
                      className="px-1.5 py-0 font-mono text-xs"
                    >
                      {filteredProjects.length}
                    </StatusBadge>
                  </h2>
                </div>

                {filteredProjects.length === 0 ? (
                  <Card className="border-2 border-dashed shadow-xs">
                    <CardContent className="p-4">
                      <AsyncState
                        state="no-results"
                        title="未找到符合条件的项目"
                        description="当前筛选条件未匹配到任何项目。您可以尝试清除关键词或重置筛选状态。"
                        primaryAction={{
                          label: "重置所有筛选",
                          onClick: () => {
                            setSearchTerm("");
                            setStatusFilter("all");
                            setTeamFilter("all");
                          },
                        }}
                      />
                    </CardContent>
                  </Card>
                ) : viewMode === "grid" ? (
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {filteredProjects.map((p) => (
                      <ProjectCard
                        key={p.id}
                        project={p}
                        viewMode="grid"
                        onEnterProject={onEnterProject}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredProjects.map((p) => (
                      <ProjectCard
                        key={p.id}
                        project={p}
                        viewMode="list"
                        onEnterProject={onEnterProject}
                      />
                    ))}
                  </div>
                )}
              </section>

              {/* Template Initialization Callout */}
              <Card className="bg-muted/60 shadow-xs">
                <CardContent className="flex flex-col items-start justify-between gap-3 p-4 sm:flex-row sm:items-center">
                  <div className="flex items-center gap-3">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-accent text-primary">
                      <ConsoleIcon name="auto_stories" size={20} />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-foreground">
                          从空白模板开始
                        </span>
                        <span className="text-border">·</span>
                        <span className="text-xs text-muted-foreground">
                          快速初始化项目结构
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        模板为新项目提供初始结构
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setCreateModalOpen(true)}
                  >
                    初始化新项目
                  </Button>
                </CardContent>
              </Card>
            </>
          )}
        </div>
      )}

      {/* Create Project Modal */}
      <CreateProjectModal
        currentOrg={currentOrg}
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        projectService={projectService}
        onSuccess={handleCreateSuccess}
      />
    </PageShell>
  );
};
