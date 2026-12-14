# P3-E17 批次收口交接 — Agent Skill 随 docfabric CLI 分发与一条命令安装

Date: 2026-12-14
Branch: `codex/agent-skill-install`（自 `main@d9a1c3e5` 切出；**仅本地提交，未 push、未合并 `main`**。`main` 与 `origin/main` 自切出后仍在 `d9a1c3e5`，可快进合并）
Owner / Review: ZCode (GLM-5.4) · `self_review_passed`（自审，非独立审查）

## 1. 收口事实

- `P3-T078`（立项冻结、Agent Skill 源包与工具清单钉住）、`P3-T079`（`docfabric agent install / doctor / uninstall`）、`P3-T080`（管理端一条命令安装指引与文档同步）、`P3-T081`（真实环境验收、根级门禁与批次收口）四项均 **Done / `self_review_passed`**。
- 契约基线不变：OpenAPI `0.104.0`（295 操作），**零 OpenAPI / 迁移 / 服务端变更**。
- 批次提交（按时间）：`248d7513`、`fa9355ff`（T078 与交接）、`944caa74`、`b64ea900`（T079 与交接）、`3a23d4aa`、`b1af66fb`（T080 与交接）、`5cb7ef32`（skill 设为仅由用户显式调用）、`22fe4590`（T081），以及本交接的提交。
- 验证结论与命令见 `docs/issues/evidence/P3-T078.md`、`P3-T079.md`、`P3-T080.md`、`P3-T081.md`（含机读报告 `P3-T081-report.json` 与根级门禁台账 `P3-T081-gates.json`，10/10 退出码 `0`）。
- **同日用户决定**：skill 只由用户显式调用、不由模型自动触发——Claude Code 用 `SKILL.md` 的 `disable-model-invocation: true`（输入 `/docfabric`），Codex 用 `agents/openai.yaml` 的 `policy.allow_implicit_invocation: false`（输入 `$docfabric`）。
- **一项待用户知情确认**：`disable-model-invocation` 不属于 Agent Skills 开放标准，官方校验器 `skills-ref validate`（`0.1.5`）自此退出码 `1`（`Unexpected fields in frontmatter: disable-model-invocation`）。对照实测仅保留 `agents/openai.yaml` 时为 `Valid skill`。分发路径不经过以该校验器做准入的渠道，属已知并接受的偏离。
- 未实测：「不自动触发」与显式调用后的 skill 可用性未在真实 Agent 会话中验证；验收用的是本机 dev 栈与本机构建的 CLI，不是正式镜像内的制品。

## 2. 本批次代码与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `backend/cmd/docfabric/skills/docfabric/` | skill 源包：`SKILL.md`（frontmatter 含 `disable-model-invocation: true`、`metadata.author: docfabric`）、`agents/openai.yaml`、`references/admin-tools.md` / `cli.md` / `errors.md`；经 `//go:embed all:skills/docfabric` 打入二进制 |
| `backend/cmd/docfabric/agent_skill.go` | 嵌入文件枚举、frontmatter 子集解析（含 `DisableModelInvocation`）、覆盖保护标记 `metadata.author` |
| `backend/cmd/docfabric/agent_install.go` / `agent_verify.go` / `agent_doctor.go` | `install`（落 skill → 建链接 → 写配置与 `0600` 令牌 → 调用客户端官方 `mcp add` → 自检）、`doctor`、`uninstall`；退出码 `401`/`403` 为 `4` |
| `backend/cmd/docfabric/agent_skill_test.go` / `agent_install_test.go` | 钉住测试：约定文件清单（5 个）、frontmatter 字段、Codex 调用策略、速查表工具名 == 注册表；安装 / 复检 / 卸载 |
| `backend/internal/mcp/registry.go` | 新增 `AdminMCPReadToolNames`（14 个），与 `AdminMCPWriteToolNames`（11 个）共同构成 skill 的预期工具集 |
| `apps/admin-web/src/components/common/AgentInstallGuide.tsx` + `services/agentInstallService.ts` | 「一条命令安装（推荐）」卡片与安装命令文本（由端点推导部署地址，不含令牌） |
| `apps/admin-web/src/components/identity/ApiTokensView.tsx` | `AdminMcpGuideSection`：卡片置顶，手动配置降为备用，stdio 区块不再重复下载列表 |
| `apps/admin-web/src/components/common/CliDownloadPanel.tsx` + `services/cliDownloadService.ts` | 下载清单在卡片内默认收起（`collapsible` / `CliDownloadsCollapsible`）；按平台首次运行指引 `cliFirstRunHint` |
| `apps/admin-web/src/tests/p3-t080-agent-install-guide.test.ts` | 卡片、复制状态、stdio 不重复、折叠等断言 |
| `apps/admin-web/src/tests/p2-t066-cleanup-boundaries.test.ts` | TSX 计数由清单动态统计（T081 修复，原先写死 `251`） |
| `docs/development/cli-and-ci.md` §3.6 | `agent` 命令的 living 文档 |
| [ADR-077](../../adr/ADR-077-agent-skill-bundled-with-cli-and-one-command-install.md) · [规格](../../design/agent-skill-install-spec.md) · [计划](../../plans/agent-skill-install-plan.md) | 决策、功能规格（§5 验收矩阵 AS-01～AS-13）与实施计划 |

## 3. 非目标边界（不要顺手扩大）

