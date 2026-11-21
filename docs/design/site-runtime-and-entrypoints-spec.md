# 统一站点渲染运行时、受管访问入口与后台直达闭环 Spec

2026-11-19 · 设计方向已获人工确认，关联 [ADR-053](../adr/ADR-053-unified-site-runtime-and-entrypoints.md) 与 [实施计划](../plans/site-runtime-delivery-plan.md)。

2026-11-20 交付状态：`P3-E05` 的 `P3-T020`～`P3-T025` 均已 Done / `self_review_passed`（自审）；Stage D（`P3-T025`）在真实隔离 PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker/Admin/单一多站点 Renderer + Chromium 上完成全栈联合验收，证据 [P3-T025](../issues/evidence/P3-T025.md)。本 Spec 描述的目标行为已由实现与真实运行事实覆盖；**不重开** `P3-EXIT`／`P7-EXIT`／`P8-EXIT` 历史 Gate，也不改变 V1 发布就绪的独立评估口径。

> **2026-11-20 后续方向（`P3-E08` 已交付：`P3-T030`/`P3-T031` Done / `self_review_passed`）**：本文 §2.2「更新 `slug` 或切换 runtime 时插入新默认入口并撤销旧入口」、§5 `updateSiteSlug` 的「同步刷新默认入口/撤销旧入口」、§8 管理端提示「修改 Slug 将创建新默认入口并不可逆撤销旧默认入口」以及验收项「slug 修改后旧路径永久 404 且不可再注册」等仅适用于 `managed_default` 的表述，已被 [ADR-053 增补](../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--站点-slug-与默认托管地址-11-派生p3-e08-规划) 取代：平台地址改为 slug 一对一原地派生，无撤销/还原/释放；`custom_domain`/`external` 的既有语义继续按本文执行。交付证据 [P3-T030](../issues/evidence/P3-T030.md)、[P3-T031](../issues/evidence/P3-T031.md)，见[实施计划](../plans/site-slug-derived-address-plan.md)。

> **2026-11-21 后续方向（`P3-E09` 执行中，`P3-T032` 已完成）**：本文中的跨站跳转 `/_docfabric/follow|arrive`、60 秒 handoff ticket、跨站候选与相关验收，已被 [ADR-055](../adr/ADR-055-author-centric-document-links-and-excerpts.md) 退役；运行时只保留 `_gateway`、受限登录、`mountPrefix`、SiteRuntime/入口解析与站点直达。跨站相关段落仅作历史记录，不再是实现依据。Core 入口、三张表与跨站点合同已由 P3-T032 删除；Renderer 侧运行时代码删除归 P3-T035。

---

## 1. 背景与现状断点盘点（基线：main @ `ef662ba`）

当前系统契约基线为 OpenAPI **0.71.0**、数据库迁移 **0051**（[0051_user_usernames.sql](../../backend/migrations/0051_user_usernames.sql)）。核查控制面（Admin Web + Core Server）与渲染交付面（Site Renderer）当前代码，存在以下 5 处脱节断点：

| 断点 | 当前实现位置 | 现状问题 |
| --- | --- | --- |
| 1. 单站点进程绑定 | [astro.config.mjs](../../apps/site-renderer/astro.config.mjs)、[loader.ts](../../apps/site-renderer/src/lib/loader.ts)、[private.ts](../../apps/site-renderer/src/lib/private.ts) | 启动/构建必须预设 `DOCFABRIC_SITE_ID`、`DOCFABRIC_CORE_URL`、`DOCFABRIC_SITE_MODE`、`DOCFABRIC_ORGANIZATION_ID`、`DOCFABRIC_MANAGED_PREFIX`；每建一个站点需复制参数并重建/起新进程；后台激活、回滚或停用后已运行公开站无感知。 |
| 2. 对外地址语义分裂 | [sites.go](../../backend/internal/core/sites.go)、[publications.go](../../backend/internal/core/publications.go)、[0045_cross_site_navigation.sql](../../backend/migrations/0045_cross_site_navigation.sql)、[site-entrypoint](../../backend/cmd/site-entrypoint/main.go) | `SiteDraft.canonicalUrl` 仅是草稿备注字符串；`SiteDraft.basePath` 被写进 Manifest 路径但渲染器首页与搜索页默认假设根路径 `/`；真正承载域名与前缀的 `site_entrypoints` 只能靠运维 CLI 手工录入，后台不可见、不可配。 |
| 3. 后台缺少真实站点直达闭环 | [ProjectOverviewView.tsx](../../apps/admin-web/src/components/overview/ProjectOverviewView.tsx)、[SiteManagementView.tsx](../../apps/admin-web/src/components/sites/SiteManagementView.tsx)、[SitePublicationTab.tsx](../../apps/admin-web/src/components/sites/SitePublicationTab.tsx) | 站点列表与总览展示无法访问的 `canonicalUrl` 文本；激活或回滚后只有快照编号与 ID，无法一键打开真实站点，也看不到渲染器健康状态。 |
| 4. 受限站缺本地账号登录与跨域割裂 | [private.ts](../../apps/site-renderer/src/lib/private.ts)、[middleware.ts](../../apps/site-renderer/src/middleware.ts) | 401 页面只提供 OIDC SSO 入口，尚未支持基于用户名/邮箱的本地账号登录（[ADR-043](../adr/ADR-043-local-accounts-console-sessions.md)）；管理端（5173）、Core（8080）与 Renderer（4321）跨 Origin，Cookie 无法共享。 |
| 5. 公开 HTML 暴露内部 `siteId` 冲突 | [ReaderLayout.astro](../../apps/site-renderer/src/layouts/ReaderLayout.astro)、[search.astro](../../apps/site-renderer/src/pages/search.astro)、[P8-EXIT-release-readiness-r2.md](../issues/evidence/P8-EXIT-release-readiness-r2.md) | 因静态导出页需从浏览器跨域直连 Core 搜索与分析接口，HTML 内嵌 `siteId` 与 `coreBaseUrl`，触发 P6-T006「公开制品无内部标识」验收失败。 |

