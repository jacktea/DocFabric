# P3-E12 实施计划：DocFabric 双端 MCP Server（读者侧 `/_mcp` 与管理侧 `/mcp/v1`）

- Date: 2026-12-11
- Epic: `P3-E12`（Phase 3 退出后扩展，不重开历史 `P3-EXIT`）
- ADR: [ADR-069](../adr/ADR-069-dual-mcp-server.md)
- Spec: [mcp-server-spec.md](../design/mcp-server-spec.md)
- Status: **Implemented — Done**（2026-12-11；`P3-T050`～`P3-T055` 全部交付，两轮真实隔离全栈验收与批次收口通过，证据 [P3-T055](../issues/evidence/P3-T055.md)）

---

## 1. 任务拆解与并行拓扑

```mermaid
flowchart LR
    T050["P3-T050<br/>契约 0.97.0 + 迁移 0004<br/>+ 只读令牌全局守卫"]
    T051["P3-T051<br/>Go MCP 内核 + /mcp/v1 只读集"]
    T052["P3-T052<br/>/mcp/v1 受控写集 + 富块保护"]
    T053["P3-T053<br/>site-renderer 读者侧 /_mcp"]
    T054["P3-T054<br/>Admin 接入指引 + 令牌级别 UI"]
    T055["P3-T055<br/>真实隔离全栈联合验收与收口"]

    T050 --> T051 --> T052 --> T055
    T050 --> T053 --> T055
    T050 --> T054 --> T055
```

1. **[P3-T050](../issues/phase-3/P3-T050.md)**（`Done` / `self_review_passed`）：OpenAPI `0.96.0 → 0.97.0`（272 操作不变，新增 `ApiTokenAccessScope`、`accessScope` 与 `mcpEnabled` 字段）、双端 codegen、共享 `api/fixtures/mcp-protocol.json`、前向迁移 `0004_mcp_and_token_scopes.sql`（142 表 / 42 `z_core_change` 触发器不变）、Core `mcpEnabled` 读写、`/_mcp` 重定向保留前缀，以及 `read_only` API Token 在 `/api/v1/*` 全部写入口的全局 `403` 阻断。
2. **[P3-T051](../issues/phase-3/P3-T051.md)**（`Done` / `self_review_passed`）：新建零外部依赖 `backend/internal/mcp/` 无状态 Streamable HTTP + JSON-RPC 2.0 内核并在 `docfabric-server` 挂载 `/mcp/v1`；强制 Bearer-only（拒收 `docfabric_session` Cookie 防 CSRF）；实现 11 个管理侧只读工具与实时组织/RBAC 隔离及 `mcp-protocol.json` 协议一致性测试。
3. **[P3-T052](../issues/phase-3/P3-T052.md)**（`Done` / `self_review_passed`）：在 `/mcp/v1` 实现 6 个受控写工具（`create_document_draft`、`update_document_draft`、`submit_document_for_review`、`add_document_annotation`、`upsert_faq_draft`、`submit_faq_for_review`）；实现 `read_only` 令牌工具隐藏与拒写、`transfer/markdown.Parse` 校验落 KDoc V1、强 `If-Match`、富块覆写拦截（`confirmLossyOverwrite: true`）及 `docfabric.operation = 'mcp.<tool>'` 事务级审计，并通过集成测试严守「无批准/激活/回滚/删除/权限管理」红线。
4. **[P3-T053](../issues/phase-3/P3-T053.md)**（`Done` / `self_review_passed`）：在 `apps/site-renderer` 新增无状态 `readerMcp.ts` 并于 `middleware.ts` 挂载 `/{mountPrefix}/_mcp`；`seo.ts` 公开 `robots.txt` 默认追加 `Disallow: /_mcp`；实现 6 个只读工具与 `resources/list` / `resources/read`；严格绑定 Active Publication 与受限站点鉴权优先防线（先鉴权 401/403 零泄露，再判 `mcpEnabled`）。
5. **[P3-T054](../issues/phase-3/P3-T054.md)**（`Done` / `self_review_passed`）：`apps/admin-web` 接入 `@docfabric/core-client` `0.97.0`；站点「设置 → SEO 与 AI 分发」新增 `mcpEnabled` 开关与读者 MCP 配置复制；组织「API 令牌」页新增 `read_only` / `read_write` 权限级别与「管理侧 MCP 接入指引」；同步 `?demo=fixture`、单测及 `P2-E30` UI 卫生守卫。
6. **[P3-T055](../issues/phase-3/P3-T055.md)**（`Done` / `self_review_passed`）：一次性隔离 PostgreSQL 17.2（空库 `0001..0004` + 存量 `0003 → 0004` 逐字节无损升级演练）+ RustFS + Meilisearch v1.55 + 真实 Go Core（内嵌 `/admin/`）+ Go Worker + 多站点 `site-renderer` + Playwright Chromium & `@axe-core/playwright` 连续两轮联合验收并收口 `P3-E12`。

---

## 2. 全栈联合验收场景清单（`P3-T055` 必测）

