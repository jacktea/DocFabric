# P3-E16 批次收口交接 — MCP stdio 指引与 docfabric CLI 制品分发

Date: 2026-12-14
Branch: `codex/mcp-stdio-cli-distribution`（自 `main@266802b0` 切出；**已 push 至 origin，并以快进方式并入 `main`**）
Owner / Review: ZCode (DeepSeek V4.1 Flash) · `self_review_passed`（自审，非独立审查）

## 1. 收口事实

- `P3-T075`（MCP stdio 接入示例）、`P3-T076`（CLI 多平台构建/CI/Release/镜像内置）、`P3-T077`（部署内下载正式契约与管理端入口）三项均 **Done / `self_review_passed`**。
- 契约：OpenAPI `0.103.0` → **`0.104.0`（additive，295 操作，零迁移）**；新增 `GET /cli/downloads`（`listCliDownloads`）与 `GET /cli/downloads/{fileName}`（`downloadCliBuild`）。
- 服务端 MCP 传输未变（仍只有无状态 Streamable HTTP）；stdio 是 `docfabric mcp` 客户端桥接。
- 验证结论与命令见 `docs/issues/evidence/P3-T075.md`、`P3-T076.md`、`P3-T077.md`（含根级 10 项门禁台账 `P3-T077-gates.json`）。
- **已发布 `v1.0.8`**（用户 2026-12-14 授权）：`main@9fa6d296` 推送 → tag `v1.0.8` → Release 工作流 `success`（3 镜像 + 3 ACR 镜像 + 9 个附件）；tag commit 的 CI 首跑因既有延迟预算用例（`TestP8T014KeysetIntegration/wave1_latency_budgets…`）在慢 runner 上抖动失败，**重跑全绿**；`checks` job 首跑即通过。
- 发布后复核发现镜像内二进制与 Release 附件字节不同（checkout 含 `.git` 会嵌入 `vcs.revision`，Docker 上下文不含），已修复：`scripts/cli-dist.sh` 固定 `-buildvcs=false` 并实测带/不带 `.git` 构建字节一致；修复提交 `main@6bd9da1a`（CI/CLI CI 全绿）。`v1.0.8` 本身已发布，两边仅差该元数据（功能一致）。

## 2. 本批次代码与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `scripts/cli-dist.sh` | **平台矩阵唯一来源**：`linux`/`darwin`/`windows` × `amd64`/`arm64`，`CGO_ENABLED=0 -trimpath -s -w`，版本注入、`SHA256SUMS`、`VERSION` |
| `.github/workflows/cli-ci.yml` | 多平台构建 + `sha256sum -c` 自检 + `upload-artifact docfabric-cli-<sha>`（14 天） |
| `.github/workflows/release-images.yml` | 新增 `version`（去 `v`）与并行 `cli` job；`images` 传 `CLI_VERSION` build-arg；`release` 依赖 `[images, cli]` 并 `--clobber` 刷新附件 |
| `.gitea/workflows/cli-ci.yml` | 同矩阵镜像（`upload-artifact@v3`，注释说明按 runner 调整） |
| `deploy/docker/backend.Dockerfile` | 独立 `cli-dist` stage（`FROM --platform=$BUILDPLATFORM`，避免 arm64 变体在 QEMU 下编出不同字节）；server 复制到 `/opt/docfabric/cli` |
| `api/openapi.yaml` | `0.104.0`；`/cli/downloads`、`/cli/downloads/{fileName}`、`CliDownloadFileName/CliDownload/CliDownloadList`、`CLI` tag（18 个 tag 均有描述） |
| `backend/internal/core/cli_downloads.go` | `WithCliDist`、目录快照（正则白名单 + 排序 + sha256 缓存）、掩码 404（含编码斜杠畸形路径） |
| `backend/internal/core/projects_http.go` | 路由布尔、准入闸门条目、dispatch case、`Visit…Response` |
| `backend/internal/server/config.go` | `DOCFABRIC_CLI_DIST_DIR`（默认 `/opt/docfabric/cli`） |
| `apps/admin-web/src/services/mcpClientConfig.ts` | 共享 `McpClientTransport` 与 `mcpServers` 条目构造（HTTP / stdio），令牌占位固定 |
| `apps/admin-web/src/components/common/McpTransportSelector.tsx` | 两处 MCP 指引共用的传输选择器 |
| `apps/admin-web/src/services/cliDownloadService.ts` + `components/common/CliDownloadPanel.tsx` | 下载服务（Http/Fixture）与下载列表（section / inline 两种形态） |
| 测试 | `p3-t075-mcp-stdio.test.ts`、`p3-t077-cli-downloads.test.ts`、`backend/internal/core/cli_downloads_test.go`、`backend/internal/server/cli_downloads_integration_test.go` |

