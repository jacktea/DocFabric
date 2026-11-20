# DocFabric Status

Last updated: 2026-11-20

本文件只保留当前状态快照。任务交付的过程记录不在此追加：执行证据归目标 Issue 的 Execution Record 与 [docs/issues/evidence/](./docs/issues/evidence/)，历史流水账见 [docs/history/status-log.md](./docs/history/status-log.md)。任务状态唯一权威来源为 [docs/issues/registry.json](./docs/issues/registry.json)。

## Current Stage

- **V1 八个阶段（Phase 0～8）全部完成**：164/164 Issue 与 9/9 Gate（P0-EXIT～P8-EXIT）均为 Done / self_review_passed（自审，非独立审查）。V1 发布准备为单独评估：候选 `fdd941b` 复判结果 **not_ready**（证据 [P8-EXIT-release-readiness-r2](./docs/issues/evidence/P8-EXIT-release-readiness-r2.md)）。
- **主线**：2026-11-17 经用户授权快进合并并推送 `origin/main@3b1b1b9`。Phase 9（协同/AI）保持 Deferred。
- **主线已更新（2026-11-19）**：经用户授权，`codex/admin-ui-shadcn`（管理端 shadcn/ui 统一改造批次 P2-E16：P2-T053～T067；实体短 ID/可读性治理批次 P2-E17：P2-T068～T073，收口契约 OpenAPI **0.69.0 / 175 操作**、迁移 **0050（50 迁移 / 127 表）**，[ADR-052](./docs/adr/ADR-052-entity-id-readability-slugs.md) Accepted）与文档治理分支 `codex/docs-reorg`（文档地图/重组、时效与规划-实现分歧修正）一并快进合并并推送 `origin/main`；合并提交通过根六项 + codegen:check（全 exit 0）。此前 main@3b1b1b9（2026-11-17）。
- **身份可用性修订（2026-11-19，已合入 main @ `ef662ba`）**：新增全局唯一 `users.username` 与用户名/邮箱双入口登录；密码下限 12→8，管理端仅显示非阻断强度提示。契约 OpenAPI **0.71.0**、迁移 **0051（51 迁移 / 127 表）**，[ADR-043](./docs/adr/ADR-043-local-accounts-console-sessions.md) 追加修订；用户直接授权，未新建 registry Issue。
- **统一站点运行时与受管入口批次（2026-11-20，`codex/site-runtime-delivery` 已完成，本地未 push）**：已冻结 [ADR-053](./docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md)、[统一站点运行时 Spec](./docs/design/site-runtime-and-entrypoints-spec.md) 与 [实施计划](./docs/plans/site-runtime-delivery-plan.md)；Stage A [P3-T020](./docs/issues/phase-3/P3-T020.md) 已完成（Done / 自审通过：OpenAPI **0.72.0 / 187 操作**、迁移 **0052（52 迁移 / 130 表）**、组织级 `SiteRuntime` 与站点 `SiteEntrypoint`/`slug` Core API、`/api/v1/internal/runtime/resolve` 及异步 `/_internal/invalidate` 失效推送）；Stage B-1 [P3-T021](./docs/issues/phase-3/P3-T021.md) 已完成（Done / 自审通过：`apps/site-renderer` 默认无状态多站点 server、`/_healthz` 与令牌失效端点、2～5s 解析缓存、SHA-256 single-flight Public 物化与 `/_pub` immutable 缓存、Restricted 零缓存、全站 `mountPrefix` 与历史 `basePath` 兼容、fixture/export/private 回归）；Stage B-2 [P3-T022](./docs/issues/phase-3/P3-T022.md) 已完成（Done / 自审通过：`{mountPrefix}/_gateway/{search,analytics/*}` 同源代理与公开忽略/受限透传凭证、`/_docfabric/follow|arrive` 原 Host/全路径透明转发与单次消费、受限 401 OIDC+本地账号双入口/多组织选择/站内 `returnTo`/会话 Cookie 回种、managed 公开 HTML 零 `siteId`/`coreBaseUrl`；site-renderer 104 tests）；Stage C-1 [P3-T023](./docs/issues/phase-3/P3-T023.md) 已完成（Done / 自审通过：组织设置「站点渲染器」路由与视图、真实 `core-client` `SiteRuntime` 列表/详情/创建/强 `If-Match` 更新/Core 侧探活、成员只读且双重掩码 `internalUrl`、412 保留输入与确认重载；`apps/admin-web` 541 tests）；Stage C-2 [P3-T024](./docs/issues/phase-3/P3-T024.md) 已完成（Done / 自审通过：`apps/admin-web` 站点详情新增「域名与入口」页签，基于 `@docfabric/core-client` `0.72.0` 消费六项 `SiteEntrypoint`/`slug` 操作并保留强 ETag 与 409/412/422 问题映射；slug 修改 412 保留本地输入并可确认重载，运行时可切换、入口可验证/设主/不可逆撤销且已撤销历史折叠保留，`external_static` 展示激活快照与 SSG 导出命令；共享 `OpenLiveSiteButton` 接入站点头部/列表/总览/发布成功反馈四个触点，覆盖 ready/未激活/已停用/缺主入口/运行时异常五种状态且只使用 `primaryEntrypoint.url`；成员只读、归档冻结、弹窗焦点恢复；`apps/admin-web` lint 0 / 552 tests / build 0）；Stage D [P3-T025](./docs/issues/phase-3/P3-T025.md) 已完成（Done / 自审通过：真实隔离 PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker/Admin/单一多站点 Renderer + Chromium 全栈联合验收 57 条 PASS，覆盖三站同跑与后台直达、公开 HTML 零 `siteId`/`coreBaseUrl` 与同源 `/_gateway/*`、激活/回滚/停用不重启即时生效且制品摘要不变、受限 401 零泄露+本地账号同源登录+撤权即时 403+`no-store`/`Vary`、公开/受限跨站跳转、slug/入口防接管、export/fixture、axe 0 与 1440/390；并修复跨站 `basePath`、401 表单 Origin、`site_entrypoint` 分类与 0.72.0 冻结计数等集成断点；证据 [P3-T025](./docs/issues/evidence/P3-T025.md)）；根级 lint/test/build/validate-contracts/codegen:check、db:smoke/db:constraints、core:integration（3507 响应/187 操作/1477 事件）全部 exit 0。不重开历史 Gate，V1 发布准备继续独立评估。
- **站点访问入口生命周期 `P3-E06`（2026-11-20，`codex/site-runtime-delivery`，本地未 push）**：`P3-T026` 入口还原与 `P3-T027` 入口释放均已完成（Done / 自审通过）。`P3-T026`：OpenAPI **0.73.0 / 188 操作**、迁移 **0053（53 迁移 / 130 表）**；`POST /sites/{siteId}/entrypoints/{entrypointId}/restore` 支持同站点 `revoked → active`，`managed_default` 立即恢复、`custom_domain`/`external` 重置为待验证并签发新 token，跨站点 404/归档 409/`active` 幂等、强 ETag、`site-entrypoint-restore` 审计与失效推送；Admin「已撤销历史 → 还原」1440/390 + axe 0（证据 [P3-T026](./docs/issues/evidence/P3-T026.md)）。`P3-T027`：OpenAPI **0.74.0 / 189 操作**、迁移 **0054（54 迁移 / 130 表）**；`POST .../release` 支持 `revoked → released` 终态，手输 `host + basePath` 精确确认，部分唯一索引释放 `(host, basePath)` 且行保留审计，释放后任一站点可按正常验证规则重新登记、`allocateSiteSlug` 可复用已释放 `/s/{slug}`，released 行对 restore/revoke/verify/set-primary 返回 409 `ENTRYPOINT_RELEASED`；Admin「彻底删除」与只读「已释放（不可恢复）」区 1440/390 + axe 0（证据 [P3-T027](./docs/issues/evidence/P3-T027.md)）。`P3-E06` 联合收口已于 2026-11-20 完成（Done / 自审通过）：同一真实栈串联两项且渲染器不重启，覆盖 `managed_default` 撤销→还原即时恢复、`custom_domain` 还原后 404→重新验证 200、`active` 释放 409 / `confirmTarget` 422 / `released` 终态 409 与 DELETE 拒绝、释放地址跨站点重新登记、释放 `/s/{slug}` 复用与审计/强 ETag；E2E 80 条 report PASS、0 unverified，Admin 联合态 axe 0（证据 [P3-E06](./docs/issues/evidence/P3-E06.md)）。不重开历史 Gate，V1 发布准备继续独立评估。
- **部署打包收口 `P3-E07`（2026-11-20，`codex/site-runtime-delivery`，本地未 push）**：`P3-T028` 管理端生产产物嵌入 `docfabric-server` 已完成（Done / 自审通过，零契约变更）：`//go:embed` 在 `/admin/` 同源托管 admin-web（`GET /admin` 303、SPA fallback、`assets/` immutable + 内容 ETag/304、`index.html` `no-store`、穿越防护、未构建时占位页）；`DOCFABRIC_ADMIN_BASE` 只对 `console:embed` 注入 `/admin/` base，dev 5173、`vite preview`、截图脚本、P3-T025 E2E 与拓扑 B 根路径静态托管零回归；`csrfReject` 对同 Host Origin 始终放行，`DOCFABRIC_CONSOLE_ORIGINS` 仍是外部源白名单。验证：占位态/真实产物态 `go build`/`go vet`/`go test`、admin 565 tests、`validate-contracts`/`codegen:check`/`lint` 全 0，一次性真实栈浏览器登录→组织→项目→文档列表 + 路由/缓存/Origin 正反例 14 PASS（证据 [P3-T028](./docs/issues/evidence/P3-T028.md)）。`P3-T029` 部署编排收口随后完成（Done / 自审通过，零契约变更）：renderer 多阶段镜像（非 root `node`、multi-site、`pnpm deploy --prod`）与 backend `server`/`worker` distroless 镜像（内嵌 `/admin`、uid 65532）、compose `apps` profile 六服务一条命令 healthy、`gen-secret`/healthcheck 子命令、自托管部署与凭证文档；容器拓扑联合验收 **15 PASS / 0 unverified**（登录→建站→发布→访问真实站点、激活 27ms/回滚 24ms 不重启、受限 401/`no-store, private`+`Vary`/403、`ALLOW_LOOPBACK=false` SSRF 正例），非容器 `core:integration` 3549 响应 / 189 操作 / 1493 事件、admin 565、renderer 104、`admin-console-browser` 14 PASS（证据 [P3-T029](./docs/issues/evidence/P3-T029.md)）。**批次门槛复核已于 2026-11-20 完成（Pass / 自审通过，基线 `76b607e`，不写新功能）**：容器 e2e 复跑 15 PASS / 0 unverified（激活 21ms / 回滚 29ms、镜像 ID 与交付逐字节一致）、`core:integration` 3549 / 189 / 1493、admin 565、renderer 104、`admin-console-browser` 14 PASS、`validate-contracts` / `codegen:check` / 根 `lint` 全 0，交付验证全部可复现；文档面核对一致并修正部署打包 Spec 头部过期声明（证据 [P3-E07](./docs/issues/evidence/P3-E07.md)）。
- 当前契约事实以 [api/openapi.yaml](./api/openapi.yaml) 版本与 `pnpm validate-contracts` 为准；任务级交付事实以各 Issue Execution Record 与 evidence 为准。

