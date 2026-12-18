# P8-T030 收口交接 — P0：前端停笔防抖、平滑切页与单往返令牌同步（下一候选：P8-T031 / P8-T032）

Date: 2026-12-18
Branch: `codex/high-concurrency-draft-editing`（自 `main@fc562ef7` 切出；**仅本地提交，未 push、未合并 `main`**）
Owner / Review: `Antigravity (T3 Code)` · `self_review_passed`（自审，非独立审查）

---

## 1. 进度摘要与收口事实

- **`P8-T030` 已标记 `Done` / `self_review_passed`（自审）**：
  - 提交记录（按时间）：
    1. `c7a0b9a6`：`P8-E10` 高并发多文档草稿编辑优化规格与 `P8-T029`..`P8-T034` 拆解登记。
    2. `2256b330`：`P8-T030` 主实现（OpenAPI `0.104.0` additive 可选强 ETag 头扩展与 `pnpm codegen`、Core 同事务令牌派生与 gzip 解压中间件、前端停笔防抖 + maxWait + ±15% 抖动 + 等价基线短路 + 单往返同步 + 压缩上传 + 工作台平滑切页）。
    3. `f422b6c2`：自审发现全量修复（`CompressionStream` 并发流读取消除背压死锁、UTF-8 长度判定、后端多编码头 fail-closed 与 24 MiB 解压上限 + `defer Close()`、`saveCompared` 基线更新与离线竞态修复、`embeddedInWorkspace` 切语种委派单守卫）与新增边界回归测试。
  - **契约与数据库基线**：OpenAPI 维持 `0.104.0` / `295 operations`（`saveWorkingCopy` 200 新增可选响应头 `X-Document-ETag` 与 `X-Document-Governance-ETag`，`WorkingCopy` JSON 体零改动）；SQL 迁移 `0001`～`0011` 逐字节不变。
  - **终版门禁实测（`f422b6c2` 之后，全仓 `0` 失败）**：`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm lint`、`pnpm test`（`admin-web` 898/898、`site-renderer` 276/276、`scripts` 145/145、`kdoc-tiptap` 158/158、`kdoc-diff` 72/72、Go `go test ./...` 全部 `ok`）、`pnpm build`、`pnpm core:integration`（4350 HTTP 响应覆盖 295/295 OpenAPI 操作、`TestWorkingCopiesIntegration` 0.42s、3339 条 Core 事件、`111` 份清单）与 `node --test scripts/architecture-invariants.test.mjs`（6/6）均退出码 `0`。
  - **依赖关系推进**：`P8-T030` 完成后，**`P8-T032`（P2：Core 保存事务瘦身与 ADR-015 §7 去双写）前置依赖已解锁**；**`P8-T031`（P1：Worker 管理端搜索微批合并与 AI Chunk 延迟解耦）本身无子票阻塞**，二者目前均维持 `Planned` 待调度。

---

## 2. 本批次代码与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `api/openapi.yaml` · `api/fixtures/cases.json` | 为 `saveWorkingCopy` 200 增量扩展可选强 ETag 响应头 `X-Document-ETag`、`X-Document-Governance-ETag`；同步 `backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts` 与 `tools/codegen/manifest.json` |
| `scripts/openapi-contract.mjs` · `openapi-contract.test.mjs` · `backend/internal/codegenspike/replay.go` | 支持响应头 `required: false` 声明并在存在时校验强 ETag 格式，支持 `*StrongETag` 回放 |
| `backend/internal/core/{domain_documents,transport_adapters,working_copies}.go` | 新增 `rotateDocumentMetadataETagsTx`，在 `SaveDocumentWorkingCopy` 成功提交前生成最新文档与治理 ETag 并经单次 HTTP 响应附带回传 |
| `backend/internal/server/server.go` · `server_test.go` | 新增 `gunzipRequestMiddleware` 与 `parseRequestContentEncoding`：仅允许空/`identity`/单次 `gzip`，对叠加/不支持编码返回 `400 MALFORMED_REQUEST`，约束压缩 `16 MiB` / 解压 `24 MiB` 与 `defer Close()` |
| `backend/internal/server/working_copies_integration_test.go` · `projects_integration_test.go` | 新增 `single_roundtrip_etags_and_gzip_request` 接缝 2 集成验证（令牌逐字节一致、保存后零 GET 直改治理与删除、gzip PUT `/draft`） |
| `apps/admin-web/src/editor/contentSessionPrimitives.ts` · `documentAutosave.ts` | 新增 2.8s 停笔防抖、20s `maxWait`、`±15%` 抖动调度器及 `DocumentAutosaveController`、`WorkspaceTransitionGuard` |
| `apps/admin-web/src/editor/editorSession.ts` · `apps/admin-web/src/services/editorService.ts` | 新增规范化 `persistedBaseline` 空变更短路、单往返令牌同步（移除保存/还原后 `getDocument`）、`flushSave` 及 `>= 16 KiB` 并发流 gzip 上传 |
| `apps/admin-web/src/components/editor/DocumentEditor.tsx` · `components/spaces/SpaceWorkspaceView.tsx` | 接入 `DocumentAutosaveController`、`blur`/`visibilitychange` 刷写、`EditorDirtyBridge` 静默切页守卫与 `embeddedInWorkspace` 单一守卫路径 |
| `apps/admin-web/src/tests/{p8-t030-autosave-and-switch,document-editor}.test.ts` | 接缝 1 全量自动保存、平滑切页、单往返同步、大载荷 gzip 流与离线/冲突基线回归测试（按 Option A 同步受众撤销基准断言） |
| `docs/issues/evidence/P8-T030.md` | 终版代码后门禁账本、自审发现修复记录与未修改红线说明 |

