import React, { useState, useEffect, useRef } from "react";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
import type { Organization, Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import {
  defaultProjectService,
  type ProjectService,
} from "../../services/projectService.ts";

interface CreateProjectModalProps {
  currentOrg: Organization;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (project: Project) => void;
  projectService?: ProjectService;
}

export const CreateProjectModal: React.FC<CreateProjectModalProps> = ({
  currentOrg,
  isOpen,
  onClose,
  onSuccess,
  projectService = defaultProjectService,
}) => {
  const [name, setName] = useState("");
  const [defaultLocale, setDefaultLocale] = useState("zh-CN");
  const [template, setTemplate] = useState<"blank">("blank");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isOpen) {
      setName("");
      setDefaultLocale("zh-CN");
      setTemplate("blank");
      setErrorMsg(null);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  // 键盘收敛（P2-T013）：Tab 循环/Esc 关闭/关闭后焦点恢复；输入焦点由下方 autoFocus/ref 自行管理。
  const overlayRef = useDialogAccessibility({
    onClose,
    active: isOpen,
    moveFocusOnOpen: false,
  });

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMsg("请输入项目名称");
      inputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);

    try {
      const created = await projectService.createProject({
        organizationId: currentOrg.id,
        name: name.trim(),
        defaultLocale,
        template,
      });

      onSuccess(created);
      onClose();
    } catch (err: unknown) {
      if (err instanceof Error) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("创建项目失败，请重试");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in"
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-project-title"
    >
      <div
        ref={modalRef}
        className="w-full max-w-lg bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden text-slate-800"
      >
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
          <div>
            <h2
              id="create-project-title"
              className="text-base font-bold text-slate-900 tracking-tight"
            >
              新建项目
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              在「{currentOrg.name}」组织下创建知识库与发布渠道项目
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            aria-label="关闭"
          >
            <Icon name="close" size={20} />
          </button>
        </div>

        {/* Modal Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {errorMsg && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg flex items-center gap-2">
              <Icon name="error" size={16} className="shrink-0 text-red-500" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Project Name */}
          <div>
            <label
              htmlFor="project-name-input"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              项目名称 <span className="text-red-500">*</span>
            </label>
            <input
              id="project-name-input"
              ref={inputRef}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：AirPLM、GateFlow、技术研发手册…"
              maxLength={64}
              className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 placeholder:text-slate-400 text-slate-800"
              disabled={submitting}
            />
            <span className="text-[11px] text-slate-400 mt-1 block">
              最多 64 个字符，同一组织内项目名称不可重复。
            </span>
          </div>

          {/* Default Locale */}
          <div>
            <label
              htmlFor="project-locale-select"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              默认语言 (Default Locale) <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <select
                id="project-locale-select"
                value={defaultLocale}
                onChange={(e) => setDefaultLocale(e.target.value)}
                className="w-full h-9 pl-3 pr-8 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 appearance-none text-slate-800 cursor-pointer"
                disabled={submitting}
              >
                <option value="zh-CN">中文（简体）(zh-CN)</option>
                <option value="en-US">English (en-US)</option>
                <option value="ja-JP">日本語 (ja-JP)</option>
              </select>
              <Icon
                name="expand_more"
                size={18}
                className="absolute right-2.5 top-2.5 text-slate-400 pointer-events-none"
              />
            </div>
            <span className="text-[11px] text-slate-400 mt-1 block">
              用于新建文档及发布站点的基础语言环境。
            </span>
          </div>

          {/* Project Template (Initialization Only) */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              初始化模板 (Project Template)
            </label>
            <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/60 space-y-2">
              <div className="flex items-start gap-2.5">
                <input
                  type="radio"
                  id="template-blank"
                  name="project-template"
                  checked={template === "blank"}
                  onChange={() => setTemplate("blank")}
                  className="mt-0.5 text-brand-600 focus:ring-brand-500 cursor-pointer"
                />
                <label
                  htmlFor="template-blank"
                  className="text-xs font-medium text-slate-800 cursor-pointer"
                >
                  空白项目 (Blank Project)
                  <p className="text-[11px] text-slate-500 font-normal mt-0.5">
                    从零创建空项目结构。遵循 ADR-009 与设计冻结决定：Project
                    Template 仅用于创建时一次性初始化，不形成永久项目类型实体。
                  </p>
                </label>
              </div>
            </div>
          </div>

          {/* Modal Actions */}
          <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="h-8 px-4 text-xs font-medium text-slate-600 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || !name.trim()}
              className="h-8 px-4 text-xs font-medium text-white bg-brand-700 hover:bg-brand-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Icon name="sync" size={14} className="animate-spin" />
                  <span>创建中…</span>
                </>
              ) : (
                <>
                  <Icon name="add" size={16} />
                  <span>创建项目</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
