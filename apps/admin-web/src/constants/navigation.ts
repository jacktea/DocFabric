import type { OrgNavItem, ProjectNavItem } from "../types.ts";

/**
 * P8-T021: navigation metadata is product structure, not fixture data. Keeping
 * it in a tiny static module lets the shell render without pulling any demo
 * fixture arrays into the production graph.
 */
export const PROJECT_NAV_ITEMS: ProjectNavItem[] = [
  {
    id: "overview",
    label: "总览",
    icon: "dashboard",
    section: "overview",
    path: "overview",
  },
  {
    id: "spaces",
    label: "知识空间",
    icon: "folder_shared",
    section: "knowledge",
    path: "spaces",
  },
  {
    id: "faq",
    label: "FAQ",
    icon: "quiz",
    section: "content",
    path: "faq",
  },
  {
    id: "api",
    label: "API 文档",
    icon: "api",
    section: "content",
    path: "api",
  },
  {
    id: "snippets",
    label: "复用内容",
    icon: "token",
    section: "content",
    path: "snippets",
  },
  {
    id: "assets",
    label: "素材库",
    icon: "perm_media",
    section: "content",
    path: "assets",
  },
  {
    id: "templates",
    label: "模板库",
    icon: "auto_stories",
    section: "content",
    path: "templates",
  },
  {
    id: "sites",
    label: "发布站点",
    icon: "public",
    section: "knowledge",
    path: "sites",
  },
  {
    id: "search",
    label: "搜索",
    icon: "manage_search",
    section: "operations",
    path: "search",
  },
  {
    id: "analytics",
    label: "访问分析",
    icon: "insights",
    section: "operations",
    path: "analytics",
  },
  {
    id: "members",
    label: "成员与权限",
    icon: "shield_person",
    section: "management",
    path: "members",
  },
  {
    id: "notifications",
    label: "通知",
    icon: "notifications",
    section: "management",
    path: "notifications",
  },
  {
    id: "audit-logs",
    label: "审计日志",
    icon: "history",
    section: "management",
    path: "audit-logs",
  },
  {
    id: "settings",
    label: "项目设置",
    icon: "tune",
    section: "management",
    path: "settings",
  },
];

export const ORG_NAV_ITEMS: OrgNavItem[] = [
  {
    id: "projects",
    label: "项目",
    icon: "folder_open",
    section: "workspace",
    path: "projects",
  },
  {
    id: "teams",
    label: "团队",
    icon: "groups",
    section: "workspace",
    path: "teams",
  },
  {
    id: "members",
    label: "成员",
    icon: "person",
    section: "workspace",
    path: "members",
  },
  {
    id: "integrations",
    label: "集成",
    icon: "integration_instructions",
    section: "workspace",
    path: "integrations",
  },
  {
    id: "tokens",
    label: "API 令牌",
    icon: "lock",
    section: "workspace",
    path: "tokens",
  },
  {
    id: "runtimes",
    label: "站点渲染器",
    icon: "hub",
    section: "settings",
    path: "runtimes",
  },
  {
    id: "notifications",
    label: "通知与 Webhooks",
    icon: "notifications",
    section: "settings",
    path: "notifications",
  },
  {
    id: "audit-logs",
    label: "审计日志",
    icon: "history",
    section: "settings",
    path: "audit-logs",
  },
  {
    id: "outbox-dlq",
    label: "后台队列",
    icon: "hourglass",
    section: "settings",
    path: "outbox-dlq",
  },
  {
    id: "settings",
    label: "组织设置",
    icon: "settings",
    section: "settings",
    path: "settings",
  },
];
