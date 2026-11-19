# Model Handoff

本任务包与模型无关；执行者需要能读取仓库、编辑文件并运行本地命令。没有自动调用 Gemini 的集成，也没有本轮实施记录。

## 首项可复制指令

```text
在 DocFabric 仓库中执行本地 Issue P0-T001，仅完成这一项。

先读取 AGENTS.md、README.md、STATUS.md、PLAN.md、
docs/issues/README.md、docs/issues/registry.json、
docs/issues/phase-0/P0-T001.md 与 docs/plans/PHASE-0.md。
检查当前 Git 状态，保留已有修改，记录基线并认领 P0-T001。

本项只初始化有实际解析入口的 Go/pnpm workspace 与必要目录，
不编写业务功能，不制造无用途的 placeholder package，不自动启动后续 Ticket。
设计已冻结，不能再把原型批准当作阻塞条件；正式 Contract 尚未生成，
不要猜测后续接口或声明功能完成。

按 Issue 验收并记录实际工作目录、命令、退出码、结果和证据。
完成后将任务标为 Review，复核差异和验收记录；若仅能自审请明确注明。
验收通过后同步 registry.json 与 STATUS.md，报告 P0-T002 作为后续候选，
但不自动执行。不要推送、发布或部署。
```

## 后续交接

替换上述目标 ID 和文件链接。先查询注册表的状态和依赖证据；P0-T001 的 Ready 不代表其他任务 Ready。对 Phase 1 先核对 P0-EXIT 及新交付契约；对 Phase 2～8 先完成 outline → execution 的细化和复核；Phase 9 保持 Deferred。

## 完成交付格式

- 目标 ID、最终状态与 Owner。
- 基线与实际改动文件，必要决策/偏离原因。
- 逐条验收结果及实际命令、cwd、退出码、证据。
- 尚未验证或失败项及原因。
- 审查者/模型与独立审查或自审说明。
- 更新后的状态位置与下一候选任务。

## 审查要点

对照目标范围、最终设计规则、契约/fixture 和适用状态，检查真实代码与运行结果；只看到截图、目录、生成声明或状态勾选不算完成。发现偏差时回到 In Progress，记录问题，不先把依赖门禁放行。