---

## 2. 领域模型与持久化设计（Migration `0052` 规划）

延续既有表结构与触发器安全边界，下一迁移 `0052_site_runtimes_and_entrypoints.sql`（空库与存量升级双路径兼容）按以下模型演进：

### 2.1 `site_runtimes`（组织级渲染运行时注册表）

| 列名 | 类型与约束 | 说明 |
| --- | --- | --- |
| `id` | `core_id PRIMARY KEY` | 使用 `newEntityID("rt")` 生成短 ID（[ADR-052](../adr/ADR-052-entity-id-readability-slugs.md)） |
| `organization_id` | `core_id NOT NULL REFERENCES organizations(id)` | 所属组织作用域 |
| `name` | `text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200)` | 展示名称，如「默认托管渲染器」 |
| `kind` | `text NOT NULL CHECK (kind IN ('managed_multi_site', 'external_static'))` | `managed_multi_site`（默认）或 `external_static` |
| `public_base_url` | `text NOT NULL` | 对外浏览器访问基址（合法 `http`/`https` 原点，不含 query/fragment/userinfo，去尾 `/`） |
| `routing_mode` | `text NOT NULL CHECK (routing_mode IN ('path', 'subdomain'))` | 托管运行时生成默认入口的方式：`path`（默认，`{public_base_url}/s/{slug}`）或 `subdomain`（`{scheme}://{slug}.{host}`） |
| `internal_url` | `text` | Core 服务端用于探活（`/_healthz`）、失效推送（`/_internal/invalidate`）与跨站导航回源的内网地址；`external_static` 允许为空 |
| `is_default` | `boolean NOT NULL DEFAULT false` | 部分唯一索引保证每组织最多 1 条 `state = 'active' AND is_default = true` |
| `state` | `text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'disabled'))` | 运行时启用/停用状态 |
| `created_at` | `timestamptz NOT NULL DEFAULT clock_timestamp()` | 创建时间 |
| `updated_at` | `timestamptz NOT NULL DEFAULT clock_timestamp()` | 更新时间 |
| `metadata_version` | `core_token NOT NULL` | 并发乐观锁 ETag 基础令牌 |

**环境变量自动引导**：Core Server 启动读取以下可选配置（全部在 `server.LoadConfig` 严格校验格式，不破坏现有单测默认空配置）：
- `DOCFABRIC_RENDERER_PUBLIC_URL`（如 `http://localhost:4321`）
- `DOCFABRIC_RENDERER_INTERNAL_URL`（如 `http://127.0.0.1:4321`）
- `DOCFABRIC_RENDERER_ROUTING_MODE`（默认 `path`，可选 `path` | `subdomain`）
- `DOCFABRIC_RENDERER_SECRET`（与 `site-renderer` 共享的内部接口令牌；未配置时禁止外部调用 `/api/v1/internal/runtime/resolve`）
- `DOCFABRIC_RENDERER_ALLOW_LOOPBACK`（布尔，默认 `false`；本地开发 `.env` 设为 `true` 允许服务端探活 `127.0.0.1`/`localhost`/`::1`）

当配置的 `DOCFABRIC_RENDERER_PUBLIC_URL` 非空时，Core 在引导/初始化组织或启动同步时自动为尚未拥有默认运行时的组织创建（或同步未人工定制的 bootstrap）默认 `SiteRuntime` 记录。

### 2.2 `sites.slug`（站点可读标识）与历史表兼容

- 在 `sites` 表新增：
  - `organization_id core_id`（由触发器自动从 `projects.organization_id` 填充并在 `BEFORE INSERT OR UPDATE` 保证不可篡改，同步回填存量行后置 `NOT NULL REFERENCES organizations(id)`）；
  - `slug text`（约束：`length(slug) BETWEEN 1 AND 64 AND slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`，与 [0050_document_collection_slugs.sql](../../backend/migrations/0050_document_collection_slugs.sql) 保持完全一致正则）；
  - 部分/唯一约束 `UNIQUE (organization_id, slug)`，防止同一组织下不同项目的两个站点在默认路径 `/s/{slug}` 上发生命名冲突。
