# ADR-053 — 统一站点渲染运行时、受管访问入口与后台直达闭环

- Status: Accepted（2026-11-19 用户确认四项关键决策；正式合同与实现由 `P3-E05` 逐项授权交付）
- Date: 2026-11-19
- Scope: `SiteRuntime` 运行时注册表、多站点无状态渲染器、扶正 `SiteEntrypoint`、全链路同源网关、受限站点本地账号登录及管理端直达闭环

## Context

在当前实现中，控制面（Admin Web + Core Server）与交付渲染面（`apps/site-renderer`）之间存在结构性断层：

1. **一进程绑一站点**：[astro.config.mjs](../../apps/site-renderer/astro.config.mjs)、[loader.ts](../../apps/site-renderer/src/lib/loader.ts) 与 [private.ts](../../apps/site-renderer/src/lib/private.ts) 要求按站点预设 `DOCFABRIC_SITE_ID`、`DOCFABRIC_CORE_URL`、`DOCFABRIC_SITE_MODE`、`DOCFABRIC_ORGANIZATION_ID`、`DOCFABRIC_MANAGED_PREFIX`。每新增一个 Site 就需要手工获取 `siteId`、维护一组环境变量并重跑构建或另起进程；后台激活新快照、历史回滚或停用站点时，已运行的公开站点无法自动感知。
2. **对外地址概念分裂**：
   - `SiteDraft.canonicalUrl`（[sites.go](../../backend/internal/core/sites.go)）只是草稿文本备注，既不参与路由也不形成入口控制权；
   - `SiteDraft.basePath` 混入 Manifest 路由生成，但渲染器首页与搜索页默认按根路径假设；
   - `site_entrypoints`（[0045_cross_site_navigation.sql](../../backend/migrations/0045_cross_site_navigation.sql)）虽已持久化 `(site_id, host, base_path, renderer_url, verified, state)` 与防域名接管触发器，但目前仅用于跨站文档导航（[cross_site_navigation.go](../../backend/internal/core/cross_site_navigation.go)），只能通过运维命令行 [site-entrypoint](../../backend/cmd/site-entrypoint/main.go) 手工录入，后台完全不可见、不可配置。
3. **后台缺少直达真实站点的闭环**：[ProjectOverviewView.tsx](../../apps/admin-web/src/components/overview/ProjectOverviewView.tsx)、[SiteManagementView.tsx](../../apps/admin-web/src/components/sites/SiteManagementView.tsx) 与 [SitePublicationTab.tsx](../../apps/admin-web/src/components/sites/SitePublicationTab.tsx) 激活发布后只能看到快照 ID，无法一键访问真实站点，也看不到渲染器运行时健康状态。
4. **受限站点本地登录与跨域割裂**：Admin Web（`5173`）、Core Server（`8080`）与 Site Renderer（`4321`）跨 Origin，Cookie 不共享；[private.ts](../../apps/site-renderer/src/lib/private.ts) 的 401 拒绝页仅提供 OIDC SSO 入口，尚未支持基于用户名/邮箱的本地账号登录（[ADR-043](ADR-043-local-accounts-console-sessions.md)），导致未接企业 IdP 的组织或本地开发无法直连受限站点。
5. **公开 HTML 内部标识暴露冲突**：静态导出页因浏览器直连 Core 搜索与分析接口，[ReaderLayout.astro](../../apps/site-renderer/src/layouts/ReaderLayout.astro) 与 [search.astro](../../apps/site-renderer/src/pages/search.astro) 将内部 `siteId` 与 `coreBaseUrl` 写入 HTML `data-reader-analytics-config` / 配置脚本中，导致 [P8-EXIT-release-readiness-r2](../issues/evidence/P8-EXIT-release-readiness-r2.md) 记录的 Portal 公开制品无内部标识检查失败。

2026-11-19，用户确认了统一架构方向与四项关键决策，现以本 ADR 正式锁定架构边界。

## Decision

### 1. 四层正交职责分离

明确将「内容配置」「基础设施运行时」「路由访问入口」「不可变发布制品」拆分为四个正交层次，防止模型混用：

