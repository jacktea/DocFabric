# ADR-076 — docfabric CLI 多平台制品分发与 MCP stdio 接入指引

Status: Accepted（2026-12-14 用户直报：增加 stdio 接入示例、CI/Release 生成 CLI、部署内提供各系统下载、CLI 发布到 Releases 页面；自审）。
Supersedes（仅否决项 7）: [ADR-070](ADR-070-go-cli-and-ci-integration.md) 否决「直接下载预编译二进制」的前提已不成立。
Extends: [ADR-054](ADR-054-console-embedding-and-deployment-packaging.md)（镜像打包范围）、[ADR-069](ADR-069-dual-mcp-server.md)（双端 MCP 接入面）。

## Context

1. `P3-E13`（[ADR-070](ADR-070-go-cli-and-ci-integration.md)）交付了单静态 `docfabric` CLI，但只做单平台构建冒烟（`cli-ci.yml` 编译后即丢弃），**从未产出可分发制品**；ADR-070 因此否决「直接下载预编译二进制」，模板改为从源码构建。
2. 仓库与镜像包均为 **private**：GitHub Release 附件只有协作者可下载。客户与内网部署环境既拿不到 GitHub Release，也不应被要求安装 Go 工具链自行编译。
3. 管理端「管理侧 MCP 接入指引」与站点「读者侧 MCP 接入配置」此前只给出 HTTP 直连模板；`docfabric mcp --endpoint` 的 stdio 桥接能力（P3-E13）没有出现在任何 UI 指引里，仅存在于 `docs/development/cli-and-ci.md`。
4. 服务端只有一种 MCP 传输（无状态 Streamable HTTP）；stdio 是**客户端侧**桥接适配器，不是第二套服务端实现（见 `P3-E12` 澄清）。

## Decision

1. **单一平台矩阵**：新增 `scripts/cli-dist.sh <out> [version]`，产出 `docfabric-<os>-<arch>[.exe]`（`linux`/`darwin`/`windows` × `amd64`/`arm64`）、`SHA256SUMS` 与 `VERSION`；`CGO_ENABLED=0`、`-trimpath`、`-s -w`、`-X main.version=<version>`。平台矩阵只在此定义，CI、Release 与服务镜像共用。
2. **CI 与 Release 产出制品**：
   - CLI CI：多平台构建 + `sha256sum -c` 自检 + `actions/upload-artifact`（14 天），Gitea 模板同步镜像。
   - Release：并行 `cli` job 以 tag（去 `v`）为版本构建同一矩阵，`release` job 依赖 `images` 与 `cli` 同时在 GitHub Release 附件中上传全部二进制与 `SHA256SUMS`；已存在的 Release 用 `gh release upload --clobber` 刷新附件（支持仅重跑 CLI 的补发）。不改变本文档既有的「不自动激活/发布站点内容」边界。
3. **部署内下载走正式契约（OpenAPI `0.104.0`，additive，零迁移）**：
   - `GET /api/v1/cli/downloads`（`listCliDownloads`）返回 `CliDownloadList{available, version, files[]}`（`os`/`arch`/`size`/`sha256`）。
   - `GET /api/v1/cli/downloads/{fileName}`（`downloadCliBuild`）返回 `application/octet-stream` 原始字节 + `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`；`fileName` 必须命中清单，否则掩码 `404`（目录布局不可探测）。
   - 鉴权：任意已认证主体（会话 Cookie 或 API 令牌，`read_only` 亦可）；二进制不含秘密，但对 private 产品不做匿名分发。
   - 缓存：文件名跨版本稳定，**不**声明 `immutable`；统一 `Cache-Control: no-store`（沿用 `CacheControl` 组件语义）。
4. **镜像内置**：`backend.Dockerfile` 的 Go 构建段用同一脚本把 6 个二进制写入 `/out/cli`，server 阶段复制到 `/opt/docfabric/cli`；`DOCFABRIC_CLI_DIST_DIR` 可覆盖。目录缺失（如本地从源码编译的 server）时清单返回 `available:false` 与空列表，下载返回掩码 `404`，绝不让部署启动失败。
5. **管理端 UI**：
   - 两处 MCP 指引新增「接入方式」选择：`HTTP 直连（推荐）` 与 `stdio 命令`；stdio 模板为 `{"command":"docfabric","args":["mcp","--endpoint","<端点>"]}`，令牌占位固定为 `<YOUR_API_TOKEN>`（HTTP 放 `headers`，stdio 放 `env.DOCFABRIC_TOKEN`），控制台绝不回填真实令牌。
   - API 令牌页新增「docfabric CLI 下载」区块：按操作系统/架构列出下载与 SHA-256，附安装与校验命令；stdio 区块内嵌同一列表。
6. **文档**：`docs/development/cli-and-ci.md` 增补安装/下载与 stdio 示例来源；`deploy/README.md` 记录 `DOCFABRIC_CLI_DIST_DIR` 与镜像体积变化。

## Consequences

- server 镜像增加约 42 MB（6 × 6.6–7.3 MB，未压缩），Release 附件增加 7 个文件。
- 同一脚本固定 `-trimpath -buildvcs=false`（并让 `cli-dist` stage 跑在 build platform），使带 `.git` 的 CI checkout 与不含 `.git` 的镜像构建产出相同字节；部署内显示的 SHA-256 可与 Release `SHA256SUMS` 互验（v1.0.8 是修复前发布的版本，仅相差 `vcs.revision` 元数据）。
- 新增 2 个只读操作，须保持 `core:integration` 零豁免覆盖与 `pnpm validate-contracts` / `pnpm codegen:check` 全绿。
- `cli-ci.yml` 每次路径命中时多约 3 分钟交叉编译；Release 的 `cli` job 与镜像构建并行，不延长关键路径。
- ADR-070 的 CLI CI 模板（从源码构建）语义不变；模板是否改为优先下载部署内制品另立后续项。

## Alternatives Considered

- **仅链接 GitHub Release**：仓库 private，客户与内网不可达；不满足「部署后的应用里支持下载」。
- **匿名静态托管（`/admin` 下挂载静态目录）**：绕过正式契约与鉴权，private 产品不应匿名分发；且无法复用现成的权限/掩码约定。
- **运行时由服务端代理 GitHub Releases**：内网部署通常无外网出网，且把可用性绑定到 GitHub。
- **在数据库/对象存储中托管 CLI 制品**：引入写路径、版本清理与权限模型，远超需求；镜像内置是部署即达的最简形态。

## Follow-ups

- 若未来 CLI 需要按部署版本自动升级提示，可在 `listCliDownloads` 增加 `latestRelease` 外链字段（需用户确认外部可达性）。
- 用户自己的流水线模板（`docfabric-publish.yml`）如需免源码安装，可改为从目标部署 `GET /api/v1/cli/downloads/{fileName}` 下载（需评估 Token 权限与缓存）。
