# ADR-083 — KDoc Block 级运行时权限控制、通用分段容器（`section`）、跨文档展开（`documentInclude`）与多文档复合组装

- Status: **Accepted / Implemented（2026-12-25 完成 `P2-E37`（`P2-T178`～`P2-T183`）全部本地交付与双轴审查整改，分支 `jacktea/kdoc-enhance` / 基线 `d779da98`；零数据库迁移、零管理端 OpenAPI 变更；尚未推送或合并 `main`）**
- Date: 2026-12-25
- Scope: `packages/kdoc-schema`、`packages/kdoc-tiptap`（新增 `./permissions` 与 `./compose` 零 DOM 子路径）、`packages/kdoc-editor`、`packages/kdoc-renderer`、`packages/kdoc-markdown`、`packages/kdoc-diff`、`pkg/kdoc`（Go 独立子模块）。**零 PostgreSQL 数据库迁移、零管理端 OpenAPI 变更。**
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-055](ADR-055-author-centric-document-links-and-excerpts.md)、[ADR-065](ADR-065-nested-container-blocks-authoring-and-export.md)、[ADR-066](ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)、[ADR-067](ADR-067-heading-numbering-list-cycles-and-columns-block.md)、[ADR-081](ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)

## Context

外部类 IBM DOORS 需求管理工具拟嵌入 `@docfabric/kdoc-editor` 承担需求文档编辑能力。其业务模型存在三层包含关系：**部件 ⊃ 模块 ⊃ 需求**，部件与模块均支持独立浏览，一个模块可被多个部件复用（含动态最新与固定基线版本），需求在文档内部表现为平铺条目（业务父子关系映射为标题层级），且要求按需求/块粒度动态控制读写、删除、移动与插入权限。

基于当前代码核实，KDoc 套件存在以下架构缺口：

1. **仅整篇级只读**：`KdocEditor` 及全部 NodeView / 工具栏 / 命令插件只消费全局 `view.editable` 与 `disabled`，且 `packages/kdoc-editor/src/core/` 尚未挂载任何 `filterTransaction` 总闸；
2. **Schema 全封闭且无通用顶层分段容器**：`packages/kdoc-schema/schema.json` 所有对象均设 `additionalProperties: false`，无法直接挂接运行时权限字段，也缺乏轻量平铺分段节点承载条目级头部插槽与边界控制；
3. **跨文档展开能力缺位**：既有 `documentRef` 受 `ADR-055` 约束在语义层强制要求 `blockId` 非空（专职块摘录），`snippetRef` 强制要求正整数 `revision`（专职定版审批片段），均无法直接承载可选 Live / Pinned 的整篇文档展开；
4. **缺少安全级确定性防篡改校验**：`packages/kdoc-diff` 的 `buildKdocDocumentDiff` 为阅读体验引入了 ID 剥离匹配与 bigram Dice 相似度配对，不能作为前后端权限校验边界。

## Decision

1. **权限纯运行时外置与“自身结构位 vs 子树继承位”分离模型**：
   - Block 级权限视为“当前用户 × `blockId`”的运行时宿主态视图，由宿主通过配置/回调注入并支持热更新，**不写入 KDoc V1 JSON**。
   - 定义 6 个能力位：`edit`、`delete`、`move`、`insertBefore`、`insertAfter`、`insertChild`（附 `"editable" | "readonly"` 预设）及文档默认策略。
   - `edit` 与 `insertChild` 默认向下继承并允许子节点就近覆写（同时支持父只读子可写与父可写子只读）；`delete`、`move`、`insertBefore`、`insertAfter` 仅约束节点自身在其父级中的操作，绝不向下透传（子块未覆写时由直接父容器的 `insertChild` 派生）。

2. **新增顶层专用零 `attrs` 分段容器 `section`**：
   - 结构极简为 `{ type: "section", id, content: block[] }`（`minItems: 1`），无任何内置业务字段或标题数量限制。
   - 仅允许出现在根 `document.content`（`oneOf: [section, block]`），**不列入 `$defs/block`**，从 Schema 层天然保持平铺、不嵌套 `section`、不落入其他容器内部。
   - `section` 不计入 `MAX_STRUCTURAL_NESTING_DEPTH = 3` 结构容器深度预算；纳入 `NON_EMPTY_CONTAINER_PARENTS` 与 `EXPANDED_INNER_CONTAINERS`，并支持 `blockFold` 按首标题层级跨平铺 `section` 联动折叠。

3. **新增独立通用跨文档展开节点 `documentInclude`**：
   - 列入 `$defs/block`，结构为 `{ type: "documentInclude", id, attrs: { documentId, blockId?, revision?, headingOffset? } }`。
   - 省略 `blockId` 展开整篇目标文档、传入则展开指定块/`section`；省略 `revision` 为动态最新（Live）、正整数为固定基线（Pinned）；与 `ADR-055` `documentRef` 及 `snippetRef` 完全正交。
   - 递归展开执行环检测与 16 层上限，支持可选按 `headingOffset` 汇入主文档目录（TOC）与连续标题自动编号。

