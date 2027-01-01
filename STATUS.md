# DocFabric Status

Last updated: 2027-01-01

本文件仅保留当前状态快照与尚未被代码/测试完全强制化的运维守卫。权威状态见 `git`、GitHub Issues、[openapi.yaml](./api/openapi.yaml) 与 [manifest.json](./backend/migrations/manifest.json)；v0～v1.1 详细批次记录见 [status-log-2026-12-29.md](./docs/history/status-log-2026-12-29.md) 与 Git Tag `archive/v1.1-legacy-docs`。

## Current Stage

- **发布基线**：仓库公开可读（raw 匿名可访问）；GHCR 镜像私有，默认拉取源为阿里云 ACR 公开源（见 `deploy/install.sh`）。
  - **`v1.1.0` 正式版**已于 2026-12-29 发布（`main@65cdcedc`，Release run `52455237040` 全绿，GHCR/ACR `latest` 与 `1.1` 浮动标签指向 `v1.1.0`）：涵盖多类型文档与独立画板（`P2-E36`）、KDoc 块级权限 / `section` / `documentInclude` 跨文档组合（`P2-E37`）、以及外部 `@jacktea/kdoc-*` `v0.0.3` 切换。
  - **`v1.1.1-beta.1` 预发布**已于 2026-12-29 发布（`main@7e9dc898`，Release run `52478063782` 全绿，`latest` 仍指向 `v1.1.0`）：同步修复后的 `@drawing-board/designer` tarball（纯 HTTP 下 `crypto.subtle` 不可用时回退纯 JS SHA-256），并迁移 `scripts/p2-t121-drawing-worker-smoke.mjs` 至 Vite 8 `rolldownOptions`。
  - **`v1.1.1-beta.2` 预发布**已于 2026-12-31 发布（`main@8da9d4ae`，Release run `52944429881` 全绿，`latest` 仍指向 `v1.1.0`）：外部 `github.com/jacktea/kdoc` 与 `@jacktea/kdoc-*` 升级至 `v0.1.2` 并同步 KDoc Schema 镜像与 codegen 生成物。
  - **`v1.1.1-beta.3` 预发布**已于 2027-01-01 发布（`main@55e025c2`，Release run `53145602635` 全绿，`latest` 仍指向 `v1.1.0`）：冲突弹窗接入三方合并与两方逐块合并（覆盖四个入口）并优化窄屏布局，修复画板草稿 SVG 请求非法缓存参数导致的 400 破图。
- **历史任务收口**：Phase 0～8、Phase 9 AI 1·2 期、`v1.2-C`、`v1.2-A`、`P2-E35`～`P2-E37` 共 389 项本地任务与 9 个门禁均已全部 `Done`；唯一维持 `Deferred` 的规划项为 Yjs 实时协同（`P9-E01`）。
- **契约与迁移基线**：以 [api/openapi.yaml](./api/openapi.yaml)（`0.110.0` / 350 操作）与 [manifest.json](./backend/migrations/manifest.json)（20 份迁移 `0001`～`0020`）为准。

## Active Tracker & Next Direction

- **任务追踪已切换至 GitHub Issues**（遵循 `/setup-matt-pocock-skills` 约定，见 [issue-tracker.md](./docs/agents/issue-tracker.md) 与 [triage-labels.md](./docs/agents/triage-labels.md)）；旧本地 `docs/issues/` 体系已封存于 Git Tag `archive/v1.1-legacy-docs`。
- **后续路线**：见 [ROADMAP.md](./docs/plans/ROADMAP.md)（下一候选项 `v1.2-B` 企业身份与细粒度安全、`v1.2-D` Context Help SDK、`v1.3`、`v2.0` 与 `P9-E01` Yjs 实时协同；按需启动时再新建 GitHub Issue）。

## DX Notes

- `pnpm console:embed` 会以 `base=/admin/` 覆盖 `apps/admin-web/dist`；若紧接着运行依赖根路径 `/` `apps/admin-web/dist` 的 E2E 脚本，需先重跑 `pnpm --dir apps/admin-web build`。
- 历史脚本 `scripts/site-runtime-e2e.mjs` 与 `scripts/site-reader-core.mjs` 仍残留已退役的 `membership` / `collectionId` 字段，待按需清理。
- `P3-E17` 内嵌 Skill 的 `disable-model-invocation` 属 Agent Skills 规范外字段（刻意取舍以禁止自动触发），真实外部 Agent 会话中的触发限制尚未实测。

## Risks / Watch Items

- **旧库升级前置（`0056`/`0057` 之前）**：若存量库含退役的 `crossSite` / `version:2` 历史内容，升级前须按 [p3-t036-cleanup-drill.mjs](./scripts/p3-t036-cleanup-drill.mjs) 与历史计划（`git show archive/v1.1-legacy-docs:docs/plans/document-links-excerpts-plan.md`）清理并校验归零，再重新生成/激活站点。
- **存量库升级停机窗口（含迁移 `0007`）**：迁移运行器在单事务内执行全部待应用迁移；升级须按「停止 `server`/`worker` → `migrate` → 启动新版本」执行并预留停机窗口（约每 10 万文档 1 分钟，见 [deploy/README.md](./deploy/README.md)）。
- **Core ACL 写锁顺序（防 `40P01` 死锁）**：凡写权限派生表或直接 `UPDATE organizations` 的事务，须经 `projectSession.markAclMutation` 从第一把组织行锁起取 `FOR UPDATE`；新增事务须严格遵守「组织行（`lockOrganizationThrough`）→ 项目行 → 资源行」加锁顺序，并补入 `TestConcurrentAclMutationsIntegration` / `TestLockOrderInterleavingIntegration`。1,000 并发实测未出现父级 `FOR SHARE` 锁拐点，未经新立 ADR 不得放宽 `organizations` / `projects` 锁协议。
- **对象写两遍执行约束**：采用「验证事务 → 事务外 I/O → 权威事务」两遍执行的处理函数必须对同一请求幂等决策（实体 ID 用 `plannedID` 预生成、对象键不得依赖遍数）。
- **权限双写同步**：17 张 `*_list_snapshots` 表已由迁移 `0017` 物理删除；修改权限来源规则时须同步更新 `spaceRoleSourcesSQL` 与 `core_space_role` 并运行 `TestP8T014KeysetIntegration`。
