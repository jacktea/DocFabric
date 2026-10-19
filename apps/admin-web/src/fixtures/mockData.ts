/**
 * 开发阶段前台 UI 骨架 Fixture 数据。
 *
 * 边界声明（Boundary Statement）：
 * 1. 本文件纯属离线前端开发与视觉原型验证用，不连接真实后端数据库或业务端点；
 * 2. 真实业务后端端点（Core 15 操作）在 Phase 0 保持 501 Not Implemented；
 * 3. 本 Fixture 不代表权限、审核状态机或站点发布在服务端已经实现。
 */

import type {
  Organization,
  Project,
  OperatorUser,
  ProjectNavItem,
  OrgNavItem,
} from "../types.ts";

export const FIXTURE_USER: OperatorUser = {
  name: "李文华",
  initials: "LW",
  englishName: "WenHua",
  email: "wenhua@zhihuitech.com",
  title: "知识架构主管 · Admin",
  role: "admin",
};

export const FIXTURE_ORGS: Organization[] = [
  {
    id: "org-1",
    name: "智汇科技",
    fullName: "智汇科技有限公司",
    plan: "企业版",
    badge: "主企业",
    projectsCount: 12,
    membersCount: 48,
    isCurrent: true,
  },
  {
    id: "org-2",
    name: "云腾数字实验室",
    fullName: "云腾数字技术实验室",
    plan: "团队版",
    projectsCount: 3,
    membersCount: 14,
    isCurrent: false,
  },
  {
    id: "org-3",
    name: "开源社区技术委员会",
    fullName: "DocFabric 开源治理委员会",
    plan: "社区免费版",
    projectsCount: 1,
    membersCount: 256,
    isCurrent: false,
  },
];

export const FIXTURE_PROJECTS: Project[] = [
  {
    id: "project-airplm",
    orgId: "org-1",
    code: "AP",
    name: "AirPLM",
    version: "v3.0",
    description:
      "面向客户、合作伙伴及内部团队维护统一的产品知识，并发布到帮助中心、Developer Portal 和内部知识库。",
    team: "产品知识团队",
    contentCount: 324,
    sitesCount: 3,
    sites: [
      { id: "site-1", name: "帮助中心", type: "help_center", status: "active" },
      {
        id: "site-2",
        name: "Developer Portal",
        type: "developer_portal",
        status: "active",
      },
      {
        id: "site-3",
        name: "内部知识库",
        type: "internal_kb",
        status: "active",
      },
    ],
    risksCount: 12,
    membersCount: 18,
    lastVisited: "2 小时前访问",
    lastUpdated: "2 小时前更新",
    starred: true,
    status: "active",
  },
  {
    id: "project-gateflow",
    orgId: "org-1",
    code: "GF",
    name: "GateFlow",
    version: "v1.8.2",
    description: "下一代 API 网关与微服务流量调度引擎技术规范与客户文档库。",
    team: "网关架构团队",
    contentCount: 108,
    sitesCount: 2,
    sites: [
      { id: "site-4", name: "开发者社区", type: "community", status: "active" },
      { id: "site-5", name: "控制台文档", type: "console", status: "active" },
    ],
    risksCount: 3,
    membersCount: 8,
    lastVisited: "昨天 16:40 访问",
    lastUpdated: "昨天 16:40 更新",
    starred: false,
    status: "active",
  },
  {
    id: "project-dqa",
    orgId: "org-1",
    code: "DQ",
    name: "DQA",
    version: "v2.4",
    description:
      "设计质量度量与自动化设计资产校验规范体系，面向工业研发与 CAD 质检团队。",
    team: "质量工程组",
    contentCount: 86,
    sitesCount: 1,
    sites: [
      {
        id: "site-6",
        name: "质量工程内部网",
        type: "internal_kb",
        status: "active",
      },
    ],
    risksCount: 0,
    membersCount: 5,
    lastVisited: "3 天前访问",
    lastUpdated: "3 天前更新",
    starred: false,
    status: "active",
  },
  {
    id: "project-alm",
    orgId: "org-1",
    code: "AL",
    name: "ALM",
    version: "v4.0 (规划中)",
    description:
      "研发全生命周期协作与需求追溯知识工程，覆盖敏捷交付与合规审计基线。",
    team: "研发效能部",
    contentCount: 142,
    sitesCount: 1,
    sites: [
      {
        id: "site-7",
        name: "内部研发知识库",
        type: "internal_kb",
        status: "draft",
      },
    ],
    risksCount: 4,
    membersCount: 12,
    lastVisited: "5 天前访问",
    lastUpdated: "5 天前更新",
    starred: false,
    status: "active",
  },
];

export const PROJECT_NAV_ITEMS: ProjectNavItem[] = [
  {
    id: "overview",
    label: "总览",
    icon: "dashboard",
    section: "overview",
    path: "overview",
  },
  {
    id: "documents",
    label: "文档",
    icon: "article",
    count: 324,
    section: "content",
    path: "documents",
  },
  {
    id: "faq",
    label: "FAQ",
    icon: "quiz",
    count: 48,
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
    id: "spaces",
    label: "知识空间",
    icon: "folder_shared",
    section: "knowledge",
    path: "spaces",
  },
  {
    id: "sites",
    label: "发布站点",
    icon: "public",
    count: 5,
    section: "knowledge",
    path: "sites",
  },
  {
    id: "versions",
    label: "版本管理",
    icon: "history_toggle_off",
    section: "knowledge",
    path: "versions",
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
    count: 18,
    section: "management",
    path: "members",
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
    badge: "4",
    section: "workspace",
    path: "projects",
  },
  {
    id: "teams",
    label: "团队",
    icon: "groups",
    badge: "3",
    section: "workspace",
    path: "teams",
  },
  {
    id: "members",
    label: "成员",
    icon: "person",
    badge: "18 席",
    section: "workspace",
    path: "members",
  },
  {
    id: "integrations",
    label: "集成",
    icon: "integration_instructions",
    badge: "OIDC",
    section: "workspace",
    path: "integrations",
  },
  {
    id: "settings",
    label: "组织设置",
    icon: "settings",
    section: "settings",
    path: "settings",
  },
];
