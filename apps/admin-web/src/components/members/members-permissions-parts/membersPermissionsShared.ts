import type { StatusTone } from "../../patterns/index.ts";
import type {
  PermissionMode,
  PermissionRole,
} from "../../../services/permissionService.ts";

export const EMPTY_SELECT_SENTINEL = "__EMPTY_SELECT_VALUE__";

export const ROLE_TONE: Record<PermissionRole, StatusTone> = {
  administrator: "success",
  reviewer: "warning",
  editor: "info",
  viewer: "neutral",
};

export type ScopeLevel = "space" | "document";

export interface ScopeQuery {
  spaceId?: string;
  documentId?: string;
}

export interface TeamGrantSummary {
  teamId: string;
  teamName: string;
  role: PermissionRole;
  memberCount: number;
}

export interface EditRoleTarget {
  kind: "user" | "team";
  id: string;
  name: string;
  currentDirectRole: PermissionRole | null;
  effectiveRole: PermissionRole;
  teamSummary: string[];
}

export interface RemoveConfirmTarget {
  kind: "user" | "team";
  id: string;
  name: string;
  teamSummary: string[];
}

export const SCOPE_MODE_OPTIONS: Record<
  ScopeLevel,
  readonly {
    value: PermissionMode;
    label: string;
    badge: string;
    description: string;
  }[]
> = {
  space: [
    {
      value: "inherit",
      label: "继承项目权限",
      badge: "默认",
      description:
        "所有项目成员按其在项目中的角色自动获得访问权限，也可在下方为个别成员补充更高级别角色。",
    },
    {
      value: "restricted",
      label: "受限访问",
      badge: "仅授权成员",
      description:
        "普通项目成员无法自动进入该空间；仅项目管理员与下方明确授权的成员/团队可访问。",
    },
  ],
  document: [
    {
      value: "inherit",
      label: "继承上级权限",
      badge: "默认",
      description: "按照所属知识空间与项目的权限规则自动计算成员可执行操作。",
    },
    {
      value: "custom",
      label: "自定义权限",
      badge: "切断上级继承",
      description:
        "切断普通成员的项目与空间继承权限；仅项目管理员与下方明确授权的成员可访问本文档。",
    },
  ],
};

export function scopeModeBadgeText(
  scope: "space" | "document",
  mode: PermissionMode,
): { label: string; tone: StatusTone } {
  if (scope === "space") {
    return mode === "restricted"
      ? { label: "受限访问（仅授权成员可见）", tone: "warning" }
      : { label: "继承项目权限", tone: "accent" };
  }
  return mode === "custom"
    ? { label: "自定义权限（仅文档直接授权可见）", tone: "warning" }
    : { label: "继承上级权限", tone: "accent" };
}
