import React from "react";
import type { DocumentItem, EditorialState } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

interface DocumentTableProps {
  documents: DocumentItem[];
  selectedDocIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onSelectAll: (checked: boolean) => void;
  onOpenDocument?: (doc: DocumentItem) => void;
  onEditDocument?: (doc: DocumentItem) => void;
  onSubmitReview?: (doc: DocumentItem) => void;
  onReviewNow?: (doc: DocumentItem) => void;
  onCreateNewDraft?: (doc: DocumentItem) => void;
}

export const DocumentTable: React.FC<DocumentTableProps> = ({
  documents,
  selectedDocIds,
  onToggleSelect,
  onSelectAll,
  onOpenDocument,
  onEditDocument,
  onSubmitReview,
  onReviewNow,
  onCreateNewDraft,
}) => {
  const allSelected =
    documents.length > 0 && documents.every((d) => selectedDocIds.has(d.id));
  const someSelected =
    documents.some((d) => selectedDocIds.has(d.id)) && !allSelected;

  // 渲染编校状态徽章
  const renderEditorialStateBadge = (
    state: EditorialState,
    revisionText: string,
  ) => {
    switch (state) {
      case "draft":
        return (
          <div>
            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
              <span>草稿</span>
            </div>
            {revisionText && (
              <div className="text-[10px] text-slate-400 mt-1 font-mono">
                {revisionText}
              </div>
            )}
          </div>
        );
      case "in_review":
        return (
          <div>
            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium bg-orange-50 text-orange-700 border border-orange-200">
              <span className="w-1.5 h-1.5 rounded-full bg-orange-500" />
              <span>审核中</span>
            </div>
            {revisionText && (
              <div className="text-[10px] text-slate-400 mt-1 font-mono">
                {revisionText}
              </div>
            )}
          </div>
        );
      case "approved":
        return (
          <div>
            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
              <span>已批准</span>
            </div>
            {revisionText && (
              <div className="text-[10px] text-slate-400 mt-1 font-mono">
                {revisionText}
              </div>
            )}
          </div>
        );
      case "archived":
        return (
          <div>
            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
              <span>已归档</span>
            </div>
            {revisionText && (
              <div className="text-[10px] text-slate-400 mt-1 font-mono">
                {revisionText}
              </div>
            )}
          </div>
        );
      default:
        return null;
    }
  };

  // 渲染受众标签
  const renderAudienceBadge = (audience: string) => {
    switch (audience.toLowerCase()) {
      case "customer":
        return (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-50 text-blue-700 border border-blue-100/80">
            Customer
          </span>
        );
      case "partner":
        return (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-50 text-purple-700 border border-purple-100/80">
            Partner
          </span>
        );
      case "internal":
        return (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-100/80">
            Internal
          </span>
        );
      case "public":
        return (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
            Public
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600">
            {audience}
          </span>
        );
    }
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse text-xs min-w-[1100px]">
        {/* 表头 */}
        <thead>
          <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-500 font-medium h-9">
            <th className="py-2 pl-3.5 pr-2 w-8">
              <input
                type="checkbox"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someSelected;
                }}
                onChange={(e) => onSelectAll(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 h-3.5 w-3.5 cursor-pointer"
                title="全选当前页文档"
              />
            </th>
            <th className="py-2 px-3 font-semibold text-slate-700 min-w-[240px]">
              文档标题与摘要
            </th>
            <th className="py-2 px-2.5 font-semibold text-slate-700 w-32">
              编校状态
            </th>
            <th className="py-2 px-2.5 font-semibold text-slate-700 w-24">
              知识空间
            </th>
            <th className="py-2 px-2.5 font-semibold text-slate-700 w-48 min-w-[160px]">
              集合归属
            </th>
            <th className="py-2 px-2 font-semibold text-slate-700 w-24">
              语言
            </th>
            <th className="py-2 px-2 font-semibold text-slate-700 w-24">
              适用版本
            </th>
            <th className="py-2 px-2 font-semibold text-slate-700 w-28">
              受众
            </th>
            <th className="py-2 px-2.5 font-semibold text-slate-700 w-32">
              负责人
            </th>
            <th className="py-2 px-2.5 font-semibold text-slate-700 w-36">
              最近更新
            </th>
            <th className="py-2 pl-2 pr-4 font-semibold text-slate-700 text-right w-28">
              操作
            </th>
          </tr>
        </thead>

        {/* 表体 */}
        <tbody className="divide-y divide-slate-100 font-body-sm">
          {documents.map((doc) => {
            const isChecked = selectedDocIds.has(doc.id);
            return (
              <tr
                key={doc.id}
                data-testid={`document-row-${doc.id}`}
                className={`transition-colors group ${
                  isChecked
                    ? "bg-indigo-50/40"
                    : doc.editorialState === "archived"
                      ? "hover:bg-slate-50/80 opacity-85"
                      : "hover:bg-indigo-50/20"
                }`}
              >
                {/* 勾选框 */}
                <td className="py-3 pl-3.5 pr-2 align-top">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => onToggleSelect(doc.id)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 h-3.5 w-3.5 mt-0.5 cursor-pointer"
                  />
                </td>

                {/* 标题与摘要 (单行一标识) */}
                <td className="py-3 px-3 align-top">
                  <div className="flex items-start gap-2">
                    <Icon
                      name={doc.icon || "article"}
                      size={18}
                      className="text-slate-400 mt-0.5 shrink-0"
                    />
                    <div>
                      <button
                        type="button"
                        onClick={() => onOpenDocument?.(doc)}
                        className="font-medium text-slate-900 hover:text-indigo-600 leading-snug line-clamp-1 text-left"
                      >
                        {doc.title}
                      </button>
                      {/* 正式契约未提供文档摘要口径时如实留空（真实模式），不伪造文案 */}
                      {doc.summary && (
                        <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-1">
                          {doc.summary}
                        </p>
                      )}
                    </div>
                  </div>
                </td>

                {/* 编校状态 */}
                <td className="py-3 px-2.5 align-top whitespace-nowrap">
                  {renderEditorialStateBadge(
                    doc.editorialState,
                    doc.revisionText,
                  )}
                </td>

                {/* 知识空间 */}
                <td className="py-3 px-2.5 align-top whitespace-nowrap">
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-700">
                    {doc.spaceName}
                  </span>
                </td>

                {/* 集合归属 (多 Collection membership 聚合) */}
                <td className="py-3 px-2.5 align-top min-w-[160px]">
                  {doc.collections.length === 0 ? (
                    <span className="text-[11px] text-slate-400 font-normal">
                      Space 根节点
                    </span>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {doc.collections.map((col) =>
                        col.isPrimary ? (
                          <span
                            key={col.id}
                            title="主集合 (Primary Collection)"
                            className="inline-flex items-center whitespace-nowrap text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200"
                          >
                            ★ {col.name}
                          </span>
                        ) : (
                          <span
                            key={col.id}
                            className="inline-flex items-center whitespace-nowrap text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600"
                          >
                            {col.name}
                          </span>
                        ),
                      )}
                    </div>
                  )}
                </td>

                {/* 语言 (多语言 Variant 聚合展示) */}
                <td className="py-3 px-2 align-top whitespace-nowrap font-mono text-[11px] text-slate-600">
                  <div className="flex items-center gap-1">
                    {doc.locales.map((loc, idx) => (
                      <React.Fragment key={loc}>
                        {idx > 0 && <span className="text-slate-400">·</span>}
                        <span className="bg-slate-100 px-1 py-0.5 rounded">
                          {loc}
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                </td>

                {/* 适用版本 */}
                <td className="py-3 px-2 align-top whitespace-nowrap">
                  <span className="text-[11px] font-mono text-slate-700">
                    {doc.applicableVersions.join(", ")}
                  </span>
                </td>

                {/* 受众 */}
                <td className="py-3 px-2 align-top whitespace-nowrap">
                  <div className="flex flex-wrap items-center gap-1">
                    {doc.audiences.map((aud) => (
                      <React.Fragment key={aud}>
                        {renderAudienceBadge(aud)}
                      </React.Fragment>
                    ))}
                  </div>
                </td>

                {/* 负责人（真实模式：契约只提供 ownerUserId 标识，无显示名/团队） */}
                <td className="py-3 px-2.5 align-top whitespace-nowrap">
                  <div className="text-xs text-slate-800 font-medium">
                    {doc.ownerName}
                  </div>
                  {doc.ownerTeam && (
                    <div className="text-[10px] text-slate-400">
                      {doc.ownerTeam}
                    </div>
                  )}
                </td>

                {/* 最近更新（契约未提供时间戳口径时显式未开放，真实模式） */}
                <td className="py-3 px-2.5 align-top whitespace-nowrap">
                  {doc.lastUpdated ? (
                    <>
                      <div className="text-[11px] text-slate-600">
                        {doc.lastUpdated}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        由 {doc.lastUpdatedBy}
                      </div>
                    </>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-500 border border-slate-200"
                      title="正式契约未提供文档更新时间戳口径"
                    >
                      未开放
                    </span>
                  )}
                </td>

                {/* 操作列 (具备权限的安全操作) */}
                <td className="py-3 pl-2 pr-4 align-top text-right whitespace-nowrap">
                  <div className="flex items-center justify-end gap-1.5">
                    {doc.editorialState === "draft" && (
                      <>
                        <button
                          type="button"
                          onClick={() => onEditDocument?.(doc)}
                          className="text-indigo-600 hover:text-indigo-800 font-medium text-xs px-1.5 py-0.5 rounded hover:bg-indigo-50 transition-colors"
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => onSubmitReview?.(doc)}
                          className="text-slate-600 hover:text-slate-900 text-xs px-1.5 py-0.5 rounded hover:bg-slate-100 transition-colors"
                        >
                          提交审核
                        </button>
                      </>
                    )}

                    {doc.editorialState === "approved" && (
                      <>
                        <button
                          type="button"
                          onClick={() => onOpenDocument?.(doc)}
                          className="text-slate-700 hover:text-slate-900 font-medium text-xs px-1.5 py-0.5 rounded hover:bg-slate-100 transition-colors"
                        >
                          打开
                        </button>
                        <button
                          type="button"
                          onClick={() => onCreateNewDraft?.(doc)}
                          className="text-slate-600 hover:text-indigo-600 text-xs px-1.5 py-0.5 rounded hover:bg-slate-100 transition-colors"
                        >
                          创建新草稿
                        </button>
                      </>
                    )}

                    {doc.editorialState === "in_review" && (
                      <>
                        <button
                          type="button"
                          onClick={() => onReviewNow?.(doc)}
                          className="bg-orange-50 border border-orange-200 text-orange-700 hover:bg-orange-100 font-semibold text-xs px-2 py-0.5 rounded transition-colors"
                        >
                          即刻审核
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenDocument?.(doc)}
                          className="text-slate-600 hover:text-slate-900 text-xs px-1 py-0.5 rounded hover:bg-slate-100 transition-colors"
                        >
                          查看
                        </button>
                      </>
                    )}

                    {doc.editorialState === "archived" && (
                      <button
                        type="button"
                        onClick={() => onOpenDocument?.(doc)}
                        className="text-slate-600 hover:text-slate-900 text-xs px-1.5 py-0.5 rounded hover:bg-slate-100 transition-colors"
                      >
                        查看归档
                      </button>
                    )}

                    <button
                      type="button"
                      className="text-slate-400 hover:text-slate-600 p-0.5 rounded hover:bg-slate-100 transition-colors"
                      title="更多操作"
                    >
                      <Icon name="more_horiz" size={16} />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
