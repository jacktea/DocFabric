# P2-E37 批次收口交接提示词

- 批次：[`P2-E37`](../phase-2/README.md#p2-e37)（`P2-T178`～`P2-T183` 全部 **`Done` / `self_review_passed` 自审**）
- 集成主分支：`jacktea/kdoc-enhance`（基于 `d779da98`，`8135040e` 为立项基线，`d306f664` 为审查修复合并提交，另加本收口文档提交）
- 发布状态：**未推送（no push）、未合并 `main`、未打 tag、未发布**

## 进度摘要

- 已全部完成并合入 `jacktea/kdoc-enhance`（零管理端 OpenAPI 变更、零 PostgreSQL 数据库迁移、不重开历史 `P2-EXIT` / `P8-EXIT`）：
  1. `P2-T178`（`213e9bc4`）：KDoc V1 Schema 扩展顶层专用零 `attrs` 分段容器 `section`（严禁列入 `$defs/block`，豁免 3 层嵌套预算）与跨文档只读展开节点 `documentInclude`，TS/Go 157 条共享矩阵与 codegen 闭环（[证据](../evidence/P2-T178.md)）。
  2. `P2-T179`（`b9eda7b2`）：零 DOM `@docfabric/kdoc-tiptap/permissions`、Go 同构 `pkg/kdoc/permissions.go`、19 条跨语言共享权限校验 fixture 矩阵与纯通用结构约束引擎（`allowedChildTypesByParent` + `KdocStructureConstraint`）（[证据](../evidence/P2-T179.md)）。
  3. `P2-T180`（`c8b72266`）：`blockPermissionPlugin`（`filterTransaction` 6 类 Step Fail-Closed 总闸、`BLOCK_PERMISSION_BYPASS_META`、`permissionVersion`、`sessionCreatedRootIds`、`clearHistory()`、`Mod-a` 分层全选、边界 `Backspace`/`Delete`）、`SectionNodeView` 与 Core DOM 块头/块尾插槽、跨平铺 `section` 首标题折叠及 7 类可写 NodeView / 命令逐块守卫（[证据](../evidence/P2-T180.md)）。
  4. `P2-T181`（`f4771f87`）：`DocumentIncludeNodeView`（16 层上限 + 祖先栈环检测 + 中性 `.kdoc-missing` + TOC/连续编号 `headingOffset` 汇入）、React/Vanilla/Web Component 三端与 `block`/`classic` 双外壳联动、React Portal 插槽及只读锁态样式（[证据](../evidence/P2-T181.md)）。
  5. `P2-T182`（`3971aec3`）：`kdoc-renderer` / `kdoc-markdown` / `kdoc-diff` 对 `section`/`documentInclude` 与 `decorateBlock` 适配，以及 `@docfabric/kdoc-tiptap/compose` 零 DOM `composeKdocDocuments` / `decomposeKdocDocument` 纯函数（[证据](../evidence/P2-T182.md)）。
  6. `P2-T183`（`e94b02f2`）：独立 DOORS 模拟验收 Demo（`scripts/kdoc-block-permissions-demo.mjs`）、Playwright E2E（`scripts/p2-t183-block-permissions-e2e.mjs`，`18/18 passed`）、SDK bundle 打包校验与 5 处回归修复（[证据](../evidence/P2-T183.md) · [报告](../evidence/P2-T183-report.json)）。
  7. 双轴代码审查与统一修复（`d306f664`）：并行 Standards + Spec 审查发现全部可执行缺陷已修复并复跑 `codegen:check` / `validate-contracts` / `lint` / `build` / `test`（28 Go 包 + 2206 JS/TS 用例）/ Playwright E2E 全部 exit `0`（[审查证据](../evidence/P2-E37-code-review.md)）。

## 关键代码与契约锚点

- Schema 与共享 fixture：`packages/kdoc-schema/schema.json`（157 条用例）、`packages/kdoc-tiptap/fixtures/permissions-cases.json`（19 条跨语言权限用例）
- 纯函数导出：`@docfabric/kdoc-tiptap/permissions`、`@docfabric/kdoc-tiptap/compose`（已同步 `scripts/editor-sdk/bundle.mjs` 与 `@docfabric/kdoc-editor/core` re-export）、Go `pkg/kdoc/permissions.go`
- 编辑器核心与外壳：`packages/kdoc-editor/src/core/{blockPermission,sectionNodeView,documentIncludeState,kdocRefNodeViews,blockFold,toc,headingNumbering}.ts`、`src/react/{KdocEditor,BlockEditorShell}.tsx`、`src/vanilla/index.ts`、`src/web-component/index.ts`
- 渲染 / 导出 / 对比：`packages/kdoc-renderer/src/{context,render,markdown,numbering,nestingNormalize}.ts`、`packages/kdoc-markdown/src/containers.ts`、`packages/kdoc-diff/src/core/{diff,diffRender,kdocToMarkdown,merge}.ts`
- 验收脚本：`scripts/kdoc-block-permissions-demo.mjs`、`scripts/p2-t183-block-permissions-e2e.mjs`

## 非目标与未验证边界

- 未执行 `git push`、合并 `main`、打 tag、发布或部署；未经用户明确授权不得执行。
- 未执行依赖 PostgreSQL 的后端集成测试（本批零数据库迁移、零 OpenAPI 变更）。
- `kdocRefNodeViews.ts` 的可选微抽离与 `blockPermission.ts` 文件拆分未实施（保持最小安全变更）。
- 后续候选：
  - 选项 A：评估将 `jacktea/kdoc-enhance` 合入 `main` 并打包/发布 KDoc SDK（含 `@docfabric/kdoc-editor-bundle` 与 `pkg/kdoc`）；
  - 选项 B：按 [`ROADMAP.md`](../../plans/ROADMAP.md) 启动下一优先批次 **`v1.2-B` 企业身份与细粒度安全**（尚未立项，须先确认范围并新立 ADR/Spec/Plan）。

## 可直接复制的下一会话启动提示词

```text
请查看 DocFabric 仓库分支 jacktea/kdoc-enhance 上已收口的 P2-E37（KDoc Block 级运行时权限控制、section 分段容器、documentInclude 跨文档展开与双轨多文档聚合）。

先读取：
1. STATUS.md
2. docs/issues/evidence/P2-E37-code-review.md
3. docs/issues/handoffs/P2-E37-closeout-next-session.md

当前状态：P2-T178～P2-T183 全部 Done / self_review_passed（自审），零数据库迁移与零 OpenAPI 变更，未推送未合并 main。

请协助我二选一推进（在执行 push、合并 main、打 tag 或发布前请先向我确认授权）：
A. 将 jacktea/kdoc-enhance 合并至 main 并评估打包/发布 @docfabric/kdoc-* SDK 与新版本；
B. 基于 docs/plans/ROADMAP.md 规划并立项下一优先批次 v1.2-B（企业身份与细粒度安全）。
```
