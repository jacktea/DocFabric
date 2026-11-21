# 站点访问入口生命周期 Spec — 撤销、还原与释放

2026-11-20 · 设计方向已获人工确认（三条决定：释放语义按 `released` 保留审计行、不设冷静期、保留还原）；关联 [ADR-053 增补](../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--访问入口生命周期撤销还原与释放p3-e06-规划) 与 [批次计划](../plans/site-entrypoint-lifecycle-plan.md)。

本 Spec 为 **规划文档**：正式 OpenAPI、迁移与实现由 `P3-E06`（`P3-T026` 还原、`P3-T027` 释放）逐项授权后交付。两项已于 2026-11-20 交付（Done / `self_review_passed`，自审），仓库事实更新为 OpenAPI `0.74.0` / 189 操作 / 迁移 `0054`；`P3-E06` 联合收口已于 2026-11-20 完成（真实栈联合验收，Done / `self_review_passed`，自审；证据 [P3-E06](../issues/evidence/P3-E06.md)）。

> **2026-11-20 后续方向（`P3-E08` 已交付：`P3-T030`/`P3-T031` Done / `self_review_passed`）**：本文中 `managed_default` 的撤销/还原/释放语义已被 [ADR-053 增补](../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--站点-slug-与默认托管地址-11-派生p3-e08-规划) 取代——平台派生地址改为 slug 一对一原地派生，没有撤销/还原/释放；`custom_domain`/`external` 的三态生命周期、验证底线与防接管约束继续按本文执行。交付证据 [P3-T030](../issues/evidence/P3-T030.md)、[P3-T031](../issues/evidence/P3-T031.md)，见[实施计划](../plans/site-slug-derived-address-plan.md)。

---

## 1. 产品模型（平台是登记簿，不是 DNS 权威）

`SiteEntrypoint` 只登记「某个 `(host, base_path)` 归属哪个 Site」。请求能否到达渲染器取决于部署侧 DNS 与 `site-renderer` 部署；Core 的 `GET /api/v1/internal/runtime/resolve` 只做 `(host, path)` 匹配，不解析域名、不校验可达性。

| 产品概念 | 系统表达 |
| --- | --- |
| 一个站点 | `sites` 行 |
| 一条关联地址 | `site_entrypoints` 行，键为 `(host, base_path)` |
| slug 关联 | `kind='managed_default'`，地址由 `SiteRuntime.routing_mode` 派生（`/s/{slug}` 或 `{slug}.{rendererHost}`） |
| 自定义域名 | `kind='custom_domain'` |
| 外部静态地址 | `kind='external'` |
| 主地址 | `is_primary`（每站点最多 1 条，且必须 `active AND verified`） |
| 撤销（注销） | `state='revoked'`：不参与解析，但保留占位 |
| 彻底删除 | `state='released'`：不参与解析，且释放 `(host, base_path)` |

**安全底线只有两条**：

1. 同一 `(host, base_path)` 同一时间最多一条 non-released 登记（唯一性）；
2. `custom_domain` / `external` 出流量前必须 `verified=true`（验证 = 该域名当前确实能访问到渲染器，是 DNS 控制权的代理证明，不是所有权证明）。

**明确的设计边界**（记录在案，后续不得当作缺陷修复）：

- `verified_at` 不做周期性复核：登记方不撤销则登记持续有效，即使域名已易主；
- 释放不设冷静期：地址被复用后旧链接可能显示新内容，属用户侧风险；
- 平台不校验 DNS、不探测域名归属。

## 2. 状态机与不变量

```
                  ┌────────────── revoke ──────────────┐
                  ▼                                    │
   active ───────────────────────────────► revoked ────┴──► released
   (含 verified=false 待验证)                  │                (终态)
        ▲                                     │
        └──────────── restore ────────────────┘
```

