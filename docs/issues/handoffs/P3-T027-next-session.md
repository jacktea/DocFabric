# P3-T027 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 本地只处理 **P3-T027「站点入口释放（彻底删除语义）：释放 (host, basePath) 占位并允许跨站点重新登记」**。当前 registry 状态为 `Planned / execution / 未认领`，收到用户单独执行授权后开工；不要自动启动任何其他任务或 `P3-E06` 联合收口。

## 开工前核对

- `git status` / `git log -1`：预期分支 `codex/site-runtime-delivery`；功能基线为 `P3-T026.candidate` `29ef9b5`（本提示词所在收口提交在其之后）。契约基线 OpenAPI **0.73.0 / 188 操作**、迁移 **0053（53 迁移 / 130 表）**。工作树中的既有修改一律保留，不 reset、不覆盖、不清理。
- 依赖证据：registry 中 `P3-T026` 为 `Done / self_review_passed`；读 [P3-T026 Execution Record](../phase-3/P3-T026.md) 与 [evidence](../evidence/P3-T026.md)，确认还原语义、`0053` 触发器替换、`restoreSiteEntrypoint` 与 `db-constraints` 新断言已交付。
- 领取：registry 置 `In Progress` 并登记 Owner 与基线；若发现规格缺口，先补 `P3-T027.md` 正文再开工，不自行扩大范围。

## 必读顺序

