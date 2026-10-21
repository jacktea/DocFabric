import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { EditorDialog } from "../editor/EditorDialog.tsx";
import type {
  CorePermissionView,
  PermissionAction,
  PermissionMode,
  PermissionRole,
  PermissionService,
} from "../../services/permissionService.ts";
import {
  actionLabel,
  ADMIN_ONLY_ACTIONS,
  FixturePermissionService,
  HttpPermissionService,
  MATRIX_ACTIONS,
  MATRIX_ROLES,
  modeChoicesForScope,
  modeLabel,
  roleLabel,
  scopeKind,
  sourceExplanation,
} from "../../services/permissionService.ts";

const ROLE_CHIP: Record<PermissionRole, string> = {
  administrator: "bg-emerald-50 text-emerald-700 border-emerald-200",
  reviewer: "bg-amber-50 text-amber-700 border-amber-200",
  editor: "bg-blue-50 text-blue-700 border-blue-200",
  viewer: "bg-slate-100 text-slate-600 border-slate-200",
};

type ScopeLevel = "project" | "space" | "document";

interface ScopeQuery {
  spaceId?: string;
  documentId?: string;
}

interface MembersPermissionsViewProps {
  currentProject: Project;
  service?: PermissionService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

interface ActionCheckResult {
  action: string;
  ok: boolean;
  detail: string;
}

export const MembersPermissionsView: React.FC<MembersPermissionsViewProps> = ({
  currentProject,
  service,
  demo = false,
}) => {
  const baseService = useMemo(
    () =>
      service ??
      (demo ? new FixturePermissionService() : new HttpPermissionService()),
    [service, demo],
  );
  const [perms, setPerms] = useState<PermissionService>(baseService);
  useEffect(() => setPerms(baseService), [baseService]);
  // Scope pickers follow the ACTIVE service: after "连接 Core API" the named
  // fixture options are gone and the raw-ID inputs take over.
  const fixtureSpaces =
    perms instanceof FixturePermissionService ? perms.knownSpaces() : [];
  const fixtureDocuments =
    perms instanceof FixturePermissionService ? perms.knownDocuments() : [];

  const [scopeLevel, setScopeLevel] = useState<ScopeLevel>("project");
  const [spaceId, setSpaceId] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [view, setView] = useState<CorePermissionView | null>(null);
  const [etag, setEtag] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);

  // 动作检查（GET ?action= → 200/403/422 全部如实呈现）
  const [checkAction, setCheckAction] = useState<string>("edit");
  const [checkResult, setCheckResult] = useState<ActionCheckResult | null>(
    null,
  );

  // 直接授权表单（提交后由服务器判定权限，不靠前端隐藏）
  const [grantUser, setGrantUser] = useState("");
  const [grantRole, setGrantRole] = useState<"remove" | PermissionRole>(
    "editor",
  );
  const [grantMode, setGrantMode] = useState<"" | PermissionMode>("");
  const [grantBusy, setGrantBusy] = useState(false);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [grantErrorCode, setGrantErrorCode] = useState<string | null>(null);

