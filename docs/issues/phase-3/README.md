# Phase 3 — Publishing

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段原批 P3-T001～P3-T014（3 个 Epic）已完成 execution 细化和实现验证，单独自审后 Done / self_review_passed（**14/14**）；P3-EXIT 联合门禁已于 2026-10-30 判定 **Done / self_review_passed（自审，非独立审查）**，退出标准 1/2/3 均 Pass。其后阶段退出增补批次：P3-E04 跨站点文档引用（P3-T015～T019）、P3-E05 统一站点运行时（P3-T020～P3-T025）均已 Done / self_review_passed；P3-E06 入口生命周期（P3-T026～P3-T027）于 2026-11-20 登记并已完成两项（Done / self_review_passed），联合收口已于 2026-11-20 完成（Done / self_review_passed，自审；证据 [P3-E06](../evidence/P3-E06.md)）；P3-E07 部署打包收口（P3-T028～P3-T029）于 2026-11-20 登记并已完成两项（Done / self_review_passed）：`P3-T028` 管理端内嵌 `/admin`、`P3-T029` renderer/Go 镜像与 compose `apps` profile（证据 [P3-T028](../evidence/P3-T028.md)、[P3-T029](../evidence/P3-T029.md)）；P3-E08 站点 slug 与默认托管地址 1:1 派生收敛（P3-T030～P3-T031）于 2026-11-20 登记，两项均已完成（Done / `self_review_passed`，自审；`P3-T030` 迁移/Core/契约、`P3-T031` Admin 交互与真实栈联合验收；证据 [P3-T030](../evidence/P3-T030.md)、[P3-T031](../evidence/P3-T031.md)）。2026-11-21 登记 P3-E09（P3-T032～P3-T036，五项均已完成）：按 [ADR-055](../../adr/ADR-055-author-centric-document-links-and-excerpts.md) 退役显式跨站点引用，改为作者侧文档身份链接、发布期文字降级与冻结段落摘录；`P3-T032` 已完成 KDoc V1 收敛、Publication V2 合同、OpenAPI `0.76.0`、跨站点退役与迁移 `0056`（Done / `self_review_passed`，自审，证据 [P3-T032](../evidence/P3-T032.md)）；`P3-T033` 已完成 Core/Worker 链接降级、摘录冻结、诊断/告警/Audience 风险、V2 写入与迁移 `0057`（OpenAPI `0.77.0`；Done / `self_review_passed`，自审，证据 [P3-T033](../evidence/P3-T033.md)）；`P3-T036` 已完成真实栈联合验收与数据清理演练（41 PASS / 0 unverified；证据 [P3-T036](../evidence/P3-T036.md)），P3-E09 批次已收口。2026-11-21 用户直报增补 `P3-T037`（阅读浮层、整篇文档链接、导航文档层级、搜索前缀与侧栏计数）已完成 Done / `self_review_passed`（自审，证据 [P3-T037](../evidence/P3-T037.md)）。历史进展记录见 [归档](../../history/phase-status-notes.md#phase-3标题前日志)。状态始终以注册表为准。

## P3-E01

Site Configuration & Resolution

- [P3-T001 — Site 管理、概览与草稿设置](P3-T001.md)
- [P3-T002 — 内容来源与 Locale 解析](P3-T002.md)
- [P3-T003 — 独立 Site Navigation Builder](P3-T003.md)
- [P3-T004 — 主题与读者呈现配置](P3-T004.md)
- [P3-T005 — 不可变 Publication 快照生成](P3-T005.md)

## P3-E02

Build, Preview & Activation

- [P3-T006 — Outbox 构建任务与候选制品](P3-T006.md)
- [P3-T007 — 草稿预览与过期检测](P3-T007.md)
- [P3-T008 — 显式激活与无告警自动激活](P3-T008.md)
- [P3-T009 — 发布历史与历史制品回滚](P3-T009.md)

## P3-E03

Reader & Publishing Acceptance

- [P3-T010 — 公开 Help Center 与文档阅读](P3-T010.md)
- [P3-T011 — 公开访问与 Audience 风险确认](P3-T011.md)
- [P3-T012 — 归档影响、站点停用与读者访问](P3-T012.md)
- [P3-T013 — 首次使用引导闭环](P3-T013.md)
- [P3-T014 — 发布联合验收](P3-T014.md)

## Exit

[P3-EXIT](../GATES.md#p3-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。

## P3-E04

### 文档链接发布与跨站设计（2026-11-16 退出后增补）

[统一 Spec](../../design/document-links-spec.md)。依赖与 Owner 以注册表为准。历史阶段门禁沿用原判定。

- [P3-T015](P3-T015.md)：发布引用诊断与站内跳转联合验收，Done / self_review_passed（自审）。
- [P3-T016](P3-T016.md)：跨站点文档引用规则与契约设计，见 [ADR-049](../../adr/ADR-049-cross-site-document-links.md)。
- [P3-T017](P3-T017.md)：正式合同与消费兼容，Done / self_review_passed（自审），见[合同说明](../../design/cross-site-document-links-contract-v2.md)与[证据](../evidence/P3-T017.md)。
- [P3-T018](P3-T018.md)：发布解析与受控读者导航，Done / self_review_passed（自审），见[运行时说明](../../design/cross-site-reader-runtime.md)与[证据](../evidence/P3-T018.md)。
- [P3-T019](P3-T019.md)：作者入口与端到端联合验收，Done / self_review_passed（自审），见[证据](../evidence/P3-T019.md)。

ADR-049 D1–D6 已人工确认。P3-T017 已交付合同；P3-T018 已完成解析与受控 Reader 导航；P3-T019 已交付作者入口（OpenAPI 0.64.0 / 172 操作、`EditorialKDoc` 联合 V1／V2、`DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS` 默认关闭的写入开关、联合权限选择读、真实两站与停写回退联合验收）；P3-E04 全部交付，未 push／merge／deploy。

## P3-E05

### 统一站点渲染运行时、受管访问入口与后台直达闭环（2026-11-19，进行中）

[统一站点运行时 Spec](../../design/site-runtime-and-entrypoints-spec.md) · [ADR-053](../../adr/ADR-053-unified-site-runtime-and-entrypoints.md) · [实施计划](../../plans/site-runtime-delivery-plan.md)。依赖与 Owner 以 [registry.json](../registry.json) 为准，不重开已通过的 `P3-EXIT` 历史门禁。

- [P3-T020](P3-T020.md)：站点运行时（`SiteRuntime`）与受管入口契约、迁移与 Core API（Stage A），Done / `self_review_passed`（自审；OpenAPI `0.72.0` / 187 操作、迁移 `0052` / 130 表、Core `SiteRuntime`/`SiteEntrypoint`/`resolve` 与异步失效推送）
- [P3-T021](P3-T021.md)：`site-renderer` 升级为无状态多站点统一运行时与不可变缓存（Stage B-1），Done / `self_review_passed`（自审；默认 multi-site server、`/_healthz` 与令牌失效端点、2～5s 解析缓存、SHA-256 single-flight Public 物化与 `/_pub` immutable 资源、Restricted 零缓存、`mountPrefix` 贯通与 legacy `basePath` 兼容、fixture/export/private 回归）
- [P3-T022](P3-T022.md)：读者端全链路同源网关与受限站点本地账号登录（Stage B-2），Done / `self_review_passed`（自审；`{mountPrefix}/_gateway/{search,analytics/*}` 服务端代理、`/_docfabric/follow|arrive` 原 Host/全路径透明转发与单次消费、受限 401 OIDC+本地账号双入口与多组织选择、会话 Cookie 回种与站内 `returnTo` 校验、managed 公开 HTML 零 `siteId`/`coreBaseUrl`；site-renderer 104 tests）
- [P3-T023](P3-T023.md)：管理端组织设置：站点渲染器（Site Runtimes）管理与健康诊断（Stage C-1），Done / `self_review_passed`（自审；组织导航「站点渲染器」路由、真实 Core `SiteRuntime` 服务（强 ETag/`If-Match`、`Idempotency-Key`、401/403/404/409/412/422/428 映射）、管理员新建/编辑/设默认/停用与 Core 侧一键探活、成员只读且双重隐藏 `internalUrl`、412 保留输入与确认重载、部署环境变量指引与离线 fixture；`apps/admin-web` lint 0 / 541 tests / build 0）
- [P3-T024](P3-T024.md)：管理端站点域名入口配置与全链路「访问真实站点」直达闭环（Stage C-2），Done / `self_review_passed`（自审；站点「域名与入口」页签、0.72.0 入口/slug 服务与强 ETag 412 保留输入、运行时切换与不可逆撤销、外部静态导出指引、共享 `OpenLiveSiteButton` 四触点与五种访问状态、成员只读/归档冻结；`apps/admin-web` lint 0 / 552 tests / build 0）
- [P3-T025](P3-T025.md)：统一站点运行时全栈联合验收、本地工作流与文档收口（Stage D），Done / `self_review_passed`（自审；真实隔离 PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker/Admin/单一多站点 Renderer + Chromium 共 57 条 PASS，覆盖多站直达、公开 HTML 零内部标识与同源网关、激活/回滚/停用即时生效、受限本地登录与撤权 403、公开/受限跨站跳转、防接管、export/fixture、axe 0 与 1440/390；证据见 [P3-T025](../evidence/P3-T025.md)）

## P3-E06

### 站点访问入口生命周期：撤销后可还原、彻底删除（释放占位）（2026-11-20）

[入口生命周期 Spec](../../design/site-entrypoint-lifecycle-spec.md) · [ADR-053 增补](../../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--访问入口生命周期撤销还原与释放p3-e06-规划) · [实施计划](../../plans/site-entrypoint-lifecycle-plan.md)。`P3-T026` 与 `P3-T027` 均已完成（自审），`P3-E06` 联合收口已于 2026-11-20 完成（Done / `self_review_passed`，自审；联合证据 [P3-E06](../evidence/P3-E06.md)）；依赖与 Owner 以 [registry.json](../registry.json) 为准，不重开已通过的 `P3-EXIT` 历史门禁。

- [P3-T026](P3-T026.md)：站点入口还原（撤销后同站点自助恢复；`managed_default` 直接恢复，`custom_domain`/`external` 强制重新验证；OpenAPI `0.73.0` / 188 操作、迁移 `0053`），Done / `self_review_passed`（自审；同站点还原 + 跨站点 404 + 幂等 + 归档 409 + 非 managed 必须重置 verified 的触发器兜底 + 审计 + Admin「已撤销历史 → 还原」1440/390 axe 0；证据 [P3-T026](../evidence/P3-T026.md)）
- [P3-T027](P3-T027.md)：站点入口释放（彻底删除语义；`revoked → released` 终态、部分唯一索引释放 `(host, basePath)`、`allocateSiteSlug` 忽略已释放占位；OpenAPI `0.74.0` / 189 操作、迁移 `0054`），Done / `self_review_passed`（自审；active 409 + confirmTarget 422 + 幂等 + 终态 409 + 跨站重新登记/验证 + released slug 复用 + 审计 + Admin「彻底删除」/只读已释放区 1440/390 axe 0；证据 [P3-T027](../evidence/P3-T027.md)）
- `P3-E06` 联合收口：真实栈同一次运行串联两项（`managed_default` 恢复即服务、`custom_domain` 重新验证前后 404→200、释放 409/422/终态与 DELETE 拒绝、跨站重新登记、slug 复用、审计与强 ETag），Admin 联合态只读区 axe 0；Done / `self_review_passed`（自审；80 条 report PASS / 0 unverified；证据 [P3-E06](../evidence/P3-E06.md)）

## P3-E07

### 部署打包收口：管理端嵌入 Core 与三单元交付（2026-11-20）

[部署打包 Spec](../../design/deployment-packaging-spec.md) · [ADR-054](../../adr/ADR-054-console-embedding-and-deployment-packaging.md)（含 UI 密钥界面、renderer 维护页、Go 化 renderer 等否决记录）· [实施计划](../../plans/deployment-packaging-plan.md)。依赖与 Owner 以 [registry.json](../registry.json) 为准，不重开已通过的 `P3-EXIT` 历史门禁。

- [P3-T028](P3-T028.md)：admin-web 生产产物 `go:embed` 嵌入 `docfabric-server`（`/admin` 同源托管、`DOCFABRIC_ADMIN_BASE` 注入 `/admin/` base、`console:embed` 构建编排、immutable/no-store 缓存头、同源 Origin 始终放行、路由/穿越回归；零契约变更；dev 工作流不变），Done / `self_review_passed`（自审；占位态与真实产物态 build/vet/test、admin 565 tests、真实栈浏览器登录→组织→项目→文档列表 + 14 PASS；证据 [P3-T028](../evidence/P3-T028.md)）
- [P3-T029](P3-T029.md)：部署编排收口（renderer 容器镜像、Go 二进制镜像、compose `apps` profile 一条命令全栈、`DOCFABRIC_RENDERER_SECRET` 生成与注入口径文档、容器拓扑联合验收含受限站点回归），Done / `self_review_passed`（自审；多阶段非 root 镜像与 distroless server/worker、`gen-secret`/healthcheck 子命令、六服务 healthy + 浏览器登录/建站/发布/直达 + 激活 27ms/回滚 24ms + 受限 401/no-store/Vary/403 + `ALLOW_LOOPBACK=false` SSRF 正例，容器验收 15 PASS；零契约变更；证据 [P3-T029](../evidence/P3-T029.md)）
- 批次门槛复核：2026-11-20 **Pass / `self_review_passed`**（自审，基线 `76b607e`，不写新功能）：容器 e2e 复跑 15 PASS / 0 unverified（激活 21ms / 回滚 29ms、镜像 ID 与交付一致）、`core:integration` 3549 / 189 / 1493、admin 565、renderer 104、`admin-console-browser` 14 PASS、`validate-contracts` / `codegen:check` / 根 `lint` 全 0；文档面核对一致并修正部署打包 Spec 头部过期声明（证据 [P3-E07](../evidence/P3-E07.md)）
- [P3-T082](P3-T082.md)：用户直报 `docfabric-site-renderer` 镜像体积优化（2026-12-17，标准档）：`mermaid` 归位为 `kdoc-renderer` 的 devDependency、新增 `scripts/renderer-runtime-deps.mjs`（esbuild metafile 可达性裁剪 + 构建期 `smoke`）、Dockerfile `runtime-deps` 阶段执行裁剪与自检；`sharp` 随裁剪移除（保持现状行为）；修复两处测试环境变量名笔误；同步修复 `scripts/compose-apps-e2e.mjs` 与当前契约的两处字段漂移。同一份源码两镜像对比：arm64 解压 589.8 MB → 257.0 MB（−56.4%；amd64 237.4 MB），33 PASS / 0 FAIL 输出对比 + 容器联合验收 15 PASS；**Done / `self_review_passed`**（自审；证据 [P3-T082](../evidence/P3-T082.md)）
- [P3-T083](P3-T083.md)：发布镜像构建门禁与体积记录（2026-12-18）：`deploy/README.md` 发布检查单新增本地构建 renderer 镜像与构建期 prune/smoke 核对（含 arm64/amd64 对照 P3-T082 基线）；`release-images.yml` 在镜像构建推送后通过 `scripts/release-image-sizes.mjs` 把三镜像 × `linux/amd64` / `linux/arm64` 的解压体积与压缩 manifest 体积写入 Job Summary；可选体积预算告警/阻断未启用（需用户确认阈值与行为）。本地实测 arm64 257.0 MB（256,968,950 B）/ amd64 237.4 MB（237,372,002 B），构建期 prune+smoke 通过；**Done / `self_review_passed`**（自审；证据 [P3-T083](../evidence/P3-T083.md)）

## P3-E08

### 站点 slug 与默认托管地址 1:1 派生收敛（2026-11-20，已完成）

[ADR-053 增补](../../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--站点-slug-与默认托管地址-11-派生p3-e08-规划) · [实施计划](../../plans/site-slug-derived-address-plan.md) · 关联 [入口生命周期 Spec](../../design/site-entrypoint-lifecycle-spec.md)（`managed_default` 部分已被增补取代）。依赖与 Owner 以 [registry.json](../registry.json) 为准，不重开已通过的 `P3-EXIT` 历史门禁；两项均已 Done / `self_review_passed`（自审，非独立审查）。

- [P3-T030](P3-T030.md)：平台默认地址派生语义（迁移 `0055`、OpenAPI `0.75.0`/190 操作、`setSiteDefaultRuntime`、`Site.defaultEntrypoint`、`ENTRYPOINT_MANAGED_DERIVED`、managed 行原地迁移与存量收敛），2026-11-20 Done / `self_review_passed`（自审，非独立审查；证据 [P3-T030](../evidence/P3-T030.md)，真实栈改 slug/切运行时/级联/跨组织 409 全过）。
- [P3-T031](P3-T031.md)：管理端「slug 即地址」交互（slug 地址预览、只读平台入口、租户生命周期保留、`primaryEntrypoint ?? defaultEntrypoint`）与真实栈联合验收，2026-11-20 Done / `self_review_passed`（自审，非独立审查；证据 [P3-T031](../evidence/P3-T031.md)，26 场景 PASS（日志 27 条含完成行）含 axe 0/1440/390、412 保留草稿、级联冲突回滚与租户全生命周期）。

## P3-E09

### 作者侧文档链接、发布期降级与冻结段落摘录（2026-11-21，已完成）

[ADR-055](../../adr/ADR-055-author-centric-document-links-and-excerpts.md) · [实施计划](../../plans/document-links-excerpts-plan.md)。退役 ADR-049 的显式跨站点引用模型：作者只存 Document/Space 身份；文档间链接目标不在本 Publication 可见集合时退化为作者文字；`documentRef + blockId` 在构建时冻结目标块内容，Reader 以标记 + hover/聚焦/点按浮层呈现；跨站点语法、作者入口、follow/arrive、handoff 与三张表整体删除，不做兼容。内容清理与迁移 `0056` 见实施计划 §4。依赖与 Owner 以 [registry.json](../registry.json) 为准；`P3-T032`、`P3-T033`、`P3-T034`、`P3-T035` 已完成（Done / `self_review_passed`，自审；证据 [P3-T032](../evidence/P3-T032.md)、[P3-T033](../evidence/P3-T033.md)、[P3-T034](../evidence/P3-T034.md)、[P3-T035](../evidence/P3-T035.md)），`P3-T036` 已完成（Done / `self_review_passed`，自审；真实栈联合验收 41 PASS / 0 unverified、数据清理演练 0055/130 → 0057/128、三处验收交互缺陷修复，证据 [P3-T036](../evidence/P3-T036.md)）；P3-E09 五项全部完成，批次已收口。

- [P3-T032](P3-T032.md)：KDoc V1 收敛、Publication V2 `excerpts[]`、OpenAPI/生成物、跨站点合同删除与迁移 `0056`，Done / `self_review_passed`（自审；OpenAPI `0.76.0` / 189 操作、迁移 `0056` / 127 表、清理 dry-run ROLLBACK）
- [P3-T033](P3-T033.md)：Core/Worker 链接降级、摘录冻结、诊断/告警与 Audience 风险，Done / `self_review_passed`（自审；OpenAPI `0.77.0` / 189 操作、迁移 `0057` / 128 表、V2 写入与 `sourceLocale` 多语言消歧、诊断表与 7 个告警码、V1/V2 构建）
- [P3-T034](P3-T034.md)：Admin 文本块级引用选择、移除跨站入口、编辑态预览点击/浮层、站点预览 V2 与快照引用诊断，Done / `self_review_passed`（自审；零契约变更，OpenAPI `0.77.0` / 189 操作、迁移 `0057` / 128 表；admin 580 tests、kdoc-editor 63、kdoc-renderer 18）
- [P3-T035](P3-T035.md)：共享渲染器/Reader Publication V2 摘录浮层、跨站运行时代码删除，Done / `self_review_passed`（自审；零契约变更，OpenAPI `0.77.0` / 189 操作、迁移 `0057` / 128 表；kdoc-renderer 34 tests、site-renderer 113 tests、V2 离线 fixture 与真实进程 4 PASS）
- [P3-T036](P3-T036.md)：真实栈联合验收与数据清理演练，Done / `self_review_passed`（自审；隔离 PG/RustFS/Meili + 真实 Core/Worker/Admin/Renderer + Chromium **41 PASS / 0 unverified**；Audience 风险、链接/摘录矩阵、hover/键盘/触屏、axe 1440/390、V1/V2/回滚、受限鉴权、权限与 Admin 发布页/预览；数据清理 0055/130 表 → 0057/128 表；修复触屏 tap、Admin 预览 hover→click、锚点跳转高亮；证据 [P3-T036](../evidence/P3-T036.md)）
- [P3-T037](P3-T037.md)：用户直报阅读/编排修复，Done / `self_review_passed`（自审；OpenAPI `0.78.0` / 189 操作、迁移 `0058` / 128 表；摘录浮层 fixed 夹取/滚动重定位/打开原文锚点，page 子节点导航，行内整篇文档链接，搜索挂载前缀，知识空间侧栏计数；证据 [P3-T037](../evidence/P3-T037.md)）；2026-11-21 follow-up 完成真实栈 **55 PASS / 0 unverified** 复核与五项缺陷修复（浮层向上翻转、Admin 预览点击、编辑器 NodeView 点击、Admin 预览 SVG、阅读端层级可视）

## P3-E10

### 站点模板体系、受控外观与读者端阅读体验升级（2026-11-24～2026-11-25，已收口）

[ADR-058](../../adr/ADR-058-site-templates-appearance-and-reader-ux.md) · [功能规格](../../design/site-templates-spec.md) · [实施计划](../../plans/site-templates-plan.md) · [视觉样板](../../design/site-templates-prototype/) · [首项交接](../handoffs/P3-T038-next-session.md)。依赖与 Owner 以 [registry.json](../registry.json) 为准，不重开已通过的 `P3-EXIT` 历史门禁。

- [P3-T038](P3-T038.md)：站点模板与外观契约收口（OpenAPI `0.81.0` / Publication V3 可选 `theme.appearance` & `darkTokens` / 5 套双模式预设目录 / 前向迁移 `0061`），**Done / `self_review_passed`**（自审；证据 [P3-T038](../evidence/P3-T038.md)）
- [P3-T039](P3-T039.md)：Core 5 套模板色板、受控外观服务、素材冻结与 Publication V3 写入，**Done / `self_review_passed`**（自审；证据 [P3-T039](../evidence/P3-T039.md)）
- [P3-T040](P3-T040.md)：共享渲染器双模式代码高亮与 `site-renderer` 5 套模板布局重构（明暗三态、外观消费、动态导航与降级态、独立 FAQ 页），**Done / `self_review_passed`**（自审；已并入 `codex/site-templates-and-ux`；证据 [P3-T040](../evidence/P3-T040.md)）
- [P3-T041](P3-T041.md)：读者端交互增强（可折叠文档树〔Folder 仅折叠 / 父文档可打开可折叠〕、`Cmd/Ctrl+K` 同源检索弹层、TOC Scrollspy + `#` 锚点复制、图片 Lightbox），**Done / `self_review_passed`**（自审；已并入 `codex/site-templates-and-ux`；证据 [P3-T041](../evidence/P3-T041.md)）
- [P3-T042](P3-T042.md)：管理端「主题与模板」统一配置体验、动态模板预览与设置页清理，**Done / `self_review_passed`**（自审；证据 [P3-T042](../evidence/P3-T042.md)）
- [P3-T043](P3-T043.md)：站点模板与阅读体验真实栈全链路联合验收与 `0060→0061` 升级演练，**Done / `self_review_passed`**（自审；证据 [P3-T043](../evidence/P3-T043.md)）：隔离 PG 双库（空库 `0001..0061` + `0060→0061` 存量演练库含历史 V1/V2/旧 V3 已激活制品）+ 真实 Core/Worker + 单多站点 Renderer 不重启 + 生产 Admin + Chromium，**204 PASS / 0 fail / 0 unverified 连续两轮全绿**（报告 [P3-T043-e2e-report.json](../evidence/P3-T043-e2e-report.json)）；覆盖升级无损（manifest/site_theme/审计逐字节）、`V3→V2→V1→V3` 回滚复用制品、Logo v2 冻结不追写、Admin 端到端（保留/重置弹窗、412 保留输入、归档 409）、5 模板 × 明暗 × 1440/390 × 四页面 **80 组合零溢出 + axe 0**、四项阅读交互、受限站零泄露；联合验收暴露并修复站点导航 API 拒绝合法最大深度树的真实缺陷（`validateSiteNavigation` walk 空列表守卫 + 回归用例）与 4 处读者端 AA 对比度缺陷（`--reader-brand-strong` / `--reader-brand-on-solid`）。`P3-E10` 六项全部完成，批次收口。

## P3-E11

### 站点 SEO、实时 301 重定向与 AI-Ready 静态分发（2026-12-10 立项）

[ADR-068](../../adr/ADR-068-seo-redirects-and-ai-ready-distribution.md) · [功能规格](../../design/seo-redirects-and-ai-ready-spec.md) · [实施计划](../../plans/seo-redirects-and-ai-ready-plan.md) · [首项交接](../handoffs/P3-T044-next-session.md)。依赖与 Owner 以 [registry.json](../registry.json) 为准，不重开已通过的 `P3-EXIT` 历史门禁。

- [P3-T044](P3-T044.md)：SEO、301 重定向与 AI-Ready 分发契约与迁移收口（OpenAPI `0.96.0` / 迁移 `0003`），**Done / `self_review_passed`**（自审；OpenAPI `0.96.0` / 272 操作、`0003_site_seo_and_redirects.sql` 142 表、双端 codegen 与 6 个 `501` 路由存根；证据 [P3-T044](../evidence/P3-T044.md)）
- [P3-T045](P3-T045.md)：Core 站点分发设置、301 重定向 CRUD、环路校验与内部解析失效，**Done / `self_review_passed`**（自审；6 个分发/重定向操作与 `resolveRuntimeEntrypoint` O(1) 解析实现、DFS 环路校验、`scheduleSiteInvalidation` 及 `272/272` 零豁免集成回归，补充 `SiteRedirect.etag`；证据 [P3-T045](../evidence/P3-T045.md)）
- [P3-T046](P3-T046.md)：共享 `@docfabric/kdoc-renderer/markdown` 序列化器与站点 SEO / 301 运行时，**Done / `self_review_passed`**（自审；新增 `@docfabric/kdoc-renderer/markdown` 零 DOM 序列化器与摘要提取、扩展 `RuntimeEntrypoint` 分发/重定向解析、`robots.txt`/`sitemap.xml`/SEO Meta/JSON-LD 及受限站鉴权前移中间件，`92/92` + `231/231` 与根级全绿；证据 [P3-T046](../evidence/P3-T046.md)）
- [P3-T047](P3-T047.md)：Reader AI-Ready 端点（`llms.txt` / `*.md`）、受限鉴权、「复制为 Markdown」与静态导出，**Done / `self_review_passed`**（自审；新增 `aiDistribution.ts` 实现 `/llms.txt`、`/llms-full.txt` UTF-8 文档边界截断与 `*.md`/历史 `basePath` 归一化、公开 ETag/304 与受限 401/403 零泄露+`no-store`/`X-Robots-Tag` 中间件、Document/FAQ/API 页「复制为 Markdown」按钮与 `DOCFABRIC_RENDERER_MODE=export` 全套静态导出产物，`242/242` + `test:geometry` + 根级全绿；证据 [P3-T047](../evidence/P3-T047.md)）
- [P3-T048](P3-T048.md)：管理端「SEO 与 AI 分发」设置、路径重定向管理与改 Slug 一键补 301，**Done / `self_review_passed`**（自审；新增 `siteDistributionService.ts` 与 `?demo=fixture` 状态机、`SiteSettingsDistributionSection`、`SiteRedirectsSection`（含 `_redirects` / Nginx 静态导出与 `ModalDialog`/`OverlayFocusRestorer` 焦点恢复）及 `SiteNavigationTab` 改 Slug 批量 301 建议，admin-web `760/760` + 219 TSX UI 卫生闭合 + 根级全绿；证据 [P3-T048](../evidence/P3-T048.md)）
- [P3-T049](P3-T049.md)：`P3-E11` 真实隔离全栈联合验收、`0002→0003` 无损升级演练与批次收口，**`Done` / `self_review_passed`**（自审；连续两轮 `36/36` checks、`0` unverified、`0` pageerror，`0002→0003` 140 张既有表逐字节一致，S2～S7 全覆盖并修复 V3 `generatedAt` 缺失与导航 slug 301 缺少 Locale 前缀两处真实缺陷；证据 [P3-T049](../evidence/P3-T049.md) · [报告](../evidence/P3-T049-report.json) · 批次交接 [P3-E11-closeout-next-session.md](../handoffs/P3-E11-closeout-next-session.md)）

## P3-E12

### DocFabric 双端 MCP Server：读者侧 `/_mcp` 与管理侧 `/mcp/v1`（2026-12-11 立项）

[ADR-069](../../adr/ADR-069-dual-mcp-server.md) · [功能规格](../../design/mcp-server-spec.md) · [实施计划](../../plans/mcp-server-plan.md) · [批次交接](../handoffs/P3-E12-closeout-next-session.md)。依赖与 Owner 以 [registry.json](../registry.json) 为准，不重开已通过的 `P3-EXIT` 历史门禁。

- [P3-T050](P3-T050.md)：双端 MCP 契约与迁移收口（OpenAPI `0.97.0` 维持 272 操作、共享 `mcp-protocol.json`、迁移 `0004` 维持 142 表、Core `mcpEnabled` + `/_mcp` 保留前缀 + 全局 `read_only` Bearer 写拦截），**Done / `self_review_passed`**（自审；证据 [P3-T050](../evidence/P3-T050.md)）
- [P3-T051](P3-T051.md)：Go 无状态 MCP 协议内核与管理侧 `/mcp/v1` 只读工具集（Bearer-only 拒收 Cookie、11 只读工具、组织与 RBAC 实时过滤），**Done / `self_review_passed`**（自审；证据 [P3-T051](../evidence/P3-T051.md)）
- [P3-T052](P3-T052.md)：管理侧 `/mcp/v1` 受控写工具集、富块覆写保护与审计红线回归（6 受控写工具、`read_only` 隐藏与拒写、强 `If-Match`、富块 `confirmLossyOverwrite` 拦截、`mcp.<tool>` 审计），**Done / `self_review_passed`**（自审；证据 [P3-T052](../evidence/P3-T052.md)）
- [P3-T053](P3-T053.md)：`site-renderer` 读者侧无状态 MCP Server（`/{mountPrefix}/_mcp` 6 只读工具 + `resources/*`、受限站鉴权先于 `mcpEnabled` 零泄露、`robots.txt` 默认禁收），**Done / `self_review_passed`**（自审；证据 [P3-T053](../evidence/P3-T053.md)）
- [P3-T054](P3-T054.md)：管理端读者 MCP 配置接入与 API 令牌权限级别 UI（站点分发区 `mcpEnabled` + 复制配置、API 令牌 `read_only`/`read_write` + `/mcp/v1` 接入指引），**Done / `self_review_passed`**（自审；证据 [P3-T054](../evidence/P3-T054.md)）
- [P3-T055](P3-T055.md)：`P3-E12` 真实隔离全栈联合验收、`0003→0004` 无损升级演练与批次收口，**Done / `self_review_passed`**（自审；连续两轮 `48/48` checks、`0` unverified、`0` pageerror、axe `0` critical/serious，`0003→0004` 142 张既有表零漂移，根级门禁 `272/272` 零豁免全绿；证据 [P3-T055](../evidence/P3-T055.md) · [报告](../evidence/P3-T055-report.json) · 批次交接 [P3-E12-closeout-next-session.md](../handoffs/P3-E12-closeout-next-session.md)）

## P3-E13

### DocFabric Go CLI 与 CI/CD 集成（2026-12-11 立项并收口）

[ADR-070](../../adr/ADR-070-go-cli-and-ci-integration.md) · [功能规格](../../design/cli-and-ci-spec.md) · [实施计划](../../plans/cli-and-ci-plan.md) · [批次交接](../handoffs/P3-E13-closeout-next-session.md)。复用 OpenAPI `0.97.0` 与双端 MCP，不修改服务端契约/迁移，不重开已通过的 `P3-EXIT` 历史门禁。

- [P3-T056](P3-T056.md)：`P3-E13` 立项与 ADR-070 / CLI Spec / Plan 冻结，**Done / `self_review_passed`**（自审；证据 [P3-T056](../evidence/P3-T056.md)）
- [P3-T057](P3-T057.md)：`docfabric` CLI 基座、配置鉴权、错误模型与 `api push`，**Done / `self_review_passed`**（自审；证据 [P3-T057](../evidence/P3-T057.md)）
- [P3-T058](P3-T058.md)：`doc sync`（Markdown/ZIP → 指定 Space 草稿），**Done / `self_review_passed`**（自审；证据 [P3-T058](../evidence/P3-T058.md)）
- [P3-T059](P3-T059.md)：`site build`（候选构建触发与轮询，零激活），**Done / `self_review_passed`**（自审；证据 [P3-T059](../evidence/P3-T059.md)）
- [P3-T060](P3-T060.md)：`docfabric mcp` HTTP→stdio 桥接，**Done / `self_review_passed`**（自审；证据 [P3-T060](../evidence/P3-T060.md)）
- [P3-T061](P3-T061.md)：GitHub Actions 与 Gitea CI/CD 集成模板，**Done / `self_review_passed`**（自审；证据 [P3-T061](../evidence/P3-T061.md)）
- [P3-T062](P3-T062.md)：`P3-E13` 两轮真实隔离全栈验收、根级门禁与批次收口，**Done / `self_review_passed`**（自审；两轮各 `30` checks / `0` fail，根级门禁 `10/10` 退出码 `0`；证据 [P3-T062](../evidence/P3-T062.md) · [报告](../evidence/P3-T062-report.json) · 批次交接 [P3-E13-closeout-next-session.md](../handoffs/P3-E13-closeout-next-session.md)）

## P3-E14

### Outbound Webhooks 与外部通知闭环（2026-12-11 立项并启动）

[ADR-071](../../adr/ADR-071-outbound-webhooks-and-notifications.md) · [功能规格](../../design/outbound-webhooks-spec.md) · [实施计划](../../plans/outbound-webhooks-plan.md) · [首项交接](../handoffs/P3-T064-next-session.md)。用户 2026-12-11 完成 4 项范围拍板：Organization + Project 双层订阅、首期全量 5 类渠道（通用 Webhook / 飞书 / 企微 / 钉钉 / Slack / SMTP）、4 类业务事件 + 可选全量 `core.change.v1` 原始事件订阅、分支 `codex/v1.1-batch-d` 仅本地提交。实施分支不重开已通过的 `P3-EXIT` 历史门禁；已交付 OpenAPI `0.98.0` / 290 操作与迁移 `0005` / 146 表（`P3-T064`）、业务事件发射（`P3-T065`）、投递循环（`P3-T066`）、5 类渠道适配器（`P3-T067`）与管理端组织/项目通知页（`P3-T068`），并由 `P3-T069` 完成两轮真实隔离全栈验收与批次收口。

- [P3-T063](P3-T063.md)：`P3-E14` 立项与 ADR-071 / Webhooks Spec / Plan 冻结，**Done / `self_review_passed`**（自审；证据 [P3-T063](../evidence/P3-T063.md)）
- [P3-T064](P3-T064.md)：Webhook 订阅与投递契约底座（迁移 `0005` / OpenAPI `0.98.0` / Core API），**Done / `self_review_passed`**（自审；证据 [P3-T064](../evidence/P3-T064.md)）
- [P3-T065](P3-T065.md)：业务事件发射点补全与可选全量原始事件订阅，**Done / `self_review_passed`**（自审；证据 [P3-T065](../evidence/P3-T065.md)）
- [P3-T066](P3-T066.md)：Worker 投递循环（HMAC 签名、指数退避、死信与保留期），**Done / `self_review_passed`**（自审；证据 [P3-T066](../evidence/P3-T066.md)）
- [P3-T067](P3-T067.md)：渠道适配器（飞书 / 企微 / 钉钉 / Slack / SMTP），**Done / `self_review_passed`**（自审；证据 [P3-T067](../evidence/P3-T067.md)）
- [P3-T068](P3-T068.md)：管理端订阅管理、投递记录与一键测试 UI，**Done / `self_review_passed`**（自审；证据 [P3-T068](../evidence/P3-T068.md)）
- [P3-T069](P3-T069.md)：`P3-E14` 两轮真实隔离全栈验收、根级门禁与批次收口，**Done / `self_review_passed`**（自审；两轮各 `85` checks / `0` fail / `0` unverified / `0` pageerror，根级门禁 `10/10` 退出码 `0`；证据 [P3-T069](../evidence/P3-T069.md) · [报告](../evidence/P3-T069-report.json) · [门禁台账](../evidence/P3-T069-gates.json) · 批次交接 [P3-E14-closeout-next-session.md](../handoffs/P3-E14-closeout-next-session.md)）

## P3-E15

### 管理侧 MCP 建模与素材能力扩展及本地传图桥接（2026-12-12 立项并收口）

[ADR-072](../../adr/ADR-072-mcp-authoring-and-asset-ingestion.md) · [功能规格](../../design/mcp-authoring-and-assets-spec.md) · [实施计划](../../plans/mcp-authoring-and-assets-plan.md) · [首项交接](../handoffs/P3-T071-next-session.md) · [批次交接](../handoffs/P3-E15-closeout-next-session.md)。用户 2026-12-12 完成范围、方案 A、`.avif` 本地转码与 Space 树模型引导拍板；复用 OpenAPI `0.98.0` 与迁移 `0001`～`0005`，分支 `codex/mcp-authoring-and-assets` 仅本地提交。不重开已通过的 `P3-EXIT` 历史门禁。`P3-T070`～`P3-T074` 五项全部 **Done / `self_review_passed`**，批次已收口。

- [P3-T070](P3-T070.md)：`P3-E15` 立项与 ADR-072 / 功能规格 / 实施计划冻结，**Done / `self_review_passed`**（自审；证据 [P3-T070](../evidence/P3-T070.md)）
- [P3-T071](P3-T071.md)：`transfer/markdown` 解析增强（`<img ...>` 白名单提取、`docfabric://asset/` 与路径兼容），**Done / `self_review_passed`**（自审；证据 [P3-T071](../evidence/P3-T071.md)）
- [P3-T072](P3-T072.md)：管理侧 `/mcp/v1` 容器/素材工具（3 只读 + 5 写 + 2 写增强）与 `initialize.instructions` 树指引，**Done / `self_review_passed`**（自审；证据 [P3-T072](../evidence/P3-T072.md)）
- [P3-T073](P3-T073.md)：`docfabric` CLI 与 `docfabric mcp` 本地传图增强（`upload_local_asset` + `.avif` 转码 + `asset upload`），**Done / `self_review_passed`**（自审；证据 [P3-T073](../evidence/P3-T073.md)）
- [P3-T074](P3-T074.md)：`P3-E15` 两轮真实隔离全栈验收（含 MDE 4 本轻量典型书 + 6.8 MB 大图样本）与根级门禁收口，**Done / `self_review_passed`**（自审；两轮各 `31` checks / `0` fail / `0` unverified / `0` pageerror，`document_revisions = 0`，根级门禁 `10/10` 退出码 `0`；证据 [P3-T074](../evidence/P3-T074.md) · [报告](../evidence/P3-T074-report.json) · [门禁台账](../evidence/P3-T074-gates.json) · 批次交接 [P3-E15-closeout-next-session.md](../handoffs/P3-E15-closeout-next-session.md)）

## P3-E16

### MCP stdio 接入指引与 docfabric CLI 多平台制品分发（2026-12-14 立项）

[ADR-076](../../adr/ADR-076-cli-multi-platform-distribution-and-stdio-guides.md)。用户 2026-12-14 直报：MCP 接入示例只给了 HTTP，需要补 stdio；CI/Release 要产出 CLI 工具；部署后的应用要支持各操作系统版本的 CLI 下载；CLI 要发布到 Releases 页面。分支 `codex/mcp-stdio-cli-distribution`；服务端 MCP 传输不变（仍只有无状态 Streamable HTTP，stdio 是 `docfabric mcp` 客户端桥接）。

- [P3-T075](P3-T075.md)：管理侧与读者侧 MCP 接入指引增加 stdio 模式示例，**Done / `self_review_passed`**（自审；证据 [P3-T075](../evidence/P3-T075.md)）
- [P3-T076](P3-T076.md)：`docfabric` CLI 多平台构建（CI 制品、Release 附件与镜像内置），**Done / `self_review_passed`**（自审；六平台本机与 pinned golang 镜像内实跑，Release 步骤假 `gh` 干跑；证据 [P3-T076](../evidence/P3-T076.md)）
- [P3-T077](P3-T077.md)：部署内 CLI 下载（正式契约 `listCliDownloads` / `downloadCliBuild` 与管理端入口），**Done / `self_review_passed`**（自审；OpenAPI `0.104.0` / 295 操作、`validate-contracts` 与 `codegen:check` 退出码 0、`core:integration` 含 `TestCliDownloadsIntegration` 全过且 `295/295` 操作零豁免覆盖；证据 [P3-T077](../evidence/P3-T077.md) · 批次交接 [P3-E16-closeout-next-session.md](../handoffs/P3-E16-closeout-next-session.md)）

## P3-E17

### Agent Skill 随 docfabric CLI 分发与一条命令安装（2026-12-14 立项并收口，仅本地分支）

[ADR-077](../../adr/ADR-077-agent-skill-bundled-with-cli-and-one-command-install.md) · [功能规格](../../design/agent-skill-install-spec.md) · [实施计划](../../plans/agent-skill-install-plan.md)。用户 2026-12-14 拍板：Agent Skill 作为 DocFabric 产品的一部分发给自部署客户，客户在本机安装后通过 AI Agent 操作 DocFabric；默认走 stdio 桥接；继续不做代码签名；新建分支开工。分支 `codex/agent-skill-install`（自 `main@d9a1c3e5` 切出，仅本地提交）；skill 经 `go:embed` 随 `docfabric` CLI 分发，`docfabric agent install` 一条命令完成 skill 落位、本机配置与令牌文件、MCP stdio 桥接注册与自检；**零 OpenAPI / 迁移 / 服务端变更**，不重开已通过的 `P3-EXIT` 历史门禁。

- [P3-T078](P3-T078.md)：`P3-E17` 立项冻结、Agent Skill 源包（`SKILL.md` + `references/`）与工具清单钉住，**Done / `self_review_passed`**（自审；立项时 `skills-ref validate` 通过，同日按用户决定加入 Claude Code 扩展字段 `disable-model-invocation: true` 与 Codex 的 `agents/openai.yaml`（两者均设为不自动触发），前者使该校验器报未知字段，属已知偏离，见[证据 §6](../evidence/P3-T078.md)；速查表工具名钉到注册表 14 只读 + 11 写 + `upload_local_asset` 并经 overlay 红测确认；证据 [P3-T078](../evidence/P3-T078.md)）
- [P3-T079](P3-T079.md)：`docfabric agent install / doctor / uninstall` 一条命令安装，**Done / `self_review_passed`**（自审；CLI 包 71 顶层 + 32 子用例全过，真实二进制隔离 `HOME` 冒烟通过；证据 [P3-T079](../evidence/P3-T079.md)）
- [P3-T080](P3-T080.md)：管理端一条命令安装指引、未签名首次运行指引与文档同步，**Done / `self_review_passed`**（自审；管理端 lint 0、相关测试 58/58，真实管理端 12 项界面实测——实测后卡片内下载清单改为默认收起，安装命令距卡片顶部由 1035px 降到 181px；证据 [P3-T080](../evidence/P3-T080.md)）
- [P3-T081](P3-T081.md)：`P3-E17` 真实环境端到端验收、根级门禁与批次收口，**Done / `self_review_passed`**（自审；隔离 `HOME` 下对 dev 栈走通安装 → 四客户端注册与连接 → 复检 → 幂等 → 桥接调用 → 卸载 → 令牌撤销，用户真实客户端配置哈希全程未变；根级门禁首轮 `test` 因 `p2-t066` 写死 TSX 计数失败 1 项，修复后 10/10 退出码 0；证据 [P3-T081](../evidence/P3-T081.md) · [报告](../evidence/P3-T081-report.json) · [门禁台账](../evidence/P3-T081-gates.json) · 批次交接 [P3-E17-closeout-next-session.md](../handoffs/P3-E17-closeout-next-session.md)）

`P3-E17` 四项全部 `Done / self_review_passed`，仅本地提交，未 push、未合并 `main`。

## P3-E18

### Site Renderer 现代化：Astro 7 升级与读者端 Starlight 风格阅读体验优化（2026-12-19 立项）

用户 2026-12-19 明确决策：新建 `codex/astro7-reader-ui` 分支；将 `site-renderer` 直接升级到 Astro 7；验证包含 GitHub Actions workflow；借鉴 Starlight 的交互/主题规范优化知识文档查看模块，但不引入 Starlight 依赖、不改变信息架构与发布语义。TypeScript 保持 `5.9.3`，`openapi-typescript` 保持 `7.13.0`，OpenAPI/迁移零变更。

- [P3-T084](P3-T084.md)：Astro 7.5.2 / `@astrojs/node` 11.2.1 升级、OIDC 绝对回跳修复、renderer 镜像静态图裁剪与读者端 Starlight 风格视觉/交互优化（含快捷搜索空胶囊、树/TOC guide line、单行缩略与目录树滚动位置保持），**Done / `self_review_passed`**（自审；renderer 280/280、浏览器 49/49、根门禁全 0、arm64 镜像 258.0 MB；证据 [P3-T084](../evidence/P3-T084.md) · [浏览器报告](../evidence/P3-T084-browser-report.json) · 收口交接 [P3-E18-closeout-next-session.md](../handoffs/P3-E18-closeout-next-session.md)）。
