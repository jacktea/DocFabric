# P2-T156 下一会话启动交接 — Admin-Web 五大交互入口接入与 `docfabric` CLI 原生导入导出子命令

- 生成时间：2026-12-19
- 前置完成任务：[`P2-T155`](../phase-2/P2-T155.md)（**Done / `self_review_passed` 自审** · [`evidence/P2-T155.md`](../evidence/P2-T155.md)）
- 下一优先候选：[`P2-T156`](../phase-2/P2-T156.md)（当前保持 **`Planned`**，待用户明确授权后认领开工）
- 分支与基线：`codex/p2-t152-native-package-contracts`（已包含 `P2-T152` 契约底座、`P2-T153` 纯 Go `.dfpkg` 引擎、`P2-T154` 导出全链路与 `P2-T155` 导入全链路，均仅本地提交、未执行 `git push`/合入主干/打 tag）

---

## 1. 当前进展摘要（后端 `.dfpkg` 全链路已交付）

1. **契约与迁移（`P2-T152`）**：OpenAPI `0.105.0`（297 operations，Go/TS Codegen 已生成）、`packages/package-schema/` 与迁移 `0014_native_package_transfer_jobs.sql`（扩展 `export_space_native`、`import_space_native`、`import_new_space_native`）。
2. **纯 Go 流式编解码引擎（`P2-T153`）**：`backend/internal/transfer/nativepkg/` 提供完整 ZIP 安全防线、膨胀比/规模限制、SHA-256 校验、KDoc 引用重映射、悬空链接降级与受控 Snippet 内联展开。
3. **原生导出全链路（`P2-T154`）**：单文档同步直出（`POST /documents/{id}/export`，`format: "native_package"`）与 Space/子树异步导出（`POST /spaces/{id}/export-jobs`，`export_space_native`）已通过真实 PG+RustFS 集成测试。
4. **原生导入全链路（`P2-T155`）**：
   - 统一预检、单文档覆盖（`If-Match` + 多语言 `selectedLocales[]`）、已有 Space 导入（兼容 Space 异步 `202` 与单文档同步 `201`）与 Project 级新建 Space 原子导入（仅 Project `Administrator`）全部就绪；
   - 三阶段 All-or-Nothing 事务 + 失败对象补偿清理已通过 `pnpm worker:smoke` 故障注入测试；
   - `pnpm core:integration` 全绿，**`LIVE_CONTRACT` 已恢复 `297/297` 零豁免全覆盖**。

---

## 2. 下一阶段（`P2-T156`）代码与契约锚点

| 锚点 | 用途说明 |
| :--- | :--- |
| [`docs/issues/phase-2/P2-T156.md`](../phase-2/P2-T156.md) | 需求 Goal / Scope / Non-goals / Acceptance Criteria |
| [`docs/design/native-lossless-package-spec.md`](../../design/native-lossless-package-spec.md)（§9、§10） | Admin Web 5 大交互入口状态矩阵与 `docfabric` CLI 原生命令规范 |
| [`api/openapi.yaml`](../../../api/openapi.yaml) | `previewProjectSpaceImport` / `commitProjectSpaceImport` 及扩展后的导入导出 schema |
| [`apps/admin-web/src/services/transferService.ts`](../../../apps/admin-web/src/services/transferService.ts) | 传输 API 调用封装（对接新端点与 `native_package` 格式） |
| [`apps/admin-web/src/fixtures/services/transferServiceFixture.ts`](../../../apps/admin-web/src/fixtures/services/transferServiceFixture.ts) | Demo/Fixture 模式 mock 数据补充 |
| [`apps/admin-web/src/components/transfer/DocumentExportMenu.tsx`](../../../apps/admin-web/src/components/transfer/DocumentExportMenu.tsx) | 入口 1：单文档原生 `.dfpkg` 导出菜单 |
| [`apps/admin-web/src/components/transfer/ImportOverwriteModal.tsx`](../../../apps/admin-web/src/components/transfer/ImportOverwriteModal.tsx) | 入口 2：编辑器单文档 `.dfpkg` 多语种预览对比、`If-Match` `412` 与缺失 Snippet 处理弹窗 |
| [`apps/admin-web/src/components/transfer/ExportSpaceModal.tsx`](../../../apps/admin-web/src/components/transfer/ExportSpaceModal.tsx) | 入口 3：Space/子树 `.dfpkg` 异步导出弹窗 |
| [`apps/admin-web/src/components/transfer/ImportSpaceWizardModal.tsx`](../../../apps/admin-web/src/components/transfer/ImportSpaceWizardModal.tsx) | 入口 4：已有 Space `.dfpkg` 导入向导（兼容单文档包） |
| [`apps/admin-web/src/components/spaces/SpaceListView.tsx`](../../../apps/admin-web/src/components/spaces/SpaceListView.tsx) | 入口 5：仅 Project `Administrator` 可见的「导入为新知识空间（`.dfpkg`）」按钮与两步确认弹窗 |
| [`apps/admin-web/src/components/transfer/TransferJobsDrawer.tsx`](../../../apps/admin-web/src/components/transfer/TransferJobsDrawer.tsx) | 新任务类型（`export_space_native` / `import_space_native` / `import_new_space_native`）中文文案与结果统计展示 |
| [`backend/cmd/docfabric/`](../../../backend/cmd/docfabric/main.go) | 纯 Go 标准库 CLI（`doc export` / `doc import` / `space export` / `space import` 原生 `.dfpkg` 流式子命令与退出码 `0..6`） |
| [`backend/internal/transfer/markdown/*`](../../../backend/internal/transfer/markdown/parse.go) | 工作区既有他人未提交修改，**严禁触碰或格式化** |

