# Next Session Handoff — P2-T131

- **目标任务**：[P2-T131 — 嵌套容器块全闭环真实隔离栈联合验收](../phase-2/P2-T131.md)
- **所属 Epic**：`P2-E28`（[Phase 2 README](../phase-2/README.md#p2-e28)）
- **当前状态**：`Ready`（前置依赖 `P2-T129` 与 `P2-T130` 均已 `Done` / `self_review_passed`；工作分支 `codex/nested-container-blocks`，本地提交未 push）
- **参考契约与设计**：
  - [ADR-065](../../adr/ADR-065-nested-container-blocks-authoring-and-export.md)
  - [nested-container-blocks-spec.md](../../design/nested-container-blocks-spec.md)
  - [nested-container-blocks-plan.md](../../plans/nested-container-blocks-plan.md)
  - 既有全栈验收脚本参考：[P2-T126-acceptance.mjs](../evidence/P2-T126-acceptance.mjs) · [P2-T129-browser.mjs](../evidence/P2-T129-browser.mjs)

## 1. 当前进度摘要

- `P2-T127`（已 Done）：`packages/kdoc-schema/fixtures/` 127 项共享正反矩阵与 TS/Tiptap/Go 三端写时嵌套校验闭环（[P2-T127 证据](../evidence/P2-T127.md)）。
- `P2-T128`（已 Done）：`@docfabric/kdoc-editor` 零 DOM `nestingPolicy.ts`、任意深度插删与保底删表单步撤销、容器内双轨 `+`/手柄组件 `NestedBlockHandles.tsx` 与视图锚点高亮（[P2-T128 证据](../evidence/P2-T128.md)）。
- `P2-T129`（已 Done）：统一 DOM 可见性守卫 `domVisibility.ts`、折叠/切页浮层即时清理、容器内表格导轨防碰撞、`kdoc-editor`/`kdoc-renderer`/`site-renderer` 直接子代 Tabs 作用域、`.kdoc-table-scroll` 键盘可达（`tabindex="0"`）与 Playwright 28 组全矩阵回归（[P2-T129 证据](../evidence/P2-T129.md)）。
- `P2-T130`（刚完成）：共享嵌套矩阵 `backend/internal/transfer/nestedfixture/`、统一导入归一化 `transfer/nesting_normalize.go`、DOCX `availWidthTwips` + `<w:tc>` 尾 `<w:p/>` 守卫 + 嵌套表展平、Typst `inTableCell` 防 `outline()` 污染 + `#df-nested-media` + 离线 `docfabric-worker`（`--network none`）5 页/10 页多页长表实测、Markdown 嵌套导出与 Space ZIP 往返对齐、EPUB 嵌套 CSS 与合法 XHTML；`go test ./internal/transfer/... ./internal/kdoc/...`、`pnpm worker:smoke` 及根级 `validate-contracts`/`codegen:check`/`lint`/`test`/`build` 全部 exit `0`（[P2-T130 证据](../evidence/P2-T130.md)）。

## 2. P2-T131 代码与验收锚点

- **交付文件**：
  - `docs/issues/evidence/P2-T131-acceptance.mjs`
  - `docs/issues/evidence/P2-T131-report.json`
  - `docs/issues/evidence/P2-T131.md`
  - 批次收口文档同步：`docs/issues/registry.json`、`docs/issues/phase-2/README.md`、`docs/issues/DEPENDENCIES.md`、`docs/design/nested-container-blocks-spec.md`、`docs/plans/nested-container-blocks-plan.md`、`STATUS.md` 与 `docs/issues/handoffs/P2-E28-closeout-next-session.md`
- **六组真实隔离栈端到端验收场景（连续两轮全绿，0 fail / 0 unverified / 0 pageerror）**：
  - **S1 写时校验与存量兼容**：Core API 提交 `nested_table`/`nested_tabs`/深度 4 草稿返回 `422`；合法嵌套矩阵保存 `200`、提审批准 `200`；既有历史快照回滚与只读查看零破坏。
  - **S2 编辑器容器内可视化新增与安全删改（Document / Snippet / FAQ）**：真浏览器展开 `details` 与 `tabs`，用容器内局部 `+` 插入表格/图片/代码块/列表；`tableCell` 内隐藏「表格」、`tabs` 内隐藏「标签页」；删掉 `details` 内唯一表格后自动保底空段落并支持 `Cmd/Ctrl+Z` 一步还原；粘贴嵌套表格自动展平且保存 `200`。
  - **S3 折叠与切页零浮层泄露回归**：`details` 折叠与 `tabs` 切页后移过原坐标区域 DOM 中 `.table-insert-guide-container` 与 `.table-pop-toolbar` 计数均为 `0`，展开/切回后立即恢复。
  - **S4 四格式导出与往返导入验真**：单篇 MD ZIP、OOXML `.docx`（逐 `<w:tc>` 校验尾 `<w:p>` 与嵌套宽度）、离线 `docfabric-worker` Typst PDF（有效多页且表格内标题未进大纲）、EPUB（合法 XHTML），以及整 Space MD ZIP 导出→导入新 Space 往返全部合法入库（无 `422`）。
  - **S5 发布激活与读者端 5 模板渲染/无障碍**：构建激活 Publication V3，在真实 `site-renderer` 遍历 5 模板 × 明暗双主题 × `1440×900` / `390×844`，实测折叠块/页签切换/表格横向滚动/灯箱/锚点跳转、0 横向溢出与 `@axe-core/playwright` 0 critical/serious。
  - **S6 既有核心链路回归与安全边界**：对嵌套容器文本/嵌套块发起批注且 13 类产物零污染、AI 翻译结构保护、只读 `viewer` 与归档 Space 冻结边界、以及根级全量门禁（`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`、`worker:smoke`、`lint`、`test`、`build`）。

## 3. 非目标边界（Non-goals）

- 不在 `P2-T131` 提前实现 P1（传统富文本交互模式与可嵌入组件）或 Yjs 实时协同（`P9-E01`）；仅修复验收中真实暴露的 `P2-E28` 缺陷并补充回归测试。
- 不执行未授权的 `git push` 或远端发布。

## 4. 下一会话启动提示词（可直接复制）

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T131（嵌套容器块全闭环真实隔离栈联合验收）及 P2-E28 批次收口。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T131-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T131.md
- 参考验收脚手架：docs/issues/evidence/P2-T126-acceptance.mjs、docs/issues/evidence/P2-T129-browser.mjs
- 架构与规格：docs/adr/ADR-065-nested-container-blocks-authoring-and-export.md、docs/design/nested-container-blocks-spec.md、docs/plans/nested-container-blocks-plan.md

执行要求：
1. 继续在本地分支 codex/nested-container-blocks 上工作（不要 push）。
2. 在一次性真实隔离全栈（PostgreSQL 17.2 + RustFS + Meilisearch + 真实 Go Core + 离线 Typst docfabric-worker 镜像 + 多站点 site-renderer + 生产 admin-web + Playwright Chromium / @axe-core/playwright）编写并连续两轮运行 docs/issues/evidence/P2-T131-acceptance.mjs，产出 P2-T131-report.json 与 P2-T131.md，确保 S1～S6 全部 PASS（0 fail / 0 unverified / 0 pageerror / axe 0 critical·serious）。
3. 若验收暴露 P2-E28 真实缺陷，执行最小修复并补充回归测试后重新连续两轮全绿验收。
4. 运行根级全量门禁（PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）：pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build。
5. 自审并完成 P2-E28 批次收口同步：更新 P2-T131 Execution Record、registry.json、phase-2/README.md、DEPENDENCIES.md、nested-container-blocks-spec.md、nested-container-blocks-plan.md 与 STATUS.md 快照，生成 docs/issues/handoffs/P2-E28-closeout-next-session.md（指引合并/push 与后续 P1 传统富文本模式立项）后本地提交（不要 push）。
```
