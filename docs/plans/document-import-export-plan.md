# 管理端文档导入导出（Markdown / Word `.docx` / Typst PDF）— 实施计划

- 日期：2026-11-29
- 状态：**Done — 已完成 `/grill-me` 拍板与 `/plan` 批准立项（2026-11-29）。阶段 1 `P2-E24`（`P2-T103`～`P2-T108`）已全数收口并完成真实栈联合验收与 `0065→0066` 无损升级演练。阶段 2 已完成五项：`P2-T109`（导入契约收口：OpenAPI `0.89.0` / 242 操作 / 790 cases / 1802 protocol cases，4 个导入端点 + 27 Schema + 5 导入错误码 + 19 降级告警分类 + 策略先行护栏，零迁移变更）、`P2-T110`（纯 Go 导入解析引擎：`goldmark` MD / 对称 ZIP 建树与 5 道安全防线 / OOXML `.docx` 解析与降级报告）、`P2-T111`（Core 两步预检与落盘、图片 SHA-256 去重/SSRF 降级、Worker 批量 ZIP 建树、暂存 1h 回收；`core:integration` 242/242 操作真实抓包）、`P2-T112`（Admin-Web 两步导入向导与文档 `KdocDiffView` 覆盖对比 UI，683/683 `@docfabric/admin-web` 单测 + Chromium/axe 0 告警通过），以及 2026-11-30 用户直报插入项 `P2-T114`（导出 PDF 排版调优、文内锚点跳转修复与模板 locale 文案，`Done` / `self_review_passed`，自审，证据 [P2-T114.md](../issues/evidence/P2-T114.md)）；阶段 2 收口项 `P2-T113` 已完成（`Done` / `self_review_passed`，自审；真实隔离全栈连续两轮全绿，含验收暴露并修复的解析器空块 `content: null` 阻塞级缺陷与回归用例，证据 [P2-T113.md](../issues/evidence/P2-T113.md)），阶段 2 `P2-E25` 与整个文档导入导出体系（`P2-E24` + `P2-E25`）全部收口；不重开既有历史 Gate。**
- 关联文档：[ADR-061](../adr/ADR-061-document-import-export-and-typst-publishing.md) · [功能规格](../design/document-import-export-spec.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e24)
- 拟定批次：
  - **阶段 1 — `P2-E24`（底座与全格式导出闭环）**：`P2-T103`～`P2-T108`（6 个 Issue，优先满足生产交付）
  - **阶段 2 — `P2-E25`（全格式导入闭环）**：`P2-T109`～`P2-T113` + 用户直报插入项 `P2-T114`（交付顺序在 `P2-T113` 之前，共 6 个 Issue）

---

## 1. 两阶段交付拓扑与依赖 DAG

严格按 **「阶段 1 先交付底座与全格式导出闭环（含整库带目录 Typst PDF），阶段 2 再交付全格式两步预检导入与双向往返闭环」** 推进：

```text
[阶段 1 — P2-E24：底座与全格式导出闭环]
P2-T103（契约与底座：OpenAPI 0.88.0 + 迁移 0066 + Codegen + kdoc-markdown 边界）
  ├──▶ P2-T104（纯 Go 导出转换引擎：树/权限/引用解析器 + Markdown/ZIP + OOXML .docx 含 OMML 基础公式）
  └──▶ P2-T105（Typst PDF 排版引擎 + 出版模板 + Worker 镜像内嵌 Typst / Noto CJK / 离线 mitex）
         └──▶ P2-T106（Core 导出 API + Worker 异步导出流水线 + RustFS 24h 清理 + 权限/归档守卫）
                （同时依赖 P2-T104 + P2-T105）
                └──▶ P2-T107（Admin-Web 全触点导出 UI：单篇/修订菜单、整库配置弹窗、项目任务抽屉与告警）
                       └──▶ P2-T108（阶段 1 真实栈联合验收：0065→0066 升级 + 真实 Typst PDF/Word/MD 校验 + Chromium/axe）

[阶段 2 — P2-E25：全格式导入闭环]
P2-T108
  └──▶ P2-T109（导入契约收口：OpenAPI 0.89.0 预检/确认/覆盖 If-Match 契约 + Codegen）
         └──▶ P2-T110（纯 Go 导入解析引擎：goldmark MD / 对称 ZIP 建树+内链重写 / OOXML .docx 解析与降级报告）
                └──▶ P2-T111（Core 导入预检与确认落盘 + If-Match 覆盖 + 图片 SHA-256 去重/SSRF 抓图 + Worker 批量建树）
                       └──▶ P2-T112（Admin-Web 两步导入向导 + 文档内 KdocDiffView 覆盖预览与冲突恢复）
                              └──▶ P2-T114（2026-11-30 用户直报插入：导出 PDF 排版调优 + 文内锚点跳转修复 + 模板 locale 文案）
                                     └──▶ P2-T113（阶段 2 真实栈联合验收 + Space→MD ZIP→Space 往返闭环 + Chromium/axe）
```

