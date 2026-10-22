import React, { useState } from "react";
import type { CollectionItem, DocumentItem } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";

interface AddDocumentMembershipModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetCollection: CollectionItem;
  spaceDocuments: DocumentItem[];
  onAddMembership: (documentId: string, asPrimary: boolean) => Promise<void>;
}

export const AddDocumentMembershipModal: React.FC<
  AddDocumentMembershipModalProps
> = ({
  isOpen,
  onClose,
  targetCollection,
  spaceDocuments,
  onAddMembership,
}) => {
  const [selectedDocId, setSelectedDocId] = useState<string>("");
  const [asPrimary, setAsPrimary] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  // 筛选出尚未属于当前集合的文档
  const eligibleDocs = spaceDocuments.filter(
    (doc) => !doc.collections.some((c) => c.id === targetCollection.id),
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDocId) {
      setError("请选择要添加的文档");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      await onAddMembership(selectedDocId, asPrimary);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "添加集合归属失败");
    } finally {
      setSubmitting(false);
    }
  };

  // 键盘收敛（P2-T013）：焦点移入/Tab 循环/Esc 关闭/关闭后焦点恢复。
  const overlayRef = useDialogAccessibility({ onClose });
  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="添加已有文档到集合"
    >
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-brand-50 text-brand-600 flex items-center justify-center border border-brand-100">
              <Icon name="add_link" size={18} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-800">
                添加已有文档到集合
              </h2>
              <p className="text-xs text-slate-500">
                目标集合：
                <span className="font-semibold text-slate-700">
                  {targetCollection.name}
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1 rounded-md hover:bg-slate-100 transition-colors"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        {/* Body */}
        <form
          onSubmit={handleSubmit}
          className="p-6 space-y-4 flex-1 overflow-y-auto"
        >
          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 flex items-start gap-2">
              <Icon name="error" size={16} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              选择本空间内的已有文档 <span className="text-rose-500">*</span>
            </label>
            {eligibleDocs.length === 0 ? (
              <div className="p-4 bg-slate-50 rounded-lg border border-slate-200 text-xs text-slate-500 text-center">
                当前空间内的所有文档均已属于该集合
              </div>
            ) : (
              <select
                value={selectedDocId}
                onChange={(e) => setSelectedDocId(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors"
                required
              >
                <option value="">-- 请选择文档 --</option>
                {eligibleDocs.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.title} (
                    {doc.editorialState === "approved" ? "已批准" : "草稿"} ·{" "}
                    {doc.collections.length === 0
                      ? "根级直接文档"
                      : `已属 ${doc.collections.length} 集合`}
                    )
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200">
            <input
              type="checkbox"
              id="set-primary"
              checked={asPrimary}
              onChange={(e) => setAsPrimary(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500 cursor-pointer"
            />
            <label
              htmlFor="set-primary"
              className="text-xs text-slate-700 cursor-pointer"
            >
              <span className="font-semibold block text-slate-800">
                设为该文档的主集合 (Primary Collection)
              </span>
              <span className="text-slate-500 text-[11px] leading-relaxed block mt-0.5">
                主集合用于确定文档默认的面包屑导航层级。每篇文档最多有 1
                个主集合；若取消勾选，则作为次级引用归属。
              </span>
            </label>
          </div>

          <div className="p-3 bg-brand-50/50 border border-brand-100 rounded-lg text-[11px] text-brand-900 leading-relaxed space-y-1">
            <span className="font-semibold flex items-center gap-1">
              <Icon name="info" size={14} className="text-brand-600" />
              架构与业务不变量提示：
            </span>
            <p>
              同一文档在多个集合中出现仅增加 membership 引用，
              <strong>绝不复制文档内容或分叉版本</strong>
              。后续对该文档的任何编辑或提审都作用于同一个文档实体。
            </p>
          </div>

          {/* Footer */}
          <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || eligibleDocs.length === 0}
              className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5 disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Icon name="refresh" size={14} className="animate-spin" />
                  保存中...
                </>
              ) : (
                <>
                  <Icon name="link" size={14} />
                  确认添加归属
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
