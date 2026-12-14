# P3-E16 批次收口交接 — MCP stdio 指引与 docfabric CLI 制品分发

Date: 2026-12-14
Branch: `codex/mcp-stdio-cli-distribution`（自 `main@266802b0` 切出；本批次全部为**本地提交，未 push、未合入 `main`**）
Owner / Review: ZCode (DeepSeek V4.1 Flash) · `self_review_passed`（自审，非独立审查）

## 1. 收口事实

- `P3-T075`（MCP stdio 接入示例）、`P3-T076`（CLI 多平台构建/CI/Release/镜像内置）、`P3-T077`（部署内下载正式契约与管理端入口）三项均 **Done / `self_review_passed`**。
- 契约：OpenAPI `0.103.0` → **`0.104.0`（additive，295 操作，零迁移）**；新增 `GET /cli/downloads`（`listCliDownloads`）与 `GET /cli/downloads/{fileName}`（`downloadCliBuild`）。
- 服务端 MCP 传输未变（仍只有无状态 Streamable HTTP）；stdio 是 `docfabric mcp` 客户端桥接。
- 验证结论与命令见 `docs/issues/evidence/P3-T075.md`、`P3-T076.md`、`P3-T077.md`。
- 仓库状态：`main@266802b0` 是此前 ADR-075 批次（Step 0～5）合并后的本地 main，领先 `origin/main@397e584d` **6 个提交且未 push**；本批次与 main 的合并属发布动作，需用户授权。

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

任务：P3-E16 发布收口（仅限用户已明确授权时执行）。
1) 核对 git 状态：分支 codex/mcp-stdio-cli-distribution（本地提交齐备、未 push），main@266802b0 领先 origin/main 6 个提交。
2) 若用户已授权 push：推送 codex 分支，以快进方式合入本地 main，推 origin/main，打 annotated tag v1.0.8 并推送 tag。
3) 观察 GitHub Actions：Release 工作流的 images（3 镜像）/mirror-aliyun/cli/release 四个 job；确认 Release 附件含 docfabric-linux-amd64、docfabric-linux-arm64、docfabric-darwin-amd64、docfabric-darwin-arm64、docfabric-windows-amd64.exe、docfabric-windows-arm64.exe 与 SHA256SUMS。
4) 部署或本地起 v1.0.8 server 镜像，验证管理端「API 令牌 → docfabric CLI 下载」区块、GET /api/v1/cli/downloads 的 available/version/files 与二进制 sha256 一致性；未认证 401、未知文件名 404、read_only 令牌可下载。
5) 任何失败先记录证据到 docs/issues/evidence/ 再修；不要自动修改本批次已冻结的契约边界（OpenAPI 0.104.0 的 2 个只读操作、零迁移）。
6) 未获明确授权时不要 push、打 tag、发布或部署；只报告状态与待授权动作。
```
