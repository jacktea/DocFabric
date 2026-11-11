import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Organization } from "../../types.ts";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { organizationRoleLabel } from "../../auth/AuthProvider.tsx";
import { OverlayDialog } from "../common/OverlayDialog.tsx";

import {
  MATRIX_ROLES,
  type PermissionRole,
} from "../../services/permissionService.ts";
import {
  FixtureOrganizationMemberService,
  HttpOrganizationMemberService,
  LAST_ORGANIZATION_ADMINISTRATOR,
  NO_INVITATION_NOTE,
  type CoreOrganizationMember,
  type OrganizationMemberService,
} from "../../services/organizationMemberService.ts";

const ROLE_CHIP: Record<PermissionRole, string> = {
  administrator: "bg-emerald-50 text-emerald-700 border-emerald-200",
  reviewer: "bg-amber-50 text-amber-700 border-amber-200",
  editor: "bg-blue-50 text-blue-700 border-blue-200",
  viewer: "bg-slate-100 text-slate-600 border-slate-200",
};

interface OrganizationMembersViewProps {
  currentOrg: Organization;
  /** Offline fixture mode (mirrors the hub's ?demo=fixture switch). */
  demo?: boolean;
  /** Explicit override, used by the fixture-driven UI tests. */
  service?: OrganizationMemberService;
}

export const OrganizationMembersView: React.FC<
  OrganizationMembersViewProps
