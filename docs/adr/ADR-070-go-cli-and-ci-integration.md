# ADR-070 — DocFabric 单二进制 Go CLI 与 CI/CD 推送集成

- Status: **Accepted**（2026-12-11 用户完成范围拍板并立项 `P3-E13`）
- Date: 2026-12-11
- Scope: 新增单静态二进制 Go CLI `docfabric`（`backend/cmd/docfabric`，仅标准库）、`api push`、`doc sync`、`site build`、`docfabric mcp --endpoint ...` HTTP→stdio 桥接，以及 GitHub Actions / Gitea CI 集成模板；不修改 OpenAPI `0.97.0`、数据库迁移、Core 或 `site-renderer` 运行时。计划批次 `P3-E13`（`P3-T056`～`P3-T062`）。

---

## Context

`v1.1` 批次 A（`P3-E11`）交付了 SEO、301 重定向与 AI-Ready 分发，批次 B（`P3-E12`）交付了读者侧 `/{mountPrefix}/_mcp` 与管理侧 `/mcp/v1` 双端 MCP Server。至此 DocFabric 已具备完整的 REST 管理契约（OpenAPI `0.97.0` / 272 操作）、API Token（`read_only` / `read_write`）以及双端 MCP 能力，但仍缺少面向工程团队的两个接入面：

1. **CI/CD 缺少官方命令行入口**：团队希望在流水线中把仓库内的 `openapi.yaml` 推送到 API 定义修订、把 `docs/` Markdown 目录导入指定 Space 草稿、触发站点候选构建并等待结果，而不是在 YAML 中手写 `curl`、multipart 与轮询逻辑。手写脚本容易偏离正式契约、泄露 Token、吞掉错误码，也难以复用 `read_only` 最小权限。
2. **IDE / 桌面 Agent 只支持 HTTP MCP**：主流 MCP 客户端普遍要求本地 `stdio` 传输，而 DocFabric 的双端 MCP 是无状态 Streamable HTTP；缺少一个透明桥接器时，用户无法直接在 Cursor / Claude Desktop / VS Code 等客户端接入远端 DocFabric。

在 2026-12-11 的范围拍板中，用户明确确认：

1. **先合并批次 B 到本地 `main`，再从 `main` 新建批次 C 分支**；批次 C 完成后仅本地提交，不 push、不自动合并远端 `main`。
2. **批次归属**沿用 Phase 3 扩展批次，登记为 `P3-E13`。
3. **CLI 形态**为单静态二进制，源码放 `backend/cmd/docfabric`，仅使用 Go 标准库，随现有 Go module 构建。
4. **`doc sync` 语义**：Markdown / ZIP 导入指定 Space，默认仅落草稿；预览→提交两阶段；不做自动提审、批准或覆盖。
5. **CI/CD 交付范围**：同时提供 GitHub Actions 与 Gitea 模板。
6. **验收口径**与批次 A/B 一致：两轮真实隔离全栈验收 + 全仓根级门禁。

---

## Decision

### D1. 交付形态与不可破坏边界

1. **单静态二进制**：`docfabric` 由 `backend/cmd/docfabric` 包构建，`CGO_ENABLED=0` 可交叉编译；运行时不依赖 Node、Python、Git 或任何外部二进制。仅使用 Go 标准库，**不新增 `go.mod` 依赖**。
2. **零服务端契约变更**：CLI 只调用 OpenAPI `0.97.0` 已声明的 272 个 REST 操作与双端 MCP 端点；不新增、不修改 REST 操作、Schema、数据库迁移或 Core 行为。若实现中发现契约缺口，暂停该命令并记录，不自行扩展私有协议。
3. **不引入 Git/PR 领域概念**：CLI 不读取 Git 历史、不创建分支/PR、不做 diff/merge、不把仓库当作领域模型；`api push` / `doc sync` 是显式的 HTTP 上传命令，`site build` 只触发候选构建。CI 集成只是调用 CLI 的模板，不进入产品语义。
4. **人工审阅红线不变**：CLI 永不批准/驳回修订、永不激活/回滚/停用站点、永不删除/清空回收站、永不管理权限/令牌/密钥。`doc sync` 只创建草稿或导入任务；`site build` 只创建候选构建，成功仍为 pending activation。

