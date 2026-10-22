import React from "react";
import type {
  SpaceItem,
  DocumentItem,
  SpaceStats,
  CollectionItem,
} from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

interface SpaceOverviewTabProps {
  space: SpaceItem;
  stats: SpaceStats;
  collections: CollectionItem[];
  documents: DocumentItem[];
  /** false: contract-backed view; fields without a caliber render 未提供. */
  contractMode?: boolean;
  onNavigateTab: (tab: "structure" | "permissions" | "settings") => void;
  onCreateDocument: () => void;
}

export const SpaceOverviewTab: React.FC<SpaceOverviewTabProps> = ({
  space,
  stats,
  collections,
  documents,
  contractMode = false,
  onNavigateTab,
  onCreateDocument,
}) => {
  const isArchived = space.lifecycle === "archived";

  // 顶级集合列表（用于骨架预览）
  const rootCollections = collections
    .filter((c) => c.parentId === null)
    .sort((a, b) => (a.position ?? 1) - (b.position ?? 1));

  // 最近更新文档（前 5 篇；契约无时间戳时按契约顺序）
  const recentDocs = documents.slice(0, 5);
  const docsInCollection = (collectionId: string) =>
    documents.filter((d) => d.collections.some((c) => c.id === collectionId))
      .length;

  return (
    <div className="p-8 space-y-6 max-w-7xl mx-auto">
      {/* 顶部三栏指标看板 */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* 指标卡片 1：文档总数与编校态势 */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
              <span className="font-medium">文档总数</span>
              <span className="text-[11px] font-mono text-slate-400">
                Total Documents
              </span>
            </div>
            <div className="flex items-baseline gap-3">
              <span className="text-3xl font-bold text-slate-900 tracking-tight">
                {stats.totalDocs}
              </span>
              <span className="text-xs text-slate-500">
                (草稿 {stats.draftDocs} · 审核中 {stats.inReviewDocs} · 已批准{" "}
                {stats.approvedDocs})
              </span>
            </div>

            {/* 状态三段胶囊条 */}
            <div className="mt-4 space-y-1.5 text-xs text-slate-600">
              <div className="flex justify-between items-center text-[11px]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  已批准文档
                </span>
                <span className="font-semibold text-slate-800">
                  {stats.approvedDocs} 篇
                </span>
              </div>
              <div className="flex justify-between items-center text-[11px]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-500" />
                  审核中文档
                </span>
                <span className="font-semibold text-slate-800">
                  {stats.inReviewDocs} 篇
                </span>
              </div>
              <div className="flex justify-between items-center text-[11px]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-blue-500" />
                  草稿编写中
                </span>
                <span className="font-semibold text-slate-800">
                  {stats.draftDocs} 篇
                </span>
              </div>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 flex items-center justify-between">
            <button
              type="button"
              onClick={() => onNavigateTab("structure")}
              className="text-xs text-brand-600 hover:text-brand-700 font-medium inline-flex items-center gap-1"
            >
              查看内容结构
              <Icon name="arrow_forward" size={14} />
            </button>
            {!isArchived && (
              <button
                type="button"
                onClick={onCreateDocument}
                className="px-3 py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors inline-flex items-center gap-1"
              >
                <Icon name="add" size={14} />
                新建文档
              </button>
            )}
          </div>
        </div>

        {/* 指标卡片 2：内容概况与结构健康度 */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
              <span className="font-medium flex items-center gap-1.5">
                <Icon name="donut_small" size={16} className="text-brand-600" />
                内容概况
              </span>
              <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                结构健康度：正常 (≤3层)
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold text-slate-900">
                {stats.totalDocs} 篇文档
              </span>
              <span className="text-xs text-slate-400">
                · {collections.length} 个集合
              </span>
            </div>

            <div className="mt-4 space-y-2 text-xs text-slate-600">
              <div className="flex justify-between items-center py-1 border-b border-slate-50">
                <span className="text-slate-500">最大结构深度：</span>
                <span className="font-semibold text-slate-800">
                  {stats.maxDepth} 层
                </span>
              </div>
              <div className="flex justify-between items-center py-1 border-b border-slate-50">
                <span className="text-slate-500">根级直接文档：</span>
                <span className="font-semibold text-slate-800">
                  {stats.rootDocsCount} 篇
                </span>
              </div>
              <div className="flex justify-between items-center py-1">
                <span className="text-slate-500">多集合归属文档：</span>
                <span className="font-semibold text-brand-700">
                  {stats.multiCollectionDocsCount} 篇 (同实体不复制)
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-400">
            建议层级深度保持在 3 层以内，避免读者端目录过度嵌套
          </div>
        </div>

        {/* 指标卡片 3：生命周期发布态势分布 */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
              <span className="font-medium">生命周期发布态势分布</span>
              <span className="text-[11px] text-emerald-600 font-medium">
                已批准率 {stats.approvedRate}%
              </span>
            </div>

            {/* 综合彩色进度条 */}
            <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden flex my-3">
              <div
                style={{ width: `${stats.approvedRate}%` }}
                className="bg-emerald-500 h-full transition-all duration-500"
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
                className="bg-amber-400 h-full transition-all duration-500"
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
                className="bg-blue-400 h-full transition-all duration-500"
                title={`草稿 ${stats.draftDocs} 篇`}
              />
            </div>

            <div className="grid grid-cols-3 gap-2 mt-4 text-center">
              <div className="p-2 rounded bg-emerald-50/50 border border-emerald-100">
                <span className="block text-[11px] text-emerald-700">
                  已批准
                </span>
                <span className="text-base font-bold text-emerald-800">
                  {stats.approvedDocs}
                </span>
              </div>
              <div className="p-2 rounded bg-amber-50/50 border border-amber-100">
                <span className="block text-[11px] text-amber-700">审核中</span>
                <span className="text-base font-bold text-amber-800">
                  {stats.inReviewDocs}
                </span>
              </div>
              <div className="p-2 rounded bg-blue-50/50 border border-blue-100">
                <span className="block text-[11px] text-blue-700">草稿中</span>
                <span className="text-base font-bold text-blue-800">
                  {stats.draftDocs}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-400">
            只有“已批准”状态的确切修订才具备被发布站点引录资格
          </div>
        </div>
      </div>

      {/* 结构骨架预览与最近文档分栏 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* 左侧两栏：主要结构骨架预览 */}
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
          <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-4">
            <div className="flex items-center gap-2">
              <Icon
                name="folder_supervised"
                size={18}
                className="text-brand-600"
              />
              <h2 className="text-sm font-semibold text-slate-800">
                主要结构骨架预览
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab("structure")}
              className="text-xs text-brand-600 hover:text-brand-700 font-medium inline-flex items-center gap-1"
            >
              管理完整树形结构
              <Icon name="arrow_forward" size={12} />
            </button>
          </div>

          {/* 树形骨架预览区 */}
          <div className="space-y-2 font-sans text-xs">
            {/* 空间根节点 */}
            <div className="flex items-center gap-2 p-2 rounded-lg bg-slate-50 border border-slate-200 font-medium text-slate-800">
              <Icon name="folder_open" size={16} className="text-brand-600" />
              <span>{space.name} (空间根节点)</span>
              <span className="ml-auto text-[11px] font-mono text-slate-400">
                {collections.length} 集合 · {stats.totalDocs} 文档
              </span>
            </div>

            {/* 顶级集合列表预览 */}
            <div className="pl-6 space-y-2 border-l-2 border-slate-100 ml-3">
              {rootCollections.map((col) => {
                const subCols = collections.filter(
                  (c) => c.parentId === col.id,
                );
                return (
                  <div key={col.id} className="space-y-1.5">
                    <div className="flex items-center justify-between p-2 rounded bg-white hover:bg-slate-50 border border-slate-100 transition-colors">
                      <div className="flex items-center gap-2">
                        <Icon
                          name="folder"
                          size={16}
                          className="text-slate-400"
                        />
                        <span className="font-medium text-slate-700">
                          {col.name}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-400">
                        {subCols.length > 0
                          ? `${subCols.length} 个子集合 · `
                          : ""}
                        {docsInCollection(col.id)} 篇文档
                      </span>
                    </div>

                    {/* 子集合 */}
                    {subCols.length > 0 && (
                      <div className="pl-6 space-y-1 border-l border-slate-100 ml-2">
                        {subCols.map((sub) => (
                          <div
                            key={sub.id}
                            className="flex items-center justify-between p-1.5 rounded bg-slate-50/50 text-[11px] text-slate-600"
                          >
                            <div className="flex items-center gap-1.5">
                              <Icon
                                name="folder"
                                size={14}
                                className="text-slate-400"
                              />
                              <span>{sub.name}</span>
                            </div>
                            <span className="text-slate-400">
                              {docsInCollection(sub.id)} 篇
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* 根级直接文档简列 */}
              {stats.rootDocsCount > 0 && (
                <div className="p-2 rounded bg-amber-50/50 border border-amber-200/60 text-amber-800 text-[11px] flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Icon name="article" size={14} className="text-amber-600" />
                    <span>
                      根级直接文档 ({stats.rootDocsCount} 篇，未归入任何集合)
                    </span>
                  </div>
                  <span className="font-medium">空间直属</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 右侧一栏：引用站点与快捷信息 */}
        <div className="space-y-6">
          {/* 引用本空间的发布站点 */}
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
            <h3 className="text-xs font-semibold text-slate-800 mb-3 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Icon name="public" size={16} className="text-brand-600" />
                引用本空间的发布站点
              </span>
              <span className="text-[11px] font-normal text-slate-400">
                {space.sitesCount === undefined
                  ? "未提供"
                  : `${space.sitesCount} 个站点`}
              </span>
            </h3>

            {space.sites === undefined ? (
              <div className="p-4 bg-slate-50 rounded-lg text-center text-xs text-slate-400">
                发布站点信息未开放（Phase 3）
              </div>
            ) : space.sites.length > 0 ? (
              <div className="space-y-2">
                {space.sites.map((st) => (
                  <div
                    key={st.id}
                    className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 flex items-start justify-between gap-2"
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
                          className="text-slate-500"
                        />
                        <span className="text-xs font-semibold text-slate-800">
                          {st.name}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">
                        引用 {st.docCount} 篇已批准文档
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                      发布中
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 bg-slate-50 rounded-lg text-center text-xs text-slate-400">
                暂无发布站点引用本空间
              </div>
            )}

            <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-400 leading-relaxed">
              站点通过发布配置引用空间文档，空间的归档将停止后续新构建对本空间的解析，但不影响既有历史线上站点。
            </div>
          </div>

          {/* 空间基本属性快速摘要 */}
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm text-xs space-y-3">
            <h3 className="font-semibold text-slate-800 flex items-center gap-1.5">
              <Icon name="tune" size={16} className="text-slate-500" />
              空间属性摘要
            </h3>
            <div className="flex justify-between py-1 border-b border-slate-50">
              <span className="text-slate-500">负责团队</span>
              <span className="text-slate-800 font-medium">
                {space.ownerTeam ?? "未提供"}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-50">
              <span className="text-slate-500">空间负责人</span>
              <span className="text-slate-800 font-medium">
                {space.ownerName ?? "未提供"}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-50">
              <span className="text-slate-500">默认受众</span>
              <span className="text-brand-700 font-semibold uppercase text-[11px]">
                {space.defaultAudience ?? "未提供"}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-50">
              <span className="text-slate-500">默认适用版本</span>
              <span className="text-slate-700 font-mono">
                {space.defaultVersion ?? "未提供"}
              </span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-slate-500">权限模式</span>
              <span className="text-slate-700 font-medium">
                {space.permissionMode === undefined
                  ? "未提供（以权限页契约读取为准）"
                  : space.permissionMode === "restricted"
                    ? "受限访问 (Restricted)"
                    : "继承项目权限 (Inherit)"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 最近更新文档卡片列表 */}
      <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-4">
          <div className="flex items-center gap-2">
            <Icon name="history" size={18} className="text-slate-600" />
            <h2 className="text-sm font-semibold text-slate-800">
              {contractMode ? "文档列表（契约顺序）" : "最近更新文档"}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab("structure")}
            className="text-xs text-brand-600 hover:text-brand-700 font-medium inline-flex items-center gap-1"
          >
            查看全部 {stats.totalDocs} 篇文档
            <Icon name="arrow_forward" size={12} />
          </button>
        </div>

        <div className="divide-y divide-slate-100 text-xs">
          {recentDocs.map((doc) => {
            const primaryCol =
              doc.collections.find((c) => c.isPrimary) ?? doc.collections[0];
            const isMultiCol = doc.collections.length > 1;

            return (
              <div
                key={doc.id}
                className="py-3 flex items-center justify-between hover:bg-slate-50/70 px-2 rounded-lg transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-7 h-7 rounded bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                    <Icon name="article" size={16} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900 truncate">
                        {doc.title}
                      </span>
                      {doc.editorialState === "approved" && (
                        <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                          已批准
                        </span>
                      )}
                      {doc.editorialState === "draft" && (
                        <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-blue-50 text-blue-700 border border-blue-200">
                          草稿
                        </span>
                      )}
                      {doc.editorialState === "in_review" && (
                        <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                          审核中
                        </span>
                      )}
                      {isMultiCol && (
                        <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 flex items-center gap-0.5">
                          <Icon name="link" size={10} />
                          多集合引用
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      主集合：{primaryCol ? primaryCol.name : "空间根节点"} ·
                      {contractMode
                        ? " 契约未提供更新时间戳"
                        : ` 最后更新：${doc.lastUpdated} (${doc.lastUpdatedBy})`}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onNavigateTab("structure")}
                    className="px-2.5 py-1 text-slate-600 hover:text-brand-600 hover:bg-white rounded border border-slate-200 text-xs font-medium transition-colors"
                  >
                    在结构中定位
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
