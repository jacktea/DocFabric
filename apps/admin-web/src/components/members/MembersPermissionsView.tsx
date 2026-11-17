import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { UiSelect } from "../common/Select.tsx";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";

import type {
  CoreEffectivePermissionExplanation,
  CorePermissionView,
  PermissionAction,
  PermissionMode,
  PermissionRole,
  PermissionService,
} from "../../services/permissionService.ts";
import {
  actionLabel,
  ADMIN_ONLY_ACTIONS,
  blockedReasonLabel,
  explainSourceLabel,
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
import {
  FixtureTeamService,
  HttpTeamService,
  type CoreProjectMember,
  type CoreTeamSummary,
  type TeamService,
} from "../../services/teamService.ts";
import {
  FixtureOrganizationMemberService,
  HttpOrganizationMemberService,
  type CoreOrganizationMember,
  type OrganizationMemberService,
} from "../../services/organizationMemberService.ts";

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
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      service ??
      (demoMode
        ? new FixturePermissionService()
        : new HttpPermissionService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [service, demoMode],
  );
  const [perms, setPerms] = useState<PermissionService>(baseService);
  useEffect(() => setPerms(baseService), [baseService]);
  // Scope pickers follow the ACTIVE service: after "重新登录" the named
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
  const [error, setError] = useState<ViewError | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // 动作检查（GET ?action= → 200/403/422 全部如实呈现）
  const [checkAction, setCheckAction] = useState<string>("edit");
  const [checkResult, setCheckResult] = useState<ActionCheckResult | null>(
    null,
  );

  // 直接/团队授权表单（提交后由服务器判定权限，不靠前端隐藏）
  const [grantTarget, setGrantTarget] = useState<"user" | "team">("user");
  const [grantUser, setGrantUser] = useState("");
  const [grantTeam, setGrantTeam] = useState("");
  const [grantRole, setGrantRole] = useState<"remove" | PermissionRole>(
    "editor",
  );
  const [grantMode, setGrantMode] = useState<"" | PermissionMode>("");
  const [grantBusy, setGrantBusy] = useState(false);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [grantErrorCode, setGrantErrorCode] = useState<string | null>(null);

  // P7-T001 roster: effective Project members with direct/team sources.
  const teamService = useMemo<TeamService>(
    () =>
      demoMode
        ? new FixtureTeamService()
        : new HttpTeamService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const orgMemberService = useMemo<OrganizationMemberService>(
    () =>
      demoMode
        ? new FixtureOrganizationMemberService({
            organizationId: currentProject.orgId,
          })
        : new HttpOrganizationMemberService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode, currentProject.orgId],
  );
  const [roster, setRoster] = useState<CoreProjectMember[]>([]);
  const [orgMembers, setOrgMembers] = useState<CoreOrganizationMember[]>([]);
  const [teams, setTeams] = useState<CoreTeamSummary[]>([]);
  const [rosterError, setRosterError] = useState<string | null>(null);

  // P7-T002 目标用户解释：只能读取服务器合成结果，不在前端推断来源。
  const [explainTarget, setExplainTarget] = useState("");
  const [explainResult, setExplainResult] =
    useState<CoreEffectivePermissionExplanation | null>(null);
  const [explainBusy, setExplainBusy] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [projectResult, orgResult] = await Promise.allSettled([
        Promise.all([
          teamService.listProjectMembers(currentProject.id, { limit: 100 }),
          teamService.listTeams(currentProject.orgId, { limit: 100 }),
        ]),
        orgMemberService.listMembers(currentProject.orgId, undefined, 100),
      ]);
      if (cancelled) return;
      if (projectResult.status === "fulfilled") {
        const [membersPage, teamsPage] = projectResult.value;
        setRoster(membersPage.items);
        setTeams(teamsPage.items);
        setRosterError(null);
      } else {
        setRoster([]);
        setTeams([]);
        setRosterError(
          projectResult.reason instanceof Error
            ? projectResult.reason.message
            : String(projectResult.reason),
        );
      }
      if (orgResult.status === "fulfilled") {
        setOrgMembers(orgResult.value.items);
      } else {
        setOrgMembers([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [teamService, orgMemberService, currentProject.id, currentProject.orgId]);

  const userOptions = useMemo(() => {
    const byId = new Map<string, { userId: string; label: string }>();
    for (const member of roster) {
      byId.set(member.userId, {
        userId: member.userId,
        label: `${member.displayName}（${member.userId} · ${roleLabel(member.role)}）`,
      });
    }
    for (const member of orgMembers) {
      if (!byId.has(member.userId)) {
        byId.set(member.userId, {
          userId: member.userId,
          label: `${member.displayName}（${member.userId} · 组织成员）`,
        });
      }
    }
    return [...byId.values()];
  }, [roster, orgMembers]);

  useEffect(() => {
    if (explainTarget && roster.some((m) => m.userId === explainTarget)) return;
    setExplainTarget(roster[0]?.userId ?? "");
    setExplainResult(null);
  }, [roster, explainTarget]);

  const scopeQuery: ScopeQuery = useMemo(() => {
    if (scopeLevel === "document" && documentId.trim())
      return { documentId: documentId.trim() };
    if (scopeLevel === "space" && spaceId.trim())
      return { spaceId: spaceId.trim() };
    return {};
  }, [scopeLevel, spaceId, documentId]);
  useEffect(() => {
    setExplainResult(null);
    setExplainError(null);
  }, [scopeQuery]);
  const scope = scopeKind(scopeQuery);
  useEffect(() => {
    if (scope === "document") setGrantTarget("user");
  }, [scope]);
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
      setError(viewErrorFrom(err));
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

  const runPermissionExplanation = async () => {
    if (!explainTarget) return;
    setExplainBusy(true);
    setExplainError(null);
    setExplainResult(null);
    try {
      const explanation = await perms.explainPermissions(
        currentProject.id,
        explainTarget,
        scopeQuery,
      );
      setExplainResult(explanation);
    } catch (err) {
      setExplainError(
        err instanceof Error ? err.message : "解释请求失败，请稍后重试。",
      );
    } finally {
      setExplainBusy(false);
    }
  };

  const submitGrant = async (event: React.FormEvent) => {
    event.preventDefault();
    const target = grantTarget === "team" ? grantTeam.trim() : grantUser.trim();
    if (!target) return;
    setGrantBusy(true);
    setGrantError(null);
    setGrantErrorCode(null);
    try {
      const patch = {
        role: grantRole === "remove" ? null : grantRole,
        ...(grantMode !== "" && modeChoices.includes(grantMode)
          ? { mode: grantMode }
          : {}),
      };
      const tagged = await perms.updatePermissions(
        currentProject.id,
        grantTarget === "team"
          ? { ...patch, teamId: target }
          : { ...patch, userId: target },
        etag,
        scopeQuery,
      );
      setView(tagged.value);
      setEtag(tagged.etag);
      flashFeedback(
        grantRole === "remove"
          ? `已移除 ${target} 在该作用域的直接${grantTarget === "team" ? "团队" : ""}授权（服务器已确认）。移除仅取消该来源，不剥夺其他直接或继承权限。`
          : `已将${grantTarget === "team" ? `团队 ${target}` : target} 的该作用域直接角色设为「${roleLabel(grantRole)}」（服务器已确认，permission generation 已失效并轮换）。`,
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
    return <ViewSkeleton label="正在加载有效权限" />;
  }

  if (error && !view) {
    return (
      <div className="flex-1 flex flex-col bg-slate-50/50">
        <ViewErrorState
          error={error}
          title="无法打开成员与权限"
          onRetry={() => void load()}
          secondary={{
            label: "重新登录",
            onClick: () => (window.location.hash = "#/login"),
          }}
        />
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
    <div className="console-page console-management flex flex-1 h-full overflow-auto">
      <main className="flex-1 min-w-0 overflow-y-auto">
        <div className="console-container">
          {/* 页头（原型 0b523ac9 标题区，契约内收敛） */}
          <div className="console-management-header">
            <div>
              <div className="flex flex-wrap items-baseline gap-2.5">
                <h1 className="console-page-title break-words">成员与权限</h1>
                <span className="console-count">{currentProject.code}</span>
              </div>
              <p className="console-management-copy">
                管理 {currentProject.name}
                项目内生产协同人员与角色职能。项目授权独立于发布站点读者鉴权；以下有效权限均为
                <span className="font-semibold text-[var(--console-ink)]">
                  服务器合成结果
                </span>
                ，角色标签单独不构成授权。
              </p>
            </div>
          </div>

          {/* 项目成员名册（listProjectMembers，P7-T001） */}
          <div className="console-panel">
            <div className="px-4 py-3 border-b border-[var(--console-line)] flex items-center justify-between">
              <div>
                <h2 className="console-section-title flex items-center gap-1.5">
                  <Icon
                    name="group"
                    size={16}
                    className="text-[var(--console-accent)]"
                  />
                  项目成员名册
                </h2>
                <p className="text-[11px] text-[var(--console-muted)] mt-1">
                  有效项目角色 = 直接成员 ∪
                  团队授权（取最高）；来源分列，移除直接授权不会删除团队继承。
                </p>
              </div>
              <span className="text-[11px] text-[var(--console-muted)] tabular-nums">
                {roster.length} 人 · listProjectMembers
              </span>
            </div>
            {rosterError ? (
              <p className="px-4 py-3 text-[11px] text-rose-700" role="alert">
                成员名册不可用：{rosterError}（可直接输入稳定用户 ID 授权）
              </p>
            ) : roster.length === 0 ? (
              <p className="px-4 py-3 text-[11px] text-slate-500">
                该项目暂无可列出的成员；团队授权仍可由下方表单直接写入。
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                {roster.map((member) => (
                  <li
                    key={member.userId}
                    className="px-4 py-2 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <span className="text-xs text-slate-800">
                        {member.displayName}
                      </span>
                      <span className="ml-2 text-[10px] text-slate-400 font-mono">
                        {member.userId}
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {member.sources.map((source, index) => (
                          <span
                            key={`${source.kind}-${source.teamId ?? index}`}
                            className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border ${
                              source.kind === "team"
                                ? "bg-blue-50 text-blue-700 border-blue-200"
                                : "bg-slate-50 text-slate-600 border-slate-200"
                            }`}
                          >
                            {source.kind === "team"
                              ? `团队 ${source.teamName ?? source.teamId} · ${roleLabel(source.role)}`
                              : `直接 · ${roleLabel(source.role)}`}
                          </span>
                        ))}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded text-[10px] border ${ROLE_CHIP[member.role]}`}
                    >
                      {roleLabel(member.role)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* P7-T002 目标成员有效权限解释（explainEffectivePermissions） */}
          <div className="console-panel">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-3">
              <div>
                <h2 className="console-section-title flex items-center gap-1.5">
                  <Icon name="search" size={16} className="text-brand-600" />
                  有效权限解释
                </h2>
                <p className="text-[11px] text-slate-500 mt-1">
                  选择目标成员与当前作用域，由服务器解释“为什么拥有这些操作”。组织来源只表示准入，不产生项目角色。
                </p>
              </div>
              <span className="text-[11px] text-slate-400 shrink-0">
                explainEffectivePermissions
              </span>
            </div>
            {rosterError ? (
              <p className="px-4 py-3 text-[11px] text-rose-700" role="alert">
                无法解释：成员名册不可用（{rosterError}）。
              </p>
            ) : roster.length === 0 ? (
              <p className="px-4 py-3 text-[11px] text-slate-500">
                暂无可解释的项目成员；请先通过下方表单授予项目或空间角色。
              </p>
            ) : (
              <div className="px-4 py-3">
                <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                  <div className="flex flex-col gap-1 text-[11px] text-slate-600">
                    <span>目标成员</span>
                    <div className="min-w-48">
                      <UiSelect
                        aria-label="选择要解释权限的成员"
                        value={explainTarget}
                        onChange={(val) => setExplainTarget(val)}
                        options={roster.map((member) => ({
                          value: member.userId,
                          label: `${member.displayName} · ${member.userId}`,
                        }))}
                      />
                    </div>
                  </div>
                  <span className="text-[11px] text-slate-500 sm:pb-2">
                    作用域：{scopeTitle}
                    {scopeQuery.spaceId ? ` · ${scopeQuery.spaceId}` : ""}
                    {scopeQuery.documentId ? ` · ${scopeQuery.documentId}` : ""}
                  </span>
                  <button
                    type="button"
                    className="sm:ml-auto px-3 py-1.5 rounded-lg text-xs font-medium bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
                    disabled={explainBusy}
                    onClick={() => void runPermissionExplanation()}
                  >
                    {explainBusy ? "解释中…" : "解释该成员"}
                  </button>
                </div>
                {explainError && (
                  <p className="mt-2 text-[11px] text-rose-700" role="alert">
                    {explainError}
                  </p>
                )}
                {explainResult && (
                  <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <div className="flex flex-wrap gap-x-6 gap-y-1 text-[11px] text-slate-600">
                      <span>
                        目标：
                        <span className="text-slate-900 font-medium">
                          {explainResult.displayName}
                        </span>
                        <span className="ml-1 font-mono text-slate-400">
                          {explainResult.userId}
                        </span>
                      </span>
                      <span>
                        组织角色：{roleLabel(explainResult.organizationRole)}
                        <span className="ml-1 text-slate-400">
                          （仅准入，不产生项目操作）
                        </span>
                      </span>
                      <span>
                        生效项目角色：
                        {explainResult.effectiveProjectRole
                          ? roleLabel(explainResult.effectiveProjectRole)
                          : "无"}
                      </span>
                    </div>
                    {explainResult.blockedReason && (
                      <p className="mt-2 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                        {blockedReasonLabel(explainResult.blockedReason)}
                      </p>
                    )}
                    {explainResult.lastAdministrator && (
                      <p className="mt-2 text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded px-2 py-1">
                        该成员是最后一名有效项目管理员；服务器会拒绝移除或降级。
                      </p>
                    )}
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {explainResult.sources.map((source, index) => (
                        <li
                          key={`${source.kind}-${source.scopeId}-${index}`}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] border ${
                            source.kind === "organization"
                              ? "bg-slate-100 text-slate-600 border-slate-200"
                              : source.kind === "team"
                                ? "bg-blue-50 text-blue-700 border-blue-200"
                                : "bg-emerald-50 text-emerald-700 border-emerald-200"
                          }`}
                        >
                          {explainSourceLabel(source)}
                          <span className="font-mono">· {source.scopeId}</span>
                          {source.kind !== "organization" && (
                            <span>· {roleLabel(source.role)}</span>
                          )}
                          {source.inherited && <span>· 继承</span>}
                        </li>
                      ))}
                    </ul>
                    <div className="mt-2 text-[11px] text-slate-600">
                      生效操作：
                      {explainResult.effectiveActions.length === 0 ? (
                        <span className="text-slate-400">无</span>
                      ) : (
                        explainResult.effectiveActions.map((action) => (
                          <span
                            key={action}
                            className="ml-1 inline-flex px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px]"
                          >
                            {actionLabel(action)}
                          </span>
                        ))
                      )}
                    </div>
                    {explainResult.directRole && (
                      <p className="mt-2 text-[10px] text-slate-500">
                        当前作用域存在直接授权（
                        {roleLabel(explainResult.directRole)}
                        ）。移除直接授权只会取消该来源；团队继承和其他范围来源仍按服务器结果生效。
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {error && (
            <div
              className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 flex items-start gap-2"
              role="alert"
            >
              <Icon name="error" size={16} className="shrink-0 mt-0.5" />
              <div>
                <span>{error.message}</span>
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
              <div className="console-panel p-6">
                <h2 className="console-section-title flex items-center gap-1.5 mb-4">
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
                        <UiSelect
                          id="perm-space-id"
                          value={spaceId}
                          onChange={(val) => setSpaceId(val)}
                          options={[
                            { value: "", label: "（项目作用域）" },
                            ...fixtureSpaces.map((s) => ({
                              value: s.id,
                              label: `${s.name}（${s.id} · ${
                                s.mode === "restricted" ? "受限" : "继承"
                              }）`,
                            })),
                          ]}
                        />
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
                        <UiSelect
                          id="perm-document-id"
                          value={documentId}
                          onChange={(val) => setDocumentId(val)}
                          options={[
                            { value: "", label: "（选择文档）" },
                            ...fixtureDocuments.map((d) => ({
                              value: d.id,
                              label: `${d.name}（${d.id} · ${
                                d.mode === "custom" ? "自定义" : "继承"
                              }）`,
                            })),
                          ]}
                        />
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
                    <div className="w-56">
                      <UiSelect
                        id="perm-check-action"
                        value={checkAction}
                        onChange={(val) => setCheckAction(val)}
                        options={MATRIX_ACTIONS.map((action) => ({
                          value: action,
                          label: `${actionLabel(action)} (${action})`,
                        }))}
                      />
                    </div>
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
              <div className="console-panel p-6">
                <h2 className="console-section-title flex items-center gap-1.5 mb-1">
                  <Icon
                    name="verified_user"
                    size={16}
                    className="text-brand-600"
                  />
                  直接 / 团队授权管理（updatePermissions）
                </h2>
                <p className="text-xs text-slate-500 mb-4">
                  设置或移除一个直接用户或团队授权，可同时显式切换作用域访问模式。团队授权是独立来源，移除直接授权不会删除团队继承；提交后由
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

                <form onSubmit={submitGrant} className="space-y-4">
                  {/* 上半部分：授权目标与直接角色，两列水平对齐 */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                    <div>
                      <div className="min-h-6 flex items-center justify-between gap-2 mb-1.5">
                        <label
                          htmlFor={
                            grantTarget === "team"
                              ? "perm-grant-team"
                              : "perm-grant-user"
                          }
                          className="text-xs font-medium text-[var(--console-ink)]"
                        >
                          授权目标 <span className="text-rose-500">*</span>
                        </label>
                        <div
                          className="inline-flex items-center gap-3 text-xs text-[var(--console-secondary)]"
                          role="radiogroup"
                          aria-label="授权目标类型"
                        >
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="radio"
                              name="perm-grant-target"
                              checked={grantTarget === "user"}
                              onChange={() => setGrantTarget("user")}
                            />
                            用户
                          </label>
                          <label
                            className={`inline-flex items-center gap-1 ${
                              scope === "document"
                                ? "opacity-40 cursor-not-allowed"
                                : "cursor-pointer"
                            }`}
                            title={
                              scope === "document"
                                ? "文档作用域不接受团队授权（422 /teamId）"
                                : "团队授权是独立来源"
                            }
                          >
                            <input
                              type="radio"
                              name="perm-grant-target"
                              checked={grantTarget === "team"}
                              disabled={scope === "document"}
                              onChange={() => setGrantTarget("team")}
                            />
                            团队
                          </label>
                        </div>
                      </div>
                      {grantTarget === "team" ? (
                        <UiSelect
                          id="perm-grant-team"
                          sizeVariant="md"
                          value={grantTeam}
                          onChange={(val) => setGrantTeam(val)}
                          placeholder="选择组织团队…"
                          options={[
                            { value: "", label: "选择组织团队…" },
                            ...teams.map((team) => ({
                              value: team.teamId,
                              label: `${team.name}（${team.teamId}）`,
                            })),
                          ]}
                        />
                      ) : (
                        <UiSelect
                          id="perm-grant-user"
                          sizeVariant="md"
                          value={grantUser}
                          onChange={(val) => setGrantUser(val)}
                          placeholder="选择组织成员…"
                          options={[
                            { value: "", label: "选择组织成员…" },
                            ...userOptions.map((member) => ({
                              value: member.userId,
                              label: member.label,
                            })),
                          ]}
                        />
                      )}
                      <p className="text-[11px] text-[var(--console-muted)] mt-1.5">
                        {grantTarget === "team"
                          ? "团队授权独立计入项目/空间；文档作用域不支持团队。"
                          : "候选列表来自组织成员与当前项目成员名册。"}
                      </p>
                    </div>

                    <div>
                      <div className="min-h-6 flex items-center mb-1.5">
                        <label
                          htmlFor="perm-grant-role"
                          className="text-xs font-medium text-[var(--console-ink)]"
                        >
                          直接角色
                        </label>
                      </div>
                      <UiSelect
                        id="perm-grant-role"
                        sizeVariant="md"
                        value={grantRole}
                        onChange={(val) =>
                          setGrantRole(val as "remove" | PermissionRole)
                        }
                        options={[
                          {
                            value: "remove",
                            label: "移除直接授权（role=null）",
                          },
                          ...MATRIX_ROLES.map((role) => ({
                            value: role,
                            label: `${roleLabel(role)}（${role}）`,
                          })),
                        ]}
                      />
                      <p className="text-[11px] text-[var(--console-muted)] mt-1.5">
                        仅四类默认角色；移除只取消直接授予，不剥夺适用继承。
                      </p>
                    </div>
                  </div>

                  {/* 下半部分：作用域级访问模式（作用于当前作用域本身，而非单个授权目标） */}
                  <div className="rounded-lg border border-[var(--console-line)] bg-[var(--console-sidebar)] p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <label
                        htmlFor={
                          modeChoices.length > 0 ? "perm-grant-mode" : undefined
                        }
                        className="block text-xs font-medium text-[var(--console-ink)]"
                      >
                        当前{scopeTitle}访问模式（可选）
                      </label>
                      <p className="text-[11px] text-[var(--console-muted)] mt-0.5">
                        {scope === "space"
                          ? "作用于整个空间而非单个目标：inherit（继承项目）/ restricted（受限）；不选择则保持当前模式。"
                          : scope === "document"
                            ? "作用于整个文档而非单个目标：inherit（继承）/ custom（仅文档直接授权，阻断普通成员上级继承）；不选择则保持当前模式。"
                            : "作用于项目范围本身；Project 模式固定为继承，不可经此操作更改（契约 422）。"}
                      </p>
                    </div>
                    <div className="w-full md:w-72 shrink-0">
                      {modeChoices.length > 0 ? (
                        <UiSelect
                          id="perm-grant-mode"
                          sizeVariant="md"
                          value={grantMode}
                          onChange={(val) =>
                            setGrantMode(val as "" | PermissionMode)
                          }
                          options={[
                            { value: "", label: "保持当前模式（不发送 mode）" },
                            ...modeChoices.map((mode) => ({
                              value: mode,
                              label: `${modeLabel(mode)}（${mode}）`,
                            })),
                          ]}
                        />
                      ) : (
                        <div className="w-full min-h-9 px-3 py-1.5 bg-[var(--console-surface)] border border-[var(--console-line)] rounded-lg text-xs text-[var(--console-muted)] flex items-center gap-1.5">
                          <Icon name="lock" size={13} className="shrink-0" />
                          <span>项目范围模式固定为继承，不可更改</span>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 pt-1">
                    <button
                      type="submit"
                      disabled={
                        grantBusy ||
                        (grantTarget === "team"
                          ? !grantTeam.trim()
                          : !grantUser.trim())
                      }
                      className="console-button console-button-primary"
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
              <div className="console-panel p-5">
                <h2 className="console-section-title mb-1">
                  角色与动作矩阵（ROLE-ACTION）
                </h2>
                <p className="text-[11px] text-slate-400 mb-3">
                  严格四类默认角色；构建/激活/回滚归项目管理员，不设第五角色。
                </p>
                <div
                  className="console-management-table"
                  role="region"
                  aria-label="项目授权表格"
                  tabIndex={0}
                >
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
                  显式项目成员身份；组织角色不自动进入项目。团队授权只取自同组织团队，团队成员须为组织成员，且不构成文档级
                  ACL。
                </p>
                <p>
                  <strong>最后管理员保护：</strong>
                  移除/降级最后一名合资格项目管理员被 409 拒绝，须先晋升替补。
                </p>
              </div>
            </section>
          </div>

          {/* 重新登录 */}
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
        </div>
      </main>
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
