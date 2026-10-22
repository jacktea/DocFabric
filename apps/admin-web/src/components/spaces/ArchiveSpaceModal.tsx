import React, { useState } from "react";
import type { SpaceItem } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";

interface ArchiveSpaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  space: SpaceItem;
  onConfirmArchive: () => Promise<void>;
}

export const ArchiveSpaceModal: React.FC<ArchiveSpaceModalProps> = ({
  isOpen,
  onClose,
  space,
  onConfirmArchive,
}) => {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 键盘收敛（P2-T013）：该弹窗由父组件常驻挂载并以 isOpen 控制，hook 必须在
  // 早退之前调用，否则 false→true 时 hook 数量变化会触发 React #310。
  const overlayRef = useDialogAccessibility({ onClose, active: isOpen });

  if (!isOpen) return null;

  const handleConfirm = async () => {
    try {
      setSubmitting(true);
      setError(null);
      await onConfirmArchive();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "归档知识空间失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="归档知识空间"
    >
      <div className="bg-white rounded-xl shadow-2xl border border-rose-100 w-full max-w-lg overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-6 py-5 border-b border-rose-100/80 bg-rose-50/50 flex items-start gap-4">
          <div className="w-10 h-10 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
            <Icon name="archive" size={22} />
          </div>
          <div className="flex-1">
            <h2 className="text-base font-bold text-slate-900">
              归档“{space.name}”？
            </h2>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              归档操作将冻结该空间的所有写入操作，并将其从后续站点发布构建中排除。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-4 text-xs text-slate-600 leading-relaxed">
          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-700 flex items-start gap-2">
              <Icon name="error" size={16} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="p-3.5 bg-slate-50 rounded-lg border border-slate-200 space-y-2">
            <p className="font-semibold text-slate-800">
              执行归档后的具体系统行为：
            </p>
            <ul className="list-disc pl-4 space-y-1 text-slate-600">
              <li>
                <strong>冻结新建与编辑：</strong>
                该空间内的所有既有文档、集合结构均变为只读，禁止新建文档或修改内容。
              </li>
              <li>
                <strong>保留历史与线上站点：</strong>空间内文档的不可变历史
                Revision、已生成的
                Publication制品以及当前已激活的线上站点保持原样可访问，不会中断服务。
              </li>
              <li>
                <strong>后续发布构建排除：</strong>
                新触发的站点发布构建默认不再解析该 Space
                内容（并在构建预览中提供提示）。
              </li>
              <li>
                <strong>与移除 membership 严格区分：</strong>
                从集合移除仅解除单条引用关系；归档则是对整个知识空间的冻结。
              </li>
            </ul>
          </div>

          <p className="text-[11px] text-amber-700 bg-amber-50 p-3 rounded-lg border border-amber-200">
            <strong>注意：</strong>
            归档为高影响操作，目前版本未开放自动恢复通道（Restore is out of
            scope）。如需重新启用，需管理员在后续版本或运维通道处理。
          </p>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 hover:bg-white transition-colors"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={submitting}
            className="px-4 py-2 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white rounded-lg text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5 disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Icon name="refresh" size={14} className="animate-spin" />
                正在归档...
              </>
            ) : (
              <>
                <Icon name="archive" size={14} />
                确认归档此空间
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
