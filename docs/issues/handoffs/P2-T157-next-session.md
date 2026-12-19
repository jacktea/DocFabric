# P2-T157 下一会话启动交接 — 原生无损格式（`.dfpkg`）全闭环真实隔离栈联合验收与 `0013→0014` 升级演练

- 生成时间：2026-12-19
- 前置完成任务：[`P2-T156`](../phase-2/P2-T156.md)（**Done / `self_review_passed` 自审** · [`evidence/P2-T156.md`](../evidence/P2-T156.md)）
- 下一优先候选：[`P2-T157`](../phase-2/P2-T157.md)（当前保持 **`Planned`**，待用户明确授权后认领开工）
- 分支与基线：`codex/p2-t152-native-package-contracts`（已包含 `P2-T152`～`P2-T156` 全部本地提交，均未 `git push` / 合并主干 / 打 tag）

---

## 1. 当前进展摘要（`P2-T152`～`P2-T156` 已交付）

1. **契约与迁移（`P2-T152`）**：OpenAPI `0.105.0`（297 operations）、`packages/package-schema/`、迁移 `0014_native_package_transfer_jobs.sql`。
2. **纯 Go 编解码引擎（`P2-T153`）**：`backend/internal/transfer/nativepkg/` 安全 ZIP/膨胀比/规模/SHA-256 校验、KDoc 引用重映射、悬空链接降级、Snippet 内联展开。
3. **原生导出（`P2-T154`）**：单文档同步导出 `POST /documents/{id}/export`（`format=native_package`）与 Space/子树异步导出（`export_space_native`）。
4. **原生导入（`P2-T155`）**：统一预检、单文档覆盖（`If-Match` + `selectedLocales[]`）、已有 Space 导入、Project 级新建 Space 原子导入；All-or-Nothing + 失败补偿；`pnpm core:integration` `297/297` 全绿。
5. **Admin Web 五入口与 CLI（`P2-T156`）**：
   - Admin Web 五大入口（`DocumentExportMenu`、`ImportOverwriteModal`、`ExportSpaceModal`、`ImportSpaceWizardModal`、`SpaceListView` + `ImportNewSpaceModal`）、`TransferJobsDrawer`、`transferService`/fixture 与 `904` 条 admin-web 单测；
   - `docfabric` CLI：`doc export` / `doc import` / `space export` / `space import` 原生 `.dfpkg` 流式 I/O、`--wait`、`--yes`、退出码 `0..6` 与新增纯 Go 单测，零新外部依赖静态构建；
   - 作者 UI 文案已清除 `KDoc`/`AST`/`S3`/`RustFS`/`Schema`/`WorkingCopy`/`SHA-256` 等内部术语；未修改 `packages/kdoc-editor` / `packages/kdoc-diff`。

---

## 2. `P2-T157` 代码与契约锚点

| 锚点 | 用途说明 |
| :--- | :--- |
| [`docs/issues/phase-2/P2-T157.md`](../phase-2/P2-T157.md) | 需求 Goal / Acceptance Criteria（全 23 类 KDoc 块 + 多语言 + 资源全家桶往返、细分安全/权限矩阵、两轮真实隔离栈 E2E + axe + CLI + 升级演练） |
| [`docs/design/native-lossless-package-spec.md`](../../design/native-lossless-package-spec.md) | `.dfpkg` 完整格式、资源打包、导入导出状态与 CLI 规范 |
| [`docs/plans/native-lossless-package-plan.md`](../../plans/native-lossless-package-plan.md) | 实施计划与验收边界 |
| [`docs/issues/evidence/P2-T152.md`](../evidence/P2-T152.md)～[`P2-T156.md`](../evidence/P2-T156.md) | 前序交付证据与测试锚点 |
| [`backend/internal/transfer/nativepkg/`](../../../backend/internal/transfer/nativepkg/) | 流式编解码/重映射引擎与测试 |
| [`backend/internal/core/native_import_http.go`](../../../backend/internal/core/native_import_http.go) · [`native_import_preview.go`](../../../backend/internal/core/native_import_preview.go) · [`native_import_commit.go`](../../../backend/internal/core/native_import_commit.go) | 原生导入 HTTP/预检/原子提交 |
| [`backend/cmd/docfabric/native.go`](../../../backend/cmd/docfabric/native.go) | CLI 原生子命令与流式 I/O |
| [`apps/admin-web/src/components/transfer/`](../../../apps/admin-web/src/components/transfer/) | five entry points 与任务抽屉（P2-T157 若暴露真实缺陷需就地修复并补回归测试） |
| [`backend/internal/transfer/markdown/*`](../../../backend/internal/transfer/markdown/) | 工作区既有他人未提交修改，**严禁触碰或格式化** |

---

## 3. 非目标与安全边界

- **不重开历史 Gate**（`P2-EXIT` / `P8-EXIT`），不改服务端契约与迁移（除非验收暴露真实缺陷并遵循既有契约边界）。
- **不得触碰** `backend/internal/transfer/markdown/*` 既有他人未提交修改；不修改 `packages/kdoc-editor` / `packages/kdoc-diff`（除非验收缺陷明确需要并先说明）。
- **真实栈验收要求**：使用隔离 PostgreSQL 17.2 + RustFS + Meilisearch + 真实 Go `server`/`worker` + built `admin-web` + Playwright Chromium + `@axe-core/playwright` + `docfabric` CLI；连续两轮 E2E，1440/390 视口、axe 0 critical/serious、0 pageerror，覆盖权限/归档/篡改/失败补偿；不以 fixture/mock 代替真实集成。
- 所有 Go 命令前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 未经用户明确授权不执行 `git push`、合并主干、打 tag、部署或发布；仅本地提交。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作，当前分支为 codex/p2-t152-native-package-contracts（P2-T152～P2-T156 均已在本地分支完成并提交，未 push）。所有 Go 命令请使用 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local；请保留工作区既有他人未提交文件 backend/internal/transfer/markdown/* 切勿触碰。

请先阅读 AGENTS.md、docs/issues/registry.json、docs/issues/phase-2/P2-T157.md、docs/design/native-lossless-package-spec.md 与 docs/issues/handoffs/P2-T157-next-session.md：
1) 将 P2-T157 在 docs/issues/registry.json 中开放为 Ready 并认领开工（Status -> In Progress）。
2) 搭建真实隔离全栈环境（PostgreSQL 17.2 + RustFS + Meilisearch + 真实 Go server/worker + built admin-web + Playwright Chromium + @axe-core/playwright + docfabric CLI），完成 0001 空库与存量 0013→0014 升级演练（历史 transfer_jobs 零丢失）。
3) 执行 P2-T157 全要素无损往返（23 类 KDoc 块、4 类 Inline、9 类 Mark、嵌套容器、复杂表格、多语种、Folder labels、图片/附件、精确 drawingBlock/snippetRef、互链/引用、治理元数据与封面图）及细分安全/权限矩阵（子树、approved 过滤、单文档多语种 412、Space 包拦截、资源去重、slug 避让、断链/owner 告警、Editor 禁批 Snippet 与展开、归档导出/导入、Viewer 零泄露、篡改包拦截与失败零残留），并完成两轮真实隔离栈 E2E + axe 0 critical/serious + 0 pageerror + CLI 往返实操。
4) 若验收暴露真实缺陷就地修复并补回归测试；产出 docs/issues/evidence/P2-T157.md 与 docs/issues/handoffs/P2-E33-closeout-next-session.md，同步 P2-T157 Issue、registry.json、phase-2 README 与 STATUS.md 快照，完成全仓门禁后在本地提交（不 push/merge/tag）。
```
