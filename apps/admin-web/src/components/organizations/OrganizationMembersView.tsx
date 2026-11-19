import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import type { Organization } from "../../types.ts";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { organizationRoleLabel } from "../../auth/AuthProvider.tsx";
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
import {
  AsyncState,
  ConfirmAction,
  DataTable,
  FormField,
  ListPage,
  Section,
  StatusBadge,
  type DataTableColumn,
  type StatusTone,
} from "../patterns/index.ts";
import { PasswordStrengthHint } from "../patterns/PasswordStrengthHint.tsx";

const ROLE_TONE: Record<PermissionRole, StatusTone> = {
  administrator: "success",
  reviewer: "warning",
  editor: "info",
  viewer: "neutral",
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
  const [loadingMore, setLoadingMore] = useState(false);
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
  const [addUsername, setAddUsername] = useState("");
  const [addPassword, setAddPassword] = useState("");
  const [addRole, setAddRole] = useState<PermissionRole>("viewer");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [profileEdit, setProfileEdit] = useState<CoreOrganizationMember | null>(
    null,
  );
  const [profileName, setProfileName] = useState("");
  const [profileEmail, setProfileEmail] = useState("");
  const [profileUsername, setProfileUsername] = useState("");
  const [profileError, setProfileError] = useState<string | null>(null);

  const [resetTarget, setResetTarget] = useState<CoreOrganizationMember | null>(
    null,
  );
  const [resetPassword, setResetPassword] = useState("");
  const [resetError, setResetError] = useState<string | null>(null);
  const [temporaryPassword, setTemporaryPassword] = useState<string | null>(
    null,
  );

  const [removeTarget, setRemoveTarget] =
    useState<CoreOrganizationMember | null>(null);
  const [disableTarget, setDisableTarget] =
    useState<CoreOrganizationMember | null>(null);

  const loadSeqRef = useRef(0);
  const addOpenerRef = useRef<HTMLElement | null>(null);
  const addFirstInputRef = useRef<HTMLInputElement>(null);
  const profileOpenerRef = useRef<HTMLElement | null>(null);
  const profileNameInputRef = useRef<HTMLInputElement>(null);
  const resetOpenerRef = useRef<HTMLElement | null>(null);
  const resetInputRef = useRef<HTMLInputElement>(null);
  const confirmOpenerRef = useRef<HTMLElement | null>(null);
  const menuTriggersRef = useRef<Record<string, HTMLButtonElement | null>>({});

  const flashNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(
      () => setNotice((cur) => (cur === message ? null : cur)),
      6000,
    );
  }, []);

  const clearPrivateState = useCallback(() => {
    setMembers([]);
    setNextCursor(null);
    setEditing(null);
    setAddOpen(false);
    setProfileEdit(null);
    setResetTarget(null);
    setTemporaryPassword(null);
    setRemoveTarget(null);
    setDisableTarget(null);
  }, []);

  const load = useCallback(
    async (appendCursor?: string) => {
      const seq = ++loadSeqRef.current;
      if (appendCursor) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const page = await activeService.listMembers(
          organizationId,
          appendCursor,
          100,
        );
        if (seq !== loadSeqRef.current) return;
        setMembers((cur) =>
          appendCursor ? [...cur, ...page.items] : page.items,
        );
        setNextCursor(page.nextCursor ?? null);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        if (
          !appendCursor ||
          errorStatus(err) === 401 ||
          errorStatus(err) === 404
        ) {
          clearPrivateState();
        }
        setError(viewErrorFrom(err));
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [activeService, organizationId, clearPrivateState],
  );

  useEffect(() => {
    clearPrivateState();
    setNotice(null);
    setRowError(null);
    setAddError(null);
    setProfileError(null);
    setResetError(null);
    void load();
  }, [load, clearPrivateState]);

  const handleMutationFailure = useCallback(
    (err: unknown, setLocalError: (msg: string) => void) => {
      const status = errorStatus(err);
      if (status === 401 || status === 404) {
        clearPrivateState();
        setError(viewErrorFrom(err));
      } else {
        setLocalError((err as Error).message);
      }
    },
    [clearPrivateState],
  );

  const beginEdit = (member: CoreOrganizationMember) => {
    setEditing(member.userId);
    setEditRole(member.role);
    setRowError(null);
  };

  const saveRole = async (member: CoreOrganizationMember) => {
    if (rowBusy) return;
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
      handleMutationFailure(err, setRowError);
    } finally {
      setRowBusy(false);
    }
  };

  const confirmRemoveMember = async () => {
    if (!removeTarget || rowBusy) return;
    const member = removeTarget;
    setRowBusy(true);
    setRowError(null);
    try {
      await activeService.removeMember(organizationId, member.userId);
      setMembers((cur) => cur.filter((item) => item.userId !== member.userId));
      setRemoveTarget(null);
      flashNotice(
        `已移除 ${member.displayName} 的组织成员资格；直接授权已由服务器同步撤销。`,
      );
    } catch (err) {
      setRemoveTarget(null);
      handleMutationFailure(err, setRowError);
    } finally {
      setRowBusy(false);
    }
  };

  const toggleStatusDirect = async (
    member: CoreOrganizationMember,
    next: "active" | "disabled",
  ) => {
    if (rowBusy) return;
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
      setDisableTarget(null);
      flashNotice(
        next === "disabled"
          ? `已停用 ${member.displayName}；其会话与 API 令牌已撤销。`
          : `已启用 ${member.displayName}。`,
      );
    } catch (err) {
      setDisableTarget(null);
      handleMutationFailure(err, setRowError);
    } finally {
      setRowBusy(false);
    }
  };

  const addMember = async (event: React.FormEvent) => {
    event.preventDefault();
    if (addBusy) return;
    setAddBusy(true);
    setAddError(null);
    try {
      const tagged = await activeService.createMember(
        organizationId,
        addMode === "create"
          ? {
              email: addEmail.trim(),
              displayName: addDisplayName.trim(),
              ...(addUsername.trim()
                ? { username: addUsername.trim().toLowerCase() }
                : {}),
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
      setAddUsername("");
      setAddPassword("");
      setAddRole("viewer");
      flashNotice(
        addMode === "create"
          ? `已创建 ${tagged.value.displayName} 并加入组织（角色「${organizationRoleLabel(tagged.value.role)}」）。初始密码请通过安全渠道交付，首次登录必须修改。`
          : `已将 ${tagged.value.displayName} 加入组织（角色「${organizationRoleLabel(tagged.value.role)}」）。这是对已有身份的准入授予，不会发送邀请。`,
      );
    } catch (err) {
      handleMutationFailure(err, setAddError);
    } finally {
      setAddBusy(false);
    }
  };

  const openProfile = (member: CoreOrganizationMember) => {
    profileOpenerRef.current = menuTriggersRef.current[member.userId] ?? null;
    window.setTimeout(() => {
      setProfileEdit(member);
      setProfileName(member.displayName);
      setProfileEmail(member.email ?? "");
      setProfileUsername(member.username ?? "");
      setProfileError(null);
    }, 0);
  };

  const openReset = (member: CoreOrganizationMember) => {
    resetOpenerRef.current = menuTriggersRef.current[member.userId] ?? null;
    window.setTimeout(() => {
      setResetTarget(member);
      setResetPassword("");
      setResetError(null);
      setTemporaryPassword(null);
    }, 0);
  };

  const openDisableConfirm = (member: CoreOrganizationMember) => {
    confirmOpenerRef.current = menuTriggersRef.current[member.userId] ?? null;
    window.setTimeout(() => {
      setDisableTarget(member);
    }, 0);
  };

  const openRemoveConfirm = (member: CoreOrganizationMember) => {
    confirmOpenerRef.current = menuTriggersRef.current[member.userId] ?? null;
    window.setTimeout(() => {
      setRemoveTarget(member);
    }, 0);
  };

  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!profileEdit || rowBusy) return;
    setRowBusy(true);
    setProfileError(null);
    try {
      const tagged = await activeService.updateMember(
        organizationId,
        profileEdit.userId,
        {
          displayName: profileName.trim(),
          ...(profileEmail.trim() ? { email: profileEmail.trim() } : {}),
          ...(profileUsername.trim()
            ? { username: profileUsername.trim().toLowerCase() }
            : {}),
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
      handleMutationFailure(err, setProfileError);
    } finally {
      setRowBusy(false);
    }
  };

  const submitReset = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!resetTarget || rowBusy) return;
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
      handleMutationFailure(err, setResetError);
    } finally {
      setRowBusy(false);
    }
  };

  const copyTemporaryPassword = async () => {
    if (!temporaryPassword) return;
    try {
      await navigator.clipboard.writeText(temporaryPassword);
      flashNotice("临时密码已复制到剪贴板。");
    } catch {
      flashNotice("复制失败；请手动选择临时密码。");
    }
  };

  const administrators = members.filter((m) => m.role === "administrator");

  const columns = useMemo<readonly DataTableColumn<CoreOrganizationMember>[]>(
    () => [
      {
        id: "member",
        header: "成员",
        cell: (member) => (
          <div className="min-w-0">
            <div className="font-medium text-foreground">
              {member.displayName}
            </div>
            <div className="text-xs text-muted-foreground">
              {member.username ? `@${member.username} · ` : ""}
              {member.email ?? "未设置邮箱"}
            </div>
            <div className="font-mono text-[11px] text-muted-foreground">
              {member.userId}
            </div>
          </div>
        ),
      },
      {
        id: "role",
        header: "组织角色",
        cell: (member) =>
          editing === member.userId ? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-32">
                <Select
                  value={editRole}
                  onValueChange={(val) => setEditRole(val as PermissionRole)}
                  disabled={rowBusy}
                >
                  <SelectTrigger
                    aria-label={`设置 ${member.displayName} 的组织角色`}
                    size="sm"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MATRIX_ROLES.map((role) => (
                      <SelectItem key={role} value={role}>
                        {organizationRoleLabel(role)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="button"
                size="xs"
                loading={rowBusy}
                loadingText="保存中…"
                disabled={rowBusy}
                onClick={() => void saveRole(member)}
              >
                保存
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={rowBusy}
                onClick={() => setEditing(null)}
              >
                取消
              </Button>
            </div>
          ) : (
            <StatusBadge tone={ROLE_TONE[member.role]}>
              {organizationRoleLabel(member.role)}（{member.role}）
            </StatusBadge>
          ),
      },
      {
        id: "status",
        header: "状态标记",
        cell: (member) => {
          const hasFlags =
            member.status === "disabled" ||
            member.mustChangePassword ||
            member.lastAdministrator;
          if (!hasFlags) {
            return <span className="text-xs text-muted-foreground">正常</span>;
          }
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              {member.status === "disabled" && (
                <StatusBadge tone="neutral">已停用</StatusBadge>
              )}
              {member.mustChangePassword && (
                <StatusBadge tone="warning">待改密</StatusBadge>
              )}
              {member.lastAdministrator && (
                <StatusBadge tone="warning">最后管理员</StatusBadge>
              )}
            </div>
          );
        },
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cellClassName: "whitespace-nowrap",
        cell: (member) =>
          editing === member.userId ? null : (
            <div className="inline-flex items-center justify-end gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={rowBusy}
                onClick={() => beginEdit(member)}
              >
                变更角色
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={(el) => {
                      menuTriggersRef.current[member.userId] = el;
                    }}
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    disabled={rowBusy}
                    aria-label={`更多操作：${member.displayName}`}
                  >
                    <ConsoleIcon name="more_horiz" size={16} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => openProfile(member)}>
                    <ConsoleIcon name="edit" size={14} />
                    编辑资料
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openReset(member)}>
                    <ConsoleIcon name="key" size={14} />
                    重置密码
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      if (member.status === "disabled") {
                        void toggleStatusDirect(member, "active");
                      } else {
                        openDisableConfirm(member);
                      }
                    }}
                  >
                    <ConsoleIcon
                      name={member.status === "disabled" ? "check" : "block"}
                      size={14}
                    />
                    {member.status === "disabled" ? "启用" : "停用"}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => openRemoveConfirm(member)}
                  >
                    <ConsoleIcon name="delete" size={14} />
                    移除
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editing, editRole, rowBusy],
  );

  if (loading && members.length === 0) {
    return (
      <AsyncState
        state="loading"
        variant="page"
        loadingLabel="正在加载组织成员"
      />
    );
  }

  if (error && members.length === 0) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="无法加载组织成员"
        primaryAction={{ label: "重试", onClick: () => void load() }}
        secondaryAction={
          demoMode
            ? undefined
            : {
                label: "重新登录",
                onClick: () => {
                  window.location.hash = "#/login";
                },
              }
        }
      />
    );
  }

  const openAddDialog = (trigger?: HTMLElement | null) => {
    addOpenerRef.current =
      trigger ?? (document.activeElement as HTMLElement | null);
    setAddError(null);
    setAddOpen(true);
  };

  return (
    <>
      <ListPage
        as="main"
        header={{
          title: "成员",
          meta: (
            <StatusBadge tone="neutral">
              共 {members.length}
              {nextCursor ? "+" : ""} 人
            </StatusBadge>
          ),
          description:
            "组织角色只决定企业后台准入（管理员 / 审核 / 编辑 / 只读），不代表项目角色；项目、空间与文档权限在对应作用域单独授予。Collection 不形成 ACL。",
          actions: (
            <Button
              type="button"
              disabled={addBusy}
              onClick={(event) => openAddDialog(event.currentTarget)}
            >
              <ConsoleIcon name="person_add" size={16} />
              添加成员
            </Button>
          ),
        }}
        banners={
          (notice ||
            (error && members.length > 0) ||
            rowError ||
            administrators.length === 1) && (
            <div className="space-y-3">
              {notice && (
                <Alert variant="success" role="status">
                  <ConsoleIcon name="check_circle" size={16} />
                  <AlertDescription>{notice}</AlertDescription>
                </Alert>
              )}

              {error && members.length > 0 && (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription className="flex flex-wrap items-center gap-2">
                    <span>{error.message}</span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void load()}
                    >
                      重试
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {rowError && (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{rowError}</AlertDescription>
                </Alert>
              )}

              {administrators.length === 1 && (
                <Alert variant="warning" role="status">
                  <ConsoleIcon name="shield" size={16} />
                  <AlertDescription>
                    当前仅有 1
                    名组织管理员；服务端会拒绝其降级或移除。请先任命其他管理员再变更。
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )
        }
        footer={
          <p className="text-xs leading-relaxed text-muted-foreground">
            {LAST_ORGANIZATION_ADMINISTRATOR}
          </p>
        }
      >
        <Section title="组织成员名册" variant="flush">
          <DataTable
            ariaLabel="组织成员名册"
            columns={columns}
            rows={members}
            getRowKey={(member) => member.userId}
            emptyTitle="该组织还没有成员"
            emptyDescription={NO_INVITATION_NOTE}
            emptyAction={{
              label: "添加已有身份",
              onClick: () => {
                setAddMode("admit");
                openAddDialog();
              },
            }}
            pagination={
              nextCursor
                ? {
                    itemCount: members.length,
                    total: null,
                    maskedTotalHint: "按游标顺序增量加载",
                    nextLabel: "加载更多",
                    nextDisabled: loadingMore,
                    loading: loadingMore,
                    onNext: () => void load(nextCursor),
                  }
                : null
            }
          />
        </Section>
      </ListPage>

      <Dialog
        open={addOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && addBusy) return;
          setAddOpen(nextOpen);
        }}
      >
        <DialogContent
          layout="panel"
          size="lg"
          showCloseButton={!addBusy}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            addFirstInputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            const opener = addOpenerRef.current;
            addOpenerRef.current = null;
            if (opener?.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (addBusy) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>添加组织成员</DialogTitle>
            <DialogDescription>
              {addMode === "create"
                ? "创建本地账号并加入组织；初始密码请通过安全渠道交付，首次登录必须修改。"
                : NO_INVITATION_NOTE}
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(event) => void addMember(event)}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <DialogBody>
              <div className="flex flex-wrap gap-2">
                {(["create", "admit"] as const).map((mode) => (
                  <Button
                    key={mode}
                    type="button"
                    size="sm"
                    variant={addMode === mode ? "default" : "outline"}
                    disabled={addBusy}
                    onClick={() => {
                      setAddMode(mode);
                      setAddError(null);
                    }}
                  >
                    {mode === "create" ? "创建新账号" : "添加已有身份"}
                  </Button>
                ))}
              </div>

              {addError && (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{addError}</AlertDescription>
                </Alert>
              )}

              {addMode === "create" ? (
                <div className="space-y-3">
                  <FormField
                    id="org-add-email"
                    label="邮箱"
                    required
                    disabled={addBusy}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        ref={addFirstInputRef}
                        required
                        type="email"
                        value={addEmail}
                        disabled={addBusy}
                        onChange={(event) => setAddEmail(event.target.value)}
                        placeholder="member@example.com"
                      />
                    )}
                  </FormField>

                  <FormField
                    id="org-add-username"
                    label="用户名"
                    description="可选，3–32 位小写字母、数字或 . _ -；留空则由邮箱前缀自动生成，用于用户名登录。"
                    disabled={addBusy}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        value={addUsername}
                        disabled={addBusy}
                        onChange={(event) => setAddUsername(event.target.value)}
                        placeholder="留空自动生成"
                      />
                    )}
                  </FormField>

                  <FormField
                    id="org-add-display-name"
                    label="姓名"
                    required
                    disabled={addBusy}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        required
                        value={addDisplayName}
                        disabled={addBusy}
                        onChange={(event) =>
                          setAddDisplayName(event.target.value)
                        }
                        placeholder="成员姓名"
                      />
                    )}
                  </FormField>

                  <FormField
                    id="org-add-password"
                    label="初始密码"
                    required
                    description="至少 8 个字符；只在此处输入或生成一次，本版本不发送邮件。"
                    disabled={addBusy}
                  >
                    {(controlProps) => (
                      <div className="space-y-1.5">
                        <div className="flex gap-2">
                          <Input
                            {...controlProps}
                            required
                            type="text"
                            value={addPassword}
                            disabled={addBusy}
                            onChange={(event) =>
                              setAddPassword(event.target.value)
                            }
                            minLength={8}
                            placeholder="至少 8 个字符"
                            className="font-mono"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            disabled={addBusy}
                            className="shrink-0"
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
                          </Button>
                        </div>
                        <PasswordStrengthHint value={addPassword} />
                      </div>
                    )}
                  </FormField>
                </div>
              ) : (
                <FormField
                  id="org-add-user-id"
                  label="身份 ID"
                  required
                  disabled={addBusy}
                >
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      ref={addFirstInputRef}
                      required
                      value={addUserId}
                      disabled={addBusy}
                      onChange={(event) => setAddUserId(event.target.value)}
                      placeholder="必须是已存在的身份（如 user-2）"
                    />
                  )}
                </FormField>
              )}

              <FormField
                id="org-add-role"
                label="组织角色"
                required
                disabled={addBusy}
              >
                {(controlProps) => (
                  <Select
                    value={addRole}
                    onValueChange={(val) => setAddRole(val as PermissionRole)}
                    disabled={addBusy}
                  >
                    <SelectTrigger
                      id={controlProps.id}
                      aria-required={controlProps["aria-required"]}
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MATRIX_ROLES.map((role) => (
                        <SelectItem key={role} value={role}>
                          {organizationRoleLabel(role)}（{role}）
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={addBusy}
                onClick={() => {
                  setAddOpen(false);
                  setAddError(null);
                }}
              >
                取消
              </Button>
              <Button
                type="submit"
                loading={addBusy}
                loadingText="正在保存…"
                disabled={
                  addBusy ||
                  (addMode === "create"
                    ? !addEmail.trim() ||
                      !addDisplayName.trim() ||
                      addPassword.length < 8
                    : !addUserId.trim())
                }
              >
                {addMode === "create" ? "创建并加入" : "添加"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(profileEdit)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && rowBusy) return;
          if (!nextOpen) setProfileEdit(null);
        }}
      >
        <DialogContent
          layout="panel"
          size="md"
          showCloseButton={!rowBusy}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            profileNameInputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            const opener = profileOpenerRef.current;
            profileOpenerRef.current = null;
            if (opener?.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (rowBusy) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>编辑账号资料</DialogTitle>
            <DialogDescription>
              仅当该账号只属于当前组织时，组织管理员才能修改资料。
            </DialogDescription>
          </DialogHeader>

          <form
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            onSubmit={(event) => void saveProfile(event)}
          >
            <DialogBody>
              {profileError && (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{profileError}</AlertDescription>
                </Alert>
              )}

              <FormField
                id="org-profile-edit-name"
                label="姓名"
                required
                disabled={rowBusy}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    ref={profileNameInputRef}
                    required
                    value={profileName}
                    disabled={rowBusy}
                    onChange={(event) => setProfileName(event.target.value)}
                  />
                )}
              </FormField>

              <FormField
                id="org-profile-edit-email"
                label="邮箱"
                disabled={rowBusy}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    type="email"
                    value={profileEmail}
                    disabled={rowBusy}
                    onChange={(event) => setProfileEmail(event.target.value)}
                  />
                )}
              </FormField>

              <FormField
                id="org-profile-edit-username"
                label="用户名"
                description="3–32 位小写字母、数字或 . _ -；用于用户名登录，全局唯一。"
                disabled={rowBusy}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    value={profileUsername}
                    disabled={rowBusy}
                    onChange={(event) => setProfileUsername(event.target.value)}
                  />
                )}
              </FormField>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={rowBusy}
                onClick={() => setProfileEdit(null)}
              >
                取消
              </Button>
              <Button
                type="submit"
                loading={rowBusy}
                loadingText="正在保存…"
                disabled={rowBusy}
              >
                保存
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(resetTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && rowBusy) return;
          if (!nextOpen) {
            setResetTarget(null);
            setTemporaryPassword(null);
          }
        }}
      >
        <DialogContent
          layout="panel"
          size="md"
          showCloseButton={!rowBusy}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            resetInputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            const opener = resetOpenerRef.current;
            resetOpenerRef.current = null;
            if (opener?.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (rowBusy) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {resetTarget
                ? `重置 ${resetTarget.displayName} 的密码`
                : "重置成员密码"}
            </DialogTitle>
            <DialogDescription>
              重置会撤销该账号全部会话并强制下次登录修改密码。留空则由服务器生成临时密码，只显示一次。
            </DialogDescription>
          </DialogHeader>

          <form
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            onSubmit={(event) => void submitReset(event)}
          >
            <DialogBody>
              <FormField
                id="org-reset-temp-password"
                label="临时密码（可选）"
                disabled={rowBusy}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    ref={resetInputRef}
                    type="text"
                    value={resetPassword}
                    disabled={rowBusy}
                    onChange={(event) => setResetPassword(event.target.value)}
                    minLength={resetPassword ? 8 : undefined}
                    className="font-mono"
                    placeholder="留空自动生成"
                  />
                )}
              </FormField>
              <PasswordStrengthHint value={resetPassword} />

              {temporaryPassword && (
                <Alert variant="success" role="status">
                  <ConsoleIcon name="key" size={16} />
                  <AlertTitle>临时密码只显示一次</AlertTitle>
                  <AlertDescription className="w-full space-y-2">
                    <div className="flex w-full items-center gap-2">
                      <code className="flex-1 rounded-md border border-success-border bg-surface px-2.5 py-1.5 font-mono text-xs break-all text-foreground">
                        {temporaryPassword}
                      </code>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void copyTemporaryPassword()}
                      >
                        复制
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              )}

              {resetError && (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{resetError}</AlertDescription>
                </Alert>
              )}
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={rowBusy}
                onClick={() => {
                  setResetTarget(null);
                  setTemporaryPassword(null);
                }}
              >
                关闭
              </Button>
              <Button
                type="submit"
                loading={rowBusy}
                loadingText="正在重置…"
                disabled={rowBusy}
              >
                重置密码
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmAction
        open={Boolean(disableTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !rowBusy) setDisableTarget(null);
        }}
        title={
          disableTarget
            ? `停用成员「${disableTarget.displayName}」？`
            : "停用成员"
        }
        description="现有会话与 API 令牌会立即失效。"
        confirmLabel="确认停用"
        confirmVariant="destructive"
        confirming={rowBusy}
        onConfirm={() => {
          if (!disableTarget) return;
          return toggleStatusDirect(disableTarget, "disabled");
        }}
        onCloseAutoFocus={(event) => {
          const opener = confirmOpenerRef.current;
          confirmOpenerRef.current = null;
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      />

      <ConfirmAction
        open={Boolean(removeTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !rowBusy) setRemoveTarget(null);
        }}
        title={
          removeTarget
            ? `移除组织成员「${removeTarget.displayName}」？`
            : "移除组织成员"
        }
        description="这会同时撤销其在组织内的项目、空间与文档直接授权；团队继承来源仍由团队名册决定。"
        confirmLabel="确认移除"
        confirmVariant="destructive"
        confirming={rowBusy}
        onConfirm={() => void confirmRemoveMember()}
        onCloseAutoFocus={(event) => {
          const opener = confirmOpenerRef.current;
          confirmOpenerRef.current = null;
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      />
    </>
  );
};
