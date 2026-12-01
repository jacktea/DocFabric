# P2-T117 Handoff — `@docfabric/kdoc-editor` 划词与整块批注锚定引擎及高亮视图层

- 生成时间：2026-12-01
- 基线分支：`codex/document-annotations`（基于 `origin/main@017f33ff`；已完成 `P2-T115` 契约/迁移底座与 `P2-T116` Core 12 操作运行时与全量 `257/257` 实栈抓包验证）
- 下一待执行任务：**[`P2-T117`](../phase-2/P2-T117.md)**（`@docfabric/kdoc-editor` 划词与整块批注锚定引擎及高亮视图层），在 [registry.json](../registry.json) 处于 **`Ready`**，等待新会话用户授权启动（注：`P2-T116` 已 Done，完成 `P2-T117` 后将同步解锁 [`P2-T118`](../phase-2/P2-T118.md)）。

## 1. 当前进度摘要

| 交付                     | 事实                                                                                                                                                                                                                                         |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 契约与迁移（`P2-T115`）  | OpenAPI **`0.92.0` / 257 操作 / 831 contract cases / 1893 protocol entries / 51 sequences**；迁移 **`0068_document_annotations.sql`**（68 迁移 / 137 表 / 42 `z_core_change`）                                                               |
| Core 运行时（`P2-T116`） | `backend/internal/core/document_annotations.go` 已完整实现全部 12 个操作并接入 `projects_http.go`；`pnpm core:integration` 删除全部 `runtimePendingOperations` 豁免，**3956 条真实 HTTP 响应覆盖 257/257 声明操作**；零 `outbox_events` 污染 |
| 证据链                   | [P2-T115 证据](../evidence/P2-T115.md) · [P2-T116 证据](../evidence/P2-T116.md)                                                                                                                                                              |

## 2. 关键代码与契约锚点

1. **共享类型锚点（`packages/core-client/src/schema.gen.ts`）**：
   - `DocumentAnnotationAnchor`（`DocumentAnnotationTextRangeAnchor`：`kind: "text_range"`、`startBlockId`、`endBlockId`、`exactText`（1..1000）、`prefix`/`suffix`（0..64）、`startOffset`/`endOffset`（≥0）；`DocumentAnnotationBlockAnchor`：`kind: "block"`、`blockId`、`blockType`、`excerpt`（0..200））。
   - `DocumentAnnotationThread` / `DocumentAnnotationThreadStatus`（`open` | `resolved`）。
2. **编辑器现有视图插件与上下文气泡参考（`packages/kdoc-editor/src/`）**：
   - `packages/kdoc-editor/src/core/blockHighlight.ts`：纯 View 层 ProseMirror `Decoration.node` / `Decoration.inline` 状态管理模式（不写入 KDoc JSON，交易显式设置 `addToHistory: false` 避免污染 `Ctrl/Cmd+Z` 撤销栈）。
   - `packages/kdoc-editor/src/core/bubbleContext.ts`：气泡上下文分发纯逻辑；需要在非空文本选区增加「批注」动作入口（包括 `editable=false` 只读态/Viewer 模式下仅展示「批注」轻量气泡）。
   - `packages/kdoc-editor/src/core/blockRail.ts`、`blockMenu.ts`、`styles.css`、`theme.css`、`react/KdocEditor.tsx`、`react/chrome/`：整块批注触发回调、受控属性（`annotations`、`activeAnnotationThreadId`、`onRequestCreateAnnotation`、`onSelectAnnotationThreads`、`onAnnotationAnchorsResolved`）以及浅/深双模式 WCAG AA 高亮 CSS Token。