## Immediate Next Steps

1. **`P3-E05` 已完成**（`P3-T020`～`P3-T025` 全部 Done / `self_review_passed`，本地提交未 push）。当前无自动授权的后续任务；下一步由用户调度。V1 发布准备维持 P8-EXIT 的 `not_ready` 独立评估口径，不因本批次收口自动改判。
2. **`P3-E06` 已收口**：`P3-T026` 入口还原、`P3-T027` 入口释放与批次联合验收均 Done / `self_review_passed`（OpenAPI 0.74.0 / 189 操作 / 迁移 0054，本地未 push；联合证据 [P3-E06](./docs/issues/evidence/P3-E06.md)；[Spec](./docs/design/site-entrypoint-lifecycle-spec.md) · [计划](./docs/plans/site-entrypoint-lifecycle-plan.md) · [ADR-053 增补](./docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--访问入口生命周期撤销还原与释放p3-e06-规划)）。`P3-E07` 部署打包：`P3-T028` 管理端嵌入 `/admin` 与 `P3-T029` renderer/Go 镜像 + compose `apps` profile 均已完成（Done / `self_review_passed`，证据 [P3-T028](./docs/issues/evidence/P3-T028.md)、[P3-T029](./docs/issues/evidence/P3-T029.md)），批次两项交付完毕，批次门槛复核已于 2026-11-20 Pass / `self_review_passed`（自审，证据 [P3-E07](./docs/issues/evidence/P3-E07.md)）；后续门禁/新批次由用户调度（[Spec](./docs/design/deployment-packaging-spec.md) · [计划](./docs/plans/deployment-packaging-plan.md) · [ADR-054](./docs/adr/ADR-054-console-embedding-and-deployment-packaging.md)）。
3. P2-E16/P2-E17 与文档治理分支已于 2026-11-19 合并推送 main；V1 发布准备维持单独评估口径，不因批次收口或新批次规划自动改判。
4. 登记或开启新批次任务时：计划文档放 [docs/plans/](./docs/plans/)，Spec 放 [docs/design/](./docs/design/)，交付记录只写 Issue Execution Record 与 evidence（见 [docs/README.md](./docs/README.md) 文档地图）。

