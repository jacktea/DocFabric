# Next Session Handoff — `P3-T074`（`P3-E15` 两轮真实隔离全栈验收与批次收口）

- 交接生成时间：2026-12-12
- 当前分支：`codex/mcp-authoring-and-assets`（仅本地，未 push）
- 当前进度：`P3-T070`～`P3-T073` 已全部完成（Done / `self_review_passed`，最近证据 [P3-T073.md](../evidence/P3-T073.md)）；`P3-T074` 为 **`Ready`**

## 1. 当前进度摘要

- `P3-T071` 已完成 `backend/internal/transfer/markdown/parse.go` 对块级/行内 `<img ...>` 安全白名单提取、`docfabric://asset/{assetId}` 识别与空格/URL 编码相对路径兼容。
- `P3-T072` 已完成管理侧 `/mcp/v1` `initialize.instructions` 树规则指引、3 只读（`list_organizations`、`list_assets`、`get_asset`）+ 5 受控写（`create_project`、`create_space`、`create_space_folder`、`import_asset_from_url`、`upload_asset`）+ 2 写增强（`create_document_draft` `position`/`assetRefs`、`update_document_draft` `assetRefs`）与跨项目/墓碑 `assetId` 拒绝，并通过 `pnpm core:integration`（290/290 零豁免）。
- `P3-T073` 已完成 `docfabric` 单静态二进制扩展（`backend/go.mod` 零新增依赖、`CGO_ENABLED=0` 通过）：
  - `backend/cmd/docfabric/mcp_bridge.go` 支持 `--api-base-url`、管理侧读写会话条件注入 `upload_local_asset`（`read_only` 与 `/_mcp` 严禁注入及阻断）与本地拦截执行（常规文件校验、`.avif` 自动探测 `sips`/`avifdec`/`magick`/`ffmpeg` 转码 PNG、`8 MiB` 限制、经上游 `list_assets` SHA-256 查重与 Core REST 上传）；
  - `backend/cmd/docfabric/asset_upload.go` 与 `main.go` 实现 `docfabric asset upload` 子命令；`cmd/docfabric` 42 个顶层单测（63 条 PASS）与 `pnpm lint` 全绿。

## 2. 本任务目标与关键锚点

- 编写并执行一次性真实隔离全栈验收脚本 `docs/issues/evidence/P3-T074-acceptance.mjs`：
  1. **每轮独立隔离全栈**：PostgreSQL 17.2 + RustFS + Meilisearch v1.55 + Core（内嵌 `/admin/`）+ Worker + 多站点 `site-renderer` + `docfabric mcp` stdio 桥接；参考既有验收脚手架（`docs/issues/evidence/P3-T062-acceptance.mjs` 等）；
  2. **覆盖 [mcp-authoring-and-assets-spec.md](../../design/mcp-authoring-and-assets-spec.md) §5 S1～S5**：
     - **S1**：`initialize.instructions` 树引导存在且读者侧 `/_mcp` 无 `instructions`；`/mcp/v1` 红线禁词回归；`read_only` Token 在直连 `/mcp/v1` 与 `docfabric mcp` 下均隐藏 `upload_local_asset` 及全部 11 写工具且强调用拒写；
     - **S2/S3**：经 `docfabric mcp` 验证 `list_organizations` → `create_project` → `create_space` → `create_space_folder`（含 `document` 下禁建 `folder` 负向断言）→ `list_assets`/`get_asset` → `upload_local_asset`（含 SHA-256 去重与跨项目 `assetId` 拒写）；
     - **S5（MDE 4 本轻量典型书 + 1 张大图）**：对 `/Users/xiaogang/github/MDE` 下 `kamil`、`pattern-hatching`（`<img src="img/cover.webp" .../>` 与目录套文档 + 文档套文档）、`auto-test`（空格路径 `./imgs/hero (1).png` 与相对路径）、`rest/api-design-patterns`（含 `cover.avif` 本地转码 PNG）及单张大图 `code/imgs/fig-ch30-0.png`（`6.8 MB`）执行建模、传图与草稿写入；验证全部落 `WorkingCopy`（`document_revisions = 0`，无自动批准/上线），在 Playwright Chromium 管理端渲染草稿并人工发布测试站点验证图片与树结构正常；
  3. **连续两轮全绿**：输出 `round-1` 与 `round-2` 零 fail / 零 unverified 报告 `docs/issues/evidence/P3-T074-report.json` 与 `docs/issues/evidence/P3-T074.md`；
- 运行全仓根级 10 项门禁全部退出码 `0`：
  `pnpm toolchain:check`、`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`、`pnpm worker:smoke`、`pnpm lint`、`pnpm test`、`pnpm build`；
- 完成 `P3-E15` 批次收口状态同步：`P3-T074.md`、`registry.json`、`docs/issues/phase-3/README.md`、`docs/plans/mcp-authoring-and-assets-plan.md`、`docs/design/mcp-authoring-and-assets-spec.md`、`docs/plans/ROADMAP.md`、`STATUS.md`（仅快照章节）与 `P3-E15` 收口交接文件 `docs/issues/handoffs/P3-E15-closeout-next-session.md`。

## 3. 非目标与边界

- 不全量导入 `/Users/xiaogang/github/MDE`，严禁在产品代码中写入任何针对特定本地目录的扫描/猜书逻辑；
- 不修改 OpenAPI `0.98.0`（290 操作）或新增数据库迁移（维持 `0001`～`0005` / 146 表）；
- 不 push、不合并 `main`（仅在 `codex/mcp-authoring-and-assets` 本地提交）；
- Go 工具链前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/issues/phase-3/P3-T074.md、docs/issues/handoffs/P3-T074-next-session.md 与 docs/design/mcp-authoring-and-assets-spec.md §5。

执行 P3-T074：编写并运行一次性真实隔离全栈验收脚本 docs/issues/evidence/P3-T074-acceptance.mjs，完成 round-1 与 round-2 两轮独立隔离全栈验收（PostgreSQL + RustFS + Meilisearch + Core + Worker + site-renderer + docfabric mcp + Playwright Chromium，覆盖 Spec §5 S1～S5 及 /Users/xiaogang/github/MDE 中 kamil、pattern-hatching、auto-test、rest/api-design-patterns 与 code/imgs/fig-ch30-0.png 6.8 MB 样本，确认 document_revisions = 0 且管理端/站点预览渲染正常），跑通全仓 10 项根级门禁并全部退出码 0。产出 P3-T074-report.json、P3-T074.md 与 P3-E15 收口交接文档，同步 P3-T074 Execution Record、registry.json、phase-3/README.md、mcp-authoring-and-assets-plan/spec、ROADMAP.md 与 STATUS.md 快照，仅在 codex/mcp-authoring-and-assets 本地提交；不要 push 或合并 main。前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。
```