> = ({ currentOrg, demo = false, service }) => {
  const demoMode = demo && !service;
  const activeService = useMemo<OrganizationMemberService>(
    () =>
      service ??
      (demoMode
        ? new FixtureOrganizationMemberService({ organizationId: "org-1" })
        : new HttpOrganizationMemberService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [service, demoMode],
  );
  const organizationId = demoMode ? "org-1" : currentOrg.id;

  const [members, setMembers] = useState<CoreOrganizationMember[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 行内角色编辑：直接取 roster 的 etag 作为 If-Match。
  const [editing, setEditing] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<PermissionRole>("viewer");
  const [rowBusy, setRowBusy] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  // 添加成员：默认创建本地账号；也可只准入已有身份。
  const [addOpen, setAddOpen] = useState(false);
  const [addMode, setAddMode] = useState<"create" | "admit">("create");
  const [addUserId, setAddUserId] = useState("");
  const [addEmail, setAddEmail] = useState("");
  const [addDisplayName, setAddDisplayName] = useState("");
  const [addPassword, setAddPassword] = useState("");
  const [addRole, setAddRole] = useState<PermissionRole>("viewer");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [profileEdit, setProfileEdit] = useState<CoreOrganizationMember | null>(
    null,
  );
  const [profileName, setProfileName] = useState("");
  const [profileEmail, setProfileEmail] = useState("");
  const [profileError, setProfileError] = useState<string | null>(null);

  const [resetTarget, setResetTarget] = useState<CoreOrganizationMember | null>(
    null,
  );
  const [resetPassword, setResetPassword] = useState("");
  const [resetError, setResetError] = useState<string | null>(null);
  const [temporaryPassword, setTemporaryPassword] = useState<string | null>(
    null,
  );

  const flashNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(
      () => setNotice((cur) => (cur === message ? null : cur)),
      6000,
    );
  }, []);

  const load = useCallback(
    async (appendCursor?: string) => {
      setLoading(!appendCursor);
      setError(null);
      try {
        const page = await activeService.listMembers(
          organizationId,
          appendCursor,
          100,
        );
        setMembers((cur) =>
          appendCursor ? [...cur, ...page.items] : page.items,
        );
        setNextCursor(page.nextCursor ?? null);
      } catch (err) {
        if (!appendCursor) setMembers([]);
        setError(viewErrorFrom(err));
      } finally {
        setLoading(false);
      }
    },
    [activeService, organizationId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const beginEdit = (member: CoreOrganizationMember) => {
    setEditing(member.userId);
    setEditRole(member.role);
    setRowError(null);
  };

  const saveRole = async (member: CoreOrganizationMember) => {
    if (editRole === member.role) {
      setEditing(null);
      return;
    }
    setRowBusy(true);
    setRowError(null);
    try {
      const tagged = await activeService.updateMember(
        organizationId,
        member.userId,
        { role: editRole },
        member.etag,
      );
      setMembers((cur) =>
        cur.map((item) =>
          item.userId === member.userId ? tagged.value : item,
        ),
      );
      setEditing(null);
      flashNotice(
        `已将 ${member.displayName} 的组织角色改为「${organizationRoleLabel(editRole)}」（服务器已确认）。组织角色只影响企业后台准入，不产生项目权限。`,
      );
    } catch (err) {
      setRowError((err as Error).message);
    } finally {
      setRowBusy(false);
    }
  };

  const removeMember = async (member: CoreOrganizationMember) => {
    if (
      !window.confirm(
        `移除组织成员 ${member.displayName}？这会同时撤销其在组织内的项目、空间与文档直接授权；团队继承来源仍由团队名册决定。`,
      )
    )
      return;
    setRowBusy(true);
    setRowError(null);
    try {
      await activeService.removeMember(organizationId, member.userId);
      setMembers((cur) => cur.filter((item) => item.userId !== member.userId));
      flashNotice(
        `已移除 ${member.displayName} 的组织成员资格；直接授权已由服务器同步撤销。`,
      );
    } catch (err) {
      setRowError((err as Error).message);
    } finally {
      setRowBusy(false);
    }
  };

  const addMember = async (event: React.FormEvent) => {
    event.preventDefault();
    setAddBusy(true);
    setAddError(null);
    try {
      const tagged = await activeService.createMember(
        organizationId,
        addMode === "create"
          ? {
              email: addEmail.trim(),
              displayName: addDisplayName.trim(),
              initialPassword: addPassword,
              role: addRole,
            }
          : { userId: addUserId.trim(), role: addRole },
      );
      setMembers((cur) =>
        [...cur, tagged.value].sort((a, b) => a.userId.localeCompare(b.userId)),
      );
      setAddOpen(false);
      setAddUserId("");
      setAddEmail("");
      setAddDisplayName("");
      setAddPassword("");
      setAddRole("viewer");
      flashNotice(
        addMode === "create"
          ? `已创建 ${tagged.value.displayName} 并加入组织（角色「${organizationRoleLabel(tagged.value.role)}」）。初始密码请通过安全渠道交付，首次登录必须修改。`
          : `已将 ${tagged.value.displayName} 加入组织（角色「${organizationRoleLabel(tagged.value.role)}」）。这是对已有身份的准入授予，不会发送邀请。`,
      );
    } catch (err) {
      setAddError((err as Error).message);
    } finally {
      setAddBusy(false);
    }
  };

  const openProfile = (member: CoreOrganizationMember) => {
    setProfileEdit(member);
    setProfileName(member.displayName);
    setProfileEmail(member.email ?? "");
    setProfileError(null);
  };

  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!profileEdit) return;
    setRowBusy(true);
    setProfileError(null);
    try {
      const tagged = await activeService.updateMember(
        organizationId,
        profileEdit.userId,
        {
          displayName: profileName.trim(),
          ...(profileEmail.trim() ? { email: profileEmail.trim() } : {}),
        },
        profileEdit.etag,
      );
      setMembers((cur) =>
        cur.map((item) =>
          item.userId === tagged.value.userId ? tagged.value : item,
        ),
      );
      setProfileEdit(null);
      flashNotice(`已更新 ${tagged.value.displayName} 的账号资料。`);
    } catch (err) {
      setProfileError((err as Error).message);
    } finally {
      setRowBusy(false);
    }
  };

  const toggleStatus = async (member: CoreOrganizationMember) => {
    const next = member.status === "disabled" ? "active" : "disabled";
    if (
      next === "disabled" &&
      !window.confirm(
        `停用 ${member.displayName}？现有会话与 API 令牌会立即失效。`,
      )
    ) {
      return;
    }
    setRowBusy(true);
    setRowError(null);
    try {
      const tagged = await activeService.updateMember(
        organizationId,
        member.userId,
        { status: next },
        member.etag,
      );
      setMembers((cur) =>
        cur.map((item) =>
          item.userId === tagged.value.userId ? tagged.value : item,
        ),
      );
      flashNotice(
        next === "disabled"
          ? `已停用 ${member.displayName}；其会话与 API 令牌已撤销。`
          : `已启用 ${member.displayName}。`,
      );
    } catch (err) {
      setRowError((err as Error).message);
    } finally {
      setRowBusy(false);
    }
  };

  const submitReset = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!resetTarget) return;
    setRowBusy(true);
    setResetError(null);
    try {
      const result = await activeService.resetPassword(
        organizationId,
        resetTarget.userId,
        resetPassword.trim() || undefined,
      );
      setTemporaryPassword(
        result.temporaryPassword ?? "已使用管理员提供的密码",
      );
      setMembers((cur) =>
        cur.map((item) =>
          item.userId === resetTarget.userId
            ? { ...item, mustChangePassword: true, hasPassword: true }
            : item,
        ),
      );
    } catch (err) {
      setResetError((err as Error).message);
    } finally {
      setRowBusy(false);
    }
  };

  const administrators = members.filter((m) => m.role === "administrator");

  if (loading && members.length === 0) {
    return <ViewSkeleton label="正在加载组织成员" />;
  }

  if (error && members.length === 0) {
    return (
      <ViewErrorState
        error={error}
        title="无法加载组织成员"
        onRetry={() => void load()}
        secondary={
          demoMode
            ? undefined
            : {
                label: "重新登录",
                onClick: () => (window.location.hash = "#/login"),
              }
        }
      />
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-slate-50">
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-800">成员</h1>
          <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-relaxed">
            组织角色只决定企业后台准入（管理员 / 审核 / 编辑 /
            只读），不代表项目角色；项目、空间与文档权限在对应作用域单独授予。
            Collection 不形成 ACL。
          </p>
        </div>
        <button
          type="button"
          className="px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-50"
          onClick={() => {
            setAddOpen(true);
            setAddError(null);
          }}
          disabled={addBusy}
        >
          添加成员
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className="px-6 py-2 bg-emerald-50 text-emerald-800 text-xs border-b border-emerald-200"
        >
          {notice}
        </div>
      )}

      {error && members.length > 0 && (
        <div
          role="alert"
          className="px-6 py-2 bg-rose-50 text-rose-800 text-xs border-b border-rose-200"
        >
          {error.message}
          <button
            type="button"
            className="ml-2 underline"
            onClick={() => void load()}
          >
            重试
          </button>
        </div>
      )}

      {rowError && (
        <div
          role="alert"
          className="px-6 py-2 bg-rose-50 text-rose-800 text-xs border-b border-rose-200"
        >
          {rowError}
        </div>
      )}

      {addOpen && (
        <form
          onSubmit={(event) => void addMember(event)}
          className="px-6 py-4 bg-white border-b border-slate-200 space-y-3"
        >
          <div className="flex gap-2">
            {(["create", "admit"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setAddMode(mode)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                  addMode === mode
                    ? "bg-brand-50 border-brand-300 text-brand-700"
                    : "bg-white border-slate-200 text-slate-600"
                }`}
              >
                {mode === "create" ? "创建新账号" : "添加已有身份"}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            {addMode === "create" ? (
              <>
                <label className="flex flex-col gap-1 text-xs text-slate-600">
                  邮箱
                  <input
                    required
                    type="email"
                    value={addEmail}
                    onChange={(event) => setAddEmail(event.target.value)}
                    placeholder="member@example.com"
                    className="w-full sm:w-56 px-2.5 py-2 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-brand-500"
                    autoFocus
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-slate-600">
                  姓名
                  <input
                    required
                    value={addDisplayName}
                    onChange={(event) => setAddDisplayName(event.target.value)}
                    placeholder="成员姓名"
                    className="w-full sm:w-44 px-2.5 py-2 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-slate-600">
                  初始密码
                  <div className="flex gap-1">
                    <input
                      required
                      type="text"
                      value={addPassword}
                      onChange={(event) => setAddPassword(event.target.value)}
                      minLength={12}
                      placeholder="至少 12 个字符"
                      className="w-full sm:w-48 px-2.5 py-2 rounded-lg border border-slate-200 text-xs font-mono outline-none focus:ring-2 focus:ring-brand-500"
                    />
                    <button
                      type="button"
                      className="px-2 py-1 rounded-lg border border-slate-200 text-[11px] text-slate-600"
                      onClick={() => {
                        const bytes = new Uint8Array(18);
                        crypto.getRandomValues(bytes);
                        setAddPassword(
                          Array.from(bytes, (byte) =>
                            byte.toString(36).padStart(2, "0"),
                          ).join(""),
                        );
                      }}
                    >
                      生成
                    </button>
                  </div>
                </label>
              </>
            ) : (
              <label className="flex flex-col gap-1 text-xs text-slate-600">
                身份 ID
                <input
                  required
                  value={addUserId}
                  onChange={(event) => setAddUserId(event.target.value)}
                  placeholder="必须是已存在的身份（如 user-2）"
                  className="w-full sm:w-64 px-2.5 py-2 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-brand-500"
                  autoFocus
                />
              </label>
            )}
            <label className="flex flex-col gap-1 text-xs text-slate-600">
              组织角色
              <select
                value={addRole}
                onChange={(event) =>
                  setAddRole(event.target.value as PermissionRole)
                }
                className="w-full sm:w-44 px-2.5 py-2 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-brand-500"
              >
                {MATRIX_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {organizationRoleLabel(role)}（{role}）
                  </option>
                ))}
              </select>
            </label>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={
                  addBusy ||
                  (addMode === "create"
                    ? !addEmail.trim() ||
                      !addDisplayName.trim() ||
                      addPassword.length < 12
                    : !addUserId.trim())
                }
                className="px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-50"
              >
                {addBusy
                  ? "正在保存…"
                  : addMode === "create"
                    ? "创建并加入"
                    : "添加"}
              </button>
              <button
                type="button"
                className="px-3 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-brand-500"
                onClick={() => {
                  setAddOpen(false);
                  setAddError(null);
                }}
              >
                取消
              </button>
            </div>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            {addMode === "create"
              ? "初始密码只在此处输入/生成一次；请通过安全渠道交付，成员首次登录必须修改。本版本不发送邮件。"
              : NO_INVITATION_NOTE}
          </p>
          {addError && (
            <p role="alert" className="text-xs text-rose-700 mt-2">
              {addError}
            </p>
          )}
        </form>
      )}

      <div className="flex-1 overflow-y-auto">
        {members.length === 0 ? (
          <ViewEmptyState
            icon="person_add"
            title="该组织还没有成员"
            hint={NO_INVITATION_NOTE}
            primary={{
              label: "添加已有身份",
              onClick: () => {
                setAddOpen(true);
                setAddError(null);
              },
            }}
          />
        ) : (
          <div className="p-6 space-y-3">
            {administrators.length === 1 && (
              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-relaxed">
                当前仅有 1
                名组织管理员；服务端会拒绝其降级或移除。请先任命其他管理员再变更。
              </p>
            )}
            <ul className="space-y-2">
              {members.map((member) => {
                const isEditing = editing === member.userId;
                return (
                  <li
                    key={member.userId}
                    className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-slate-800 truncate">
                          {member.displayName}
                        </span>
                        <span
                          className={`text-[11px] px-2 py-0.5 rounded-full border ${ROLE_CHIP[member.role]}`}
                        >
                          {organizationRoleLabel(member.role)}（{member.role}）
                        </span>
                        {member.status === "disabled" && (
                          <span className="text-[11px] px-2 py-0.5 rounded-full border bg-slate-100 text-slate-600 border-slate-300">
                            已停用
                          </span>
                        )}
                        {member.mustChangePassword && (
                          <span className="text-[11px] px-2 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200">
                            待改密
                          </span>
                        )}
                        {member.lastAdministrator && (
                          <span className="text-[11px] px-2 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200">
                            最后管理员
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 truncate">
                        {member.email ?? "未设置邮箱"}
                      </p>
                      <p className="text-[11px] text-slate-400 font-mono mt-0.5 truncate">
                        {member.userId}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {isEditing ? (
                        <>
                          <select
                            value={editRole}
                            onChange={(event) =>
                              setEditRole(event.target.value as PermissionRole)
                            }
                            aria-label={`设置 ${member.displayName} 的组织角色`}
                            className="px-2 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-brand-500"
                          >
                            {MATRIX_ROLES.map((role) => (
                              <option key={role} value={role}>
                                {organizationRoleLabel(role)}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={rowBusy}
                            className="px-2.5 py-1.5 rounded-lg bg-brand-600 text-white text-xs font-semibold outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-50"
                            onClick={() => void saveRole(member)}
                          >
                            {rowBusy ? "保存中…" : "保存"}
                          </button>
                          <button
                            type="button"
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-brand-500"
                            onClick={() => setEditing(null)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-brand-500"
                            onClick={() => openProfile(member)}
                          >
                            编辑资料
                          </button>
                          <button
                            type="button"
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-brand-500"
                            onClick={() => {
                              setResetTarget(member);
                              setResetPassword("");
                              setResetError(null);
                              setTemporaryPassword(null);
                            }}
                          >
                            重置密码
                          </button>
                          <button
                            type="button"
                            disabled={rowBusy}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-50"
                            onClick={() => void toggleStatus(member)}
                          >
                            {member.status === "disabled" ? "启用" : "停用"}
                          </button>
                          <button
                            type="button"
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-brand-500"
                            onClick={() => beginEdit(member)}
                          >
                            变更角色
                          </button>
                          <button
                            type="button"
                            disabled={rowBusy}
                            title={
                              member.lastAdministrator
                                ? LAST_ORGANIZATION_ADMINISTRATOR
                                : undefined
                            }
                            className="px-2.5 py-1.5 rounded-lg border border-rose-200 text-xs font-medium text-rose-700 outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-50"
                            onClick={() => void removeMember(member)}
                          >
                            移除
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            {nextCursor && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  className="px-3 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-brand-500"
                  onClick={() => void load(nextCursor)}
                >
                  加载更多
                </button>
              </div>
            )}
            <p className="text-[11px] text-slate-400 leading-relaxed pt-2">
              {LAST_ORGANIZATION_ADMINISTRATOR}
            </p>
          </div>
        )}
      </div>

      {profileEdit && (
        <OverlayDialog
          label="编辑账号资料"
          onClose={() => setProfileEdit(null)}
        >
          <form
            className="p-5 space-y-3"
            onSubmit={(event) => void saveProfile(event)}
          >
            <h3 className="text-sm font-semibold text-slate-800">
              编辑账号资料
            </h3>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              仅当该账号只属于当前组织时，组织管理员才能修改资料。
            </p>
            <label className="block text-xs text-slate-600">
              姓名
              <input
                required
                value={profileName}
                onChange={(event) => setProfileName(event.target.value)}
                className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </label>
            <label className="block text-xs text-slate-600">
              邮箱
              <input
                type="email"
                value={profileEmail}
                onChange={(event) => setProfileEmail(event.target.value)}
                className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </label>
            {profileError && (
              <div
                role="alert"
                className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2"
              >
                {profileError}
              </div>
            )}
            <button
              type="submit"
              disabled={rowBusy}
              className="w-full px-4 py-2 bg-brand-600 text-white rounded-lg text-xs font-semibold disabled:opacity-60"
            >
              {rowBusy ? "正在保存…" : "保存"}
            </button>
          </form>
        </OverlayDialog>
      )}

      {resetTarget && (
        <OverlayDialog
          label="重置成员密码"
          onClose={() => setResetTarget(null)}
        >
          <form
            className="p-5 space-y-3"
            onSubmit={(event) => void submitReset(event)}
          >
            <h3 className="text-sm font-semibold text-slate-800">
              重置 {resetTarget.displayName} 的密码
            </h3>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              重置会撤销该账号全部会话并强制下次登录修改密码。留空则由服务器生成临时密码，只显示一次。
            </p>
            <label className="block text-xs text-slate-600">
              临时密码（可选）
              <input
                type="text"
                value={resetPassword}
                onChange={(event) => setResetPassword(event.target.value)}
                minLength={resetPassword ? 12 : undefined}
                className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                placeholder="留空自动生成"
              />
            </label>
            {temporaryPassword && (
              <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                临时密码：
                <code className="font-mono break-all">{temporaryPassword}</code>
              </div>
            )}
            {resetError && (
              <div
                role="alert"
                className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2"
              >
                {resetError}
              </div>
            )}
            <button
              type="submit"
              disabled={rowBusy}
              className="w-full px-4 py-2 bg-brand-600 text-white rounded-lg text-xs font-semibold disabled:opacity-60"
            >
              {rowBusy ? "正在重置…" : "重置密码"}
            </button>
          </form>
        </OverlayDialog>
      )}
    </div>
  );
};