  const scopeQuery: ScopeQuery = useMemo(() => {
    if (scopeLevel === "document" && documentId.trim())
      return { documentId: documentId.trim() };
    if (scopeLevel === "space" && spaceId.trim())
      return { spaceId: spaceId.trim() };
    return {};
  }, [scopeLevel, spaceId, documentId]);
  const scope = scopeKind(scopeQuery);
  const modeChoices = modeChoicesForScope(scope);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setCheckResult(null);
    try {
      const tagged = await perms.getPermissions(currentProject.id, scopeQuery);
      setView(tagged.value);
      setEtag(tagged.etag);
    } catch (err) {
      setView(null);
      setEtag("");
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [perms, currentProject.id, scopeQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  const flashFeedback = (message: string) => {
    setFeedback(message);
    window.setTimeout(
      () => setFeedback((cur) => (cur === message ? null : cur)),
      6000,
    );
  };

  const runActionCheck = async () => {
    setCheckResult(null);
    setError(null);
    try {
      await perms.getPermissions(currentProject.id, {
        ...scopeQuery,
        action: checkAction,
      });
      setCheckResult({
        action: checkAction,
        ok: true,
        detail: `服务器允许：当前主体在该作用域具备「${actionLabel(checkAction as PermissionAction)}」动作（HTTP 200）。检查不会执行任何编辑或发布。`,
      });
    } catch (err) {
      const status = (err as { status?: number }).status;
      setCheckResult({
        action: checkAction,
        ok: false,
        detail:
          err instanceof Error
            ? err.message
            : `检查失败（HTTP ${status ?? "?"}）。`,
      });
    }
  };

  const submitGrant = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!grantUser.trim()) return;
    setGrantBusy(true);
    setGrantError(null);
    setGrantErrorCode(null);
    try {
      const tagged = await perms.updatePermissions(
        currentProject.id,
        {
          userId: grantUser.trim(),
          role: grantRole === "remove" ? null : grantRole,
          ...(grantMode !== "" && modeChoices.includes(grantMode)
            ? { mode: grantMode }
            : {}),
        },
        etag,
        scopeQuery,
      );
      setView(tagged.value);
      setEtag(tagged.etag);
      const target = grantUser.trim();
      flashFeedback(
        grantRole === "remove"
          ? `已移除 ${target} 在该作用域的直接授权（服务器已确认）。移除仅取消直接授予，不剥夺适用的继承权限。`
          : `已将 ${target} 的该作用域直接角色设为「${roleLabel(grantRole)}」（服务器已确认，permission generation 已失效并轮换）。`,
      );
    } catch (err) {
      setGrantError(err instanceof Error ? err.message : String(err));
      const code = (err as { code?: string }).code;
      setGrantErrorCode(code ?? null);
      if ((err as { status?: number }).status === 412) {
        await load();
        flashFeedback(
          "权限表示已被并发修改，已重新加载最新数据，请核对后重试。",
        );
      }
    } finally {
      setGrantBusy(false);
    }
  };

  if (loading) {
    return (
      <div
        className="flex-1 p-8 bg-slate-50/50"
        role="status"
        aria-label="正在加载有效权限"
      >
        <div className="animate-pulse space-y-4 max-w-5xl">
          <div className="h-8 w-64 bg-slate-200 rounded" />
          <div className="h-4 w-96 bg-slate-100 rounded" />
          <div className="h-40 bg-slate-100 rounded-xl" />
        </div>
      </div>
    );
  }

  if (error && !view) {
    return (
      <div className="flex-1 p-8 bg-slate-50/50" role="alert">
        <h1 className="text-lg font-semibold text-slate-800">
          无法打开成员与权限
        </h1>
        <p className="text-sm text-slate-500 mt-1">{error}</p>
        <div className="flex gap-2 mt-4">
          <button
            className="px-3 py-2 bg-brand-600 text-white rounded-lg text-xs font-medium"
            onClick={() => void load()}
          >
            重试加载
          </button>
          <button
            className="px-3 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
            onClick={() => setConnectOpen(true)}
          >
            连接 Core API
          </button>
        </div>
        {connectOpen && (
          <CoreConnectDialog
            onClose={() => setConnectOpen(false)}
            onConnect={(baseUrl, token) => {
              setPerms(
                new HttpPermissionService(baseUrl, () => ({
                  Authorization: `Bearer ${token}`,
                })),
              );
              setConnectOpen(false);
            }}
          />
        )}
      </div>
    );
  }

  if (!view) return null;

  const scopeTitle =
    scope === "project"
      ? "项目作用域"
      : scope === "space"
        ? "空间作用域"
        : "文档作用域";

