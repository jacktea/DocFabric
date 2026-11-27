# 管理端工作区空间优化与布局治理 — 实施计划

- 日期：2026-11-27
- 状态：**Done（`P2-E21` 五项 `P2-T091`～`P2-T095` 已在分支 `codex/admin-workspace-layout` 全部完成并自审通过，联合验收 56 项 0 溢出 / 0 axe 违规；本地收口未 push）**
- 关联文档：[功能与布局规格](../design/admin-workspace-layout-spec.md) · [Phase 2 目录](../issues/phase-2/README.md) · [空间统一树规格](../design/space-unified-tree-spec.md) · [管理端 UI 规范](../design/admin-ui-system-spec.md)
- 拟定批次：`P2-E21`（`P2-T091`～`P2-T095`，共 5 项，属 Phase 2 退出后前端体验与布局治理增补；**零后端 / 零 OpenAPI 契约 / 零数据库迁移变更**；不重开已关闭的 Phase 0～8 历史 Gate，不改写 V1 发布就绪独立评估口径）

---

## 0. 分支策略与执行原则

1. **分支策略**：
   - 基于当前最新已收口基线 `codex/phase-9-ai`（`0feb6b45`）新建独立特性分支 **`codex/admin-workspace-layout`**；
   - 本批次全部 5 项任务（`P2-T091`～`P2-T095`）均在 **`codex/admin-workspace-layout`** 上按序推进并本地提交，不自动 `push` / 合并，待批次验收收口后听候用户调度。
2. **零契约/零后端边界**：
   - 不修改 `api/openapi.yaml`、`backend/`、`db/migrations/`、`apps/site-renderer/`；
   - 仅修改 `apps/admin-web/`、`packages/kdoc-editor/`（TOC 避让与样式）、`packages/ui/`（如确需补图标映射）及对应设计规范与单测。
3. **不变量红线**：
   - 严格保持 `ProjectSidebar` 无 `OrgSwitcherPopover`、无持久创建 CTA；`OrgSidebar` 展开态保留「组织管理」；
   - 保持 Dirty Guard 三选项、零 Collection、所有弹窗/抽屉焦点恢复、明暗双主题与 `axe-core` 0 违规。

---

## 1. 交付拓扑与批次划分

```text
第一批（P0 核心痛点：解决 80% 文档编辑空间拥挤问题）
  P2-T091（布局偏好底座 + 主侧栏 Icon Rail 收起态 + 工作区联动）
    ├──▶ P2-T092（空间工作台 44px 紧凑顶栏 + 目录树可调宽 200~380px 与折叠持久化）
    └──▶ P2-T093（容器净宽断点 + EditorProperties 抽屉化 + 文档头部减负 + TOC 智能避让）

第二批（P1 深度写作体验 + 全站拥挤多栏治理与联合验收）
  P2-T092 + P2-T093
    └──▶ P2-T094（真·专注模式 Zen Mode + 正文三档宽幅切换 + Document/FAQ/Snippet 编辑器对齐）
           └──▶ P2-T095（素材库/站点导航/API 契约/站点主题/项目中心全站布局治理 + 多视口 Chromium/axe 联合验收）
```

---

## 2. Issue 拆解汇总（`P2-E21`）

