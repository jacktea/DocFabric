# 交接 — 下一任务 P8-T021（路由懒加载拆包、Fixture 动态剥离、18/18 DataTable memo 与树/表虚拟滚动）

- 交接生成时间：2026-12-12
- 交接来源：[P8-T018](../phase-8/P8-T018.md) 收口（Done / `self_review_passed`）
- 下一任务：[P8-T021](../phase-8/P8-T021.md)（Wave 3 / [P8-E07](../phase-8/README.md#p8-e07)，当前 `Planned` / `outline`，**未开工**）
- 当前分支：`codex/perf-bugfix`（本地，未 push、未合并 `main`）

## 1. 当前进度摘要

- Wave 0～4 与 Wave 5 的 `P8-T025` 已全部 Done 并合入本地分支；仅余 `P8-T021`、`P8-T024`、`P8-T026`。
- `admin-web` 已完成请求层收口（`http.ts`）、列表服务端分页（T017）、编辑器热路径（T019）、轮询/SSE/Blob/吞错治理（T018）；`DataTable` 仍存在 18/18 调用点被内联列定义/回调击穿 `React.memo` 的问题。
- `App.tsx`/`WorkspaceSlot.tsx` 仍静态导入 8 个组织级视图与重型工作区路由；`mockData.ts`（约 990 行）、`editorFixture.ts`（约 1,119 行）、`governanceFixture.ts`（约 451 行）及 `services/*` 中约 12,415 行 `Fixture*`/`Default*` 仍在生产静态图里。
- 基线：`pnpm build` 后 `apps/admin-web/dist` 可检查；`?demo=fixture` 离线演示模式与单测必须保持 100% 通过。

## 2. 下一任务的目标与代码锚点

规格以 [P8-T021.md](../phase-8/P8-T021.md) 为准，开工时把 Specification 从 `outline` 升为 `execution`。锚点：

- `apps/admin-web/src/App.tsx`（`:31-39,68-72`）：8 个组织级视图与 `ProjectAppShell` 改 `React.lazy` + `<Suspense>`。
- `apps/admin-web/src/components/shell/WorkspaceSlot.tsx`（`:9-49`）：`DocumentEditor`、`SpaceWorkspaceView`、`AssetManagementView`、`DocumentManagementView`、`SpaceListView` 等改 `React.lazy`；修复 `App.tsx:36` 静态 import 对懒加载 `OrganizationNotificationsView` 的破坏。
- `apps/admin-web/vite.config.ts`：`manualChunks` 拆 `vendor-react`、`vendor-ui`、`editor-core`、`mermaid`/`katex`。
- Fixture 剥离：`mockData.ts`、`editorFixture.ts`、`governanceFixture.ts` 与 services 内 `Fixture*`/`Default*` 单例，仅在 `?demo=fixture` 时动态 `import()`；生产默认路径零 Fixture 静态字节。
- `DataTable` 18 个调用点（含 OrganizationNotifications/MembersPermissions/FaqManagement 等）：`useMemo` 稳定 `columns`/`rows`/`pagination`/`emptyAction`，`useCallback`/静态稳定 `getRowKey` 与行事件。
- `SpaceTreePanel.tsx`（`:575-600`）：轻量定高/变高虚拟滚动，1,000+ 节点仅渲染可视窗口并保留键盘/aria；长表格分页或虚拟渲染。

## 3. 非目标与边界

- 不做 6 个巨型单体文件物理拆分（归 `P8-T024`）；不改业务语义/视觉规范；不改服务端契约与 `packages/core-client`。
- 只做本地提交；严禁 push、合并 `main`。改动务必按切片提交（外部清理可能删除临时 worktree）。

## 4. 环境与常用命令

- 根目录 `pnpm test` / `pnpm lint` / `pnpm build`；Go 命令带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`，Go 测试 cwd 为 `backend`。
- 包体积证据：`pnpm build` 后读 `apps/admin-web/dist/index.html` 与产物清单，给出首屏 JS raw/gzip、KaTeX/Mermaid 是否进入首屏、`Fixture*` 字符串是否出现在首屏 chunk。
- `?demo=fixture` 用现有测试/演示入口验证；`pnpm console:embed`（如适用）。
- 新 TSX 文件登记 `check-ui-boundaries` inventory；新图标登记 `LUCIDE_ICON_MAP`；lint 含 prettier/tsc。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 仓库分支 codex/perf-bugfix 上执行 P8-T021（admin-web 路由懒加载拆包、Fixture 动态剥离、18/18 DataTable memo 生效与树/表虚拟滚动）。

先读：AGENTS.md → docs/README.md → docs/issues/registry.json 中 P8-T021 条目 → docs/issues/phase-8/P8-T021.md → 本交接文件 → docs/issues/evidence/P8-T018.md/T019.md。

要求：
1. 开工前把 P8-T021.md 的 Specification 从 outline 升为 execution，在 registry.json 登记 Owner、In Progress 与基线提交；清点 Issue 引用行号。
2. 按 Scope 全量实现：App.tsx 与 WorkspaceSlot.tsx 的 React.lazy + Suspense；vite manualChunks；15,000+ 行 Fixture 改为 ?demo=fixture 动态 import；18 个 DataTable 调用点全部 useMemo/useCallback 稳定；SpaceTreePanel 虚拟滚动与长表格分页/虚拟渲染。
3. 不改业务语义/视觉规范，不做巨型单体文件拆分（P8-T024），不改服务端契约。
4. 给出可复现证据：dist/index.html 首屏同步 JS < 400KB（gzip <130KB）、首屏零 KaTeX CSS/Fixture；?demo=fixture 功能与单测 100% 通过；18 个 DataTable 父级 state 变化零无效行重渲染；1,000 节点仅渲染可视 DOM。
5. 中文文档与提交；跑 pnpm test、pnpm lint、pnpm build、pnpm console:embed（如适用）；完成后自审并注明「自审」，写 evidence、填 Execution Record、同步 registry/STATUS/phase README，并为下一候选任务生成交接文件。只做本地提交，严禁 push 或合并 main。
```