> **分支建议**：启动 `P2-T103` 前，先基于最新合入基线（当前本地开发分支 `codex/admin-workspace-layout` 或合并后的 `main`）创建独立特性分支 `codex/document-import-export`；阶段 1 全部通过 `P2-T108` 联合验收后即可独立交付/合并，再继续阶段 2。

---

## 2. 数据库前向迁移草案（`0066_document_transfer_jobs.sql`，归 `P2-T103`）

> 历史迁移 `0001`～`0065` 保持逐字节不变。正式 SQL 在 `P2-T103` 落地，并通过 `pnpm db:smoke`（空库 `0001..0066` 与存量 `0065→0066` 无损升级）与 `pnpm db:constraints` 核验。阶段 2 复用同一张任务表，预计无需新增表（如需要额外索引按前向迁移原则顺延）。

1. **`document_transfer_jobs`**：
   - 列：`id`（`core_id` PK）、`organization_id`（FK → `organizations.id` CASCADE）、`project_id`（FK → `projects.id` CASCADE）、`space_id`（可空 FK → `spaces.id` SET NULL）、`created_by_user_id`（可空 FK → `users.id` SET NULL）；
   - `direction`（CHECK：`export` | `import`）；
   - `job_type`（CHECK：`export_document_pdf` | `export_space_pdf` | `export_space_docx_zip` | `export_space_markdown_zip` | `import_markdown_zip`）；
   - `status`（CHECK：`pending_confirm` | `queued` | `running` | `succeeded` | `failed` | `cancelled` | `expired`）；
   - `input_payload`（jsonb，对象类型约束，记录 locale/contentMode/rootNodeId/pdfOptions/导入表单选项等）；
   - `preview_payload`（jsonb，可空，对象类型约束，存储批量导入预检树与统计摘要）；
   - `result_payload`（jsonb，可空，对象类型约束，存储导出统计/告警清单 `warnings[]` 或导入结果/创建节点统计）；
   - 制品元数据：`artifact_storage_key`、`artifact_media_type`、`artifact_filename`、`artifact_size_bytes`（`>= 0`）、`artifact_sha256`、`expires_at`（`timestamptz NOT NULL`）；
   - 调度字段：`progress_current`、`progress_total`、`attempts`、`max_attempts`、`available_at`、`error_code`、`error_message`、`created_at`、`updated_at`。
   - 索引：
     - `document_transfer_jobs_worker_claim` ON `(status, available_at)`；
     - `document_transfer_jobs_project_created` ON `(project_id, created_at DESC)`；
     - `document_transfer_jobs_expires_cleanup` ON `(expires_at) WHERE artifact_storage_key IS NOT NULL`。

---

## 3. OpenAPI 契约演进规划（基线 `0.87.0`）