- **S1 数据库与迁移双路径演练**：空库 `0001..0004`（142 表 / 42 `z_core_change` 触发器 / `0004` 新增 `mcp_enabled` 与 `access_scope` 列及约束）与存量 `0003 → 0004` 全部 142 张既有表 `md5(row_to_json)` 多集逐字节一致（零存量漂移、存量站点默认 `mcp_enabled=true`、存量令牌默认 `access_scope='read_write'`、零伪造 outbox/审计、幂等重放）。
- **S2 读者侧公开 MCP 全链路（`/{mountPrefix}/_mcp`）**：
  - `GET`/`DELETE` 返回 `405` + `Allow: POST`；`notifications/initialized` 返回 `202`；`initialize` 协商 `2025-06-18`/`2025-03-26`；
  - 6 个工具 + `resources/list` + `resources/read` 真实调用命中 Active Publication（Document/FAQ/API/Navigation/Search），零草稿/批注/内部 ID 泄露；
  - 公开 `robots.txt` 包含 `Disallow: /_mcp`，创建 `/_mcp` 重定向规则被拒 `422`；关闭 `mcpEnabled` 后无需重启秒级返回 `404`，重新开启恢复 `200`。
- **S3 受限站点读者侧 MCP 零泄露防线**：
  - 未认证访问无论 `mcpEnabled=true|false` 均返回 `401` + `WWW-Authenticate: Bearer`（JSON 问题，非 HTML），零站点名称/状态泄露；
  - 跨组织/无项目权限成员 Token 返回 `403` 零泄露；
  - 有权成员 Bearer Token 正常调用并返回 `no-store, private` + `Vary: Cookie, Authorization` + `X-Robots-Tag: noindex, nofollow`；撤权后同一 Token 即时 `403`。
- **S4 管理侧 `/mcp/v1` 认证、隔离与 `read_only` 全局守卫**：
  - 仅带 `docfabric_session` Cookie 访问 `/mcp/v1` 返回 `401`（免疫 CSRF）；跨组织 Bearer 访问其他组织 Project/Space/Document 返回 `NOT_FOUND` 掩码；
  - `read_only` Bearer 令牌 `tools/list` 仅见 11 个只读工具，调用写工具返回 `TOKEN_SCOPE_READ_ONLY`，**且直调 `/api/v1/*` 写入口全部返回 `403 FORBIDDEN`**；
  - `read_write` 令牌 11 个只读工具在真实 RBAC 过滤下工作正常（`viewer` 对无权 Space 不可见）。
- **S5 管理侧受控写工具、富块保护、乐观锁与红线审计**：
  - `create_document_draft` → `get_document` → `update_document_draft`（强 `etag`、`412 PRECONDITION_FAILED` 重读重试）→ `add_document_annotation`（不改 `WorkingCopy` ETag）→ `submit_document_for_review` → 管理端 `KdocDiffView` 人工审阅可见新修订，且**绝不会自动批准或改动线上站点**；
  - 更新含 `drawingBlock` / `snippetRef` 的草稿时默认拦截 `LOSSY_OVERWRITE_REQUIRES_CONFIRMATION`，带 `confirmLossyOverwrite: true` 方可覆盖并返回 `warnings`；
  - 归档 Project 写工具返回 `ARCHIVED`；核查 `core_change_audit` 真实记录 `actor_id` 与 `operation = 'mcp.<tool>'`；校验 `/mcp/v1` 工具列表零批准/激活/回滚/删除/权限管理接口。
- **S6 管理端轻量 UI 与无障碍矩阵**：
  - 「设置 → SEO 与 AI 分发」`mcpEnabled` 开关 + 强 `If-Match` `412` 保留表单 + 公开/受限接入配置一键复制（真实剪贴板与 `aria-live`）；
  - 「API 令牌」新建 `read_only` / `read_write` 令牌、徽标展示与折叠「管理侧 MCP 接入指引」；
  - `1440×900` / `390×844` × 明暗双主题 `0` 横向溢出、`@axe-core/playwright` `0` critical/serious、`0` pageerror。
- **S7 全仓根级门禁**：`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`（272/272 操作零豁免）、`worker:smoke`、`lint`、`test`、`build` 全部退出码 `0`。

---

## 3. 收口记录（2026-12-11）

`P3-E12` 已于 2026-12-11 全部交付并收口。真实隔离全栈验收 `P3-T055` 连续两轮 `round-1` + `round-2` 全绿（每轮 `48` checks / `0` unverified / `0` pageerror；`@axe-core/playwright` `0` critical·serious），`0003 → 0004` 全部 `142` 张既有表零存量漂移，根级门禁（含 `core:integration` `272/272` 零豁免）全部退出码 `0`。证据：[P3-T055](../issues/evidence/P3-T055.md) · [报告](../issues/evidence/P3-T055-report.json) · 批次交接 [P3-E12-closeout-next-session.md](../issues/handoffs/P3-E12-closeout-next-session.md)。下一候选为 `v1.1` 批次 C（Go CLI 与 CI/CD 集成），待用户明确调度。