- 不合并 `main`、不 push、不打 tag、不发布、不部署（均需用户单独授权）。
- 不做代码签名与公证；CLI 不自动执行任何首次运行绕过命令。
- 不解析、不改写任何第三方 Agent 客户端的配置文件；令牌不得进入 argv、输出、`--json` 或 Agent 客户端配置。
- 不新增或修改 OpenAPI 操作、迁移与服务端行为；不新增 MCP 工具。
- 实测或验收时在隔离 `HOME` 下运行客户端命令，不改动用户真实的 Agent 客户端配置。

## 4. 后续候选方向（均需用户明确授权）

1. **合入 `main`**：`codex/agent-skill-install` 可快进并入本地 `main`；合并后在 `main` 上复跑根级 10 项门禁。push 远端是另一次授权。
2. **下一版本发布**（如 `v1.0.9`）：发布后核对镜像内 `/opt/docfabric/cli` 的 SHA-256 与 Release `SHA256SUMS` 一致；并用镜像内的 CLI 在隔离 `HOME` 下执行 `agent install`，确认 skill 目录落位 5 个文件（含 `agents/openai.yaml`）、`doctor` 退出码 `0`——本批次验收用的是本机构建，镜像 `cli-dist` 阶段把 skill 打入制品这一步尚未实跑。
3. **`disable-model-invocation` 的去留**：见 §1。移除该行并同步规格 §2.1、ADR-077 D7、T078 证据 §6、`cli-and-ci.md` §3.6 与管理端卡片文案后，官方校验器恢复 `Valid skill`；Codex 的限制不受影响。
4. **人工实测**：在真实 Claude Code 与 Codex 会话里确认 skill 不会被自行加载，且 `/docfabric`、`$docfabric` 显式调用后可用。
5. 可选后续：`deploy/README.md` 与 Release 说明补充「一条命令安装」；`docfabric-publish.yml` 增加「从目标部署下载 CLI」；把「docfabric CLI 下载」区块开放到所有成员可见页面（`P3-E16` 遗留候选）。
6. `P9-E01`（Yjs 实时协同）维持 `Deferred`，不自动开始。

## 5. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作。先按 docs/README.md 的分层阅读协议读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P3-E17 相关条目（P3-T078～P3-T081）与 docs/issues/handoffs/P3-E17-closeout-next-session.md，再读 docs/adr/ADR-077、docs/design/agent-skill-install-spec.md 与 docs/issues/evidence/P3-T081.md。

背景：P3-E17 已在本地分支 codex/agent-skill-install 收口（四项全部 Done / 自审；提交见 git log，含本交接的提交）。main 与 origin/main 自切出后仍在 d9a1c3e5，可快进合并。根级门禁 10/10 退出码 0。契约基线不变（OpenAPI 0.104.0 / 295 操作，零迁移）。skill 设为仅由用户显式调用（Claude Code 的 SKILL.md disable-model-invocation、Codex 的 agents/openai.yaml）；disable-model-invocation 属 Agent Skills 规范外字段，官方校验器 skills-ref validate 退出码 1，属已知偏离。

任务（按用户实际指派择一执行；未获明确授权时只报告状态）：
1) 若用户授权合并：先 git status 确认工作树干净、确认 main 仍在 d9a1c3e5，再以快进方式把 codex/agent-skill-install 并入本地 main；合并后在 main 上跑根级 10 项门禁（pnpm toolchain:check && pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build）并记录退出码与耗时。
2) 若用户授权发布：按仓库既有发布流程打 tag（如 v1.0.9）；发布后核对镜像内 /opt/docfabric/cli 的 sha256 与 Release SHA256SUMS 一致，并用镜像内的 CLI 在隔离 HOME 下执行 docfabric agent install，确认 skill 目录落位 5 个文件（含 agents/openai.yaml）且 docfabric agent doctor 退出码 0。
3) 若用户对 disable-model-invocation 改主意：移除 backend/cmd/docfabric/skills/docfabric/SKILL.md 中该行与 backend/cmd/docfabric/agent_skill_test.go 中 TestAgentSkillFrontmatter 的对应断言，同步规格 §2.1/§2.4、ADR-077 D7、docs/issues/evidence/P3-T078.md §6、docs/development/cli-and-ci.md §3.6 与管理端卡片文案（apps/admin-web/src/services/agentInstallService.ts 及其测试），并用 npx --yes skills-ref validate backend/cmd/docfabric/skills/docfabric 复核恢复 Valid skill。
4) 可选后续：deploy/README.md 与 Release 说明补充「一条命令安装」；docfabric-publish.yml 增加从目标部署下载 CLI 的安装方式；把「docfabric CLI 下载」区块开放到所有成员可见页面。

提交（硬性要求）：每完成一项任务并更新 registry / evidence 后，先 git status 与 git diff --check，按任务范围 git add（绝不 git add -A / -u）并本地提交，保持干净工作树；push、合并 main、打 tag、发布、部署各自需要用户单独授权，不得凭本提示词自行执行。若该任务产生新的下一任务交接，在那份交接的启动提示词里同样写入本条提交要求（逐任务传播）。最后报告 commit SHA。

边界：不改服务端行为或契约；不做代码签名；不解析、不改写第三方 Agent 客户端配置；实测时在隔离 HOME 下运行客户端命令，不改用户真实 Agent 客户端配置；令牌不进 argv、输出或客户端配置。
```
