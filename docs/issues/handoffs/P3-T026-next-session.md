# P3-T026 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 本地只处理 **P3-T026「站点入口还原（撤销后同站点自助恢复）」**。当前 registry 状态为 `Planned / execution / 未认领`，收到用户单独执行授权后开工；不要自动启动 P3-T027。

## 开工前核对

- `git status` / `git log -1`：预期分支 `codex/site-runtime-delivery`，基线 `6e01b7f`；契约基线 OpenAPI `0.72.0` / 187 操作 / 迁移 `0052`（52 迁移 / 130 表）。工作树中的既有修改一律保留，不 reset、不覆盖、不清理。
- 依赖证据：registry 中 `P3-T024`、`P3-T025` 均为 `Done / self_review_passed`；读 `docs/issues/evidence/P3-T025.md` 与两个 Issue 的 Execution Record，确认入口/slug 六项操作与真实栈验收事实。
- 领取：registry 置 `Ready → In Progress`，登记 Owner 与实际基线；若发现规格缺口，先补 `P3-T026.md` 正文再开工，不自行扩大范围。

## 必读顺序

`AGENTS.md` → `docs/README.md` → `registry.json` 的 `P3-T026` 条目 → [P3-T026](../phase-3/P3-T026.md) → [Phase 3 README](../phase-3/README.md#p3-e06) → [入口生命周期 Spec](../../design/site-entrypoint-lifecycle-spec.md)（§2 状态机、§3.1 迁移草案、§4.1/§4.3 契约、§7.1 验收矩阵）→ [ADR-053](../../adr/ADR-053-unified-site-runtime-and-entrypoints.md)（含 2026-11-20 增补）→ [批次计划](../../plans/site-entrypoint-lifecycle-plan.md)。

代码输入：`backend/migrations/0052_site_runtimes_and_entrypoints.sql`（`core_site_entrypoint_scope_guard`、`z_core_change`）、`backend/internal/core/site_entrypoints.go`（`revokeSiteEntrypoint` / `verifySiteEntrypoint` / `createSiteEntrypoint`）、`backend/internal/core/runtime_resolve.go`（解析只认 `active AND verified`）、`backend/internal/core/projects_http.go`（问题映射与 op 名）、`backend/internal/core/core.go`（操作注册）、`scripts/db-constraints.mjs`（当前「撤销不可逆」断言，约 2227 行）、`apps/admin-web/src/components/sites/SiteManagementView.tsx`（域名与入口页签）。

## 本项范围

1. **迁移 `0053_site_entrypoint_restore.sql`**：替换 `core_site_entrypoint_scope_guard`，移除 `site_entrypoints_revocation_irreversible` 抛错；新增兜底约束：`revoked → active` 且 `kind <> 'managed_default'` 时 `verified` 必须为 false；保留 `/* Core trigger body */` 标记、runtime 同组织校验与 `is_primary` 约束。只替换函数，不改表结构。
2. **OpenAPI `0.73.0`（additive，188 操作）**：`POST /sites/{siteId}/entrypoints/{entrypointId}/restore`（空体 `{}`）；`cases.json` / `protocol.json` fixture；TS/Go codegen。
3. **Core 实现**：项目管理员/站点负责人授权（复用 `canManageSiteEntrypoints`）、归档项目/站点冻结、站点作用域（非本站点 `404`）；`active` 行幂等 `200`；`managed_default` 保持 `verified=true`；`custom_domain`/`external` 重置 `verified=false`、`verified_at=NULL`、签发新 `verification_token`；换新 `metadata_version` 与强 `ETag`；提交后 `scheduleSiteInvalidation(siteID, "site-entrypoint-restore")`；登记 `site-entrypoint-restore` mutation 操作（沿用 `z_core_change` 审计）。
4. **Admin Web**：「已撤销历史」行新增「还原」动作；`managed_default` 提示立即恢复，`custom_domain`/`external` 提示「已回到待验证，验证通过前不出流量」并引导到验证入口；409/归档冻结问题映射；弹层焦点恢复、1440/390 与 axe 基线。
5. **测试与断言**：Go 定向集成（还原成功、跨站点 404、幂等、归档 409、触发器拒绝未清 `verified` 的自定义域名还原、审计事件）；更新 `scripts/db-constraints.mjs` 断言为「同站点还原成功 + 非 managed 必须重置 verified + 跨站点改绑被 identity 触发器拒绝」；Admin 组件测试。
6. **文档与证据**：Issue Execution Record、`docs/issues/evidence/P3-T026.md`（cwd/命令/退出码/未验证项）、registry 与 phase README 同步、`docs/issues/handoffs/P3-T027-next-session.md`。

## 明确不做

- 不做 `P3-T027` 的 `state='released'`、`releasedAt`、`ENTRYPOINT_NOT_REVOKED` / `ENTRYPOINT_RELEASED`、部分唯一索引与 `allocateSiteSlug` 改动；本项**不得**修改 `SiteEntrypoint.state` 枚举。
- 不做站点物理硬删除、多 slug 别名、验证有效期/周期复核、释放冷静期。
- 不改写任何历史 `Publication`、候选制品或历史 Gate 结论；不 push、不合并、不部署；不做无关模块重构。

## 验证（定向执行，不重复全仓跑批）

- `pnpm --dir backend test`（restore 相关定向 `-run` 子测试）
- `pnpm validate-contracts`、`pnpm codegen:check`
- `pnpm db:constraints`（含更新后的还原断言；需要本地 PostgreSQL 环境）
- `pnpm --dir apps/admin-web lint test build`
- 真实栈（既有隔离栈即可）：撤销 → 还原 → 解析恢复 → 自定义域名重新验证前后差异 → 审计事件核对

记录实际 cwd、命令、退出码、结果与未验证项；工具或环境不可用如实记为未验证，不写「通过」。

## 收口

先标 `Review`，复核范围、差异与证据后标 `Done`；注明**自审**（非独立审查），不得声称独立审查。同步 registry 状态、Issue Execution Record、phase README 一句话与 STATUS 快照的必要章节；交付记录只写 Issue 与 evidence，不追加 STATUS 过程流水账。完成后给出 P3-T027 的完整可复制开工提示词，等用户另行授权后再启动。