## 3. 非目标边界（不要顺手扩大）

- 不改变服务端 MCP 传输、不新增 MCP 工具、不引入真实令牌回填。
- 不改 `docfabric-publish.yml`（用户流水线模板仍从源码构建）。
- 不做代码签名 / 压缩 / 包管理器分发；CLI 制品不做匿名分发、不写审计事件。
- 不自动 push、打 tag、发布或部署。

## 4. 后续候选方向（均需用户明确授权）

1. **发布收口（已完成 v1.0.8）**：`main@9fa6d296` 已推送，tag `v1.0.8` 已发布；Release 9 个附件齐全、3 镜像与 ACR 镜像全绿。发布后复核发现并修复的构建一致性问题：`scripts/cli-dist.sh` 已加 `-buildvcs=false`（v1.0.8 的镜像与附件仅相差 `vcs.revision` 元数据，功能一致；下一版本起部署内 SHA-256 可与 `SHA256SUMS` 互验）。
2. 审查项：下一次打 tag 时复核镜像内 `/opt/docfabric/cli` 的 sha256 与 Release `SHA256SUMS` 完全一致。
3. 可选后续：`docfabric-publish.yml` 增加「从目标部署下载 CLI」安装方式（ADR-076 Follow-ups）。
4. 可选后续：把「docfabric CLI 下载」区块提供到所有成员可访问的页面（当前 UI 入口位于组织管理员可见的「API 令牌」页；接口本身对任意已认证主体开放）。
5. `P9-E01`（Yjs 实时协同）维持 `Deferred`，不自动开始。

## 5. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作。先按 docs/README.md 的分层阅读协议读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P3-E16 条目与 docs/issues/handoffs/P3-E16-closeout-next-session.md。

背景：P3-E16 已收口并发布 v1.0.8（main@6bd9da1a 与 origin/main 同步；tag v1.0.8 → 9fa6d296；Release 9 个附件齐全；发布后已修复 -buildvcs=false 的镜像/附件一致性）。

任务（按用户实际指派择一执行，未获明确授权时只报告状态）：
1) 若用户要出下一版本：按仓库既有发布流程推送 tag（如 v1.0.9）前先跑根级 10 项门禁；发布后核对镜像内 /opt/docfabric/cli 的 sha256 与 Release SHA256SUMS 是否一致（v1.0.8 因修复前构建而仅差 vcs 元数据）。
2) 若用户要验证部署内下载：用 v1.0.8+ 的 server 镜像（内置 /opt/docfabric/cli）启动实例，登录管理端「API 令牌 → docfabric CLI 下载」核对 6 平台列表、SHA-256、下载字节；同时验证 GET /api/v1/cli/downloads 与 /{fileName} 的 401/404/read_only 可下载；未内置目录的源码构建实例应显示 available:false + 源码构建兜底。
3) 若用户要可选后续项：把「docfabric CLI 下载」区块挪到所有成员可见页面，或给 docfabric-publish.yml 增加「从目标部署下载 CLI」的安装方式（ADR-076 Follow-ups）。

边界：不改 OpenAPI 0.104.0 的两个只读操作与零迁移约束；不自动 push/tag/发布/部署。
```
