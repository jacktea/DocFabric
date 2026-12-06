# 嵌套容器块交互闭环、规则约束与全链路导出 — 实施计划

- 日期：2026-12-06
- 状态：**Done（2026-12-06 `P2-T127`～`P2-T131` 全部 `Done` / `self_review_passed`（自审），分支 `codex/nested-container-blocks` 本地已收口，零 OpenAPI/零迁移变更；联合验收证据 [`P2-T131.md`](../issues/evidence/P2-T131.md) · 交接 [`P2-E28-closeout-next-session.md`](../issues/handoffs/P2-E28-closeout-next-session.md)）**
- 关联文档：[ADR-065](../adr/ADR-065-nested-container-blocks-authoring-and-export.md) · [功能规格](../design/nested-container-blocks-spec.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e28) · [首项交接](../issues/handoffs/P2-T127-next-session.md)
- 拟定批次：**`P2-E28`（`P2-T127`～`P2-T131`，共 5 个 Issue）**

---

## 1. 交付拓扑与依赖 DAG

```text
P2-T126（Done）
  └──▶ P2-T127（嵌套约束契约与三端写时语义校验：fixtures / kdoc-validator / kdoc-tiptap / backend/internal/kdoc）
         ├──▶ P2-T128（@docfabric/kdoc-editor 嵌套交互内核：nestingPolicy / 容器内 + 与子块菜单 / 任意深度插入删块删表 / 粘贴拖放防线）
         │      └──▶ P2-T129（嵌套浮层可见性隔离与双端样式治理：根治折叠 details 表格 handler 泄露 / 容器内表格导轨适配 / kdoc-renderer 与 5 模板）
         └──▶ P2-T130（全格式导出与往返导入嵌套对齐：DOCX 可用宽与 OOXML 合法性 / Typst 跨页表与防目录污染 / Markdown 导出与解析 / EPUB）
                └──▶ P2-T131（嵌套容器块全闭环真实隔离栈联合验收：三端编辑器 + 导出往返 + 读者端 5 模板 × 明暗 × 1440/390 + axe 0）
```

> **说明**：
> - `P2-T128` 与 `P2-T130` 在 `P2-T127` 完成后在架构上彼此独立（前端编辑器内核 vs 后端导出导入引擎），可按顺序串行交付（推荐 `T127 → T128 → T129 → T130 → T131`）以便每次保持干净验证基线。
> - **分支建议**：正式授权启动 `P2-T127` 时，基于 `main`（当前 `v1.0.1` / `674a7eff` 或用户指定的最新基线）新建特性分支 `codex/nested-container-blocks`，全批次收口验收后再由用户决定合并与推送。
> - **零 OpenAPI / 零迁移变更**：全批次保持 OpenAPI `0.95.0`（266 操作）与数据库迁移 `0002`（140 表）不变。

---

## 2. Issue 拆解汇总（`P2-E28`）

| Issue ID | 标题 | 核心交付物 | 主要验证门禁 |
| :--- | :--- | :--- | :--- |
| **`P2-T127`** | 嵌套容器块写时语义约束与三端一致性校验（`table`/`tabs` 禁令 + 深度上限 3） | `packages/kdoc-schema/fixtures/` 正反用例矩阵、`scripts/kdoc-validator.mjs`、`packages/kdoc-tiptap/src/index.ts`、`backend/internal/kdoc/kdoc.go`（`Validate` 拦截、`ValidateIntegrity` 保持历史兼容） | `pnpm validate-contracts`、`pnpm codegen:check`、`kdoc-validator.test.mjs`、`packages/kdoc-tiptap` 单测、`go test ./internal/kdoc/...` |
| **`P2-T128`** | `@docfabric/kdoc-editor` 嵌套交互内核重构（容器内 `+`/子块操作、任意深度插入删块与防线） | `src/core/nestingPolicy.ts`、`blockInsert.ts` / `blockMenu.ts` / `tableCommands.ts` / `blockTransform.ts` / `clipboardPaste.ts` / `dragReorder.ts` / `snippetCopy.ts` 深度感知改造、容器内局部 `+` 与子块菜单 UI | `packages/kdoc-editor` 全量单测（含新增嵌套交互/安全删表/粘贴展平/撤销回归）、`apps/admin-web` 单测、根 `lint`/`test`/`build` |
| **`P2-T129`** | 嵌套浮层可见性隔离与编辑器/读者端样式作用域治理 | 共享 DOM 可见性守卫、`TableInsertGuide.tsx` / `TablePopToolbar.tsx` / `DetailsNodeView` / `TabsNodeView` 折叠与切页即时清理、容器内表格导轨紧凑布局、`kdoc-editor`/`kdoc-renderer`/`site-renderer` `:scope >` 与嵌套排版样式 | `kdoc-editor` / `kdoc-renderer` / `site-renderer` / `admin-web` 单测与构建、Playwright 折叠/切页/嵌套表格回归与明暗双主题检查 |
| **`P2-T130`** | 全格式导出（DOCX / Typst PDF / Markdown / EPUB）与往返导入嵌套对齐 | `transfer/docx/` `availWidthTwips` 传递 + `<w:tc>` 尾 `<w:p/>` 守卫 + 嵌套表导入展平、`transfer/typst/` 单元格标题防 TOC 污染 + 容器内图/表安全排版、`transfer/markdown/` 嵌套导出与解析对齐、`transfer/epub/` 嵌套 CSS | Go `transfer/...` 全量嵌套矩阵单测、离线 `docfabric-worker` Typst PDF 真实编译验证、OOXML/MD 往返校验 |
| **`P2-T131`** | 嵌套容器块全闭环真实隔离栈联合验收（三类编辑器、导出往返与读者端 5 模板） | 可复现验收脚本 `docs/issues/evidence/P2-T131-acceptance.mjs`、机读报告 `P2-T131-report.json` 与证据 `P2-T131.md`（连续两轮隔离栈全绿、Doc/Snippet/FAQ、折叠/切页/表格交互、四格式导出与 MD ZIP 往返、5 模板 × 明暗 × 1440/390 + `axe 0`） | 连续两轮真实全栈 E2E、`axe 0 critical/serious`、根全量门禁全 `0` |

