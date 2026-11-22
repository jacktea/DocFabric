# P3-T030 · 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 本地只处理 **P3-T030：平台默认地址派生语义（slug 一对一、原地迁移与迁移收敛）**。用户已明确授权本项开工：`Planned → Ready → In Progress`，认领时登记 Owner、开始状态与基线。**`P3-T031`（Admin/联合验收）不在本会话范围**，完成后准备交接但不执行。

## 开工前核对

1. `git status` / `git log -1`：预期分支 `codex/site-runtime-delivery`。工作树应包含 **P3-E08 规划文档（未提交）**：ADR-053 增补、`docs/plans/site-slug-derived-address-plan.md`、`P3-T030.md`、`P3-T031.md`、registry/P3 phase README/DEPENDENCIES/STATUS 与两份 design spec 的被取代说明；还可能含 `docs/design/deployment-packaging-spec.md` 的既有 P3-T029 文案修改。**一律保留，不 reset、不覆盖、不清理**；实现提交与规划文档建议分开成组，是否提交由用户决定。
2. 契约基线：OpenAPI **0.74.0 / 189 操作**、迁移 **0054（54 迁移 / 130 表）**。若 HEAD 已前进，以实际 `pnpm validate-contracts` / `db:smoke` 结果为准并在 Execution Record 记录偏差。
3. 确认 registry 中 `P3-E08`/`P3-T030` 为 Planned，依赖 `P3-T025`、`P3-T027` 已 Done；无阻塞。
4. 核对 [P3-T030](../phase-3/P3-T030.md) 的 Scope/Non-goals/Acceptance；如与代码现状冲突，记录具体文件/冲突点/影响并暂停受影响部分，不自行改口径。

## 必读顺序

