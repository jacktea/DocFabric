# 站点 slug 与默认托管地址 1:1 派生实施计划（P3-E08）

2026-11-20 · **已交付**（`P3-T030`、`P3-T031` 均 Done / `self_review_passed`，自审；证据 [P3-T030](../issues/evidence/P3-T030.md)、[P3-T031](../issues/evidence/P3-T031.md)；`P3-E08` 联合收口待用户另行授权）。依据 [ADR-053 增补](../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--站点-slug-与默认托管地址-11-派生p3-e08-规划)；关联 [入口生命周期 Spec](../design/site-entrypoint-lifecycle-spec.md)、[统一站点运行时 Spec](../design/site-runtime-and-entrypoints-spec.md)。本计划登记设计与交付边界，后续候选仍须另立 Issue 并逐项授权。

## 基线与归属

在 `codex/site-runtime-delivery` 上、`P3-E07`（`P3-T028`/`P3-T029`）完成后的仓库事实上增补 Epic **`P3-E08`（站点 slug 与默认托管地址 1:1 派生收敛）**，含 **`P3-T030`、`P3-T031`** 两项 `execution` 级本地任务。

- 开工基线：以 `P3-T030` 认领时的 HEAD 为准；预期契约 **OpenAPI 0.74.0 / 189 操作**、迁移 **0054（54 迁移 / 130 表）**、`codex/site-runtime-delivery` 本地未 push。
- 不新建 Phase，不重开 `P3-EXIT`/`P7-EXIT`/`P8-EXIT` 历史 Gate，不改变 V1 发布就绪口径。
- 不包含多 slug 别名、改名跳转宽限、站点物理硬删除、运行时停用语义变更（见「后续候选」）。

## 目标语义

| 概念 | 定义 | 生命周期 |
| --- | --- | --- |
| 平台地址（`managed_default`） | 每个 Site 至多一条；`(host, base_path)` 由 `(SiteRuntime.routing_mode, SiteRuntime.public_base_url, sites.slug)` 唯一派生 | 无验证、无撤销/还原/释放；随 slug/运行时原地迁移，始终 `active + verified` |
| 租户地址（`custom_domain`/`external`） | 组织自有域名或外部静态地址，任意多条 | 保留 `P3-E06` 三态：`active`（含待验证）→ `revoked` → `released`；验证、设主、还原、释放不变 |
| 主入口（`is_primary`） | 「对外首选/分享链接」的显式选择 | 可为任意 `active + verified` 入口；平台地址始终可服务，主入口不决定其是否服务 |
| 站点 slug（`sites.slug`） | 组织内唯一的可读命名，只影响平台地址派生 | 修改即迁移平台地址；旧 slug 立即释放 |

**唯一性分层**（用户已确认）：

1. `sites.slug` 保持 `UNIQUE(organization_id, slug)`——组织内唯一，不做全局唯一；
2. 地址空间全局唯一：`(host, base_path)` 在全系统非 `released` 范围内唯一，与组织、runtime 行无关；
3. 同 host 上同名 slug（含跨组织共享同一 renderer host）一律 409；建议 `-2` 或更换运行时；
4. 每次地址写入（建站、改 slug、切运行时、改运行时配置）先做全局 preflight，数据库唯一索引兜底。

**已拍板的四项行为**：

1. 旧 slug 改名后立即可被同组织其它站点复用（无保留期、无跳转宽限）；
2. 平台地址始终服务，不因主入口是自定义域名而停用；
3. 显式主入口被撤销/释放后不自动改主，分享链接回退平台地址；
4. `managed_default` 保留为只读入口资源形态，不拆出 `Site.defaultAddress`。