4. **业务无关的通用结构约束机制**：
   - `EditorBlockRestriction` 仅扩展纯通用父子允许类型白名单 `allowedChildTypesByParent`；
   - 新增可插拔回调接口 `KdocStructureConstraint`（`canInsertAt` / `canConvertBlock` / `validateStructure`），由宿主自行注入诸如“每条目至多 1 个首标题”等业务规则，在菜单、粘贴净化、事务总闸与校验器四处统一复用。

5. **双轨多文档聚合架构**：
   - **Track 1（`documentInclude`）**：适用于跨文档只读嵌套展开、多处复用与 Live/Pinned 混排；
   - **Track 2（零 DOM 纯函数 `composeKdocDocuments` / `decomposeKdocDocument`）**：导出自 `@docfabric/kdoc-tiptap/compose`（`@docfabric/kdoc-editor/core` re-export），将多篇模块 KDoc 组装为顶层平铺 `section` 的单篇连续文档交给单实例 `<KdocEditor>` 原地按权编辑，统一处理跨源 `blockId` 防冲突映射、Pinned 源自动锁定、跨模块边界防拖禁合及保存时无损拆解回写。

6. **ProseMirror `blockPermissionPlugin` 唯一事务总闸与双层定制插槽**：
   - 在 `extensions.ts` 接入 `filterTransaction` 逐 Step 校验，跨边界操作采用事务级原子拒绝（Fail-Closed）+ `onPermissionDenied` 回调 + 高频边界快捷键优化（`Mod-a` 分层全选、边界 `Backspace`/`Delete` 防合并）；
   - 按来源分级：用户交互 / NodeView / AI 写作严格受控；宿主整篇 API 与未来协同远端事务经显式 `blockPermissionBypass` meta（`"host" | "remote" | "system"`）放行；`trailingLine` 等自愈插件按边界权限收敛；
   - Undo / Redo 同样受当前权限门禁约束（权限收紧不自动清空整篇历史栈），三端 API 新增 `clearHistory()`；
   - 只读块保留光标浏览、复制、折叠、切 Tab、Lightbox、链接与批注等非写交互；提供默认轻量锁态样式与 **Core DOM 挂载回调 + React JSX Portal** 双层块头/块尾定制插槽，完整适配 `block` / `classic` 双外壳与 React / Vanilla / Web Component 三端。

7. **TS 零 DOM + Go `pkg/kdoc` 同构确定性防篡改校验器**：
   - 在 `@docfabric/kdoc-tiptap/permissions` 与 `pkg/kdoc/permissions.go` 提供同构纯函数，由共享 JSON fixture 矩阵双向锁定；
   - 基于全树稳定 `blockId` 映射执行**规范化等价自身签名对比**（不连带子块内容）与**受保护兄弟块相对顺序判据**，完整核验 6 类权限违规及可选结构约束。

## Consequences

- **正面**：彻底保持 KDoc 领域无关与 `ADR-055` 契约兼容；一次补齐平铺分段容器、跨文档展开、单实例多文档复合编辑、细粒度前端总闸与跨语言后端防篡改闭环；为未来多人实时协同预留干净放行通道。
- **代价与维护边界**：
  - KDoc V1 Schema 新增 `section` 与 `documentInclude` 2 个节点，需同步执行 `kdoc-tiptap-codegen`、`api-codegen` 以及 `kdoc-renderer` / `kdoc-markdown` / `kdoc-diff` / `pkg/kdoc` 全量适配；
  - 全部 7 类可写 NodeView 与辅助命令需从全局 `view.editable` 迁移为逐块权限查询，须通过 plugins 权限版本戳控制局部刷新以防大文档性能退化。

## Alternatives Considered

1. **将权限字段持久化写入 KDoc JSON 节点属性**：被否决。同一文档在不同用户/角色/签出态下权限视图不同，写入正文会导致并发冲突并污染版本历史与 Diff。
2. **复用或修改现有 `documentRef` / `snippetRef` 承载跨文档展开**：被否决。与 `ADR-055` 强制 `documentRef.blockId` 非空及 `snippetRef` 强制正整数 `revision` 的冻结契约冲突。
3. **在编辑器内实现嵌套多 ProseMirror 实例进行跨文档原地编辑**：被否决。跨文档选区、撤销栈、连续编号、TOC、拖拽与未来协同复杂度过高，改走 Track 2 单实例 Compose/Decompose。
4. **6 个能力位全部等权向下透传**：被否决。会导致“需求不可删/不可移但内部正文可编辑”时误锁需求内部段落的增删改。
5. **直接把 `kdoc-diff` 的 `buildKdocDocumentDiff` 默认模式当作安全防篡改校验器**：被否决。其模糊相似度匹配与 ID 剥离会放过“删原只读块 + 建相似新块”的伪造行为，且无法在 Go 后端直接复用。

## Follow-ups

- 按 [实施计划](../plans/kdoc-block-permissions-and-composition-plan.md) 拆分为正式批次 [`P2-E37`](../issues/phase-2/README.md#p2-e37)（`P2-T178`～`P2-T183`，对应 S1～S6）；首票 [`P2-T178`](../issues/phase-2/P2-T178.md) 已标 `Ready` 待调度开工（交接提示词见 [`P2-T178-next-session.md`](../issues/handoffs/P2-T178-next-session.md)），其余保持 `Planned`，未经调度不自动开工。