`AGENTS.md` → `docs/README.md` → `registry.json` 的 `P3-T027` 条目 → [P3-T027](../phase-3/P3-T027.md) → [Phase 3 README](../phase-3/README.md#p3-e06) → [入口生命周期 Spec](../../design/site-entrypoint-lifecycle-spec.md)（§2 状态机、§3.2 迁移草案、§4.2/§4.3 契约、§5 分配行为、§7.2 验收矩阵）→ [ADR-053](../../adr/ADR-053-unified-site-runtime-and-entrypoints.md)（含 2026-11-20 增补）→ [批次计划](../../plans/site-entrypoint-lifecycle-plan.md)。

代码输入：`backend/migrations/0045_cross_site_navigation.sql`（`core_site_entrypoint_identity` 与表级 `UNIQUE (host, base_path)`）、`backend/migrations/0052_site_runtimes_and_entrypoints.sql`、`backend/migrations/0053_site_entrypoint_restore.sql`（当前 `core_site_entrypoint_scope_guard` 与 `site_entrypoints_restore_reverify`）、`backend/internal/core/site_entrypoints.go`（`revokeSiteEntrypoint` / `restoreSiteEntrypoint` / `allocateSiteSlug` / `createSiteEntrypoint` 冲突处理）、`backend/internal/core/runtime_resolve.go`（解析只认 `active AND verified`）、`backend/internal/core/projects_http.go`、`backend/internal/core/projects.go`、`backend/internal/core/core.go`、`scripts/db-constraints.mjs`（P3-T026 已更新的还原断言段）、`scripts/db-smoke.mjs`（版本 53 边界与升级路径）、`scripts/site-runtime-e2e.mjs`（P3-T026 还原段与 `DOCFABRIC_E2E_EVIDENCE_DIR/BASELINE`）、`apps/admin-web/src/components/sites/SiteEntrypointsTab.tsx`、`apps/admin-web/src/services/siteService.ts`。

## 本项范围

1. **迁移 `0054_site_entrypoint_release.sql`**：
   - `site_entrypoints.state` CHECK 追加 `released`（约束名先以 `\d site_entrypoints` 确认），新增 `released_at timestamptz` 与 `(state='released') = (released_at IS NOT NULL)` CHECK；
   - 表级 `UNIQUE (host, base_path)` 降级为部分唯一索引 `WHERE state <> 'released'`（名字以实现时实测为准）；
   - 再次 `CREATE OR REPLACE` `core_site_entrypoint_scope_guard`：`released` 终态禁止任何迁移出该状态；仅允许 `revoked → released` 进入；保留 `0053` 的 `revoked → active` 非 managed 强制 `verified=false` 兜底、runtime 同组织校验与 `is_primary` 归一；保留 `/* Core trigger body */`；
   - `0045` identity 触发器不改（仍禁止 `DELETE` 与 `(id, site_id, host, base_path, created_at)` 变更）。
2. **OpenAPI `0.74.0`（additive，189 操作）**：`POST /sites/{siteId}/entrypoints/{entrypointId}/release`（`confirmed` + `confirmTarget`，后者必须精确等于 `host + basePath`）；`SiteEntrypoint` 新增 `releasedAt`、`state` 枚举追加 `released`；新增问题码 `ENTRYPOINT_NOT_REVOKED`（`active` 行不可直接释放）与 `ENTRYPOINT_RELEASED`（`released` 终态不可还原/撤销/再释放）；`cases.json` / `protocol.json` fixture；事件 operation 枚举追加 `site-entrypoint-release`；TS/Go codegen 与 `tools/codegen/manifest.json`。
3. **Core 实现**：
   - `POST /sites/{siteId}/entrypoints/{entrypointId}/release`：授权/归档冻结同 `revoke`；站点作用域 404；`confirmTarget` 不匹配 422（`/confirmTarget`）；`active` 行 409 `ENTRYPOINT_NOT_REVOKED`；`released` 行幂等 200；`revoked` 行释放为 `released`，清 `verified/verified_at/verification_token`、`is_primary=false`、`released_at`、新 `metadata_version` 与强 ETag；先采集失效目标再释放并 `scheduleSiteInvalidation(siteID, "site-entrypoint-release")`；登记 `site-entrypoint-release` mutation 操作（沿用 `z_core_change` 审计）；
   - `restoreSiteEntrypoint`：`released` 行返回 `409 ENTRYPOINT_RELEASED`（`P3-T026` 只处理 active/revoked；本项补齐终态分支）；
   - `allocateSiteSlug`：`/s/{slug}` 占位检查增加 `AND state <> 'released'`（`revoked` 仍占位）；
   - `listSiteEntrypoints` 保持返回全部状态（含 `released`），排序不变。
4. **Admin Web**：「已撤销历史」行补「彻底删除」danger 动作，弹层要求手输 `host + basePath` 精确匹配并明示「释放后其他站点可登记该地址；旧链接可能显示新内容」；新增只读折叠区「已释放（不可恢复）」（`host/basePath`、`releasedAt`、原 kind）；`ENTRYPOINT_NOT_REVOKED`/`ENTRYPOINT_RELEASED`/`ARCHIVED`/422 就地提示并刷新列表；释放成功后不再显示「还原」；焦点恢复、1440/390 与 axe 基线。
5. **测试与断言**：Go 定向集成（`active` 释放 409、`revoked` 释放 200、幂等、`confirmTarget` 422、`released` 终态迁移/还原拒绝、跨站点重新登记 201、释放后 slug 可复用、审计事件）；`db-constraints` 在 `P3-T026` 断言之上新增部分唯一索引、`released_at` CHECK 与终态触发器断言（不要把还原断言改回旧语义）；`db-smoke` 迁移数 54、表数仍 130；契约冻结计数与 Admin 组件/浏览器测试。
6. **文档与证据**：Issue Execution Record、`docs/issues/evidence/P3-T027.md` 与 `P3-T027-commands.json`（cwd/命令/退出码/未验证项）、registry 与 phase README 同步、`STATUS.md` 快照必要章节；完成后给出 `P3-E06` 联合收口的可复制提示词（真实栈：还原即时生效、自定义域名重新验证、释放后跨站点复用、审计链）。

## 明确不做

- 不做站点物理硬删除、多 slug 别名、验证周期复核、释放冷静期（ADR-053 增补已拍板不做）。
- 不清理/压缩历史 `released` 行；不物理 `DELETE`。
- 不改写任何历史 `Publication`、候选制品或历史 Gate 结论；不改变运行时解析条件（仍只认 `active AND verified`）。
- 不 push、不合并、不部署；不做无关模块重构。

## 验证（定向执行，不重复全仓跑批）

- `backend/`：`go test -count=1 ./internal/core/ -run 'TestSiteEntrypoint|TestSiteRuntime|TestSiteSlug...'`（实际可用 `-run` 组合）；`pnpm core:integration`（真实 HTTP，含全部操作/事件覆盖）。**注意：`pnpm --dir backend test` 因该目录无 `package.json` 不可执行，不得记为通过。**
- `pnpm validate-contracts`、`pnpm codegen:check`
- `pnpm db:constraints`、`pnpm db:smoke`（需要 Docker）
- `pnpm --dir apps/admin-web lint test build`
- 真实栈：`DOCFABRIC_E2E_EVIDENCE_DIR=P3-T027 DOCFABRIC_E2E_BASELINE=P3-T027 node scripts/site-runtime-e2e.mjs`（在既有 P3-T026 还原段之后追加释放/跨站点复用；不得覆盖 `screenshots/P3-T025` 或 `P3-T026` 历史证据）。Go 固定 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`、`GOTOOLCHAIN=local`。

记录实际 cwd、命令、退出码、结果与未验证项；工具或环境不可用如实记为未验证，不写「通过」。

## 收口

先标 `Review`，复核范围、差异与证据后标 `Done`；注明**自审**（非独立审查），不得声称独立审查。同步 registry 状态、Issue Execution Record、phase README 一句话、DEPENDENCIES、Spec/计划状态行与 `STATUS.md` 快照必要章节；交付记录只写 Issue 与 evidence，不追加 STATUS 过程流水账。`P3-T027` 完成后按计划做 `P3-E06` 联合验收，但不自动改写 `P3-EXIT`/`P7-EXIT`/`P8-EXIT` 历史结论。
