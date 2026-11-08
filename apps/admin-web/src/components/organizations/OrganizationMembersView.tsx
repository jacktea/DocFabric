import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Organization } from "../../types.ts";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import { CoreConnectDialog } from "../common/CoreConnectDialog.tsx";
import {
  MATRIX_ROLES,
  roleLabel,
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
  const { connection, connect } = useCoreConnection();
  const demoMode = demo && connection === null && !service;
  const activeService = useMemo<OrganizationMemberService>(
    () =>
      service ??
      (demoMode
        ? new FixtureOrganizationMemberService({ organizationId: "org-1" })
        : new HttpOrganizationMemberService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          )),
    [service, demoMode, connection],
  );
  const organizationId = demoMode ? "org-1" : currentOrg.id;

  const [members, setMembers] = useState<CoreOrganizationMember[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);

  // 行内角色编辑：直接取 roster 的 etag 作为 If-Match。
  const [editing, setEditing] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<PermissionRole>("viewer");
  const [rowBusy, setRowBusy] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  // 添加成员（对已有身份的准入授予，不创建邀请）。
  const [addOpen, setAddOpen] = useState(false);
  const [addUserId, setAddUserId] = useState("");
  const [addRole, setAddRole] = useState<PermissionRole>("viewer");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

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
        `已将 ${member.displayName} 的组织角色改为「${roleLabel(editRole)}」（服务器已确认）。组织角色只影响企业后台准入，不产生项目权限。`,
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
    if (!addUserId.trim()) return;
    setAddBusy(true);
    setAddError(null);
    try {
      const tagged = await activeService.createMember(organizationId, {
        userId: addUserId.trim(),
        role: addRole,
      });
      setMembers((cur) =>
        [...cur, tagged.value].sort((a, b) => a.userId.localeCompare(b.userId)),
      );
      setAddOpen(false);
      setAddUserId("");
      setAddRole("viewer");
      flashNotice(
        `已将 ${tagged.value.displayName} 加入组织（角色「${roleLabel(tagged.value.role)}」）。这是对已有身份的准入授予，不会发送邀请。`,
      );
    } catch (err) {
      setAddError((err as Error).message);
    } finally {
      setAddBusy(false);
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
            : { label: "连接 Core API", onClick: () => setConnectOpen(true) }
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
          className="px-6 py-4 bg-white border-b border-slate-200"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="flex flex-col gap-1 text-xs text-slate-600">
              身份 ID
              <input
                value={addUserId}
                onChange={(event) => setAddUserId(event.target.value)}
                placeholder="必须是已存在的身份（如 user-2）"
                className="w-full sm:w-64 px-2.5 py-2 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-brand-500"
                autoFocus
              />
            </label>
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
                    {roleLabel(role)}（{role}）
                  </option>
                ))}
              </select>
            </label>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={addBusy || !addUserId.trim()}
                className="px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-50"
              >
                {addBusy ? "正在添加…" : "添加"}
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
          <p className="text-[11px] text-slate-400 mt-2 leading-relaxed">
            {NO_INVITATION_NOTE}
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
                          {roleLabel(member.role)}（{member.role}）
                        </span>
                        {member.lastAdministrator && (
                          <span className="text-[11px] px-2 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200">
                            最后管理员
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 font-mono mt-1 truncate">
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
                                {roleLabel(role)}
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

      {connectOpen && (
        <CoreConnectDialog
          requireOrganization
          initialOrganizationId={organizationId}
          onClose={() => setConnectOpen(false)}
          onConnect={(next) => {
            connect(next);
            setConnectOpen(false);
          }}
          note="组织成员使用 listOrganizationMembers / createOrganizationMember / updateOrganizationMember / removeOrganizationMember；无权组织与不存在的组织同形 404。"
        />
      )}
    </div>
  );
};
