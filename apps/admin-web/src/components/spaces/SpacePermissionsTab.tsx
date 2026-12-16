import {
  RadioGroup,
  RadioGroupItem,
  Card,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ConsoleIcon as Icon,
  Button,
  Input,
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
  Label,
} from "@docfabric/ui";
import React, { useEffect, useMemo, useState } from "react";
import type { SpaceItem, SpaceDirectGrant } from "../../types.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { TableRowActions } from "../patterns/TableRowActions.tsx";
import { buildProjectSectionHash } from "../../utils/projectRoutes.ts";
import { randomId } from "../../utils/randomId.ts";

import type { CorePermissionView } from "../../services/permissionService.ts";
import type { PermissionService } from "../../services/permissionService.ts";
import {
  actionLabel,
  modeLabel,
  roleLabel,
  sourceExplanation,
} from "../../services/permissionService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";

interface SpacePermissionsTabProps {
  space: SpaceItem;
  mode: "inherit" | "restricted";
  grants: SpaceDirectGrant[];
  documentExceptionsCount: number | null;
  onUpdateMode: (mode: "inherit" | "restricted") => Promise<void>;
  onAddGrant: (
    grant: Omit<SpaceDirectGrant, "id" | "grantedAt">,
  ) => Promise<void>;
  onRemoveGrant: (grantId: string) => Promise<void>;
  /** Owning project id for the contract-backed permission panel. */
  projectId?: string;
  /** false: contract exposes only the current principal's effective sources. */
  contractMode?: boolean;
  /** Contract-backed panel injected by the detail view (same credentials). */
  permissionService?: PermissionService;
  /** Preloaded permission view passed from parent to prevent duplicate GET /permissions requests. */
  initialPermissionView?: CorePermissionView | null;
}

