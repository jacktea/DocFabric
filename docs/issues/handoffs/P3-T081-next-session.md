# P3-T081 交接 — P3-E17 真实环境端到端验收、根级门禁与批次收口

Date: 2026-12-14
Branch: `codex/agent-skill-install`（自 `main@d9a1c3e5` 切出；仅本地，未 push）
前置状态: [P3-T078](../phase-3/P3-T078.md)、[P3-T079](../phase-3/P3-T079.md)、[P3-T080](../phase-3/P3-T080.md) 均 **Done / `self_review_passed`**（[证据 T078](../evidence/P3-T078.md) · [证据 T079](../evidence/P3-T079.md) · [证据 T080](../evidence/P3-T080.md)）

## 1. 当前进度摘要

- `backend/cmd/docfabric/`：Agent Skill 源包经 `go:embed` 内嵌；`docfabric agent install / doctor / uninstall` 已实现，CLI 包 71 顶层 + 32 子用例全过；真实二进制在隔离 `HOME` 下对 dev 栈走通过**失败路径**（无效令牌 → 退出码 4）。**有效令牌的成功路径与真实客户端 `mcp list` 尚未实测**，归本任务。
- 管理端「API 令牌 → 管理侧 MCP 接入指引」已置顶「一条命令安装（推荐）」卡片并经真实页面实测（见 [证据 T080](../evidence/P3-T080.md)）。
- 安装后的接入方式为 **stdio 桥接**：skill 落 `~/.agents/skills/docfabric/`，令牌存本机 `0600` 文件，Agent 客户端配置里不含令牌。自动注册的客户端：Claude Code、Codex、Gemini CLI、pi（命令在 `PATH` 且其根目录存在时）；只装 skill 链接、输出粘贴片段的客户端：ZCode、Cursor、GitHub Copilot CLI、OpenCode、Windsurf、Goose。
- 根级 10 项门禁在本批次尚未整体运行过。

## 2. 代码与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `docs/issues/phase-3/P3-T081.md` | 验收标准 1～4 与 Validation 命令 |
| `docs/design/agent-skill-install-spec.md` §5 | AS-12（真实环境）、AS-13（门禁）的通过条件 |
| `backend/cmd/docfabric/agent_install.go` | `agentClients()`（第 86 行起）：10 个客户端的 `HomeDir` 与注册命令参数；`installed(home)`（第 261 行）：`$HOME/<HomeDir>` 为目录即视为已安装；`registerAgentClients`（第 735 行起）：`exec.CommandContext` 直接运行客户端命令并继承本进程环境；`agentInstallUsage` 是命令与 flag 的权威说明 |
| `backend/cmd/docfabric/agent_doctor.go` / `agent_verify.go` | `doctor` 复检与 `initialize` + `tools/list` 自检、退出码映射（`401`/`403` → `4`） |
| `docs/issues/evidence/P3-T079.md` §2 | 上一轮真实二进制隔离 `HOME` 冒烟的做法（可沿用并扩展到成功路径） |
| `package.json` | 根级门禁脚本：`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`、`worker:smoke`、`lint`、`test`、`build` |
| `docs/issues/evidence/P8-T028-gates.json`、`P3-T074-gates.json` | 既有门禁台账的机读格式（命令、cwd、退出码、耗时） |
| `docs/issues/handoffs/P3-E16-closeout-next-session.md` | 上一批次收口交接的写法 |

## 3. 环境事实（2026-12-14 核对）

- 本机 dev 栈：Core `http://127.0.0.1:8080`（`/healthz` 200），管理端 `http://127.0.0.1:5173`，PostgreSQL 容器 `docfabric-dev-postgres-1`（库 `docfabric`，`psql -U postgres`）。dev 栈**未内置** CLI 制品，CLI 用本机构建：`cd backend && CGO_ENABLED=0 go build -trimpath -ldflags "-X main.version=$(git rev-parse --short HEAD)" -o <out> ./cmd/docfabric`；Go 工具链 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- 本机四个可注册客户端均在 `PATH`：`claude`（`~/.local/bin/claude`）、`codex`（`~/.local/bin/codex`）、`gemini`、`pi`（`~/.nvm/versions/node/v24.12.0/bin/`）。它们是用户日常使用的真实客户端；用户的 pi 配置里已有 `docfabric-admin` / `docfabric-reader`（HTTP 直连）。
- 签发令牌的正式操作：`createOrganizationApiToken` / `revokeOrganizationApiToken`。dev 库已有一个读写令牌「AI MCP」，属于用户本人，**不要使用或改动**。

## 4. 执行约束

**不得改动用户真实的 Agent 客户端配置。** `agent install` 会直接运行 `claude mcp add` 等命令，推荐做法：