---

## 3. 非目标与安全边界

- **严禁**修改 `packages/kdoc-editor` 或 `packages/kdoc-diff` 核心编辑器包。
- **作者界面语言约束**：Admin Web UI 文案中**绝不能**出现 `KDoc`、`AST`、`S3`、`RustFS`、`Schema`、`WorkingCopy`、`SHA-256` 等内部技术词（统一使用「DocFabric 原生包（`.dfpkg`）」、「草稿/已发布核准版本」、「文档结构/资源依赖」等自然中文表达）。
- **角色与归档状态**：非 Project `Administrator` 隐藏「导入新空间」；`Viewer`/`Reviewer` 隐藏 Space 导入/导出；归档 Project/Space 禁用导入并提示原因（仍允许导出）。
- **CLI 约束**：`backend/cmd/docfabric/` 须保持纯 Go 标准库零新外部依赖静态构建，大包上传下载采用流式 HTTP I/O，遵循标准退出码 `0..6`。
- 运行所有 Go 命令必须携带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 未经用户明确调度不自动开启 `P2-T156`；保留工作区既有他人未提交的 `markdown/*` 文件，不执行 `git push`/合并/tag/发布。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作，当前分支为 codex/p2-t152-native-package-contracts（P2-T152、P2-T153、P2-T154、P2-T155 均已在本地分支完成并提交，未 push；pnpm core:integration 已恢复 297/297 全绿）。所有 Go 命令请使用 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local；请保留工作区既有他人未提交文件 backend/internal/transfer/markdown/* 切勿触碰。

请先阅读 AGENTS.md、docs/issues/registry.json、docs/issues/phase-2/P2-T156.md、docs/design/native-lossless-package-spec.md（§9、§10）与 docs/issues/handoffs/P2-T156-next-session.md：
1) 将 P2-T156 在 docs/issues/registry.json 中开放为 Ready 并认领开工（Status -> In Progress）。
2) 在 apps/admin-web/ 接入全部 5 个原生 .dfpkg 交互入口（DocumentExportMenu、ImportOverwriteModal、ExportSpaceModal、ImportSpaceWizardModal、SpaceListView「导入为新知识空间」）及 TransferJobsDrawer、transferService 与 fixture，确保按角色显隐、归档禁用、412/403/422 提示与键盘焦点闭环完整，且作者 UI 文案零内部技术术语（不出现 KDoc/AST/S3/RustFS/Schema/WorkingCopy/SHA-256），不改 packages/kdoc-editor 与 packages/kdoc-diff。
3) 在 backend/cmd/docfabric/ 保持纯 Go 标准库零新外部依赖静态构建，新增/扩展 doc export、doc import、space export、space import 的 .dfpkg 流式子命令（含 --wait、--yes 与退出码 0..6）。
4) 补齐前端组件/服务层单测与 CLI 单测，完成 pnpm --filter @docfabric/admin-web lint/test/build、go test -v -count=1 ./cmd/docfabric/... 与全仓验证后在本地提交。
```