1. **内容与表现配置（`SiteDraft` → 不可变 `Publication`）**：站点名称、说明、内容来源、导航、主题、语言策略、产品版本上下文、访问模式（`public` / `restricted`）。继续严格遵循「保存草稿不改线上、快照 → 构建 → 显式激活生效」（[ADR-003](ADR-003-publication-manifest.md)、[ADR-020](ADR-020-site-draft-governance.md)、[ADR-026](ADR-026-publication-activation.md)）。
2. **渲染运行时（`SiteRuntime`，平台/组织级共享资源）**：表示承载多站点渲染的 `site-renderer` 服务实例或集群（`rt_...`），由**组织管理员**在**组织设置**中维护（类型 `managed_multi_site` | `external_static`、对外基址 `public_base_url`、路由模式 `path` | `subdomain`、内网服务地址 `internal_url`、默认标记、状态及健康探测）。支持 Core Server 通过启动环境变量自动引导/同步默认运行时，实现本地与自托管零配置开箱即用。
3. **访问入口（`SiteEntrypoint`，站点级路由绑定）**：扶正并扩展 [0045_cross_site_navigation.sql](../../backend/migrations/0045_cross_site_navigation.sql) 的 `site_entrypoints` 表作为站点真实访问地址的唯一权威来源。每个 Site 在创建时基于新增的组织内唯一 `sites.slug` 自动分配一条挂载在组织默认 `SiteRuntime` 下的 `managed_default` 入口；负责人与项目管理员可在后台管理默认路径、新增自定义域名（`custom_domain`）或外部静态地址（`external`）、切换主入口（`is_primary`）及撤销旧入口。修改入口仅影响运行时路由，不改写任何历史不可变 `Publication`。
4. **不可变交付快照（`Active Publication`）**：继续由 `sites.current_publication_id` 与 `site_activation_heads.build_id` 原子锁定；激活、回滚历史制品或显式停用后，统一运行时自动切换生效，无需重建或重启进程。

### 2. Multi-Site Runtime 作为默认交付模式（保留 SSG Export）

1. **`apps/site-renderer` 默认以无状态多站点服务端模式运行**：使用 Astro `output: "server"` + `@astrojs/node`（standalone），启动仅依赖 `DOCFABRIC_CORE_URL` 与内部通信密钥 `DOCFABRIC_RENDERER_SECRET`，彻底解除单站点 `DOCFABRIC_SITE_ID` 绑定。离线 AirPLM 演示收口为显式 `DOCFABRIC_RENDERER_MODE=fixture`。
2. **Public 站点的按需物化与不可变缓存**：
   - 当请求通过 Core 解析命中 `accessMode === "public"` 时，Renderer 以 `(siteId, activePublicationId, activeBuildId)` 为不可变缓存键，首次访问时经正式公开读取接口拉取 Manifest、完整 8 令牌主题与全部资源字节并逐一校验 SHA-256，物化到本地缓存；后续请求直接命中已验缓存并支持响应级 `ETag` 与资源长效缓存。
   - 当后台执行激活、历史回滚或显式停用时，Core 除更新指针外，可异步通知对应 `SiteRuntime.internal_url` 的 `/_internal/invalidate` 端点立刻驱逐解析缓存，同时解析接口本身保持极短 TTL（2～5 秒）作为兜底，确保无需人工重跑构建即可实时切换或停服（停服即时返回通用 404，严守 [ADR-029](ADR-029-site-deactivation-archive-reader.md)）。
3. **Restricted 站点保持实时鉴权零缓存**：
   - 当请求命中 `accessMode === "restricted"` 时，严守 [ADR-041](ADR-041-private-site-runtime-access.md)，绝不写入跨身份共享 HTML 缓存；每次请求原样透传读者的 `Cookie` / `Authorization` 给 Core 实时查权，响应固定携带 `Cache-Control: no-store, private` 与 `Vary: Cookie, Authorization`，401/403 拒绝页保持零内容泄露。
