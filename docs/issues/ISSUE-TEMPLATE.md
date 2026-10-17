# <ID> — <Title>

- Phase / Epic: <phase / parent epic>
- Specification: execution 或 outline
- Status / Owner / Dependencies: 以 [registry.json](registry.json) 为准，正文列出依赖链接。

## Goal

用可观察的产品行为或工程结果描述目标。

## Scope

列出业务路径、模块和必要关联修改；outline 进入执行前补齐实际文件/契约。

## Non-goals

列出本项明确不实现的能力。

## Dependencies

逐项链接 Issue / Gate，说明依赖交付物。不要依赖尚未定稿的私有接口。

## Inputs & Design

链接 Phase Plan、最终决定、选定原型、状态矩阵与真实 ADR / Contract；计划中的路径标明“待前置任务交付”。

## Deliverables

实现/契约/fixture/文档及可定位验收证据。

## Acceptance Criteria

- [ ] 可观察、可复验的成功路径。
- [ ] 适用的错误、权限、并发和不可变性边界。
- [ ] 跨模块接口和设计状态一致。

## Validation

实际命令及工作目录；如尚未生成工具链，写明由哪个前置任务交付。不要把预期命令写成已执行结果。

## Execution Record

- Owner / model: 未认领
- Baseline branch / commit: 未开始
- Changed files / decisions: 未执行
- Commands / cwd / exit codes: 未执行
- Evidence / limitations: 未执行
- Review: 未审查（注明独立审查或自审）
- Next candidate: 依赖完成后复核