- **自动生成与回填**：新建站点时依据 `name` 按仓库现有拼音/ASCII 转写逻辑（复用 `chinesePinyin` / Go slugify helper）自动生成 `slug`，冲突时顺序追加 `-2`、`-3`；存量迁移 `0052` 对已有 `sites` 按 `(created_at, id COLLATE "C")` 顺序确定性生成唯一 `slug` 并置 `NOT NULL`。
- **历史幂等/列表表兼容**：同步更新 `site_create_requests` 与 `site_list_snapshots`（若存在缓存行，参见 `0047_space_metadata.sql` 处理模式）使其对新旧 `Site` 表示无缝兼容。

### 2.3 `site_entrypoints` 扩展（扶正迁移 `0045` 表）

保留 [0045_cross_site_navigation.sql](../../backend/migrations/0045_cross_site_navigation.sql) 原表主约束与防域名接管触发器 `site_entrypoints_identity`（禁止 `DELETE` 与修改 `(id, site_id, host, base_path, created_at)`），以 Additive 方式新增：

| 列名 | 类型与约束 | 说明 |
| --- | --- | --- |
| `runtime_id` | `core_id REFERENCES site_runtimes(id)` | 绑定的运行时；历史 CLI 插入行允许为 `NULL` 并回退使用原 `renderer_url` |
| `kind` | `text NOT NULL DEFAULT 'custom_domain' CHECK (kind IN ('managed_default', 'custom_domain', 'external'))` | 区分默认托管入口、自定义域名入口、外部静态地址 |
| `scheme` | `text NOT NULL DEFAULT 'https' CHECK (scheme IN ('http', 'https'))` | 兼容本地开发 `http://localhost:4321` 与生产 `https://` |
| `is_primary` | `boolean NOT NULL DEFAULT false` | 部分唯一索引 `UNIQUE (site_id) WHERE state = 'active' AND is_primary` 确保每站点最多 1 条活跃主入口 |
| `verification_token` | `core_token` | 自定义域名验证令牌（DNS TXT / HTTP Well-Known 或管理员显式确认） |

- **历史行向后兼容**：迁移 `0052` 为历史既有 `site_entrypoints` 行按 `renderer_url` / `host` 推断 `scheme` 与 `kind='custom_domain'`，并为每个活跃且无主入口的站点择最高优先级活跃已验证入口设 `is_primary = true`；同时确保每个存在默认运行时的站点至少拥有一条默认入口（若缺失可由 Core 建站流程或迁移兜底）。
- **默认入口派生规则**（建站 `createSite` 及绑定 `managed_multi_site` 运行时时）：
  - `routing_mode = 'path'`：取 `runtime.public_base_url` 的 `scheme`、`host`（含端口）与基础前缀（若有），`base_path = <runtimeBasePath> + "/s/" + site.slug`，自动置 `verified = true`、`state = 'active'`；若站点尚无主入口，自动置 `is_primary = true`。
  - `routing_mode = 'subdomain'`：`host = site.slug + "." + runtimeHost`，`base_path = ""`，自动置 `verified = true`。
- **更新 `slug` 或切换 `runtime` 时**：严格遵循防域名接管原则——插入新入口记录（若原为主入口则原子切换 `is_primary`），并将旧 `managed_default` 入口就地标记 `state = 'revoked'`，保留 `(host, base_path)` 唯一占位不被他人复用。

---

## 3. 正式 OpenAPI 合同规划（Additive `0.72.0`）

所有新端点与 DTO 遵守 [ADR-008](../adr/ADR-008-openapi-first.md) 与 `scripts/openapi-contract.mjs` 规范，包含完整 `cases.json` / `protocol.json` fixture 与 TS/Go codegen。

### 3.1 组织级 SiteRuntime 操作

- `listOrganizationSiteRuntimes` — `GET /organizations/{organizationId}/site-runtimes`
  - **授权**：组织成员可读；非组织管理员返回模型中脱敏省略 `internalUrl`（`null`/省略），仅组织管理员可见 `internalUrl`。
- `createOrganizationSiteRuntime` — `POST /organizations/{organizationId}/site-runtimes`
  - **授权**：仅组织管理员；需 `Idempotency-Key`（24 小时同人同组织同键幂等）。
  - **校验**：`publicBaseUrl` 合法性、若提供 `internalUrl` 则执行 SSRF 安全校验；若 `isDefault=true` 在事务内原子清除同组织其他运行时默认标记。
- `getOrganizationSiteRuntime` — `GET /organizations/{organizationId}/site-runtimes/{runtimeId}`（返回强 `ETag`）
- `updateOrganizationSiteRuntime` — `PATCH /organizations/{organizationId}/site-runtimes/{runtimeId}`
  - **授权**：仅组织管理员；要求 `If-Match` 强 `ETag`（412 并发冲突返回最新表示）；停用当前唯一活跃默认运行时前需确认或拒绝保护提示。
- `checkOrganizationSiteRuntimeHealth` — `POST /organizations/{organizationId}/site-runtimes/{runtimeId}/health-check`
  - **授权**：组织管理员或具备站点管理权的项目成员可触发（不向非管理员泄露 `internalUrl` 原文）；Core 服务端执行 SSRF 校验后请求 `{internalUrl}/_healthz`（超时 3s、禁止跳转），返回 `{ status: "healthy" | "unhealthy" | "external", latencyMs, rendererMode, version, checkedAt, diagnosticCode }`。

