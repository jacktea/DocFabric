# KDoc Block 级权限控制、通用分段容器与双轨多文档聚合 — 分阶段实施计划

- 日期：2026-12-25
- 状态：**Completed（2026-12-25 批次 `P2-E37`：`P2-T178`～`P2-T183` 全部 `Done / self_review_passed` 自审并经双轴审查整改收口，未推送未合并 `main`）**
- 关联文档：[ADR-083](../adr/ADR-083-kdoc-block-permissions-sections-and-document-composition.md) · [功能规格](../design/kdoc-block-permissions-and-composition-spec.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e37) · [首项交接](../issues/handoffs/P2-T178-next-session.md) · [KDoc Editor 规范](../design/kdoc-editor/spec.md) · [嵌套容器块实施计划](nested-container-blocks-plan.md)
- 拟定批次：**`P2-E37`（`P2-T178`～`P2-T183`，共 6 个 Issue）**
- **契约与存储声明**：全阶段**零管理端 OpenAPI 变更、零 PostgreSQL 数据库迁移变更**；仅扩展 KDoc V1 Schema（`section`、`documentInclude`）及对应 codegen、纯函数工具、编辑器引擎与渲染/导出适配。

---

## 1. 交付拓扑与依赖 DAG

```text
S1 / P2-T178（KDoc V1 Schema 扩展与三端契约闭环：section + documentInclude）
 └──▶ S2 / P2-T179（块级权限核心模型 + TS/Go 同构防篡改校验器 + 通用结构约束引擎）
       ├──▶ S3 / P2-T180（@docfabric/kdoc-editor Core 事务总闸 + section 编辑内核 + NodeView 逐块权限改造）
       │      └──▶ S4 / P2-T181（React/Vanilla/WC 三端 + block/classic 双外壳 + 定制插槽 + documentInclude 展开联动）
       └──▶ S5 / P2-T182（kdoc-renderer/markdown/diff 适配 + Track 2 复合组装/拆解纯函数工具）
              └───────────────────────────┐
                                          ▼
                                    S6 / P2-T183（DOORS 模拟端到端验收 Demo + 浏览器交互回归与全仓门禁收口）
```

> **并行度提示**：`S4`（[`P2-T181`](../issues/phase-2/P2-T181.md)，编辑器外壳与 `documentInclude` UI 联动）与 `S5`（[`P2-T182`](../issues/phase-2/P2-T182.md)，渲染/导出/对比包适配与 `compose`/`decompose` 纯函数）在 `S1`（[`P2-T178`](../issues/phase-2/P2-T178.md)）与 `S2`（[`P2-T179`](../issues/phase-2/P2-T179.md)）完成后彼此无文件冲突，可并行推进。

---

## 2. 阶段拆解总表

