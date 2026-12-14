# P3-T079 交接 — `docfabric agent install / doctor / uninstall`

Date: 2026-12-14
Branch: `codex/agent-skill-install`（自 `main@d9a1c3e5` 切出；仅本地，未 push）
前置状态: [P3-T078](../phase-3/P3-T078.md) **Done / `self_review_passed`**（[证据](../evidence/P3-T078.md)）

## 1. 当前进度摘要

- `P3-E17` 已立项登记：[ADR-077](../../adr/ADR-077-agent-skill-bundled-with-cli-and-one-command-install.md)、[功能规格](../../design/agent-skill-install-spec.md)、[实施计划](../../plans/agent-skill-install-plan.md)。
- skill 源包已就位：`backend/cmd/docfabric/skills/docfabric/`（`SKILL.md` + `references/admin-tools.md` / `cli.md` / `errors.md`），经 `skills-ref validate` 通过，并由 `agent_skill_test.go` 钉到注册表。
- `backend/cmd/docfabric/agent_skill.go` 已提供 `embeddedSkills`（`//go:embed all:skills/docfabric`）、`agentSkillFileList()`、`readAgentSkillFile(name)`、`isOwnSkill(markdown)`。
- `mcp.AdminMCPReadToolNames`（14）与 `mcp.AdminMCPWriteToolNames`（11）为预期工具集合的来源，桥接另注入 `upload_local_asset`。

## 2. 代码与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `backend/cmd/docfabric/main.go` | 命令分发 `switch command`；`printGlobalHelp`；新增 `agent` 分支与帮助行 |
| `backend/cmd/docfabric/config.go` | `LoadConfig`（`DisallowUnknownFields`）、`resolveToken`（flag → `DOCFABRIC_TOKEN` → `tokenFile`）、`NormalizeBaseURL`、`defaultConfigPath` |
| `backend/cmd/docfabric/http.go` | `Client`、`APIError`、`newUUID` |
| `backend/cmd/docfabric/output.go` | `Printer`（`JSON` / `Quiet`）、退出码常量 `exitOK`～`exitTimeout` |
| `backend/cmd/docfabric/mcp_bridge.go` | `postToUpstream` 的请求头与 `Mcp-Session-Id` 处理可作自检参考；`uploadLocalAssetToolDefinition()` |
| `backend/cmd/docfabric/asset_upload.go` | `prepareLocalAsset` 的大小与转换限制（skill 第 4 节的依据） |
| `backend/internal/mcp/registry.go` | 共享工具名清单 |
| 规格 §3 | 命令、执行顺序、客户端映射表、注册命令表、自检、卸载、退出码 |
| 规格验收矩阵 | AS-03～AS-10 归本任务 |

## 3. 非目标边界

- 不改管理端页面与 living 文档（`P3-T080`）。
- 不做代码签名，CLI 不自动执行首次运行绕过命令。
- 不解析、不改写任何第三方 Agent 客户端配置文件；只调用其官方 `mcp add` / `mcp remove`，其余客户端输出粘贴片段。
- 不提供 HTTP 直连作为安装选项；不做读者侧安装。
- 不新增 `go.mod` 依赖；零 OpenAPI / 迁移 / 服务端变更。
- 不 push、不合并 `main`、不打 tag。

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作，当前分支 codex/agent-skill-install。先按 docs/README.md 的分层阅读协议读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P3-T079 条目、docs/issues/phase-3/P3-T079.md、docs/issues/handoffs/P3-T079-next-session.md，再读 docs/design/agent-skill-install-spec.md §3 与 docs/adr/ADR-077。

任务：实现 P3-T079 —— 新增 `docfabric agent install / doctor / uninstall`。
- 新文件 backend/cmd/docfabric/agent_install.go：复用 agent_skill.go 的 embeddedSkills / agentSkillFileList / readAgentSkillFile / isOwnSkill；在 main.go 增加 `agent` 分发与帮助。
- install：解析部署地址与令牌（令牌只经 --token-stdin / --token-file / 既有 env 或 config tokenFile，禁止进 argv）→ 读-改-写 ~/.config/docfabric/config.json 仅设 baseUrl 与相对 tokenFile，令牌写 0600 文件 → 落 skill 到 ~/.agents/skills/docfabric（非自家同名 skill 拒绝，退出码 5）→ 对根目录已存在的客户端建相对符号链接（失败回退复制）→ 对已安装的 claude / codex / gemini / pi 依次执行其官方 `mcp remove docfabric` 与 `mcp add`（参数数组直接 exec，不经 shell，command 用 docfabric 可执行文件绝对路径）→ 写安装清单 → 自检 initialize + tools/list（401/403 退出码 4）。
- doctor 复检；uninstall 按清单清理，--purge 删除令牌文件。
- 测试 backend/cmd/docfabric/agent_install_test.go：临时 HOME 与 PATH 中的假客户端记录 argv；逐项覆盖规格 AS-03～AS-10；另断言 --json 与 stderr 不含令牌。

验证：cd backend && gofmt -l ./cmd/docfabric && go vet ./cmd/docfabric/... && go test ./cmd/docfabric/...（Go 工具链 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）。完成后按规则写证据 docs/issues/evidence/P3-T079.md、Execution Record、registry 状态，并生成 P3-T080 的交接文件。

提交（硬性要求）：任务验收通过并更新 registry/evidence 后，先 git status 与 git diff --check，按任务范围 git add（绝不 git add -A / -u）并本地提交本次任务的全部代码与文档，保持干净工作树，不 push；随后把 P3-T080 的交接文件 docs/issues/handoffs/P3-T080-next-session.md 单独一笔提交，并在那份交接的启动提示词里同样写入本条提交要求（逐任务传播）。最后报告两个 commit SHA。

边界：不改管理端与文档（P3-T080）；不改写第三方客户端配置；不新增依赖；零契约变更；不 push、不合并 main。
```
