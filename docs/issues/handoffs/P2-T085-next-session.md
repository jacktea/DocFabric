# P2-T085 下一会话交接与启动提示词

## 当前进度摘要

- **分支与基线**：`codex/retire-product-versions` @ `65a83d2f`（已完成 `P2-T080` ～ `P2-T084`，本地提交，未 push）。
- **前置任务状态**（`P2-T080` ～ `P2-T084` 均已 `Done` 并自审通过 `self_review_passed`）：
  - `P2-T080`：契约收口（OpenAPI `0.80.0` / `@docfabric/core-client` `186` ops、`packages/publication-schema` V3 & FAQ V3、`packages/search-projection-schema` & `api/events/change.schema.json` 清理、迁移 `0060_retire_product_versions.sql`）。
  - `P2-T081`（`f36e8bb4`）：Core 项目与内容模块退役产品版本。
  - `P2-T082`（`d73c89e6`）：Core + Worker 发布构建升级 Publication V3 / FAQ V3 与移除站点版本过滤层，保留 V1/V2/V3 只读回滚兼容。
  - `P2-T083`（`d447ce42`，[证据](../evidence/P2-T083.md)）：Search 投影与 Reader 索引适配 Publication V3 / FAQ V3，清理 `search_query_metrics.product_version_filter`。
  - `P2-T084`（`65a83d2f`，[证据](../evidence/P2-T084.md)）：`apps/admin-web` 彻底移除版本管理界面/路由/服务状态并与 `@docfabric/core-client` `0.80.0` 闭环（旧深链 `#/projects/{id}/versions` 与 `#/project/{key}/versions` 平滑回落 `overview`，`579/579` 单测全绿）；`apps/site-renderer` 适配 Publication V1/V2/V3 与 FAQ Payload V1/V3 并移除全部产品版本徽章，修复 `ReaderLayout.astro` 在离线/无分析配置下遗漏交互脚本问题（`119/119` 单测全绿）；全仓 `validate-contracts`、`codegen:check`、`lint`、`test`、`build` 及双视口 Chromium + axe-core 检查通过。

## 下一任务（P2-T085）范围与实施提醒

- **目标文档**：按 `AGENTS.md` 分层阅读协议加载 `docs/issues/registry.json`（`P2-T085`）→ `docs/issues/phase-2/P2-T085.md` → `docs/adr/ADR-057-retire-product-versions-and-publication-v3.md` → `docs/design/retire-product-versions-spec.md` → `docs/plans/retire-product-versions-plan.md`。
- **关键注意事项**：
  1. **内嵌控制台刷新**：`P2-T084` 仅更新了 `apps/admin-web/src/` 并执行了 `pnpm build`，未改动 `backend/internal/console/dist`（gitignored 内嵌包）。在执行真实栈 Core 内嵌 `/admin/` 验收前，请先执行 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" pnpm console:embed` 刷新注入 Go Core 二进制内的 `apps/admin-web` 最新构建产物。
  2. **Go 工具链**：仓库根及全套脚本要求 `Go 1.25.5`（调用 `pnpm validate-contracts` / `db:smoke` / `db:constraints` / `core:integration` / Go 测试与编译时请显式前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`）。
  3. **真实栈双路径实测与历史清理**：
     - 完成空库 `0001..0060` 校验（60 迁移 / 125 表 / 42 `z_core_change`）与 `0059 → 0060` 存量升级演练；
     - 在隔离 Compose 真实栈（PostgreSQL + RustFS + Meilisearch + Go Core + Go Worker + 内嵌 Admin-Web + 单一多站点 Site-Renderer + Chromium）跑通 `P2-T085` 端到端联合验收脚本（如 `scripts/p2-t085-retire-product-versions-e2e.mjs`），实测升级前历史 V1/V2 站点可读零版本徽章、重新构建产生 Publication V3 / FAQ V3 且原版本不匹配文档全量收录、`V3 → V1/V2 → V3` 历史回滚、管理端全量重建索引搜索、受限站点鉴权、`1440px` / `390px` 响应式与 axe-core 检查；
     - 顺便排查并清理 `scripts/` 下因版本退役受影响的既有 E2E 脚本（如有），确保无误用已移除接口的活跃脚本残留。
  4. **批次收口同步**：完成全部验收并生成 `docs/issues/evidence/P2-T085.md` 后，按 `P2-T085.md` Scope 同步收口 `docs/plans/retire-product-versions-plan.md`、`docs/design/retire-product-versions-spec.md`、`docs/issues/phase-2/README.md`、`docs/issues/DEPENDENCIES.md`、`docs/issues/registry.json` 与 `STATUS.md` 快照章节；本地提交，**不自动 push**。

---

## 下一会话启动提示词（可直接复制使用）

```markdown
执行 **P2-T085**（退役产品版本全链路真实栈联合验收与 `0059→0060` 升级演练，`P2-E19` / 依赖 `P2-T080`～`P2-T084` 均已 Done）。继续在当前分支 `codex/retire-product-versions`（当前 `P2-T084` 基线 `65a83d2f`）推进，**本地提交，不 push**。