---

## 3. 非目标边界（不要顺手扩大）

- 未经用户明确授权，不执行 `git push`、合并 `main`、打 tag 或部署。
- 不将 `Planned` 状态的 `P8-T029`、`P8-T031`～`P8-T034` 误作已授权自动开工任务；每次仅执行用户明确指定的单个 Issue。
- 不削弱既有 `If-Match`（`428`/`400`/`412`）、批准基准冲突（`409`）、权限掩码与归档冻结约束；`P9-E01`（Yjs 实时协同）继续维持 `Deferred`。
- 在 **`P8-T031`** 中：严禁修改前端编辑器保存逻辑、OpenAPI 契约（归已完成的 `P8-T030`）、Core 保存事务内部结构（归 `P8-T032`）或部署多实例拆分（归 `P8-T033`）；严守 [ADR-030](../../adr/ADR-030-search-projection-isolation.md) 双索引隔离与「短只读事务查真源后立即提交释放 → 事务外批量写入 Meilisearch → 独立短写事务提交幂等收件箱/Outbox」原则。
- 在 **`P8-T032`**（若优先调度）中：严守 [ADR-015](../../adr/ADR-015-working-copy-save.md) §7 增补边界，不擅自放宽 `organizations`/`projects` `FOR SHARE` 锁协议，不修改历史迁移 `0001`～`0011` 校验和。

---

## 4. 下一阶段优先候选任务

1. **`P8-T031`（Planned，优先建议下一任务）**：P1：Worker 管理端搜索微批合并与 AI Chunk 延迟解耦——Outbox `FOR UPDATE SKIP LOCKED` 批量认领与状态提交、管理端搜索 0.5s~2.0s 微批按 `(projectId, kind, entityId, locale)` 去重并事务外批量写入 Meilisearch、AI Chunk Embedding 脱离主 Outbox 迁入持久化 30s~120s 延迟静默窗口与非阻塞独立重试循环。
2. **`P8-T032`（Planned，前置依赖 `P8-T030` 已满足）**：P2：Core 保存事务瘦身、摘要列/轻触发器与 ADR-015 §7 去双写——可紧接 `P8-T031` 或与其在独立工作树并行评估推进。

---

## 5. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作（当前开发分支 codex/high-concurrency-draft-editing，前置提交已完成 P8-T030）。先按 docs/README.md 的分层阅读协议阅读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P8-E10（P8-T029..P8-T034）条目、docs/issues/phase-8/P8-T031.md、docs/issues/evidence/P8-T030.md、docs/issues/handoffs/P8-T031-next-session.md，以及 docs/design/high-concurrency-draft-editing-spec.md 中的 P1 与接缝 3 章节。

背景：P8-T030（前端停笔防抖、平滑切页与单往返令牌同步）已在本分支本地收口（Done / self_review_passed 自审，提交 f422b6c2，未 push/未合并 main）；OpenAPI 0.104.0、Core 单往返 X-Document-ETag / X-Document-Governance-ETag 同步、gzip 请求解压及前端自动保存防抖/切页已全部通过根级门禁与 core:integration，并已解锁 P8-T032。请注意本机运行 Go 命令或根 pnpm 门禁时需前置 PATH="$HOME/sdk/go1.25.5/bin:$PATH"（使用 Go 1.25.5）。

请按 AGENTS.md 执行任务（未经明确指派时先核对状态并等待授权；若本会话指令已明确调度 P8-T031）：
1) 认领 P8-T031（在 registry.json 登记 Owner、Baseline、status=In Progress，并更新 P8-T031.md Execution Record）；严格一次只执行 P8-T031，不修改前端自动保存/OpenAPI（归 P8-T030）、Core 保存事务去双写（归 P8-T032）或部署拓扑（归 P8-T033）。
2) 在 codex/high-concurrency-draft-editing 分支按 P8-T031.md 与 high-concurrency-draft-editing-spec.md（P1 + 接缝 3）实现：Worker Outbox 批量认领与微批去重投影（严格零长事务持锁等待 Meilisearch、严守 ADR-030 双端隔离）、以及 AI Chunk Embedding 延迟静默窗口与非阻塞独立重试隔离（如含前向迁移，确保 0001..0011 逐字节不变）。
3) 补齐接缝 3 真实数据库与搜索引擎/Embedding 端点回归测试，终版改动后运行 P8-T031.md 全部验证（Worker 单测/真库集成、pnpm worker:smoke、如含迁移则 pnpm db:smoke 与 pnpm db:constraints、pnpm lint、pnpm test、pnpm build 及 node --test scripts/architecture-invariants.test.mjs），完成后按 Review → 自审 → Done 收口并生成 P8-T032 交接文档（不 push、不合并、不部署）。
```
