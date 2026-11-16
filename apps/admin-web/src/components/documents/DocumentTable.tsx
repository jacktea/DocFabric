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

  const editorialStates: Record<
    EditorialState,
    { label: string; dot: string }
  > = {
    draft: { label: "草稿", dot: "bg-amber-500" },
    in_review: { label: "审核中", dot: "bg-orange-600" },
    approved: { label: "已批准", dot: "bg-emerald-600" },
    archived: { label: "已归档", dot: "bg-slate-500" },
  };

  const renderEditorialState = (
    state: EditorialState,
    revisionText: string,
  ) => {
    const entry = editorialStates[state];
    if (!entry) return null;
    return (
      <div>
        <div className="flex items-center gap-2 whitespace-nowrap font-medium text-[var(--console-ink)]">
          <span
            aria-hidden="true"
            className={`h-2 w-2 shrink-0 rounded-full ${entry.dot}`}
          />
          {entry.label}
        </div>
        {revisionText && (
          <div className="console-muted mt-1 text-xs tabular-nums">
            {revisionText}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      role="region"
      aria-label="文档表格"
      tabIndex={0}
      className="overflow-x-auto focus-visible:outline-offset-[-2px]"
    >
      <table className="w-full text-left border-collapse text-[13px] min-w-[1100px] tabular-nums">
        {/* 表头 */}
        <thead>
          <tr className="bg-[var(--console-sidebar)] border-b border-[var(--console-line)] font-medium h-10">
            <th className="py-2 pl-4 pr-2 w-8">
              <input
                type="checkbox"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someSelected;
                }}
                onChange={(e) => onSelectAll(e.target.checked)}
                className="h-4 w-4 accent-[var(--console-accent)] cursor-pointer"
                aria-label="全选当前页文档"
                title="全选当前页文档"
              />
            </th>
            <th className="py-2 px-3 font-semibold text-slate-700 min-w-[240px]">
              文档标题与摘要
            </th>
            <th className="py-2 px-3 font-semibold text-slate-700 w-32">
              编校状态
            </th>
            <th className="py-2 px-3 font-semibold text-slate-700 w-24">
              知识空间
            </th>
            <th className="py-2 px-3 font-semibold text-slate-700 w-48 min-w-[160px]">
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
            <th className="py-2 px-3 font-semibold text-slate-700 w-32">
              负责人
            </th>
            <th className="py-2 px-3 font-semibold text-slate-700 w-36">
              最近更新
            </th>
            <th className="py-2 pl-2 pr-4 font-semibold text-slate-700 text-right w-28">
              操作
            </th>
          </tr>
        </thead>

        {/* 表体 */}
        <tbody className="divide-y divide-[var(--console-line)]">
          {documents.map((doc) => {
            const isChecked = selectedDocIds.has(doc.id);
            return (
              <tr
                key={doc.id}
                data-testid={`document-row-${doc.id}`}
                className={`transition-colors focus-within:[&>td:first-child]:shadow-[inset_2px_0_var(--console-accent)] ${
                  isChecked
                    ? "bg-[var(--console-selected)]"
                    : "hover:bg-[var(--console-canvas)]"
                }`}
              >
                {/* 勾选框 */}
                <td className="py-3 pl-4 pr-2 align-top">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    aria-label={`选择 ${doc.title}`}
                    onChange={() => onToggleSelect(doc.id)}
                    className="h-4 w-4 accent-[var(--console-accent)] mt-0.5 cursor-pointer"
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
                        className="font-medium text-[var(--console-ink)] hover:text-[var(--console-accent)] leading-snug line-clamp-1 text-left"
                      >
                        {doc.title}
                      </button>
                      {/* 正式契约未提供文档摘要口径时如实留空（真实模式），不伪造文案 */}
                      {doc.summary && (
                        <p className="console-muted text-xs mt-0.5 line-clamp-1">
                          {doc.summary}
                        </p>
                      )}
                    </div>
                  </div>
                </td>

                {/* 编校状态 */}
                <td className="py-3 px-3 align-top whitespace-nowrap">
                  {renderEditorialState(doc.editorialState, doc.revisionText)}
                </td>

                {/* 知识空间 */}
                <td className="py-3 px-3 align-top whitespace-nowrap">
                  <span className="text-slate-700">{doc.spaceName}</span>
                </td>

                {/* 集合归属 (多 Collection membership 聚合) */}
                <td className="py-3 px-3 align-top min-w-[160px]">
                  {doc.collections.length === 0 ? (
                    <span className="console-muted text-xs font-normal">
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
                        <span className="console-muted">{loc}</span>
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
                      <span className="console-muted" key={aud}>
                        {aud}
                      </span>
                    ))}
                  </div>
                </td>

                {/* 负责人（真实模式：契约只提供 ownerUserId 标识，无显示名/团队） */}
                <td className="py-3 px-3 align-top whitespace-nowrap">
                  <div className="text-xs text-slate-800 font-medium">
                    {doc.ownerName}
                  </div>
                  {doc.ownerTeam && (
                    <div className="console-muted text-xs">{doc.ownerTeam}</div>
                  )}
                </td>

                {/* 最近更新（契约未提供时间戳口径时显式未开放，真实模式） */}
                <td className="py-3 px-3 align-top whitespace-nowrap">
                  {doc.lastUpdated ? (
                    <>
                      <div className="text-[11px] text-slate-600">
                        {doc.lastUpdated}
                      </div>
                      <div className="console-muted text-xs">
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
                          className="text-[var(--console-accent)] hover:text-[var(--console-accent-strong)] font-medium text-xs px-1.5 py-0.5 rounded hover:bg-[var(--console-selected)] transition-colors"
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => onSubmitReview?.(doc)}
                          className="text-[var(--console-secondary)] hover:text-[var(--console-ink)] text-xs px-1.5 py-0.5 rounded hover:bg-[var(--console-hover)] transition-colors"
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
                          className="text-[var(--console-secondary)] hover:text-[var(--console-ink)] font-medium text-xs px-1.5 py-0.5 rounded hover:bg-[var(--console-hover)] transition-colors"
                        >
                          打开
                        </button>
                        <button
                          type="button"
                          onClick={() => onCreateNewDraft?.(doc)}
                          className="text-[var(--console-secondary)] hover:text-[var(--console-accent)] text-xs px-1.5 py-0.5 rounded hover:bg-[var(--console-hover)] transition-colors"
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