| 版本 | 归属 Issue | 增量端点与协议变更（全部向后兼容） |
| --- | --- | --- |
| **`0.88.0`** | `P2-T103` | `POST /documents/{documentId}/export`（单篇同步导出 MD/ZIP 或 Word `.docx`，二进制流响应 + `X-DocFabric-Export-Warnings` 摘要）；<br>`POST /documents/{documentId}/export-jobs`（单篇 Typst PDF 异步 `202`）；<br>`POST /spaces/{spaceId}/export-jobs`（整库/子树异步导出 PDF / Word ZIP / MD ZIP `202`，含 `locale`/`contentMode`/`rootNodeId`/`pdfOptions`）；<br>`GET /projects/{projectId}/transfer-jobs`、`GET /transfer-jobs/{jobId}`、`POST /transfer-jobs/{jobId}/cancel`、`GET /transfer-jobs/{jobId}/artifact`（鉴权流式下载，过期返回 `410 GONE`）。 |
| **`0.89.0`** | `P2-T109` | `POST /spaces/{spaceId}/import/preview`（multipart 上传 `.md` / `.docx` / `.zip` 预检，ZIP 返回 `previewJobId` 与暂存过期时间）；<br>`POST /spaces/{spaceId}/import/commit`（携带新建必填元数据、素材目录、外链抓图开关确认：单篇同步 `201`，ZIP 异步 `202`）；<br>`POST /documents/{documentId}/import/preview`（上传 `.md` / `.docx` 预检返回合法 KDoc V1 正文、告警与当前草稿基线供 `KdocDiffView` 对比）；<br>`POST /documents/{documentId}/import/apply`（携带强 `If-Match` 乐观锁应用覆盖草稿，并发返回 `412`，归档返回 `409`）。 |

---

## 4. Issue 拆解汇总（`P2-E24` & `P2-E25`）