### 3.2 站点级 Entrypoint 与 Slug 操作

- `listSiteEntrypoints` — `GET /sites/{siteId}/entrypoints`
  - **授权**：项目成员可读。返回该站点全部活跃/待验证/已撤销入口列表（按 `isPrimary DESC, priority DESC, createdAt` 排序），附带完整组装后的 `url` 与运行时名称/状态摘要。
- `createSiteEntrypoint` — `POST /sites/{siteId}/entrypoints`
  - **授权**：项目管理员或当前站点负责人；归档项目冻结写入；需 `Idempotency-Key`。
  - **输入**：`kind`（`custom_domain` | `external` | `managed_default`）、`runtimeId`（可选）、`scheme`、`host`、`basePath`、`setAsPrimary`（可选）。
  - **防冲突**：若 `(host, base_path)` 已被任一站点（包括已撤销记录）占用，返回 `409` / 明确领域冲突码（禁止接管旧域）。
- `verifySiteEntrypoint` — `POST /sites/{siteId}/entrypoints/{entrypointId}/verify`
  - **授权**：项目管理员或站点负责人；支持自托管模式下的管理员显式确认（`mode: "manual_attest"`）或 HTTP 探活验证（`mode: "http_challenge"`，向 `{scheme}://{host}{basePath}/.well-known/docfabric-verify` 校验 `verificationToken`）。
- `setSitePrimaryEntrypoint` — `POST /sites/{siteId}/entrypoints/{entrypointId}/set-primary`
  - **授权**：项目管理员或站点负责人；仅限 `state = 'active' AND verified = true` 的入口可设为主入口；事务内原子切换部分唯一索引。
- `revokeSiteEntrypoint` — `POST /sites/{siteId}/entrypoints/{entrypointId}/revoke`
  - **授权**：项目管理员或站点负责人；不可逆置 `state = 'revoked'`、`is_primary = false`。
- `updateSiteSlug` — `PATCH /sites/{siteId}/slug`（需 `If-Match` 强 `ETag`；项目管理员或站点负责人可调用；校验组织内唯一性后原子更新 `sites.slug`，若选择同步刷新默认入口则自动新建新默认入口并撤销旧默认入口；**不改写任何历史 Publication**）。

### 3.3 `Site` 读模型 Additive 扩展

在现有 `Site` DTO 上以可选/兼容方式补充：
- `slug`: `string`
- `primaryEntrypoint`: `null | SiteEntrypointSummary`（包含 `entrypointId`、`url`、`scheme`、`host`、`basePath`、`kind`、`runtimeId`、`runtimeName`、`runtimeKind`、`verified`）
- `servingReady`: `boolean`（派生自 `servingState === "serving" && currentPublicationId != null && primaryEntrypoint != null`）

> `SiteDraft.basePath` 与 `SiteDraft.canonicalUrl` 保持向后兼容，不在 Schema 中删除字段；新建站点接口 `createSite` 默认将 `SiteDraft.basePath` 初始化为 `"/"`、`canonicalUrl` 为 `""`。

### 3.4 内部运行时解析契约

- `resolveRuntimeEntrypoint` — `GET /api/v1/internal/runtime/resolve`
  - **查询参数**：`host`（必填，标准化小写，可带端口）、`path`（必填，已规范化路径，拒绝含 `%` 逃逸）。
  - **认证**：OpenAPI 定义专用 `rendererTokenAuth`（请求头 `X-DocFabric-Renderer-Token`，对应 Core 环境变量 `DOCFABRIC_RENDERER_SECRET`）；不接受匿名访问或普通用户 Cookie，与浏览器完全隔离。
  - **响应（200）**：
    ```json
    {
      "matched": true,
      "entrypointId": "ept_...",
      "siteId": "site_...",
      "organizationId": "org_...",
      "mountPrefix": "/s/airplm-help",
      "servingState": "serving",
      "accessMode": "public",
      "activePublicationId": "pub_...",
      "activeBuildId": "bld_...",
      "canonicalBaseUrl": "http://localhost:4321/s/airplm-help"
    }
    ```
    未匹配活跃且已验证入口时返回 `404`（同形结构），停用或无激活快照时返回 `matched: true` 且 `servingState: "deactivated"` / `activePublicationId: null`（或由 Renderer 统一渲染同形 404）。

### 3.5 Core 事件与审计约束

- `site_entrypoints` 写入接入现有 `core_capture_change('site_entrypoint')` 事务触发器，并同步扩展 `api/events/change.schema.json`、`api/events/audit.schema.json`、`api/events/fixtures.json`（只记录元数据与 `siteId`/`entrypointId` 标识，不记录秘密验证令牌）。
- `site_runtimes` 属组织级配置，参考 `organization_change_outbox` / `organization_change_audit`（[0048_organization_profile.sql](../../backend/migrations/0048_organization_profile.sql)）补充组织级运行时变更审计（支持 `site-runtime-create` / `site-runtime-update`），绝不把 `DOCFABRIC_RENDERER_SECRET` 或内网拓扑敏感细节写入明文事件摘要。

---

## 4. Multi-Site Renderer 运行时协议与同源网关（`apps/site-renderer`）

