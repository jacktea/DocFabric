# Evidence — P8 Wave 0～5 二轮独立评审与方案 A 修复收敛

- **来源**：2026-12-13 对 `codex/perf-bugfix` @ `14731c7f`（`HEAD`，含既有未暂存的 `packages/kdoc-editor` diff）进行的 4 轨对抗性独立评审，并按用户指令「执行方案 A（若合入 `P8-T028` 过大则先完成本轮修复收尾，其余并入 `P8-T028`）」执行落地与全门禁验证。
- **Review**：`self_review`（本地执行模型自审与实现验证，无第二名独立审查员；未执行 `git push` / 合并 `main` / 打 tag）。
- **工作目录**：`/Users/xiaogang/github/jacktea/DocFabric`
- **基线提交**：`codex/perf-bugfix` @ `14731c7f`（迁移/OpenAPI 契约零变更）
- **关联文档**：
  - [P8-T028（未完成项与定量 SLA 收口）](../phase-8/P8-T028.md) — 仍保持 `Planned`
  - [P8-T028-next-session.md](../handoffs/P8-T028-next-session.md)
  - [一轮独立评审修复证据](./P8-independent-review-fixes.md)

---

## 1. 评审结论与方案 A 决策说明

### 1.1 Wave 0～5 总体评估

- 本分支历史交付的性能与并发修复主干基本扎实：一轮独立评审修复项（3 个 AI 弹窗白屏、14 类 ACL 锁升级、`http.ts` `ReadEpoch`、`kdoc-diff` 行级 memo 等）均维持有效；`P8-T012` / `P8-T013` / `P8-T014` / `P8-T015` / `P8-T017` / `P8-T022` 等大部分关键不变量已通过基线验收。
- 但二轮全仓逐模块深审仍在 4 条线新发现 **7 个 P0 阻断缺陷**（React Hooks 规则违背与白屏、Mermaid SVG `<style>`/`url()` XSS、跨组织 Document 导出作用域绕过与锁序/数据竞争、SSRF 代理环境变量绕过、Worker 租约 fencing 缺失与带事务网络/存储 I/O）以及 **14 类 P1 缺陷**，且工作区遗留未暂存的 `packages/kdoc-editor` 修复 diff。
- `DocFabric-wt/{t018,t021,t024a,t024b,t026}` 与 `tmp/docfabric-perf-wt/{t017,t025}` 共 7 个旧工作树已确认均为空白干净状态、无未合入工作。
- `P8-EXIT r2` 报告中另有 2 项独立发布门禁遗留（`apps/site-renderer/src/layouts/ReaderLayout.astro` 独立导出 `siteId` 兼容问题、资产目录切换误请求 `/versions/1/content`），不在本轮性能/并发分支职责内，继续单列跟踪。

### 1.2 为何执行方案 A 而非全部塞入 `P8-T028`

- `P8-T028` 原本已承载 `P8-T027` 下钻的 **7 项大型独立验证与补项任务**（`0007` 索引迁移锁窗口、`includeBody` 契约声明、定量 SLA 实测、大规模压测与 50MB 构建验证等）。
- 若将二轮新增的 7 个高危 P0 阻断项 + 14 类 P1 + 未暂存修复全部打包进 `P8-T028`，会导致跨 5+ 子系统、无法单会话闭环交付且阻碍 `codex/perf-bugfix` 的阶段性收尾。
- 因此按方案 A 拆分为两步：
  1. **本轮直接修复并封板提交**：全部 7 个 P0 + 紧邻高风险 P1 + 原未暂存的 `packages/kdoc-editor` diff + 全量 10/10 根门禁验证通过。
  2. **延后至 [`P8-T028`](../phase-8/P8-T028.md)（`Planned`）**：其余中低风险 P1/P2 项（独立 `http.ts`/Hooks 残余、次要 UI 组件细节、核心/AI 次要非锁死重构等）与原 7 项定量验收，集中登记于 `P8-T028` 及其交接文档 `P8-T028-next-session.md`。

---

## 2. 本轮已修复项与新增回归证据

