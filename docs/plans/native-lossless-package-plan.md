# P2-E33 实施计划：DocFabric 原生无损导入导出格式（`.dfpkg`）

- 日期：2026-12-18
- Epic：`P2-E33`（Phase 2 退出后扩展，**不重开历史 `P2-EXIT` 或 `P8-EXIT` 判定**）
- 状态：**Planned — 状态以 [registry.json](../issues/registry.json) 为准（当前 `P2-T152`～`P2-T157` 全部为 `Planned`，待用户明确调度授权后开工）**
- 关联文档：[ADR-078](../adr/ADR-078-native-lossless-package-format.md) · [功能规格](../design/native-lossless-package-spec.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e33)

---

## 1. 任务拆解与依赖拓扑

将全链路拆解为 **6 个中等粒度、职责边界清晰的 Execution Issue**，兼顾前端/后端/契约的可独立验证性与迭代节奏：

```mermaid
flowchart LR
  T152["P2-T152 契约底座<br/>package-schema + OpenAPI 0.105.0 + 迁移 0014"] --> T153["P2-T153 纯 Go .dfpkg 引擎<br/>流式编解码 / SHA-256 / 重映射"]
  T152 --> T154["P2-T154 导出全链路<br/>单篇同步 + Space/子树异步"]
  T153 --> T154
  T152 --> T155["P2-T155 导入全链路<br/>预检 + 覆盖 + 已有/新 Space 原子提交"]
  T153 --> T155
  T154 --> T156["P2-T156 Admin-Web 5 入口<br/>+ docfabric CLI 命令"]
  T155 --> T156
  T156 --> T157["P2-T157 真实隔离全栈联合验收<br/>+ 0013→0014 升级演练"]
```

- **串联基石**：`P2-T152`（契约与迁移）→ `P2-T153`（纯 Go `.dfpkg` 编解码与重映射内核）。
- **双轨并行段**：`P2-T153` 完成后，导出链路（`P2-T154`）与导入链路（`P2-T155`）可并行开发与集成验证。
- **端到端触点与验收**：`P2-T156` 收口 Admin Web 5 大入口与 CLI 命令，最后由 `P2-T157` 执行真实隔离全栈两轮端到端验收与存量库无损升级演练。

---

## 2. 数据库前向迁移草案（`backend/migrations/0014_native_package_transfer_jobs.sql`）

> 历史迁移 `0001`～`0013` 保持逐字节不变。正式 SQL 在 `P2-T152` 落地，并纳入 `backend/migrations/manifest.json`，通过 `pnpm db:smoke` 与 `pnpm db:constraints` 核验。

`document_transfer_jobs.space_id` 本身已定义为可空（`ON DELETE SET NULL`），因此导入新建 Space 任务（入队时目标 `space_id` 尚不存在）无需修改列定义，仅需前向扩展两项 `CHECK` 约束：

```sql
ALTER TABLE public.document_transfer_jobs
  DROP CONSTRAINT document_transfer_jobs_job_type_check,
  ADD CONSTRAINT document_transfer_jobs_job_type_check CHECK (
    job_type = ANY (ARRAY[
      'export_document_pdf'::text,
      'export_space_pdf'::text,
      'export_space_docx_zip'::text,
      'export_space_markdown_zip'::text,
      'export_space_epub'::text,
      'export_space_native'::text,
      'import_markdown_zip'::text,
      'import_space_native'::text,
      'import_new_space_native'::text
    ])
  );

ALTER TABLE public.document_transfer_jobs
  DROP CONSTRAINT document_transfer_jobs_direction_type_check,
  ADD CONSTRAINT document_transfer_jobs_direction_type_check CHECK (
    (
      direction = 'export'::text
      AND job_type = ANY (ARRAY[
        'export_document_pdf'::text,
        'export_space_pdf'::text,
        'export_space_docx_zip'::text,
        'export_space_markdown_zip'::text,
        'export_space_epub'::text,
        'export_space_native'::text
      ])
    )
    OR (
      direction = 'import'::text
      AND job_type = ANY (ARRAY[
        'import_markdown_zip'::text,
        'import_space_native'::text,
        'import_new_space_native'::text
      ])
    )
  );
```

---

## 3. OpenAPI `0.105.0` 与 `packages/package-schema` 演进规划

- **新增正式契约包**：`packages/package-schema/`（包含 `manifest.schema.json`、`space.schema.json`、`document.schema.json`、`variant.schema.json`、`resources.schema.json`、正反例 `fixtures/cases.json` 及 TS/Go 双向校验接入 `pnpm validate-contracts`）。
- **OpenAPI `0.104.0` → `0.105.0`（全部向后兼容增量，归 `P2-T152`）**：
  - 扩展 `POST /api/v1/documents/{documentId}/export`、`POST /api/v1/spaces/{spaceId}/export-jobs` 支持 `format: "native_package"` 与 `locales[]`；
  - 扩展 `POST /api/v1/spaces/{spaceId}/import/preview`、`/commit` 及 `POST /api/v1/documents/{documentId}/import/preview`、`/apply` 支持 `"native_package"`（含多语言勾选、`snippetFallbackMode`、原生包预检统计与结构化告警码）；
  - 新增 `POST /api/v1/projects/{projectId}/spaces/import/preview` 与 `POST /api/v1/projects/{projectId}/spaces/import/commit`（仅限 Project `Administrator` 导入新 Space）；
  - 同步运行 `pnpm codegen && pnpm codegen:check` 生成 Go 服务端模型与 TypeScript 客户端类型。