4. **保留纯静态导出通道（SSG Export）**：继续保留独立构建命令（`DOCFABRIC_RENDERER_MODE=export` / CLI 参数指定 `--site`）用于将公开站点推送至外部 CDN/OSS（对应 `external_static` 运行时类型），消费同一套 Manifest 校验与 Astro 页面模板。

### 3. `SiteDraft.basePath` 与 `canonicalUrl` 语义收口

1. **挂载路径与对外域名统一收口至 `SiteEntrypoint`**：站点的外部域（`scheme` + `host`）与挂载前缀（`SiteEntrypoint.base_path`，下文称 `mountPrefix`）由入口表统一决定；新建 Site 的 `SiteDraft.basePath` 固定为 `/`（站内路由均以站点根 `/` 为相对基准），Renderer 所有站内导航、文档/FAQ/API 链接、面包屑、资源 URL 与表单 `action` 统一经 `withMountPrefix(mountPrefix, innerPath)` 组装。历史冻结快照中已存在的非 `/` `basePath` 路由在 Renderer 路由匹配层向后兼容，不改写既有不可变制品。
2. **`SiteDraft.canonicalUrl` 退化为可选 SEO 规范链接覆写**：后台呈现的站点访问地址与「访问真实站点」跳转目标一律取自 `SiteEntrypoint` 主入口（API 在 `Site` 读模型直接派生 `slug`、`primaryEntrypoint` 与 `servingReady`）；`SiteDraft.canonicalUrl` 留空时页面自动使用主入口 URL，消除「草稿填假地址但无法访问」的语义误导。

### 4. 受控内部解析、SSRF 防护与域名防接管

1. **严格维持 [ADR-007](ADR-007-renderer-isolation.md) 隔离边界**：`site-renderer` 永不连接 PostgreSQL、RustFS 或 Meilisearch。新增仅面向内部运行时的只读解析端点 `GET /api/v1/internal/runtime/resolve?host=...&path=...`，必须校验请求头 `X-DocFabric-Renderer-Token` 与配置密钥 `DOCFABRIC_RENDERER_SECRET` 一致（独立于用户 Bearer/Session 与匿名公开端点），且仅返回路由绑定、组织 ID、`servingState`、`accessMode` 与精确激活头 `(activePublicationId, activeBuildId)`，绝不返回草稿、标题或正文。
2. **`SiteRuntime.internal_url` 权限与 SSRF 防护**：仅组织管理员可创建/编辑 `SiteRuntime`；对普通组织成员及项目列表查询隐藏 `internal_url`。Core 发起健康探活（`/_healthz`）与缓存失效通知（`/_internal/invalidate`）前，校验 URL 协议（仅 `http`/`https`）、禁止内嵌凭据、拒绝链路本地与云元数据网段（如 `169.254.0.0/16`、`fe80::/10`）、拒绝重定向跳转；本地环回地址（`127.0.0.1`、`localhost`、`::1`）仅在显式开启配置开关（`DOCFABRIC_RENDERER_ALLOW_LOOPBACK=true`）时允许探活，生产默认拒绝。
3. **保留并延续 [ADR-049](ADR-049-cross-site-document-links.md) 防域名接管**：`site_entrypoints` 严格保留迁移 `0045` 的 `site_entrypoints_identity` 触发器——禁止 `DELETE` 与修改 `(id, site_id, host, base_path, created_at)`；域名变更或 `slug` 修改产生新记录时只能新增并**不可逆撤销（`revoke`）**旧记录，防止旧域名被其他站点恶意抢注接管。跨站回源查找优先经入口绑定的 `SiteRuntime.internal_url`（兼容历史 `renderer_url`）。

### 5. 全链路同源代理网关与受限站点本地账号登录

