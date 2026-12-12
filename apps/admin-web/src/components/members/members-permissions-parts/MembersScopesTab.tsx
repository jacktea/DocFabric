import type { Dispatch, SetStateAction } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Combobox,
  ConsoleIcon,
  Label,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  type ComboboxOption,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import {
  AsyncState,
  CopyableId,
  FormField,
  Section,
  StatusBadge,
} from "../../patterns/index.ts";
import type { ViewError } from "../../common/listStates.ts";
import {
  MATRIX_ROLES,
  roleLabel,
  type CorePermissionView,
  type PermissionMode,
  type PermissionRole,
} from "../../../services/permissionService.ts";
import {
  EMPTY_SELECT_SENTINEL,
  SCOPE_MODE_OPTIONS,
  scopeModeBadgeText,
  type ScopeLevel,
  type ScopeQuery,
} from "./membersPermissionsShared.ts";

export interface MembersScopesTabProps {
  scopeLevel: ScopeLevel;
  setScopeLevel: Dispatch<SetStateAction<ScopeLevel>>;
  spaceId: string;
  setSpaceId: Dispatch<SetStateAction<string>>;
  documentId: string;
  setDocumentId: Dispatch<SetStateAction<string>>;
  scopeView: CorePermissionView | null;
  scopeLoading: boolean;
  scopeError: ViewError | null;
  catalogLoading: boolean;
  catalogError: string | null;
  availableDocuments: {
    id: string;
    title: string;
    spaceId: string;
    spaceName: string;
  }[];
  spaceComboboxOptions: ComboboxOption[];
  documentComboboxOptions: ComboboxOption[];
  currentScopeTargetName: string;
  canManageScope: boolean;
  selectedScopeQuery: ScopeQuery | null;
  loadScopePermissions: () => Promise<void> | void;
  pendingScopeMode: PermissionMode;
  setPendingScopeMode: Dispatch<SetStateAction<PermissionMode>>;
  scopeModeBusy: boolean;
  scopeModeError: string | null;
  setScopeModeError: Dispatch<SetStateAction<string | null>>;
  submitScopeMode: () => Promise<void> | void;
  scopeGrantTarget: "user" | "team";
  setScopeGrantTarget: Dispatch<SetStateAction<"user" | "team">>;
  scopeGrantUser: string;
  setScopeGrantUser: Dispatch<SetStateAction<string>>;
  scopeGrantTeam: string;
  setScopeGrantTeam: Dispatch<SetStateAction<string>>;
  scopeGrantRole: "remove" | PermissionRole;
  setScopeGrantRole: Dispatch<SetStateAction<"remove" | PermissionRole>>;
  userOptions: { userId: string; displayName: string; label: string }[];
  teamLabels: Map<string, string>;
  teams: { teamId: string; name: string }[];
  scopeBusy: boolean;
  scopeFormError: string | null;
  scopeFormErrorCode: string | null;
  submitScopeGrant: (event: React.FormEvent) => Promise<void> | void;
  openExplainDrawer: (
    userId: string,
    displayName: string,
    query: ScopeQuery,
    scopeTitle: string,
  ) => Promise<void>;
}

