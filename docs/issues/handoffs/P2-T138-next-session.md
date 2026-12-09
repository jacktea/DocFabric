# P2-T138 Next-Session Handoff — UI 一致性底座、模式扩展与静态/几何守卫脚手架

- **当前状态**：`P2-E30`（全站界面排版、组件槽位与读者端阅读网格一致性收敛）已完成设计基线冻结（`docs/design/decisions.md` Addendum 2026-12-09 `APPROVED`）与立项登记。
- **下一可执行任务**：[`P2-T138`](../phase-2/P2-T138.md)（状态 **`Ready`**，依赖 `P2-T067`、`P2-T095` 均已满足；待用户显式授权启动，不自动开工）。

## 1. 当前进度摘要

1. **设计冻结与方案收敛**：已完成基于 `/gemini-frontend-design` 的全仓独立审计及方案交叉评审，形成并批准了 [docs/plans/ui-consistency-remediation-plan.md](../../plans/ui-consistency-remediation-plan.md)（v2），将 6 项核心决策正式写入 [decisions.md Addendum 2026-12-09](../../design/decisions.md#addendum-2026-12-09--全站界面排版组件槽位与读者端阅读网格一致性收敛p2-e30--approved)。
2. **任务拆分就绪**：已在 [registry.json](../registry.json) 登记 `P2-E30`（`P2-T138`～`P2-T143`），`P2-T138` 为 Phase 0 底座任务，为后续管理端试点（`P2-T139`）与读者端减噪（`P2-T140`）提供组合模式与验收守卫。

## 2. 关键代码与契约锚点

- **Issue 与设计规范**：
  - [docs/issues/phase-2/P2-T138.md](../phase-2/P2-T138.md)
  - [docs/plans/ui-consistency-remediation-plan.md](../../plans/ui-consistency-remediation-plan.md)（第 3 节、第 7 节、第 8 节 Phase 0）
  - [docs/design/decisions.md](../../design/decisions.md#addendum-2026-12-09--全站界面排版组件槽位与读者端阅读网格一致性收敛p2-e30--approved)
  - [docs/design/admin-ui-system-spec.md](../../design/admin-ui-system-spec.md)（§5.1 / §5.2，必须完整保留）
- **核心代码位置**：
  - `packages/ui/src/components/`：`button.tsx`、`tabs.tsx`、`switch.tsx`、`progress.tsx`（清除 4 处 `transition-all`）及全局样式（补全 `@media (prefers-reduced-motion: reduce)`）
  - `apps/admin-web/src/components/patterns/`：`PageHeader.tsx`（`ListPage` 双轨强类型化）、`AsyncState.tsx`（扩展 `variant="inline"`）、`CopyableId.tsx`（扩展 `truncate={false}` 与纯图标紧凑模式）、`FilterToolbar.tsx`、`index.ts`
  - 清单与边界守卫：`docs/design/admin-ui-migration-inventory.json`、`apps/admin-web/src/tests/p2-t066-cleanup-boundaries.test.ts`、`apps/admin-web/src/tests/console-theme.test.ts`、`apps/admin-web/src/tests/p2-t095-global-layout-governance.test.ts`

## 3. `P2-T138` 核心范围与非目标边界

- **核心范围**：
  1. 新增 `SummaryBar.tsx`（单行/自适应水平计数条 + 可选状态圆点 + `tabular-nums` + 可选 `hint`）、`ViewTabs.tsx`（连接式分段控件 `13px`）、`ContextBanner.tsx`（紧凑上下文横幅）并由 `patterns/index.ts` 导出。
  2. 扩展 `AsyncState.tsx` 支持 `variant="inline"`（`surface="plain" | "dashed"`）；扩展 `CopyableId.tsx` 支持 `truncate={false}` 与紧凑纯图标模式。
  3. 对 `ListPage` 实施平滑双轨强类型化：新增 `summaryBar` / `viewTabs` / `filterToolbar` props，旧 `summary` / `toolbar` 标为 `@deprecated` 以保持过渡期编译通过。
  4. 清理 `packages/ui` 4 处 `transition-all` 为显式属性过渡，并补全 `@media (prefers-reduced-motion: reduce)`。
  5. 搭建跨页相对几何守卫 helper（`h1.left - mainContent.left`、`h1.top - topBar.bottom`、头部同组按钮等高、`scrollWidth === clientWidth`）与静态代码卫生守卫脚本，并更新 `admin-ui-migration-inventory.json`。
- **非目标边界（严禁越界）**：
  - 严禁新建重复的 `EmptyState` 或 `CopyableValue` 组件；
  - 严禁修改任何管理端业务页面或 `apps/site-renderer` 页面（归 `P2-T139`～`P2-T142`）；
  - 严禁删除旧 `DocumentSummaryStrip.tsx`、`DocumentSavedViews.tsx` 或旧 `ListPage` `ReactNode` 插槽（归 `P2-T143`）；
  - 严禁修改 Go 后端、`api/openapi.yaml`、`packages/kdoc-schema` 或数据库迁移。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T138（UI 一致性底座、模式扩展与静态/几何守卫脚手架）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T138-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T138.md
- 冻结决定：docs/design/decisions.md（Addendum 2026-12-09 — P2-E30 / APPROVED）与 docs/design/admin-ui-system-spec.md
- 实施方案：docs/plans/ui-consistency-remediation-plan.md（第 3、7、8 节）

执行要求：
1. 检查当前 git 分支与状态，保留工作区现有改动，按需在当前已授权分支或新建 codex/ui-consistency-remediation 分支推进（不自动 push）。
2. 在 apps/admin-web/src/components/patterns/ 新增 SummaryBar.tsx、ViewTabs.tsx、ContextBanner.tsx 并导出；扩展 AsyncState(inline) 与 CopyableId(truncate={false})（严禁另建 EmptyState / CopyableValue）；为 ListPage 增加双轨强类型 props（旧 summary/toolbar 标 @deprecated 保留兼容）。
3. 清理 packages/ui 中 4 处 transition-all（button/tabs/switch/progress）为显式属性过渡，并补全全局 @media (prefers-reduced-motion: reduce)。
4. 搭建跨页相对几何度量与静态代码卫生守卫脚手架，并同步更新 docs/design/admin-ui-migration-inventory.json 与对应边界测试计数。
5. 严禁修改任何管理端业务页、apps/site-renderer、后端代码、OpenAPI 或数据库迁移，严禁删除旧过渡组件。
6. 补充新增组件与守卫单测；运行 pnpm --filter @docfabric/ui lint/test/build、pnpm --filter @docfabric/admin-web lint/test/build 及根级 pnpm lint && pnpm test && pnpm build（全部 exit 0）；完成自审复核，更新 P2-T138 Execution Record、evidence/P2-T138.md、registry.json、phase-2/README.md、STATUS.md 快照，将 P2-T139 与 P2-T140 标为 Ready 并生成下一会话交接文件（不自动开工）。
```
