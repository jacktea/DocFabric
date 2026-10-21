import React, { useEffect } from "react";
import type { CoreCreateSnippet } from "../../services/snippetService.ts";

const DEFAULT_BODY: CoreCreateSnippet["body"] = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "paragraph",
      id: "snp-new-intro",
      content: [
        {
          type: "text",
          text: "在此编写可复用片段内容；保存为工作副本后可提交审核冻结为不可变修订。",
        },
      ],
    },
  ],
};

export const CreateSnippetModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onCreate: (input: CoreCreateSnippet) => Promise<void> | void;
}> = ({ isOpen, onClose, onCreate }) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;
  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = (form.get("name") as string).trim();
    const locale = form.get("locale") as string;
    if (!name) return;
    void onCreate({ name, locale, body: structuredClone(DEFAULT_BODY) });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label="新建复用内容"
    >
      <div className="w-full max-w-md bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
          <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
            <span className="material-symbols-outlined text-indigo-600">
              token
            </span>
            新建复用内容
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600"
            aria-label="关闭新建复用内容"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          <div>
            <label className="block text-slate-700 font-medium mb-1">
              复用内容名称 *
            </label>
            <input
              name="name"
              type="text"
              required
              placeholder="例如：企业安全与合规提示"
              className="w-full h-8 px-2.5 border border-slate-200 rounded-md outline-none focus:border-indigo-600"
            />
          </div>
          <div>
            <label className="block text-slate-700 font-medium mb-1">
              初始语言（首个 Locale）*
            </label>
            <select
              name="locale"
              defaultValue="zh-CN"
              aria-label="初始语言"
              className="w-full h-8 px-2 border border-slate-200 rounded-md bg-white outline-none focus:border-indigo-600"
            >
              <option value="zh-CN">简体中文 (zh-CN)</option>
              <option value="en-US">English (en-US)</option>
            </select>
            <p className="text-[10px] text-slate-400 mt-1">
              每个语言拥有独立工作副本与批准指针；其余语言后续在此编辑器中扩展。
            </p>
          </div>
          <div>
            <label className="block text-slate-700 font-medium mb-1">
              初始正文
            </label>
            <div className="border border-slate-200 rounded-md p-2.5 text-slate-500 bg-slate-50 leading-relaxed">
              将以一段正文说明作为 KDoc 初始工作副本；进入编辑器后可插入
              Callout、代码块等知识块。
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
            >
              取消
            </button>
            <button
              type="submit"
              className="h-8 px-3.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white font-medium shadow-sm"
            >
              创建并进入编辑器
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
