# 下一任务提示词：P0-T003（仅供新会话使用，本轮未执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 仓库中执行本地 Issue **P0-T003（建立 ADR）**，仅完成这一项。使用本提示词启动新会话才构成该项授权，不自动遍历 backlog。

先读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/phase-0/P0-T003.md` 与 `docs/plans/PHASE-0.md`。另读取前置任务 `docs/issues/phase-0/P0-T002.md`、`docs/issues/evidence/P0-T002.md`、`docs/issues/evidence/P0-T002-commands.json`、`docs/development/toolchain.md`、`docs/adr/README.md`，以及目标 Issue 引用的最终设计决定、选定原型及纠正、状态矩阵与适用契约。必要时回查 P0-T001 及其证据。

交接 Git 基线：沿用 `codex/p0-t001-workspace`。P0-T002 的最终本地提交为本提示词随附的提交，标题 `chore: establish P0-T002 toolchain baseline`，父提交为 `8de5b1087159e8416cf2bbcd489f2e392dc9e46c`。精确 SHA 从本地版本库读取，避免把提交自身 SHA 写入同一提交的循环引用：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T003-next-session.md
git status --short --branch
git rev-parse HEAD
```

P0-T002 完成时预期工作区干净；最终回复另提供实际提交 SHA 与状态。新会话必须重新核对实际分支/HEAD/工作区，保留后来产生的修改，不 reset、覆盖或清理其他任务工作。优先沿用适合的已授权分支；需要新建时使用 `codex/` 前缀。登记实际基线，不机械沿用旧 SHA。

依赖证据：P0-T001、P0-T002 已经历 Review 与同一模型单独自审后 Done；没有独立审查。P0-T003 在注册表中保持 Planned，唯一依赖 P0-T002；核验真实交付与适用阶段门禁后才将其更新为 Ready，再认领 In Progress，登记 Owner、模型、实际 cwd 与 Git 基线。P0-EXIT 尚未放行，设计已冻结，不再以原型批准为阻塞。

P0-T002 实际交付：Go 1.25.5、Node 24.12.0、pnpm 10.27.0、TypeScript 5.9.3；唯一版本来源分别为 `.go-version`、`.node-version`、根 `package.json#packageManager` 与精确 devDependencies，传递依赖由 `pnpm-lock.yaml` 固定。本地安装已验证 frozen install。根 package.json 是唯一 pnpm 私有管理入口，workspace 仍发现 apps/* 与 packages/*，子目录只有用途 README，没有子包元数据/源码/导出。go.work 引用 backend/go.mod，module 为 github.com/jacktea/DocFabric/backend，Go 指令 1.25.0 为最低要求，没有 Go 源码或服务。

根 `pnpm lint` 实际通过 Prettier、TypeScript checkJs 与 Go 元数据解析；`pnpm test` 7/7 仅为工具链回归。`pnpm build`、`pnpm validate-contracts` 当前均显式 NOT_APPLICABLE，根退出码 **2**，不能写成模块构建或契约验证通过。正式内容进入后必须接入真实检查：无 manifest 的源码、缺动作脚本、出现契约但尚未接 validator 会失败。不得以永久 no-op、统一 exit 0、空测试、假 Schema、占位包或吞错让命令变绿。

本项范围：只创建 ADR-001～008、更新 ADR 索引和十项冻结规则的关联，满足 PHASE-0 的完整清单：

- ADR-001 KDoc as Stable Document Contract。
- ADR-002 Modular Monolith。
- ADR-003 Publication Snapshot / Manifest。
- ADR-004 Working Copy and Immutable Revision。
- ADR-005 Search as Rebuildable Projection。
- ADR-006 Optimistic Editing。
- ADR-007 Renderer Isolation。
- ADR-008 OpenAPI First。

每份均包含 Context / Decision / Consequences / Alternatives，状态必须反映实际技术决定。对照最终十项规则，覆盖 Snippet 精确修订、Asset 版本与 AltText、Locale 与不可变发布依赖；FAQ/API 独立项目来源；构建/激活/回滚及归档语义；Audience 与鉴权分离；WorkingCopy/精确 Revision/批准不发布；默认产品版本不改既有对象；两类搜索数据范围、权限过滤和物理隔离；同文档同批准基准冲突恢复不新增 Branch；四类角色、基础授权与发布动作边界。详细映射以 PHASE-0 P0-T003 为准，不删减父计划要求。

非目标：不交付 Schema、OpenAPI、Migration、Server/Worker/Admin/Astro 骨架、CI、业务功能、AI/实时协同；不自行发明字段/接口绕过缺失前置。冻结业务语义持续适用；若存在真实冲突，记录具体文件、冲突点和影响，暂停受影响实现并报告，可继续未受影响的本项工作。

验收按 P0-T003 与 PHASE-0 对应章节执行：逐份检查八份正文、相互引用、链接及与最终规则的一致性，运行文档差异检查。记录实际 cwd、命令、退出码、结论、失败/未验证项与证据路径；不把静态原型、目录或 fixture 调度测试当作业务证据。根命令按相关范围使用，保留本阶段 NOT_APPLICABLE 的真实结果，不能误放 P0-EXIT。

完成后先将本项标 Review，再单独复核范围、完整差异、验收记录、依赖与注册表一致性；只有自审时明确写“自审”，不得声称独立审查。通过后同步目标 Issue Execution Record、registry.json、STATUS.md 与 ADR 索引/关联；有真实未满足验收项就如实记录，不强行 Done。

最后创建本地 Git 提交，报告提交号、分支、工作区状态、验证结果及限制。不 push、发布、部署、调用外部执行模型或自动启动后续 Ticket。

**每次任务执行完成后，都必须输出供新会话直接使用的“下一任务提示词”**：依据当时注册表与真实依赖确定下一候选，不机械假定为 P0-T004；包含仓库路径、目标 Issue、必读资料、最新分支/提交及工作区基线、依赖证据、范围/非目标、验收、自审与本地提交要求，并继续传递本提示词中的交接要求。提示词应写入可定位的仓库文件并在最终回复链接；提交自身 SHA 可用可复现的 Git 定位命令加最终回复给出的精确值交接。
