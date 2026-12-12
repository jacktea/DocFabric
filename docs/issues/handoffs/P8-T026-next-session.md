# 交接 — 最后任务 P8-T026（1,000+ 文档 / 50 空间高并发真栈验收、10/10 根门禁与 V1 发布就绪复判）

- 交接生成时间：2026-12-13
- 交接来源：[P8-T024](../phase-8/P8-T024.md) 收口（Done / `self_review_passed`，两切片合并）
- 下一任务：[P8-T026](../phase-8/P8-T026.md)（Wave 5 / [P8-E09](../phase-8/README.md#p8-e09)，当前 `Planned` / `outline`，**最后一项**）
- 当前分支：`codex/perf-bugfix`（本地，未 push、未合并 `main`）

## 1. 当前进度摘要

- Wave 0～5 的 17 个 Issue（`P8-T009`～`P8-T025`）全部 Done 并合入本地分支；仅剩 `P8-T026` 验收与复判。
- Wave 0～1：组织锁降级、连接池/超时、Worker 死锁/锁泄漏/Watchdog、renderer OOM、迁移 `0007`、Keyset 分页（ADR-073）、后端 N+1 与对象 I/O 移出事务 + 条件 GET（ADR-074，OpenAPI `0.100.0`）。
- Wave 2：`http.ts` 共享缓存/去重/counts、列表服务端分页与防抖、轮询/SSE/Blob/吞错治理。
- Wave 3：编辑器/KDoc 热路径、site-renderer ManifestIndex/前置 304/单导航树、路由拆包 + Fixture 剥离 + DataTable memo/树虚拟滚动（首屏 338.9KB raw / 107.8KB gzip）。
- Wave 4：Analytics 增量保留 + 历史清理（迁移 `0008`）、Storage/Transfer/Search/AI/Worker 规模加固（迁移 `0009`、Fencing、Zip Bomb、Meili 分批、Hybrid 分步召回、空闲退避/优雅停机）。
- Wave 5：CLI/MCP 对齐、JSON/tx 吞错清理、site-entrypoint 事务化、基线文档同步；6 个巨型组件拆分 + 共享 `@docfabric/kdoc-markdown` 包 + 旧路由/硬编码清理。
- 9 项根门禁已在 T024 前多次通过；`core:integration` 292/292 操作、4308 响应零豁免；`worker:smoke` 9 迁移 + SIGTERM 干净退出；`db:smoke` 9 迁移 / 147 表；`codegen:check` 0.100.0 / 292 操作。

## 2. 下一任务的目标与验收锚点

规格以 [P8-T026.md](../phase-8/P8-T026.md) 为准，开工时把 Specification 从 `outline` 升为 `execution`。参考：

- 既有隔离全栈脚本：[P3-T074-acceptance.mjs](../evidence/P3-T074-acceptance.mjs)（两轮 + `--run gates` 模式）与 [scripts/acceptance-harness.mjs](../../../scripts/acceptance-harness.mjs)（PG/RustFS/Meili/Playwright/axe 资源管理）。
- 数据集：≥1,000 文档（多语种、长文、documentRef/snippetRef/drawingBlock/mermaid）、50 空间、200 FAQ、200 Snippet、500 素材、150 成员、公开站 + 受限站各 ≥1（含大构建 ZIP 与历史激活/回滚）。
- SLA：总览并发聚合请求 ≤6（另行记录治理顺序读）、空间网格 ≤3、Snippet 列表 ≤3；登录首屏 <400KB（gzip <130KB）、零 KaTeX CSS/Fixture；5 万字连续输入 P99 <16ms；同组织 20 并发混合读写无锁阻塞/死锁；counts <30ms、spaces <50ms、documents limit=50 <50ms 且零快照写事务；1,000 文档 Worker 全量构建/投影无死锁/超时死信/内存有界；site-renderer 10,000 随机 404 无 OOM、304 零读盘零重渲染、受限站普通页零全站 payload N+1、401 HTML 零 organizationId、Mermaid XSS 拦截。
- 两轮连续 0 fail / 0 unverified / 0 pageerror / axe 0 critical/serious。
- 10/10 根门禁：`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`、`worker:smoke`、`lint`、`test`、`build`。
- 产出：`docs/issues/evidence/P8-T026.md`、`P8-T026-report.json`、`P8-T026-gates.json`、更新 `registry.json` 的 `P8-EXIT.release_readiness`（baseline/result/review/evidence/commands）、STATUS 快照、收口交接 `docs/issues/handoffs/P8-E04-E09-closeout-next-session.md`。

## 3. 非目标与边界

- 不 push、不合并 `main`、不发布镜像；只做本地提交与验收证据。
- 不改冻结产品语义/OpenAPI 语义；验收中发现的真实回归可做最小修复并单独记录，不允许为“过验收”放宽断言或伪造数据。
- 不删除开发栈 `docfabric-dev-*` 与其他项目栈；两轮各自使用一次性容器，退出清理。

## 4. 环境与常用命令

- Go 命令带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`（默认 go1.26.10 会失败）；Go 测试 cwd 为 `backend`。
- 根门禁在仓库根执行；`pnpm db:smoke`/`core:integration`/`worker:smoke` 会自建一次性容器。
- Playwright 与 `@axe-core/playwright` 已在 devDependencies；admin-web 需先 `pnpm build` 生成 dist。
- 新 worktree 放 `/Users/xiaogang/github/jacktea/DocFabric-wt/`；按切片提交，防外部清理。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 仓库分支 codex/perf-bugfix 上执行最后一项 P8-T026：1,000+ 文档 / 50 空间 / 高并发真实隔离全栈两轮压力验收、10/10 根级门禁与 V1 发布就绪复判。

先读：AGENTS.md → docs/README.md → docs/issues/registry.json 中 P8-T026 条目 → docs/issues/phase-8/P8-T026.md → 本交接文件 → docs/plans/system-audit-remediation-plan.md §5 → docs/issues/evidence/P3-T074-acceptance.mjs 与 scripts/acceptance-harness.mjs → STATUS.md。

要求：
1. 开工前把 P8-T026.md 的 Specification 从 outline 升为 execution，在 registry.json 登记 Owner、In Progress 与基线提交。
2. 基于 P3-T074-acceptance.mjs 新建 docs/issues/evidence/P8-T026-acceptance.mjs：一次性 PG 17.2 + RustFS + Meili + 真实 server/worker/site-renderer + Playwright Chromium；两轮独立运行，每轮构造 ≥1,000 文档/50 空间/200 FAQ/200 Snippet/500 素材/150 成员/公开+受限站点/大构建 ZIP 与激活回滚，并实测 Plan §5 全部 SLA：总览并发请求 ≤6（治理顺序读单独记录）、空间网格 ≤3、Snippet ≤3、首屏 JS <400KB gzip<130KB 且零 KaTeX/Fixture、5 万字输入 P99<16ms、20 并发混合读写无死锁、counts<30ms/spaces<50ms/documents<50ms 且零快照写事务、1,000 文档 Worker 构建/投影无死锁/超时死信/内存有界、10,000 随机 404 无 OOM、304 零读盘零重渲染、受限站零全站 payload、401 HTML 零 organizationId、Mermaid XSS 拦截；两轮 0 fail/0 unverified/0 pageerror/axe 0 critical-serious。
3. 跑全仓 10/10 根门禁（toolchain:check、validate-contracts、codegen:check、db:smoke、db:constraints、core:integration、worker:smoke、lint、test、build），记录每条 cwd/退出码/关键输出到 P8-T026-gates.json。
4. 若实测发现真实回归，做最小修复并单独提交/记录；不得放宽断言、伪造数据或把未测写成通过。
5. 产出 P8-T026.md evidence 与 report.json；更新 registry.json 的 P8-EXIT.release_readiness（baseline=当前 HEAD、result=ready/not_ready、evidence、commands）、STATUS.md 快照与 docs/issues/handoffs/P8-E04-E09-closeout-next-session.md；中文文档与提交；完成后注明「自审」，不 push、不合并 main。
```
