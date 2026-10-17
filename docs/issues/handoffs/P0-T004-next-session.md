# 下一任务提示词：P0-T004（仅供新会话使用，本轮未执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 仓库中执行本地 Issue **P0-T004（定义 KDoc V1 JSON Schema）**，仅完成这一项。使用本提示词启动新会话才构成该项授权，不自动遍历 backlog。

## 开工必读与 Git 交接

先读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/phase-0/P0-T004.md` 与 `docs/plans/PHASE-0.md`。另读取 `docs/adr/README.md`、八份正式 ADR（尤其 ADR-001 / 003 / 004 / 008）、前置 `docs/issues/phase-0/P0-T003.md`、`docs/issues/evidence/P0-T003.md`、`docs/issues/evidence/P0-T003-commands.json`、`docs/issues/evidence/P0-T003-audit.mjs`、`docs/development/toolchain.md`、`packages/kdoc-schema/README.md`。再读最终设计决定、选定原型及纠正、状态矩阵和目标关联页面；必要时回查 P0-T001 / 002 及其证据。适用正式 Contract 以实际文件为准，不把计划中的路径说成现成交付。

沿用已授权分支 `codex/p0-t001-workspace`。P0-T003 初次交付提交为 `a5f21ba7e8a8f3d03c26ed9f7fc4780ee0f4d7d2`（标题 `docs: establish P0-T003 architecture decisions`，父提交 `74f7aeced2d85cfab6eaa5e71b1d54434b2ff355`），随后随附复核修正提交（标题 `docs: fix P0-T003 post-commit audit and registry scope`，父提交 `a5f21ba7e8a8f3d03c26ed9f7fc4780ee0f4d7d2`）。精确交接 SHA 在前一会话最终回复中给出，也可从本地读取，避免把提交自身 SHA 写入同一提交的循环引用：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T004-next-session.md
git status --short --branch
git rev-parse HEAD
```

P0-T003 最终提交后预期工作区干净。新会话必须重新核对实际分支、HEAD 和工作区，保留后来产生的修改，不 reset、覆盖或清理其他任务工作；登记实际 cwd 与基线，不机械沿用旧 SHA。优先沿用适合的已授权分支，需要新建时使用 `codex/` 前缀。最终回复另报告实际提交 SHA、分支与状态。

## 依赖、门禁与既有交付

P0-T001 / 002 经过 Review 和同一模型单独**自审**后 Done（无独立审查）；P0-T003 在 Codex 自审提交后又经 Gemini 4 Argon (High) 独立复核并修正了 `P0-T003-audit.mjs` 提交后复跑基线与 `registry.json#scope` 描述（干净工作区可直接运行 `node docs/issues/evidence/P0-T003-audit.mjs` 复验）。核验真实交付后，P0-T004 的唯一依赖 P0-T003 已满足；本轮按实际注册表发现 P0-T004 和 P0-T016 都具备依赖候选资格，依 PHASE-0 推荐顺序优先选择 P0-T004。两者仍保持 Planned；本提示词只授权 P0-T004，不授权 P0-T016。新会话核验规格、依赖及适用门禁后才更新 Ready，再认领 In Progress，登记 Owner、模型、实际 cwd 和 Git 基线。设计已冻结，不再等待原型批准；P0-EXIT 未放行。

P0-T003 仅交付 ADR-001～008、索引和十项规则关联。Accepted 表示决策已采纳；没有正式 Schema、OpenAPI、Migration、服务/Worker/Admin/Astro 骨架或业务功能。ADR-001 / 003 决定：KDoc 独立于 Tiptap；Snippet 精确已批准修订；image 用 assetId，不存最终 URL；引用 AltText 可覆写素材默认值；Publication 解析时绑定具体 Asset 版本并快照有效 AltText。字段表达由正式 Schema 任务落实，不引入私有替代合同。FAQ / API 为 Project 独立来源；API 不走 Document / FAQ 编校状态机。

P0-T002 实际工具链为 Go 1.25.5、Node 24.12.0、pnpm 10.27.0、TypeScript 5.9.3。唯一版本来源分别为 `.go-version`、`.node-version`、根 `package.json#packageManager` 与精确 devDependencies；传递依赖由 `pnpm-lock.yaml` 固定，frozen install 已验证。根 package.json 是唯一 pnpm 私有入口，workspace 发现 apps/_ / packages/_，子目录原先仅 README。go.work 引用 backend/go.mod，module 为 github.com/jacktea/DocFabric/backend，Go 指令 1.25.0 是最低要求，无 Go 源码或服务。