  return (
    <div className="flex flex-1 h-full overflow-auto bg-slate-50 text-slate-800">
      <main className="flex-1 min-w-0 px-8 py-6 max-w-6xl">
        {/* 页头（原型 0b523ac9 标题区，契约内收敛） */}
        <div className="mb-5">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              成员与权限
            </h1>
            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono font-medium bg-slate-100 text-slate-600 border border-slate-200">
              {currentProject.code}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1 max-w-3xl">
            管理 {currentProject.name}
            项目内生产协同人员与角色职能。项目授权独立于发布站点读者鉴权；以下有效权限均为
            <span className="font-semibold text-slate-700">服务器合成结果</span>
            ，角色标签单独不构成授权。
          </p>
        </div>

        {/* 契约缺口明示（成员名册 / 邀请 / 导出 → Phase 7） */}
        <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 flex items-start gap-2">
          <Icon name="info" size={16} className="shrink-0 mt-0.5" />
          <span>
            <span className="font-semibold">成员名册后续开放：</span>
            正式契约当前仅提供「当前主体有效权限解释」（getPermissions）与「单个直接授权写入」（updatePermissions）两个操作。原型的成员列表、邀请成员、导出权限清单与团队授权在成员名册契约开放（Phase
            7，P7-T001/T002）前不提供，不以演示数据代替。
          </span>
        </div>

        {error && (
          <div
            className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 flex items-start gap-2"
            role="alert"
          >
            <Icon name="error" size={16} className="shrink-0 mt-0.5" />
            <div>
              <span>{error}</span>
              <button
                type="button"
                className="ml-2 underline font-medium"
                onClick={() => void load()}
              >
                重新加载
              </button>
            </div>
          </div>
        )}
        {feedback && (
          <div
            className="mb-4 p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-700 flex items-start gap-2"
            role="status"
          >
            <Icon name="check_circle" size={16} className="shrink-0 mt-0.5" />
            <span>{feedback}</span>
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-start">
          {/* 左列：生效权限检查器 */}
          <section className="xl:col-span-2 space-y-5">
            {/* 作用域选择器 */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6">
              <h2 className="text-sm font-bold text-slate-800 flex items-center gap-1.5 mb-4">
                <Icon
                  name="shield_person"
                  size={16}
                  className="text-brand-600"
                />
                生效权限检查器（当前主体）
              </h2>

              <div
                className="flex flex-wrap items-center gap-2 mb-4"
                role="tablist"
                aria-label="权限作用域"
              >
                {(
                  [
                    ["project", "项目作用域"],
                    ["space", "空间作用域"],
                    ["document", "文档作用域"],
                  ] as [ScopeLevel, string][]
                ).map(([level, label]) => (
                  <button
                    key={level}
                    type="button"
                    role="tab"
                    aria-selected={scopeLevel === level}
                    onClick={() => {
                      setScopeLevel(level);
                      setGrantMode("");
                      setGrantError(null);
                      setGrantErrorCode(null);
                      setCheckResult(null);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                      scopeLevel === level
                        ? "bg-brand-50 text-brand-700 border-brand-300"
                        : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {(scopeLevel === "space" || scopeLevel === "document") && (
                  <div>
                    <label
                      htmlFor="perm-space-id"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      空间 ID (spaceId)
                    </label>
                    {fixtureSpaces.length > 0 ? (
                      <select
                        id="perm-space-id"
                        value={spaceId}
                        onChange={(e) => setSpaceId(e.target.value)}
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs"
                      >
                        <option value="">（项目作用域）</option>
                        {fixtureSpaces.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}（{s.id} ·{" "}
                            {s.mode === "restricted" ? "受限" : "继承"}）
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="perm-space-id"
                        value={spaceId}
                        onChange={(e) => setSpaceId(e.target.value)}
                        placeholder="输入空间 ID"
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-mono"
                      />
                    )}
                  </div>
                )}
                {scopeLevel === "document" && (
                  <div>
                    <label
                      htmlFor="perm-document-id"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      文档 ID (documentId)
                    </label>
                    {fixtureDocuments.length > 0 ? (
                      <select
                        id="perm-document-id"
                        value={documentId}
                        onChange={(e) => setDocumentId(e.target.value)}
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs"
                      >
                        <option value="">（未选择文档）</option>
                        {fixtureDocuments.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}（{d.id} ·{" "}
                            {d.mode === "custom" ? "自定义" : "继承"}）
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="perm-document-id"
                        value={documentId}
                        onChange={(e) => setDocumentId(e.target.value)}
                        placeholder="输入文档 ID"
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-mono"
                      />
                    )}
                    <p className="text-[11px] text-slate-400 mt-1">
                      文档归属的空间由服务器解析；跨作用域/不可见目标与缺失目标同为
                      404。
                    </p>
                  </div>
                )}
              </div>

              {/* 生效视图 */}
              <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <span className="text-xs font-bold text-slate-700">
                    {scopeTitle}
                    {scope !== "project" && view.spaceId && (
                      <span className="ml-2 font-mono text-[11px] text-slate-500">
                        space {view.spaceId}
                      </span>
                    )}
                    {scope === "document" && view.documentId && (
                      <span className="ml-2 font-mono text-[11px] text-slate-500">
                        document {view.documentId}
                      </span>
                    )}
                  </span>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${
                      scope === "project"
                        ? "bg-slate-100 text-slate-600 border-slate-200"
                        : view.mode === "inherit"
                          ? "bg-brand-50 text-brand-700 border-brand-200"
                          : "bg-amber-50 text-amber-700 border-amber-200"
                    }`}
                  >
                    {scope === "project"
                      ? "模式固定：继承"
                      : `${scope === "space" ? "空间模式" : "文档模式"}：${modeLabel(view.mode)}`}
                  </span>
                </div>

                <p className="text-[11px] text-slate-500 mb-1">
                  生效动作（服务器合成，已排序）
                </p>
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {view.actions.length === 0 ? (
                    <span className="text-xs text-slate-500">
                      无任何生效动作（操作者自身直接授权已被移除的确认表示）。
                    </span>
                  ) : (
                    view.actions.map((action) => (
                      <span
                        key={action}
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${
                          ADMIN_ONLY_ACTIONS.includes(action)
                            ? "bg-violet-50 text-violet-700 border-violet-200"
                            : "bg-white text-slate-700 border-slate-300"
                        }`}
                      >
                        {actionLabel(action)}
                        <span className="ml-1 font-mono text-[10px] text-slate-400">
                          {action}
                        </span>
                      </span>
                    ))
                  )}
                </div>

                <p className="text-[11px] text-slate-500 mb-1">
                  权限来源（scope / role / 直接或继承）
                </p>
                {view.sources.length === 0 ? (
                  <p className="text-xs text-slate-500">无适用来源。</p>
                ) : (
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider border-b border-slate-200">
                        <th className="py-1.5 pr-4">来源</th>
                        <th className="py-1.5 pr-4">范围 ID</th>
                        <th className="py-1.5 pr-4">角色</th>
                        <th className="py-1.5">类型</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {view.sources.map((source) => (
                        <tr
                          key={`${source.scope}-${source.scopeId}-${source.role}`}
                        >
                          <td className="py-1.5 pr-4 text-slate-700">
                            {sourceExplanation(source)}
                          </td>
                          <td className="py-1.5 pr-4 font-mono text-[11px] text-slate-500">
                            {source.scopeId}
                          </td>
                          <td className="py-1.5 pr-4">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${ROLE_CHIP[source.role]}`}
                            >
                              {roleLabel(source.role)}
                            </span>
                          </td>
                          <td className="py-1.5 text-slate-500">
                            {source.inherited ? "继承" : "直接"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {/* 动作检查 */}
              <div className="mt-4 pt-4 border-t border-slate-100">
                <p className="text-xs font-semibold text-slate-700 mb-2">
                  显式动作检查（GET ?action=；可见但不足 → 403）
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor="perm-check-action"
                    className="text-xs text-slate-600"
                  >
                    检查动作
                  </label>
                  <select
                    id="perm-check-action"
                    value={checkAction}
                    onChange={(e) => setCheckAction(e.target.value)}
                    className="px-2 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
                  >
                    {MATRIX_ACTIONS.map((action) => (
                      <option key={action} value={action}>
                        {actionLabel(action)} ({action})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void runActionCheck()}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-medium"
                  >
                    检查动作
                  </button>
                </div>
                {checkResult && (
                  <div
                    role="status"
                    className={`mt-2 p-2.5 rounded-lg text-xs border ${
                      checkResult.ok
                        ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                        : "bg-rose-50 border-rose-200 text-rose-700"
                    }`}
                  >
                    {checkResult.ok ? "✔ " : "✖ "}
                    {checkResult.detail}
                  </div>
                )}
              </div>
            </div>

            {/* 直接授权管理 */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6">
              <h2 className="text-sm font-bold text-slate-800 flex items-center gap-1.5 mb-1">
                <Icon
                  name="verified_user"
                  size={16}
                  className="text-brand-600"
                />
                直接授权管理（updatePermissions）
              </h2>
              <p className="text-xs text-slate-500 mb-4">
                设置或移除一个直接角色，可同时显式切换作用域访问模式。提交后由
                <span className="font-semibold text-slate-700">
                  服务器判定权限
                </span>
                （403/409/412 如实反馈）；成功返回操作者更新后的自身生效视图。
              </p>

              {grantError && (
                <div
                  role="alert"
                  className={`mb-4 p-3 rounded-lg text-xs border ${
                    grantErrorCode === "LAST_ADMINISTRATOR"
                      ? "bg-amber-50 border-amber-300 text-amber-800"
                      : "bg-rose-50 border-rose-200 text-rose-700"
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <Icon
                      name={
                        grantErrorCode === "LAST_ADMINISTRATOR"
                          ? "shield"
                          : "error"
                      }
                      size={16}
                      className="shrink-0 mt-0.5"
                    />
                    <div>
                      <span className="font-semibold">
                        {grantErrorCode === "LAST_ADMINISTRATOR"
                          ? "最后一名合资格项目管理员保护（409）"
                          : grantErrorCode === "ARCHIVED"
                            ? "归档冻结（409）"
                            : grantErrorCode === "FORBIDDEN"
                              ? "服务器拒绝（403）"
                              : "提交被拒绝"}
                        ：
                      </span>
                      <span>{grantError}</span>
                    </div>
                  </div>
                </div>
              )}

              <form onSubmit={submitGrant} className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="perm-grant-user"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      目标用户 ID <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="perm-grant-user"
                      required
                      value={grantUser}
                      onChange={(e) => setGrantUser(e.target.value)}
                      placeholder={
                        scope === "project"
                          ? "例如 user-editor"
                          : "该项目成员的用户 ID"
                      }
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-mono"
                    />
                    <p className="text-[11px] text-slate-400 mt-1">
                      契约按用户 ID 授予；成员名册开放前需显式提供 ID。
                    </p>
                  </div>
                  <div>
                    <label
                      htmlFor="perm-grant-role"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      直接角色
                    </label>
                    <select
                      id="perm-grant-role"
                      value={grantRole}
                      onChange={(e) =>
                        setGrantRole(
                          e.target.value as "remove" | PermissionRole,
                        )
                      }
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs"
                    >
                      <option value="remove">移除直接授权（role=null）</option>
                      {MATRIX_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {roleLabel(role)}（{role}）
                        </option>
                      ))}
                    </select>
                    <p className="text-[11px] text-slate-400 mt-1">
                      仅四类默认角色；移除只取消直接授予，不剥夺适用继承。
                    </p>
                  </div>
                  <div>
                    <label
                      htmlFor="perm-grant-mode"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      访问模式（可选）
                    </label>
                    {modeChoices.length > 0 ? (
                      <select
                        id="perm-grant-mode"
                        value={grantMode}
                        onChange={(e) =>
                          setGrantMode(e.target.value as "" | PermissionMode)
                        }
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs"
                      >
                        <option value="">保持当前模式（不发送 mode）</option>
                        {modeChoices.map((mode) => (
                          <option key={mode} value={mode}>
                            {modeLabel(mode)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500 flex items-center gap-1.5">
                        <Icon name="lock" size={12} />
                        项目范围模式固定为继承，不可更改
                      </div>
                    )}
                    <p className="text-[11px] text-slate-400 mt-1">
                      {scope === "space"
                        ? "空间：inherit（继承项目）/ restricted（受限）"
                        : scope === "document"
                          ? "文档：inherit（继承）/ custom（仅文档直接授权，阻断普通成员上级继承）"
                          : "Project 模式不可经此操作更改（契约 422）。"}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3 pt-1">
                  <button
                    type="submit"
                    disabled={grantBusy || !grantUser.trim()}
                    className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-semibold shadow-sm disabled:opacity-40 flex items-center gap-1.5"
                  >
                    <Icon
                      name={grantBusy ? "refresh" : "check"}
                      size={14}
                      className={grantBusy ? "animate-spin" : ""}
                    />
                    {grantBusy ? "提交中…" : "提交授权变更"}
                  </button>
                  <span className="text-[11px] text-slate-400">
                    携带当前 If-Match 提交；缺头 428、过期 412、归档
                    409、最后管理员 409。
                  </span>
                </div>
              </form>
            </div>
          </section>

          {/* 右列：角色动作矩阵与原则 */}
          <section className="space-y-5">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
              <h2 className="text-sm font-bold text-slate-800 mb-1">
                角色与动作矩阵（ROLE-ACTION）
              </h2>
              <p className="text-[11px] text-slate-400 mb-3">
                严格四类默认角色；构建/激活/回滚归项目管理员，不设第五角色。
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="text-[11px] font-semibold text-slate-500 border-b border-slate-200">
                      <th className="py-1.5 pr-2">角色</th>
                      {MATRIX_ACTIONS.map((action) => (
                        <th key={action} className="py-1.5 px-1 text-center">
                          {actionLabel(action)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {MATRIX_ROLES.map((role) => (
                      <tr key={role}>
                        <td className="py-1.5 pr-2">
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border ${ROLE_CHIP[role]}`}
                          >
                            {roleLabel(role)}
                          </span>
                        </td>
                        {MATRIX_ACTIONS.map((action) => (
                          <td
                            key={action}
                            className="py-1.5 px-1 text-center text-slate-600"
                            aria-label={`${roleLabel(role)} ${actionLabel(action)}：${actionsForRoleRow(role, action) ? "具备" : "不具备"}`}
                          >
                            {actionsForRoleRow(role, action) ? (
                              <span className="text-emerald-600 font-bold">
                                ✓
                              </span>
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-slate-400 mt-2">
                矩阵为 ADR-010
                基准，服务器为唯一裁决者；此处仅作解释，不构成前端授权。
              </p>
            </div>

            <div className="bg-brand-50/60 border border-brand-200 rounded-xl p-5 text-[11px] text-slate-600 space-y-2">
              <p className="font-bold text-slate-700 text-xs flex items-center gap-1">
                <Icon name="menu_book" size={14} className="text-brand-600" />
                关键权限隔离原则
              </p>
              <p>
                <strong>继承链：</strong>
                Project → Space（inherit/restricted）→
                Document（inherit/custom）；custom
                文档切断普通成员上级继承，仅按文档直接授权计算，项目管理员保留治理。
              </p>
              <p>
                <strong>标签不是授权：</strong>
                Audience、Collection、负责人与组织角色均不参与权限计算；Collection
                不形成 ACL。
              </p>
              <p>
                <strong>准入边界：</strong>
                组织成员身份 +
                显式项目成员身份；组织角色不自动进入项目。团队/OIDC 扩展留待
                Phase 7。
              </p>
              <p>
                <strong>最后管理员保护：</strong>
                移除/降级最后一名合资格项目管理员被 409 拒绝，须先晋升替补。
              </p>
            </div>
          </section>
        </div>

        {/* 连接 Core API */}
        <div className="mt-6 flex items-center gap-3 text-[11px] text-slate-400">
          {perms.demo ? (
            <>
              <span className="inline-flex items-center px-2 py-0.5 rounded font-mono bg-amber-50 text-amber-700 border border-amber-200">
                ● DEMO_FIXTURE
              </span>
              <span>
                当前为离线演示数据（与真实 Core
                合成语义一致），可经「?demo=fixture」固定。
              </span>
            </>
          ) : (
            <span>
              已连接正式 Core API（OpenAPI 0.11.0：getPermissions /
              updatePermissions）。
            </span>
          )}
        </div>
      </main>
      {connectOpen && (
        <CoreConnectDialog
          onClose={() => setConnectOpen(false)}
          onConnect={(baseUrl, token) => {
            setPerms(
              new HttpPermissionService(baseUrl, () => ({
                Authorization: `Bearer ${token}`,
              })),
            );
            setConnectOpen(false);
          }}
        />
      )}
    </div>
  );
};

function actionsForRoleRow(role: PermissionRole, action: PermissionAction) {
  const row: Record<PermissionRole, PermissionAction[]> = {
    administrator: [
      "read",
      "edit",
      "submit_review",
      "approve",
      "manage_permissions",
      "manage_project",
      "build",
      "activate",
      "rollback",
    ],
    reviewer: ["read", "edit", "submit_review", "approve"],
    editor: ["read", "edit", "submit_review"],
    viewer: ["read"],
  };
  return row[role].includes(action);
}

function CoreConnectDialog({
  onClose,
  onConnect,
}: {
  onClose: () => void;
  onConnect: (baseUrl: string, token: string) => void;
}) {
  return (
    <EditorDialog title="连接 Core API" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const f = new FormData(event.currentTarget);
          onConnect(String(f.get("base")), String(f.get("token")));
        }}
      >
        <p className="text-sm text-slate-500">
          凭证仅用于当前页面内存。有效权限按当前项目上下文经正式契约加载。
        </p>
        <label className="block">
          API 地址
          <input
            autoFocus
            required
            name="base"
            defaultValue="/api/v1"
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
          />
        </label>
        <label className="block">
          Bearer 凭证
          <input
            required
            name="token"
            type="password"
            autoComplete="off"
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
          />
        </label>
        <button className="px-4 py-2 bg-brand-600 text-white rounded-lg text-xs font-semibold w-full">
          连接并加载
        </button>
      </form>
    </EditorDialog>
  );
}