`AGENTS.md` → `docs/README.md` → `registry.json` 的 `P3-E08`/`P3-T030` 条目 → [P3-T030](../phase-3/P3-T030.md) → [Phase 3 README P3-E08](../phase-3/README.md#p3-e08) → [ADR-053 增补](../../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--站点-slug-与默认托管地址-11-派生p3-e08-规划)（决策 1～12）→ [实施计划](../../plans/site-slug-derived-address-plan.md) → [入口生命周期 Spec](../../design/site-entrypoint-lifecycle-spec.md)（仅租户地址部分继续有效）→ [统一站点运行时 Spec](../../design/site-runtime-and-entrypoints-spec.md)（派生地址章节，顶部有取代说明）。

## 实现范围（本会话）

1. **迁移 `0055_site_default_address_derivation.sql`**：
   - 放宽 `0045` `core_site_entrypoint_identity`：仍禁 `DELETE` 与 `id`/`site_id`/`created_at` 变更；仅 `OLD.kind = NEW.kind = 'managed_default'` 允许改 `host`/`base_path`。租户行完全不可变。
   - 新增部分唯一索引：每站至多一条 `managed_default`（`(site_id) WHERE kind='managed_default' AND state <> 'released'`）。
   - 安装 managed 守卫触发器：`INSERT` 必须 `active + verified`；`UPDATE` 不得迁出 `active` 或把 `verified` 置 false；`is_primary` 仍由既有索引约束。
   - 存量收敛（顺序：放宽 identity → 数据收敛 → 建唯一索引 → 装 managed 守卫）：
     - 目标运行时 = 主 managed 行的运行时 → 否则最近一条非 released managed 行；无 managed 行则不动。
     - 保留行 = 与 `derive(targetRuntime, sites.slug)` 完全一致的行 → 否则主 managed 行 → 否则最近非 released 行；原地校正地址。
     - 其余 managed 行按 `revoked → released` 归档（审计保留、地址释放）；被归档的主入口在站点无其他主入口时转给保留行；站点无可用运行时则保留 0 条。
     - 校正地址被租户入口或其他站点占用时，**迁移显式失败**并提示人工处理，不静默跳站、不部分迁移。
2. **OpenAPI `0.75.0`（190 操作）**：
   - 新增 `setSiteDefaultRuntime`：`PUT /sites/{siteId}/default-runtime`，body `{runtimeId}`，强 `If-Match`；创建或原地更新 managed 行。
   - `Site` 读模型新增只读 `defaultEntrypoint`（可 null）；`primaryEntrypoint` 保持「显式主入口」语义。
   - `PATCH /sites/{siteId}/slug` 改为地址跟随语义；`syncDefaultEntrypoint` 退役为「省略或必须为 true」，`false` → 422。
   - 新增问题码 `ENTRYPOINT_MANAGED_DERIVED`（409）：`revoke`/`restore`/`release`/`verify` 对 managed 行；已有 managed 行时的 `createSiteEntrypoint(kind=managed_default)`。
   - fixtures / TS/Go codegen / 事件清单同步；计数以实际命令登记。
3. **Core**：
   - `updateSiteSlug`：slug 未变 no-op；变化时同一事务更新 `sites.slug` + 保留行地址；全局 preflight（`(host, base_path)` 占用、`sites_org_slug_key`）；冲突 409（`ENTRYPOINT_CONFLICT` / `SITE_SLUG_EXISTS`）；成功后 `scheduleSiteInvalidation`。
   - `setSiteDefaultRuntime`：运行时必须本组织、`active`、`managed_multi_site`；无行则创建（无主入口时设主），有则原地更新 `runtime_id` 与地址并保持主入口；归档 409；授权同入口写；强 ETag。
   - `updateSiteRuntime`：`public_base_url`/`routing_mode` 变化时事务内级联重算该运行时下全部 managed 地址；任一冲突整体 409 回滚。
   - `createSiteEntrypoint`：managed 仅允许站点尚无 managed 行时创建；否则 409。
   - `revoke`/`restore`/`release`/`verify`：对 managed 返回 409；`set-primary` 保留。
   - **不改** `runtime_resolve.go`：解析继续只读 `site_entrypoints`（`active AND verified`），渲染器不需要重启。
   - 审计：managed 地址变化通过既有 `z_core_change` 记录，事件可还原 old/new 地址；不再产生 managed 的 revoke/insert 事件。
4. **断言与工具**：`scripts/db-constraints.mjs` 增加每站一条 managed 唯一索引、managed 守卫、identity 仅对 managed 放宽、租户行不可变断言；移除仅适用于 managed 的撤销/还原/释放断言（租户断言保留）；`db-smoke` 迁移计数 55。
5. **测试**：Go 定向集成（改名跟随、切运行时、运行时配置级联、同 host 同 slug 同/跨组织 409、不同 host 同名允许、归档 409/403、生命周期动作拒绝、slug no-op、强 ETag、审计）；契约 cases/protocol。

## 关键语义（不得漂移）

- 平台地址 = `f(runtime.routing_mode, runtime.public_base_url, sites.slug)`；每站**至多一条** managed 行，允许 0 条；始终 `active + verified`；**无撤销/还原/释放/验证**。
- `custom_domain` / `external` 的三态生命周期、验证底线、防接管与 identity 不可变**完全不变**。
- 唯一性：`sites.slug` 组织内唯一；`(host, base_path)` **地址空间全局唯一**；同 host 同 slug（含跨组织共享 renderer）409；不同 host 同名允许。
- 旧 slug 改名即释放，可立即被同组织其他站点复用；不做保留期/302。
- 平台地址始终服务；显式主入口被撤销后不自动改主，分享链接回退 `primaryEntrypoint ?? defaultEntrypoint`。
- `routing_mode` 属于 `SiteRuntime`（部署能力），**不下沉到站点**；`DOCFABRIC_RENDERER_ROUTING_MODE` 只是 Core 对 `is_bootstrap=true` 默认运行时的引导种子，管理端编辑后 `is_bootstrap=false`、env 不再覆盖；混合模式用多条 runtime 分别绑定。

## 明确不做

- 不做多 slug 别名、改名 302 宽限、站点物理硬删除、平台地址历史清理。
- 不改运行时停用与 resolver 的关系（resolver 仍不看 `runtime.state`）。
- 不改写任何历史 `Publication`、候选制品或已激活快照。
- 不做 Admin UI（归 `P3-T031`）；不借机重构无关模块；不改 `sites.slug` 唯一范围；不引入全局 slug 唯一。
- 不 push、不合并、不部署。

## 验证（定向执行，记录 cwd/命令/退出码）

- Go 固定 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`、`GOTOOLCHAIN=local`；`pnpm --dir backend test` 不存在，用 `go test`。
- 根命令：`pnpm lint`、`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:constraints`、`pnpm db:smoke`、`pnpm core:integration`。
- `cd backend && go build ./... && go vet ./... && go test -count=1 ./internal/core/ -run 'TestSiteEntrypoint|TestSiteRuntime|TestSite|TestRuntimeResolve'`。
- 迁移演练：本地隔离 PostgreSQL 上分别跑空库与 0054 存量升级；准备样本：多 managed 行、主入口在旧行、租户入口占用派生地址（应显式失败）、无运行时站点。
- 真实栈：改 slug → 旧地址 404 / 新地址 200（≤ TTL，渲染器不重启）；切运行时；改运行时 `public_base_url`/`routing_mode` 级联；跨组织同 host 409。
- 证据：`docs/issues/evidence/P3-T030.md`（与 `P3-T030-commands.json` 如惯例），未验证项如实登记。

## 常见陷阱

- 迁移触发器的执行顺序：数据收敛必须在安装 managed 守卫之前；`revoked → released` 需要先置 `revoked_at`，释放时清空。
- 部分唯一索引只忽略 `released`；`revoked` 仍占地址——不要用「先撤销再插入」实现改名。
- prettier 后必须重跑 `pnpm codegen`；不要全局数字替换（会毁 SHA/计数）；fixture 行数基线可能漂移，按实际输出更新。
- `set-primary` 是无体 POST，发 `{}` 会 400 `MALFORMED_REQUEST`。
- 跨组织共享 renderer host 时冲突提示要给出「换 slug 或换运行时」两个出口。
- 事件/审计断言不要依赖 managed 的 revoke/insert 事件（新模型不再产生）。

## 交付与状态同步

1. 认领时：registry 状态改 `In Progress`，登记 Owner 与实际 HEAD 基线；目标 Issue 的 Execution Record 同步。
2. 完成实现先标 `Review`；自审（注明「自审，非独立审查」）复核范围、差异、验证证据与依赖后标 `Done`。
3. 同步：`P3-T030.md` Execution Record → `registry.json`（status/baseline/candidate/review/evidence）→ [Phase 3 README](../phase-3/README.md) P3-E08 段一句话；`STATUS.md` 只改快照章节（本项不是批次收口，通常不需要）。evidence 不写 STATUS。
4. 收尾准备 `P3-T031` 交接（Admin 交互 + 全栈验收），但本会话不执行 T031。