### 4.1 运行模式收敛

| 模式 | 触发方式 | 所需配置 | 用途 |
| --- | --- | --- | --- |
| **Multi-Site Server（默认）** | 默认启动（`pnpm --dir apps/site-renderer dev` / `node dist/server/entry.mjs`） | `DOCFABRIC_CORE_URL` + `DOCFABRIC_RENDERER_SECRET` | 服务所有 Public 与 Restricted 站点，无需 `DOCFABRIC_SITE_ID` |
| **Offline Fixture Demo** | 显式设置 `DOCFABRIC_RENDERER_MODE=fixture` | 可选 `DOCFABRIC_FIXTURE=normal\|hide\|fallback` | 无后端时的 AirPLM 离线演示与模板单元测试 |
| **Static SSG Export（保留）** | 显式 `DOCFABRIC_RENDERER_MODE=export` + `DOCFABRIC_SITE_ID` + `DOCFABRIC_CORE_URL` | 同原有静态导出变量 | 将单个公开站点构建为纯静态目录部署至 CDN/OSS |

> 为兼容既有回归脚本（如 `scripts/site-reader-core.mjs` / `scripts/developer-portal-core.mjs`），在 Transition 期若显式传入 `DOCFABRIC_SITE_ID` 且未启用多站点模式时，仍可走单站点导出或单站点 Private SSR 路径，待 `P3-T025` 收口后保持显式标志清晰不冲突。

### 4.2 Middleware 请求分发状态机（Multi-Site 模式）

```text
Incoming Request (Host, URL)
  │
  ├─ GET /_healthz ──────────────────────► 200 { status: "ok", mode: "multi-site" }
  ├─ POST /_internal/invalidate ─────────► 校验 X-DocFabric-Renderer-Token ─► 清理站点/build 缓存
  ├─ /_astro/* 等静态打包资源 ────────────► next()
  │
  └─ Resolve Site Context (查 2~5s 内存 TTL 缓存，未命中调 Core GET /internal/runtime/resolve)
       ├─ 未匹配 / servingState != "serving" / 无 activePublicationId ─► 通用 404 HTML
       │
       └─ 剥离 mountPrefix 得 innerPath（若请求未命中 mountPrefix 则 404）
            ├─ innerPath startsWith /_docfabric/follow/ | /_docfabric/arrive/
            │    └─ 透明代理 Core 根路径（保留 Host、全路径与本域凭证；保留 303/200/401/403/404 与 no-store, no-referrer）
            ├─ innerPath startsWith /_auth/
            │    └─ 同源认证代理（/login, /login/organization, /oidc/authorize, /oidc/callback, /logout；回传 Set-Cookie 至当前域）
            ├─ innerPath === /_gateway/search | startsWith /_gateway/analytics/
            │    └─ 服务端按 resolved.siteId 转发 Core /public/sites/{siteId}/...
            │       (public 忽略凭证；restricted 透传 Cookie/Auth + no-store)
            ├─ innerPath startsWith /_pub/{buildId}/ | /publication/
            │    └─ Public: 命中本地已验缓存返回 immutable 资产；Restricted: 实时鉴权代理 + no-store
            └─ 页面请求（/, /search, 文档/FAQ/API 路由）
                 ├─ accessMode === "public":
                 │    按 (siteId, activePublicationId, activeBuildId) 命中或按需物化校验缓存 -> 渲染 HTML
                 └─ accessMode === "restricted":
                      透传 Cookie/Auth 实时调用 Core /public/sites/{siteId}/publication + resources -> SSR 渲染 (no-store, Vary: Cookie, Authorization)；401 展示双入口登录页
```

### 4.3 Public 按需物化与不可变缓存细则

1. **缓存键**：`${siteId}:${activePublicationId}:${activeBuildId}`。
2. **并发合并（Single-Flight）**：同一 `buildId` 并发冷启动访问共享一个物化 Promise，防止同时多次拉取 ZIP 资源。
3. **完整性不变**：沿用 [loader.ts](../../apps/site-renderer/src/lib/loader.ts) 校验链——校验 `manifest.schema/version`、`siteId`、`publicationId`、`accessMode === "public"` 及每个 Asset / FAQ Payload / API Payload 的 SHA-256 摘要，写入 `.cache/docfabric-publications/${buildId}/`（带写入完成标记 `.verified`），校验失败不写入缓存并返回通用 503。
4. **零人工重建生效**：后台激活新版本（`activeBuildId` 变更）、回滚旧版本（`activeBuildId` 切回已存在缓存或重新物化）或显式停用（`servingState === "deactivated"`），均由 Core 在状态提交后异步向对应 `SiteRuntime.internal_url/_internal/invalidate` 发送失效请求（携带 `X-DocFabric-Renderer-Token`），即便推送失败，2~5 秒短期 `resolve` 缓存到期后也会自动切换。

### 4.4 全站路径与旧快照兼容（`withMountPrefix`）

