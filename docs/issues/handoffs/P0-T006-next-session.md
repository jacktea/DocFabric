# 下一会话提示词 — P0-T006（只准备，未授权执行）

将下文交给新会话才构成该项授权；本会话未启动 P0-T006，不自动遍历 backlog。

---

在 `/Users/xiaogang/github/jacktea/DocFabric` 仓库执行本地 Issue **P0-T006（KDoc Migration Framework）**，仅完成这一项。先按实际注册表复核资格，不把候选建议当作已认领；若届时 registry/依赖显示其他候选更合适，按实际依赖与 PHASE-0 推荐顺序重选，不机械假定本文件标题。

## 开工必读与 Git 交接

先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/phase-0/P0-T006.md`、`docs/plans/PHASE-0.md`。再读 ADR 索引与八份正文（尤其 001）、前置 `docs/issues/phase-0/P0-T004.md`、`P0-T005.md` 及两份证据（`docs/issues/evidence/P0-T004.md`、`P0-T005.md`，含各自 commands.json / audit.mjs），以及 `docs/issues/evidence/P0-T005-review-fixes.md`、`P0-T005-review-fixes-commands.json`、`docs/development/toolchain.md`、`packages/kdoc-schema/README.md`、`schema.json`、`examples/*.json`、`fixtures/cases.json` 与 `fixtures/` 全部基线、`scripts/kdoc-contract.mjs`、`scripts/kdoc-validator.mjs` 及其测试、`scripts/toolchain.mjs`、`scripts/toolchain.test.mjs`、`backend/internal/kdoc/kdoc.go`、`backend/cmd/kdocvalidate/main.go`。读最终设计决定、选定原型及纠正、状态矩阵；必要时回查 P0-T001～T005 及证据。正式 Contract 以实际文件为准，不把计划路径说成现成交付。

沿用已授权分支 `codex/p0-t001-workspace`。P0-T004 交付 `952c8b8d88ac522208f1f6657d50eca8fce707ea`；P0-T005 从干净基线 `287b8f1571b005aec8d229eb095e5d4d5e5b555e` 开工并自审交付 `f7fb9b980c80c833a11cfcdfb99ec4fe5caa506d`。后续 Codex 评审发现两项诊断兼容性 P2，本轮从该提交修正；最新修正提交按下列命令定位，不再只依赖首次交付。最新提交 SHA 可在本地定位，避免把提交自身 SHA 写进同一提交：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T006-next-session.md
git status --short --branch
git rev-parse HEAD
```

P0-T005 提交后预期干净。新会话必须重核实际分支/HEAD/工作区，保留后来修改，不 reset、覆盖或清理其他任务工作。登记实际 cwd 与新基线，不机械沿用旧 SHA；优先沿用适合的授权分支，新建时默认 `codex/`。最终另报精确 SHA、分支、工作区状态。

## 依赖、门禁与既有交付

P0-T001/002 Review 后同一模型单独自审 Done（无独立审查）；P0-T003/004 自审后经 Gemini 4 Argon (High) 独立复核确认 Done；P0-T005 初次由同一模型自审后 Done，随后经 Codex 评审发现 JSON Pointer 转义和跨端排序问题；本轮修正后先 Review，再由修正模型自审（**自审，非独立审查**）后 Done。开工必须核验修正证据及新增反例，不能只复用首次自审结论。核验 P0-T005 实物/证据/状态后，P0-T006 的唯一依赖满足；干净交付可运行 `node docs/issues/evidence/P0-T005-audit.mjs`（固定前置基线，支持提交后复跑）。旧 P0-T003/P0-T004 审计的“其他 Issue 不变”作用域仅适用各自当时交付，不能冒报为当前业务回归。

当时依赖候选 P0-T006 / P0-T007 / P0-T009 / P0-T016，按 PHASE-0 推荐顺序优先 P0-T006，均仍 Planned。本提示词只授权 P0-T006；核验规格/依赖/适用门禁后才 Planned → Ready → In Progress，登记 Owner、模型、cwd 和 Git 基线。设计已冻结，不再等待原型批准；P0-EXIT 未放行。

已交付并不可回退的基线：正式 KDoc V1 Schema（2020-12，根 `schema=kdoc/version=1/type=document`，30 节点/7 Marks，封闭对象，`link.attrs.href` 已对齐 ECMA-262/RE2 行为）；共享 fixture 矩阵 49 条（`packages/kdoc-schema/fixtures/`）；TS/Go validator 两层（结构层 + 单文档重复块 ID 补检）已由 `pnpm test` / `pnpm validate-contracts` 真实验证，两端逐条一致。诊断路径必须按 JSON Pointer 转义 `~`/`/`；排序规则为数字 token 优先、按无精度损失的整数值排序、同值按原 token UTF-8 字节排序，其他 token 按 UTF-8 字节排序，短前缀优先。保留 `invalid-extra-property-pointer.json`、`invalid-extra-property-unicode-order.json`、`invalid-extra-property-numeric-order.json` 三个回归用例，覆盖嵌套定位、Unicode、前导零、大整数及数字/非数字混排；后续迁移不得回退这些行为。`pnpm build` 已是真实 `go build ./...`，不得恢复 NOT_APPLICABLE；validate-contracts 已接管 `fixtures/**` 与两个检查脚本，缺输入/未接管/未登记 fixture 均失败，不得绕过。

## 范围与非目标（P0-T006）

仅 P0-T006：建立 `current version` 与 `migrate(vN -> current)` 的基本接口，Phase 0 不需要实际 v2 migration。按父计划与 Issue 规格：接口表达 KDoc 版本演进边界——未知结构不能静默丢弃、不能把编辑器 JSON 混入迁移、不实现 Tiptap Adapter（Phase 2）、不做生产数据迁移、不实现 Publication/OpenAPI/Migration 表。模块路径是边界，不是唯一可改白名单；必要包元数据/根命令/依赖可改并解释原因，不夹带无关重构。引入 TS/Go 源码后同步真实发现/调度与检查：出现可构建内容要真实 build；新合同/fixture 未接 validate-contracts 覆盖即失败，必须扩展而非绕过。两端共用行为须延续 P0-T005 的模式：共享用例 + 双端一致断言 + 明确消息/路径/排序，不能一端偷偷加规则。不得用空测试、假 Schema、占位包、吞错、永久 exit 0 改绿；仍不适用部分如实记录。

保持全部冻结语义（Organization/Project 与 Space/Site 分离、Document 单 Space、WorkingCopy/Revision/Publication 分离、Snippet 精确修订、AltText 覆写、四类角色、归档、Locale、默认产品版本、搜索隔离、Analytics 口径）。不得 push、发布、部署或调用外部执行模型。

## 验收、Review 与本地提交

执行 Issue/PHASE-0 全部验收与适用 lint/test/build/validate-contracts，记录实际 cwd、完整命令、根退出码、结论、失败/未验证项和证据路径；工具缺失如实未验证，目录/调度不是业务证据，不放行 P0-EXIT。

实现和验证后先 Review，再单独复核完整差异、范围、验收、前置证据/注册表一致性；同一模型明确“自审，非独立审查”，通过后才 Done。真实缺项就如实记录，不强行 Done；同步目标 Execution Record、registry、STATUS 与相关合同/ADR，Gate 只按其实际证据判定。最后创建本地 Git 提交，报告精确 SHA、分支、状态、验证和限制；不启动后续 Ticket。

**每次完成后必须准备可供新会话直接使用的下一任务提示词**：按届时 registry/真实依赖选候选（P0-T006 完成后候选约为 P0-T007 / P0-T009 / P0-T016 及依赖开放者，按 PHASE-0 推荐顺序评估，Publication 线 T007→T008 优先于 KDoc 线延续），不机械假定；包含仓库、Issue、必读、最新分支/提交/工作区基线、依赖证据、范围/非目标、验收、自审、本地提交及继续交接，并传递本文全部 Git/门禁/真实验证/工具链/授权约束。写仓库文件并在最终回复链接。自身 SHA 可用可复现 Git 定位命令与最终回复精确值交接，只准备不执行下一项。
