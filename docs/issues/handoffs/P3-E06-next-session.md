# P3-E06 联合收口 · 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 本地只处理 **P3-E06 联合收口验收**（`P3-T026` 还原 + `P3-T027` 释放）。`P3-T026`、`P3-T027` 均已 Done / `self_review_passed`；本项是批次级真实栈联合验收与证据收口，不新开实现范围，不自动改写 `P3-EXIT`／`P7-EXIT`／`P8-EXIT` 历史结论。

## 开工前核对

1. `git status` / `git log -1`：预期分支 `codex/site-runtime-delivery`；功能基线为 `P3-T027` 交付提交（若尚未提交则为当前工作树，需在证据中记录实际 HEAD 与 `git status`）。契约基线 OpenAPI `0.74.0` / 189 操作 / 598 cases / 1334 protocol cases / 迁移 `0054`（54 迁移 / 130 表）/ 42 source kinds / 67 core mutation operations。保留工作树既有修改，不 reset、不覆盖、不清理。
2. 依赖证据：读 [P3-T026](../phase-3/P3-T026.md) 与 [P3-T027](../phase-3/P3-T027.md) 的 Execution Record、[P3-T026 证据](../evidence/P3-T026.md)、[P3-T027 证据](../evidence/P3-T027.md)；确认还原/释放的验收矩阵与 409/422/跨站复用断言已交付。
3. 不重新认领已 Done 的 Issue；如需登记批次级验收结果，写入新的 `docs/issues/evidence/P3-E06.md` 与 `P3-E06-commands.json`，并在计划/Spec 状态行注明。

## 必读顺序

`AGENTS.md` → `docs/README.md` → `registry.json` 的 `P3-E06`／`P3-T026`／`P3-T027` 条目 → [Phase 3 README](../phase-3/README.md#p3-e06) → [入口生命周期 Spec](../../design/site-entrypoint-lifecycle-spec.md)（§2、§5、§7.1、§7.2、§9）→ [ADR-053 增补](../../adr/ADR-053-unified-site-runtime-and-entrypoints.md#addendum-2026-11-20--访问入口生命周期撤销还原与释放p3-e06-规划) → [批次计划](../../plans/site-entrypoint-lifecycle-plan.md)「批次门槛与安全边界」。

## 本项范围（联合验收，不改产品语义）

1. **真实栈联合场景**（隔离 PostgreSQL/RustFS/Meilisearch + Core/Worker/Admin/单一多站点 Renderer + Chromium）：
   - `managed_default` 撤销 → 同站点还原 → 解析立即恢复（不重启渲染器）；
   - `custom_domain` 撤销 → 还原为待验证 + 新 `dfv_` token → 验证前解析 404 → 验证后恢复；
   - `active` 行不可直接释放（409 `ENTRYPOINT_NOT_REVOKED`），`confirmTarget` 不匹配 422；
   - `revoked` 释放 → `released` 终态（`releasedAt`、未验证、非主入口、行保留）→ 另一站点重新登记同一 `(host, basePath)` 201 → 验证前后解析差异；
   - released 行 restore/revoke/verify/set-primary 均 409 `ENTRYPOINT_RELEASED`；`DELETE` 仍被拒绝；
   - 释放 `managed_default` 后 `/s/{slug}` 可被 `allocateSiteSlug` 重新分配，`revoked` 仍占位；
   - 审计链：`site-entrypoint-restore`、`site-entrypoint-release` 事件与 `z_core_change` 记录可核对，强 ETag 随 `metadata_version` 变化。
2. **Admin 实测**：撤销历史「还原」与「彻底删除」、手输 `host + basePath` 禁用/启用、已释放只读区、409/422/归档就地提示并刷新、取消/成功焦点恢复、1440/390 无横向溢出、axe 0。
3. **回归**：`pnpm core:integration`、契约 `validate-contracts`／`codegen:check`、`db:constraints`／`db:smoke`、Admin lint/test/build、根 `pnpm lint`；如发现真实缺陷，记录到 `P3-E06.md` 并在本批次范围内修复后重跑受影响的定向验证；不得借机重构无关模块或改写历史 Gate/Publication。
4. **证据**：`docs/issues/evidence/P3-E06.md`（矩阵、命令/cwd/退出码、未验证项、自审声明）与 `P3-E06-commands.json`；截图写入 `docs/issues/evidence/screenshots/P3-E06/`，不得覆盖 `P3-T025`／`P3-T026`／`P3-T027`。
5. **文档同步**：`docs/design/site-entrypoint-lifecycle-spec.md` §9「联合收口」状态、`docs/plans/site-entrypoint-lifecycle-plan.md` 批次状态、Phase 3 README 的 P3-E06 段落、`STATUS.md` 快照必要章节、`registry.json` 中 `P3-E06`（如登记 Gate 级状态）与 `updated_at`；不新增过程流水账到 STATUS。

## 明确不做

- 不改产品语义：解析仍只认 `active AND verified`；`released` 仍为终态；释放仍无冷静期；不做多 slug、站点物理硬删除、验证周期复核、历史 released 行清理。
- 不改写任何历史 `Publication`、候选制品或历史 Gate 结论；不 push、不合并、不部署。
- 不重复 `P3-T026`/`P3-T027` 已关闭的定向单测工作；联合验收以真实栈与端到端一致性为主。

## 验证（定向执行）

- Go 固定 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`、`GOTOOLCHAIN=local`；`pnpm --dir backend test` 不可用（无 `package.json`），用 `go test` 定向 + `pnpm core:integration`。
- `pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:constraints`、`pnpm db:smoke`（需 Docker）。
- `pnpm --dir apps/admin-web lint test build`。
- 真实栈：`DOCFABRIC_E2E_EVIDENCE_DIR=P3-E06 DOCFABRIC_E2E_BASELINE=P3-E06 node scripts/site-runtime-e2e.mjs`（在 T027 释放段之后追加跨站复用与审计链的联合断言，或新增独立联合脚本；不得覆盖历史证据目录）。
- 记录实际 cwd、命令、退出码、结果与未验证项；工具或环境不可用如实记为未验证，不写「通过」。

## 收口

联合验收通过后，在 `docs/issues/evidence/P3-E06.md` 与计划/Spec 状态行登记结论（自审，非独立审查），并同步 STATUS 快照；不新增 registry Issue 时不要虚构状态。若发现需要改产品规则或契约的缺口，暂停并报告具体文件、冲突点与影响，等用户决策，不自行发明规则。完成后报告结果、未验证项与下一条可执行任务，由后续调度继续。