1. **统一同源代理网关**：无论 Public 还是 Restricted 站点，Renderer middleware 统一拦截并代理站内固定保留前缀下的端点（自动带 `mountPrefix`）：
   - `{mountPrefix}/_gateway/search`：服务端按已解析 `siteId` 代理 Core Reader Search，浏览器仅请求同源路径，**公开与受限 HTML 彻底不再内嵌 `siteId` 与 `coreBaseUrl`**，从根本上解决 [P8-EXIT-release-readiness-r2](../issues/evidence/P8-EXIT-release-readiness-r2.md) 记录的 Portal 公开 HTML 内部标识检查冲突；
   - `{mountPrefix}/_gateway/analytics/page-views` 与 `feedback`：同源代理 PV 与反馈投票；
   - `{mountPrefix}/_docfabric/follow/{handle}` 与 `{mountPrefix}/_docfabric/arrive/{ticket}`：透传原始 `Host`、路径与本域凭证给 Core `ServeCrossSiteNavigation`，保留 `Cache-Control: no-store` 与 `Referrer-Policy: no-referrer`，使跨站文档跳转在默认架构下无需手工另建反代即可工作；
   - `{mountPrefix}/_auth/*`：同源认证网关。
2. **受限站点 401 双入口登录**：在保留组织 OIDC SSO 登录按钮（[ADR-040](ADR-040-oidc-sso-identity.md)）的同时，于受限站点 401 页面补齐基于 [ADR-043](ADR-043-local-accounts-console-sessions.md) 的**本地账号（用户名/邮箱 + 密码）同源登录表单**与多组织选择步骤，经 `{mountPrefix}/_auth/login` 转发 Core `/api/v1/auth/login`（`/login/organization`），由 Renderer 把 Core 返回的 `Set-Cookie`（`HttpOnly` `docfabric_session`）原样回种到当前站点域并回到请求路径；页面仍不输出站点名、标题、计数或路由列表。

### 6. 与既有 ADR 的演进关系

本 ADR 不重写既有已接受的 ADR 正文，增量演进关系明确如下：
- 增补 [ADR-020](ADR-020-site-draft-governance.md)：站点新增组织内唯一 `slug`，`canonicalUrl` 定位收口为可选 SEO 覆写；
- 增补 [ADR-028](ADR-028-public-reader-serving.md)：Public 站点由「每次手动构建纯静态」升级为「多站点运行时按 `buildId` 不可变缓存（默认）+ SSG Export CLI（可选）」，搜索与分析经同源网关代理、HTML 零内部标识；
- 增补 [ADR-041](ADR-041-private-site-runtime-access.md)：受限站点 `organizationId` 由 Core 解析上下文自动提供，401 页面增加本地账号同源登录，仍维持零内容泄露与逐请求鉴权；
- 增补 [ADR-049](ADR-049-cross-site-document-links.md)：`site_entrypoints` 升级为一等后台可管理资源，`SiteRuntime` 统一提供内网回源地址，保留不可删/不可改绑防接管约束。

## Consequences

- **正面收益**：
  - 后台建站 → 编写/批准 → 预览 → 构建 → 激活 → **点击「访问真实站点 ↗」**形成完整连贯闭环；
  - 1 个无状态 `site-renderer` 进程即可服务全部公开与受限站点，本地开发与中小自托管部署极大幅简化；
  - 激活、回滚、停用实时生效，无需人工同步环境变量和重跑构建；
  - 彻底清除公开 HTML 中的 `siteId`/`coreBaseUrl` 泄露，并使跨站导航、Reader 搜索、Analytics 和受限站点本地登录全链路开箱即用。
- **代价与约束**：
  - 引入两张新/扩表（`site_runtimes`、`sites.slug` + `site_entrypoints` 扩展）、一套组织/站点管理 OpenAPI 扩展与一个内部密钥保护的 `resolve` 接口，增加契约、并发安全与 SSRF 测试矩阵；
  - Multi-Site Server 模式意味着即便是 Public 站点也需要运行一个无状态的 Node 服务（或前置 CDN），需要纯粹无服务器静态托管的用户可继续显式使用保留的 SSG Export CLI；
  - 站点名称/路径解析有极短缓存窗口（通过 Core 主动失效推送缩短至近零），需在集成测试中明确验证停用/撤权/回滚的即时性。

## Alternatives Considered