| # | 级别 | 模块 / 问题 | 修复摘要 | 变更文件与回归验证 |
| --- | --- | --- | --- | --- |
| 0 | 既留修复 | `kdoc-editor`：`normalizeKdocInputInPlace` 错误保留节点/标记 attrs 中 `undefined` 字段，同时对显式 `null` 保持 fail-closed | 引入 `omitUndefinedAttrs`，剥离 ProseMirror `undefined` 可选属性而保留显式 `null` | `packages/kdoc-editor/src/core/extensions.ts`、`tests/core/aiAuthoring.test.ts`、`tests/core/perfHotPaths.test.ts`（`kdoc-editor` `336/336` 通过） |
| 1 | P0-1 + P1 | `admin-web`：`SiteManagementView` / `MembersPermissionsView` / `SiteSourcesTab` 在条件早退后调用 `useMemo`（违反 React Rules of Hooks）；`ApiDefinitionManagementView` `columns` 依赖陈旧；`http.ts` `setHttpPrincipal` 切换身份未清跨代缓存 & `requestJson` 未预先拒绝已 `aborted` signal | 将所有 Hooks 提至条件 `return` 之前并用 `ref` 固定最新动作；`ApiDefinitionManagementView` 补全 `projectLifecycle`/`role` 依赖；`setHttpPrincipal` 递增 `globalEpoch`、`requestJson` 入口即校验 `options.signal?.aborted` | `apps/admin-web/src/components/sites/{SiteManagementView,SiteSourcesTab}.tsx`、`members/MembersPermissionsView.tsx`、`api/ApiDefinitionManagementView.tsx`、`services/http.ts`；新增 [`p8-r2-hooks-and-http.test.ts`](../../../apps/admin-web/src/tests/p8-r2-hooks-and-http.test.ts)（含 `happy-dom` 真实切换态 DOM 验证，`admin-web` `834/834` 通过） |
| 2 | P0-2 + P1 | `kdoc-renderer`：Mermaid SVG `<style><![CDATA[</style><script>...` 可逃逸 `<style>` 触发 XSS；CSS 十六进制/反斜杠转义及混合引号可绕过 `url(...)` / `@import` / `expression()` 检查 | 引入 3 轮 `decodeCssEscapes` 先解码再剥离 `<`/`>`/`@import`/危险属性，统一正则规范化带引号/未闭合 `url(...)`，收紧 `hasUnsafeUrlFunction` | `packages/kdoc-renderer/src/mermaid.ts`、`tests/render.test.ts`（新增 `DOMParser` XML+HTML 及 CSS escape 用例，`kdoc-renderer` `96/96` 通过） |
| 3 | P0-3 + P1 | `core` 后端：`exportDocument` / `createDocumentExportJob` 未经 `lockOrganizationThrough` + `loadProject` 即可跨组织探测；`commitAiFaqDraftsJob`/`commitAiApiGuideJob`/`applyAiJob` 与标准锁序倒置；`ensurePublicHeadCache()` 存在数据竞争；`extractTrustedClientIP` 只取首个 `X-Forwarded-For` header 导致多 header 限流可绕过；`deleteTransferJob` 在事务前删 S3；`assets`/`drawings`/`mermaid_cache`/`document_import` 未用两阶段清理与缺失 `preview_payload->>'storageKey'` 引用防护；`transfer_assets` 去重索引与事务外上传对齐 | 导出路径先校验 ID 并严格按 `organizations -> projects -> documents` 加锁鉴权；AI 提交路径统一前置锁定项目/文档再 `FOR UPDATE ai_jobs`；`core.go`/`publication_public.go` 增加 `publicHeadOnce`；`extractTrustedClientIP` 合并所有 XFF header 值；`deleteTransferJob` 改为 `afterCommit` 删对象；两阶段对象写补全 `stageObjectCleanup` 与 `preview_payload` 引用检查；`transfer_assets` 改用确定性内容哈希 `plannedEntityID` 及 `PrepareWorkerObjects`/`BindTx` | `backend/internal/core/{document_export,transfer_jobs,ai_cross_entity,ai_translate,core,publication_public,ai_rag,object_writes,assets,drawings,mermaid_cache,document_import,transfer_assets}.go`、`ai_rag_test.go`、新增 `p8_r2_fixes_test.go`、`backend/internal/server/transfer_integration_test.go`（`TestDocumentExportCrossOrgIsolationIntegration`）及 `scripts/core-integration.mjs` 白名单 |
| 4 | P0-4 | `ai` SSRF 防护：`http.Transport` 未禁用环境代理（`HTTP_PROXY` / `HTTPS_PROXY` 环境变量会绕过安全 `DialContext`） | 显式设置 `Proxy: nil` | `backend/internal/ai/ssrf.go`、`ssrf_p23_test.go`（新增 `TestSSRFSafeClientIgnoresAmbientProxyEnv`） |
| 5 | P0-5 | `worker` Webhook 投递：`Claim` 未捕获 `available_at` 租约，后续 `Record` / shutdown release 未 fence `(attempts, available_at)`，租约过期被其他 Worker 接管后旧实例会破坏新租约或产生僵尸行 | `Claim` 通过 `RETURNING available_at` 记录 `LeaseUntil`；3 处 `Record` 更新与关闭释放均加 `AND attempts = $... AND available_at = $...`；返回 `errWebhookDeliveryFenced` 由 `ProcessOne` 安全忽略 | `backend/internal/worker/webhook_deliveries.go`、`webhook_db_test.go`（`TestWebhookDeliveryFencedAfterLeaseTakeoverAndShutdown`） |
| 6 | P0-6 | `worker` 导入归档：`importArchive` 在数据库事务内下载外链与上传 S3，且提交未校空间是否在运行态被归档或任务已被接管 | 拆分外链/S3 上传至事务外 `PrepareWorkerObjects`；写事务按 `organizations -> projects -> spaces (FOR SHARE)` 顺序加锁并复核非归档与任务 fencing，提交后再删除 `input.StorageKey` | `backend/internal/worker/transfer_import_jobs.go`、`transfer_import_jobs_test.go`（`TestImportArchiveFencedBeforeCommitPreservesStagingAndWritesZeroDocs`、`TestImportArchiveRejectsSpaceArchivedBeforeCommit`） |
| 7 | P0-7 | `worker` 自动激活构建：`CompleteBuildActivation` 在持有 `sites FOR UPDATE` 等锁的终态事务内执行 `storage.Get` 验证 ZIP，且候选 `manifest`/`effective_theme` 的 Go JSON 字节与 PostgreSQL `jsonb` 格式不一致会导致 identity 失配 | 新增 `PrepareAutoActivationVerification` 在事务外预验证候选与现行头 ZIP（直接读取 DB `jsonb` 字节保证 identity 严格一致），事务内通过 `CompleteBuildActivationWithVerified` 执行零 `storage.Get` 提交并在过期时重试一次 | `backend/internal/core/publication_activation.go`、`backend/internal/worker/publication_builds.go`、`publication_builds_test.go`（`TestAutoActivationVerifiesArchivesOutsideDBTransaction`）及 `scripts/worker-smoke.mjs` 名单注册 |
| 8 | P1（Renderer） | `site-renderer`：`gcDisk` 并发未串行化、未豁免其他站点内存热构建与在途构建、未清理超 5 分钟 `.tmp-*`；磁盘构建缺失时内存残留未逐出；pre-304 允许 `*` 通配符；`publicPageHeaders` ETag 未绑定运行期发布/挂载/Robots 配置；私有分析请求未设流式 16 KiB 上限 | 串行化 `gcDisk` 并豁免 `memory` + `inflight`、`>5m` `.tmp-*` 清理；新增 `evict(buildId)`；收紧 `{ allowWildcard: false }`；ETag 扩展 `PublicPageValidatorVariant`；`fetchPrivateAnalytics` 改用 `readRequestBodyWithinLimit(request, 16 * 1024)` | `apps/site-renderer/src/lib/{multiSiteCache,private}.ts`、`middleware.ts`、`tests/{multi-site,private}.test.ts`（`site-renderer` `260/260` 通过） |