| 状态 | 参与解析 | 占位 | 可执行动作 |
| --- | --- | --- | --- |
| `active` + `verified=true` | 是 | 是 | set-primary、revoke；`custom_domain`/`external` 可再验证 |
| `active` + `verified=false` | 否 | 是 | verify、revoke |
| `revoked` | 否 | 是 | restore（同站点）、release |
| `released` | 否 | 否 | 无（终态；如需再用该地址只能新建行） |

**不变量**

- I1 `(host, base_path)` 在 `state <> 'released'` 范围内唯一；跨站点不可重复登记。
- I2 `released` 为终态：不得转回 `active`/`revoked`，不得 `DELETE`（`0045` identity 触发器继续生效）。
- I3 `revoked → active` 仅限同一 `site_id`；`kind<>'managed_default'` 的还原必须 `verified=false` 且 `verified_at IS NULL`，`verification_token` 重新签发。
- I4 还原不自动设为主入口；`is_primary` 仍要求 `active AND verified`，每站点至多 1 条。
- I5 释放只允许从 `revoked` 进入，且要求 `state='revoked'` 时无 `is_primary`（终态行 `is_primary=false`）。
- I6 入口状态变更不写任何历史 `Publication`、候选制品或 `sites.slug` 之外的站点字段。
- I7 归档项目/站点冻结 restore/release（沿用现有 `ARCHIVED` 判定）。
- I8 每次状态变更分配新 `metadata_version`（强 ETag 语义不变），并触发既有 `z_core_change` 审计捕获（`0052:403`）。

## 3. 数据模型与迁移草案

> 以下 SQL 为**草案**，实现时按最终约束名核对（内联 CHECK/UNIQUE 的自动命名需先 `\d site_entrypoints` 确认），并沿用仓库迁移的双路径（空库 + 存量升级）与 `/* Core trigger body */` 标记。

### 3.1 `0053_site_entrypoint_restore.sql`（P3-T026）

```sql
-- Restore: revoked -> active for the SAME Site only. Non-managed kinds must
-- go back unverified; runtime serving still requires state='active' AND verified.

CREATE OR REPLACE FUNCTION core_site_entrypoint_scope_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  runtime_org core_id;
  site_org core_id;
/* Core trigger body */ BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = 'revoked' AND NEW.state = 'active'
     AND NEW.kind <> 'managed_default' AND NEW.verified IS TRUE THEN
    RAISE EXCEPTION 'Restored entrypoint must be re-verified'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_restore_reverify';
  END IF;
  IF NEW.state <> 'active' THEN
    NEW.is_primary := false;
  END IF;

  IF NEW.runtime_id IS NOT NULL THEN
    SELECT organization_id INTO site_org FROM sites WHERE id = NEW.site_id;
    SELECT organization_id INTO runtime_org FROM site_runtimes WHERE id = NEW.runtime_id;
    IF site_org IS NULL OR runtime_org IS NULL OR runtime_org <> site_org THEN
      RAISE EXCEPTION 'Site entrypoint runtime must belong to the Site Organization'
        USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_runtime_org';
    END IF;
  END IF;
  RETURN NEW;
END $$;
```

要点：

- 删除 `site_entrypoints_revocation_irreversible` 抛错分支，但**不放开** `revoked → released` 之外的任意跳变（`0054` 再收紧终态与状态枚举）。
- `managed_default` 撤销时 `verified`/`verified_at` 未被清空，因此直接还原即可继续服务；`custom_domain`/`external` 由 API 层重置 `verified=false`、`verified_at=NULL`、签发新 `verification_token`。
- 既有 `CHECK (verified = (verified_at IS NOT NULL))` 与 `CHECK ((state='revoked') = (revoked_at IS NOT NULL))` 保持；还原时 API 清 `revoked_at`。

### 3.2 `0054_site_entrypoint_release.sql`（P3-T027，已交付）