3. **三级重定位语义（[ADR-062](../../adr/ADR-062-document-inline-annotations-and-comments.md) D1 · [document-annotations-spec.md](../../design/document-annotations-spec.md) §2）**：
   - `block` 锚点：按 `node.attrs.id === anchor.blockId` 精确查找块，缺失即 `detached`。
   - `text_range` 锚点：支持单块与跨段（`\n` 拼接、UTF-16 码元偏移）；**L1** 块 ID + 偏移区间精确匹配 `exactText` → **L2** W3C `prefix + exactText + suffix` 上下文滑窗重匹配并按 `|candidateStart - startOffset|` 最近距离消歧 → **L3** `detached`（「原文已变更」）降级（不渲染错误高亮）。

## 3. 非目标边界（`P2-T117`）

- 不修改 `packages/kdoc-schema/schema.json` 或 `packages/kdoc-tiptap` 序列化协议；
- 不修改 `backend/`、`api/openapi.yaml` 或数据库迁移；
- 不在 `@docfabric/kdoc-editor` 内直接发起 HTTP 请求，也不实现 `apps/admin-web` 业务侧栏与收件箱抽屉（归 `P2-T118`/`P2-T119`）；
- 未经用户明确指令不 `git push`、不合并 `main`、不自动开始 `P2-T118`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T117 为 Ready，依赖 P2-T115 已 Done，且 P2-T116 已 Done）
2. docs/issues/phase-2/P2-T117.md 与 docs/issues/handoffs/P2-T117-next-session.md
3. docs/adr/ADR-062-document-inline-annotations-and-comments.md（D1）、docs/design/document-annotations-spec.md（§2、§4.1、§4.2）
4. packages/core-client/src/schema.gen.ts（DocumentAnnotationAnchor / DocumentAnnotationThread）、packages/kdoc-editor/src/core/blockHighlight.ts、packages/kdoc-editor/src/core/bubbleContext.ts、packages/kdoc-editor/src/core/blockRail.ts、packages/kdoc-editor/src/core/blockMenu.ts、packages/kdoc-editor/src/react/KdocEditor.tsx

请在分支 codex/document-annotations 上正式认领并执行 P2-T117（@docfabric/kdoc-editor 划词与整块批注锚定引擎及高亮视图层）：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T117.md 状态更新为 In Progress，登记 Owner 与基线；
2. 新增 packages/kdoc-editor/src/core/annotationAnchor.ts：实现纯函数 extractAnnotationAnchorFromSelection（单块/跨段 text_range、1000 字符边界、64 字符 prefix/suffix、UTF-16 偏移与全非文本原子块 block 锚点）与 resolveAnnotationAnchors（L1 精确偏移 -> L2 W3C 上下文滑窗+最近偏移消歧 -> L3 detached 降级与正文文档序排序）；
3. 新增 packages/kdoc-editor/src/core/annotationHighlight.ts：复用 blockHighlight.ts 纯 View 层 ProseMirror Plugin 模式渲染未解决/重叠/激活/临时聚焦已解决高亮 Decoration，显式设置 addToHistory: false 确保零 KDoc 写入、零撤销栈污染、零 onUpdate 脏标志，并支持正文点击命中单条/多条重叠线程；
4. 扩展气泡上下文（含 editable=false 只读/Viewer 轻量划词「批注」气泡）、BlockRail/块菜单/图片附件/代码块/表格「添加批注」入口、React KdocEditor 受控回调属性与浅/深模式 WCAG AA 高亮样式；
5. 补全 Vitest 单测（覆盖单块/跨段/代码块/表格/原子块/前置多次编辑飘移/多重复消歧/块删失锚/editable=false/零撤销栈污染），运行 pnpm --filter @docfabric/kdoc-editor lint && pnpm --filter @docfabric/kdoc-editor test && pnpm --filter @docfabric/kdoc-editor build 与根级 pnpm lint && pnpm test && pnpm build（注意本地 Go 1.25.5 + GOTOOLCHAIN=local）全部 exit 0；
6. 按 Review -> 自审 -> Done 收口，留存 docs/issues/evidence/P2-T117.md 与下一项交接文件 docs/issues/handoffs/P2-T118-next-session.md，同步更新 P2-T117 Execution Record 与 registry.json（并将 P2-T118 置为 Ready）。
```
