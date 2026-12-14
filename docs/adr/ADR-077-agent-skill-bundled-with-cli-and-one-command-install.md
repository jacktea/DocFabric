# ADR-077 — Agent Skill 随 docfabric CLI 分发与一条命令安装

Status: Accepted（2026-12-14 用户拍板：Agent Skill 作为 DocFabric 产品的一部分发给自部署客户，客户在本机安装后通过 AI Agent 操作 DocFabric；默认走 stdio 桥接；继续不做代码签名；新建分支开工；自审）。
Extends: [ADR-069](ADR-069-dual-mcp-server.md)（双端 MCP 接入面）、[ADR-070](ADR-070-go-cli-and-ci-integration.md)（单二进制 CLI 与配置/凭证模型）、[ADR-076](ADR-076-cli-multi-platform-distribution-and-stdio-guides.md)（CLI 制品分发与 stdio 接入指引）。
Revises（仅接入指引的默认推荐）: [ADR-076](ADR-076-cli-multi-platform-distribution-and-stdio-guides.md) 决策 5 中「`HTTP 直连（推荐）`」——在一条命令安装路径下默认改为 stdio 桥接；手工配置仍保留两种传输。

## Context

1. **客户诉求**：客户自行部署 DocFabric 后，希望在本机安装 skill，让 AI Agent 直接操作 DocFabric。现状的客户路径是「创建令牌 → 找到所用 Agent 客户端的 MCP 配置文件 → 粘贴 JSON → 手动替换令牌占位符」，且没有 skill 层：Agent 只拿到工具 schema 与服务端 `initialize.instructions` 的 3 条指引，缺少「先查目录树再写」「ETag 冲突后重读」「批量导入改走 CLI」等工作流知识。
2. **标准现状**：Agent Skills 开放标准（[agentskills.io/specification](https://agentskills.io/specification)）只标准化格式——一个目录内含 `SKILL.md`，`name` ≤ 64 字符、小写字母数字与连字符且须与目录名一致，`description` ≤ 1024 字符，可选 `references/` 等按需加载——**没有**标准化安装路径。插件（plugin）+ marketplace 没有跨厂商统一标准。
3. **安装路径事实**：`~/.agents/skills/` 是事实上的跨客户端目录。Codex 官方文档只列出 `~/.agents/skills`（及仓库级 `.agents/skills`、`/etc/codex/skills`）并明确支持符号链接的 skill 目录；Claude Code、Cursor、Gemini CLI 等各有自己的全局 skills 目录，通用安装器以「真身放 `~/.agents/skills` + 向各客户端目录建符号链接」共享。
4. **客户端命令面**：Claude Code、Codex、Gemini CLI、pi 均提供稳定的 `mcp add` / `mcp remove` 命令（本机 `--help` 实测），可在用户授权下由外部工具注册 stdio 服务器。
5. **已有分发面**：`docfabric` 是单静态二进制，已有六平台制品（`scripts/cli-dist.sh`）、镜像内置 `/opt/docfabric/cli`、GitHub Release 附件与部署内下载端点（`listCliDownloads` / `downloadCliBuild`）及管理端下载入口。仓库与镜像包为 **private**。
6. **stdio 桥接的独有能力**：`upload_local_asset` 只在 `docfabric mcp` 桥接进程内注入（HTTP 直连拿不到）；令牌可经 `tokenFile` 由 CLI 读取，Agent 客户端的 MCP 配置因此不需要包含密钥。
7. **CLI 未签名**：CI 与构建流程没有任何代码签名/公证步骤（ADR-076 明确不做）。用户确认本批次继续不签。

## Decision

### D1. 形态：skill 内嵌于 CLI，随 CLI 同版本分发

- skill 源文件位于 `backend/cmd/docfabric/skills/docfabric/`（`SKILL.md` + `references/`），由 `//go:embed` 打入 `docfabric` 二进制。skill 与工具集随同一提交构建，版本天然对齐。
- **零 OpenAPI 变更、零数据库迁移、零服务端代码变更**：分发复用现有 CLI 制品与下载端点。
- 仍是纯 Go 标准库静态构建，不新增 `go.mod` 依赖。

### D2. 安装目标：`~/.agents/skills` 真身目录 + 客户端符号链接

- `docfabric agent install` 把 skill 写入 `~/.agents/skills/docfabric/`（Codex 等原生读取，无需额外动作）。
- 对**根目录已存在**（即客户端已安装）的受支持客户端，在其全局 skills 目录建**相对**符号链接指向真身目录；映射表随 CLI 内置（Claude Code `~/.claude/skills`、ZCode `~/.zcode/skills`、Cursor `~/.cursor/skills`、Gemini CLI `~/.gemini/skills`、GitHub Copilot `~/.copilot/skills`、OpenCode `~/.config/opencode/skills`、Windsurf `~/.codeium/windsurf/skills`、Goose `~/.config/goose/skills`）。不凭空创建客户端目录。
- 符号链接不可用（典型为 Windows 未开开发者模式）时**回退为复制目录**，模式记入安装清单。
- `--skills-dir <path>` 覆盖真身目录（项目级安装或自定义位置）。
- **覆盖保护**：目标目录已存在且其 `SKILL.md` 不是 DocFabric 自家 skill 时拒绝写入并提示，避免覆盖客户自建的同名 skill。

### D3. 连接默认走 stdio 桥接，令牌不进 Agent 客户端配置

- 安装写入 CLI 既有配置：`~/.config/docfabric/config.json` 设置 `baseUrl` 与相对路径 `tokenFile: "token"`（**读-改-写**，保留客户已有的 `projectId` 等字段）；令牌写入同目录 `token` 文件，权限 `0600`。
- MCP 注册条目固定为 `{"command": "<docfabric 可执行文件绝对路径>", "args": ["mcp", "--endpoint", "<baseUrl>/mcp/v1"]}`，**不含令牌**；写绝对路径是因为图形界面客户端启动子进程时 `PATH` 常不含用户目录。
- 令牌只经标准输入、文件或既有环境变量（`DOCFABRIC_TOKEN`）提供；**禁止**以命令行参数传入（沿用 ADR-070 D2）。
- 手工接入仍保留 HTTP 直连选项；本决策只改变一条命令安装路径下的默认值。

### D4. MCP 注册：调用客户端官方命令，不改写第三方配置文件

- 对**已安装**且提供官方命令的客户端，依次执行其 `mcp remove docfabric`（忽略失败）与 `mcp add`，保证重复安装幂等；参数以数组直接 `exec`，**不经 shell**，令牌不出现在任何参数中。
- 服务器名固定为 `docfabric`。
- 其余客户端只输出可直接粘贴的 `mcpServers` JSON 片段，由客户自行粘贴到所用客户端；CLI **不解析、不改写**任何第三方客户端的配置文件。
- `--client a,b` 限定目标客户端；`--no-register` 跳过注册（只装 skill）。

### D5. 自检、卸载与版本对齐

- 安装结束后对 `<baseUrl>/mcp/v1` 执行 `initialize` + `tools/list`，报告服务端版本、令牌范围（`read_only` 可见 14 个只读工具；`read_write` 另见 11 个写工具与桥接注入的 `upload_local_asset`）并在缺少预期工具时告警。
- `docfabric agent doctor` 可随时重跑自检并核对 skill 落位、链接与安装清单。
- `docfabric agent uninstall` 按安装清单移除 skill、链接或副本与 MCP 注册；`--purge` 同时移除令牌文件。
- 失败沿用 CLI 稳定退出码（`401/403` → `4`，连接/运行时失败 → `1`，用法错误 → `2`）。

### D6. 未签名：给出绕过指引，不自动执行

- 不做代码签名与公证。管理端下载区块、安装命令前置说明与 `docs/development/cli-and-ci.md` 给出各平台首次运行指引（macOS 去除隔离属性；Windows SmartScreen「更多信息 → 仍要运行」；Linux 无额外步骤）。
- CLI 自身不执行任何绕过命令。

### D7. skill 内容边界与工具清单钉住

- skill 只写工具 schema 里没有的内容：任务路由（何时用 MCP 工具、何时改用 CLI 命令）、核心工作流、错误处置、首次自检。服务端 `initialize.instructions` 已有的红线与树建模规则不逐字复制，只做补充与引用。
- `references/admin-tools.md` 的工具名集合由测试钉到注册表：新增共享列表 `mcp.AdminMCPReadToolNames`（14 个），与既有 `AdminMCPWriteToolNames`（11 个）及桥接注入的 `upload_local_asset` 共同构成预期集合；新增或下线工具而不同步 skill 时测试失败。
- 正文使用中文（与产品界面及文档一致，便于客户审阅进入其 Agent 的指令），工具名、参数与命令保留原文，`description` 同时含中英文触发关键词。
- 触发方式（2026-12-14 用户决定）：skill 只在用户显式调用时加载，不由模型自动触发。Claude Code 用 `SKILL.md` frontmatter 的 `disable-model-invocation: true`（专有扩展，非 Agent Skills 规范字段；显式调用为 `/docfabric`）；Codex 用 skill 目录内的 `agents/openai.yaml`（`policy.allow_implicit_invocation: false`；显式调用为 `$docfabric`），该文件属规范允许的额外文件，官方校验器照常通过。其余客户端没有对应的官方开关，行为不变。官方参考校验器 `skills-ref` 因前一个字段把本 skill 判为含未知字段，属于已知并接受的偏离——分发不经任何以该校验器做准入的渠道，MCP 工具的注册与可见性不受影响。

## Consequences

- 客户路径从「找配置文件、贴 JSON、替换占位符」收敛为「下载 CLI → 一条命令 → 重启 Agent 会话」。
- `disable-model-invocation` 使 skill 含规范外字段：`skills-ref validate` 退出码 `1`；若未来要经要求官方校验通过的渠道分发，需移除该键（回退为 Claude Code 中模型可自行触发；Codex 的限制不受影响）。
- 服务端与契约零变更，不需要新的 `core:integration` 覆盖或迁移；风险集中在 CLI 与管理端指引页。
- CLI 二进制体积增加 skill 文本的体积（文本量级，远小于 1 MiB）。
- 自动注册依赖第三方客户端命令的稳定性；命令面变化时只影响对应客户端（退化为输出粘贴片段），不影响 skill 安装本身。
- 管理端「管理侧 MCP 接入指引」的默认传输在一条命令路径下变为 stdio；ADR-076 决策 5 的「HTTP 直连（推荐）」仅对手工配置继续成立。

## Alternatives Considered

- **Plugin + marketplace**：否决为主路径。没有跨厂商标准，只覆盖少数客户端；仓库 private，客户没有可达的 marketplace 源；plugin 是静态的，无法承载每个客户各不相同的部署地址与令牌。
- **第三方通用安装器（`npx skills add <owner/repo>`）**：否决。依赖 Node 与公网可达的仓库，private 仓库不可用，且只装 skill 不装连接。
- **服务端新增 skill 包下载端点**：否决。已有 CLI 下载通道足以承载，新增契约面没有对应收益。
- **扩展 CLI 为通用 MCP 单次调用命令、让 skill 只依赖 CLI**：否决。现有 4 个业务命令覆盖不了 25 个工具，补齐等于在 CLI 内重造工具层并失去结构化 schema；MCP 原生通道已存在。
- **由 CLI 直接改写各客户端的 MCP 配置文件**：否决。各客户端格式不同且会变，改写第三方配置易碎且有损坏用户配置的风险；改为调用其官方 `mcp add` 命令。
- **HTTP 直连作为一条命令安装的默认**：否决。拿不到 `upload_local_asset`，且令牌必须写进 Agent 客户端配置。

## Follow-ups

- 读者侧 `/{mountPrefix}/_mcp` 的一条命令安装（公开站点只读查询，零令牌）不在本批次；现有接入指引保持不变。
- 若日后仓库公开，可补充发布到通用安装器与 plugin marketplace，作为一条命令之外的补充入口。
- 若客户反馈 macOS / Windows 首次运行拦截成为主要摩擦，再评估代码签名与公证（需要 Apple 开发者账号与 Windows 代码签名证书）。
- 功能规格：[agent-skill-install-spec.md](../design/agent-skill-install-spec.md)
- 实施计划：[agent-skill-install-plan.md](../plans/agent-skill-install-plan.md)
- 任务拆解：`P3-E17`（[P3-T078](../issues/phase-3/P3-T078.md) ～ [P3-T081](../issues/phase-3/P3-T081.md)）