export const SpacePermissionsTab: React.FC<SpacePermissionsTabProps> = ({
  space,
  mode,
  grants,
  documentExceptionsCount,
  onUpdateMode,
  onAddGrant,
  onRemoveGrant,
  projectId = "project-airplm",
  contractMode = false,
  permissionService,
  initialPermissionView,
}) => {
  const isArchived = space.lifecycle === "archived";

  // P2-T012: contract-backed effective-permission panel (getPermissions with
  // the current spaceId). Fixture by default — rebuilt from the CURRENT mode
  // so the panel never shows a stale strategy; real Core in contract mode.
  const permConsoleServices = useConsoleServices(!contractMode);
  const permService = useMemo(() => {
    if (permissionService) return permissionService;
    if (contractMode) return permConsoleServices.permission;
    const current = space.permissionMode ?? mode;
    return permConsoleServices.createPermission({
      spaces: [
        {
          id: space.id,
          name: space.name,
          mode: current === "restricted" ? "restricted" : "inherit",
          lifecycle: space.lifecycle === "archived" ? "archived" : "active",
        },
      ],
    });
  }, [
    permissionService,
    contractMode,
    permConsoleServices,
    space.id,
    space.name,
    space.lifecycle,
    space.permissionMode,
    mode,
  ]);
  const [permView, setPermView] = useState<CorePermissionView | null>(
    initialPermissionView ?? null,
  );
  const [permLoading, setPermLoading] = useState(
    initialPermissionView === undefined,
  );
  const [permError, setPermError] = useState<string | null>(null);

  useEffect(() => {
    if (initialPermissionView !== undefined) {
      setPermView(initialPermissionView);
      setPermLoading(initialPermissionView === null);
      setPermError(null);
      if (initialPermissionView !== null) return;
    }
    let active = true;
    setPermLoading(true);
    setPermError(null);
    permService
      .getPermissions(projectId, { spaceId: space.id })
      .then((tagged) => {
        if (!active) return;
        setPermView(tagged.value);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setPermView(null);
        setPermError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setPermLoading(false);
      });
    return () => {
      active = false;
    };
  }, [permService, projectId, space.id, mode, initialPermissionView]);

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
  const modeFocus = useDialogFocus();
  const grantFocus = useDialogFocus();
  const [switchModeModalOpen, setSwitchModeModalOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<"inherit" | "restricted">(
    "inherit",
  );
  const [submittingMode, setSubmittingMode] = useState(false);
  const [switchModeError, setSwitchModeError] = useState<string | null>(null);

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
        targetId: `target-${randomId().slice(0, 8)}`,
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
      setSwitchModeError(null);
      await onUpdateMode(pendingMode);
      setSwitchModeModalOpen(false);
    } catch (err) {
      setSwitchModeError(
        err instanceof Error ? err.message : "切换访问策略失败，请重试",
      );
    } finally {
      setSubmittingMode(false);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* 顶部权限四指标条 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card className="gap-0 p-3.5">
          <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1">
            <Icon name="shield" size={16} className="text-primary" />
            <span>访问策略</span>
          </div>
          <span className="text-sm font-bold text-foreground">
            {mode === "inherit" ? "继承项目权限" : "受限访问 (Restricted)"}
          </span>
        </Card>

        <Card className="gap-0 p-4">
          <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1">
            <Icon name="group" size={16} className="text-muted-foreground" />
            <span>直接授权</span>
          </div>
          <span className="text-sm font-bold text-foreground">
            {contractMode
              ? "未提供（契约不枚举成员/团队）"
              : `${grants.filter((g) => g.targetType === "team").length} 个团队 · ${grants.filter((g) => g.targetType === "user").length} 位成员`}
          </span>
        </Card>

        <Card className="gap-0 p-4">
          <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1">
            <Icon name="tune" size={16} className="text-muted-foreground" />
            <span>文档级例外</span>
          </div>
          <span className="text-sm font-bold text-foreground">
            {documentExceptionsCount === null
              ? "未提供（契约无文档级例外枚举）"
              : `${documentExceptionsCount} 篇文档`}
          </span>
        </Card>

        <Card className="gap-0 p-4">
          <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1">
            <Icon
              name="admin_panel_settings"
              size={16}
              className="text-success-surface-foreground"
            />
            <span>空间负责人</span>
          </div>
          <span className="text-sm font-bold text-foreground truncate block">
            {space.ownerTeam === undefined && space.ownerName === undefined
              ? "未提供"
              : `${space.ownerTeam ?? ""} (${space.ownerName ?? ""})`}
          </span>
        </Card>
      </div>

      {/* 当前主体在此空间的生效权限 */}
      <Card className="gap-0 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-border mb-4">
          <div>
            <h2 className="text-sm font-bold text-foreground flex items-center gap-1.5">
              <Icon name="verified_user" size={16} className="text-primary" />
              当前主体在此空间的生效权限
              <span className="ml-1 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-accent text-primary border border-primary/30">
                正式契约 getPermissions
              </span>
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              服务器合成的当前主体视角（动作 + 来源），角色标签单独不构成授权。
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!permService.demo && (
              <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-success-surface text-success-surface-foreground border border-success-border">
                ● LIVE
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => {
                window.location.hash = buildProjectSectionHash(
                  space.projectId,
                  "members",
                );
              }}
              className="text-primary hover:underline"
            >
              前往「成员与权限」→
            </Button>
          </div>
        </div>

        {permLoading ? (
          <div
            className="animate-pulse space-y-2"
            role="status"
            aria-label="正在加载生效权限"
          >
            <div className="h-4 w-48 bg-muted rounded" />
            <div className="h-10 bg-muted rounded" />
          </div>
        ) : permError ? (
          <div
            className="p-3 bg-destructive-surface border border-destructive-border rounded-lg text-xs text-destructive-surface-foreground"
            role="alert"
          >
            {permError}
          </div>
        ) : permView ? (
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${
                  permView.mode === "inherit"
                    ? "bg-accent text-primary border-primary/30"
                    : "bg-warning-surface text-warning-surface-foreground border-warning-border"
                }`}
              >
                空间模式：{modeLabel(permView.mode)}
              </span>
              {permView.actions.map((action) => (
                <span
                  key={action}
                  className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border bg-surface text-foreground border-border"
                >
                  {actionLabel(action)}
                </span>
              ))}
            </div>
            {permView.sources.length === 0 ? (
              <p className="text-xs text-muted-foreground">无适用来源。</p>
            ) : (
              <ul className="space-y-1.5">
                {permView.sources.map((source) => (
                  <li
                    key={`${source.scope}-${source.scopeId}-${source.role}`}
                    className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                  >
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${
                        source.role === "administrator"
                          ? "bg-success-surface text-success-surface-foreground border-success-border"
                          : source.role === "reviewer"
                            ? "bg-warning-surface text-warning-surface-foreground border-warning-border"
                            : source.role === "editor"
                              ? "bg-info-surface text-info-surface-foreground border-info-border"
                              : "bg-muted text-muted-foreground border-border"
                      }`}
                    >
                      {roleLabel(source.role)}
                    </span>
                    <span>{sourceExplanation(source)}</span>
                    {source.scope === "project" && (
                      <span className="text-[11px] text-muted-foreground">
                        （在 inherit
                        空间自动生效；受限空间仅保留项目管理员治理）
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </Card>

      {/* 空间访问策略配置卡片 */}
      <Card className="gap-0 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-border mb-5">
          <div>
            <h2 className="text-sm font-bold text-foreground">空间访问策略</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              配置空间层级的基础准入机制。当前生效：
              <span className="font-semibold text-foreground ml-1">
                {mode === "inherit" ? "继承项目权限" : "受限访问"}
              </span>
            </p>
          </div>

          {!isArchived && (
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() => {
                setPendingMode(mode === "inherit" ? "restricted" : "inherit");
                setSwitchModeError(null);
                setSwitchModeModalOpen(true);
              }}
              disabled={
                contractMode &&
                Boolean(permView) &&
                !permView?.actions.includes("manage_permissions")
              }
              title={
                contractMode &&
                permView &&
                !permView.actions.includes("manage_permissions")
                  ? "仅项目管理员可切换空间访问策略"
                  : undefined
              }
              className="disabled:cursor-not-allowed"
            >
              切换访问策略...
            </Button>
          )}
        </div>

        {/* 策略对比双栏 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          {/* 继承项目权限卡片 */}
          <div
            className={`p-4 rounded-xl border transition-colors ${
              mode === "inherit"
                ? "bg-accent border-primary/30 ring-1 ring-ring"
                : "bg-muted border-border"
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-foreground flex items-center gap-1.5">
                <Icon name="sync" size={16} className="text-primary" />
                继承项目权限 (推荐)
              </span>
              {mode === "inherit" && (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-success-surface text-success-surface-foreground border border-success-border">
                  当前生效
                </span>
              )}
            </div>
            <p className="text-muted-foreground leading-relaxed text-[11px]">
              项目成员按照其项目角色获得基础访问权限，并可通过下方的空间直接授权获得额外权限。适合与项目协同一体的常规业务空间。
            </p>
            <div className="mt-3 pt-2 border-t border-primary/30 text-[11px] text-primary flex items-center gap-1">
              <Icon
                name="check_circle"
                size={14}
                className="text-primary shrink-0"
              />
              <span>所有项目成员自动继承对应的空间查看/编辑/管理权限</span>
            </div>
          </div>

          {/* 受限访问卡片 */}
          <div
            className={`p-4 rounded-xl border transition-colors ${
              mode === "restricted"
                ? "bg-warning-surface border-warning-border ring-1 ring-ring"
                : "bg-muted border-border"
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-foreground flex items-center gap-1.5">
                <Icon
                  name="lock"
                  size={16}
                  className="text-warning-surface-foreground"
                />
                受限访问 (隔离策略)
              </span>
              {mode === "restricted" && (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-warning-surface text-warning-surface-foreground border border-warning-border">
                  当前生效
                </span>
              )}
            </div>
            <p className="text-muted-foreground leading-relaxed text-[11px]">
              普通项目成员不自动获得访问权限，仅保留必要的项目管理员治理权限，其他访问与协作权限由空间直接授权决定。
            </p>
            <div className="mt-3 pt-2 border-t border-warning-border text-[11px] text-warning-surface-foreground flex items-center gap-1">
              <Icon
                name="shield"
                size={14}
                className="text-warning-surface-foreground shrink-0"
              />
              <span>只有被直接授权的团队/成员或项目管理员才能访问该空间</span>
            </div>
          </div>
        </div>
      </Card>

      {/* 空间直接授权列表 */}
      <Card className="gap-0 py-0 shadow-xs overflow-hidden">
        <div className="px-6 py-4 border-b border-border flex flex-wrap items-center justify-between gap-3 bg-secondary">
          <div>
            <h3 className="text-sm font-bold text-foreground">空间直接授权</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              空间直接授权用于补充继承权限，最终有效权限由所有适用权限来源共同计算。
            </p>
          </div>

          {!isArchived && (
            <Button
              size="sm"
              type="button"
              onClick={() => setAddModalOpen(true)}
              disabled={contractMode}
              title={
                contractMode
                  ? "正式契约没有成员名册与团队授权；请在成员与权限页以显式用户 ID 直接授权"
                  : undefined
              }
              className="disabled:cursor-not-allowed"
            >
              <Icon name="person_add" size={14} />+ 添加成员或团队
            </Button>
          )}
        </div>

        {/* P2-T012 原型/契约差异说明（T004 交付保留为演示数据） */}
        <div className="px-6 py-2.5 bg-warning-surface border-b border-warning-border text-[11px] text-warning-surface-foreground flex items-start gap-2">
          <Icon name="info" size={14} className="shrink-0 mt-0.5" />
          <span>
            <span className="font-semibold">
              {contractMode
                ? "真实 Core 模式（契约差异）："
                : "原型演示数据说明（契约差异）："}
            </span>
            {contractMode
              ? " 正式契约 getPermissions 只返回当前主体的有效权限来源，不枚举成员名册或空间直接授权；因此下方列表为空且不伪造授权记录。访问策略切换仍走 updatePermissions；直接授权的增删请在「成员与权限」页以显式用户 ID 操作。"
              : " 下方列表为 P2-T004 原型演示数据。正式契约（OpenAPI 0.11.0）的直接授权按用户 ID 写入（updatePermissions），无团队类型、无授予者/授予时间元数据、无授权枚举查询；成员名册与团队授权待 Phase 7 开放。可写路径请使用上方「前往成员与权限」页的直接授权管理。"}
          </span>
        </div>

        {/* 筛选与搜索 */}
        <div className="px-6 py-2.5 border-b border-border flex flex-wrap items-center justify-between gap-3 text-xs bg-surface">
          <div className="flex items-center gap-2 flex-1 min-w-[240px]">
            <div className="relative w-56">
              <span className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-muted-foreground">
                <Icon name="search" size={14} />
              </span>
              <Input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索成员或团队..."
                className="w-full pl-8"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground text-[11px]">类型:</span>
              <SelectControl
                aria-label="授权类型筛选"
                size="sm"
                value={typeFilter}
                onChange={setTypeFilter}
                options={[
                  { value: "all", label: "全部" },
                  { value: "team", label: "团队" },
                  { value: "user", label: "成员" },
                ]}
              />
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground text-[11px]">角色:</span>
              <SelectControl
                aria-label="空间角色筛选"
                size="sm"
                value={roleFilter}
                onChange={setRoleFilter}
                options={[
                  { value: "all", label: "全部" },
                  { value: "administrator", label: "空间负责人" },
                  { value: "editor", label: "编辑者" },
                  { value: "reviewer", label: "审核者" },
                  { value: "viewer", label: "查看者" },
                ]}
              />
            </div>
          </div>

          <span className="text-[11px] text-muted-foreground">
            共 {filteredGrants.length} 条直接授权
          </span>
        </div>

        {/* 表格（窄屏保持可访问：横向滚动而非单字竖排） */}
        <div
          className="console-management-table"
          role="region"
          aria-label="空间直接授权表格"
          tabIndex={0}
        >
          <Table className="w-full min-w-[720px] text-left border-collapse">
            <TableHeader>
              <TableRow className="border-b border-border text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                <TableHead className="py-2.5 px-6">成员 / 团队</TableHead>
                <TableHead className="py-2.5 px-4">类型</TableHead>
                <TableHead className="py-2.5 px-4">空间角色</TableHead>
                <TableHead className="py-2.5 px-4">来源</TableHead>
                <TableHead className="py-2.5 px-4">授予者</TableHead>
                <TableHead className="py-2.5 px-4">更新时间</TableHead>
                <TableHead className="py-2.5 px-6 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="divide-y divide-border text-xs">
              {filteredGrants.map((g) => (
                <TableRow
                  key={g.id}
                  className="hover:bg-muted transition-colors"
                >
                  <TableCell className="py-3 px-6">
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-semibold ${
                          g.targetType === "team"
                            ? "bg-accent text-primary"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        <Icon
                          name={g.targetType === "team" ? "groups" : "person"}
                          size={16}
                        />
                      </div>
                      <div>
                        <span className="font-semibold text-foreground block">
                          {g.targetName}
                        </span>
                        {g.email && (
                          <span className="text-[11px] text-muted-foreground font-mono block">
                            {g.email}
                          </span>
                        )}
                      </div>
                    </div>
                  </TableCell>

                  <TableCell className="py-3 px-4 text-muted-foreground">
                    {g.targetType === "team" ? "团队" : "成员"}
                  </TableCell>

                  <TableCell className="py-3 px-4">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${
                        g.role === "administrator"
                          ? "bg-success-surface text-success-surface-foreground border-success-border"
                          : g.role === "editor"
                            ? "bg-info-surface text-info-surface-foreground border-info-border"
                            : g.role === "reviewer"
                              ? "bg-warning-surface text-warning-surface-foreground border-warning-border"
                              : "bg-muted text-muted-foreground border-border"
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
                  </TableCell>

                  <TableCell className="py-3 px-4 text-muted-foreground text-[11px]">
                    {g.source}
                  </TableCell>

                  <TableCell className="py-3 px-4 text-muted-foreground">
                    {g.grantedBy}
                  </TableCell>

                  <TableCell className="py-3 px-4 text-muted-foreground font-mono text-[11px]">
                    {g.grantedAt}
                  </TableCell>

                  <TableCell className="py-3 px-6 text-right">
                    <TableRowActions
                      inlineActions={
                        !isArchived
                          ? [
                              {
                                id: "remove-grant",
                                label: "移除授权",
                                tone: "destructive",
                                onClick: () => onRemoveGrant(g.id),
                              },
                            ]
                          : []
                      }
                    />
                  </TableCell>
                </TableRow>
              ))}
              {filteredGrants.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="py-6 px-6 text-center text-xs text-muted-foreground"
                  >
                    {contractMode
                      ? "正式契约不枚举空间直接授权；当前主体的生效权限见上方契约面板。"
                      : "暂无匹配的直接授权记录"}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        {/* 底部业务语义提示 (ADR-010) */}
        <div className="p-4 bg-muted border-t border-border text-[11px] text-muted-foreground space-y-1">
          <p className="font-semibold text-foreground">
            权限计算与架构不变量：
          </p>
          <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground">
            <li>
              <strong>目录文件夹不形成独立 ACL：</strong>
              空间内文件夹与目录树仅用于组织文档结构，不参与任何角色判断或访问控制。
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
      </Card>

      {/* 切换策略确认弹窗 */}
      {switchModeModalOpen && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !submittingMode) setSwitchModeModalOpen(false);
          }}
        >
          <DialogContent
            {...modeFocus}
            layout="panel"
            size="md"
            showCloseButton={!submittingMode}
            aria-describedby={undefined}
          >
            <DialogHeader>
              <DialogTitle>确认切换空间访问策略？</DialogTitle>
            </DialogHeader>
            <DialogBody>
              {switchModeError && (
                <div
                  role="alert"
                  className="mb-3 rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-xs text-destructive-surface-foreground"
                >
                  {switchModeError}
                </div>
              )}
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 shrink-0 rounded-full bg-warning-surface text-warning-surface-foreground flex items-center justify-center">
                  <Icon name="warning" size={20} />
                </div>
                <p className="text-[13px] text-muted-foreground leading-relaxed">
                  切换为{" "}
                  <span className="font-semibold text-foreground">
                    {pendingMode === "restricted"
                      ? "受限访问 (Restricted)"
                      : "继承项目权限 (Inherit)"}
                  </span>{" "}
                  将改变所有项目成员的基础可见性。受限模式下未获得直接授权的普通项目成员将无法访问该空间内容。
                </p>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button
                variant="outline"
                type="button"
                disabled={submittingMode}
                onClick={() => setSwitchModeModalOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="ghost"
                type="button"
                onClick={handleConfirmSwitchMode}
                disabled={submittingMode}
                className="bg-warning-surface text-warning-surface-foreground hover:bg-warning-surface"
              >
                {submittingMode ? "切换中..." : "确认切换"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* 添加授权弹窗 */}
      {addModalOpen && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !submittingGrant) setAddModalOpen(false);
          }}
        >
          <DialogContent
            {...grantFocus}
            layout="panel"
            size="md"
            showCloseButton={!submittingGrant}
            aria-describedby={undefined}
          >
            <DialogHeader>
              <DialogTitle>添加空间直接授权</DialogTitle>
            </DialogHeader>
            <form
              onSubmit={handleAddSubmit}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <DialogBody>
                <div className="space-y-1.5">
                  <span
                    id="space-grant-type"
                    className="block text-[13px] font-medium text-foreground"
                  >
                    授权目标类型
                  </span>
                  <RadioGroup
                    aria-labelledby="space-grant-type"
                    className="flex flex-wrap gap-4"
                    value={targetType}
                    onValueChange={(value) =>
                      setTargetType(value === "team" ? "team" : "user")
                    }
                    disabled={submittingGrant}
                  >
                    <Label
                      className="flex items-center gap-1.5"
                      htmlFor="space-grant-user-type"
                    >
                      <RadioGroupItem id="space-grant-user-type" value="user" />{" "}
                      成员用户
                    </Label>
                    <Label
                      className="flex items-center gap-1.5"
                      htmlFor="space-grant-team-type"
                    >
                      <RadioGroupItem id="space-grant-team-type" value="team" />{" "}
                      团队
                    </Label>
                  </RadioGroup>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="space-grant-target-name">
                    目标名称{" "}
                    <span className="text-destructive-surface-foreground">
                      *
                    </span>
                  </Label>
                  <Input
                    id="space-grant-target-name"
                    type="text"
                    required
                    value={targetName}
                    onChange={(e) => setTargetName(e.target.value)}
                    placeholder={
                      targetType === "team" ? "例如：研发效能组" : "例如：张华"
                    }
                    className="w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="space-grant-target-email">邮箱 (可选)</Label>
                  <Input
                    id="space-grant-target-email"
                    type="email"
                    value={targetEmail}
                    onChange={(e) => setTargetEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="space-grant-role">空间角色</Label>
                  <SelectControl
                    id="space-grant-role"
                    aria-label="空间角色"
                    value={targetRole}
                    onChange={(next) =>
                      setTargetRole(
                        next as
                          "administrator" | "editor" | "reviewer" | "viewer",
                      )
                    }
                    className="w-full"
                    options={[
                      { value: "editor", label: "编辑者 (可创建并修改文档)" },
                      { value: "reviewer", label: "审核者 (可审阅批准修订)" },
                      { value: "viewer", label: "查看者 (仅只读浏览)" },
                      {
                        value: "administrator",
                        label: "空间负责人 (完整空间内容管理)",
                      },
                    ]}
                  />
                </div>
              </DialogBody>

              <DialogFooter>
                <Button
                  variant="outline"
                  type="button"
                  disabled={submittingGrant}
                  onClick={() => setAddModalOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  disabled={submittingGrant || !targetName.trim()}
                >
                  {submittingGrant ? "添加中..." : "确认授权"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
};