```sql
ALTER TABLE site_entrypoints DROP CONSTRAINT site_entrypoints_state_check;  -- 名称以实现时 \d 为准
ALTER TABLE site_entrypoints ADD CONSTRAINT site_entrypoints_state_check
  CHECK (state IN ('active','revoked','released'));
ALTER TABLE site_entrypoints ADD COLUMN released_at timestamptz;
ALTER TABLE site_entrypoints ADD CONSTRAINT site_entrypoints_released_at
  CHECK ((state = 'released') = (released_at IS NOT NULL));

-- 表级 UNIQUE (host, base_path) -> 排除 released 的部分唯一索引
ALTER TABLE site_entrypoints DROP CONSTRAINT site_entrypoints_host_base_path_key;
CREATE UNIQUE INDEX site_entrypoints_host_base_path_unreleased
  ON site_entrypoints(host, base_path) WHERE state <> 'released';

CREATE OR REPLACE FUNCTION core_site_entrypoint_scope_guard() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = 'released' THEN
    RAISE EXCEPTION 'Released site entrypoint is terminal'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_release_terminal';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.state = 'revoked' AND NEW.state NOT IN ('active','released') THEN
    RAISE EXCEPTION 'Unsupported site entrypoint transition'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_state_transition';
  END IF;
  -- 还原需重新验证的判定同 0053；is_primary 约束与 runtime 组织校验保持
  ...
END $$;
```

释放时的字段处理（由 API 事务内完成，触发器兜底）：

- `state='released'`、`released_at=clock_timestamp()`、`is_primary=false`；
- `verified=false`、`verified_at=NULL`、`verification_token=NULL`（不留任何「已验证」声明，同时满足 `verified = (verified_at IS NOT NULL)`）；
- `metadata_version` 换新令牌。

**同步改动点**

- `allocateSiteSlug`（`backend/internal/core/site_entrypoints.go:73-105`）：`/s/{slug}` 占位检查增加 `AND state <> 'released'`，否则释放后仍无法复用 slug。
- `scripts/db-constraints.mjs`：现有断言 `revoked → active` 必须抛 `site_entrypoints_revocation_irreversible`（约 2227 行）改为新语义（同站点还原通过、跨站点不可、`released` 终态）；新增部分唯一索引与 `released_at` CHECK 断言。
- `scripts/db-smoke.mjs`：表清单不变（无新表），仅确认迁移顺序 0053/0054 双路径可跑。
- Core change 事件：`z_core_change` 已挂在 `site_entrypoints`（`0052:403`）；`site-entrypoint-restore`、`site-entrypoint-release` 需分别登记为新的 mutation 操作（每项 +1；基线计数以实现时的仓库事件清单为准，不在本规划中给具体数字）。

## 4. Core API 契约草案（OpenAPI additive）

`P3-T026` 交付 `0.73.0`（188 操作），`P3-T027` 交付 `0.74.0`（189 操作）；fixture `cases.json` / `protocol.json` 计数由实现时以 codegen 为准，不在规划中预设。

### 4.1 `restoreSiteEntrypoint`

`POST /sites/{siteId}/entrypoints/{entrypointId}/restore`（空请求体 `{}`）

- 授权：项目管理员或当前站点负责人（复用 `canManageSiteEntrypoints`）；归档项目/站点 `409 ARCHIVED`。
- 行为：`revoked → active`；同站点外的入口按 `404 NOT_FOUND` 处理（站点作用域先行）。
- 幂等：对已 `active` 的入口返回 `200` 与当前表示（与 `revoke` 对已撤销行返回 200 的风格一致），不产生额外事件。
- `custom_domain` / `external`：重置 `verified=false`、`verified_at=NULL`、新 `verification_token`（`dfv_...`）；`managed_default` 保持 `verified=true`。
- 响应：`200 SiteEntrypoint` + 强 `ETag`（新 `metadata_version`）。`P3-T026` 阶段不存在 `released` 行；`ENTRYPOINT_RELEASED` 分支随 `P3-T027` 的终态枚举一起生效。
- 副作用：`scheduleSiteInvalidation(siteID, "site-entrypoint-restore")`；审计事件。

