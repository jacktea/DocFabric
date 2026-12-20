# DocFabric Status

Last updated: 2026-12-19

本文件仅保留当前状态快照与尚未被代码/测试完全强制化的运维守卫。权威状态见 `git`、[registry.json](./docs/issues/registry.json)、[openapi.yaml](./api/openapi.yaml) 与 [manifest.json](./backend/migrations/manifest.json)；过程证据归 `docs/issues/evidence/`。

## Current Stage

- 仓库与镜像包当前为 **private**；最新提交、发布标签与契约版本以 `git` / Releases / [openapi.yaml](./api/openapi.yaml) / [manifest.json](./backend/migrations/manifest.json) 为准。
- Phase 0～8 与 Phase 9 AI 1·2 期（`P9-E02`～`P9-E06`）已全部收口，`P8-EXIT` 发布就绪复判为 `ready`（[P8-EXIT-release-readiness-r4.md](./docs/issues/evidence/P8-EXIT-release-readiness-r4.md)）；唯一维持 `Deferred` 的规划项为 `P9-E01`（Yjs 实时协同）。

## Phase Status

| Phase                          | Status                     | Scope                                                     |
| ------------------------------ | -------------------------- | --------------------------------------------------------- |
| Phase 0 Architecture Bootstrap | Done                       | 架构脚手架与工具链门禁                                    |
| Phase 1 Knowledge Core         | Done                       | 核心领域模型、空间与权限基础                              |
| Phase 2 Editor & Admin         | Done                       | 统一树、KDoc 编校、Diff、批注、画板与导入导出             |
| Phase 3 Publishing             | Done                       | 站点发布、SEO/重定向、Webhook、双端 MCP、CLI 与内嵌 Skill |
| Phase 4 Search                 | Done                       | 管理/读者双索引物理隔离                                   |
| Phase 5 FAQ                    | Done                       | FAQ 编校与发布载荷                                        |
| Phase 6 Developer Portal       | Done                       | OpenAPI 导入、契约阅读与 Try-It                           |
| Phase 7 Internal Knowledge     | Done                       | Team、RBAC、OIDC 与受限站点                               |
| Phase 8 Governance             | Done                       | 治理指标、全系统整改（Wave 0～5）与 `P8-EXIT`（`ready`）  |
| Phase 9 Collaboration & AI     | Deferred (Yjs) / Done (AI) | AI 1·2 期已交付；`P9-E01`（Yjs 实时协同）维持 `Deferred`  |

阶段划分与门禁详情见 [PLAN.md](./PLAN.md)、[GATES.md](./docs/issues/GATES.md) 与 [registry.json](./docs/issues/registry.json)。

## Immediate Next Steps

