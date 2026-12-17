# Issue tracker: 本地 docs/issues 体系

本仓库的 Issue 与规格以本地文件形式保存在 `docs/issues/`，不使用 GitHub Issues，也不使用 `.scratch/` 约定。

## 权威来源与目录布局

- `docs/issues/registry.json` 是任务状态的唯一权威源，记录每个 Issue 的 `id`、`phase`、`epic`、`title`、`status`、`specification`、`depends_on`、`owner`、`review`、`path`。任何其他描述与注册表冲突时，以注册表为准。
- 每个 Issue 的规格与 Execution Record 位于 `docs/issues/phase-N/<ID>.md`，格式参照 `docs/issues/ISSUE-TEMPLATE.md`。
- 验证证据位于 `docs/issues/evidence/<ID>.md`；任务的交接提示词位于 `docs/issues/handoffs/<ID>-next-session.md`。
- 阶段门禁、依赖与设计追溯见 `docs/issues/GATES.md`、`docs/issues/DEPENDENCIES.md`、`docs/issues/TRACEABILITY.md` 以及各 `docs/issues/phase-N/README.md`。
- 任务系统总说明与状态含义见 `docs/issues/README.md`。

## 状态词表

状态取值：`Planned`、`Ready`、`In Progress`、`Review`、`Done`、`Blocked`、`Deferred`。各状态含义与执行资格以 `docs/issues/README.md` 为准。

## When a skill says "publish to the issue tracker"

1. 在 `docs/issues/registry.json` 中登记，使用该阶段下一个未占用的 `<PHASE>-T<NNN>`（或既有 Epic 编号规则）作为 ID，不重用已存在的编号。
2. 在对应的 `docs/issues/phase-N/` 目录新增 `<ID>.md`，按 `docs/issues/ISSUE-TEMPLATE.md` 编写 Goal、Scope、Non-goals、Dependencies、Inputs & Design、Deliverables、Acceptance Criteria 与 Validation。
3. 在 `registry.json` 的 `issues` 数组中写入对应条目（`status` 默认为 `Planned`，并填写 `path`、`depends_on` 等字段）。
4. 若新增或调整了依赖、阶段门禁或追溯关系，同步更新 `docs/issues/DEPENDENCIES.md`、`docs/issues/GATES.md`、`docs/issues/TRACEABILITY.md` 与所属 `phase-N/README.md`。
5. 只有依赖与所属阶段门禁均完成且规格复核通过后，才能把状态改为 `Ready`；不要在未经调度时自动开始实现。

功能级 spec 写入 `docs/design/<feature>-spec.md`，并在相关 Issue 的 Inputs & Design 中链接；拆出的 tickets 仍按上述流程作为本地 Issue 登记。

## When a skill says "fetch the relevant ticket"

1. 在 `docs/issues/registry.json` 的 `issues` 中按 ID 查找条目。
2. 读取注册表 `path` 指向的 `docs/issues/phase-N/<ID>.md`。
3. 按 `depends_on` 查找依赖项，并查看对应 `docs/issues/evidence/<ID>.md` 以核实依赖已交付的证据。
4. 若存在 `docs/issues/handoffs/<ID>-next-session.md`，一并读取。

## Wayfinding / triage 约定

- triage 角色词汇见 `docs/agents/triage-labels.md`。本仓库 tracker 没有原生 label 字段；技能需要标记 triage 角色时，将标签字符串记录在目标 Issue 文件的说明或评论中，并在需要时同步到 `registry.json` 对应条目的 Notes 字段（如该字段存在）。
- 所有任务操作遵循根目录 `AGENTS.md` 的任务边界：一次只处理明确指定的 Issue，不自动遍历 Backlog，不把 `Planned` / `Deferred` 当作已授权任务。