1. **维持现状，仅在后台增加手动填写的「外部预览链接」输入框并保留 `DOCFABRIC_SITE_ID` 进程模型**：无法解决新站需要手工起进程、激活回滚不自动生效、Portal HTML 暴露 `siteId` 与受限站点缺本地登录等问题，拒绝。
2. **让 Core Go 进程直接替代 Astro 在服务端拼接/渲染读者 HTML**：违背 [ADR-007](ADR-007-renderer-isolation.md) 与 [ADR-028](ADR-028-public-reader-serving.md)「Renderer 与 Core 解耦、只由 Astro 渲染 Publication Manifest」的原则，且需在 Go 中重写全部 KDoc/API/FAQ 模板，拒绝。
3. **仅支持单域名同路径（不支持自定义域名或子域名）**：无法满足产品外部帮助中心绑定独立品牌域名及 [ADR-049](ADR-049-cross-site-document-links.md) 跨域场景，拒绝；采用 `SiteRuntime.routing_mode`（`path` / `subdomain`）加 `SiteEntrypoint` 自定义域名的统一抽象。

## Follow-ups

1. 规格与计划：[统一站点渲染运行时与受管访问入口 Spec](../design/site-runtime-and-entrypoints-spec.md) · [交付实施计划](../plans/site-runtime-delivery-plan.md)。
2. 实施批次：`P3-E05`（`P3-T020`～`P3-T025`），待用户逐项授权后从 `P3-T020` 起依次实施。
3. 二期可选扩展（不阻塞 `P3-E05`）：在 `site-renderer` 增加受管理员凭证保护的 `/_preview/{previewId}` 渲染路由，用于将后台 `SitePreviewTab` 从双份 React 预览统一为 Astro 实渲染画面。

## Addendum 2026-11-20 — 访问入口生命周期：撤销、还原与释放（P3-E06 规划）

- Status: Accepted（2026-11-20 用户确认设计方向；`P3-T026`／`P3-T027` 已于 2026-11-20 在本地按逐项授权交付，Done / `self_review_passed`，OpenAPI `0.74.0`、迁移 `0054`；联合收口已于 2026-11-20 完成，Done / `self_review_passed`，自审）
- 本增补**取代** Decision §4.3 中「只能新增并**不可逆撤销（`revoke`）**旧记录，防止旧域名被其他站点恶意抢注接管」的表述；Decision 其余内容不变，Accepted 原文不改写。
- 关联：[入口生命周期 Spec](../design/site-entrypoint-lifecycle-spec.md) · [批次计划](../plans/site-entrypoint-lifecycle-plan.md)

### 背景与威胁模型修正

原 Decision §4.3 把「撤销」设计为**数据库层不可逆**（迁移 `0052` 的 `core_site_entrypoint_scope_guard` 对 `revoked → active` 抛 `site_entrypoints_revocation_irreversible`），并把已撤销记录永久保留为 `(host, base_path)` 占位。该设计能防接管，但代价是误操作（例如测试程序或手抖）后原站点也无法回到原地址，连运维 SQL 都无法修复。

用户确认的正确模型是：**平台不是 DNS 权威，`SiteEntrypoint` 只是路由登记**。域名是否真的到达渲染器，取决于部署侧 DNS 与渲染器部署；Core 解析只做 `(host, path)` 匹配。因此平台需要保证的只有两条安全底线，其余均为产品策略：

1. **同一 `(host, base_path)` 同一时间最多一条 non-released 登记**（唯一性）；
2. **自定义域名/外部静态入口在出流量前必须 `verified=true`**——验证的语义是「该域名当前确实能访问到渲染器」（DNS 控制权的代理证明），不是所有权证明。

在多租户前提下（任何组织都可以把自己的域名指向同一渲染器），第二条仍然成立：它阻止平台把某站点的内容发到一个已不再受该站点控制的域名上。撤销之所以要保留占位，本质上是产品层面的保守策略（保护原登记方、给误操作留退路），不是安全底线本身。

### 决策