## Phase Status

| Phase | Status | Notes |
| --- | --- | --- |
| Phase 0 Architecture Bootstrap | Done | P0-T001～T021（21/21）+ P0-EXIT；已合并 main |
| Phase 1 Knowledge Core | Done | P1-T001～T012（12/12）+ P1-EXIT（[证据](./docs/issues/evidence/P1-EXIT.md)） |
| Phase 2 Editor & Admin | Done | 原批 T001～T015 + P2-EXIT；post-gate 批次 P2-E05～E17（用户实测反馈与管理端治理）陆续收口，末批 P2-E17 于 2026-11-18 Done |
| Phase 3 Publishing | Done | P3-T001～T014 + P3-E04 跨站点引用（T015～T019）+ P3-EXIT（[证据](./docs/issues/evidence/P3-EXIT.md)）；增补 `P3-E05` 统一站点运行时（T020～T025）已完成，Stage D 证据 [P3-T025](./docs/issues/evidence/P3-T025.md)；增补 `P3-E06` 入口生命周期，`P3-T026` 还原（[证据](./docs/issues/evidence/P3-T026.md)）、`P3-T027` 释放（[证据](./docs/issues/evidence/P3-T027.md)）与批次联合收口（[证据](./docs/issues/evidence/P3-E06.md)）均已完成；`P3-E07` 部署打包：`P3-T028` 管理端内嵌 `/admin`（[证据](./docs/issues/evidence/P3-T028.md)）与 `P3-T029` renderer/Go 镜像 + compose `apps` profile（[证据](./docs/issues/evidence/P3-T029.md)）均 Done |
| Phase 4 Search | Done | P4-T001～T008 + P4-EXIT；双索引物理隔离落地（[证据](./docs/issues/evidence/P4-EXIT.md)） |
| Phase 5 FAQ | Done | P5-T001～T005 + P5-EXIT（[证据](./docs/issues/evidence/P5-EXIT.md)） |
| Phase 6 Developer Portal | Done | P6-T001～T007 + P6-EXIT；已合并 main@5511229（[证据](./docs/issues/evidence/P6-EXIT.md)） |
| Phase 7 Internal Knowledge | Done | P7-T001～T009（含 P7-E03 控制台身份扩展）+ P7-EXIT r2（[证据](./docs/issues/evidence/P7-EXIT-r2.md)） |
| Phase 8 Governance | Done | P8-T001～T007 + P8-EXIT；V1 发布准备复核 not_ready 单独评估（[退出证据](./docs/issues/evidence/P8-EXIT.md)） |
| Phase 9 Collaboration & AI | Deferred | 明确延后，V1 UI 不依赖；另行制定计划 |

