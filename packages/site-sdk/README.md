# `@docfabric/site-sdk`（v1.2 占位，未实现）

Status: **Planned placeholder（无 package.json、无源码、不参与 workspace 构建）**。本目录只固定 v1.2「Context Help SDK」的边界，防止提前实现或误把它当成已交付能力。

## 1. 定位

兑现 [ROADMAP v1.2 Context Help SDK](../../docs/plans/ROADMAP.md) 与 [总体计划](../../PLAN.md)：

- 轻量嵌入式帮助挂件 `<docfabric-help-widget>` / JS SDK；
- 宿主业务系统按路由规则推荐关联文档；
- 挂件内嵌入站点检索与 RAG 问答抽屉，复用现有 Web Component / Shadow DOM 隔离经验。

## 2. 边界（当前明确不做）

- 不猜测、不预生成 SDK API、消息协议、事件名或构建产物；
- 不复制 `apps/site-renderer` 的页面/主题实现，也不依赖 `admin-web` 的 React 组件；
- 不把 `@docfabric/kdoc-renderer` 的读者渲染运行时打包进宿主页面（是否需要独立轻量运行时，v1.2 立项时另行 ADR）；
- 不修改 Publication / OpenAPI / 检索契约；任何 SDK 能力必须消费已冻结的 Active Publication 与受限站实时鉴权口径。

## 3. 进入实现的前置

1. `ROADMAP` v1.2 批次在 `registry.json` 登记 Issue 并获得执行授权；
2. 确定挂件分发形态（独立 `package.json`、版本策略、CDN/自托管）与宿主隔离边界（是否有 ADR）；
3. 正式 Publication / OpenAPI / MCP 契约中已有可复用入口；不允许以 SDK 为由新增未评审的读者接口。

实现落地时才创建 `package.json`、`src/`、`tests/` 与 `lint`/`test`/`build` 脚本；在此之前根 `pnpm` workspace 不会把它当作可构建包。