| Issue ID | 批次 | 标题 | 核心交付物 | 直接依赖 | 主要验证门禁 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **[`P2-T091`](../issues/phase-2/P2-T091.md)** | 第一批 (P0) | 布局偏好底座与主侧栏 Icon Rail 收起态（含工作区自动联动） | `LayoutPreferenceProvider`、`ProjectSidebar`/`OrgSidebar` 56px Icon Rail + Tooltip + `Cmd/Ctrl+\` + 空间工作区自动收起/恢复 | `P2-T078`, `P9-T010` | `admin-web` lint/test/build + 新增单测 |
| **[`P2-T092`](../issues/phase-2/P2-T092.md)** | 第一批 (P0) | 空间工作台紧凑顶栏与可调宽目录树（持久化与无障碍拖拽） | `SpaceWorkspaceView` 双态页头（`workspace` 44px 单行栏）、`SpaceTreePanel` 200–380px 拖拽/键盘调宽与折叠记忆、规范增补与护栏适配 | `P2-T091` | `admin-web` lint/test/build + 新增单测 |
| **[`P2-T093`](../issues/phase-2/P2-T093.md)** | 第一批 (P0) | 属性栏容器自适应抽屉、文档头部减负与 TOC 智能避让 | `useContainerBreakpoint`（1120px 阈值）、`EditorProperties` 容器抽屉化、`DocumentEditor` 单行语种下拉与头部减负、`DocumentToc` 留白检测避让 | `P2-T091` | `kdoc-editor` test + `admin-web` lint/test/build |
| **[`P2-T094`](../issues/phase-2/P2-T094.md)** | 第二批 (P1) | 真·专注模式（Zen Mode）、正文三档宽幅与三类编辑器壳层对齐 | 全链路 `zenMode`（`Cmd/Ctrl+Shift+F` / `Esc` / 路由复位）、`EditorWidthToggle`（标准/宽幅/全宽）、`FaqEditorView` 与 `SnippetEditorView` 壳层对齐 | `P2-T092`, `P2-T093` | `admin-web` lint/test/build + 新增单测 |
| **[`P2-T095`](../issues/phase-2/P2-T095.md)** | 第二批 (P1) | 全站多栏拥挤页面与“胖页头”治理及多视口 Chromium/axe 联合验收 | 素材库/站点导航/API 契约/站点主题/项目中心/详情面包屑优化 + 1280/1440/1920/390 双主题 Chromium 与 `axe-core` 联合验收 | `P2-T094` | 全仓 lint/test/build + 真实浏览器多视口验收报告 |

---

## 3. 重点护栏与规范同步清单

执行各任务时须同步核对以下既有静态测试与规范文件：

- [`docs/design/decisions.md`](../design/decisions.md) 与 [`docs/design/space-unified-tree-spec.md`](../design/space-unified-tree-spec.md)：在 `P2-T092` 同步追加紧凑工作区条与 `200–380px` 可调左树的正式增补条目。
- [`apps/admin-web/src/tests/console-theme.test.ts`](../../apps/admin-web/src/tests/console-theme.test.ts)：将 `SpaceTreePanel` 的 `lg:w-72` 静态类名正则升级为语义宽度范围断言；确保 `SpaceWorkspaceView` 非 `workspace` 页签继续复用 `DetailHeader` + `DetailTabs`。
- [`apps/admin-web/src/tests/space-unified-tree.test.ts`](../../apps/admin-web/src/tests/space-unified-tree.test.ts)、[`hub-and-shell-invariants.test.ts`](../../apps/admin-web/src/tests/hub-and-shell-invariants.test.ts)、[`state-matrix-invariants.test.ts`](../../apps/admin-web/src/tests/state-matrix-invariants.test.ts)、[`p2-t089-content-deletion-ui.test.ts`](../../apps/admin-web/src/tests/p2-t089-content-deletion-ui.test.ts)、[`p9-t005-ai-authoring-ui.test.ts`](../../apps/admin-web/src/tests/p9-t005-ai-authoring-ui.test.ts)：保持产品不变量与关键 `data-testid` 兼容，必要调整须在对应 Issue 证据中说明。
- [`apps/admin-web/scripts/check-ui-boundaries.mjs`](../../apps/admin-web/scripts/check-ui-boundaries.mjs)：新增按钮/标签/下拉均优先复用 `@docfabric/ui` 原语，保持零边界违规。

---

## 4. 执行、验收与交接规则

1. 每次仅执行用户明确指定的单个 Issue；开始前在 [registry.json](../issues/registry.json) 与目标 Issue 正文更新状态为 `In Progress`。
2. 第一批 3 项（`P2-T091`～`P2-T093`）完成后建议在 `1280×800` / `1440×900` 跑一次快速浏览器抽检，确认文档编辑空间核心指标达标，再推进第二批。
3. 每项收尾先标记 `Review`，完成自审（注明“自审，非独立审查”）后再标记 `Done`，同步 `Execution Record`、`registry.json`、`docs/issues/evidence/<ID>.md` 与下一项交接文件 `docs/issues/handoffs/<NEXT-ID>-next-session.md`，本地 `commit` 且不自动启动下一项、不向远端 `push`。
4. 批次五项任务 `P2-T091`～`P2-T095` 已全部收口（联合验收证据见 [`P2-T095.md`](../issues/evidence/P2-T095.md) 与 [`P2-T095-layout-report.json`](../issues/evidence/P2-T095-layout-report.json)），后续分支合并或新批次规划由用户调度。
