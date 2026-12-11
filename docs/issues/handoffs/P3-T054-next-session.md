# Next Session Handoff — P3-T054（管理端读者 MCP 配置接入与 API 令牌权限级别 UI）

- 交接生成时间：2026-12-11
- 当前分支：`codex/p3-e12-dual-mcp`
- 前置完成任务：[`P3-T050`](../phase-3/P3-T050.md)、[`P3-T051`](../phase-3/P3-T051.md)、[`P3-T052`](../phase-3/P3-T052.md) 与 [`P3-T053`](../phase-3/P3-T053.md)（均已标记 `Done` / `self_review_passed`，证据见 [`P3-T050.md`](../evidence/P3-T050.md)～[`P3-T053.md`](../evidence/P3-T053.md)）
- 当前候选任务：[`P3-T054`](../phase-3/P3-T054.md)（当前唯一 `Ready` 任务，完成后即解锁 [`P3-T055`](../phase-3/P3-T055.md)，等待用户授权启动）

## 1. 当前进度摘要

- `P3-T050` 已完成 `@docfabric/core-client` `0.97.0` 代码生成（含 `ApiTokenAccessScope`、`OrganizationApiToken.accessScope`、`CreateOrganizationApiToken.accessScope` 及 `SiteDistributionSettings` / `ReplaceSiteDistributionSettings.mcpEnabled`），并已同步 `admin-web` 的 4 处最小类型兼容透传。
- 现可在 `apps/admin-web` 中完整落地 `P3-T054` 的读者 MCP 开关/复制卡片与 API 令牌 `accessScope`/接入指引 UI。

## 2. 关键代码与契约锚点

- **设计依据**：
  - [ADR-069](../../adr/ADR-069-dual-mcp-server.md) §D6
  - [mcp-server-spec.md](../../design/mcp-server-spec.md) §6
  - [P3-T054 Issue 规格](../phase-3/P3-T054.md)
- **契约与类型锚点**：
  - [`packages/core-client/src/schema.gen.ts`](../../../packages/core-client/src/schema.gen.ts)（`0.97.0`）
- **管理端锚点**：
  - [`apps/admin-web/src/services/siteDistributionService.ts`](../../../apps/admin-web/src/services/siteDistributionService.ts) & [`src/components/sites/SiteSettingsDistributionSection.tsx`](../../../apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx)（补充 `mcpEnabled` `Switch`、`dirty`/强 `If-Match`/`412` 保留与「读者侧 MCP 接入地址与客户端配置」只读复制卡片）
  - [`apps/admin-web/src/services/apiTokenService.ts`](../../../apps/admin-web/src/services/apiTokenService.ts) & [`src/components/identity/ApiTokensView.tsx`](../../../apps/admin-web/src/components/identity/ApiTokensView.tsx)（补充新建令牌 `accessScope` 单选/选择、列表 `StatusBadge` 权限级别列与可折叠「管理侧 MCP 接入指引」面板）
  - 既有测试参考：[`apps/admin-web/src/tests/p3-t048-seo-redirects-ui.test.ts`](../../../apps/admin-web/src/tests/p3-t048-seo-redirects-ui.test.ts)、[`apps/admin-web/src/tests/auth-session.test.ts`](../../../apps/admin-web/src/tests/auth-session.test.ts)

## 3. 非目标与重要约束

- **严格遵守 `P2-E30` UI 卫生守卫**：
  - 不新增任何站点或组织级顶级导航页签；
  - 零自定义 CSS 过渡类（`transition-all` 等），保持 AA 对比度与焦点恢复，`1440×900` & `390×844` 明暗双主题零横向溢出；
  - 剪贴板复制提示须带 `aria-live="polite"` 状态播报；
  - **绝不向 `localStorage` / `sessionStorage` 写入或向导回填任何明文 API Token**。
- **不修改后端 Go 代码、OpenAPI 或 `apps/site-renderer`**。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T050 为 Done，P3-T054 为 Ready）
2. docs/issues/phase-3/P3-T054.md 与 docs/issues/handoffs/P3-T054-next-session.md
3. docs/adr/ADR-069-dual-mcp-server.md（§D6）与 docs/design/mcp-server-spec.md（§6）

目标：在当前分支 `codex/p3-e12-dual-mcp` 认领并完成 P3-T054（管理端读者 MCP 配置接入与 API 令牌权限级别 UI）：
1. 在 `apps/admin-web/src/services/siteDistributionService.ts` 与 `src/components/sites/SiteSettingsDistributionSection.tsx` 完整接入 `mcpEnabled` 开关（「启用读者侧只读 MCP（`/_mcp`）」），纳入 `dirty` 追踪、强 `If-Match` 保存与 `412` 保留用户输入；新增只读「读者侧 MCP 接入地址与客户端配置」卡片（基于站点首选/托管入口拼装 `/_mcp`，公开站无鉴权 JSON / 受限站附 `Authorization: Bearer <YOUR_API_TOKEN>` 模板、无入口时提示先发布绑定、一键复制 + `aria-live="polite"`），同步 `FixtureSiteDistributionService`。
2. 在 `apps/admin-web/src/services/apiTokenService.ts` 与 `src/components/identity/ApiTokensView.tsx` 为新建令牌弹窗新增 `accessScope` 选择（`read_write` 读写〔默认〕/ `read_only` 只读），令牌列表新增「权限范围」`StatusBadge` 列，并在页面底部新增可折叠「管理侧 MCP 接入指引」面板（展示 `<origin>/mcp/v1`、Bearer-only 与草稿/提审红线及一键复制 JSON 配置，严禁持久化或回填明文令牌）。
3. 补齐 `apps/admin-web/src/tests/` 单元测试（覆盖 `mcpEnabled` 脏值/412/公开与受限复制配置、`accessScope` 创建/列表徽标/指引折叠与复制、只读/归档边界），确保不新增顶级页签并通过 `P2-E30` UI 卫生守卫。
4. 跑通 `pnpm --filter @docfabric/admin-web lint/test/build` 与根级 `pnpm lint && pnpm test && pnpm build`，更新 Execution Record / evidence / registry 后本地提交本任务代码（不要 push）。
```
