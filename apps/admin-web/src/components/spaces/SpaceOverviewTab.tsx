import { Card, ConsoleIcon as Icon, Button } from "@docfabric/ui";
import React, { useMemo } from "react";
import type {
  SpaceItem,
  DocumentItem,
  SpaceStats,
  SpaceTreeNodeItem,
} from "../../types.ts";
import { buildSpaceTree, nodeLabel } from "./spaceTreeModel.ts";

const MAX_OVERVIEW_ROOT_BRANCHES = 20;
const MAX_OVERVIEW_CHILD_NODES = 12;

interface SpaceOverviewTabProps {
  space: SpaceItem;
  stats: SpaceStats;
  treeNodes: SpaceTreeNodeItem[];
  documents: DocumentItem[];
  /** false: contract-backed view; fields without a caliber render 未提供. */
  contractMode?: boolean;
  onNavigateTab: (tab: "workspace" | "permissions" | "settings") => void;
  onOpenDocument?: (documentId: string) => void;
  onCreateDocument?: () => void;
}

export const SpaceOverviewTab: React.FC<SpaceOverviewTabProps> = ({
  space,
  stats,
  treeNodes,
  documents,
  contractMode = false,
  onNavigateTab,
  onOpenDocument,
  onCreateDocument,
}) => {
  const treeBranches = useMemo(() => buildSpaceTree(treeNodes), [treeNodes]);
  const previewBranches = useMemo(
    () => treeBranches.slice(0, MAX_OVERVIEW_ROOT_BRANCHES),
    [treeBranches],
  );
  const folderCount = useMemo(
    () =>
      stats.folderCount ?? treeNodes.filter((n) => n.kind === "folder").length,
    [stats.folderCount, treeNodes],
  );

  // 最近更新文档（前 5 篇；契约无时间戳时按契约顺序）
  const recentDocs = documents.slice(0, 5);

  return (
    <div className="space-y-3.5">
      {/* 顶部三栏指标看板 */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        {/* 指标卡片 1：文档总数与编校态势 */}
        <Card className="gap-0 p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-muted-foreground mb-2">
              <span className="font-medium">文档总数</span>
              <span className="text-[11px] font-mono text-muted-foreground">
                Total Documents
              </span>
            </div>
            <div className="flex items-baseline gap-3">
              <span className="text-3xl font-bold text-foreground tracking-tight">
                {stats.totalDocs}
              </span>
              <span className="text-xs text-muted-foreground">
                (草稿 {stats.draftDocs} · 审核中 {stats.inReviewDocs} · 已批准{" "}
                {stats.approvedDocs})
              </span>
            </div>

            {/* 状态三段胶囊条 */}
            <div className="mt-4 space-y-1.5 text-xs text-muted-foreground">
              <div className="flex justify-between items-center text-[11px]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-success" />
                  已批准文档
                </span>
                <span className="font-semibold text-foreground">
                  {stats.approvedDocs} 篇
                </span>
              </div>
              <div className="flex justify-between items-center text-[11px]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-warning" />
                  审核中文档
                </span>
                <span className="font-semibold text-foreground">
                  {stats.inReviewDocs} 篇
                </span>
              </div>
              <div className="flex justify-between items-center text-[11px]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-info" />
                  草稿编写中
                </span>
                <span className="font-semibold text-foreground">
                  {stats.draftDocs} 篇
                </span>
              </div>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-border flex items-center justify-between">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => onNavigateTab("workspace")}
              className="text-primary hover:text-primary inline-flex items-center gap-1"
            >
              进入文档工作区
              <Icon name="arrow_forward" size={14} />
            </Button>
            {onCreateDocument && (
              <Button size="sm" type="button" onClick={onCreateDocument}>
                <Icon name="add" size={14} />
                新建文档
              </Button>
            )}
          </div>
        </Card>

        {/* 指标卡片 2：内容概况与结构健康度 */}
        <Card className="gap-0 p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-muted-foreground mb-2">
              <span className="font-medium flex items-center gap-1.5">
                <Icon name="donut_small" size={16} className="text-primary" />
                内容概况
              </span>
              <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-success-surface text-success-surface-foreground border border-success-border">
                {stats.maxDepth <= 3
                  ? "结构健康度：正常 (≤3层)"
                  : `深度：${stats.maxDepth} 层`}
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold text-foreground">
                {stats.totalDocs} 篇文档
              </span>
              <span className="text-xs text-muted-foreground">
                · {folderCount} 个文件夹
              </span>
            </div>

            <div className="mt-4 space-y-2 text-xs text-muted-foreground">
              <div className="flex justify-between items-center py-1 border-b border-border">
                <span className="text-muted-foreground">最大结构深度：</span>
                <span className="font-semibold text-foreground">
                  {stats.maxDepth} 层
                </span>
              </div>
              <div className="flex justify-between items-center py-1 border-b border-border">
                <span className="text-muted-foreground">根级直接节点：</span>
                <span className="font-semibold text-foreground">
                  {stats.rootNodesCount} 个
                </span>
              </div>
              <div className="flex justify-between items-center py-1">
                <span className="text-muted-foreground">根级直接文档：</span>
                <span className="font-semibold text-primary">
                  {stats.rootDocsCount} 篇
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-border text-[11px] text-muted-foreground">
            建议层级深度保持在 3 层以内，避免读者端目录过度嵌套
          </div>
        </Card>

        {/* 指标卡片 3：生命周期发布态势分布 */}
        <Card className="gap-0 p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-muted-foreground mb-2">
              <span className="font-medium">生命周期发布态势分布</span>
              <span className="text-[11px] text-success-surface-foreground font-medium">
                已批准率 {stats.approvedRate}%
              </span>
            </div>

            {/* 综合彩色进度条 */}
            <div className="w-full h-3 bg-muted rounded-full overflow-hidden flex my-3">
              <div
                style={{ width: `${stats.approvedRate}%` }}
                className="bg-success h-full transition-[width] duration-500"
                title={`已批准 ${stats.approvedDocs} 篇`}
              />
              <div
                style={{
                  width: `${
                    stats.totalDocs > 0
                      ? Math.round(
                          (stats.inReviewDocs / stats.totalDocs) * 1000,
                        ) / 10
                      : 0
                  }%`,
                }}
                className="bg-warning-surface h-full transition-[width] duration-500"
                title={`审核中 ${stats.inReviewDocs} 篇`}
              />
              <div
                style={{
                  width: `${
                    stats.totalDocs > 0
                      ? Math.round((stats.draftDocs / stats.totalDocs) * 1000) /
                        10
                      : 0
                  }%`,
                }}
                className="bg-info-surface h-full transition-[width] duration-500"
                title={`草稿 ${stats.draftDocs} 篇`}
              />
            </div>

            <div className="grid grid-cols-3 gap-2 mt-4 text-center">
              <div className="p-2 rounded bg-success-surface border border-success-border">
                <span className="block text-[11px] text-success-surface-foreground">
                  已批准
                </span>
                <span className="text-base font-bold text-success-surface-foreground">
                  {stats.approvedDocs}
                </span>
              </div>
              <div className="p-2 rounded bg-warning-surface border border-warning-border">
                <span className="block text-[11px] text-warning-surface-foreground">
                  审核中
                </span>
                <span className="text-base font-bold text-warning-surface-foreground">
                  {stats.inReviewDocs}
                </span>
              </div>
              <div className="p-2 rounded bg-info-surface border border-info-border">
                <span className="block text-[11px] text-info-surface-foreground">
                  草稿中
                </span>
                <span className="text-base font-bold text-info-surface-foreground">
                  {stats.draftDocs}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-border text-[11px] text-muted-foreground">
            只有“已批准”状态的确切修订才具备被发布站点引录资格
          </div>
        </Card>
      </div>

      {/* 结构骨架预览与最近文档分栏 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* 左侧两栏：主要结构骨架预览 */}
        <Card className="lg:col-span-2 gap-0 p-6">
          <div className="flex items-center justify-between pb-4 border-b border-border mb-4">
            <div className="flex items-center gap-2">
              <Icon
                name="folder_supervised"
                size={18}
                className="text-primary"
              />
              <h2 className="text-sm font-semibold text-foreground">
                主要结构骨架预览
              </h2>
            </div>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => onNavigateTab("workspace")}
              className="text-primary hover:text-primary inline-flex items-center gap-1"
            >
              管理完整空间树
              <Icon name="arrow_forward" size={12} />
            </Button>
          </div>

          {/* 树形骨架预览区 */}
          <div className="space-y-2 font-sans text-xs">
            {/* 空间根节点 */}
            <div className="flex items-center gap-2 p-2 rounded-lg bg-muted border border-border font-medium text-foreground">
              <Icon name="folder_open" size={16} className="text-primary" />
              <span>{space.name} (空间根节点)</span>
              <span className="ml-auto text-[11px] font-mono text-muted-foreground">
                {folderCount} 文件夹 · {stats.totalDocs} 文档
              </span>
            </div>

            {/* 顶级节点列表预览 */}
            <div className="pl-6 space-y-2 border-l-2 border-border ml-3">
              {previewBranches.length === 0 ? (
                <div className="p-3 rounded bg-muted/50 text-muted-foreground text-xs">
                  暂无目录或文档，请前往文档工作区创建内容。
                </div>
              ) : (
                <>
                  {previewBranches.map((branch) => {
                    const visibleChildren = branch.children.slice(
                      0,
                      MAX_OVERVIEW_CHILD_NODES,
                    );
                    const hiddenChildrenCount =
                      branch.children.length - visibleChildren.length;
                    return (
                      <div key={branch.node.nodeId} className="space-y-1.5">
                        <div className="flex items-center justify-between p-2 rounded bg-surface hover:bg-secondary border border-border transition-colors">
                          <div className="flex items-center gap-2 min-w-0">
                            <Icon
                              name={
                                branch.node.kind === "folder"
                                  ? "folder"
                                  : "article"
                              }
                              size={16}
                              className="text-muted-foreground shrink-0"
                            />
                            <span className="font-medium text-foreground truncate">
                              {nodeLabel(branch.node)}
                            </span>
                          </div>
                          <span className="text-[11px] text-muted-foreground shrink-0">
                            {branch.children.length > 0
                              ? `${branch.children.length} 个直接子项`
                              : branch.node.kind === "folder"
                                ? "空文件夹"
                                : "文档节点"}
                          </span>
                        </div>

                        {visibleChildren.length > 0 && (
                          <div className="pl-6 space-y-1 border-l border-border ml-2">
                            {visibleChildren.map((sub) => (
                              <div
                                key={sub.node.nodeId}
                                className="flex items-center justify-between p-1.5 rounded bg-muted text-[11px] text-muted-foreground"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <Icon
                                    name={
                                      sub.node.kind === "folder"
                                        ? "folder"
                                        : "article"
                                    }
                                    size={14}
                                    className="text-muted-foreground shrink-0"
                                  />
                                  <span className="truncate">
                                    {nodeLabel(sub.node)}
                                  </span>
                                </div>
                                <span className="text-muted-foreground shrink-0">
                                  {sub.children.length > 0
                                    ? `${sub.children.length} 子项`
                                    : sub.node.kind === "folder"
                                      ? "文件夹"
                                      : "文档"}
                                </span>
                              </div>
                            ))}
                            {hiddenChildrenCount > 0 && (
                              <div className="px-2 py-1 text-[11px] text-muted-foreground">
                                还有 {hiddenChildrenCount}{" "}
                                个子项未展开，请前往文档工作区查看…
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {treeBranches.length > previewBranches.length && (
                    <div className="flex items-center justify-between rounded bg-muted/60 px-3 py-2 text-[11px] text-muted-foreground">
                      <span>
                        已截断展示前 {previewBranches.length} 个顶层节点（共{" "}
                        {treeBranches.length} 个）
                      </span>
                      <Button
                        variant="link"
                        size="xs"
                        type="button"
                        onClick={() => onNavigateTab("workspace")}
                        className="h-auto p-0 text-[11px]"
                      >
                        在工作区查看完整目录
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </Card>

        {/* 右侧一栏：引用站点与快捷信息 */}
        <div className="space-y-3.5">
          {/* 引用本空间的发布站点 */}
          <Card className="gap-0 p-4">
            <h3 className="text-xs font-semibold text-foreground mb-3 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Icon name="public" size={16} className="text-primary" />
                引用本空间的发布站点
              </span>
              <span className="text-[11px] font-normal text-muted-foreground">
                {space.sitesCount === undefined
                  ? "未提供"
                  : `${space.sitesCount} 个站点`}
              </span>
            </h3>

            {space.sites === undefined ? (
              <div className="p-4 bg-muted rounded-lg text-center text-xs text-muted-foreground">
                发布站点信息未开放（Phase 3）
              </div>
            ) : space.sites.length > 0 ? (
              <div className="space-y-2">
                {space.sites.map((st) => (
                  <div
                    key={st.id}
                    className="p-3 rounded-lg bg-muted border border-border flex items-start justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center gap-1.5">
                        <Icon
                          name={
                            st.type === "developer_portal"
                              ? "terminal"
                              : "language"
                          }
                          size={14}
                          className="text-muted-foreground"
                        />
                        <span className="text-xs font-semibold text-foreground">
                          {st.name}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-1">
                        引用 {st.docCount} 篇已批准文档
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-success-surface text-success-surface-foreground border border-success-border">
                      发布中
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 bg-muted rounded-lg text-center text-xs text-muted-foreground">
                暂无发布站点引用本空间
              </div>
            )}

            <div className="mt-4 pt-3 border-t border-border text-[11px] text-muted-foreground leading-relaxed">
              站点通过发布配置引用空间文档，空间的归档将停止后续新构建对本空间的解析，但不影响既有历史线上站点。
            </div>
          </Card>

          {/* 空间基本属性快速摘要 */}
          <Card className="gap-0 p-5 text-xs space-y-3">
            <h3 className="font-semibold text-foreground flex items-center gap-1.5">
              <Icon name="tune" size={16} className="text-muted-foreground" />
              空间属性摘要
            </h3>
            <div className="flex justify-between py-1 border-b border-border">
              <span className="text-muted-foreground">负责团队</span>
              <span className="text-foreground font-medium">
                {space.ownerTeam ?? "未提供"}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-border">
              <span className="text-muted-foreground">空间负责人</span>
              <span className="text-foreground font-medium">
                {space.ownerName ?? "未提供"}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-border">
              <span className="text-muted-foreground">默认受众</span>
              <span className="text-primary font-semibold uppercase text-[11px]">
                {space.defaultAudience ?? "未提供"}
              </span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-muted-foreground">权限模式</span>
              <span className="text-foreground font-medium">
                {space.permissionMode === undefined
                  ? "未提供（以权限页契约读取为准）"
                  : space.permissionMode === "restricted"
                    ? "受限访问 (Restricted)"
                    : "继承项目权限 (Inherit)"}
              </span>
            </div>
          </Card>
        </div>
      </div>

      {/* 最近更新文档卡片列表 */}
      <Card className="gap-0 p-6">
        <div className="flex items-center justify-between pb-3 border-b border-border mb-4">
          <div className="flex items-center gap-2">
            <Icon name="history" size={18} className="text-muted-foreground" />
            <h2 className="text-sm font-semibold text-foreground">
              {contractMode ? "文档列表（契约顺序）" : "最近更新文档"}
            </h2>
          </div>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => onNavigateTab("workspace")}
            className="text-primary hover:text-primary inline-flex items-center gap-1"
          >
            查看全部 {stats.totalDocs} 篇文档
            <Icon name="arrow_forward" size={12} />
          </Button>
        </div>

        <div className="divide-y divide-border text-xs">
          {recentDocs.map((doc) => {
            const pathLabel =
              doc.ancestorPath.length > 0
                ? doc.ancestorPath.map((a) => a.title).join(" / ")
                : "空间根目录";

            return (
              <div
                key={doc.id}
                className="py-3 flex items-center justify-between hover:bg-muted px-2 rounded-lg transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-7 h-7 rounded bg-muted text-muted-foreground flex items-center justify-center shrink-0">
                    <Icon name="article" size={16} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-foreground truncate">
                        {doc.title}
                      </span>
                      {doc.editorialState === "approved" && (
                        <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-success-surface text-success-surface-foreground border border-success-border">
                          已批准
                        </span>
                      )}
                      {doc.editorialState === "draft" && (
                        <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-info-surface text-info-surface-foreground border border-info-border">
                          草稿
                        </span>
                      )}
                      {doc.editorialState === "in_review" && (
                        <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-warning-surface text-warning-surface-foreground border border-warning-border">
                          审核中
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      目录路径：{pathLabel} ·
                      {contractMode
                        ? " 契约未提供更新时间戳"
                        : ` 最后更新：${doc.lastUpdated} (${doc.lastUpdatedBy})`}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={() =>
                      onOpenDocument
                        ? onOpenDocument(doc.id)
                        : onNavigateTab("workspace")
                    }
                  >
                    在工作区打开
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
};