1. **三态生命周期**：`active`（含待验证：`state='active' AND verified=false`）→ `revoked`（撤销/注销，停止出流量、保留占位）→ `released`（彻底删除语义，释放占位）；`released` 为**终态**，不可还原、不可再撤销。
2. **还原（restore）**：`revoked → active`，仅限**同一 Site**（`site_id` 不变，由既有 identity 触发器保证）。
   - `managed_default`（平台自有域名 + slug）：可直接还原，恢复 `verified=true`。
   - `custom_domain` / `external`：还原时强制 `verified=false`、清空 `verified_at`、签发新 `verification_token`；**验证通过前不参与运行时解析**（解析只认 `state='active' AND verified=true`），因此不会把内容/会话投递到不受控域名。原判断中「`external` 可直接还原」作废：外部静态地址的 DNS 同样由组织控制，须重新验证。
   - 还原不自动升为主入口；设主仍需显式 `set-primary`。
3. **释放（release / 彻底删除语义）**：`revoked → released`，只能从撤销态进入；行**不物理删除**（保留审计与历史归属），但不再占用 `(host, base_path)`，其他站点可重新登记；重新登记的自定义域名仍须重新验证。
4. **唯一约束改为部分唯一索引**：表级 `UNIQUE (host, base_path)` 降级为 `WHERE state <> 'released'` 的唯一索引；`0045` 的 `site_entrypoints_identity` 触发器继续禁止 `DELETE` 与身份字段变更。
5. **不设释放冷静期**：旧书签/外链在地址被他人复用后可能指向新内容，属用户侧风险，平台不承担；这与主流平台域名解绑语义一致（域名一旦解绑，原平台不再对旧链接内容负责）。「撤销占位」保留为产品安全窗口，由登记方自行决定何时释放。
6. **`verified_at` 不做周期性复核**：验证是一次性声明；若登记方未撤销而域名已易主，平台仍会按登记规则提供服务。这是明确记录的设计边界，不得在后续实现中当作缺陷「修复」。
7. **本增补不含多 slug**：`sites.slug` 维持单值；「一个站点关联多个 slug」需要把 slug 语义从 `sites` 列迁至入口别名集合，属独立决策，另立 Issue。

### 后果

- 正面：误操作可自助还原；地址可按业务需要真正释放与复用；状态语义与「撤销 ≠ 删除」的产品心智一致；审计链完整（释放行仍在表中）。
- 代价：`site_entrypoints` 的唯一性从表约束变成部分索引，`allocateSiteSlug` 与 `db-constraints` 断言必须同步（后者当前断言撤销不可逆）；还原自定义域名会回到「待验证」状态，需要 UI 明示「验证通过前不出流量」。
- 不变：入口变更仍不改写任何历史 `Publication`；归档项目/站点仍冻结入口写入；跨站 handoff 与解析链路不改。

### Follow-ups

`P3-E06`（`P3-T026` 还原、`P3-T027` 释放）均已 Done / `self_review_passed`（2026-11-20，自审；证据 [P3-T026](../issues/evidence/P3-T026.md)、[P3-T027](../issues/evidence/P3-T027.md)），联合收口已于 2026-11-20 完成（真实栈联合验收，自审；证据 [P3-E06](../issues/evidence/P3-E06.md)）。

## Addendum 2026-11-20 — 站点 slug 与默认托管地址 1:1 派生（P3-E08 规划）

