# 交接 — P8-T028 治理与验收遗留收口

- 交接生成时间：2026-12-13
- 交接来源：2026-12-13 第 2 轮独立对抗评审与 P0/高危 P1 先行修复收口（[第 2 轮修复证据](../evidence/P8-independent-review-r2-fixes.md)）
- 下一动作：**待用户明确调度后开工 [P8-T028](../phase-8/P8-T028.md)**（`Planned`）；在此之前不自动开始
- 当前工作树：`/Users/xiaogang/github/jacktea/DocFabric`，分支 `codex/perf-bugfix`；本地提交，未 push、未合并 `main`

## 1. 当前进度摘要

- Wave 0～5（`P8-T009`～`P8-T027`）全部 Done / `self_review_passed`。
- **第 2 轮独立对抗评审发现的 7 个 P0 + 紧邻高危 P1 已先行修复并本地提交**：
  - 前端 3 处 React Hooks 违反白屏（`SiteManagementView`/`MembersPermissionsView`/`SiteSourcesTab`）、`ApiDefinitionManagementView` `columns` 依赖、`http.ts` `setHttpPrincipal` + pre-aborted signal、工作区 `packages/kdoc-editor` `editorJSON` `undefined` 属性回归收口；
  - `packages/kdoc-renderer` Mermaid SVG `<style>` CDATA XSS 绕过与 CSS 转义/混合引号 `url(...)` 绕过；
  - Backend Core：`exportDocument`/`createDocumentExportJob` 跨组织隔离与事务外准入、3 处 `ai_jobs` 锁序倒挂、`ensurePublicHeadCache` `sync.Once` 竞态、RAG 多 `X-Forwarded-For` Header 拼接、`deleteTransferJob` 提交后删对象、`objectReferenced` 补 `preview_payload->>'storageKey'`、5 处引用检查清理、`ImportImagePipeline` 稳定内容指纹 `plannedEntityID`；
  - SSRF 客户端 `Proxy: nil` 封堵环境变量代理绕过；
  - Worker 3 项 P0：`webhook_deliveries` `(attempts, available_at)` Fencing、`transfer_import_jobs` 事务外 HTTP/S3 + 组织→项目→空间锁序防归档 TOCTOU + 原子提交与成功后删 staging ZIP、`publication_builds` 自动激活事务外 ZIP 校验；
  - `site-renderer`：`gcDisk` 串行化并豁免全部热内存/在途构建 + 503 驱逐、`publicPageHeaders` 绑定分发/挂载配置 + 前置 304 禁用 `*` 通配、`fetchPrivateAnalytics` 16 KiB 流式体上限。
- 根门禁 `10/10` 退出码 `0`（见 [P8-independent-review-r2-fixes.md](../evidence/P8-independent-review-r2-fixes.md)）。
- V1 发布就绪复判仍为 `not_ready`（仅余 P8-EXIT r2 两项残余，待用户授权处理）。

## 2. 代码、契约与证据锚点

- 锁序不变量与统一模式：`backend/internal/core/projects.go` 的 `lockOrganizationThrough` / `orgLocks` / `markAclMutation`；
- 确定性交错测试骨架：`backend/internal/server/lock_order_integration_test.go`；
- Worker 事务外准备与预校验：`backend/internal/core/transfer_assets.go`（`PrepareWorkerObjects`/`BindTx`）、`backend/internal/core/publication_activation.go`（`PrepareAutoActivationVerification`/`CompleteBuildActivationWithVerified`）；
- 第 2 轮修复回归证据与 10/10 门禁台账：[P8-independent-review-r2-fixes.md](../evidence/P8-independent-review-r2-fixes.md)；
- 本轮未修遗留与本任务范围：[P8-T028](../phase-8/P8-T028.md)。

## 3. 已知限制与注意事项

