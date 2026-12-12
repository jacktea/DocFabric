# P3-E15 批次收口交接 — 管理侧 MCP 建模/素材能力扩展与本地传图桥接

- 生成时间：2026-12-12
- 当前分支 / 基线：`codex/mcp-authoring-and-assets`，基于 `main`；`P3-T074` 完成验收与批次收口
- 批次状态：`P3-E15` 的 `P3-T070`～`P3-T074` 全部 **Done / `self_review_passed`（自审）**
- 推送边界：**仅本地 `codex/mcp-authoring-and-assets` 分支提交，未 push、未合并 `main`、未跑远端 CI**

## 1. 收口事实

- **契约与迁移**：严格维持 OpenAPI **0.98.0 / 290 操作**、迁移 **0001..0005 / 146 表**、`42` 个 `z_core_change`；仅在 `api/events/change.schema.json` 与 `packages/search-projection-schema/manifest.json` 增补 5 个 `mcp.<tool>` 审计操作枚举（98 → 103）。
- **Markdown 解析（`P3-T071`）**：`backend/internal/transfer/markdown/parse.go` 安全提取块级/行内 `<img src="..." alt="..."/>` 并剥离危险属性/脚本，支持 `docfabric://asset/{assetId}` 与空格/URL 编码本地路径等价匹配。
- **管理侧 `/mcp/v1`（`P3-T072`）**：`backend/internal/mcp` 支持 `initialize.instructions`（读者侧 `/_mcp` 不变）；`backend/internal/core/mcp_admin.go` 注册 3 只读（`list_organizations`、`list_assets`、`get_asset`）+ 5 受控写（`create_project`、`create_space`、`create_space_folder`、`import_asset_from_url`、`upload_asset`）+ 2 写增强（`create_document_draft` `position`/`assetRefs`、`update_document_draft` `assetRefs`），校验跨项目/墓碑 `assetId` 拒写、`document` 下禁建 `folder` 与 10 层树深上限，保持全部写工具红线禁词静态与运行时回归全绿。
- **CLI 与 stdio 桥接（`P3-T073`）**：`backend/cmd/docfabric` 保持 `backend/go.mod` 零新增依赖与 `CGO_ENABLED=0` 单静态二进制；`docfabric mcp` 仅在非 `/_mcp` 且上游含写工具时注入并本地拦截 `upload_local_asset`（常规文件校验、`.avif` 自动探测 `sips`/`avifdec`/`magick`/`ffmpeg` 转码 PNG、`8 MiB` 上限、SHA-256 `list_assets` 查重复用、Core REST 上传），并交付通用 `docfabric asset upload` 子命令。
- **两轮真实隔离全栈验收（`P3-T074`）**：`round-1` 与 `round-2` 各跑通 `31` checks（合计 `62` checks / `0` fail / `0` unverified / `0` pageerror），覆盖 S1～S5 与 `/Users/xiaogang/github/MDE` 4 本典型轻量书（`kamil`、`pattern-hatching`、`auto-test`、`rest/api-design-patterns` 共 96 篇）+ 单张 `6.8 MB` 大图（`code/imgs/fig-ch30-0.png` 7,153,050 bytes，共 97 篇草稿），确认 MCP 入库后 **`document_revisions = 0`、`publications = 0`**，并在 Playwright Chromium 验证管理端草稿渲染与人工发布后 `site-renderer` 树结构、`.avif` 转码图及 `6.8 MB` 大图显示正常。
- **全仓 10 项根级门禁**：`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`（`290/290` 零豁免、`4267` HTTP 响应）、`worker:smoke`、`lint`、`test`、`build` 全部退出码 `0`。
- **证据与脚本**：[P3-T074.md](../evidence/P3-T074.md) · [P3-T074-report.json](../evidence/P3-T074-report.json) · [P3-T074-gates.json](../evidence/P3-T074-gates.json) · [P3-T074-acceptance.mjs](../evidence/P3-T074-acceptance.mjs)。

## 2. 本批次代码与契约锚点