- Status: **Accepted / implemented**（2026-11-20 用户确认语义方向与四项决策；`P3-T030`、`P3-T031` 均已 Done / `self_review_passed`，自审，证据 [P3-T030](../issues/evidence/P3-T030.md)、[P3-T031](../issues/evidence/P3-T031.md)；`P3-E08` 联合收口待用户另行授权）
- 本增补**取代**以下仅适用于 `managed_default` 的既有表述；Decision 原文与已交付历史不改写：
  - Decision §1.3 中「修改 slug / 切换运行时 → 插入新默认入口并撤销旧入口」；
  - [P3-E06 增补](#addendum-2026-11-20--访问入口生命周期撤销还原与释放p3-e06-规划) 决策 1～3 中 `managed_default` 的撤销/还原/释放分支；
  - [入口生命周期 Spec](../design/site-entrypoint-lifecycle-spec.md) 与 [统一站点运行时 Spec](../design/site-runtime-and-entrypoints-spec.md) 中「平台默认入口可撤销/还原/释放」「改 slug 后旧路径永久 404 且不可再注册」等叙述。
- `custom_domain` / `external` 的三态生命周期、`verified=true` 出流量底线、防接管约束与 identity 不可变规则**保持不变**。
- 关联：[实施计划](../plans/site-slug-derived-address-plan.md) · [P3-T030](../issues/phase-3/P3-T030.md) · [P3-T031](../issues/phase-3/P3-T031.md)

### 背景：平台地址与租户地址被同一生命周期模型混用

`P3-E05`/`P3-E06` 把 `managed_default`（平台自有域名 + slug）和 `custom_domain`/`external`（组织自有域名）放进同一张 `site_entrypoints` 表、同一套 `active → revoked → released` 状态机。这带来了四个可复现的语义缺陷：

1. **双源与漂移**：`sites.slug` 是站点的命名属性，`managed_default` 行把创建时的派生地址冻结下来；改 slug 会撤销旧行并插入新行，还原旧行却不改 slug（`restoreSiteEntrypoint` 明确不写 `sites.slug`，[site_entrypoints.go](../../backend/internal/core/site_entrypoints.go)）。结果是「slug 显示 A、实际服务地址是 B」。
2. **不可达状态**：把 slug 改回旧值会触发 `updateSiteSlug` 的「撤销全部 active 默认入口 → 插入新行」；而部分唯一索引只忽略 `released`（[0054](../../backend/migrations/0054_site_entrypoint_release.sql)），刚撤销的行仍占地址，插入必然 `ENTRYPOINT_CONFLICT`。想恢复只能先把旧行释放（终态），等于为了改名字必须先销毁地址。
3. **配置脱节**：`updateSiteRuntime` 修改 `public_base_url` / `routing_mode` 时不重算已冻结的 `managed_default` 地址（[site_runtimes.go](../../backend/internal/core/site_runtimes.go)），运行时的对外基址变了，平台地址仍指向旧 host/path。
4. **语义错位**：「撤销/还原/释放」是为**组织自有域名**设计的防接管机制（域名可能易主，平台不能把内容投递到不再受控的域名）。平台派生地址由 slug 唯一决定，不存在域名接管问题，借用同一套状态机只会制造「我还原了入口，为什么 slug 没还原」的产品困惑。

### 决策

1. **平台地址与租户地址分离**：
   - **平台地址**（`kind='managed_default'`）：每个 Site **至多一条**（未绑定运行时允许 0 条），地址由 `(SiteRuntime.routing_mode, SiteRuntime.public_base_url, sites.slug)` 唯一决定。它始终 `state='active' AND verified=true`，**没有**验证、撤销、还原、释放动作。
   - **租户地址**（`custom_domain` / `external`）：任意多条，保留 `P3-E06` 的三态生命周期、验证、设主与防接管约束。
2. **物化一条派生行**：为兼容既有 resolver（直接按 `site_entrypoints` 匹配 host/path）、读模型与 DTO，平台地址仍物化为一条 `managed_default` 行；但它是**派生投影**，不是独立生命周期实体。`(host, base_path)` 与 `runtime_id` 允许 Core 原地更新（仅限 `managed_default`；`id`/`site_id`/`created_at` 仍不可变）。
3. **slug 修改 = 地址原地迁移**：`PATCH /sites/{siteId}/slug` 在同一事务内更新 `sites.slug` 与该行的 `(host, base_path)`，不撤销、不新建、不还原；旧地址在解析缓存 TTL（2～5s）内失效。slug 未变化时为 no-op（保留强 ETag 语义）。
4. **运行时切换 = 绑定原地迁移**：新增专用写入口 `PUT /sites/{siteId}/default-runtime`，更新该行的 `runtime_id` 与派生地址并保持主入口标记；旧地址立即失效。`createSiteEntrypoint(kind=managed_default)` 仅保留「站点尚无平台地址」的首次绑定语义，已有行时返回冲突并指向新入口。
5. **运行时配置变更级联**：修改 `public_base_url` / `routing_mode` 时，在同一事务内重算该运行时下所有站点的平台地址；任一地址冲突则整体拒绝（409），不允许部分站点迁移。运行时停用对解析的影响沿用现状（resolver 只看入口、不看 `runtime.state`），不在本批改变，另记风险。
6. **生命周期动作收敛**：`revoke` / `restore` / `release` / `verify` 对 `managed_default` 返回 `409 ENTRYPOINT_MANAGED_DERIVED`；`set-primary` 保留。租户入口的行为与问题码不变。
7. **唯一性分层**：
   - `sites.slug` 保持 `UNIQUE(organization_id, slug)`（**组织内唯一**，不做全局唯一）；它只是命名规则，不承担寻址正确性。
   - **地址空间全局唯一**：`(host, base_path)` 在全系统非 `released` 范围内唯一，与组织、runtime 行无关。同 host 上同名 slug（含跨组织共享同一 renderer host）一律拒绝（409），建议使用 `-2` 或更换运行时。
   - 每次地址写入（建站、改 slug、切运行时、改运行时配置）都先做全局 preflight；数据库部分唯一索引与 `site_entrypoints` 行唯一约束继续兜底。
8. **旧 slug 立即可复用**：改名即释放旧 slug，同组织其他站点可立即占用；不设保留期、不设跳转宽限。平台不承诺旧链接，旧链接在改名后立即 404（若被复用则可能指向新站点，属用户侧风险，与 `P3-E06` 的释放语义一致）。
9. **平台地址始终服务**：即使显式主入口是自定义域名，平台地址也保持 `active + verified`；主入口只决定「对外首选/分享链接/规范地址」。
10. **主入口回退**：显式主入口被撤销/释放后**不自动改主**；站点读模型新增只读 `Site.defaultEntrypoint`，分享链接与「访问真实站点」读取 `primaryEntrypoint ?? defaultEntrypoint`。
11. **审计粒度**：平台地址变化记入 `sites` / `site_entrypoints` 的既有 `z_core_change`（slug 更新与运行时更新操作），不再为平台地址产生 revoke/insert 事件；租户入口事件不变。
12. **routing mode 属于运行时，不属于站点**：`SiteRuntime.routing_mode` 是**部署能力**（`path` 需要共享 host + 路径前缀；`subdomain` 需要 `*.host` 通配 DNS 与通配证书），不在站点配置里重复。`DOCFABRIC_RENDERER_ROUTING_MODE` 只是 Core 启动时对 `is_bootstrap = true` 默认运行时的**引导种子**；管理端编辑运行时后 `is_bootstrap = false`，环境变量不再覆盖（[site_runtimes.go](../../backend/internal/core/site_runtimes.go) 的 `SyncBootstrapSiteRuntimes` / `updateSiteRuntime`）。同一组织需要混合模式时，应创建多条 `SiteRuntime` 并让站点分别绑定，而不是给站点加 mode 开关；站点级模式覆盖（含 runtime 能力声明）属未来候选。

### 后果

- **正面**：slug 与地址恢复单源；改名即改地址；`ENTRYPOINT_CONFLICT` 死角与「还原入口不还原 slug」的困惑消失；运行时配置变更不再留下悬空地址；撤销/还原/释放只服务于真正需要防接管的租户地址。
- **代价**：平台地址失去「撤销后保留占位 / 误操作可还原」的保护——改名误操作只能改回，且旧 slug 可能已被占用；旧链接立即失效；存量 `site_entrypoints` 需要一次性收敛（保留一条、其余归档为 `released`）；契约、Admin UI 与 `P3-T024`～`P3-T027` 形成的验收矩阵需要重写。
- **不变**：任何入口变更都不改写历史 `Publication`、候选制品或已激活快照；归档项目/站点冻结写入；跨站 handoff 与解析链路（resolver 仍按行匹配）不改；`custom_domain`/`external` 的 identity 不可变与验证底线不改。

### Follow-ups

- `P3-E08`（`P3-T030` 迁移/契约/Core，`P3-T031` Admin/全栈验收）已登记为 Planned / 未分配；实现须逐项授权，不因本增补自动进入执行。
- 多 slug 别名、改名后的 302 宽限、站点级 routing mode 覆盖（需先定义 runtime 允许模式集合与通配证书前置条件）均不纳入本批，需另立决策。