---

## 3. 全量 10/10 根门禁验证结果

所有命令均在 `/Users/xiaogang/github/jacktea/DocFabric` 执行，因系统默认 `PATH` 存在 `go1.26.10`，统一按仓库钉死版本传入 `PATH="$HOME/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`（Go `1.25.5`、Node `24.12.0`、pnpm `12.21.0`、TypeScript `5.9.3`）。数据库与集成门禁均启动隔离的一次性容器（未触碰开发容器与 `:5173` / `:8080`）。

| 序号 | 根门禁 | 最后有效运行对应变更范围 | 退出码 | 实测关键结果 |
| --- | --- | --- | --- | --- |
| 1 | `pnpm toolchain:check` | 仓库工具链与目录所有权 | `0` | Go `1.25.5`; Node `24.12.0`; `pnpm@12.21.0`; TypeScript `5.9.3` |
| 2 | `pnpm validate-contracts` | 契约/Schema/Fixture（本轮零变更） | `0` | 9 个迁移输入、`kdoc-schema`、OpenAPI、MCP、Publication V1/V2/V3、搜索隔离矩阵（59 项 / 41 Core kinds / 0 违规）全部通过 |
| 3 | `pnpm codegen:check` | API 代码生成核对（本轮零变更） | `0` | `0.101.0`，`292 operations`，`941 cases`，Go / TS / manifest 可重现 |
| 4 | `pnpm db:smoke` | SQL 迁移与基线约束（本轮零变更） | `0` | Postgres 17.2；9 顺序迁移、147 张表、重放与不变量全绿 |
| 5 | `pnpm db:constraints` | 新库 + 渐进升级库约束矩阵（本轮零变更） | `0` | 新建库与升级探针双库全部 CHECK / TRIGGER 约束通过 |
| 6 | `pnpm worker:smoke` | 最终 `core/worker` 代码与 4 项新增 Worker DB 测试 | `0` | 29s；包含全部新增 4 项 Worker DB 测试与签名 Webhook / `SKIP LOCKED` / 优雅停机烟测全绿 |
| 7 | `pnpm test` | 最终全部生产代码（运行于补改 `transfer_integration_test.go` 与 `scripts/core-integration.mjs` 前） | `0` | `backend` Go 全包（`ai`/`core`/`worker`/`server` 等）全绿；根脚本 `126/126`、`admin-web` `834/834`、`site-renderer` `260/260`、`kdoc-editor` `336/336`、`kdoc-renderer` `96/96`、`kdoc-diff` `30/30`、`kdoc-markdown` `7/7`、`kdoc-tiptap` `158/158`、`ui` `13/13` 全绿 |
| 8 | `pnpm build` | 最终全部应用与包构建 | `0` | 全 10 个工作区包构建与 Astro SSG 10 页面生成通过 |
| 9 | `pnpm lint` | **最终全部改动文件之后** | `0` | Go `gofmt -l` / `go vet ./...`、全工作区 Prettier、`tsc --noEmit`、`check-ui-boundaries`（247 TSX）、`ui-hygiene-guard` 全绿 |
| 10 | `pnpm core:integration` | **最终全部改动文件之后** | `0` | `backend/internal/server` 集成套件全绿（含新增 `TestDocumentExportCrossOrgIsolationIntegration` `0.03s` PASS）；`110` Publication V1/V2/V3 manifests、`4308` HTTP 响应（292/292 操作）、`44` 组织档案事件、`3342` Core 事件、`346` 通知事件全部通过契约校对 |

说明：`lint` 与 `core:integration` 在最后一个测试文件及白名单脚本改动（`backend/internal/server/transfer_integration_test.go`、`scripts/core-integration.mjs`）之后完成全量重跑且退出码 `0`；`worker:smoke` 在最终 Worker/Core 生产与 Worker 测试改动之后通过；`test` 与 `build` 在全部非集成测试生产代码终稿之后通过（最后两次小改动仅涉 `transfer_integration_test.go` 的测试负载与 `core-integration.mjs` 白名单）。

---

## 4. 延后收口项定位

- 剩余中低风险 P1/P2 项、独立复审与原 7 项大型验收任务已统一合并登记在 [`docs/issues/phase-8/P8-T028.md`](../phase-8/P8-T028.md)（状态维持 `Planned`）及交接文件 [`docs/issues/handoffs/P8-T028-next-session.md`](../handoffs/P8-T028-next-session.md)。
- 另发现的两个非性能分支发布就绪问题（`ReaderLayout.astro` 独立导出 `siteId` 兼容、资产目录切换误请求 `/versions/1/content`）维持独立跟踪，不混入本轮或 `P8-T028` 提交。