- **全站路由辅助函数**：新增 `withMountPrefix(mountPrefix: string, innerPath: string): string` 与 `stripMountPrefix(mountPrefix: string, pathname: string): string | null`。所有生成链接的位置——首页链接 `/`、导航树 [NavTree.astro](../../apps/site-renderer/src/components/NavTree.astro)、面包屑、Previous/Next、语言切换、搜索页 `<form action>`、API/FAQ 索引、`/_gateway/*`、资产路径 `/_pub/{buildId}/...`、跨站链接 `/_docfabric/follow/{handle}`——统一经过 `withMountPrefix` 组装。
- **历史非 `/` `basePath` 兼容**：解析页面路由时，先按 `innerPath` 直接匹配 `manifest.documents/faqs/apis[].route`；对于历史上由非 `/` `SiteDraft.basePath` 生成的冻结快照，允许剥离或对齐 `basePath` 后兼容渲染，同时不修改快照内部数据。

### 4.5 消除公开 HTML 内部标识（根治 P8-EXIT r2 冲突）

- [ReaderLayout.astro](../../apps/site-renderer/src/layouts/ReaderLayout.astro) 与 [search.astro](../../apps/site-renderer/src/pages/search.astro) **彻底移除**内嵌的 `siteId` 与 `coreBaseUrl`。
- 前端脚本只读取同源相对配置（例如 `{ searchEndpoint: withMountPrefix(prefix, "/_gateway/search"), analyticsEndpoint: withMountPrefix(prefix, "/_gateway/analytics"), categoryNames, categoryTotals }`）。
- **静态导出兼容**：如果用户显式运行纯静态 `export` 模式部署到纯静态主机（无 Node 中间件），才可选通过构建参数注入公开网关地址（或配合独立反代）；默认 Multi-Site 模式公开 HTML **100% 零 `siteId` / 零 `coreBaseUrl` 泄露**。

### 4.6 受限站点 401 双登录页（OIDC SSO + 本地账号密码）

- 在 [private.ts](../../apps/site-renderer/src/lib/private.ts) 的 401 拒绝页中，根据 `resolved.organizationId` 与 Core 认证能力提供：
  1. **本地账号登录表单**（用户名或邮箱 + 密码），提交 `POST {mountPrefix}/_auth/login`；
  2. 若当前用户属于多个组织且 Core 返回多组织选择令牌，同页展示仅含可选择组织名称的二次选择表单，提交 `POST {mountPrefix}/_auth/login/organization`；
  3. **组织 OIDC SSO 按钮**，跳转 `{mountPrefix}/_auth/oidc/{organizationId}/authorize?returnTo=...`（回调统一回落同源并由 Renderer 转发 Core 完成交换后写回本域 Cookie，跳转原受限页面）。
- **安全红线**：401/403 页面在未授权或权限不足时，依然绝不输出站点名称、导航结构、文档标题、计数或受限分组。

---

## 5. Admin Web UI 规范与交互设计

延续 P2-E16 已确立的 `@docfabric/ui` shadcn/ui 原语与 `ListPage` / `DetailPage` / `SettingsPage` / `Section` / `AsyncState` / `CopyableId` / `ConfirmAction` 页面模式。

### 5.1 组织设置：新增「站点渲染器（Site Runtimes）」管理入口

- **入口位置**：在组织左侧导航（[mockData.ts](../../apps/admin-web/src/fixtures/mockData.ts) `ORG_NAV_ITEMS`）新增或于「组织设置」体系下提供清晰入口（推荐在组织导航 `settings` 分组下新增 `runtimes`「站点渲染器」，或作为组织设置独立二级/侧边导航项，并同步注册对应哈希/路径路由）：
  - **顶部摘要**：当前默认运行时、健康状态与所属托管站点总数。
  - **运行时列表**：卡片/表格展示名称、类型徽章（`托管多站点` / `外部静态`）、对外访问基址、路由模式（`路径模式 /s/{slug}` 或 `子域名模式`）、是否默认、`状态`（活跃/停用）与最近一次连通性检测结果（健康 + 延迟 ms / 不可达诊断码）。
  - **管理员操作**（非组织管理员只读且隐藏 `internalUrl`）：
    - 新建/编辑运行时抽屉/弹窗（名称、类型、对外基址、路由模式、内网地址、设为默认；带 `If-Match` 412 冲突保留输入）；
    - 「测试连通性」按钮（实时调用 `checkOrganizationSiteRuntimeHealth` 并显示可访问结果与无障碍状态播报）；
    - 「查看部署配置指引」折叠面板：一键复制 `site-renderer` 启动环境变量（`DOCFABRIC_CORE_URL` + `DOCFABRIC_RENDERER_SECRET` 占位提示），显式说明「所有托管站点共享此实例，无需逐站配置 `SITE_ID`」。

### 5.2 站点详情：新增独立「域名与访问入口」Tab