### D2. 配置、凭证与错误模型

1. **配置来源与优先级**（高 → 低）：
   - 命令 flag（`--base-url`、`--token-file`、`--project` 等）；
   - 环境变量（`DOCFABRIC_BASE_URL`、`DOCFABRIC_TOKEN`、`DOCFABRIC_CONFIG`）；
   - 配置文件（默认 `$XDG_CONFIG_HOME/docfabric/config.json` 或 `~/.config/docfabric/config.json`）。
2. **Token 只从环境变量或文件读取**：支持 `DOCFABRIC_TOKEN` 与 `--token-file`（去除首尾空白）；配置文件只保存非敏感的默认 ID 与 `tokenFile` 路径。CLI 绝不在 stdout/stderr、日志、错误详情或 `--help` 中回显 Token；`--json` 输出必须过滤 `Authorization`。
3. **Base URL 归一化**：接受 `https://host`、`https://host/`、`https://host/api/v1` 与带路径前缀的部署；缺少 `/api/v1` 时自动追加，已有则原样使用；拒绝非 `http(s)`、带 query/fragment/userinfo 的地址。
4. **稳定退出码**：`0` 成功；`1` 远端/传输/运行时失败；`2` 用法或配置错误；`3` 远端校验拒绝（`422`）；`4` 认证/授权失败（`401`/`403`）；`5` 冲突或前置条件失败（`409`/`410`/`412`/`428`）；`6` 异步轮询超时。CI 可据此区分“配置错”与“内容被拒”。
5. **错误输出**：解析 `application/problem+json` 的 `code`、`title`、`detail`、`traceId` 与字段错误；`--json` 时输出结构化错误对象。不得把远端 5xx 或 HTML 错误页直接当成功。

### D3. `api push`（OpenAPI 修订同步）

1. **输入**：`--file`（默认 `openapi.yaml`）、`--project`、`--api-definition` 或 `--slug`、`--name`、`--create`、`--preflight-only`、`--idempotency-key`。
2. **身份解析**：优先使用显式 `--api-definition`；否则按 Project + slug 分页查找 `listApiDefinitions`。未找到时只有显式 `--create` 才调用 `createApiDefinition`，避免拼写错误静默创建重复身份。
3. **两阶段校验**：`--preflight-only` 调用 `preflightApiDefinitionRevision`，只读评估格式、版本、统计、诊断、`canImport` 与 `nextRevision`；正式提交前也先 preflight，`canImport=false` 时不发送写请求。
4. **不可变修订**：正式提交调用 `importApiDefinitionRevision`，携带 `Idempotency-Key` 与完整 UTF-8 文档；输出 `revision`、`apiVersion`、`openapiVersion`、`sha256`、`validation` 统计。**不触碰任何 Publication、激活或审批状态**。
5. **文件边界**：1 字节～8 MiB；必须是有效 UTF-8；读取失败、超限或空文件在本地直接失败（退出码 `2`），不发送请求。

### D4. `doc sync`（Markdown / ZIP → Space 草稿）

1. **输入形态**：
   - 单个 `.md` 文件：按 `previewSpaceImport` 的 `mode=single` 预览，再由 `commitSpaceImport` 的 `source=single_file` 创建一篇草稿 Document；
   - `.zip` 文件或目录：目录由 CLI 在本地确定性打包为 Markdown ZIP（仅 `.md` 与图片，跳过点文件、`.git`、`node_modules`、符号链接），再走 `mode=archive` 预览与 `source=archive_preview` 提交；
   - 其他扩展名在本地拒绝（退出码 `2`）。