---

## 4. Issue 拆解汇总表

| Issue ID | 标题 | 核心模块边界 | 主要交付物 | 依赖 | 主要验证门禁 |
| --- | --- | --- | --- | --- | --- |
| [**P2-T152**](../issues/phase-2/P2-T152.md) | 原生包契约底座：`packages/package-schema`、OpenAPI `0.105.0` 与迁移 `0014` | `packages/package-schema`、`api/openapi.yaml`、`backend/migrations/`、`tools/codegen` | `.dfpkg` JSON Schema + fixtures、OpenAPI `0.105.0` + Codegen、迁移 `0014` | `P2-T151`（Done） | `validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints` |
| [**P2-T153**](../issues/phase-2/P2-T153.md) | 纯 Go `.dfpkg` 流式编解码引擎与引用重映射内核 | `backend/internal/transfer/nativepkg/`、`backend/internal/kdoc/` | 流式 Writer/Reader、SHA-256 强制校验、ZIP Bomb 防线、ID 重映射/slug 避让、`documentLink` 降级与 Snippet 展开器 | `P2-T152` | `go test -count=1 ./internal/transfer/...`、全 23 块零损往返与篡改拒绝单测 |
| [**P2-T154**](../issues/phase-2/P2-T154.md) | Core 与 Worker 原生包导出链路（单文档同步 + Space/子树异步） | `backend/internal/core/`、`backend/internal/worker/` | 单篇同步导出 `.dfpkg`、`export_space_native` 异步作业、Assets/Drawings/Snippets 依赖收集器、权限零泄露裁剪 | `P2-T152`、`P2-T153` | `core:integration`、`go test ./internal/worker/...`、权限/归档可读/`approved` 过滤测试 |
| [**P2-T155**](../issues/phase-2/P2-T155.md) | Core 与 Worker 原生包导入链路（预检、单文档覆盖、已有/新 Space 原子导入） | `backend/internal/core/`、`backend/internal/worker/` | 原生包预检服务、单文档 `If-Match` 多语言覆盖、`import_space_native` & `import_new_space_native`、两遍对象预上传 + 单事务原子提交与回滚清理 | `P2-T152`、`P2-T153` | `core:integration`、`go test ./internal/worker/...`、403/409/412/422、Snippet 权控与故障注入零残留测试 |
| [**P2-T156**](../issues/phase-2/P2-T156.md) | Admin-Web 五大交互入口接入与 `docfabric` CLI 原生导入导出子命令 | `apps/admin-web/`、`backend/cmd/docfabric/` | 编辑器导出/覆盖、Space 导出/导入、Project 导入新空间 + `<TransferJobsDrawer>`；CLI `doc`/`space` 原生导入导出子命令 | `P2-T154`、`P2-T155` | `admin-web` lint/test/build（键盘焦点/状态矩阵）、`go test ./cmd/docfabric/...` |
| [**P2-T157**](../issues/phase-2/P2-T157.md) | 原生无损格式（`.dfpkg`）全闭环真实隔离栈联合验收与 `0013→0014` 升级演练 | 全栈端到端验证、`docs/issues/evidence/`、`docs/issues/handoffs/` | `0013→0014` 无损升级、全 23 块跨项目无损往返、多语言覆盖、RBAC/防篡改/故障回滚、两轮 Chromium + axe + CLI 验收 | `P2-T156` | 两轮真实隔离栈 E2E、`axe` 0 critical·serious、根全项门禁 exit `0` |

---

## 5. 关键风险、不变量守卫与执行约束

1. **ACL 锁顺序与短事务红线**：Worker/Core 导入新建 Space 与批量创建 Document 时，必须严格遵守既有锁顺序（`organizations -> projects -> resources`），且遵循 `ADR-074` **先在事务外上传新 blob、再在单事务权威写库、失败后最佳努力清理新对象键**。
2. **`document_transfer_jobs` 并发安全**：预检暂存键 `transfer/imports/...` 清理窗口为 `1h`，导入完成或取消后保留结果摘要但及时清理暂存压缩包。
3. **Go 工具链固定前缀**：本机运行 Go 命令统一使用 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
4. **交付纪律**：未经用户明确调度不得自动启动执行；执行过程中保留已有工作区修改，不自动合并主干、推送远端（push）、打 tag 或发布。