- 在 [SiteManagementView.tsx](../../apps/admin-web/src/components/sites/SiteManagementView.tsx) 的 `SITE_TABS` 中，在「访问与鉴权」与「设置」之间新增 **`{ id: "entrypoints", label: "域名与入口", icon: "language" }`**（并在「概览」与「设置」提供引导跳转按钮）：
  1. **默认托管入口与站点 Slug 卡**：
     - 展示站点可读 `slug`（支持受控修改，附带提示「修改 Slug 将创建新默认入口并不可逆撤销旧默认入口，不影响历史不可变快照」）；
     - 展示所属渲染运行时选择器（支持切换到组织下其他已启用运行时）与当前默认地址（支持一键复制 & 直接打开）。
  2. **访问入口列表（`SiteEntrypoint`）**：
     - 展示全部入口（含已撤销历史记录的折叠/筛选区）：主入口徽章、类型（默认托管 / 自定义域名 / 外部静态）、完整 URL、验证状态（已验证 / 待验证 / 已撤销）与创建时间；
     - 操作：添加自定义域名（或外部静态地址）、验证入口（自托管确认或校验）、设为唯一主入口、撤销入口（`ConfirmAction` 明确提示「撤销不可逆且旧域名不可被再绑定，以防域名接管」）。
  3. **外部静态导出指引（当站点绑定 `external_static` 运行时显示）**：
     - 展示该站点激活快照 `#N`、导出构建命令复制框（`DOCFABRIC_SITE_ID=<siteId> DOCFABRIC_CORE_URL=... DOCFABRIC_RENDERER_MODE=export pnpm --dir apps/site-renderer build`）。
- 原「设置」Tab 中的 `SiteDraft.canonicalUrl` 字段文案调整为 **「SEO 规范链接覆写（可选）」**，副标题说明：「留空则自动使用主访问入口地址；此字段不用于路由或打开站点。」

### 5.3 全后台贯通「访问真实站点 ↗」与状态表

在以下 **4 个核心位置** 统一复用共享 `<OpenLiveSiteButton />`（或一致交互原语）：

1. **站点详情头部 Action Bar**（`SiteManagementView.tsx`）；
2. **项目总览「发布站点」卡片**（`ProjectOverviewView.tsx`）；
3. **发布站点列表行操作**（`SiteManagementView.tsx` 列表视图）；
4. **发布页签「当前线上」与激活/回滚成功提示条**（`SitePublicationTab.tsx`）。

| 当前站点状态 | 按钮表现与行为 | 辅助提示 |
| --- | --- | --- |
| `servingReady === true` 且运行时正常 | 主按钮/外链按钮 **「访问真实站点 ↗」**（`target="_blank" rel="noopener noreferrer"` 打开 `primaryEntrypoint.url`）+ 复制地址按钮 | 显示完整主入口 URL |
| 尚无 `currentPublicationId`（未激活） | 按钮禁用 | 提示「尚无线上版本，请先在『发布』页签激活快照」 |
| `servingState === 'deactivated'`（已停用） | 按钮禁用 | 提示「线上访问服务已停用」 |
| `primaryEntrypoint === null`（无已验证活跃入口） | 引导至「域名与入口」页签 | 提示「未配置可用的主访问入口」 |
| 运行时探活不可达（若已检测异常） | 仍允许查看链接，旁路展示警告徽章 | 提示「渲染运行时可能离线，请联系组织管理员检查」 |

### 5.4 状态与可访问性验收要求

- 所有新界面必须实测：加载态、空态、服务端错误态、401/403 无权限态（只读与隐藏敏感字段）、412 并发冲突保留用户输入、不可逆撤销二次确认、对话框关闭焦点恢复（`OverlayFocusRestorer`），以及 1440px / 390px 无横向溢出。

---

## 6. 本地开发与生产部署拓扑

### 6.1 本地开发工作流（零 `SITE_ID` 开箱即用）

1. [deploy/compose.yaml](../../deploy/compose.yaml) 启动 PostgreSQL / RustFS / Meilisearch。
2. 根 `.env`（同步模板 [.env.example](../../.env.example)）默认配置：
   ```sh
   DOCFABRIC_RENDERER_PUBLIC_URL=http://localhost:4321
   DOCFABRIC_RENDERER_INTERNAL_URL=http://127.0.0.1:4321
   DOCFABRIC_RENDERER_ROUTING_MODE=path
   DOCFABRIC_RENDERER_SECRET=docfabric-dev-renderer-secret
   DOCFABRIC_RENDERER_ALLOW_LOOPBACK=true
   ```
3. 正常启动四进程（`docfabric-server`、 `docfabric-worker`、`admin-web`、`site-renderer`），其中 `apps/site-renderer` 仅需 `DOCFABRIC_CORE_URL=http://127.0.0.1:8080/api/v1` 与 `DOCFABRIC_RENDERER_SECRET`。
4. 开发者在后台随意创建公开 Help Center、Developer Portal 与受限内部知识库，批准文档并激活后，点击 **「访问真实站点 ↗」** 直接打开 `http://localhost:4321/s/<site-slug>`，且同源搜索、埋点、跨站文档跳转与本地账号登录全部即时生效。

### 6.2 生产部署推荐拓扑

- **拓扑 A（单域名同源自托管）**：单一 HTTPS 入口 `https://docs.acme.com`：
  - `/admin` → Admin Web 静态文件
  - `/api/v1` → Core Server
  - `/s/*`（及对应 `_gateway`/`_docfabric`/`_auth`）→ Multi-Site Renderer 实例池
  - **特点**：零 DNS 子域配置；后台与受限站天然同源，Cookie 无缝共享。
