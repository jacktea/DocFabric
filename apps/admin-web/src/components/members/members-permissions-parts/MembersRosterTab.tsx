import type { Dispatch, SetStateAction } from "react";
import { Button, ConsoleIcon } from "@docfabric/ui";
import {
  DataTable,
  Section,
  StatusBadge,
  type DataTableColumn,
} from "../../patterns/index.ts";
import type { CoreProjectMember } from "../../../services/teamService.ts";
import { viewErrorFrom } from "../../common/listStates.ts";
import { roleLabel } from "../../../services/permissionService.ts";
import type { PermissionRole } from "../../../services/permissionService.ts";
import {
  ROLE_TONE,
  type EditRoleTarget,
  type RemoveConfirmTarget,
  type TeamGrantSummary,
} from "./membersPermissionsShared.ts";

export interface MembersRosterTabProps {
  roster: CoreProjectMember[];
  filteredRoster: CoreProjectMember[];
  memberColumns: readonly DataTableColumn<CoreProjectMember>[];
  activeTeamGrants: TeamGrantSummary[];
  rosterLoading: boolean;
  rosterError: string | null;
  canManageProject: boolean;
  hasActiveMemberFilters: boolean;
  reloadRoster: () => Promise<void> | void;
  setSearch: Dispatch<SetStateAction<string>>;
  setRoleFilter: Dispatch<SetStateAction<"all" | PermissionRole>>;
  setAddOpen: Dispatch<SetStateAction<boolean>>;
  setGrantTarget: Dispatch<SetStateAction<"user" | "team">>;
  setEditTarget: Dispatch<SetStateAction<EditRoleTarget | null>>;
  setEditRoleValue: Dispatch<SetStateAction<PermissionRole>>;
  setEditError: Dispatch<SetStateAction<string | null>>;
  setEditErrorCode: Dispatch<SetStateAction<string | null>>;
  setRemoveTarget: Dispatch<SetStateAction<RemoveConfirmTarget | null>>;
}

export function MembersRosterTab(props: MembersRosterTabProps) {
  const {
    roster,
    filteredRoster,
    memberColumns,
    activeTeamGrants,
    rosterLoading,
    rosterError,
    canManageProject,
    hasActiveMemberFilters,
    reloadRoster,
    setSearch,
    setRoleFilter,
    setAddOpen,
    setGrantTarget,
    setEditTarget,
    setEditRoleValue,
    setEditError,
    setEditErrorCode,
    setRemoveTarget,
  } = props;
  return (
    <>
      <div className="space-y-3.5">
        <Section
          title={
            <span className="inline-flex items-center gap-1.5">
              <ConsoleIcon name="group" size={16} className="text-primary" />
              项目成员
            </span>
          }
          description="成员最终角色取个人直接授权与所属团队授权中的最高级别；移除个人直接授权不会取消团队继承。"
          variant="flush"
        >
          <DataTable
            ariaLabel="项目成员列表"
            columns={memberColumns}
            rows={filteredRoster}
            getRowKey={(member) => member.userId}
            loading={rosterLoading && roster.length === 0}
            loadingLabel="正在加载项目成员…"
            error={rosterError ? viewErrorFrom(rosterError) : null}
            onRetry={() => void reloadRoster()}
            filtered={hasActiveMemberFilters && roster.length > 0}
            emptyTitle="暂无项目成员"
            emptyDescription="点击右上角「添加成员 / 团队」即可将组织成员或团队加入本项目。"
            emptyAction={
              canManageProject
                ? {
                    label: "添加成员 / 团队",
                    onClick: () => {
                      setGrantTarget("user");
                      setAddOpen(true);
                    },
                  }
                : undefined
            }
            noResultsTitle="没有匹配的成员"
            noResultsDescription="请尝试调整搜索关键字或角色筛选条件。"
            onResetFilters={() => {
              setSearch("");
              setRoleFilter("all");
            }}
          />
        </Section>

        {activeTeamGrants.length > 0 && (
          <Section
            title={
              <span className="inline-flex items-center gap-1.5">
                <ConsoleIcon
                  name="verified_user"
                  size={16}
                  className="text-primary"
                />
                已授权团队（{activeTeamGrants.length}）
              </span>
            }
            description="团队成员在组织内调整后，项目访问权限将自动同步生效。"
            variant="flush"
          >
            <ul className="divide-y divide-border">
              {activeTeamGrants.map((teamGrant) => (
                <li
                  key={teamGrant.teamId}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {teamGrant.teamName}
                      </span>
                      <StatusBadge tone={ROLE_TONE[teamGrant.role]}>
                        {roleLabel(teamGrant.role)}
                      </StatusBadge>
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      当前为 {teamGrant.memberCount} 位成员提供此角色权限
                    </p>
                  </div>
                  {canManageProject && (
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          setEditTarget({
                            kind: "team",
                            id: teamGrant.teamId,
                            name: teamGrant.teamName,
                            currentDirectRole: teamGrant.role,
                            effectiveRole: teamGrant.role,
                            teamSummary: [],
                          });
                          setEditRoleValue(teamGrant.role);
                          setEditError(null);
                          setEditErrorCode(null);
                        }}
                      >
                        修改角色
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-destructive hover:text-destructive"
                        onClick={() =>
                          setRemoveTarget({
                            kind: "team",
                            id: teamGrant.teamId,
                            name: teamGrant.teamName,
                            teamSummary: [],
                          })
                        }
                      >
                        移除团队
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Section>
        )}
      </div>
    </>
  );
}
