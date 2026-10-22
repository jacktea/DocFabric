import React, { useState, useEffect, useRef } from "react";
import type { SpaceItem, CollectionItem, DocumentItem } from "../../types.ts";
import type {
  CreateDocumentInput,
  DocumentService,
} from "../../services/documentService.ts";
import { defaultDocumentService } from "../../services/documentService.ts";
import { Icon } from "../common/Icon.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";

interface CreateDocumentModalProps {
  projectId: string;
  spaces: SpaceItem[];
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (newDoc: DocumentItem) => void;
  /** 文档服务实例：真实模式由列表视图注入 HttpDocumentService。 */
  service?: DocumentService;
}

export const CreateDocumentModal: React.FC<CreateDocumentModalProps> = ({
  projectId,
  spaces,
  isOpen,
  onClose,
  onSuccess,
  service = defaultDocumentService,
}) => {
  const [spaceId, setSpaceId] = useState<string>(spaces[0]?.id || "");
  const [availableCollections, setAvailableCollections] = useState<
    CollectionItem[]
  >([]);
  const [selectedColIds, setSelectedColIds] = useState<string[]>([]);
  const [primaryColId, setPrimaryColId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [locale, setLocale] = useState("zh-CN");
  const [audience, setAudience] = useState<
    "public" | "customer" | "partner" | "internal" | "private"
  >("customer");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const titleInputRef = useRef<HTMLInputElement>(null);

  // 当弹窗打开且 spaceId 变化时，重新加载该 Space 下的 Collections。
  // 关闭状态不发请求（真实模式下避免无凭证的悬挂读取）。
  useEffect(() => {
    if (!isOpen) return;
    if (spaceId) {
      service
        .listCollections(spaceId)
        .then((cols) => {
          setAvailableCollections(cols);
          // 清理不属于新 Space 的已选集合
          setSelectedColIds([]);
          setPrimaryColId(null);
        })
        .catch(() => {
          setAvailableCollections([]);
          setSelectedColIds([]);
          setPrimaryColId(null);
        });
    } else {
      setAvailableCollections([]);
      setSelectedColIds([]);
      setPrimaryColId(null);
    }
  }, [spaceId, service, isOpen]);

  // 打开弹窗时初始化并聚焦
  useEffect(() => {
    if (isOpen) {
      if (spaces.length > 0 && !spaceId) {
        setSpaceId(spaces[0].id);
      }
      setError(null);
      setTimeout(() => {
        titleInputRef.current?.focus();
      }, 50);
    }
  }, [isOpen, spaces, spaceId]);

  // 支持 Escape 键关闭
  // 键盘收敛（P2-T013）：Tab 循环/Esc 关闭/关闭后焦点恢复；标题输入焦点由下方自行管理。
  const overlayRef = useDialogAccessibility({
    onClose,
    active: isOpen,
    moveFocusOnOpen: false,
  });

  if (!isOpen) return null;

  const handleToggleCol = (colId: string) => {
    if (selectedColIds.includes(colId)) {
      const next = selectedColIds.filter((id) => id !== colId);
      setSelectedColIds(next);
      if (primaryColId === colId) {
        setPrimaryColId(next[0] || null);
      }
    } else {
      const next = [...selectedColIds, colId];
      setSelectedColIds(next);
      if (!primaryColId) {
        setPrimaryColId(colId);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!spaceId) {
      setError("请选择所属知识空间");
      return;
    }
    if (!title.trim()) {
      setError("请输入文档标题");
      titleInputRef.current?.focus();
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const input: CreateDocumentInput = {
        projectId,
        spaceId,
        title: title.trim(),
        locale,
        audience,
        collectionIds: selectedColIds,
        primaryCollectionId: primaryColId,
        // 适用产品版本不在此硬编码：真实模式经正式契约省略即继承 Project 默认
        // （AGENTS：默认产品版本只影响后续新建文档初始值），fixture 服务保留演示默认。
      };

      const created = await service.createDocument(input);
      // 清空表单
      setTitle("");
      setSelectedColIds([]);
      setPrimaryColId(null);
      onSuccess(created);
      onClose();
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("创建文档失败，请检查输入或权限");
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-document-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
    >
      <div className="bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-lg overflow-hidden animate-fadeIn">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
              <Icon name="post_add" size={18} />
            </div>
            <div>
              <h2
                id="create-document-title"
                className="text-sm font-semibold text-slate-800"
              >
                新建知识文档
              </h2>
              <p className="text-xs text-slate-500">
                创建文档 identity 并初始化草稿 WorkingCopy
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1 rounded hover:bg-slate-100 transition-colors"
            title="关闭 (Esc)"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-700 flex items-start gap-2">
              <Icon
                name="error"
                size={16}
                className="text-red-500 shrink-0 mt-0.5"
              />
              <span className="leading-tight">{error}</span>
            </div>
          )}

          {/* 所属知识空间 (必填) */}
          <div className="space-y-1.5">
            <label
              htmlFor="doc-space-select"
              className="block font-medium text-slate-700"
            >
              所属知识空间 <span className="text-red-500">*</span>
            </label>
            <select
              id="doc-space-select"
              value={spaceId}
              onChange={(e) => setSpaceId(e.target.value)}
              className="w-full bg-slate-50 hover:bg-white focus:bg-white text-xs px-3 py-2 rounded-lg border border-slate-200 focus:border-indigo-600 focus:ring-1 focus:ring-indigo-600 outline-none transition-colors"
            >
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.id})
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-400">
              根据领域约束，文档必须且只能归属于一个知识空间。
            </p>
          </div>

          {/* 集合归属 (可选，未选为 Space 根节点) */}
          <div className="space-y-1.5">
            <label className="block font-medium text-slate-700">
              集合归属 (可选)
            </label>
            {availableCollections.length === 0 ? (
              <div className="text-[11px] text-slate-400 bg-slate-50 border border-slate-200/80 rounded-lg p-2.5">
                当前知识空间尚未创建集合，文档将直接位于知识空间根节点。
              </div>
            ) : (
              <div className="space-y-2 max-h-36 overflow-y-auto p-2 border border-slate-200 rounded-lg bg-slate-50/50">
                {availableCollections.map((col) => {
                  const isChecked = selectedColIds.includes(col.id);
                  const isPrimary = primaryColId === col.id;
                  return (
                    <div
                      key={col.id}
                      className="flex items-center justify-between p-1.5 rounded hover:bg-white transition-colors"
                    >
                      <label className="flex items-center gap-2 cursor-pointer flex-1">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleToggleCol(col.id)}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 h-3.5 w-3.5 cursor-pointer"
                        />
                        <span className="text-slate-700">{col.name}</span>
                      </label>
                      {isChecked && (
                        <button
                          type="button"
                          onClick={() => setPrimaryColId(col.id)}
                          className={`text-[10px] px-1.5 py-0.5 rounded border transition-colors ${
                            isPrimary
                              ? "bg-amber-100 text-amber-800 border-amber-300 font-semibold"
                              : "text-slate-500 border-slate-200 hover:bg-slate-100"
                          }`}
                        >
                          {isPrimary ? "★ 主集合" : "设为主集合"}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-[11px] text-slate-400">
              多集合引用同一文档 identity；未选择集合时直接位于空间根节点。
            </p>
          </div>

          {/* 文档标题 (必填) */}
          <div className="space-y-1.5">
            <label
              htmlFor="doc-title-input"
              className="block font-medium text-slate-700"
            >
              文档标题 <span className="text-red-500">*</span>
            </label>
            <input
              id="doc-title-input"
              ref={titleInputRef}
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：系统接入与鉴权协议说明"
              className="w-full bg-slate-50 hover:bg-white focus:bg-white text-xs px-3 py-2 rounded-lg border border-slate-200 focus:border-indigo-600 focus:ring-1 focus:ring-indigo-600 outline-none transition-colors"
            />
          </div>

          {/* 语言与受众 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="doc-locale-select"
                className="block font-medium text-slate-700"
              >
                首选语言
              </label>
              <select
                id="doc-locale-select"
                value={locale}
                onChange={(e) => setLocale(e.target.value)}
                className="w-full bg-slate-50 hover:bg-white focus:bg-white text-xs px-3 py-2 rounded-lg border border-slate-200 focus:border-indigo-600 focus:ring-1 focus:ring-indigo-600 outline-none transition-colors"
              >
                <option value="zh-CN">简体中文 (zh-CN)</option>
                <option value="en-US">English (en-US)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="doc-audience-select"
                className="block font-medium text-slate-700"
              >
                受众范围
              </label>
              <select
                id="doc-audience-select"
                value={audience}
                onChange={(e) => setAudience(e.target.value as any)}
                className="w-full bg-slate-50 hover:bg-white focus:bg-white text-xs px-3 py-2 rounded-lg border border-slate-200 focus:border-indigo-600 focus:ring-1 focus:ring-indigo-600 outline-none transition-colors"
              >
                <option value="customer">Customer (客户可见)</option>
                <option value="public">Public (公开知识)</option>
                <option value="partner">Partner (生态伙伴)</option>
                <option value="internal">Internal (内部团队)</option>
                <option value="private">Private (私密草稿)</option>
              </select>
            </div>
          </div>

          {/* 底部操作 */}
          <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50 font-medium transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={loading}
              className="bg-indigo-600 text-white px-4 py-1.5 rounded-lg font-medium hover:bg-indigo-700 disabled:opacity-50 transition-all shadow-xs"
            >
              {loading ? "创建中..." : "创建文档"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
