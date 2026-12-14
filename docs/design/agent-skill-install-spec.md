# DocFabric Agent Skill 随 CLI 分发与一条命令安装功能规格（`P3-E17`）

- Status: **Approved — 已交付（`P3-T078`～`P3-T081` 全部 `Done / self_review_passed`，仅本地分支 `codex/agent-skill-install`，未合并 `main`）**（2026-12-14 用户拍板立项；状态以 [registry.json](../issues/registry.json) 为准）
- ADR: [ADR-077](../adr/ADR-077-agent-skill-bundled-with-cli-and-one-command-install.md)
- Plan: [agent-skill-install-plan.md](../plans/agent-skill-install-plan.md)
- 沿用基线：OpenAPI `0.104.0`（295 操作不变）、迁移 `0001`～`0011` 不变、服务端 MCP 工具集不变（管理侧 `/mcp/v1` 14 只读 + 11 写；桥接注入 `upload_local_asset`）。**本批次零契约、零迁移、零服务端变更。**

---

## 1. 目标与客户路径

客户自行部署 DocFabric 后，在本机安装 skill 并让 AI Agent 操作 DocFabric。安装路径收敛为三步：

1. 管理端「API 令牌」页签发令牌并下载本平台的 `docfabric` CLI（已有能力）。
2. 运行一条命令：`docfabric agent install --base-url <部署地址>`，按提示粘贴令牌。
3. 重启或新开 Agent 会话。

命令完成五件事：落 skill、为已安装的客户端建链接、写 CLI 配置与令牌文件、注册 MCP 服务器（stdio 桥接）、自检连通性与工具集。

## 2. skill 包

### 2.1 源位置与构建

