# P2-E37 双轴代码审查与统一整改证据

- Epic: [`P2-E37`](../phase-2/README.md#p2-e37)（`P2-T178`～`P2-T183`）
- 审查范围: `jacktea/kdoc-enhance@8135040e` → `f8ca3291`
- 修复提交 / 合并提交: `codex/p2-e37-review-fixes@a31fb039c7d4d1c2d2f71e4ce648a78892076c3f` → `jacktea/kdoc-enhance@d306f6642280b1b703e73bad3572ddbc94edc232`（12 个文件，`+1895 / -113`）
- Date: 2026-12-25
- Review: `self_review_passed（自审）`（双只读子代理并行审查 + 单模型统一修复与验证，无独立人工第二审查者）

## 1. 双轴审查摘要（`8135040e..f8ca3291`）

### Standards 轴
- **红线核验通过**：`api/openapi.yaml`、`backend/migrations/` 未改动（`backend/internal/core/working_copy_prepare.go` 仅适配生成类型 `coreapi.KDoc_Content_Item`）；`packages/kdoc-schema/schema.json` 中 `section` 仅列在根 `document.content.items.oneOf`，未入 `$defs/block`；`packages/`、`pkg/` 无 DOORS 业务术语或“每段至多 1 个标题”硬编码；新增 UI 字符串未暴露 AST/S3/Schema/Git/PR/CI。
- **硬性违规（最终收口 commit 同步）**：`docs/issues/phase-2/README.md:392`、`STATUS.md`、Spec/Plan 状态行尚停留在“`P2-T178` 为 `Ready` 待调度”，且需补齐 `docs/issues/handoffs/P2-E37-closeout-next-session.md`。
- **缺陷与健壮性（已在 `a31fb039` 修复）**：
  - `blockPermission.ts`：`lastCreatedEvents` 直接覆写导致同 dispatch `appendTransaction` 或连续事务丢事件；`lastDeniedAt` `Map` 缺少容量上限淘汰。
  - `sectionNodeView.ts`：`buildContext()` 在 `safePos()` 返回 `undefined` 时误回退 `0`；`prevId` 未归一化导致无 `id` 时误触发 `syncChrome()`；`mountChrome()` 返回空值时未销毁并置空旧槽位元素。
- **代码坏味道（judgement call，本轮未做大重构）**：`blockPermission.ts` 体积偏大（Divergent Change）；`blockPermission.ts` 与 `permissions.ts` 存在少量 helper 重复；`kdocRefNodeViews.ts` 两处 HTML 模板剥离 `data-block-id` 重复（尝试抽离时受历史源码正则测试 `p3-t034-admin-links-excerpts.test.ts` 约束，已回滚以保持最小改动）。

### Spec 轴
- **已核查符合**：`schema.json`、`kdoc-validator.mjs`、`pkg/kdoc/kdoc.go` 与 `ADR-055` 保持正交；TS/Go `permissions.{ts,go}` 继承位/自身位、规范化签名、6 类违规码与相对顺序判据对齐；`sectionNodeView.ts`、`kdocRefNodeViews.ts`、`blockFold.ts`、`toc.ts`、三端 API 与 `renderer`/`markdown` 符合规格；零范围越界。
- **缺失/部分实现与逻辑缺陷（均已在 `a31fb039` 修复）**：
  - `blockPermission.ts`：移动事务未检查同父/跨容器锚点与 `structureConstraint.canInsertAt`；同 dispatch `appendTransaction` 覆盖新建事件。
  - `KdocEditor.tsx` & `BlockEditorShell.tsx`：权限热收紧仅检查 `selection.from` 所属块，未精确关闭跨块打开的写浮层（如另一块的裁剪弹窗/AI 面板/全局浮层）。
  - `kdoc-diff/src/core/merge.ts` & `tests/sectionAndInclude.test.ts`：补齐空 `section` 与 `documentInclude` 边界回归，并修复 raw `documentInclude.attrs` 携带 `undefined` 键引发的误拒。
  - `scripts/p2-t183-block-permissions-e2e.mjs` & `scripts/kdoc-block-permissions-demo.mjs`：补强 `#1`（拖拽与 InputRules）、`#3`（`Delete` 文本/块数无合并）、`#5`（真实删空子块保留空段且 `section.id` 不变）、`#10`（下拉先展开后热锁关闭）、`#12`（其余 NodeView UI 控件禁用态与恢复；过程中顺带根治 Tiptap 两阶段初始化导致 `DrawingNodeView`/只读 NodeView 首次错过权限同步的真实缺陷）、`#14`（React `renderBlockHeader`/`renderBlockFooter` Portal 插槽）、`#15`（`inc-chain` 精确展开到第 16 层并在第 17 层输出 `max_depth` 中性占位）。

## 2. 统一修复内容（`a31fb039` / 合并 `d306f664`）

1. `packages/kdoc-editor/src/core/blockPermission.ts`：基于 `WeakMap` 与单调序列的待派发 `onBlockCreated` 累积队列；`lastDeniedAt` 256 条容量淘汰；移动事务锚点（同父按显式对象字面量禁用，跨容器严格检查 `insertChild` + 有效锚点）与 `structureConstraint.canInsertAt` 校验；`isBlockEditableInView` 支持 `fallbackBlockId` 与 `view()` 首帧微任务广播修复两阶段初始化。
2. `packages/kdoc-editor/src/core/sectionNodeView.ts`：`buildContext()` 无有效 pos 返回 `null`、`prevId` 归一化与 `mountChrome()` 空返回值销毁置空。
3. `packages/kdoc-editor/src/core/drawingNodeView.ts`：`canEdit()` 传 `this.blockId()`，新增 `syncEditControls()` 响应权限热更新。
4. `packages/kdoc-editor/src/react/KdocEditor.tsx` & `BlockEditorShell.tsx`：维护权限快照精确关闭跨块打开的 `cropTarget`/`aiSession`/`linkPreview`/全局写浮层与菜单/取色器。
5. `packages/kdoc-diff/src/core/merge.ts` & `tests/sectionAndInclude.test.ts`：新增最小 `stripUndefinedProps` 清洗 `undefined` 属性键（不弱化校验）并补齐边界单测。
6. `scripts/kdoc-block-permissions-demo.mjs`、`scripts/p2-t183-block-permissions-e2e.mjs` 与 `docs/issues/evidence/P2-T183-report.json`：补强全部 7 处断言与 React `renderBlockFooter` Portal 插槽。

## 3. 合并后全量验证（`/Users/xiaogang/orca/workspaces/DocFabric/kdoc-enhance` @ `d306f664`）

| 命令 | cwd | 退出码 | 结果摘要 |
| --- | --- | --- | --- |
| `git diff --name-only d779da98..HEAD -- api/openapi.yaml backend/migrations/` | repo root | `0` | 输出为空（零越界修改） |
| `GOTOOLCHAIN=local pnpm codegen:check` | repo root | `0` | `0.110.0, 350 operations` |
| `GOTOOLCHAIN=local pnpm validate-contracts` | repo root | `0` | 24s；20 SQL / 37 KDoc 节点 / 157 fixture / 23 迁移 / 350 ops / 1098 cases 全绿 |
| `GOTOOLCHAIN=local pnpm lint` | repo root | `0` | 24s；Prettier、`tsc`、styles/shadowCss、codegen、283 TSX UI 边界与 `ui-hygiene-guard` 全绿 |
| `GOTOOLCHAIN=local pnpm build` | repo root | `0` | 20s；10 个 workspace 包 + `backend` + `pkg` 全绿 |
| `GOTOOLCHAIN=local pnpm test` | repo root | `0` | 2m58s；28 个 Go 包全 `ok` + 10 组 JS/TS 套件 `2206` 测试全过（`163/6/9/90/103/13/355/201/973/293`） |
| `GOTOOLCHAIN=local node scripts/p2-t183-block-permissions-e2e.mjs` | repo root | `0` | 14s；`18/18 passed, pageErrors=0`（`#1` `deniedDelta` 为 `3`，受节流防刷屏影响，全部阻断布尔断言均为 `true`） |

## 4. 诚实保留与未验证项

- `kdocRefNodeViews.ts` 的可选微抽离因触发历史源码正则测试 `apps/admin-web/src/tests/p3-t034-admin-links-excerpts.test.ts` 而回滚；`blockPermission.ts` 大文件未做拆分。
- `backend/` 仅执行 Go 单测与构建，未运行依赖 PostgreSQL 的后端集成测试（本批零迁移、零 OpenAPI 变更）。
- `P2-T183` 实施时在修复分支 E2E `#17` 曾观察到 1 次未复现的瞬时 `Failed to fetch` 抖动，后续连续多轮（含合并后 `d306f664` 实跑）均 `18/18 passed, pageErrors=0`。
- 未执行 `git push`、合并 `main`、打 tag 或发布。
