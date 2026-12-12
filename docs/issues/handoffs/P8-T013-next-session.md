# Next Session Handoff — `P8-T013`（Wave 1：数据库 `0007` 索引/投影与 OpenAPI `0.99.0` 契约演进）

- 交接生成时间：2026-12-12
- 当前分支：`codex/perf-bugfix`（Wave 0 `P8-T009`～`P8-T012` 全部 Done 并已本地提交，零未提交变更；严禁 push 或合并 `main`）
- 当前进度：Wave 0（`P8-T009`～`P8-T012`）全部完成并完成全量门禁与本地提交；下一优先可执行入口为 Wave 1 首个任务 **[P8-T013](../phase-8/P8-T013.md)**（当前仍保持 **`Planned`**，待用户明确调度并先补全执行规格后开工）。

## 1. 当前进度摘要

- Wave 0 安全红线与性能止血已全部收口并提交：
  - `P8-T009`：受限站 401/OIDC 隔离、网关流式上限与 XFF 收敛、Mermaid 白名单 SVG 净化 + `O(N)` ID 替换、RAG 限流 LRU + 可信 IP 键、CLI 转码防注入；
  - `P8-T010`：`organizations` 锁降级为 `FOR SHARE`（配合 `assets` 写行锁分段读取与权限写后代数缓存失效）、Server 连接池/超时/Gzip/脱敏 500、Transfer 游标/导出与 Locale 精确匹配、UTF-8 摘要与轻量化投影、`backend/` 工作区遗留 diff 吸收；
  - `P8-T011`：Outbox 与 Webhook 短事务拆段、AI Watchdog 状态与未来时间保护、Meili Settings 进程缓存、Chunk 重试与错误传播、到期通知锁与日期后缀、DB 先行清理后 S3 删除；
  - `P8-T012`：`site-renderer` 双缓存 LRU + 仅 `.json` 常驻堆 + 磁盘 GC + 前置 304、`publication_public` 事务外 `publicHeadLRU`（`StatMeta` 验证）与 `If-None-Match` 304、`admin-web` 14 修改 + 2 未跟踪文件纠偏吸收。
- 当前正式契约仍为 OpenAPI `0.98.0`（290 操作）、数据库迁移仍为 `0001`～`0006`（Wave 0 零契约/零迁移修改）。

## 2. 本任务目标与关键锚点（下一入口 `P8-T013`）

补齐数据库缺失索引与预计算投影列，并向后兼容演进 OpenAPI 至 `0.99.0`（在正式修改代码前需先将 `P8-T013` 从 `outline` 审校升为 `execution`）：
1. **数据库前向迁移 `backend/migrations/0007_perf_indexes_and_projections.sql`**：
   - 补齐审计指出的 12 处核心高频复合索引（如 `documents(project_id, id COLLATE "C") WHERE deleted_at IS NULL`、`projects(organization_id, id COLLATE "C")`、`faqs`/`snippets`/`outbox_events`/`publication_activations`/`publication_builds`/`site_previews`/`document_annotation_mentions`/`ai_jobs`/`document_transfer_jobs`/`webhook_deliveries`/`asset_versions(sha256)` 等）；
   - 为 `document_variants` / `document_working_copies` 增加预计算 `has_unapproved_changes` 与 `updated_at` 投影及触发器维护，消除列表/目录树中的全量 `w.body IS DISTINCT FROM dr.body` TOAST 解压比对；
   - 同步更新 `backend/migrations/manifest.json`、`backend/migrations/README.md`、`scripts/db-migrate.test.mjs`、`scripts/db-smoke.mjs` 并完成 `0006 -> 0007` 无损升级与幂等重放演练。
2. **OpenAPI `0.99.0` 与代码生成同步**：
   - 新增聚合计数端点：`GET /projects/{projectId}/counts` 与 `GET /organizations/{organizationId}/counts`（严格按当前用户最小权限过滤）；
   - 为 `Space` 增补可选 `documentCount`/`folderCount`，为 `Snippet` 增补摘要与 `referenceCount`，为 `FaqCategory` 增 `faqCount`，为 `Document` 增 `createdAt`/`updatedAt`；
   - 为 33 个缺失 `total` 的游标列表补可选 `total` 字段，补齐关键列表服务端筛选与排序参数，并为重列表补轻量摘要投影/`includeBody=false`/`includePayload=false`；
   - **顺带契约补齐**：在 `api/openapi.yaml` 中为 `getPublicSitePublicationResource` 的 `200` 响应补充可选 `ETag` 响应头，对接 `P8-T012` 已就绪的 `304` 协商能力；
   - 运行 `pnpm codegen` 与 `pnpm codegen:check` 同步更新 `api/PROTOCOL.md`、`api/fixtures/cases.json`、`packages/core-client` 与 `backend/internal/coreapi`。

## 3. 非目标与边界

- **禁止越界**：`P8-T013` 聚焦迁移 `0007`、OpenAPI `0.99.0`、codegen 与 `/counts` 等契约骨架实现；17 张 `*_list_snapshots` 全量废除归 `P8-T014`，后端全量 N+1 清理归 `P8-T015`，前端接入归 Wave 2 `P8-T016`/`P8-T017`。
- **历史迁移不变**：严禁修改已发布的 `0001`～`0006` 迁移文件，只允许前向新增 `0007`。
- **工具链前置**：所有 Go 与 root `pnpm` 命令前必须加 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`；完成前严格本地提交，严禁 `git push` 或合并 `main`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/plans/system-audit-remediation-plan.md、docs/issues/phase-8/P8-T013.md 与 docs/issues/handoffs/P8-T013-next-session.md。

Wave 0（P8-T009～P8-T012）已在分支 codex/perf-bugfix 收口并完成本地提交。当前仅认领并规划/实施 P8-T013（Wave 1：数据库 0007 缺失索引/投影列与 OpenAPI 0.99.0 契约演进）：
1. 请先按 outline -> execution 规格协议确认并补全 P8-T013 设计细节后标记 Ready/In Progress 认领（禁止擅自提前开始 P8-T014/P8-T015 或改动历史 0001..0006 迁移）；
2. 新增前向迁移 backend/migrations/0007_perf_indexes_and_projections.sql（12 处关键复合索引 + document_variants/working_copies has_unapproved_changes/updated_at 投影及触发器），完成空库 0001..0007 与存量 0006->0007 无损升级及 EXPLAIN ANALYZE 验证；
3. 向后兼容演进 api/openapi.yaml 至 0.99.0（GET /projects/{projectId}/counts、GET /organizations/{organizationId}/counts、33 列表可选 total/筛选排序、Space/Snippet/Document/FaqCategory 计数字段、重列表轻量摘要及 getPublicSitePublicationResource 200 ETag 响应头），执行 pnpm codegen 并同步 api/PROTOCOL.md 与 api/fixtures/cases.json；
4. 实现 /counts 权限隔离处理器，并运行 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local 下的 pnpm validate-contracts、pnpm codegen:check、pnpm db:smoke、pnpm db:constraints、pnpm core:integration、pnpm test 与 pnpm lint 验证全部通过；
5. 完成后按规范自审并更新 Execution Record、evidence/P8-T013.md、registry.json、STATUS.md 及 P8-T014 交接文件，仅在本地提交（严禁 push 或合并 main）。
```