**配置分层（已确认）**：`routing_mode` 保留在 `SiteRuntime`——它是部署能力（`path` 需要共享 host + 路径前缀；`subdomain` 需要 `*.host` 通配 DNS 与通配证书），不做站点级配置。`DOCFABRIC_RENDERER_ROUTING_MODE` 只是 Core 启动时对 `is_bootstrap = true` 默认运行时的引导种子；管理端编辑运行时后 `is_bootstrap = false`，环境变量不再覆盖。同一组织需要混合模式时，创建多条运行时并分别绑定站点，而不是给站点加 mode 开关。

## 任务顺序与依赖

| 顺序 | Issue | 交付内容 | 前置依赖 |
| --- | --- | --- | --- |
| 1 | [P3-T030](../issues/phase-3/P3-T030.md) | 迁移 `0055`、OpenAPI `0.75.0`、Core 派生/迁移/冲突/级联语义、`db-constraints` 与 Go 集成测试 | `P3-T025`, `P3-T027` |
| 2 | [P3-T031](../issues/phase-3/P3-T031.md) | Admin「slug 即地址」交互、只读平台入口、租户生命周期保留、真实栈联合验收 | `P3-T030` |

`P3-T030` 必须先完成：`P3-T031` 的 Admin 服务、fixture 与 E2E 断言都依赖新契约（`defaultEntrypoint`、`setSiteDefaultRuntime`、`ENTRYPOINT_MANAGED_DERIVED`）与迁移后的数据形态。

## 迁移与契约节奏

| Issue | OpenAPI | 迁移 | 关键变更 |
| --- | --- | --- | --- |
| `P3-T030` | `0.75.0`（190 操作） | `0055_site_default_address_derivation.sql` | `setSiteDefaultRuntime`（新增）、`Site.defaultEntrypoint`（additive）、`updateSiteSlug` 地址跟随语义、`ENTRYPOINT_MANAGED_DERIVED`、managed 行原地更新与唯一索引 |
| `P3-T031` | 不变 | 不变 | Admin 交互与联合验收 |

fixture `cases.json` / `protocol.json`、TS/Go 生成代码与事件清单的计数由 `P3-T030` 实现时按 `pnpm validate-contracts` / `pnpm codegen:check` 实际结果登记，不在计划中预设。

### 迁移 `0055` 的确定行为

1. **身份触发器放宽（仅 managed）**：`core_site_entrypoint_identity` 继续禁止 `DELETE` 与 `id`/`site_id`/`created_at` 变更；当 `OLD.kind = NEW.kind = 'managed_default'` 时允许修改 `host` / `base_path`。`custom_domain`/`external` 维持完全不可变。
2. **每站至多一条 managed**：新增部分唯一索引 `(site_id) WHERE kind = 'managed_default' AND state <> 'released'`。
3. **状态守卫**：迁移安装 `managed_default` 守卫——`INSERT` 必须 `active + verified`；`UPDATE` 不得迁出 `active` 或把 `verified` 置 false。`is_primary` 仍由既有部分唯一索引约束。
4. **存量收敛（确定性规则）**：
   - 目标运行时 = 该站点主 managed 行的运行时；否则取最近一条非 released managed 行的运行时；无 managed 行则不动。
   - 保留行 = 与 `derive(targetRuntime, sites.slug)` 完全一致的行；否则主 managed 行；否则最近一条非 released managed 行。
   - 保留行按当前 slug 与目标运行时原地校正 `(host, base_path)`；若校正地址被租户入口或其他站点占用，迁移显式失败并提示人工处理（不静默跳站）。
   - 其余 managed 行按 `revoked → released` 归档（保留审计、释放地址）；若被归档的行是主入口且站点没有其他主入口，主入口转给保留行。
   - 站点在当前组织已无可用运行时则保留 0 条 managed 行（`sites.slug` 不变）。
5. **解析链路不变**：`runtime_resolve` 继续只读 `site_entrypoints`（`active AND verified`），不新增派生计算；渲染器无需改动。

### Core 写路径

