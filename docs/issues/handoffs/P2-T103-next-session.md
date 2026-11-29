# P2-T103 Handoff — next candidate

- 生成时间：2026-11-29
- 基线分支：`codex/document-import-export`（基于已快进合并 `codex/admin-workspace-layout` 的本地 `main` 创建）
- 下一待执行任务：**[`P2-T103`](../phase-2/P2-T103.md)**（文档导出契约与传输任务底座：OpenAPI `0.88.0` / 迁移 `0066`），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **本批次立项规划已落盘（`P2-E24` 阶段 1 导出 + `P2-E25` 阶段 2 导入）**：
  - 架构决策：[ADR-061 — 管理端文档导入导出体系](../../adr/ADR-061-document-import-export-and-typst-publishing.md)（Accepted）
  - 功能规格：[document-import-export-spec.md](../../design/document-import-export-spec.md)
  - 实施计划：[document-import-export-plan.md](../../plans/document-import-export-plan.md)
  - 任务体系：`P2-T103`（`Ready`）、`P2-T104`～`P2-T113`（`Planned`），已同步 `registry.json`、`phase-2/README.md`、`DEPENDENCIES.md`、`docs/adr/README.md` 与 `STATUS.md`。
- **当前契约基线（立项前零变更）**：OpenAPI `0.87.0`（[api/openapi.yaml](../../../api/openapi.yaml)），数据库迁移 `0001..0065`（[backend/migrations/manifest.json](../../../backend/migrations/manifest.json)）。

## 2. 关键设计与代码锚点

- **设计依据**：
  - [ADR-061](../../adr/ADR-061-document-import-export-and-typst-publishing.md) D1、D2、D3、D6
  - [document-import-export-spec.md](../../design/document-import-export-spec.md) §1、§2、§4
  - [document-import-export-plan.md](../../plans/document-import-export-plan.md) §2、§3
- **核心代码与合同锚点**：
  - 数据库迁移参考：[backend/migrations/0062_ai_foundation.sql](../../../backend/migrations/0062_ai_foundation.sql)（`ai_jobs` 表约束、索引、触发器风格）与 [backend/migrations/manifest.json](../../../backend/migrations/manifest.json)
  - OpenAPI 与协议规范：[api/openapi.yaml](../../../api/openapi.yaml)（当前 `0.87.0`，本任务升级至 `0.88.0`）、[api/PROTOCOL.md](../../../api/PROTOCOL.md)
  - 约束测试：`backend/migrations/constraints/` 与 `pnpm db:smoke`、`pnpm db:constraints`
  - 代码生成：`pnpm codegen` / `pnpm codegen:check`（同步 `backend/internal/coreapi/` 与 `packages/core-client/`）
  - 规范边界文档：[packages/kdoc-markdown/README.md](../../../packages/kdoc-markdown/README.md)

## 3. 非目标边界（Non-goals for P2-T103）

- 本任务（`P2-T103`）**仅负责**迁移 `0066_document_transfer_jobs.sql`、OpenAPI `0.88.0` + 协议 fixtures + Codegen + 最小 server 编译接线与 `packages/kdoc-markdown/README.md`。
- **不要提前实现** Markdown / OOXML `.docx` / Typst 转换引擎（归 `P2-T104` / `P2-T105`）、Core 完整导出业务与 Worker 消费者（归 `P2-T106`）、Admin-Web UI（归 `P2-T107`）或 `deploy/docker/backend.Dockerfile` 变更（归 `P2-T105`）。
- **不要提前添加**阶段 2 导入端点（归 `P2-T109` OpenAPI `0.89.0`），但 `document_transfer_jobs` 表须按计划预留 `direction`、`import_markdown_zip` 与 `preview_payload` 供阶段 2 零重复建表复用。
- 不得修改历史迁移 `0001`～`0065`；不向远端 `push`、不自动开启 `P2-T104`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T103 为 Ready 且前置依赖 P2-T079 / P2-T090 / P2-T102 均 Done）
2. docs/issues/phase-2/P2-T103.md 与 docs/issues/handoffs/P2-T103-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md、docs/design/document-import-export-spec.md（§1、§2、§4）与 docs/plans/document-import-export-plan.md（§2、§3）
4. api/openapi.yaml（基线 0.87.0）、backend/migrations/manifest.json（基线 0065）与 backend/migrations/0062_ai_foundation.sql

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T103「文档导出契约与传输任务底座（OpenAPI 0.88.0 / 迁移 0066）」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T103.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 新增前向迁移 backend/migrations/0066_document_transfer_jobs.sql（历史 0001..0065 零改动），注册至 manifest.json，并在 backend/migrations/constraints/ 补齐数据库约束校验测试；
3. 将 api/openapi.yaml 增量升级至 0.88.0（新增单篇同步导出、单篇 PDF 异步导出、整库/子树异步导出、任务列表/详情/取消/鉴权下载共 7 个操作及错误码/告警 Schema），同步 api/PROTOCOL.md、协议 fixtures、pnpm codegen 生成物及 backend/internal/server 最小编译接线；
4. 更新 packages/kdoc-markdown/README.md 说明前后端规范对齐边界；
5. 运行 `pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm lint && pnpm test && pnpm build` 确保全部退出码 0；
6. 按 Review → 自审 → Done 流程收口，同步 P2-T103 Execution Record、registry.json、docs/issues/evidence/P2-T103.md，并生成 P2-T104-next-session.md（保持 P2-T104 为 Ready 待授权，不自动开工、不提前实现转换引擎或修改 Dockerfile/admin-web、不 push）。
```
