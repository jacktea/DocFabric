# P3-E17 实施计划：Agent Skill 随 docfabric CLI 分发与一条命令安装

- Date: 2026-12-14
- Epic: `P3-E17`（Phase 3 退出后扩展，不重开历史 `P3-EXIT`）
- ADR: [ADR-077](../adr/ADR-077-agent-skill-bundled-with-cli-and-one-command-install.md)
- Spec: [agent-skill-install-spec.md](../design/agent-skill-install-spec.md)
- Status: **Approved — 执行中**（2026-12-14 用户拍板：作为产品的一部分发给自部署客户；默认 stdio 桥接；不做代码签名；分支 `codex/agent-skill-install` 开工，同日 `P3-T078`～`P3-T081` 全部 `Done / self_review_passed` 并完成批次收口，仅本地提交、未合并 `main`。状态以 [registry.json](../issues/registry.json) 为准）

---

## 1. 任务拆解与依赖拓扑

```mermaid
flowchart LR
    T078["P3-T078<br/>立项冻结 + skill 源包<br/>+ 工具清单钉住"]
    T079["P3-T079<br/>docfabric agent install / doctor / uninstall"]
    T080["P3-T080<br/>管理端一条命令指引<br/>+ 未签名首次运行指引 + 文档"]
    T081["P3-T081<br/>真实环境端到端验收<br/>+ 根级门禁 + 批次收口"]

    T078 --> T079 --> T081
    T080 --> T081
    T078 --> T080
```

1. **[P3-T078](../issues/phase-3/P3-T078.md)**（Phase A — 立项与 skill 源包）：交付 ADR-077、功能规格、本计划并完成登记；交付 `backend/cmd/docfabric/skills/docfabric/`（`SKILL.md` + `references/admin-tools.md` / `cli.md` / `errors.md`）；在 `backend/internal/mcp/registry.go` 新增 `AdminMCPReadToolNames` 并在 `backend/internal/core/mcp_admin_test.go` 增加只读清单同步断言；CLI 包测试钉住速查表工具名集合与 skill 结构。
2. **[P3-T079](../issues/phase-3/P3-T079.md)**（Phase B — CLI 命令）：新增 `backend/cmd/docfabric/agent_install.go`（`//go:embed`、落 skill、客户端链接与复制回退、配置读-改-写、令牌文件、MCP 注册与粘贴片段、安装清单、自检、卸载），`main.go` 增加命令分发与帮助；单测覆盖规格 AS-03～AS-10。
3. **[P3-T080](../issues/phase-3/P3-T080.md)**（Phase C — 管理端与文档）：`AdminMcpGuideSection` 置顶「一条命令安装（推荐）」卡片并保留手动配置为备用；`cliDownloadService.ts` 的安装提示加入未签名首次运行指引；修正只读工具数文案；同步 `docs/development/cli-and-ci.md`（含存量版本漂移）。
4. **[P3-T081](../issues/phase-3/P3-T081.md)**（Phase D — 验收与收口）：本机构建 CLI 并对真实 DocFabric 部署执行 `agent install` / `doctor` / `uninstall` 全流程，核对受支持客户端的 `mcp list` 与 skill 落位；运行全仓根级门禁；完成 Execution Record、证据、registry、STATUS 快照与批次交接。

---

## 2. 边界与验证要求

- **零契约变更**：`api/openapi.yaml` 保持 `0.104.0`（295 操作），迁移保持 `0001`～`0011`；不新增、不修改任何服务端行为。`backend/internal/mcp` 仅新增一个只读工具名共享列表（数据，不含逻辑）。
- **CLI 仍是纯 Go 标准库静态构建**：不新增 `go.mod` 依赖；令牌不得进入 argv、stdout、stderr 或 `--json` 输出。
- **不改写第三方客户端配置**：只调用其官方 `mcp add` / `mcp remove` 命令，其余客户端输出粘贴片段。
- **不做代码签名**（用户确认）：只给出首次运行指引，CLI 不执行绕过命令。
- **Go 工具链前置**：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- **不自动合并或 push**：所有开发与提交仅在本地 `codex/agent-skill-install` 分支进行，未经用户明确授权不 push 或合并 `main`。