export function MembersScopesTab(props: MembersScopesTabProps) {
  const {
    scopeLevel,
    setScopeLevel,
    spaceId,
    setSpaceId,
    documentId,
    setDocumentId,
    scopeView,
    scopeLoading,
    scopeError,
    catalogLoading,
    catalogError,
    availableDocuments,
    spaceComboboxOptions,
    documentComboboxOptions,
    currentScopeTargetName,
    canManageScope,
    selectedScopeQuery,
    loadScopePermissions,
    pendingScopeMode,
    setPendingScopeMode,
    scopeModeBusy,
    scopeModeError,
    setScopeModeError,
    submitScopeMode,
    scopeGrantTarget,
    setScopeGrantTarget,
    scopeGrantUser,
    setScopeGrantUser,
    scopeGrantTeam,
    setScopeGrantTeam,
    scopeGrantRole,
    setScopeGrantRole,
    userOptions,
    teamLabels,
    teams,
    scopeBusy,
    scopeFormError,
    scopeFormErrorCode,
    submitScopeGrant,
    openExplainDrawer,
  } = props;
  return (
    <>
      <div className="space-y-3.5">
        <Section
          title="空间与文档权限覆盖"
          description="默认情况下，知识空间和文档自动继承项目角色。如需将某个空间设为受限，或为单篇文档配置例外权限，请先选择目标。"
        >
          <div className="space-y-4">
            <RadioGroup
              value={scopeLevel}
              onValueChange={(val) => setScopeLevel(val as ScopeLevel)}
              aria-label="选择权限配置范围"
              className="flex flex-wrap items-center gap-4"
            >
              <div className="flex items-center gap-2">
                <RadioGroupItem value="space" id="scope-level-space" />
                <Label
                  htmlFor="scope-level-space"
                  className="cursor-pointer text-sm font-medium"
                >
                  知识空间权限
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="document" id="scope-level-document" />
                <Label
                  htmlFor="scope-level-document"
                  className="cursor-pointer text-sm font-medium"
                >
                  单篇文档权限
                </Label>
              </div>
            </RadioGroup>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <FormField
                id="perm-space-id"
                label="知识空间"
                description={
                  scopeLevel === "document"
                    ? "可选：先选知识空间以缩小文档列表范围。"
                    : "选择要设置访问模式或例外授权的知识空间。"
                }
              >
                {(controlProps) => (
                  <Combobox
                    id={controlProps.id}
                    aria-describedby={controlProps["aria-describedby"]}
                    options={spaceComboboxOptions}
                    value={spaceId}
                    onValueChange={(nextSpaceId) => {
                      setSpaceId(nextSpaceId);
                      if (
                        scopeLevel === "document" &&
                        nextSpaceId &&
                        documentId
                      ) {
                        const selectedDoc = availableDocuments.find(
                          (doc) => doc.id === documentId,
                        );
                        if (
                          selectedDoc &&
                          selectedDoc.spaceId !== nextSpaceId
                        ) {
                          setDocumentId("");
                        }
                      }
                    }}
                    allowClear
                    clearLabel="清除已选知识空间"
                    placeholder="请选择知识空间…"
                    searchPlaceholder="搜索知识空间…"
                    emptyText={
                      catalogLoading ? "正在加载知识空间…" : "暂无可用知识空间"
                    }
                    loading={catalogLoading}
                  />
                )}
              </FormField>

              {scopeLevel === "document" && (
                <FormField
                  id="perm-document-id"
                  label="目标文档"
                  description="选择需要单独控制访问模式或例外成员权限的文档。"
                >
                  {(controlProps) => (
                    <Combobox
                      id={controlProps.id}
                      aria-describedby={controlProps["aria-describedby"]}
                      options={documentComboboxOptions}
                      value={documentId}
                      onValueChange={(nextDocId) => setDocumentId(nextDocId)}
                      allowClear
                      clearLabel="清除已选文档"
                      placeholder="请搜索并选择目标文档…"
                      searchPlaceholder="按文档标题搜索…"
                      emptyText={
                        catalogLoading
                          ? "正在加载文档目录…"
                          : catalogError
                            ? "文档目录暂不可用，请稍后重试"
                            : "没有可选文档"
                      }
                      loading={catalogLoading}
                    />
                  )}
                </FormField>
              )}
            </div>
          </div>
        </Section>

        {!selectedScopeQuery ? (
          <AsyncState
            state="empty"
            variant="compact"
            icon="shield"
            title={
              scopeLevel === "space"
                ? "请先选择一个知识空间"
                : "请先选择一篇目标文档"
            }
            description="选中目标后，即可调整其访问模式、单独授权成员，或排查具体成员在此范围的生效权限。"
          />
        ) : scopeLoading && !scopeView ? (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在读取目标范围权限配置…"
          />
        ) : scopeError && !scopeView ? (
          <AsyncState
            state="error"
            variant="compact"
            error={scopeError}
            title="无法读取该目标的权限配置"
            primaryAction={{
              label: "重试加载",
              onClick: () => void loadScopePermissions(),
            }}
          />
        ) : scopeView ? (
          <div className="space-y-3.5">
            {/* 目标抬头 */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3 sm:px-5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ConsoleIcon
                  name={scopeLevel === "space" ? "folder" : "article"}
                  size={16}
                  className="shrink-0 text-primary"
                />
                <span className="font-semibold text-foreground">
                  {currentScopeTargetName}
                </span>
                <CopyableId
                  value={
                    scopeLevel === "document"
                      ? (scopeView.documentId ?? documentId)
                      : (scopeView.spaceId ?? spaceId)
                  }
                  label={scopeLevel === "document" ? "文档 ID" : "空间 ID"}
                  truncate={{ head: 8, tail: 4 }}
                />
              </div>
              <StatusBadge
                tone={scopeModeBadgeText(scopeLevel, scopeView.mode).tone}
              >
                {scopeModeBadgeText(scopeLevel, scopeView.mode).label}
              </StatusBadge>
            </div>

            {/* 区块 1：整体访问模式（作用于整个空间或整篇文档，与个人授权无关） */}
            <Section
              title={
                scopeLevel === "space"
                  ? `空间访问模式（作用于整个空间「${currentScopeTargetName}」）`
                  : `文档访问模式（作用于整篇文档「${currentScopeTargetName}」）`
              }
              description={
                scopeLevel === "space"
                  ? "此设置决定整个空间对普通项目成员的基础可见性，不针对单个成员。"
                  : "此设置决定整篇文档是否继承上级权限，不针对单个成员。"
              }
            >
              {scopeModeError && (
                <Alert variant="destructive" className="mb-4">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{scopeModeError}</AlertDescription>
                </Alert>
              )}

              <RadioGroup
                value={pendingScopeMode}
                onValueChange={(val) => {
                  if (canManageScope && !scopeModeBusy) {
                    setPendingScopeMode(val as PermissionMode);
                    setScopeModeError(null);
                  }
                }}
                aria-label="选择访问模式"
                className="grid gap-3 sm:grid-cols-2"
              >
                {SCOPE_MODE_OPTIONS[scopeLevel].map((option) => {
                  const selected = pendingScopeMode === option.value;
                  const savedActive = scopeView.mode === option.value;
                  const inputId = `scope-mode-card-${scopeLevel}-${option.value}`;
                  return (
                    <Label
                      key={option.value}
                      htmlFor={inputId}
                      className={cn(
                        "flex flex-col items-stretch gap-0 rounded-xl border p-4 font-normal transition-colors",
                        canManageScope && !scopeModeBusy
                          ? "cursor-pointer hover:border-primary/40"
                          : "cursor-not-allowed opacity-75",
                        selected
                          ? "border-primary/50 bg-accent/40 ring-1 ring-primary/30"
                          : "border-border bg-surface",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <RadioGroupItem
                            id={inputId}
                            value={option.value}
                            disabled={!canManageScope || scopeModeBusy}
                          />
                          <span className="text-sm font-semibold text-foreground">
                            {option.label}
                          </span>
                          <StatusBadge
                            tone={
                              option.value === "inherit" ? "neutral" : "warning"
                            }
                            variant="outline"
                            className="px-2 py-0 text-[11px]"
                          >
                            {option.badge}
                          </StatusBadge>
                        </div>
                        {savedActive && (
                          <StatusBadge tone="accent">当前生效</StatusBadge>
                        )}
                      </div>
                      <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
                        {option.description}
                      </p>
                    </Label>
                  );
                })}
              </RadioGroup>

              {!canManageScope ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  仅项目管理员可修改此
                  {scopeLevel === "space" ? "空间" : "文档"}的访问模式。
                </p>
              ) : pendingScopeMode !== scopeView.mode ? (
                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  <Button
                    type="button"
                    size="sm"
                    loading={scopeModeBusy}
                    loadingText="保存中…"
                    disabled={scopeModeBusy}
                    onClick={() => void submitScopeMode()}
                  >
                    <ConsoleIcon name="check" size={14} />
                    保存访问模式
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={scopeModeBusy}
                    onClick={() => {
                      setPendingScopeMode(scopeView.mode);
                      setScopeModeError(null);
                    }}
                  >
                    取消
                  </Button>
                </div>
              ) : null}
            </Section>

            {/* 区块 2：成员与团队例外授权（仅作用于下方选中的单个成员或团队） */}
            <Section
              title="成员与团队例外授权"
              description={
                scopeLevel === "space"
                  ? `仅作用于下方选中的单个成员或团队，调整其在空间「${currentScopeTargetName}」内的例外角色；不影响上方空间访问模式。`
                  : `仅作用于下方选中的单个成员，调整其在文档「${currentScopeTargetName}」内的例外角色；不影响上方文档访问模式。`
              }
            >
              {!canManageScope ? (
                <Alert role="status">
                  <ConsoleIcon name="lock" size={16} />
                  <AlertDescription>
                    你在此{scopeLevel === "space" ? "空间" : "文档"}
                    仅具备只读权限，无法修改例外授权。
                  </AlertDescription>
                </Alert>
              ) : (
                <form onSubmit={submitScopeGrant} className="space-y-4">
                  {scopeFormError && (
                    <Alert
                      variant={
                        scopeFormErrorCode === "LAST_ADMINISTRATOR"
                          ? "warning"
                          : "destructive"
                      }
                    >
                      <ConsoleIcon
                        name={
                          scopeFormErrorCode === "LAST_ADMINISTRATOR"
                            ? "shield"
                            : "error"
                        }
                        size={16}
                      />
                      <AlertTitle>
                        {scopeFormErrorCode === "ARCHIVED"
                          ? "目标已归档，无法修改"
                          : scopeFormErrorCode === "FORBIDDEN"
                            ? "无权限执行此更改"
                            : "保存失败"}
                      </AlertTitle>
                      <AlertDescription>{scopeFormError}</AlertDescription>
                    </Alert>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                    <div className="space-y-1.5">
                      <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
                        <Label
                          htmlFor={
                            scopeGrantTarget === "team"
                              ? "scope-grant-team"
                              : "scope-grant-user"
                          }
                          className="text-[13px] font-medium"
                        >
                          授权对象{" "}
                          <span aria-hidden="true" className="text-destructive">
                            *
                          </span>
                        </Label>
                        <RadioGroup
                          value={scopeGrantTarget}
                          onValueChange={(value) =>
                            setScopeGrantTarget(value as "user" | "team")
                          }
                          aria-label="范围授权对象类型"
                          className="flex items-center gap-3"
                        >
                          <div className="flex items-center gap-1.5">
                            <RadioGroupItem
                              value="user"
                              id="scope-target-user"
                            />
                            <Label
                              htmlFor="scope-target-user"
                              className="cursor-pointer text-xs font-normal"
                            >
                              成员
                            </Label>
                          </div>
                          <div
                            className={cn(
                              "flex items-center gap-1.5",
                              scopeLevel === "document" && "opacity-50",
                            )}
                            title={
                              scopeLevel === "document"
                                ? "文档级权限仅支持授予个人成员"
                                : "为整个团队授予此空间权限"
                            }
                          >
                            <RadioGroupItem
                              value="team"
                              id="scope-target-team"
                              disabled={scopeLevel === "document"}
                            />
                            <Label
                              htmlFor="scope-target-team"
                              className={cn(
                                "text-xs font-normal",
                                scopeLevel === "document"
                                  ? "cursor-not-allowed"
                                  : "cursor-pointer",
                              )}
                            >
                              团队
                            </Label>
                          </div>
                        </RadioGroup>
                      </div>

                      {scopeGrantTarget === "team" ? (
                        <Select
                          value={scopeGrantTeam || EMPTY_SELECT_SENTINEL}
                          onValueChange={(val) =>
                            setScopeGrantTeam(
                              val === EMPTY_SELECT_SENTINEL ? "" : val,
                            )
                          }
                          disabled={scopeBusy}
                        >
                          <SelectTrigger
                            id="scope-grant-team"
                            className="w-full"
                          >
                            <SelectValue placeholder="选择组织团队…" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={EMPTY_SELECT_SENTINEL}>
                              选择组织团队…
                            </SelectItem>
                            {teams.map((team) => (
                              <SelectItem key={team.teamId} value={team.teamId}>
                                {teamLabels.get(team.teamId) ?? team.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Select
                          value={scopeGrantUser || EMPTY_SELECT_SENTINEL}
                          onValueChange={(val) =>
                            setScopeGrantUser(
                              val === EMPTY_SELECT_SENTINEL ? "" : val,
                            )
                          }
                          disabled={scopeBusy}
                        >
                          <SelectTrigger
                            id="scope-grant-user"
                            className="w-full"
                          >
                            <SelectValue placeholder="选择项目成员…" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={EMPTY_SELECT_SENTINEL}>
                              选择项目成员…
                            </SelectItem>
                            {userOptions.map((member) => (
                              <SelectItem
                                key={member.userId}
                                value={member.userId}
                              >
                                {member.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      <p className="text-xs text-muted-foreground">
                        {scopeLevel === "document"
                          ? "文档级例外授权仅支持授予已有项目成员。"
                          : "空间例外授权可授予已有项目成员或组织团队。"}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex min-h-6 items-center">
                        <Label
                          htmlFor="scope-grant-role"
                          className="text-[13px] font-medium"
                        >
                          在此{scopeLevel === "space" ? "空间" : "文档"}的角色
                        </Label>
                      </div>
                      <Select
                        value={scopeGrantRole}
                        onValueChange={(val) =>
                          setScopeGrantRole(val as "remove" | PermissionRole)
                        }
                        disabled={scopeBusy}
                      >
                        <SelectTrigger id="scope-grant-role" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="remove">
                            移除此{scopeLevel === "space" ? "空间" : "文档"}
                            的单独授权
                          </SelectItem>
                          {MATRIX_ROLES.map((role) => (
                            <SelectItem key={role} value={role}>
                              {roleLabel(role)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">
                        移除仅取消该{scopeLevel === "space" ? "空间" : "文档"}
                        的单独授权，不影响上级继承或团队角色。
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <Button
                      type="submit"
                      loading={scopeBusy}
                      loadingText="保存中…"
                      disabled={
                        scopeBusy ||
                        (scopeGrantTarget === "team"
                          ? !scopeGrantTeam.trim()
                          : !scopeGrantUser.trim())
                      }
                    >
                      <ConsoleIcon name="check" size={14} />
                      保存成员授权
                    </Button>
                    {scopeGrantTarget === "user" && scopeGrantUser.trim() && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={scopeBusy}
                        onClick={() => {
                          const uid = scopeGrantUser.trim();
                          const targetName =
                            userOptions.find((u) => u.userId === uid)
                              ?.displayName ?? uid;
                          if (!selectedScopeQuery) return;
                          void openExplainDrawer(
                            uid,
                            targetName,
                            selectedScopeQuery,
                            `${scopeLevel === "space" ? "空间" : "文档"}：${currentScopeTargetName}`,
                          );
                        }}
                      >
                        <ConsoleIcon name="search" size={14} />
                        查看该成员当前权限
                      </Button>
                    )}
                  </div>
                </form>
              )}
            </Section>
          </div>
        ) : null}
      </div>
    </>
  );
}