---

## 3. 与后续方向（P1 传统富文本模式）的架构衔接要求

为避免下一阶段（P1：传统富文本交互模式 + 可嵌入跨框架/React 输入组件，支持 JSON/HTML 导出与降级回填、外部图片 URL/Base64 与统一外部资源接口）出现重复开发或返工，本批次在 `P2-T128` / `P2-T129` 实施时需遵守以下轻量化边界：

1. **核心命令零 Chrome 耦合**：`nestingPolicy.ts`、任意深度插块/删块/删表命令与浮层可见性守卫全部落在 `packages/kdoc-editor/src/core/`，不依赖现代左侧块轨 UI，确保未来 `ClassicToolbar` 可直接调用同一套命令。
2. **禁止继续无序膨胀 `KdocEditor.tsx`**：容器内局部块操作与嵌套菜单交互抽离为独立子组件（如 `packages/kdoc-editor/src/react/chrome/NestedBlockToolbar.tsx` 或扩展 `BlockHandleMenu.tsx`），为 P1 拆分 `BlockEditorShell` / `ClassicEditorShell` 保持清晰边界。
3. **尊重 `check-ui-boundaries.mjs`**：若涉及 `apps/admin-web` 新增或调整组件，遵循 `@docfabric/ui` 原语规范并同步清单。

---

## 4. 关键风险与缓解措施

| 风险 | 影响 | 缓解措施 |
| :--- | :--- | :--- |
| 历史 fixture 或存量测试文档中偶然存在深度 > 3 结构容器或嵌套表 | `P2-T127` 导致既有测试失败 | 在 `P2-T127` 落地前先全仓扫描 `packages/kdoc-schema/fixtures/`、`apps/*/src/fixtures/` 与 Go/TS 测试用例；历史只读链路走 `ValidateIntegrity` 不拦截 |
| 容器内局部块手柄与顶层块手柄同时命中或互抢 hover/点击事件 | 鼠标移动抖动、误删外层容器 | 明确互斥规则：悬停在展开容器内部子块时优先高亮该子块并区分内外视觉层级；容器内手柄位于容器内部区域，顶层手柄固定在 `.editor-page` 左外缘 gutter |
| `prosemirror-tables` 在容器内删除表格或选中单元格时破坏 `block+` | 删表报错或连带删掉 `details`/`callout` | 用自定义 `removeTable` 单事务替换直接 `deleteTable`，删除前检查父容器 `childCount === 1`，单事务原地替换为新 `paragraph` 并复位选区 |
| Word 打开导出 `.docx` 时对嵌套 `<w:tbl>` 末尾缺 `<w:p/>` 或列宽溢出敏感 | Word 提示“无法读取内容”或排版错乱 | 在 `docx_test.go` 新增 XML 结构断言（每个 `<w:tc>` 最后子节点必须是 `<w:p>`，且内层表格/图片宽度严格 `<= tcWidth`） |
| Typst 离线编译遇到单元格内 `#df-figure` 或超长嵌套表分页失败 | Worker 导出 PDF 任务失败 | 在 `P2-T130` 构造覆盖全部嵌套组合的真实文档并用离线 `docfabric-worker` 镜像（`--network none`）实际编译验真 |