2. **两阶段、默认草稿**：默认执行“预览 → 提交”；`--dry-run` 只预览。单文件提交返回 `ImportedDocument`（`workingCopyVersion` 即草稿 ETag）；归档提交返回 `TransferJob`，CLI 轮询 `getTransferJob` 至终态。任何路径都不创建 Revision、不提审、不批准、不发布。
3. **增量而非镜像**：`doc sync` 只新增文档/目录树，不覆盖、不删除、不重命名既有内容；“同步”不表示 Git 式镜像或双向合并。目录打包保持相对路径与稳定排序，归档根内容落于 `--parent-node`（默认 Space 根）。
4. **参数与默认值**：`--space`、`--locale`、`--audience`（默认 `Internal`）、`--parent-node`（默认空/根）、`--position`、`--title`、`--slug`、`--import-external-images`、`--timeout`、`--interval`。单文件 `--title` 缺省时使用预览 `suggestedTitle`。
5. **失败语义**：归档预览 `state=blocked` 打印 `blockingErrors` 并以退出码 `3` 结束，绝不提交；提交后 Worker `failed/cancelled/expired` 退出码 `1`；轮询超时退出码 `6`。

### D5. `site build`（候选构建触发与轮询）

1. **输入**：`--site`、`--publication`（或配置 `publicationId`；`latest` 表示按 `snapshotNo` 最大值解析）、`--retry-of`、`--no-wait`、`--timeout`、`--interval`。
2. **只创建候选构建**：调用 `createPublicationBuild`，请求体 `{"retryOf": <id|null>}`；成功返回 `201` 后按 `--interval` 轮询 `getPublicationBuild`，直到 `succeeded` 或 `failed`。
3. **绝不激活**：CLI 不调用 `activateSitePublication`、`createSiteActivationBuild`、`rollbackSitePublication` 或任何发布状态变更接口；即使构建成功也只报告“pending activation”。
4. **结果语义**：`succeeded` 退出 `0` 并输出 `buildId`、`buildNo`、`warnings` 与 artifact 摘要；`failed` 退出 `1` 并输出 `error`；超时退出 `6`。

### D6. `docfabric mcp --endpoint ...`（HTTP → stdio 桥接）

1. **传输**：stdin/stdout 采用 MCP stdio 的换行分隔 JSON（NDJSON）；每条请求透明 POST 到远端无状态 Streamable HTTP 端点（`/mcp/v1` 或读者侧 `/{mountPrefix}/_mcp`）。
2. **透明性**：桥接器不实现工具、不改写 JSON-RPC 方法/参数、不自行握手；`initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`、`resources/*` 原样转发。只做 HTTP 头、鉴权、SSE 解析与错误封套适配。
3. **stdout 纯净**：stdout 只输出 JSON-RPC 响应；日志、诊断与 HTTP 错误提示全部写 stderr。通知（无 `id`）在远端返回 `202` 时不输出任何内容。
4. **鉴权与端点**：Bearer Token 从 `DOCFABRIC_TOKEN` 或 `--token-file` 读取；`--header 'Name: Value'` 可追加自定义头；`--endpoint` 必须是绝对 `http(s)` URL。受限读者站与管理侧 `/mcp/v1` 均复用现有 Token/实时鉴权。
5. **兼容性**：容忍 `application/json` 与 `text/event-stream` 响应；若远端返回 `Mcp-Session-Id` 则在后续请求中回传；HTTP `401/403/404/405/413/415` 转换为 JSON-RPC `-32000` 错误并保留 `data.status`，不猜测工具语义。
6. **不做的事**：不缓存工具结果、不重放写请求、不自动重试非幂等调用、不把浏览器 Cookie 作为凭证。

### D7. GitHub Actions 与 Gitea CI 集成

