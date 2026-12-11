# Next Session Handoff — P3-T053（`site-renderer` 读者侧无状态 MCP Server：`/{mountPrefix}/_mcp`）

- 交接生成时间：2026-12-11
- 当前分支：`codex/p3-e12-dual-mcp`
- 前置完成任务：[`P3-T050`](../phase-3/P3-T050.md)、[`P3-T051`](../phase-3/P3-T051.md) 与 [`P3-T052`](../phase-3/P3-T052.md)（均已标记 `Done` / `self_review_passed`，证据见 [`P3-T050.md`](../evidence/P3-T050.md)、[`P3-T051.md`](../evidence/P3-T051.md)、[`P3-T052.md`](../evidence/P3-T052.md)）
- 当前候选任务：[`P3-T053`](../phase-3/P3-T053.md)（当前状态 `Ready`，可与 [`P3-T054`](../phase-3/P3-T054.md) 并行开发，完成后即解锁 [`P3-T055`](../phase-3/P3-T055.md)，等待用户授权启动）

## 1. 当前进度摘要

- `P3-T050` 已完成 OpenAPI `0.97.0`（`RuntimeSiteDistribution.mcpEnabled`）、Core `resolveRuntimeEntrypoint` 透传 `mcpEnabled`（缺行默认 `true`）、`site_redirects` 拦截 `/_mcp` 保留前缀，以及共享协议固件 `api/fixtures/mcp-protocol.json`。
- `P3-T051` 与 `P3-T052` 已完成管理侧 `/mcp/v1` 无状态 MCP 内核、全部 11 个只读工具与 6 个受控写工具（`coreOperations: 93`、`pnpm core:integration` 与全仓门禁全绿）。
- `apps/site-renderer` 在 `P3-T050`～`P3-T052` 中保持零改动，现已具备实施 `/{mountPrefix}/_mcp` 的完整契约与固件基础。

## 2. 关键代码与契约锚点

- **设计依据**：
  - [ADR-069](../../adr/ADR-069-dual-mcp-server.md) §D3、§D4
  - [mcp-server-spec.md](../../design/mcp-server-spec.md) §1、§2.1、§3
  - [P3-T053 Issue 规格](../phase-3/P3-T053.md)
- **共享协议固件**：
  - [`api/fixtures/mcp-protocol.json`](../../../api/fixtures/mcp-protocol.json)（单测须覆盖全部 `surface: "both" | "reader"` 用例与 `toolErrorEnvelopes`）
- **Renderer 锚点**：
  - [`apps/site-renderer/src/types.ts`](../../../apps/site-renderer/src/types.ts) & [`src/lib/multiSiteCache.ts`](../../../apps/site-renderer/src/lib/multiSiteCache.ts)（同步 `RuntimeSiteDistribution.mcpEnabled` 缺省 `true`）
  - [`apps/site-renderer/src/middleware.ts`](../../../apps/site-renderer/src/middleware.ts)（在 `multiSiteRequest` 与 `handlePrivateRequest` 中置于 `isStaticAsset` 与重定向下发之前精确匹配 `innerPath === "/_mcp"`）
  - [`apps/site-renderer/src/lib/private.ts`](../../../apps/site-renderer/src/lib/private.ts)（受限站点先调用 `fetchPrivatePublication` 实时鉴权，未认证返回 `401` JSON 问题 + `WWW-Authenticate: Bearer`，无权返回 `403`，通过后再判 `mcpEnabled === false` 返回 `404`）
  - [`apps/site-renderer/src/lib/aiDistribution.ts`](../../../apps/site-renderer/src/lib/aiDistribution.ts)、[`src/lib/seo.ts`](../../../apps/site-renderer/src/lib/seo.ts)、[`src/lib/sameOriginGateway.ts`](../../../apps/site-renderer/src/lib/sameOriginGateway.ts)（复用 Markdown 渲染、搜索代理与 `robots.txt` 默认追加 `Disallow: /_mcp`）

## 3. 非目标与重要约束

- **零新增 npm 依赖**，不实现任何写工具或有状态会话；`DOCFABRIC_RENDERER_MODE=export` 不生成动态 `/_mcp` 文件（保留静态 `robots.txt` 等导出行为）。
- **受限站点零泄露防线**：未登录 401 **绝不能返回 HTML 登录壳**（须返回标准 JSON 问题体 + `WWW-Authenticate: Bearer`），且未认证 401 与无权 403 严禁暴露 `mcpEnabled` 状态或站点名称；所有受限响应强制 `Cache-Control: no-store, private`、`Vary: Cookie, Authorization`、`X-Robots-Tag: noindex, nofollow`。
- **响应零内部 ID 泄露**：所有工具与 `serverInfo` 响应严禁包含 `siteId`、`projectId`、`organizationId`、草稿或批注数据。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
1. docs/issues/registry.json（确认 P3-T050 为 Done，P3-T053 为 Ready）
2. docs/issues/phase-3/P3-T053.md 与 docs/issues/handoffs/P3-T053-next-session.md
3. docs/adr/ADR-069-dual-mcp-server.md（§D3、§D4）与 docs/design/mcp-server-spec.md（§1、§2.1、§3）

目标：在当前分支 `codex/p3-e12-dual-mcp` 认领并完成 P3-T053（`site-renderer` 读者侧无状态 MCP Server `/{mountPrefix}/_mcp`）：
1. 同步 `apps/site-renderer/src/types.ts` 与 `src/lib/multiSiteCache.ts` 解析 `RuntimeSiteDistribution.mcpEnabled`（缺省 `true`）。
2. 新建零新 npm 依赖的 `apps/site-renderer/src/lib/readerMcp.ts`：实现无状态 Streamable HTTP（POST-only、405 + Allow: POST、415、128 KiB 413、202 通知、-32600 批量拒绝、-32700/-32601/-32602、2025-06-18/2025-03-26 协商）及 6 只读工具（`get_site_info`、`list_navigation`、`search_docs`、`get_page`、`list_faqs`、`get_api_operation`）与 2 类资源（`docfabric://site/llms.txt`、`docfabric://page/{route}`），严格绑定 Active Publication 且零内部 ID/草稿/批注泄露。
3. 在 `apps/site-renderer/src/middleware.ts`（`multiSiteRequest` 与 `handlePrivateRequest`，置于 `isStaticAsset` 与重定向之前）精确挂载 `innerPath === "/_mcp"`，严格执行受限站点「实时鉴权 401 JSON/403 先于 `mcpEnabled`」与 `no-store, private` + `Vary` + `X-Robots-Tag` 响应头；在 `src/lib/seo.ts` 公开可收录站点 `robots.txt` 默认追加 `Disallow: /_mcp`。
4. 编写 `apps/site-renderer/src/tests/reader-mcp.test.ts` 校验 `api/fixtures/mcp-protocol.json`、6 工具 + resources、受限 401/403 零泄露、零内部 ID 与 `robots.txt`。跑通 `pnpm --filter @docfabric/site-renderer lint/test/build` 与根级 `pnpm lint && pnpm test && pnpm build`，更新 Execution Record / evidence / registry 后本地提交本任务代码（不要 push）。
```