- **拓扑 B（多品牌独立域名 / 子域名集群）**：
  - `admin.acme.com` → Admin Web + `/api/v1`
  - `help.acme.com`、`developers.acme.com`、`*.docs.acme.com` → 统一指向 Multi-Site Renderer 集群（反代保留原始 `Host` 头）
  - **特点**：每个独立域名通过 `SiteEntrypoint` 绑定；跨站引用通过 `{prefix}/_docfabric/follow|arrive/*` 与 [ADR-049](../adr/ADR-049-cross-site-document-links.md) 60 秒一次性 Ticket 安全跳转，不泄露源域凭证。

---

## 7. 不变量、兼容与回滚边界

- **不可变快照不变量**：修改站点 `slug`、切换运行时、添加或撤销域名入口，**永远不改写历史 `publications`、候选构建制品或已冻结内容**。
- **权限与隔离不变量**：Renderer 仍永不直连数据库/RustFS/Meilisearch；受限站点绝不进入公共 HTML 缓存；Audience 分类不替代 ACL；非管理员不暴露 `internal_url` 或未授权项目存在性。
- **向后兼容**：
  - `backend/cmd/site-entrypoint` 保留作为应急/无 UI 运维工具，同时可兼容读取或创建新字段；
  - 既有静态导出测试（`scripts/site-reader-core.mjs` 等）与离线 AirPLM fixture 保持可用；
  - 全部 OpenAPI 变更严格 Additive，不破坏既有生成的客户端与契约测试。
- **不重开历史 Gate**：本批次在 Phase 3 增补 `P3-E05`（`P3-T020`～`P3-T025`），不重开已通过的 `P3-EXIT` / `P7-EXIT` / `P8-EXIT`，V1 发布就绪继续按独立口径评估。


## 8. P3-E05 收口与验收事实（2026-11-20）

- **交付顺序**：Stage A 契约/迁移/Core API（`P3-T020`）→ Stage B Renderer（`P3-T021`/`P3-T022`）与 Stage C Admin（`P3-T023`/`P3-T024`）并行 → Stage D 全栈联合验收（`P3-T025`）。
- **全栈验收覆盖**（脚本 [`scripts/site-runtime-e2e.mjs`](../../scripts/site-runtime-e2e.mjs)，57 条 PASS 见 [report.json](../issues/evidence/screenshots/P3-T025/report.json)）：
  1. 三站（2 公开 + 1 受限）同跑于**一个** Renderer；Admin 组织「站点渲染器」Core 侧探活「在线」；三个站点均可由「访问真实站点 ↗」打开各自 `primaryEntrypoint.url`。
  2. 公开 HTML/脚本 0 处 `siteId`/`coreBaseUrl`；同源 `/_gateway/search`、`page-views`（204 落库）、`feedback` 全部生效；公开 HTML 强 ETag + 304。
  3. 激活/回滚/再激活/停用全部在不重启、不重建 Renderer 的情况下于 2～5 秒内生效；`publication_build_artifacts.sha256` 全程不变。
  4. 受限 401 通用、零内容泄露、`no-store, private` + `Vary: Cookie, Authorization`；本地用户名/邮箱+密码在 401 页同源登录并回到原路由（Cookie `Path=/s/{slug}`）；撤 Project 角色后下一请求与会话搜索均为通用 403。
  5. 公开与受限来源均通过 `/_docfabric/follow|arrive/*` 完成跨站跳转（受限来源需来源站会话，ticket 单次消费）；浏览器 `history` 落在目标 `basePath + route`。
  6. slug 修改后旧路径永久 404 且不可再注册；自定义域名撤销后 `(host, basePath)` 仍锁定；`export` 与 `fixture` 显式模式可构建并提供真实页面；Admin/Reader 目标页面 axe 0 违规、1440/390 无横向溢出。
  7. 文档命令 `pnpm --dir apps/site-renderer dev` 以同一 `CORE_URL`+`SECRET`（无 `SITE_ID`）进入多站点模式并读取真实站点。
- **验收中修复的真实断点**（详见证据 §1.3）：跨站 `arrive` 上游 URL/浏览器 history 漏掉托管 `basePath`；401 登录页 `Referrer-Policy: no-referrer` 导致 Chromium form POST `Origin: null` 被 Astro `checkOrigin` 拒绝；`site_entrypoint` 未进入搜索投影分类导致 Worker dead-letter；0.72.0 冻结计数与 core:integration 套件白名单未同步；5 处 axe 可访问性与对比度问题；P3-T020 两个 Go 文件 gofmt 漂移。
- **未验证/边界**：默认端口（8080/5173/4321/5432/9000/7700）被用户既有服务占用，README 的默认端口 4 进程交互未字面执行（E2E 以隔离栈 + 同一环境变量验证，并实测 Renderer dev 命令）；HTTPS/自定义 DNS/`subdomain` 模式、OIDC 多组织、API/FAQ 门户内容不在本脚本范围；`?demo=fixture` 完整数据源仍缺失。以上均如实登记于证据，不用 fixture/mock 通过替代真实集成。
- **状态同步**：`registry.json` 的 `P3-T025` → Done / `self_review_passed`；`STATUS.md` 仅快照章节更新；本 Spec 与 [实施计划](../plans/site-runtime-delivery-plan.md) 标明收口事实。