| 阶段 / Issue | 目标与范围 | 核心交付物与主要触及路径 | 前置依赖 | 验证门禁 |
| --- | --- | --- | --- | --- |
| **S1 / [P2-T178](../issues/phase-2/P2-T178.md)** | KDoc V1 Schema 扩展与三端契约闭环（`section` + `documentInclude`） | `packages/kdoc-schema/schema.json`、`packages/kdoc-schema/README.md`、`packages/kdoc-schema/fixtures/cases.json` + 新增正反例 JSON；`scripts/kdoc-tiptap-codegen.mjs`、`scripts/kdoc-validator.mjs`、`scripts/api-codegen.mjs`；`packages/kdoc-tiptap/src/*`；`pkg/kdoc/{schema.gen.go,kdoc.go,nesting.go,extract.go,patch.go}` | [P2-T168](../issues/phase-2/P2-T168.md)（`Done`） | `pnpm codegen:check`、`pnpm validate-contracts`、`pnpm --dir packages/kdoc-tiptap test`、`go test ./pkg/kdoc/...` |
| **S2 / [P2-T179](../issues/phase-2/P2-T179.md)** | 块级权限核心模型、TS + Go 同构防篡改校验器与通用结构约束引擎 | `packages/kdoc-tiptap/src/permissions.ts`（导出 `@docfabric/kdoc-tiptap/permissions`）；`pkg/kdoc/permissions.go` + `permissions_test.go`；共享跨语言权限校验 fixture 矩阵；`packages/kdoc-editor/src/core/nestingPolicy.ts`（`allowedChildTypesByParent` + `KdocStructureConstraint`） | [P2-T178](../issues/phase-2/P2-T178.md) | TS/Go 跨语言共享权限校验 fixture 100% 逐条一致测试、`pnpm --dir packages/kdoc-tiptap test`、`go test ./pkg/kdoc/...` |
| **S3 / [P2-T180](../issues/phase-2/P2-T180.md)** | `@docfabric/kdoc-editor` Core 事务总闸、`section` 编辑内核与 NodeView 逐块权限改造 | `packages/kdoc-editor/src/core/blockPermission.ts`（`blockPermissionPlugin`、`filterTransaction`、Decoration、`sessionCreatedRootIds`、`clearHistory`、高频边界快捷键）；`extensions.ts`（注册 `section` / `documentInclude`、Core DOM 挂载插槽）；`blockFold.ts`（跨平铺 `section` 首标题折叠）；`blockMenu.ts` / `blockInsert.ts` / `blockTransform.ts` / `dragReorder.ts` / `clipboardPaste.ts` / `markdownPaste.ts` / `markdownInput.ts` / `trailingLine.ts` / `aiAuthoring.ts` / `documentReplace.ts`；7 类可写 NodeView + `tableCommands.ts` / `tableColumnResize.ts` / `headingNumbering.ts` / `listNumbering.ts` / `columnsCommands.ts` | [P2-T178](../issues/phase-2/P2-T178.md)、[P2-T179](../issues/phase-2/P2-T179.md) | `packages/kdoc-editor` 核心事务 / NodeView / 快捷键 / 热更新 / Undo / `remote` bypass 全矩阵单测（覆盖功能规格第 9 章 #1～#13） |
| **S4 / [P2-T181](../issues/phase-2/P2-T181.md)** | React / Vanilla / Web Component 三端与 `block` / `classic` 双外壳适配 + 定制插槽 + `documentInclude` 展开联动 | `packages/kdoc-editor/src/core/{services.ts,kdocPreview.ts,kdocRefNodeViews.ts,toc.ts,headingNumbering.ts}`（`DocumentIncludeNodeView` + 16 层防环 + 展开标题汇入）；`packages/kdoc-editor/src/react/`（`KdocEditor.tsx`、`BlockEditorShell.tsx`、`ClassicEditorShell.tsx`、`ClassicToolbar.tsx`、`BlockHandleMenu.tsx`、React Portal 块头/块尾插槽及只读折叠保留）；`src/vanilla/index.ts`、`src/web-component/index.ts`；`src/core/styles/*.css`（只读锁态样式与 `generate:styles`） | [P2-T180](../issues/phase-2/P2-T180.md) | `pnpm --filter @docfabric/kdoc-editor check:styles`、三端 API 与事件单测、双外壳按钮联动与定制插槽热更新回归 |
| **S5 / [P2-T182](../issues/phase-2/P2-T182.md)** | 配套渲染/导出/对比包适配 + Track 2 多文档复合组装/拆解纯函数工具 | `packages/kdoc-renderer/src/{render.ts,markdown.ts,types.ts,nestingNormalize.ts}`（`section`、`documentInclude` 与 `decorateBlock` 钩子）；`packages/kdoc-markdown/src/containers.ts`；`packages/kdoc-diff/src/core/{diff.ts,diffRender.ts,kdocToMarkdown.ts,merge.ts}`；`packages/kdoc-tiptap/src/compose.ts`（导出 `@docfabric/kdoc-tiptap/compose`：`composeKdocDocuments` / `decomposeKdocDocument`）及 `@docfabric/kdoc-editor/core` re-export | [P2-T178](../issues/phase-2/P2-T178.md)、[P2-T179](../issues/phase-2/P2-T179.md) | `kdoc-renderer` / `kdoc-markdown` / `kdoc-diff` / `kdoc-tiptap` 全量单测与构建、Compose/Decompose + 防篡改闭环集成测试 |
| **S6 / [P2-T183](../issues/phase-2/P2-T183.md)** | 端到端验收 Demo（模拟 DOORS 部件/模块/需求）与全仓回归收口 | `scripts/` 下独立可运行演示/验收页（零 DocFabric 后端耦合，覆盖部件复合视图、需求 `section` 头部插槽、签出/签入热切换、只读/可写混排、`documentInclude` Live/Pinned、保存前防篡改校验与通用约束样例）；Playwright 浏览器真实交互测试（光标、复制、跨边界删除、拖拽、快捷键、`block`/`classic`、明暗主题、React/Vanilla/Shadow DOM） | [P2-T181](../issues/phase-2/P2-T181.md)、[P2-T182](../issues/phase-2/P2-T182.md) | 根 `pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`go test ./pkg/kdoc/...` 与浏览器验收脚本全绿 |

---

## 3. 关键技术风险与缓解措施

| 风险 | 影响 | 缓解措施 |
| --- | --- | --- |
| `section` 与 `documentInclude` 变更牵连 `api-codegen` / `kdoc-tiptap-codegen` / Go 校验全链路 | 存量 fixture 或下游包编译断裂 | 在 S1 单独收口 Schema + 生成物 + 双端 fixture，确保全仓契约绿灯后再启动 S2/S3 |
| ProseMirror Step 边界复杂（表格合并/拆分、拖拽双步、`inputRules`） | 误放行越权修改或误拦截合法操作 | S3 先建立独立纯事务测试矩阵（覆盖 6 类 Step 与 `move` meta），再改造 UI 与 NodeView |
| `trailingLine`、`documentLinks`、`id` 补发等 `appendTransaction` 与 `filterTransaction` 交互冲突 | 无权位置反复补段导致拒错刷屏或循环 | 自愈插件前置查询边界权限无权即跳过；`id` 补发仅在事务获批后随原事务合并 |
| 大文档中 NodeView 频繁查询/刷新权限导致编辑卡顿 | 输入延迟升高 | 插件维护单调递增 `permissionVersion` 与按 `blockId` 缓存的结果表，仅在有效权限位变化时局部更新目标 NodeView 与 Decoration |
| TS 与 Go 规范化等价签名口径漂移 | 前端保存前放行但后端 Go 校验拒绝 | 在 S2 建立跨语言共享 JSON 矩阵（覆盖默认值归一、相邻同 mark 合并、相对顺序、父只读子可写），双端同步断言逐条一致 |
| 跨 `section` 折叠与只读选区/深链定位冲突 | 光标落入隐藏范围或跳转失效 | 在 S3/S4 复用 `blockFold.ts` 既有 `unfoldForSelection`，并补充折叠态下跨 `section` 跳转与编辑回归 |

---

## 4. 立项状态与启动入口

本方案已于 2026-12-25 获用户确认并完成正式立项登记（**`P2-E37`**，`P2-T178`～`P2-T183`，基线 `jacktea/kdoc-enhance@d779da98`），尚未开始编码实现：

1. [ADR-083](../adr/ADR-083-kdoc-block-permissions-sections-and-document-composition.md)、[功能规格](../design/kdoc-block-permissions-and-composition-spec.md) 与本计划均已推进为 **`Accepted`**；
2. 6 张正式 Ticket 已登记至 [registry.json](../issues/registry.json)、[Phase 2 目录](../issues/phase-2/README.md#p2-e37) 与 [DEPENDENCIES.md](../issues/DEPENDENCIES.md)；
3. 首票 **[`P2-T178`](../issues/phase-2/P2-T178.md)**（S1：KDoc V1 Schema 扩展与三端契约闭环）已标 **`Ready`** 并生成交接提示词 [`P2-T178-next-session.md`](../issues/handoffs/P2-T178-next-session.md)，其余 `P2-T179`～`P2-T183` 保持 `Planned`，未经调度不自动开工。