- **P3-E18 / P3-T084（Site Renderer Astro 7 与读者端 Starlight 风格优化）**：`P3-T084` 已收口 **Done / `self_review_passed`（自审）**，分支 `codex/astro7-reader-ui`（自 `main@80600595` 切出，仅本地提交；未 push、未合并、未发布）。Astro `5.4.2 → 7.5.2`、`@astrojs/node 9.0.0 → 11.2.1`，根 TS `5.9.3` 与 `openapi-typescript@7.13.0` 不变；修复 Astro 7 OIDC `returnTo` localhost 回归；renderer 镜像 prune 改用 es-module-lexer 静态图，arm64 镜像 258.0 MB（较 P3-T083 +1.06 MB）；读者端文档页去重复 H1、直排/侧栏/TOC/header 视觉收敛；收尾修复快捷搜索空模式胶囊、树/TOC guide line、TOC 单行缩略与左侧目录树滚动位置跨页保持。renderer 280/280、浏览器 49/49（5 模板 × 明暗 × 1440/390、axe 0）、根六项与 `pnpm peers check` 0；**未验证**远程 GitHub Actions（未 push）、linux/amd64 镜像与真实 Core/DB 受限站全栈（[证据](./docs/issues/evidence/P3-T084.md) · [浏览器报告](./docs/issues/evidence/P3-T084-browser-report.json) · [收口交接](./docs/issues/handoffs/P3-E18-closeout-next-session.md)）。registry 当前无 Ready/In Progress；下一方向 v1.2（Context Help SDK / 企业运维）须先范围拍板并登记，不能自动开工。
- **预发布快照（2026-12-19）**：`v1.0.12-beta.1`（`de71f085`）与 `v1.0.12-beta.2`（`a2faaaab`）已发布，Release 9/9 全绿；两者均遇「ACR server 镜像 job 挂起」，按「取消 run + `rerun --failed` 仅重跑该 job」处置成功。本地 `main` 与 `origin/main` 一致，无已合并待删分支；后续正式版 `v1.0.12` 打 tag 与部署仍需用户单独授权。
- `P3-T083`（发布镜像构建门禁与体积记录）已收口并随 `v1.0.11`（6ba9acb7）正式发布（Release 9/9 全绿，含体积记录步骤）：`deploy/README.md` 发布检查单新增本地构建 renderer 镜像（构建期 `runtime-deps` prune + smoke）与体积核对命令；`release-images.yml` 在构建推送后通过 `scripts/release-image-sizes.mjs` 把 `docfabric-server` / `docfabric-worker` / `docfabric-site-renderer` 的 `linux/amd64` / `linux/arm64` 解压体积与压缩 manifest 体积写入 Job Summary；可选体积预算告警未启用（需用户确认）。本地实测 renderer arm64 257.0 MB（256,968,950 B）/ amd64 237.4 MB（237,372,002 B），构建期 prune+smoke 通过，根 scripts 154/154、`pnpm lint` / `validate-contracts` / `codegen:check` 退出码 0（[证据](./docs/issues/evidence/P3-T083.md) · [收口交接](./docs/issues/handoffs/P3-T083-closeout-next-session.md)）。
- `P2-E32`（PDF 导出链路鲁棒性增强与故障隔离，[Spec](./docs/design/pdf-export-robustness-spec.md) · [P2-E32](./docs/issues/phase-2/README.md#p2-e32)）：[P2-T150](./docs/issues/phase-2/P2-T150.md) 与 [P2-T151](./docs/issues/phase-2/P2-T151.md) 均已收口并合入 `main` 且已推送 `origin/main`（b21767d8 代码 + aee659fd 收口文档，**Done / `self_review_passed` 自审**，2026-12-19 随 `v1.0.12-beta.1/.2` 预发布，[P2-T150 证据](./docs/issues/evidence/P2-T150.md) · [P2-T151 证据](./docs/issues/evidence/P2-T151.md) · [批次收口交接](./docs/issues/handoffs/P2-E32-closeout-next-session.md)）。
- `P2-E33`（DocFabric 原生无损导入导出格式 `.dfpkg`，[ADR-078](./docs/adr/ADR-078-native-lossless-package-format.md) · [Spec](./docs/design/native-lossless-package-spec.md) · [实施计划](./docs/plans/native-lossless-package-plan.md) · [P2-E33](./docs/issues/phase-2/README.md#p2-e33)）：[P2-T152](./docs/issues/phase-2/P2-T152.md)（契约底座 `64e070b1`）、[P2-T153](./docs/issues/phase-2/P2-T153.md)（纯 Go 编解码与重映射引擎 `1a9c735d`）、[P2-T154](./docs/issues/phase-2/P2-T154.md)（Core 单文档同步导出 + Worker Space/子树异步导出链路 `45eb8dc0`）、[P2-T155](./docs/issues/phase-2/P2-T155.md)（Core 与 Worker 原生包导入全链路，`pnpm core:integration` `297/297` 全绿）、[P2-T156](./docs/issues/phase-2/P2-T156.md)（Admin-Web 五大原生 `.dfpkg` 入口 + `docfabric` CLI 原生流式导入导出子命令，admin-web 904 tests / CLI tests / root test+build 全绿）与 [P2-T157](./docs/issues/phase-2/P2-T157.md)（真实隔离全栈两轮验收 `50/50 checks`、`0001..0014` 与 `0013→0014` 存量升级零丢失、23 类 KDoc 块全家桶无损往返、权限/篡改/失败零残留矩阵、CLI 与 Chromium/axe 四组合矩阵；修复 2 处 Admin Web 无障碍缺陷并补回归）均已标为 **Done / `self_review_passed` 自审**（[T152 证据](./docs/issues/evidence/P2-T152.md) · [T153 证据](./docs/issues/evidence/P2-T153.md) · [T154 证据](./docs/issues/evidence/P2-T154.md) · [T155 证据](./docs/issues/evidence/P2-T155.md) · [T156 证据](./docs/issues/evidence/P2-T156.md) · [T157 证据](./docs/issues/evidence/P2-T157.md) · [P2-E33 批次收口交接](./docs/issues/handoffs/P2-E33-closeout-next-session.md)）。`P2-E33` 批次已收口并合入 `main` 且已推送 `origin/main`（`64e070b1`..`a4b4856f` 共 6 笔提交，2026-12-19 快进合并，随 `v1.0.12-beta.1/.2` 预发布；无剩余 `Planned`/`Ready`/`In Progress` 条目）。
- `P8-E10`（`P8-T030`～`P8-T034`）已收口（Done / `self_review_passed` 自审；该批已随 `main` 推送 `origin/main` 并于 2026-12-19 随 `v1.0.12-beta.1/.2` 预发布）：`P8-T034` 两轮 100/500/1,000 并发真实隔离全栈压测 84/84 checks 通过，1,000 并发同 Organization 544 采样 `MultiXact*` 等待恒为 0、最大锁等待者 1、零 `40P01`，**父级 `FOR SHARE` 锁拐点裁定：无需改锁、不新立 ADR**（[证据](./docs/issues/evidence/P8-T034.md) · [机读报告](./docs/issues/evidence/P8-T034-report.json) · 批次交接 [P8-E10-closeout-next-session.md](./docs/issues/handoffs/P8-E10-closeout-next-session.md)）。`P3-T082`（site-renderer 镜像体积优化，Done / 自审）使 arm64 解压 589.8 MB → 257.0 MB。
- 后续演进路线见 [ROADMAP.md](./docs/plans/ROADMAP.md)；`P9-E01`（Yjs 实时协同）维持 `Deferred`，未经明确授权不启动。
- 待修正文档：[deploy/README.md](./deploy/README.md) 升级停机窗口把已发布迁移基线写成了 `0005`（实际 `v1.0.6` 止于 `0004`，存量升级会在单事务内应用 `0005` 起全部前向迁移）。
- 待真实 Agent 会话复测：`P3-E17` 内嵌 Skill 的 `disable-model-invocation` 属 Agent Skills 规范外字段（导致 `skills-ref validate` 退出码 `1`，属刻意取舍以禁止 Claude Code 自动触发），其触发限制与显式调用可用性尚未在真实 Agent 会话中实测。

## Risks / Watch Items

- **旧库升级前置（`0056`/`0057` 之前）**：若存量库含退役的 `crossSite` / `version:2` 历史内容，升级前须按 [document-links-excerpts-plan.md](./docs/plans/document-links-excerpts-plan.md) §4 清理并校验归零，再重新生成/激活站点。
- **存量库升级停机窗口（含迁移 `0007`）**：迁移运行器在单事务内执行全部待应用迁移；升级须按「停止 `server`/`worker` → `migrate` → 启动新版本」执行并预留停机窗口（约每 10 万文档 1 分钟，见 [deploy/README.md](./deploy/README.md)）。
- **Core ACL 写锁顺序（防 `40P01` 死锁）**：凡写权限派生表或直接 `UPDATE organizations` 的事务，须经 `projectSession.markAclMutation` 从第一把组织行锁起取 `FOR UPDATE`；新增事务须严格遵守「组织行（`lockOrganizationThrough`）→ 项目行 → 资源行」加锁顺序，并补入 `TestConcurrentAclMutationsIntegration` / `TestLockOrderInterleavingIntegration`。`P8-T034` 1,000 并发实测未出现父级 `FOR SHARE` 锁拐点，未经新立 ADR 不得放宽 `organizations` / `projects` 锁协议。
- **对象写两遍执行约束**：采用「验证事务 → 事务外 I/O → 权威事务」两遍执行的处理函数必须对同一请求幂等决策（实体 ID 用 `plannedID` 预生成、对象键不得依赖遍数）。
- **遗留只读表与权限双写同步**：17 张 `*_list_snapshots` 表已停用但尚未经前向迁移物理删除；修改权限来源规则时须同步更新 `spaceRoleSourcesSQL` 与 `core_space_role` 并运行 `TestP8T014KeysetIntegration`。
