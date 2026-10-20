import React, { useState } from "react";
import type { SpaceItem, SpaceDirectGrant } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

interface SpacePermissionsTabProps {
  space: SpaceItem;
  mode: "inherit" | "restricted";
  grants: SpaceDirectGrant[];
  documentExceptionsCount: number;
  onUpdateMode: (mode: "inherit" | "restricted") => Promise<void>;
  onAddGrant: (
    grant: Omit<SpaceDirectGrant, "id" | "grantedAt">,
  ) => Promise<void>;
  onRemoveGrant: (grantId: string) => Promise<void>;
}

export const SpacePermissionsTab: React.FC<SpacePermissionsTabProps> = ({
  space,
  mode,
  grants,
  documentExceptionsCount,
  onUpdateMode,
  onAddGrant,
  onRemoveGrant,
}) => {
  const isArchived = space.lifecycle === "archived";

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [roleFilter, setRoleFilter] = useState("all");

  // 添加授权小表单弹窗
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [targetName, setTargetName] = useState("");
  const [targetType, setTargetType] = useState<"user" | "team">("user");
  const [targetEmail, setTargetEmail] = useState("");
  const [targetRole, setTargetRole] = useState<
    "administrator" | "editor" | "reviewer" | "viewer"
  >("editor");
  const [submittingGrant, setSubmittingGrant] = useState(false);

  // 策略切换确认弹窗
  const [switchModeModalOpen, setSwitchModeModalOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<"inherit" | "restricted">(
    "inherit",
  );
  const [submittingMode, setSubmittingMode] = useState(false);

  // 过滤直接授权列表
  const filteredGrants = grants.filter((g) => {
    if (typeFilter !== "all" && g.targetType !== typeFilter) return false;
    if (roleFilter !== "all" && g.role !== roleFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        g.targetName.toLowerCase().includes(q) ||
        (g.email && g.email.toLowerCase().includes(q))
      );
    }
    return true;
  });

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetName.trim()) return;
    try {
      setSubmittingGrant(true);
      await onAddGrant({
        targetId: `target-${Date.now()}`,
        targetName: targetName.trim(),
        targetType,
        email: targetEmail.trim() || undefined,
        role: targetRole,
        source: "直接授权",
        grantedBy: "当前用户",
      });
      setAddModalOpen(false);
      setTargetName("");
      setTargetEmail("");
    } finally {
      setSubmittingGrant(false);
    }
  };

  const handleConfirmSwitchMode = async () => {
    try {
      setSubmittingMode(true);
      await onUpdateMode(pendingMode);
      setSwitchModeModalOpen(false);
    } finally {
      setSubmittingMode(false);
    }
  };

  return (
    <div className="p-8 space-y-6 max-w-6xl mx-auto">
      {/* 顶部权限四指标条 (对应原型 1f3ef54bcad747e49515014e99126178) */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center gap-2 text-slate-500 text-xs mb-1">
            <Icon name="shield" size={16} className="text-brand-600" />
            <span>访问策略</span>
          </div>
          <span className="text-sm font-bold text-slate-900">
            {mode === "inherit" ? "继承项目权限" : "受限访问 (Restricted)"}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center gap-2 text-slate-500 text-xs mb-1">
            <Icon name="group" size={16} className="text-slate-400" />
            <span>直接授权</span>
          </div>
          <span className="text-sm font-bold text-slate-900">
            {grants.filter((g) => g.targetType === "team").length} 个团队 ·{" "}
            {grants.filter((g) => g.targetType === "user").length} 位成员
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center gap-2 text-slate-500 text-xs mb-1">
            <Icon name="tune" size={16} className="text-slate-400" />
            <span>文档级例外</span>
          </div>
          <span className="text-sm font-bold text-slate-900">
            {documentExceptionsCount} 篇文档
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center gap-2 text-slate-500 text-xs mb-1">
            <Icon
              name="admin_panel_settings"
              size={16}
              className="text-emerald-600"
            />
            <span>空间负责人</span>
          </div>
          <span className="text-sm font-bold text-slate-900 truncate block">
            {space.ownerTeam} ({space.ownerName})
          </span>
        </div>
      </div>

      {/* 空间访问策略配置卡片 */}
      <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
        <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-5">
          <div>
            <h2 className="text-sm font-bold text-slate-800">空间访问策略</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              配置空间层级的基础准入机制。当前生效：
              <span className="font-semibold text-slate-700 ml-1">
                {mode === "inherit" ? "继承项目权限" : "受限访问"}
              </span>
            </p>
          </div>

          {!isArchived && (
            <button
              type="button"
              onClick={() => {
                setPendingMode(mode === "inherit" ? "restricted" : "inherit");
                setSwitchModeModalOpen(true);
              }}
              className="px-3 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg text-xs font-medium transition-colors"
            >
              切换访问策略...
            </button>
          )}
        </div>

        {/* 策略对比双栏 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          {/* 继承项目权限卡片 */}
          <div
            className={`p-4 rounded-xl border transition-colors ${
              mode === "inherit"
                ? "bg-brand-50/40 border-brand-300 ring-1 ring-brand-300"
                : "bg-slate-50/60 border-slate-200 opacity-70"
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-slate-900 flex items-center gap-1.5">
                <Icon name="sync" size={16} className="text-brand-600" />
                继承项目权限 (推荐)
              </span>
              {mode === "inherit" && (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  当前生效
                </span>
              )}
            </div>
            <p className="text-slate-600 leading-relaxed text-[11px]">
              项目成员按照其项目角色获得基础访问权限，并可通过下方的空间直接授权获得额外权限。适合与项目协同一体的常规业务空间。
            </p>
            <div className="mt-3 pt-2 border-t border-brand-100/60 text-[11px] text-brand-800 flex items-center gap-1">
              <Icon
                name="check_circle"
                size={14}
                className="text-brand-600 shrink-0"
              />
              <span>所有项目成员自动继承对应的空间查看/编辑/管理权限</span>
            </div>
          </div>

          {/* 受限访问卡片 */}
          <div
            className={`p-4 rounded-xl border transition-colors ${
              mode === "restricted"
                ? "bg-amber-50/40 border-amber-300 ring-1 ring-amber-300"
                : "bg-slate-50/60 border-slate-200 opacity-70"
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-slate-900 flex items-center gap-1.5">
                <Icon name="lock" size={16} className="text-amber-600" />
                受限访问 (隔离策略)
              </span>
              {mode === "restricted" && (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                  当前生效
                </span>
              )}
            </div>
            <p className="text-slate-600 leading-relaxed text-[11px]">
              普通项目成员不自动获得访问权限，仅保留必要的项目管理员治理权限，其他访问与协作权限由空间直接授权决定。
            </p>
            <div className="mt-3 pt-2 border-t border-amber-100/60 text-[11px] text-amber-800 flex items-center gap-1">
              <Icon
                name="shield"
                size={14}
                className="text-amber-600 shrink-0"
              />
              <span>只有被直接授权的团队/成员或项目管理员才能访问该空间</span>
            </div>
          </div>
        </div>
      </div>

      {/* 空间直接授权列表 */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
        <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 bg-slate-50/50">
          <div>
            <h3 className="text-sm font-bold text-slate-800">空间直接授权</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              空间直接授权用于补充继承权限，最终有效权限由所有适用权限来源共同计算。
            </p>
          </div>

          {!isArchived && (
            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="px-3.5 py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5"
            >
              <Icon name="person_add" size={14} />+ 添加成员或团队
            </button>
          )}
        </div>

        {/* 筛选与搜索 */}
        <div className="px-6 py-2.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs bg-white">
          <div className="flex items-center gap-2 flex-1 min-w-[240px]">
            <div className="relative w-56">
              <span className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-slate-400">
                <Icon name="search" size={14} />
              </span>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索成员或团队..."
                className="w-full pl-8 pr-3 py-1 bg-slate-50 border border-slate-200 rounded text-xs focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500"
              />
            </div>

            <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded px-2 py-0.5">
              <span className="text-slate-400 text-[11px]">类型:</span>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="bg-transparent text-slate-700 focus:outline-none cursor-pointer text-xs"
              >
                <option value="all">全部</option>
                <option value="team">团队</option>
                <option value="user">成员</option>
              </select>
            </div>

            <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded px-2 py-0.5">
              <span className="text-slate-400 text-[11px]">角色:</span>
              <select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className="bg-transparent text-slate-700 focus:outline-none cursor-pointer text-xs"
              >
                <option value="all">全部</option>
                <option value="administrator">空间负责人</option>
                <option value="editor">编辑者</option>
                <option value="reviewer">审核者</option>
                <option value="viewer">查看者</option>
              </select>
            </div>
          </div>

          <span className="text-[11px] text-slate-400">
            共 {filteredGrants.length} 条直接授权
          </span>
        </div>

        {/* 表格 */}
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50/70 border-b border-slate-100 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
              <th className="py-2.5 px-6">成员 / 团队</th>
              <th className="py-2.5 px-4">类型</th>
              <th className="py-2.5 px-4">空间角色</th>
              <th className="py-2.5 px-4">来源</th>
              <th className="py-2.5 px-4">授予者</th>
              <th className="py-2.5 px-4">更新时间</th>
              <th className="py-2.5 px-6 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {filteredGrants.map((g) => (
              <tr key={g.id} className="hover:bg-slate-50/60 transition-colors">
                <td className="py-3 px-6">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-semibold ${
                        g.targetType === "team"
                          ? "bg-indigo-50 text-indigo-700"
                          : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      <Icon
                        name={g.targetType === "team" ? "groups" : "person"}
                        size={16}
                      />
                    </div>
                    <div>
                      <span className="font-semibold text-slate-900 block">
                        {g.targetName}
                      </span>
                      {g.email && (
                        <span className="text-[11px] text-slate-400 font-mono block">
                          {g.email}
                        </span>
                      )}
                    </div>
                  </div>
                </td>

                <td className="py-3 px-4 text-slate-600">
                  {g.targetType === "team" ? "团队" : "成员"}
                </td>

                <td className="py-3 px-4">
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${
                      g.role === "administrator"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : g.role === "editor"
                          ? "bg-blue-50 text-blue-700 border-blue-200"
                          : g.role === "reviewer"
                            ? "bg-amber-50 text-amber-700 border-amber-200"
                            : "bg-slate-100 text-slate-600 border-slate-200"
                    }`}
                  >
                    {g.role === "administrator"
                      ? "空间负责人"
                      : g.role === "editor"
                        ? "编辑者"
                        : g.role === "reviewer"
                          ? "审核者"
                          : "查看者"}
                  </span>
                </td>

                <td className="py-3 px-4 text-slate-500 text-[11px]">
                  {g.source}
                </td>

                <td className="py-3 px-4 text-slate-600">{g.grantedBy}</td>

                <td className="py-3 px-4 text-slate-500 font-mono text-[11px]">
                  {g.grantedAt}
                </td>

                <td className="py-3 px-6 text-right">
                  {!isArchived && (
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => onRemoveGrant(g.id)}
                        className="text-xs text-rose-600 hover:text-rose-700 hover:underline"
                      >
                        移除授权
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* 底部业务语义提示 (ADR-010) */}
        <div className="p-4 bg-slate-50 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
          <p className="font-semibold text-slate-700">权限计算与架构不变量：</p>
          <ul className="list-disc pl-4 space-y-0.5 text-slate-500">
            <li>
              <strong>Collection 不形成 ACL：</strong>
              集合纯用于组织文档目录，不参与任何角色判断或访问控制。
            </li>
            <li>
              <strong>移除直接授权：</strong>
              移除直接授权不会剥夺成员继承自项目的合法权限，有效权限取各项来源最高值。
            </li>
            <li>
              <strong>项目管理员专属治理：</strong>
              空间的改名、归档与访问策略切换仅项目管理员有权执行，空间负责人直接授权不包含项目级治理。
            </li>
          </ul>
        </div>
      </div>

      {/* 切换策略确认弹窗 */}
      {switchModeModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden p-6 space-y-4">
            <div className="w-10 h-10 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center">
              <Icon name="warning" size={20} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                确认切换空间访问策略？
              </h3>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                切换为{" "}
                <span className="font-semibold text-slate-800">
                  {pendingMode === "restricted"
                    ? "受限访问 (Restricted)"
                    : "继承项目权限 (Inherit)"}
                </span>{" "}
                将改变所有项目成员的基础可见性。受限模式下未获得直接授权的普通项目成员将无法访问该空间内容。
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setSwitchModeModalOpen(false)}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmSwitchMode}
                disabled={submittingMode}
                className="px-4 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-medium shadow-sm disabled:opacity-50"
              >
                {submittingMode ? "切换中..." : "确认切换"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 添加授权弹窗 */}
      {addModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-800">
                添加空间直接授权
              </h3>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <Icon name="close" size={16} />
              </button>
            </div>
            <form onSubmit={handleAddSubmit} className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  授权目标类型
                </label>
                <div className="flex items-center gap-4 text-xs">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="targetType"
                      value="user"
                      checked={targetType === "user"}
                      onChange={() => setTargetType("user")}
                    />
                    <span>成员用户</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="targetType"
                      value="team"
                      checked={targetType === "team"}
                      onChange={() => setTargetType("team")}
                    />
                    <span>团队</span>
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  目标名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={targetName}
                  onChange={(e) => setTargetName(e.target.value)}
                  placeholder={
                    targetType === "team" ? "例如：研发效能组" : "例如：张华"
                  }
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  邮箱 (可选)
                </label>
                <input
                  type="email"
                  value={targetEmail}
                  onChange={(e) => setTargetEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  空间角色
                </label>
                <select
                  value={targetRole}
                  onChange={(e) =>
                    setTargetRole(
                      e.target.value as
                        | "administrator"
                        | "editor"
                        | "reviewer"
                        | "viewer",
                    )
                  }
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                >
                  <option value="editor">编辑者 (可创建并修改文档)</option>
                  <option value="reviewer">审核者 (可审阅批准修订)</option>
                  <option value="viewer">查看者 (仅只读浏览)</option>
                  <option value="administrator">
                    空间负责人 (完整空间内容管理)
                  </option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs text-slate-600"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submittingGrant || !targetName.trim()}
                  className="px-4 py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm disabled:opacity-50"
                >
                  {submittingGrant ? "添加中..." : "确认授权"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