- 规格与 ADR：[ADR-072](../../adr/ADR-072-mcp-authoring-and-asset-ingestion.md) · [mcp-authoring-and-assets-spec.md](../../design/mcp-authoring-and-assets-spec.md) · [mcp-authoring-and-assets-plan.md](../../plans/mcp-authoring-and-assets-plan.md)
- 解析器：`backend/internal/transfer/markdown/parse.go`、`backend/internal/transfer/markdown/parse_test.go`
- MCP 内核与服务端：`backend/internal/mcp/{types,server,mcp_test}.go`、`backend/internal/core/mcp_admin.go`、`backend/internal/core/mcp_admin_test.go`、`backend/internal/server/zzzzzzzzzzzzzzzzzzzzzzzz_mcp_authoring_assets_integration_test.go`
- CLI 与本地桥接：`backend/cmd/docfabric/{main,mcp_bridge,asset_upload}.go`、`backend/cmd/docfabric/{mcp_bridge,asset_upload}_test.go`
- 事件与检索分类：`api/events/change.schema.json`、`backend/internal/search/classification.go`、`packages/search-projection-schema/manifest.json`

## 3. 非目标边界

- 不 push、不合并 `main`、不跑远端 CI；合并与推送需由用户明确授权。
- 不自动开始下一阶段新任务；`P9-E01`（Yjs 实时协同）保持 `Deferred`。
- 产品与 CLI 代码严禁硬编码 `/Users/xiaogang/github/MDE` 或任何特定本地目录扫书逻辑。
- `/mcp/v1` 绝不开放批准、拒绝、激活、回滚、停用、清理、删除、权限、角色、成员、Token 或密钥写操作；`read_only` Token 与 `/_mcp` 绝不注入 `upload_local_asset`。

## 4. 后续候选方向

1. **合入/推送决策（需用户明确授权）**：本地现有两个独立收口未合并分支——`codex/v1.1-batch-d`（`P3-E14` Outbound Webhooks）与 `codex/mcp-authoring-and-assets`（`P3-E15` 管理侧 MCP 建模/素材扩展），等待用户决定合并顺序与是否 push。
2. **`v1.2` 首个 Issue**：按 [ROADMAP.md](../../plans/ROADMAP.md) 的「阶段二：`v1.2` — 嵌入式分发与企业生产运维」选择首项（Context Help SDK / 企业运维控制面），须先完成范围拍板与 `registry.json` 登记再执行。
3. **`P9-E01`（Yjs 实时协同）**：维持 `Deferred`，除非用户显式重启，不自动启动。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P3-E15 的 P3-T070～P3-T074 均为 Done，P3-T074 handoff 指向本文件）
2. docs/issues/evidence/P3-T074.md、P3-T074-report.json、P3-T074-gates.json 与 docs/issues/handoffs/P3-E15-closeout-next-session.md
3. STATUS.md 与 docs/plans/ROADMAP.md 的「阶段二：v1.2」

当前事实：P3-E15 已在 codex/mcp-authoring-and-assets 本地分支完成收口：两轮真实隔离全栈验收（每轮 31 checks / 0 fail / 0 unverified / 0 pageerror，含 MDE 4 本轻量典型书 + 6.8 MB fig-ch30-0.png 共 97 篇草稿且 document_revisions=0）及全仓 10 项根级门禁（10/10 退出码 0）均已通过；未 push、未合并 main。

请先向用户确认下一步授权，不要自动开始实现或推送：
A. 若用户要求将 codex/mcp-authoring-and-assets（及/或 codex/v1.1-batch-d）合并回 main 或 push：按用户明确指定的分支与顺序操作，并确保合并后门禁复核通过。
B. 若用户选择启动 v1.2 新批次：按 ROADMAP 阶段二列出首项候选与依赖，完成范围拍板并登记 registry.json 后再单独认领执行。
C. 若用户要求继续在当前基线上补充功能或调整：先确认具体范围与是否新开 Issue，再动代码。
```