### 4.2 `releaseSiteEntrypoint`

`POST /sites/{siteId}/entrypoints/{entrypointId}/release`

```json
{ "confirmed": true, "confirmTarget": "kb.example.com/kb" }
```

- `confirmTarget` 必须与服务端存储的 `host + base_path` **完全一致**（`basePath` 为空时即 host）；不一致 `422`（`/confirmTarget`）。
- 授权/归档冻结同 `revoke`；幂等：对已 `released` 行返回 `200` 当前表示。
- 仅允许从 `revoked` 进入；对 `active` 行返回 `409 ENTRYPOINT_NOT_REVOKED`（要求先撤销，避免误删在服务地址）。
- 响应：`200 SiteEntrypoint`（`state='released'`、`releasedAt`）+ 强 `ETag`。
- 副作用：先取失效目标再释放（沿用 `revoke` 顺序），`scheduleSiteInvalidation(siteID, "site-entrypoint-release")`；审计事件。

### 4.3 DTO 与错误码

- `SiteEntrypoint.state` 枚举 `active | revoked` 追加 `released`（additive；TS/Go fixture 同步）。
- `SiteEntrypoint.releasedAt: null | timestamptz`。
- `listSiteEntrypoints` 继续返回全部状态（含 `released`），顺序保持 `isPrimary DESC, priority DESC, createdAt ASC`。
- 新增问题码（`projects_http.go` 问题映射表）：

| code | HTTP | 语义 | 引入 |
| --- | --- | --- | --- |
| `ENTRYPOINT_NOT_REVOKED` | 409 | 只有已撤销入口可释放 | `P3-T027` |
| `ENTRYPOINT_RELEASED` | 409 | 已释放入口为终态，不可还原/撤销 | `P3-T027` |

`ENTRYPOINT_CONFLICT` 语义随部分唯一索引自然放宽：`released` 行不再触发 409。

## 5. 解析与分配行为

- 运行时解析查询不变：`state='active' AND verified=true`（`backend/internal/core/runtime_resolve.go:118-122`）。还原的自定义域名在重新验证前不出流量，也不参与跨站 handoff 目标选择。
- `managed_default` 释放后，原站点可重新 `createSiteEntrypoint`（按自身 `sites.slug` 派生）在同一路径登记新行；这不恢复历史行。
- 新站点或改名后的站点：`allocateSiteSlug` 忽略 `released` 占位，因此 `/s/{slug}` 可被复用；`revoked` 仍占位。
- 入口状态变更不改变 `sites.slug`，不触发 Publication 重建。

## 6. 管理端 UI（「域名与入口」页签）

- **已撤销历史**行新增两个动作：
  - 「还原」：二次确认弹层简述结果（`managed_default` → 立即恢复服务；`custom_domain`/`external` → 回到「待验证」并提示「验证通过前不出流量」，成功后行内提供「验证」入口）；
  - 「彻底删除」：danger 动作，弹层要求**手输** `host + basePath` 精确匹配，并明示「释放后其他站点可登记该地址；旧链接可能显示新内容」。
- 新增折叠区「已释放（不可恢复）」，只读展示 `host/basePath`、`releasedAt`、原 kind 与「该地址已释放，可被其他站点绑定」。
- 409/422/412 处理：`ENTRYPOINT_NOT_REVOKED`、`ENTRYPOINT_RELEASED` 就地提示并刷新列表；`ARCHIVED` 冻结只读；操作后重取 `listSiteEntrypoints` 以拿到新 `ETag`。
- 无障碍与响应式沿用仓库基线：键盘焦点恢复（`OverlayFocusRestorer`）、`aria` 语义、1440/390 无横向溢出、`@axe-core/playwright` 0 违规。

## 7. 验收矩阵

### 7.1 P3-T026（还原）