| 阶段 / Epic | Issue ID | 标题 | 核心交付物 | 主要验证门禁 |
| --- | --- | --- | --- | --- |
| 阶段 1 `P2-E24` | **`P2-T103`** | 文档导出契约与传输任务底座（OpenAPI `0.88.0` / 迁移 `0066`） | `0066_document_transfer_jobs.sql`、OpenAPI `0.88.0` + Codegen、协议 fixtures、`packages/kdoc-markdown` 规范说明 | `validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints` |
| 阶段 1 `P2-E24` | **`P2-T104`** | 纯 Go 导出转换引擎（树/权限/引用解析、Markdown/ZIP 与 OOXML `.docx`） | `backend/internal/transfer/` 解析器、20 类块 MD/ZIP 对称打包、纯 Go OOXML `.docx` 含 OMML 基础公式与合并表格 | `go test ./internal/transfer/...`、OOXML/ZIP 结构与权限裁剪单测 |
| 阶段 1 `P2-E24` | **`P2-T105`** | Typst PDF 出版引擎与 `worker` 离线容器升级 | `backend/internal/transfer/typst/` 生成器与技术手册模板（封面/Logo/页眉页脚/目录/书签/内链跳转/`mitex`）、`backend.Dockerfile` 仅 `worker` 升级 | 真实 `typst` 编译测试（PDF 页码目录/书签/跳转断言）、`docker build` 双目标验证 |
| 阶段 1 `P2-E24` | **`P2-T106`** | Core 导出 API、Worker 异步导出流水线与制品留存清理 | `server` 同步 MD/Word 导出、`worker` `transfer.job.v1` 调度与 24h 清理、鉴权下载、权限/归档守卫 | `core:integration`、`go test ./internal/worker/...`、403/410/归档可读回归 |
| 阶段 1 `P2-E24` | **`P2-T107`** | Admin-Web 全触点导出界面、整库配置弹窗与任务抽屉 | 编辑页/修订页导出菜单、空间/子树导出弹窗（含 Logo 选择与 PDF 选项）、项目任务抽屉与告警展示 | `admin-web` lint/test/build、Viewer 隐藏整库入口、1440/390 布局回归 |
| 阶段 1 `P2-E24` | **`P2-T108`** | 阶段 1 文档导出全闭环真实栈联合验收与 `0065→0066` 升级演练 | 空库 `0001..0066` + `0065→0066` 无损升级、真实 Core/Worker（真 Typst）/RustFS/Admin/Chromium E2E + PDF/DOCX/ZIP 产物核验 | 连续两轮真实栈 E2E + axe 0 + 根全项校验 |
| 阶段 2 `P2-E25` | **`P2-T109`** | 文档导入契约收口（OpenAPI `0.89.0` 预检/确认/覆盖 `If-Match`） | OpenAPI `0.89.0` + Codegen、导入预检/降级报告/覆盖冲突协议 fixtures | `validate-contracts`、`codegen:check`、`core:integration` 契约校验 |
| 阶段 2 `P2-E25` | **`P2-T110`** | 纯 Go 导入解析引擎（`goldmark` MD / 对称 ZIP 建树 / OOXML `.docx`） | MD 解析与 KDoc 校验、ZIP 双向对称树映射 + 10 层拦截 + 相对 `.md` 转 `documentLink` + ZIP Bomb 防护、OOXML `.docx` 解析与降级报告 | `go test ./internal/transfer/...`、往返一致性与恶意 ZIP 安全测试 |
| 阶段 2 `P2-E25` | **`P2-T111`** | Core 两步预检与落盘服务、图片去重/SSRF 抓图与 Worker 批量导入 | 单篇同步预检/新建、`If-Match` 覆盖 412、ZIP 预检暂存 1h + Worker 异步建树、图片 SHA-256 去重与外链安全抓图降级 | `core:integration`、`go test ./internal/worker/...`、403/409/410/412 矩阵 |
| 阶段 2 `P2-E25` | **`P2-T112`** | Admin-Web 两步导入向导与文档 `KdocDiffView` 覆盖对比 UI | 空间/文档列表新建导入向导（树预览/降级列表/必填表单/素材目录/抓图开关）、文档内覆盖 Diff 对比与 412 冲突弹窗 | `admin-web` lint/test/build、键盘焦点与归档禁用回归 |
| 阶段 2 `P2-E25` | **`P2-T114`** | 导出 PDF 排版调优、文内锚点跳转修复与模板 locale 文案（2026-11-30 插入项，交付顺序在本表 `P2-T113` 行之前） | `justify`/行距/段距/字号或边距与字体栈拍板（思源黑体=Noto Sans CJK SC 已内置）、`link` mark `href="#<blockId>"` 映射内部 `#link(<blk-…>)` 且无悬空 label、英文 locale 页脚 `Page X of Y`/目录 `Contents` | `mutool`/`qpdf` 内部跳转注解断言、`pdftotext -bbox-layout` 行距/行长实测、`go test ./internal/transfer/...`、根全项校验 |
| 阶段 2 `P2-E25` | **`P2-T113`** | 阶段 2 文档导入全闭环与双向往返真实栈联合验收 | 单篇/ZIP/Word 新建与覆盖、`Space → MD ZIP → 新 Space` 完整往返验证、图片去重、外链降级、412/409/403、Chromium/axe | 连续两轮真实栈 E2E + axe 0 + 根全项校验 |

---

## 5. 风险与缓解清单

1. **Typst 环境依赖与离线构建确定性**：`backend.Dockerfile` 必须锁定 `typst` 版本与 SHA-256 校验和、`debian:bookworm-slim` 镜像摘要，并将 `mitex` 包源码/WASM 预打入镜像本地缓存路径（`TYPST_PACKAGE_CACHE_PATH`），确保离线内网环境 100% 可复现运行。
2. **ZIP Bomb 与路径穿越**：Go 解压层使用 `io.LimitReader` 强限制单文件与总解压字节，校验相对路径清理后严禁 `..` 或绝对路径，防范恶意压缩包打爆 Worker 内存与磁盘。
3. **无权文档/引用越权泄露**：所有导出收集器与 `documentRef` 展开器均以当前操作人上下文复用既有 `backend/internal/core` 实时权限判定函数，严禁绕过权限表直查 `documents`/`working_copies`。
4. **单篇覆盖静默丢失草稿**：前端和后端共同强约束 `If-Match` ETag，覆盖写入绝不绕过乐观锁，且必经 `KdocDiffView` 人工确认。