阶段划分与门禁见 [PLAN.md](./PLAN.md) 与 [GATES.md](./docs/issues/GATES.md)；实时状态以 [registry.json](./docs/issues/registry.json) 为准。

## Risks / Watch Items

- 不要让 Tiptap JSON 直接成为永久领域格式。
- 不要把 Navigation 与 Collection Tree 合并。
- 不要让 Renderer 直接访问业务数据库。
- 读者端搜索不得索引 Draft，只消费当前 Site 的 Active Publication；管理端全状态按权检索已经确认，不得混用读者索引或泄露无权限标题/计数。
- 不要把 Site 与 Space 混为同一概念。
- 不要把 Document Management 误实现为独立于 Space 的文档仓库。
- 不要把 Collection 误实现成传统物理 Folder；多 Collection 是 membership，不是副本。
- 不要让 Document Editor 拥有一套独立内容树；可选树只能是当前 Space 的上下文导航。
- 不要把 Git/PR/CI 变成 DocFabric 的核心业务概念。
- 不要在作者操作界面暴露 AST、S3、Schema 等内部技术概念。
- 不要因为未来 AI/协同需求提前扩大 V1 Scope。
- 历史原型/自动评审记录中的 Pending 与提案仅作证据，不重开已拍板事项；实际实现仍须验证权限、并发、发布原子性、回滚、键盘焦点与响应式。