- 源目录：`backend/cmd/docfabric/skills/docfabric/`，经 `//go:embed` 打入二进制；`scripts/cli-dist.sh`、镜像 `cli-dist` 阶段（`COPY backend/ ./`）与 CLI CI 的路径过滤（`backend/cmd/docfabric/**`）无需改动即覆盖。
- 遵循 [Agent Skills 规范](https://agentskills.io/specification)：`SKILL.md` 必含 `name`（`docfabric`，与目录名一致）与 `description`（≤ 1024 字符，含中英文触发关键词）；可选 `compatibility` 声明对 `docfabric` CLI 与令牌的依赖；`metadata.author` 为 `docfabric`，同时用作覆盖保护标记。
- 触发方式（2026-12-14 用户决定）：skill 只在用户显式调用时加载，不由模型自动触发，按客户端用各自官方的机制。**Claude Code**：frontmatter 的 `disable-model-invocation: true`——模型不会自行加载，只有用户输入 `/docfabric` 才加载，`description` 不进入上下文，子代理也不能预加载。**Codex**：skill 目录内的 `agents/openai.yaml`，`policy.allow_implicit_invocation: false`——Codex 不再凭提示词隐式调用，显式 `$docfabric` 仍可用。MCP 工具不受影响，仍照常注册并对模型可见。其余客户端没有对应的官方开关，触发行为不变（ZCode 实测照常加载；Gemini CLI、pi、Cursor 等未逐一验证），`description` 的触发关键词为它们保留。
- 与规范的关系：`agents/openai.yaml` 是目录内的额外文件，Agent Skills 规范允许（「A skill directory may contain any files and directories beyond the required `SKILL.md`」），官方校验器照常通过；`disable-model-invocation` 是 Claude Code 的专有扩展，**不属于** Agent Skills 规范（规范只定义 `name`、`description`、`license`、`compatibility`、`metadata`、`allowed-tools`）。官方参考校验器 `skills-ref validate`（`0.1.5`）对未知顶层字段严格拒绝，因此当前 skill 报 `Unexpected fields in frontmatter: disable-model-invocation`，退出码 `1`；对照实测（临时副本去掉该字段、保留 `agents/openai.yaml`）为 `Valid skill`，退出码 `0`。本批次的分发路径（CLI 内嵌 → `~/.agents/skills` → 客户端符号链接）不经过以该校验器做准入的渠道；两项配置均由 `agent_skill_test.go` 长期钉住。

### 2.2 目录与体量

```text
docfabric/
  SKILL.md                 正文 ≤ 500 行：先决条件、能力边界、任务路由、核心工作流、错误处置
  agents/openai.yaml       Codex 调用策略：policy.allow_implicit_invocation: false（仅显式 $docfabric 加载）
  references/admin-tools.md 管理侧 25 个工具 + upload_local_asset 速查（名称/用途/必填/可选/备注）
  references/cli.md         doc sync / api push / site build / asset upload / mcp 用法与退出码
  references/errors.md      MCP 结构化错误码 → 处置；CLI 退出码 → 处置
```

### 2.3 内容边界

- 只写工具 schema 没有的内容：任务路由表（读/查/单篇写 → MCP 工具；目录批量、> 1 MiB 本地文件、OpenAPI 导入、候选构建 → CLI 命令）、工作流（探查 → 定位父节点 → 取 ETag → 写 → 可选提审）、错误处置、自检。
- 服务端 `initialize.instructions` 已有的红线与树建模规则不逐字复制，只引用并补充实操判断。
- 速查表中每个工具一行，首列为反引号包裹的工具名，供钉住测试解析。

### 2.4 工具清单钉住

- `backend/internal/mcp/registry.go` 新增 `AdminMCPReadToolNames`（14 个，顺序与注册表一致）；`backend/internal/core/mcp_admin_test.go` 增加只读清单同步断言（做法同既有 `TestAdminMCPRegistryMatchesWriteToolList`）。
- CLI 包测试断言：`references/admin-tools.md` 首列工具名集合 == `AdminMCPReadToolNames ∪ AdminMCPWriteToolNames ∪ {"upload_local_asset"}`。
- CLI 包测试断言：`SKILL.md` frontmatter `name == docfabric`、`description` 非空且 ≤ 1024 字符、`compatibility` ≤ 500 字符、`disable-model-invocation` 为 `true`；`agents/openai.yaml` 的 `policy.allow_implicit_invocation` 为 `false`；`SKILL.md` 内引用的 `references/*.md` 均存在于嵌入内容；嵌入目录恰为 `SKILL.md`、`agents/openai.yaml` 与 `references/*.md` 五个文件。

## 3. CLI 命令

新增顶层命令组 `docfabric agent`，全部沿用全局 flag（`--config`、`--base-url`、`--token-file`、`--json`、`--quiet`）与稳定退出码。

### 3.1 `docfabric agent install`

```text
usage: docfabric agent install [flags]

flags:
  --base-url <url>          DocFabric 部署地址（或 config baseUrl / DOCFABRIC_BASE_URL）
  --token-stdin             从标准输入读取一行令牌（不给则沿用既有凭证）
  --client <a,b,...>        只处理列出的客户端（skill 链接与 MCP 注册）
  --no-register             只安装 skill 与配置，不注册 MCP
  --skills-dir <path>       覆盖 skill 真身目录（默认 ~/.agents/skills）
  --no-verify               安装后跳过连通性自检
  --json / --quiet / --help
  （令牌文件沿用全局 flag --token-file <path>）
```

执行顺序与语义：

1. **解析部署地址**：flag → `DOCFABRIC_BASE_URL` → 配置文件；归一化为 `<origin>/api/v1`。缺失则退出码 `2`。
2. **解析令牌**：`--token-stdin`（读一行，去首尾空白）→ 全局 flag `--token-file` → `DOCFABRIC_TOKEN` → 配置文件 `tokenFile`。四者皆无则提示后退出码 `2`。令牌不得经其他 flag 传入。
3. **写配置**：读取 `~/.config/docfabric/config.json`（不存在则视为空对象），仅设置 `baseUrl` 与 `tokenFile`，其余字段原样保留，写回时保留 2 空格缩进。
   - 令牌来自 `--token-stdin` 或 `DOCFABRIC_TOKEN` 时，写入配置目录下的 `token`（`0600`，已存在则覆盖）并把 `tokenFile` 设为相对路径 `token`。环境变量里的令牌也必须落盘：桥接进程由 Agent 客户端启动，**不继承用户 shell 的环境变量**，只留在环境里会让注册好的 MCP 服务器读不到令牌。
   - 令牌来自 `--token-file` 时，`tokenFile` 设为该文件的绝对路径，不复制内容。
   - 令牌来自配置文件已有的 `tokenFile` 时，`tokenFile` 改记为该文件的绝对路径，不新建、不改写令牌文件。
4. **落 skill**：写入 `<skills-dir>/docfabric/`。目标已存在且其 `SKILL.md` 不含 `metadata.author: docfabric` 时拒绝（退出码 `5`），不覆盖客户自建的同名目录。
5. **建链接**：对映射表内「客户端根目录已存在」的每个客户端，在 `<全局 skills 目录>/docfabric` 建指向真身目录的相对符号链接；已存在的同名链接或自家副本先移除再重建；该位置存在非自家内容时跳过并告警。符号链接创建失败时回退为复制目录。
6. **注册 MCP**：未指定 `--no-register` 时，对「已安装且提供官方命令」的客户端执行注册（见 3.2）；其余已安装客户端输出粘贴片段。`--client` 同时限定第 5、6 步的客户端集合。
7. **写安装清单**：`~/.config/docfabric/agent-install.json`，记录 `cliVersion`、`installedAt`、`baseUrl`、`skillsDir`、`links[]`（客户端、路径、`symlink` 或 `copy`）、`registered[]`、`snippetOnly[]`。
8. **自检**（可 `--no-verify` 跳过）：见 3.3。
9. **输出**：人类可读模式逐步列出结果与「下一步：重启 Agent 会话」；`--json` 输出结构化对象。两种输出都不得包含令牌或 `Authorization`。

### 3.2 客户端映射与注册命令

skill 链接映射（仅当客户端根目录已存在时建链接）：

| 键 | 客户端 | 根目录 | 全局 skills 目录 | 发现方式 |
| --- | --- | --- | --- | --- |
| `codex` | Codex | `~/.codex` | `~/.agents/skills` | 原生读取，不建链接 |
| `claude-code` | Claude Code | `~/.claude` | `~/.claude/skills` | 符号链接 |
| `zcode` | ZCode | `~/.zcode` | `~/.zcode/skills` | 符号链接（同时原生读取 `~/.agents/skills`） |
| `cursor` | Cursor | `~/.cursor` | `~/.cursor/skills` | 符号链接 |
| `gemini-cli` | Gemini CLI | `~/.gemini` | `~/.gemini/skills` | 符号链接 |
| `github-copilot` | GitHub Copilot CLI | `~/.copilot` | `~/.copilot/skills` | 符号链接 |
| `opencode` | OpenCode | `~/.config/opencode` | `~/.config/opencode/skills` | 符号链接 |
| `windsurf` | Windsurf | `~/.codeium/windsurf` | `~/.codeium/windsurf/skills` | 符号链接 |
| `goose` | Goose | `~/.config/goose` | `~/.config/goose/skills` | 符号链接 |

MCP 自动注册（仅当命令在 `PATH` 中可用时；服务器名固定 `docfabric`）：

| 客户端 | 移除 | 注册 |
| --- | --- | --- |
| Claude Code | `claude mcp remove docfabric` | `claude mcp add --scope user docfabric -- <exe> mcp --endpoint <url>` |
| Codex | `codex mcp remove docfabric` | `codex mcp add docfabric -- <exe> mcp --endpoint <url>` |
| Gemini CLI | `gemini mcp remove docfabric --scope user` | `gemini mcp add --scope user docfabric <exe> mcp --endpoint <url>` |
| pi | `pi mcp remove docfabric` | `pi mcp add docfabric -- <exe> mcp --endpoint <url>` |

- `<exe>` 为 `docfabric` 可执行文件的绝对路径；`<url>` 为 `<部署地址>/mcp/v1`。
- 命令以参数数组直接执行，不经 shell；移除与注册各自有 30 秒超时；`mcp add` 非零退出码记录为该客户端注册失败并继续处理其余客户端，整体退出码为 `1`，`mcp remove` 的失败忽略（重装幂等用）。
- 自动发现的客户端以命令在 `PATH` 中可用为准，不可用则跳过。经 `--client` 显式点名但命令不可用时记为注册失败（退出码 `1`），不静默忽略。
- 其余已安装客户端，以及 `--client` 中没有注册命令的客户端，输出通用 `mcpServers` 片段：

```json
{
  "mcpServers": {
    "docfabric": {
      "command": "<exe>",
      "args": ["mcp", "--endpoint", "<url>"]
    }
  }
}
```

### 3.3 自检（`agent install` 末尾与 `docfabric agent doctor`）

1. 向 `<部署地址>/mcp/v1` 依次 `POST` `initialize` 与 `tools/list`（协议版本 `2025-06-18`，Bearer 令牌）。
2. 报告：服务端名称与版本、可见工具数、令牌范围（只含只读工具 → `read_only`；含写工具 → `read_write`）。
3. 按令牌范围对应的集合比对（`read_only` 比对 14 个只读工具，`read_write` 比对全部 25 个；桥接注入的 `upload_local_asset` 不作要求）：缺失 → 告警「部署缺少 skill 记载的工具，可能低于本 CLI 版本」；出现未知工具 → 提示「服务端较新，请升级 CLI 以更新 skill」。两者都不改变退出码。
4. `doctor` 另核对：真身目录内容与嵌入内容一致；安装清单中每条链接或副本存在且指向正确（路径比较先解析符号链接，兼容 `/var` → `/private/var` 一类系统链接）；清单缺失时报告「未安装」并退出码 `1`。
5. 失败映射：`401/403` → 退出码 `4`；连接失败、端点不存在或非 JSON-RPC 响应 → `1`；地址或令牌缺失 → `2`。

### 3.4 `docfabric agent uninstall`

- 按安装清单移除：MCP 注册（对支持的客户端执行其 `mcp remove`，忽略失败）、各客户端链接或副本、真身目录、清单文件。清单缺失时按默认路径尽力清理。
- `--purge`：同时从 `config.json` 移除 `tokenFile` 与 `baseUrl`，并删除配置目录下由本命令写入的 `token` 文件。经 `--token-file` 或既有 `tokenFile` 指向的其他令牌文件可能是客户与其他工具共用的，一律保留并报告。
- 不触碰 `config.json` 的其他字段，不删除客户自建内容（目标 `SKILL.md` 非自家时跳过并告警）。

## 4. 管理端

### 4.1 API 令牌页「管理侧 MCP 接入指引」

- 面板展开后，**置顶**新增「一条命令安装（推荐）」卡片，内容依次为：
  1. 前置说明：一条命令会安装 Agent Skill、写入本机配置并注册 MCP（stdio 桥接）；令牌只保存在本机 `0600` 文件，不进入 Agent 客户端配置。
  2. 步骤一「下载并安装 `docfabric` CLI」：内嵌现有 CLI 下载列表（`CliDownloadPanel` inline）。清单加载成功后**默认收起**为原生 `<details>`，摘要行给出内置版本与平台数——六个平台的下载行展开时约 900px 高，会把步骤二的安装命令推到卡片顶部下方约 1000px（2026-12-14 实测），收起后命令位于卡片顶部下方约 180px。加载中、出错、部署未内置三种状态不收起。展开后每行安装提示后给出本平台的首次运行指引（见 4.2）。
  3. 步骤二「运行安装命令」：可复制的 `docfabric agent install --base-url <本部署地址>`（由端点地址推导部署源，不含令牌）。
  4. 步骤三「重启或新开 Agent 会话」，并列出自动检测的客户端范围；对只装 Skill 的客户端，说明可粘贴的 `mcpServers` 片段由安装命令结束时输出。
- 现有「接入方式」选择器与 `mcpServers` JSON 区块保留，标题改为「手动配置（备用）」，用于仅支持 HTTP 直连或不便运行命令的客户端；其默认传输保持 `http`。选择 `stdio` 时不再重复渲染下载列表，提示指回上方卡片的步骤一。
- 修正存量文案：只读令牌可见的只读工具数由「11」改为「14」（注册表实际值）。
- 控制台不回填令牌；页面任何文本不含真实令牌。

### 4.2 未签名首次运行指引（用户确认不做代码签名）

| 平台 | 指引 |
| --- | --- |
| macOS | 浏览器下载的二进制带隔离属性，首次运行会被拦截：`xattr -d com.apple.quarantine ./docfabric-<os>-<arch>` 后再安装 |
| Windows | 首次运行出现 SmartScreen 提示时选「更多信息 → 仍要运行」 |
| Linux | 无额外步骤 |

同一文案同时进入 `cliInstallHint`（下载行）、`docs/development/cli-and-ci.md` 与部署说明。

### 4.3 状态

加载、错误、不可用（部署未内置 CLI）三种状态沿用 `CliDownloadPanel` 既有分支并保持展开；安装命令卡片不依赖下载列表加载成功即可展示。面板内的下载列表只出现一份（置顶卡片内）。

## 5. 验收矩阵

| 编号 | 场景 | 通过条件 |
| --- | --- | --- |
| AS-01 | skill 包结构 | `name` 与目录名一致；`description` ≤ 1024；引用的 references 均存在；无多余文件 |
| AS-02 | 工具清单钉住 | 速查表工具名集合 == 注册表 25 个 + `upload_local_asset`；core 只读清单同步断言通过 |
| AS-03 | 落 skill 与链接 | 真身目录内容与嵌入一致；根目录存在的客户端得到相对符号链接；不存在的不创建 |
| AS-04 | 链接回退 | 符号链接失败时复制目录并记为 `copy` |
| AS-05 | 覆盖保护 | 目标 `SKILL.md` 非自家时拒绝写入，退出码 `5`，原内容不变 |
| AS-06 | 配置写入 | 仅改 `baseUrl`/`tokenFile`，其余字段保留；令牌文件权限 `0600` |
| AS-07 | MCP 注册 | 注册命令使用绝对路径与正确参数，参数中不含令牌；重复安装幂等；`--no-register` 不调用任何客户端命令 |
| AS-08 | 粘贴片段 | 未安装或未支持的客户端输出片段，不改写其配置文件 |
| AS-09 | 自检 | `200` 报告工具数与范围；`401` 退出码 `4`；缺工具告警；`--json` 不含令牌 |
| AS-10 | 卸载 | 清单内链接/副本/真身/注册全部移除；`--purge` 删除令牌；非自家内容保留 |
| AS-11 | 管理端 | 一条命令卡片置顶、命令含本部署地址且不含令牌；首次运行指引按平台出现；只读工具文案为 14；UI 卫生守卫通过 |
| AS-12 | 真实环境 | 本机构建 CLI，对真实 DocFabric 部署执行 `agent install`：`doctor` 通过，受支持客户端的 `mcp list` 出现 `docfabric`，新会话中 skill 可见 |
| AS-13 | 门禁 | `gofmt`、`go vet`、`go test ./...`、`pnpm lint`、`pnpm test`、`validate-contracts`、`codegen:check` 退出码 `0` |

## 6. 明确非目标（Non-goals）

- 不做代码签名、公证或包管理器分发；不自动执行任何绕过命令。
- 不新增或修改 OpenAPI 操作、数据库迁移、服务端 MCP 工具与 Core 行为。
- 不为读者侧 `/{mountPrefix}/_mcp` 提供一条命令安装；不改动站点「读者侧 MCP 接入配置」。
- 不解析或改写任何第三方 Agent 客户端的配置文件；不捆绑、不下载任何第三方客户端。
- 不提供 HTTP 直连作为一条命令安装的选项（手工配置仍可选）。
- 不自动 push、合并 `main`、打 tag、发布或部署。