| 场景 | 期望 |
| --- | --- |
| 还原 `managed_default`（撤销后） | `200`、`state=active`、`verified=true`、解析立即恢复（≤ 缓存 TTL）、旧链接可用 |
| 还原 `custom_domain` | `200`、`state=active`、`verified=false`、新 `verification_token`；解析 404；verify 通过后才出流量 |
| 还原 `external` | 同 `custom_domain` |
| 还原为其他站点的入口 | `404 NOT_FOUND`（站点作用域） |
| 还原 `active` 行 | `200` 幂等、无状态变化、无新事件 |
| 还原 `released` 行 | `P3-T027` 引入终态后覆盖：`409 ENTRYPOINT_RELEASED` |
| 归档项目/站点 | `409 ARCHIVED` |
| 直连 SQL 跨站点改 `site_id` | 触发器拒绝（identity） |
| 还原后设主入口 | 需显式 `set-primary`；未验证的还原行被 `ENTRYPOINT_NOT_VERIFIED` 拒绝 |
| 审计 | `z_core_change` 记录操作者与状态迁移 |

### 7.2 P3-T027（释放）

| 场景 | 期望 |
| --- | --- |
| 释放 `revoked` 行（`confirmTarget` 精确） | `200`、`state=released`、`releasedAt` 非空、`is_primary=false` |
| `confirmTarget` 不匹配 | `422 /confirmTarget`，状态不变 |
| 释放 `active` 行 | `409 ENTRYPOINT_NOT_REVOKED` |
| 释放 `released` 行 | `200` 幂等 |
| 释放后其他站点 `create` 同一 `(host, base_path)` | `201`（自定义域名须验证后才出流量） |
| 释放后原站点重新登记同一地址 | `201`（新行；历史行保留在「已释放」） |
| 释放后 `revoked`/`released` 行再还原/再释放 | `409 ENTRYPOINT_RELEASED` |
| `allocateSiteSlug` 与已释放 `/s/{slug}` | 允许分配该 slug（`revoked` 仍拒绝） |
| `DELETE FROM site_entrypoints` | 触发器拒绝（保留审计） |
| `db:constraints` | 部分唯一索引、`released_at` CHECK、终态触发器断言全绿 |
| Admin | 「已释放」折叠区只读；释放弹层必须手输地址；409/422 就地提示；axe 0；1440/390 正常 |

## 8. 未纳入本批次

1. **多 slug 别名**：`sites.slug` 仍单值。若需要「一个站点多个 slug」，须把 slug 迁为入口行集合或新增别名表，另立 Issue（用户已确认本批不含）。
2. **站点物理硬删除**：本批只做入口释放；站点仅有 `archived`，硬删除涉及 Publications、Analytics、搜索索引与其他站点冻结的跨站引用，另行立项。
3. **验证有效期/周期复核、释放冷静期**：按 ADR-053 增补明确不做。
4. **历史 `released` 行的清理策略**：本批保留全部审计行，不设归档/压缩。

## 9. 落地顺序

1. `P3-T026`：迁移 0053 + OpenAPI 0.73.0 + Core restore + Admin 还原 + 测试/证据（已完成 2026-11-20，证据 [P3-T026](../issues/evidence/P3-T026.md)；README、Owners 以 registry 为准）。
2. `P3-T027`：迁移 0054 + OpenAPI 0.74.0 + Core release + `allocateSiteSlug` + `db-constraints` 断言更新 + Admin 释放/已释放区 + 证据（已完成 2026-11-20，证据 [P3-T027](../issues/evidence/P3-T027.md)）。
3. 两项完成后做一次真实栈联合验收（还原即时生效、自定义域名重新验证、释放后跨站点复用、审计链），并把结果登记为 evidence；不改写历史 Gate 结论。**当前状态：`P3-E06` 联合收口已完成（2026-11-20，Done / `self_review_passed`，自审；证据 [P3-E06](../issues/evidence/P3-E06.md)）。**
