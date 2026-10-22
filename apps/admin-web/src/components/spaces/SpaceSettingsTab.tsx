import React, { useState, useEffect } from "react";
import type { SpaceItem } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import type { UpdateSpaceInput } from "../../services/spaceService.ts";
import { ArchiveSpaceModal } from "./ArchiveSpaceModal.tsx";

interface SpaceSettingsTabProps {
  space: SpaceItem;
  onUpdateSpace: (input: UpdateSpaceInput, ifMatch?: string) => Promise<void>;
  onArchiveSpace: () => Promise<void>;
  /** false: formal UpdateSpace only accepts `name`; other fields are read-only. */
  contractMode?: boolean;
}

export const SpaceSettingsTab: React.FC<SpaceSettingsTabProps> = ({
  space,
  onUpdateSpace,
  onArchiveSpace,
  contractMode = false,
}) => {
  const isArchived = space.lifecycle === "archived";

  const [name, setName] = useState(space.name);
  const [description, setDescription] = useState(space.description || "");
  const [defaultLocale, setDefaultLocale] = useState(
    space.defaultLocale || "zh-CN",
  );
  const [defaultAudience, setDefaultAudience] = useState<
    "public" | "customer" | "partner" | "internal" | "private"
  >(space.defaultAudience || "customer");
  const [defaultVersion, setDefaultVersion] = useState(
    space.defaultVersion || "v3.0",
  );
  const [ownerTeam, setOwnerTeam] = useState(space.ownerTeam || "产品知识团队");
  const [ownerName, setOwnerName] = useState(space.ownerName || "刘芳");

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);

  useEffect(() => {
    setName(space.name);
    setDescription(space.description || "");
    setDefaultLocale(space.defaultLocale || "zh-CN");
    setDefaultAudience(space.defaultAudience || "customer");
    setDefaultVersion(space.defaultVersion || "v3.0");
    setOwnerTeam(space.ownerTeam || "产品知识团队");
    setOwnerName(space.ownerName || "刘芳");
    // Keep success/412 banners across the post-save representation refresh;
    // explicit reset and the next submit clear them.
  }, [space]);

  const isDirty = contractMode
    ? name !== space.name
    : name !== space.name ||
      description !== (space.description || "") ||
      defaultLocale !== (space.defaultLocale || "zh-CN") ||
      defaultAudience !== (space.defaultAudience || "customer") ||
      defaultVersion !== (space.defaultVersion || "v3.0") ||
      ownerTeam !== (space.ownerTeam || "产品知识团队") ||
      ownerName !== (space.ownerName || "刘芳");

  const handleReset = () => {
    setName(space.name);
    setDescription(space.description || "");
    setDefaultLocale(space.defaultLocale || "zh-CN");
    setDefaultAudience(space.defaultAudience || "customer");
    setDefaultVersion(space.defaultVersion || "v3.0");
    setOwnerTeam(space.ownerTeam || "产品知识团队");
    setOwnerName(space.ownerName || "刘芳");
    setError(null);
    setSuccessMsg(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("空间名称不能为空");
      return;
    }

    try {
      setSaving(true);
      setError(null);
      setSuccessMsg(null);
      await onUpdateSpace(
        contractMode
          ? { name: name.trim() }
          : {
              name: name.trim(),
              description: description.trim(),
              defaultLocale,
              defaultAudience,
              defaultVersion,
              ownerTeam,
              ownerName,
            },
        space.etag,
      );
      setSuccessMsg("空间设置已成功保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存空间设置失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-8 space-y-6 max-w-4xl mx-auto">
      {/* 归档状态只读横幅 */}
      {isArchived && (
        <div className="p-4 bg-slate-100 border border-slate-300 rounded-xl flex items-start gap-3 text-slate-700">
          <Icon
            name="archive"
            size={20}
            className="text-slate-500 shrink-0 mt-0.5"
          />
          <div className="text-xs">
            <span className="font-bold text-slate-800">
              当前知识空间已归档 (只读状态)
            </span>
            <p className="mt-0.5 text-slate-600 leading-relaxed">
              空间设置、内容结构与权限已被冻结。既有不可变 Revision、Publication
              与历史线上站点保留可读，禁止新建或编辑。
            </p>
          </div>
        </div>
      )}

      {/* 主表单区域 */}
      <form
        onSubmit={handleSave}
        className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm space-y-6"
      >
        <div className="border-b border-slate-100 pb-4">
          <h2 className="text-sm font-bold text-slate-800">空间基础设置</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            维护该空间的核心元数据与负责人分配
          </p>
        </div>

        {error && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 flex items-start gap-2">
            <Icon name="error" size={16} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-700 flex items-start gap-2">
            <Icon name="check_circle" size={16} className="shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
        )}

        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              空间名称 <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              disabled={isArchived}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              空间描述{contractMode ? "（契约未提供）" : ""}
            </label>
            <textarea
              rows={3}
              disabled={isArchived || contractMode}
              value={contractMode ? "" : description}
              placeholder={
                contractMode ? "正式契约 UpdateSpace 仅支持名称" : undefined
              }
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500 resize-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                负责团队{contractMode ? "（契约未提供）" : ""}
              </label>
              <select
                disabled={isArchived || contractMode}
                value={ownerTeam}
                onChange={(e) => setOwnerTeam(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500"
              >
                <option value="产品知识团队">产品知识团队</option>
                <option value="API 团队">API 团队</option>
                <option value="研发效能团队">研发效能团队</option>
                <option value="运维团队">运维团队</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                空间负责人{contractMode ? "（契约未提供）" : ""}
              </label>
              <input
                type="text"
                disabled={isArchived || contractMode}
                value={contractMode ? "" : ownerName}
                placeholder={contractMode ? "未提供" : undefined}
                onChange={(e) => setOwnerName(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500"
              />
            </div>
          </div>
          <p className="text-[11px] text-slate-400">
            {contractMode
              ? "真实 Core 模式：正式契约 Space 只包含名称、生命周期与授权上下文；描述/负责人没有契约字段，提交时不会发送。"
              : "负责人用于内容责任分配；实际操作权限由项目角色与空间直接授权严格决定。"}
          </p>
        </div>

        {/* 新建文档默认值卡片 */}
        <div className="pt-4 border-t border-slate-100 space-y-4">
          <div>
            <h3 className="text-xs font-bold text-slate-800">
              新建文档默认值{contractMode ? "（契约未提供）" : ""}
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {contractMode
                ? "正式契约 Space 不包含新建文档默认值字段；这些选项仅存在于演示模式，不会发送到 Core。"
                : "这些默认值仅用于后续新建文档的初始表单预填，已有文档及历史 Revision 不受影响"}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                默认主语言
              </label>
              <select
                disabled={isArchived || contractMode}
                value={defaultLocale}
                onChange={(e) => setDefaultLocale(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500"
              >
                <option value="zh-CN">简体中文 (zh-CN)</option>
                <option value="en-US">English (en-US)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                默认适用产品版本
              </label>
              <select
                disabled={isArchived || contractMode}
                value={defaultVersion}
                onChange={(e) => setDefaultVersion(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500"
              >
                <option value="v3.0">v3.0 (当前默认产品版本)</option>
                <option value="v2.1">v2.1</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                默认受众分类
              </label>
              <select
                disabled={isArchived || contractMode}
                value={defaultAudience}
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
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-500"
              >
                <option value="customer">Customer（客户分类）</option>
                <option value="public">Public（公开分类）</option>
                <option value="partner">Partner（合作伙伴分类）</option>
                <option value="internal">Internal（内部分类）</option>
                <option value="private">Private（私有分类）</option>
              </select>
            </div>
          </div>

          <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/60 text-[11px] text-slate-500 leading-relaxed">
            <strong>设计冻结规则：</strong>Audience
            不自动授予权限，也不决定发布站点是否匿名可读。这些默认值只用于后续新建文档，已有文档、已批准修订及历史
            Publication 不自动改变。
          </div>
        </div>

        {/* 高级设置 (可折叠) */}
        <div className="pt-4 border-t border-slate-100">
          <button
            type="button"
            onClick={() => setAdvancedOpen(!advancedOpen)}
            className="flex items-center justify-between w-full text-xs font-bold text-slate-700 hover:text-slate-900"
          >
            <span>高级设置</span>
            <Icon
              name={advancedOpen ? "expand_less" : "expand_more"}
              size={16}
            />
          </button>

          {advancedOpen && (
            <div className="mt-3 space-y-3 pt-2 text-xs">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  空间 URL 标识符 (Slug)
                </label>
                <input
                  type="text"
                  disabled
                  value={space.slug ?? "未提供（契约无 slug 字段）"}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-500"
                />
                <span className="text-[11px] text-slate-400 mt-1 block">
                  空间所有权属于当前项目，标识符用于后台链接与 API
                  路径定位，创建后不可跨项目移动。
                </span>
              </div>
            </div>
          )}
        </div>

        {/* 底部保存与取消栏 */}
        {!isArchived && (
          <div className="pt-4 border-t border-slate-100 flex items-center justify-between">
            <span className="text-xs text-slate-400">
              {isDirty ? "尚未保存更改" : "所有设置已保持最新"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleReset}
                disabled={!isDirty || saving}
                className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!isDirty || saving}
                className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5 disabled:opacity-40"
              >
                {saving ? (
                  <>
                    <Icon name="refresh" size={14} className="animate-spin" />
                    保存中...
                  </>
                ) : (
                  <>
                    <Icon name="save" size={14} />
                    保存更改
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </form>

      {/* 站点引用卡片 (只读) */}
      <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm space-y-3">
        <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
          <Icon name="public" size={16} className="text-brand-600" />
          站点引用（只读）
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
                className="p-3 bg-slate-50 rounded-lg border border-slate-200/80 flex items-center justify-between text-xs"
              >
                <div>
                  <span className="font-semibold text-slate-800">
                    {st.name}
                  </span>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    当前激活 Publication
                    固定历史修订。来源配置在发布站点中维护。
                  </p>
                </div>
                <span className="text-[11px] font-mono text-slate-500">
                  引用 {st.docCount} 篇
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-4 bg-slate-50 rounded-lg text-center text-xs text-slate-400">
            {space.sites === undefined
              ? "发布站点信息未开放（Phase 3）"
              : "暂无发布站点引用本空间"}
          </div>
        )}
      </div>

      {/* 危险操作区域：归档空间 */}
      <div className="bg-white rounded-xl border border-rose-200 p-6 shadow-sm space-y-4">
        <div>
          <h3 className="text-sm font-bold text-rose-700 flex items-center gap-1.5">
            <Icon name="warning" size={16} />
            危险操作：归档此空间
          </h3>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed">
            归档将单向冻结该空间的一切新建、编辑与新发布构建。已激活的历史发布站点将继续正常运行，不可变历史
            Revision 完整保留。
          </p>
        </div>

        <div className="pt-2 flex items-center justify-between">
          <span className="text-[11px] text-slate-400">
            此操作不可自动撤销，执行前需要二次核实
          </span>
          <button
            type="button"
            onClick={() => setArchiveModalOpen(true)}
            disabled={isArchived}
            className="px-4 py-2 bg-rose-50 hover:bg-rose-100 active:bg-rose-200 text-rose-700 border border-rose-200 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 disabled:opacity-50"
          >
            <Icon name="archive" size={14} />
            {isArchived ? "该空间已处于归档状态" : "归档此空间..."}
          </button>
        </div>
      </div>

      {/* 归档二次确认弹窗 */}
      <ArchiveSpaceModal
        isOpen={archiveModalOpen}
        onClose={() => setArchiveModalOpen(false)}
        space={space}
        onConfirmArchive={onArchiveSpace}
      />
    </div>
  );
};