1. 隔离 `HOME=/tmp/df-e17/home`（预建 `.claude`、`.codex`、`.gemini`、`.pi/agent` 四个目录，使其判定为已安装），`DOCFABRIC_CONFIG` 指向其下。
2. 执行前先确认每个客户端在隔离 `HOME` 下把配置写到临时目录（部分客户端可能使用专用环境变量，如 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`——**未验证**，先用探针确认再执行）；并对用户真实配置文件（`~/.claude.json`、`~/.codex/config.toml`、`~/.gemini/settings.json`、`~/.pi/agent/mcp.json`）做执行前后哈希比对，证明未被触碰。
3. 一旦发现真实配置被写入，立即停止、还原（`agent uninstall` 或移除新增的 `docfabric` 条目）并如实记录。

令牌：为验收签发专用令牌（`read_only` 与 `read_write` 各一个），用后撤销。明文只在签发响应出现一次，经 `--token-stdin` 传入；不得进入 argv、日志、`--json` 输出、Agent 客户端配置或任何证据文件。需要登录会话时沿用 `auth_sessions` 直签配方（token 为 32 字节 base64url，库存其 sha256；cookie 名 `docfabric_session`；用后 `DELETE` 该行并清除 cookie）。

## 5. 非目标边界

- 不合并 `main`、不 push、不打 tag、不发布、不部署（均需用户另行授权）。
- 不在验收中修改服务端行为或契约；发现缺陷时记录并按规则另行处理。
- 「新会话中 skill 是否触发」如未实测，须如实记为未验证，不得以推断代替。

## 6. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作，当前分支 codex/agent-skill-install。先按 docs/README.md 的分层阅读协议读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P3-T081 条目、docs/issues/phase-3/P3-T081.md、docs/issues/handoffs/P3-T081-next-session.md，再读 docs/design/agent-skill-install-spec.md §5 与 docs/issues/evidence/P3-T079.md §2。

任务：执行 P3-T081 —— P3-E17 真实环境端到端验收、根级门禁与批次收口。
1. 真实环境验收（规格 AS-12）：本机构建 docfabric（cd backend && CGO_ENABLED=0 go build -trimpath -ldflags "-X main.version=$(git rev-parse --short HEAD)" -o <out> ./cmd/docfabric，Go 工具链 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local），对运行中的 dev 栈 http://127.0.0.1:8080 执行 agent install → doctor → 重复 install（幂等）→ 以桥接方式发起 initialize / tools/list 与一次只读 tools/call → uninstall --purge；read_only 与 read_write 令牌各一轮，核对工具数与令牌范围（注册表为 14 只读 + 11 写；经桥接的 tools/list 会再多一个桥接进程内注入的 upload_local_asset，以 backend/cmd/docfabric/mcp_bridge.go 的实际行为为准；doctor 自检报告的是服务端工具数）。
2. 真实客户端核对：claude、codex、gemini、pi 都在 PATH 且是用户日常使用的真实客户端。必须在隔离 HOME 下执行（预建 .claude、.codex、.gemini、.pi/agent 目录），先确认各客户端在隔离环境下读写的是临时配置，并对用户真实配置文件（~/.claude.json、~/.codex/config.toml、~/.gemini/settings.json、~/.pi/agent/mcp.json）做前后哈希比对；不得改动用户真实配置，用户的 pi 里已有 docfabric-admin / docfabric-reader 不得触碰。每个受支持且已安装的客户端 mcp list 出现 docfabric，uninstall 后不再出现。
3. 令牌：为验收签发专用令牌并经 --token-stdin 传入，用后撤销；不得使用或改动用户既有的「AI MCP」令牌；令牌不得进入 argv、日志、--json 输出、客户端配置或任何证据文件。需要登录会话时用 auth_sessions 直签配方，用后删除该行并清 cookie。
4. 根级门禁（规格 AS-13）：pnpm toolchain:check && pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build，10 项全部要求退出码 0；耗时长，用后台方式运行并逐项记录命令、cwd、退出码与耗时（机读台账沿用 docs/issues/evidence/P8-T028-gates.json 的格式）。
5. 批次收口：写 docs/issues/evidence/P3-T081.md（含机读报告与门禁台账）；更新 P3-T081.md 的 Execution Record 与 registry.json；同步 docs/issues/phase-3/README.md 的 P3-E17 段、docs/issues/DEPENDENCIES.md、STATUS.md 快照章节（Current Stage / Phase Status / Immediate Next Steps / Risks）、agent-skill-install-spec.md 与 docs/plans/agent-skill-install-plan.md 的状态行、docs/adr/README.md 与 docs/plans/ROADMAP.md 的相关表述；生成批次交接 docs/issues/handoffs/P3-E17-closeout-next-session.md（含当前进度摘要、代码与契约锚点、非目标边界与可直接复制的启动提示词）。标记 Done 前先自审并注明「自审」。

提交（硬性要求）：任务验收通过并更新 registry/evidence 后，先 git status 与 git diff --check，按任务范围 git add（绝不 git add -A / -u）并本地提交本次任务的全部代码与文档，保持干净工作树，不 push；随后把批次交接 docs/issues/handoffs/P3-E17-closeout-next-session.md 单独一笔提交，并在那份交接的启动提示词里同样写入本条提交要求（逐任务传播）。最后报告两个 commit SHA。

边界：不合并 main、不 push、不打 tag、不发布、不部署；不改服务端行为或契约；不改用户真实 Agent 客户端配置；「新会话中 skill 是否触发」如未实测须如实记为未验证。
```