按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P2-T085` 条目 → `docs/issues/phase-2/P2-T085.md` → `docs/adr/ADR-057-retire-product-versions-and-publication-v3.md` → `docs/design/retire-product-versions-spec.md` → `docs/plans/retire-product-versions-plan.md`。先在 `registry.json` 与 `P2-T085.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线 `codex/retire-product-versions@<HEAD>`）。

## 上游基线提醒

1. 前序 5 项均已完成并自审通过：`P2-T080`（契约 `0.80.0` + `0060`）、`P2-T081`（`f36e8bb4`，Core 退役版本）、`P2-T082`（`d73c89e6`，Core+Worker Publication V3 / FAQ V3 & V1/V2 回滚兼容）、`P2-T083`（`d447ce42`，Search 投影清理与 Reader V3 兼容）、`P2-T084`（`65a83d2f`，[证据](../evidence/P2-T084.md)，`apps/admin-web` & `apps/site-renderer` 清理与 V3 适配、`admin-web` 579 测 & `site-renderer` 119 测 & Playwright 1440/390 校验通过）。
2. 启动真实栈 Core 二进制前，先执行 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" pnpm console:embed` 刷新嵌入 `backend/internal/console/dist` 的 `admin-web` 最新构建产物；全仓 Go 命令均显式前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`。

## 推进要求

1. 编写并跑通自动化联合验收脚本（如 `scripts/p2-t085-retire-product-versions-e2e.mjs`），清理仍依赖已退役产品版本接口的既有 E2E 脚本；覆盖空库 `0001..0060` 校验、`0059 → 0060` 存量真实数据无损升级演练、历史 V1/V2 线上站升级后只读与零版本徽章、重新解析并发布 Publication V3 / FAQ V3、`V3 → V1/V2 → V3` 回滚回归、管理端/读者端与受限站检索、`1440px`/`390px` Chromium + axe-core 无障碍验收，并确保测试完成后无残留临时 Docker 容器。
2. 跑通仓库根全量校验：`pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm lint && pnpm test && pnpm build`（均显式前置 Go 1.25.5 PATH）与端到端脚本（全部退出码 0）。
3. 将实测工作目录、命令、退出码与观测结果写入 `docs/issues/evidence/P2-T085.md`；同步 `docs/plans/retire-product-versions-plan.md`、`docs/design/retire-product-versions-spec.md`、`docs/issues/phase-2/P2-T085.md`、`docs/issues/phase-2/README.md`、`docs/issues/DEPENDENCIES.md`、`docs/issues/registry.json`（先 `Review`，自审后 `Done`）与 `STATUS.md` 快照章节，完成本地提交（不 push）。
```
