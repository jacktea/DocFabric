import React, { useState, useEffect, useRef } from "react";
import { Icon } from "../common/Icon.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
import type { CreateSpaceInput } from "../../services/spaceService.ts";

interface CreateSpaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (data: CreateSpaceInput) => Promise<void>;
  projectId: string;
  /** false: CreateSpace is `{name}` only; extra demo fields are hidden. */
  demo?: boolean;
}

export const CreateSpaceModal: React.FC<CreateSpaceModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  demo = true,
}) => {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [defaultAudience, setDefaultAudience] = useState<
    "public" | "customer" | "partner" | "internal" | "private"
  >("customer");
  const [defaultLocale, setDefaultLocale] = useState("zh-CN");
  const [ownerTeam, setOwnerTeam] = useState("产品知识团队");
  const [ownerName, setOwnerName] = useState("李文华");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nameInputRef = useRef<HTMLInputElement>(null);
  // 键盘收敛（P2-T013）：Tab 循环/Esc 关闭/关闭后焦点恢复；首焦点由下方 name 输入自行管理。
  const overlayRef = useDialogAccessibility({
    onClose,
    active: isOpen,
    moveFocusOnOpen: false,
  });

  useEffect(() => {
    if (isOpen) {
      setName("");
      setSlug("");
      setDescription("");
      setDefaultAudience("customer");
      setDefaultLocale("zh-CN");
      setOwnerTeam("产品知识团队");
      setOwnerName("李文华");
      setError(null);
      setSubmitting(false);
      setTimeout(() => nameInputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("请输入知识空间名称");
      nameInputRef.current?.focus();
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      await onSubmit({
        name: name.trim(),
        ...(demo
          ? {
              slug: slug.trim() || undefined,
              description: description.trim() || undefined,
              defaultAudience,
              defaultLocale,
              ownerTeam,
              ownerName,
            }
          : {}),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建知识空间失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
    >
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-brand-50 text-brand-600 flex items-center justify-center border border-brand-100">
              <Icon name="folder_shared" size={18} />
            </div>
            <div>
              <h2
                id="modal-title"
                className="text-base font-semibold text-slate-800"
              >
                新建知识空间
              </h2>
              <p className="text-xs text-slate-500">
                划分项目内独立的文档结构、集合体系与默认分类
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1 rounded-md hover:bg-slate-100 transition-colors"
            aria-label="关闭"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={handleSubmit}
          className="flex-1 overflow-y-auto p-6 space-y-4"
        >
          {error && (
            <div
              id="create-space-error"
              className="p-3 bg-rose-50 border border-rose-200 rounded-lg flex items-start gap-2 text-rose-700 text-xs"
              role="alert"
            >
              <Icon name="error" size={16} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              空间名称 <span className="text-rose-500">*</span>
            </label>
            <input
              ref={nameInputRef}
              type="text"
              required
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "create-space-error" : undefined}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!slug || slug === name.toLowerCase().replace(/\s+/g, "-")) {
                  setSlug(
                    e.target.value
                      .toLowerCase()
                      .replace(/[^a-z0-9\s-]/g, "")
                      .trim()
                      .replace(/\s+/g, "-"),
                  );
                }
              }}
              placeholder="例如：用户指南、开发者知识、内部研发"
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              空间标识符 (Slug){demo ? "" : "（契约未提供）"}
            </label>
            <div className="flex items-center">
              <span className="px-3 py-2 bg-slate-100 border border-r-0 border-slate-300 rounded-l-lg text-xs text-slate-500 font-mono">
                /spaces/
              </span>
              <input
                type="text"
                value={slug}
                disabled={!demo}
                onChange={(e) => setSlug(e.target.value)}
                placeholder={
                  demo ? "user-guide" : "正式契约 CreateSpace 仅接受名称"
                }
                className="flex-1 px-3 py-2 bg-white border border-slate-300 rounded-r-lg text-sm font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors disabled:bg-slate-50 disabled:text-slate-400"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              空间描述{demo ? "" : "（契约未提供）"}
            </label>
            <textarea
              rows={2}
              value={description}
              disabled={!demo}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                demo
                  ? "简述该空间的面向对象、内容范畴及维护目的..."
                  : "正式契约 CreateSpace 仅接受名称"
              }
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors resize-none disabled:bg-slate-50 disabled:text-slate-400"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                新建文档默认受众{demo ? "" : "（契约未提供）"}
              </label>
              <select
                value={defaultAudience}
                disabled={!demo}
                onChange={(e) =>
                  setDefaultAudience(
                    e.target.value as
                      | "public"
                      | "customer"
                      | "partner"
                      | "internal"
                      | "private",
                  )
                }
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors disabled:bg-slate-50 disabled:text-slate-400"
              >
                <option value="customer">Customer (客户可见)</option>
                <option value="public">Public (公开受众)</option>
                <option value="partner">Partner (合作伙伴)</option>
                <option value="internal">Internal (内部员工)</option>
                <option value="private">Private (私密内容)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                默认主语言{demo ? "" : "（契约未提供）"}
              </label>
              <select
                value={defaultLocale}
                disabled={!demo}
                onChange={(e) => setDefaultLocale(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors disabled:bg-slate-50 disabled:text-slate-400"
              >
                <option value="zh-CN">简体中文 (zh-CN)</option>
                <option value="en-US">English (en-US)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                负责团队{demo ? "" : "（契约未提供）"}
              </label>
              <select
                value={ownerTeam}
                disabled={!demo}
                onChange={(e) => setOwnerTeam(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors disabled:bg-slate-50 disabled:text-slate-400"
              >
                <option value="产品知识团队">产品知识团队</option>
                <option value="API 团队">API 团队</option>
                <option value="研发效能团队">研发效能团队</option>
                <option value="运维团队">运维团队</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                空间负责人{demo ? "" : "（契约未提供）"}
              </label>
              <input
                type="text"
                value={ownerName}
                disabled={!demo}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder={
                  demo ? "例如：刘芳" : "正式契约 CreateSpace 仅接受名称"
                }
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors disabled:bg-slate-50 disabled:text-slate-400"
              />
            </div>
          </div>

          {!demo && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-900 leading-relaxed">
              真实 Core 模式：正式契约 <code>CreateSpace</code> 只接受
              <code>name</code>
              ；描述、Slug、默认值与负责人没有契约操作，提交时不会发送，也不会伪造。
            </div>
          )}

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-500 leading-relaxed">
            <span className="font-semibold text-slate-700">
              归属与语义说明：
            </span>
            空间创建后唯一归属于当前项目，1篇文档必须且仅属1个空间。受众与语言默认值仅用于后续新建文档，不影响已有文档。
          </div>

          {/* Footer */}
          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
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
              disabled={submitting}
              className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5 disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Icon name="refresh" size={14} className="animate-spin" />
                  创建中...
                </>
              ) : (
                <>
                  <Icon name="add" size={14} />
                  确认创建
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