P0-T003 复跑根 lint（Prettier / checkJs / Go 元数据）通过，test 7/7 仅工具链回归。build 与 validate-contracts 均显式 NOT_APPLICABLE、根 exit **2**，不是业务构建/合同验证通过。**P0-T004 一旦添加正式 Schema，必须给 validate-contracts 接入真实 validator，并让 pnpm test 覆盖合法/非法结构；不能继续沿用 NOT_APPLICABLE。** 源码无 manifest、缺动作脚本或合同出现未接 validator 必须失败。不得用永久 no-op、统一 exit 0、空测试、假 Schema、占位包或吞错让命令变绿；依照工具链真实接入规则，必要关联修改说明原因。

## 范围与非目标

只完成 P0-T004：`packages/kdoc-schema/` 的正式 KDoc V1 JSON Schema、结构说明、必要最小校验样例及真实检查接入。模块路径是边界，不是唯一文件白名单；必要包元数据、精确依赖/lockfile、根命令接入可修改，但不得夹带无关模块。

严格覆盖 PHASE-0 P0-T004 全部节点、Marks 与验收，不删减父计划清单：

```text
document heading paragraph blockquote codeBlock divider
bulletList orderedList listItem taskList taskItem
image attachment table tableRow tableCell tableHeader
callout steps step tabs tab details
snippetRef documentRef apiRef embed text hardBreak mention
Marks: bold italic underline strike code highlight link
```

根为 `schema=kdoc`、`version=1`、`type=document`；块 ID 稳定，image 用 assetId 且允许引用处 AltText 覆写，documentRef / snippetRef / apiRef 用 ID，snippetRef 携带精确已批准修订，Embed 有白名单，禁止任意 HTML。非法属性、父子结构及引用表达边界明确。结构 Schema 可检查引用形式，业务是否已批准、有效授权等留后续服务校验，不能假称 Schema 已证明。

不实现 Tiptap UI / Adapter、业务授权/审批、Publication Schema、OpenAPI、Migration、运行骨架、发布、CI、AI 或实时协同；P0-T005 的完整 fixture / validator 工作包及 P0-T006 的迁移框架仍属后续任务，但本项要求的真实最小验证链路不可缺失。四类角色、归档、Locale、默认产品版本、搜索隔离等冻结语义持续适用。若发现真实契约/冻结规则冲突，记录具体文件、冲突点和影响，暂停受影响实现并报告；可继续本项不受影响部分，不自行发明产品规则。

## 验收与交付

执行 P0-T004 与 PHASE-0 对应验收；`pnpm validate-contracts` 要实际验证新 Schema，`pnpm test` 要覆盖合法/非法结构与必要引用边界。结合当前真实模块执行 lint / test / build / validate-contracts，记录实际 cwd、命令、根退出码、结论、失败/未验证项和证据路径。仍不适用的 build 保持真实结果，不改绿；新增适用检查不能跳过。不把目录、静态原型、工具链 fixture 调度测试当作业务证据，不放行 P0-EXIT。

实现与验证完成后先标 Review，再单独复核范围、完整差异、验收、前置证据及注册表一致性；只有同一模型复核时明确写“自审，非独立审查”。通过后同步目标 Execution Record、registry.json、STATUS.md 和相关合同/ADR 说明，有真实未满足项就如实记录，不强行 Done。最后创建本地 Git 提交并报告精确 SHA、分支、工作区状态、验证及限制；不 push、发布、部署、调用外部执行模型或自动启动后续 Ticket。

**每次任务完成后，必须输出供新会话直接使用的“下一任务提示词”**：依据当时注册表和真实依赖确定下一候选，不机械假定为 P0-T005；包括仓库路径、目标 Issue、必读资料、最新分支/提交及工作区基线、依赖证据、范围/非目标、验收、自审与本地提交要求，并继续传递本提示词的全部交接要求。写入可定位的仓库文件，在最终回复链接；自身提交 SHA 可用可复现 Git 定位命令与最终回复精确值交接。只准备，不自动执行下一项。