- `updateSiteSlug`：slug 未变 no-op；变化时同一事务更新 `sites.slug` + 保留行地址；先 preflight（`(host, base_path)` 全局占用、`sites_org_slug_key`），冲突返回 409（`ENTRYPOINT_CONFLICT` / `SITE_SLUG_EXISTS`），并触发失效推送；`syncDefaultEntrypoint` 退役为「省略或必须为 true」。
- `setSiteDefaultRuntime`（新增）：`PUT /sites/{siteId}/default-runtime`，`{runtimeId}` + 强 `If-Match`；创建或原地更新 managed 行；运行时必须属于本组织、`active` 且 `managed_multi_site`；保持主入口标记；归档冻结 409；授权同入口写。
- `updateSiteRuntime`：`public_base_url`/`routing_mode` 变化时，事务内级联重算该运行时下全部 managed 地址并 preflight；任一冲突整体 409 回滚。
- `createSiteEntrypoint`：`kind=managed_default` 仅在站点尚无 managed 行（或历史数据未绑定时）允许；已有行返回 409 `ENTRYPOINT_MANAGED_DERIVED`，引导使用 `setSiteDefaultRuntime`。
- `revoke`/`restore`/`release`/`verify`：对 managed 行返回 409 `ENTRYPOINT_MANAGED_DERIVED`；`set-primary` 保留。
- `allocateSiteSlug`：保留既有的全局地址占用检查（managed 行仍是地址空间的物化事实），不因新语义放宽。

## 风险与边界

1. **存量数据收敛不可逆**：多余 managed 行会被归档为 `released`（地址释放）。迁移前须在本地快照/备份上演练；失败时整体回滚，不留半迁移状态。
2. **全局 host 冲突**：跨组织共享 renderer host 时，同 slug 会在建站/改 slug/绑定时返回 409；错误信息必须给出「换 slug 或换运行时」两个出口，不能只报唯一约束。
3. **主入口语义**：显式主入口被撤销后站点可能出现「无主入口」；读模型回退 `defaultEntrypoint` 只影响展示/分享，不改变 `is_primary` 存储值。
4. **审计变化**：平台地址不再产生 revoke/insert 事件；`z_core_change` 的 `site-slug-update` / `site-runtime-update` 必须能还原「old → new 地址」，验收时按事件核对。
5. **运行时停用**：resolver 不检查 `runtime.state` 是既有事实；本批不改，记录为独立风险，避免把「平台地址始终服务」误读为「运行时停用仍可服务」。
6. **不写历史**：任何变更不得改写历史 `Publication`、候选制品或已激活快照；入口行更新只影响路由。

## 验证口径

- `P3-T030`：定向 Go 集成（改名跟随、切运行时跟随、运行时配置级联、同 host 冲突、跨组织同 host、归档 403/409、生命周期动作拒绝、审计与强 ETag）、`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:constraints`、`pnpm db:smoke`、`pnpm core:integration`。
- `P3-T031`：`apps/admin-web` lint/test/build、真实栈 E2E（改名旧地址 404 / 新地址 200 且渲染器不重启、切运行时迁移、运行时配置级联与冲突拒绝、租户地址全生命周期回归、主入口回退平台地址、axe 0、1440/390 无横向溢出）。
- 两项完成后做一次真实栈联合验收；逐项经用户授权后 `Planned → Ready → In Progress`，完成后先标 `Review`，复核差异与证据后标 `Done`（自审须注明）；同步 registry、phase README、DEPENDENCIES 与 STATUS 快照；不自动 push/合并/部署。

## 后续候选（不纳入本批次）

- 多 slug 别名（`site_slug_aliases`）；
- 改名后的 302 过渡期 / 旧 slug 保留策略；
- 站点级 routing mode 覆盖（需先定义 runtime 允许模式集合、通配 DNS/证书前置条件与站点级 UI）；
- 运行时停用与平台地址解析的关系（resolver 是否应校验 runtime 状态）；
- 平台地址历史行（`released` managed）的归档/压缩策略。

均需另立 Issue 并经用户授权，不因本批次登记自动进入队列。