- 认证域 5 条 `40P01` 死锁环、`history_cleanup.go` 游标嵌套/16 张 snapshot 表/缺索引、对象清理墓碑/出事务、`chunk_projection` 重试 Fencing、AI Watchdog/重复计费、混合搜索 `Total` 截断、`mcp_admin` 事务内 S3、RAG 全局 LRU/IPv6 `/64`、`DataTable` 残余 memo 击穿 + render counter、50MB+ 构建与 S3 503 注入、Analytics/RAG 压测、demo 全页面、刷新 `pnpm console:embed`、清理 7 个 worktree 与文档漂移均已合并登记于 [P8-T028](../phase-8/P8-T028.md)。
- 迁移 `0007` 仍是单事务，升级需停机窗口（约每 10 万文档 1 分钟）；若在 `P8-T028` 为历史表补索引，必须新增前向迁移（禁止修改 `0001`～`0009` 校验和）。
- 主工作区 `backend/internal/console/dist`（git 忽略）仍为旧构建；打包/合并前须执行 `pnpm console:embed`。
- 开发栈（`docfabric-dev-*` 容器与 `:5173` / `:8080` 进程）属用户所有；验证一律使用一次性隔离环境。

## 4. 非目标与边界

- 不 push、合并 `main`、打 tag、发布镜像或部署；等待用户明确授权。
- 不重开已 Done Issue 的验收结论；不修改冻结产品语义；已应用迁移的校验和不可改。
- 不自动开始 `P9-E01`（Yjs 实时协同，`Deferred`）；P8-EXIT r2 两项残余需用户授权后沿批次收口交接处理。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 的 codex/perf-bugfix 分支上执行 P8-T028「治理与验收遗留收口：认证域锁序、清理与检索 P1、T026 出口指标实测与工程收尾」。不要自动 push / 合并 / 打 tag / 部署，也不要自动开始 P9-E01 或 P8-EXIT r2 残余。

先读：AGENTS.md → STATUS.md → docs/issues/registry.json 中 P8-T028 条目 → docs/issues/phase-8/P8-T028.md → docs/issues/evidence/P8-independent-review-r2-fixes.md → docs/issues/handoffs/P8-T028-next-session.md（本文件）。

当前事实：
- Wave 0～5 与第 2 轮评审阻断项（7 个 P0 + 紧邻高危 P1，含原 P8-T028 #2 Worker importArchive）已修复并本地提交（根门禁 10/10 exit 0）。分支只在本地，未 push。
- ACL 写入规则：凡写权限派生表或直接 UPDATE organizations 的事务，必须经 projectSession.markAclMutation 从第一把组织行锁起取 FOR UPDATE；新增此类写入时同步补入 TestConcurrentAclMutationsIntegration。

请按 P8-T028 的 Scope 逐项推进：
1) 修复认证域首锁与组织成员/凭证操作的 5 条 40P01 死锁环并补确定性交错并发测试；
2) 修复 Worker history_cleanup（关闭游标/补清 16 张 snapshot 表/处理缺索引）、drawing/transfer/asset_cleanup 墓碑与事务外删 S3、chunk_projection 重试 Fencing 与共享 locker、RecoverStaleAIJobs 与翻译重复计费；
3) 修复 Core 混合搜索 Total 截断与短页、mcp_admin 事务外 S3、RAG 全局 LRU/IPv6 防绕过；
4) 修复 DataTable 残余 memo 击穿并补运行期 render counter 断言、SplitBlockRow __html、listAll 残余与循环保护，以及 site-renderer 受限站 /llms.txt & *.md 过度拉取和缓存失效细节；
5) 实测 50MB+ 站点构建峰值内存与 S3 503 退避重试（勾选 P8-T023 对应验收项）、Analytics 保留线性度与历史表上限、RAG 限流真实网关压测、demo=fixture 全页面验收；
6) 执行 pnpm console:embed 刷新内嵌控制台并写入发布检查单，清理 7 个遗留本地 worktree（t017/t018/t021/t024a/t024b/t025/t026）及仓库文档状态漂移。

硬性要求：任务完成后本地提交本次任务代码与文档（按任务范围 git add，不用 git add -A / -u，不 push），同步 P8-T028 的 Execution Record、registry.json 与 STATUS.md 快照；并生成下一任务的 docs/issues/handoffs/<NEXT-ID>-next-session.md（含可直接复制的启动提示词），该提示词同样必须写入本条「本地提交、不 push、再生成下一份 handoff」的要求。下一任务保持 Planned / Ready，不自动开始。
验证只用一次性隔离环境，不触碰 docfabric-dev-* 容器与 :5173 / :8080 进程。
```
