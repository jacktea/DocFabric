# Next Session Handoff — P3-T055（`P3-E12` 真实隔离全栈联合验收、`0003→0004` 无损升级演练与批次收口）

- 交接生成时间：2026-12-11
- 当前分支：`codex/p3-e12-dual-mcp`
- 前置完成任务：[`P3-T050`](../phase-3/P3-T050.md)、[`P3-T051`](../phase-3/P3-T051.md)、[`P3-T052`](../phase-3/P3-T052.md)、[`P3-T053`](../phase-3/P3-T053.md) 与 [`P3-T054`](../phase-3/P3-T054.md)（均已标记 `Done` / `self_review_passed`，证据见 [`P3-T050.md`](../evidence/P3-T050.md)～[`P3-T054.md`](../evidence/P3-T054.md)）
- 当前候选任务：[`P3-T055`](../phase-3/P3-T055.md)（当前唯一 `Ready` 任务，等待用户授权启动）

## 1. 当前进度摘要

- `P3-T050`～`P3-T054` 已全部交付并本地提交于 `codex/p3-e12-dual-mcp` 分支：
  - OpenAPI `0.97.0`（272 操作不变）、迁移 `0004_mcp_and_token_scopes.sql`（142 表不变）、共享固件 `api/fixtures/mcp-protocol.json` 与全局 `read_only` Token REST 写操作 `403` 守卫；
  - Go 无状态 MCP 内核（`backend/internal/mcp`）与 `/mcp/v1` Bearer-only 挂载（11 只读 + 6 受控写工具、强 `etag`、`confirmLossyOverwrite` 富块覆写保护与 `core_change_audit` 事务审计）；
  - `site-renderer` 无状态读者侧 `/{mountPrefix}/_mcp`（6 只读工具 + 2 类资源、受限站实时鉴权 `401 JSON / 403` 先于 `mcpEnabled` 零泄露、`robots.txt` `Disallow: /_mcp`）；
  - `admin-web` 站点分发设置 `mcpEnabled` 开关与 `ReaderMcpConfigCard`、组织 API 令牌 `read_only`/`read_write` 权限级别与可折叠 `AdminMcpGuideSection`（已通过双视口明暗 `@axe-core/playwright` 预检）。
- 现具备执行 `P3-T055` 一次性真实隔离全栈两轮验收、`0003 → 0004` 逐字节无损升级演练及 `P3-E12` 批次收口的全部前提条件。

## 2. 关键代码与契约锚点

- **设计依据与验收剧本**：
  - [ADR-069](../../adr/ADR-069-dual-mcp-server.md)
  - [mcp-server-spec.md](../../design/mcp-server-spec.md)
  - [mcp-server-plan.md](../../plans/mcp-server-plan.md) §2（S1～S7 验收场景）
  - [P3-T055 Issue 规格](../phase-3/P3-T055.md)
- **参考前序全栈验收剧本**：
  - [`docs/issues/evidence/P3-T049-acceptance.mjs`](../evidence/P3-T049-acceptance.mjs)（`P3-E11` 隔离全栈脚本结构、端口/容器隔离、`round-1` / `round-2`、迁移无损对比与 report JSON 惯例）
- **管理端关键选择器（供 S6 Playwright 断言）**：
  - 站点分发区（`SiteSettingsDistributionSection.tsx`）：`#site-dist-mcp-enabled`、`[data-testid="reader-mcp-config-card"]`、`[data-testid="reader-mcp-endpoint-url"]`、`[data-testid="reader-mcp-config-json"]`、`[data-testid="reader-mcp-copy-config"]`、`[data-testid="reader-mcp-copy-status"]`
  - API 令牌页（`ApiTokensView.tsx`）：`#api-token-scope-read-write`、`#api-token-scope-read-only`、`[data-testid="admin-mcp-guide-toggle"]`、`[data-testid="admin-mcp-guide-panel"]`、`[data-testid="admin-mcp-endpoint-url"]`、`[data-testid="admin-mcp-config-json"]`、`[data-testid="admin-mcp-copy-config"]`、`[data-testid="admin-mcp-copy-status"]`

## 3. 非目标与重要约束

- **隔离环境要求**：必须使用一次性隔离端口与临时数据卷/目录，不得污染开发机持久化数据库或默认端口；验收完成后及时清理临时进程与容器（保留必要证据文件）。
- **两轮真实回归与缺口闭环**：`P3-T055-acceptance.mjs` 须连续跑通 `round-1`（`P3T055_FRESH=1`）与 `round-2`，`0` fail / `0` unverified / `0` pageerror / `@axe-core/playwright` `0` critical·serious；若发现真实缺陷，须就地修复并补充单测后再重跑两轮全绿。
- **不自动 `push` 或合并 `main`**：完成后仅在当前分支提交本任务交付物，等待用户明确授权后处理后续合并/发布；交接下一候选指向 `v1.1` 批次 C（Go CLI 与 CI/CD 集成）。
- **Go 工具链前置**：执行 Go/全仓命令前设置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T050～P3-T054 均为 Done，P3-T055 为 Ready）
2. docs/issues/phase-3/P3-T055.md 与 docs/issues/handoffs/P3-T055-next-session.md
3. docs/plans/mcp-server-plan.md（§2 S1～S7）与 docs/issues/evidence/P3-T049-acceptance.mjs（隔离全栈脚本惯例）

目标：在当前分支 `codex/p3-e12-dual-mcp` 认领并完成 P3-T055（P3-E12 真实隔离全栈联合验收、0003→0004 无损升级演练与批次收口）：
1. 在一次性真实隔离全栈（Docker PostgreSQL 17.2 + RustFS + Meilisearch v1.55 + 真实 Go Core 内嵌 `/admin/` + 真实 Go Worker + 无状态多站点 `site-renderer` + Playwright Chromium & `@axe-core/playwright`）编写并跑通 `docs/issues/evidence/P3-T055-acceptance.mjs`（覆盖 S1 空库 0001..0004 与存量 `0003→0004` 全部 142 张既有表逐表 `md5(row_to_json)` 无损升级、S2 公开读者 `/_mcp`、S3 受限 `/_mcp` 401/403 零泄露、S4 `/mcp/v1` 鉴权与全局 `read_only` 守卫、S5 受控写/富块保护/乐观锁/审计红线、S6 管理端双视口明暗 UI 与 `@axe-core/playwright` 无障碍），连续两轮 `round-1` + `round-2` 全绿并输出 `docs/issues/evidence/P3-T055-report.json`（若发现缺陷就地修复并补充回归后重跑两轮）。
2. 运行全仓根级门禁（`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`）：`pnpm toolchain:check && pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build`（确保退出码 0）。
3. 编写 `docs/issues/evidence/P3-T055.md`，生成批次收口交接 `docs/issues/handoffs/P3-E12-closeout-next-session.md`（指向 `v1.1` 批次 C Go CLI 与 CI/CD 集成，待用户调度），同步更新 `P3-T055.md` Execution Record、`registry.json`、`phase-3/README.md`、`STATUS.md`、`docs/design/mcp-server-spec.md`、`docs/plans/mcp-server-plan.md` 与 `docs/plans/ROADMAP.md`，最后在当前分支本地提交（不要 push 或自动合并 main）。
```