1. **仓库内提供可运行模板**：
   - `.github/workflows/cli-ci.yml` 与 `.gitea/workflows/cli-ci.yml`：构建 CLI、`gofmt`/`go vet`/单元测试；
   - `.github/workflows/docfabric-publish.yml` 与 `.gitea/workflows/docfabric-publish.yml`：`workflow_dispatch` 手动选择 `api-push` / `doc-sync` / `site-build`，从 Secrets 读取 `DOCFABRIC_BASE_URL` 与 `DOCFABRIC_TOKEN`，构建 CLI 后执行。
2. **凭证不落 argv**：Token 通过环境变量注入，CLI 从 `DOCFABRIC_TOKEN` 读取；工作流日志不得 `set -x` 或回显 Token。
3. **从源码构建**：模板使用仓库内 Go module 构建，不依赖未发布的二进制下载地址；版本注入使用 commit SHA。
4. **CI 不是领域概念**：模板只编排 CLI 命令与 artefact/日志，不引入 PR 审批、Git 分支模型或站点发布权限的替代通道；所有写操作仍受服务端 API Token 范围与 RBAC 约束。

### D8. 备选方案与否决记录

1. **Node/Python CLI**：否决。会给 CI 与自托管环境引入额外运行时；单静态 Go 二进制更符合现有部署形态。
2. **把 Git/PR 作为文档同步模型**：否决。违背产品不变量；CLI 只做显式 HTTP 上传，不读取 Git 历史、不做 diff/merge。
3. **CLI 本地解析 Markdown/OpenAPI 并直接写数据库**：否决。绕过服务端校验、审计与权限；CLI 必须是正式 API 的瘦客户端。
4. **`doc sync` 覆盖/删除既有文档以实现镜像**：否决。现有导入契约是增量创建；破坏性镜像需要新的产品语义与审批边界，超出本批次。
5. **CLI 复用浏览器 `docfabric_session` Cookie**：否决。CI 与桌面 Agent 场景应使用 Bearer API Token；Cookie 会引入 CSRF 与交互式登录依赖。
6. **CLI 内置 MCP 工具实现或自动批准**：否决。桥接器必须透明；工具语义、审计与人工审阅红线由服务端负责。
7. **直接下载预编译二进制**：否决。仓库尚未发布 CLI 制品；模板从源码构建可保证版本与提交一致。

---

## Consequences

- **正向收益**：工程团队可用一个静态二进制完成 OpenAPI 修订、Markdown 文档导入与站点候选构建；IDE/桌面 Agent 可通过 stdio 直接接入现有双端 MCP；CI 模板复用同一套 Token 与 RBAC，不新增基础设施。
- **回归边界**：
  - 任何 CLI 写命令都必须验证 `read_only` Token 在服务端被 `403` 拒绝，CLI 如实透传而非本地绕过；
  - `doc sync` 必须验证“只创建草稿/导入任务、零 Revision、零提审、零发布”；
  - `site build` 必须验证“候选构建成功仍 pending activation、零激活调用”；
  - `mcp` 桥接必须验证 stdout 只有 JSON-RPC 响应、通知无输出、401/403 映射不泄露内部信息；
  - 全仓根级门禁（含 `core:integration` `272/272` 零豁免）保持退出码 `0`。
- **维护成本**：CLI 的请求/响应结构需随 OpenAPI 演进同步；本批次以 `0.97.0` 为冻结基线，后续契约变更必须同步 CLI 测试与文档。

---

## Follow-ups

- 功能规格：[cli-and-ci-spec.md](../design/cli-and-ci-spec.md)
- 实施计划：[cli-and-ci-plan.md](../plans/cli-and-ci-plan.md)
- 任务拆解：`P3-E13`（[P3-T056](../issues/phase-3/P3-T056.md) ～ [P3-T062](../issues/phase-3/P3-T062.md)）
- 首项就绪交接：[P3-T056-next-session.md](../issues/handoffs/P3-T056-next-session.md)
