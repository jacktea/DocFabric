# P3-T050 Next Session Handoff（双端 MCP 契约与迁移收口）

- 待执行任务：**`P3-T050`**（Phase 3 / `P3-E12` 首项，当前状态：**`Ready`**，未认领；需在用户明确授权后启动执行）
- 当前分支与基线：`main` @ `b94c2c36`（本地领先 `origin/main` 7 个提交；含本轮 `P3-E12` 规划与立项文档本地变更，**尚未 commit / push**）

---

## 1. 背景与当前进度摘要

已完成 `v1.1` 批次 B（`P3-E12`：DocFabric 双端 MCP Server，读者侧 `/{mountPrefix}/_mcp` 与管理侧 `/mcp/v1`）的 4 项产品边界拍板与正式立项：
- [ADR-069](../../adr/ADR-069-dual-mcp-server.md) 已设为 `Accepted`；
- [功能规格](../../design/mcp-server-spec.md) 与 [实施计划](../../plans/mcp-server-plan.md) 已冻结；
- `P3-T050`～`P3-T055` 六项已全部按 `execution` 粒度登记入 [registry.json](../registry.json)，其中 `P3-T050` 为 **`Ready`**，`P3-T051`～`P3-T055` 为 `Planned`。

`P3-T050` 聚焦 **契约（OpenAPI `0.96.0 → 0.97.0`，维持 `272` 操作不变）、共享 MCP 协议固件（`api/fixtures/mcp-protocol.json`）、数据库前向迁移（`0004_mcp_and_token_scopes.sql`，维持 `142` 表与 `42` `z_core_change` 触发器不变）、Core `mcpEnabled` + `/_mcp` 重定向保留前缀，以及 `read_only` API 令牌的创建/列表与 Core `/api/v1/*` 全写入口 `403` 阻断**。完成后即可并行解锁 `P3-T051`（Go MCP 内核与 `/mcp/v1` 只读）、`P3-T053`（`site-renderer` 读者侧 `/_mcp`）与 `P3-T054`（Admin 轻量接入 UI）。

---

## 2. 核心设计、契约与代码锚点

- **设计依据**：
  - [ADR-069](../../adr/ADR-069-dual-mcp-server.md) §D1、§D2、§D3
  - [mcp-server-spec.md](../../design/mcp-server-spec.md) §1、§2.2、§5
  - [P3-T050 Issue 规格](../phase-3/P3-T050.md)
- **OpenAPI 与代码生成锚点**：
  - `api/openapi.yaml`、`api/PROTOCOL.md`、`api/README.md`、`api/fixtures/{cases,protocol}.json`
  - 新增目标：`api/fixtures/mcp-protocol.json`（及对应校验脚本/单测）
  - `scripts/{api-protocol,api-protocol.test,openapi-contract.test,api-codegen}.mjs`
  - 生成目标：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`tools/codegen/manifest.json`
- **数据库迁移锚点**：
  - 只读冻结基准：`backend/migrations/0001_core.sql`、`backend/migrations/0002_drawings.sql`、`backend/migrations/0003_site_seo_and_redirects.sql`（禁止修改一字节）
  - 新增目标：`backend/migrations/0004_mcp_and_token_scopes.sql`、`backend/migrations/manifest.json`、`backend/migrations/README.md`
  - 烟测脚本：`scripts/{db-migrate.test,db-smoke,db-constraints}.mjs`
- **Core 与只读令牌守卫锚点**：
  - `backend/internal/core/site_distribution.go`、`runtime_resolve.go`（读写 `mcpEnabled`）
  - `backend/internal/core/site_redirects.go`（`reservedRedirectPrefixes` 加入 `/_mcp`）
  - `backend/internal/core/api_tokens.go`、`auth_identity.go`、`projects.go`、`document_import.go`、`ai_*.go`（`accessScope` 读写与全局 `read_only` Bearer 写操作 `403 FORBIDDEN`）

---

## 3. 非目标与不可破坏边界

- **严禁编写 MCP 运行时业务**：不实现 `/mcp/v1` Go 处理器（归 `P3-T051`/`P3-T052`），不修改 `apps/site-renderer`（归 `P3-T053`）或 `apps/admin-web`（归 `P3-T054`）。
- **严禁改动历史迁移与历史门禁**：`0001_core.sql`、`0002_drawings.sql`、`0003_site_seo_and_redirects.sql` 与 42 个 `z_core_change` 触发器必须保持逐字节不变；`packages/publication-schema/*.json` 零变更；不重开历史 `P0-EXIT`～`P8-EXIT` 门禁。
- **严禁绕过全局只读防线**：`read_only` API Token 必须在鉴权后对所有 `/api/v1/*` 非安全写入口统一返回 `403 FORBIDDEN`（含文件上传/导入/AI 生成等独立 HTTP 分发器）。
- **禁止擅自 `git commit` / `git push` / 合并 `main`**：完成后先标记 `Review` 自审后标 `Done`，更新 `P3-T051` / `P3-T053` / `P3-T054` 交接提示词并等待用户调度。

---

## 4. 验证基线命令（cwd `/Users/xiaogang/github/jacktea/DocFabric`）

```sh
export PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"
export GOTOOLCHAIN=local
pnpm toolchain:check
pnpm validate-contracts
pnpm codegen:check
pnpm db:smoke
pnpm db:constraints
pnpm core:integration
pnpm lint
pnpm test
pnpm build
```

---

## 5. 下一会话可直接复制的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
- docs/issues/registry.json（定位 P3-T050 条目）
- docs/issues/phase-3/P3-T050.md
- docs/issues/handoffs/P3-T050-next-session.md
- docs/adr/ADR-069-dual-mcp-server.md
- docs/design/mcp-server-spec.md

目标：认领并完成 P3-T050（OpenAPI 0.97.0 保持 272 操作不变并向后兼容扩展 ApiTokenAccessScope / accessScope / mcpEnabled、共享 api/fixtures/mcp-protocol.json、双端 codegen、前向迁移 0004_mcp_and_token_scopes.sql 保持 142 表与 0001~0003 逐字节不变、Core mcpEnabled + /_mcp 重定向保留前缀 + 全局 read_only Bearer Token 写操作 403 阻断）。
约束：遵守 P3-T050 Non-goals（不实现 /mcp/v1 或 /_mcp 运行时、不改 site-renderer/admin-web、不动 Publication Schema、不动 0001~0003 历史迁移）；建议先从当前 main 切出 codex/p3-e12-dual-mcp 分支；Go 命令前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。完成后跑通全量验证，更新 Execution Record/evidence/registry 并生成 P3-T051、P3-T053 与 P3-T054 交接提示词（不要自动 push 或开启下一任务）。
```
