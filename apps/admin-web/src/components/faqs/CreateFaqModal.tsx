import { useState } from "react";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { newBlockId } from "@docfabric/kdoc-editor/core";
import type { FaqAnswer } from "../../services/faqService.ts";
import type { CoreCreateFaq } from "../../services/faqService.ts";

const AUDIENCES = [
  "Customer",
  "Partner",
  "Internal",
  "Public",
  "Private",
] as const;

interface CreateFaqModalProps {
  projectId: string;
  onCreate: (input: CoreCreateFaq) => Promise<void>;
  onClose: () => void;
}

/**
 * P5-T003 新建 FAQ：CreateFaq 契约必填 locale/question/audience/answer。
 * 答案以一个受限块段落起步（FAQ 编辑器继续补足）；适用版本可选（缺省为
 * 空 = 不选版本，不是 latest）。Project 默认版本只初始化新建 identity。
 */
export const CreateFaqModal: React.FC<CreateFaqModalProps> = ({
  projectId,
  onCreate,
  onClose,
}) => {
  void projectId;
  const [locale, setLocale] = useState("zh-CN");
  const [question, setQuestion] = useState("");
  const [audience, setAudience] =
    useState<(typeof AUDIENCES)[number]>("Customer");
  const [firstParagraph, setFirstParagraph] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const valid =
    question.trim().length > 0 &&
    question.trim().length <= 200 &&
    firstParagraph.trim().length > 0;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    const answer: FaqAnswer = {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: newBlockId(),
          content: [{ type: "text", text: firstParagraph.trim() }],
        },
      ],
    };
    try {
      await onCreate({
        locale,
        question: question.trim(),
        audience,
        answer,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建失败");
      setBusy(false);
    }
  };

  return (
    <OverlayDialog label="新建 FAQ" onClose={onClose}>
      <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
        <h3 className="font-semibold text-slate-800 text-sm">新建 FAQ</h3>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-slate-600"
          aria-label="关闭新建 FAQ"
        >
          <span className="material-symbols-outlined text-[18px]">close</span>
        </button>
      </div>
      <div className="p-5 text-xs text-slate-600 space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-slate-500">
              语言（Locale）
            </span>
            <select
              aria-label="新建语言"
              value={locale}
              onChange={(e) => setLocale(e.target.value)}
              className="w-full h-8 px-2 border border-slate-200 rounded-md bg-white outline-none focus:border-indigo-600"
            >
              <option value="zh-CN">简体中文 (zh-CN)</option>
              <option value="en-US">English (en-US)</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-slate-500">
              目标受众（Audience）
            </span>
            <select
              aria-label="目标受众"
              value={audience}
              onChange={(e) =>
                setAudience(e.target.value as (typeof AUDIENCES)[number])
              }
              className="w-full h-8 px-2 border border-slate-200 rounded-md bg-white outline-none focus:border-indigo-600"
            >
              {AUDIENCES.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="space-y-1 block">
          <span className="text-[11px] font-medium text-slate-500">
            问题（纯文本，必填，≤200 字）
          </span>
          <input
            type="text"
            aria-label="FAQ 问题"
            value={question}
            maxLength={200}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="例如：如何配置企业 SSO？"
            className="w-full h-8 px-2 border border-slate-200 rounded-md bg-white outline-none focus:border-indigo-600"
          />
        </label>
        <label className="space-y-1 block">
          <span className="text-[11px] font-medium text-slate-500">
            答案首段（进入编辑器后继续补充）
          </span>
          <textarea
            aria-label="答案首段"
            value={firstParagraph}
            onChange={(e) => setFirstParagraph(e.target.value)}
            rows={3}
            placeholder="给出直接的回答要点；创建后可在编辑器中使用列表、引用、提示块、相关文档等受限块。"
            className="w-full px-2 py-1.5 border border-slate-200 rounded-md bg-white outline-none focus:border-indigo-600"
          />
        </label>
        <p className="text-[10px] text-slate-400 leading-relaxed">
          创建后进入工作副本编辑：普通保存不生成修订；「提交审核」冻结不可变精确修订；批准不发布、不进入读者索引（发布与搜索属后续阶段）。
        </p>
        {error && (
          <div
            role="alert"
            className="text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2"
          >
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!valid || busy}
            onClick={() => void submit()}
            className="h-8 px-3.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white font-semibold disabled:opacity-40"
          >
            {busy ? "创建中…" : "创建 FAQ"}
          </button>
        </div>
      </div>
    </OverlayDialog>
  );
};
