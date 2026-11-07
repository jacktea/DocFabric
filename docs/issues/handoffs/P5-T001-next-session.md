# 下一会话提示词 — P5-T001（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P5-T001 — Project 级 FAQ 与编校修订**。本提示词在用户授权后执行；一次只完成 `P5-T001` 一项任务，不自动遍历 Phase 5 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 28 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（重点 Phase 5 — FAQ 与 10 项冻结规则中 FAQ/Publication 相关语义）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p4-exit` 与 `#p5-exit`。
2. 读取 Phase 5 概览与任务规格：`docs/issues/phase-5/README.md`、`docs/issues/phase-5/P5-T001.md`（当前 **Planned / outline / owner null**，须先按 Refinement 补齐 execution，经复核后才可从 Planned 转 Ready）、`docs/issues/DEPENDENCIES.md`、`docs/issues/TRACEABILITY.md` 中 FAQ 相关映射。
3. 读取 [P4-EXIT 判定证据](../evidence/P4-EXIT.md)（Done / self_review_passed，标准 1/2/3 均 Pass）与其 [台账](../evidence/P4-EXIT-commands.json)、[P4-T008 联合验收](../evidence/P4-T008.md)；确认 Phase 1～4 的文档闭环、Active Publication、搜索隔离与查询期权限语义。
4. 读取设计基线：`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`（尤其 FAQ 不归 Space、Project 级分类、编校/发布分离）、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；关联原型：FAQ 管理 `ada5d4798422499096023a1174c57049`、FAQ 编辑器 `40155919caa34f0285b7c49a3212501d`（视觉与本地纠正以原型索引和最终决定共同判定）。
5. 读取正式契约与架构：`api/openapi.yaml`（当前 **0.30.0 / 91 操作 / 59 路径**）、`api/PROTOCOL.md`、`api/fixtures/cases.json`（cases **289**）与 `protocol.json`（**694**）、`api/events/change.schema.json`（**31 来源 / 40 写操作**）、[ADR 索引](../../adr/README.md)（至少 ADR-004/015/016 编校与精确修订、ADR-019 事件边界、ADR-020～029 发布链、ADR-030/031 搜索与指标边界）、`backend/migrations/manifest.json`（**28 迁移 / 73 表**）及现有 Project/Document/Space 模型。
6. 先现场检查 Git 状态、固定实际开工 HEAD，并复跑 P4-EXIT 固定基线审计（确认退出码 0；本任务认领后的登记性漂移属预期，按既有模式处理）：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P4-EXIT-audit.mjs
```

## 分支

Phase 4 使用共享分支 `codex/phase-4-search`（P4-EXIT 判定为本地工作树，未 push）。经用户授权后自现场 HEAD 建立 Phase 5 共享分支（默认 `codex/` 前缀，建议 `codex/phase-5-faq`），后续 Phase 5 任务统一在该分支；不在 `codex/phase-4-search` 上继续提交。

## 任务边界

- 本项为 FAQ 内容与编校基础：实现 Project 级 FAQ identity/Locale、WorkingCopy 保存、不可变 Revision、提审/批准/退回/归档，落实"普通保存不生成 Revision、批准不发布"。
- **FAQ 不归 Space**：不设 Space 归属、不设 Primary 分类；分类与关联文档（P5-T002）、管理界面/结构化编辑（P5-T003）、发布来源与读者页面（P5-T004）、FAQ 搜索（P5-T005）不在本项实现。
- FAQ 编校与 Site Publication 分离：本项不激活站点、不进入读者索引；Publication 快照与检索留给 P5-T004/T005，且必须复用既有 Publication/搜索隔离边界。
- 默认产品版本只影响后续新建 FAQ 初始值，不改既有适用版本/来源规则；归档冻结新建/编辑但不自动停站。
- 正式 Schema/OpenAPI/Migration 生成前不把计划文件说成已存在；契约新增走 additive，历史 fixture 逐字节保留；不以 mock/静态页面代替业务完成。
- 发现与冻结规则或已发布契约冲突时记录并暂停受影响部分，不自行发明产品规则。

## 验证要求（进入 execution 细化时落为具体命令）

- 适用根检查（`pnpm toolchain:check`/`lint`/`test`/`build`/`validate-contracts`/`codegen:check`，Go PATH 用 `$HOME/.go/go1.25.5/bin`；注意 login shell 可能重排 PATH，需要 `bash -c` 显式前置）。
- 四 smoke 与 `pnpm core:integration` 按交付面复跑；新增集成覆盖 FAQ 业务不变量与失败/权限路径（普通保存零 Revision、批准不发布、精确审核目标、归档写入限制、四角色权限）。
- UI 需核对批准原型及附带纠正，实测加载/空/错/鉴权、保存冲突、键盘焦点与响应式；截图不能证明权限或发布原子性。
- 异步命令持久独立日志（建议 `docs/issues/evidence/logs/P5-T001/`），台账分配/回写加锁，超时不算通过。
- 完成后准备 P5-T002 交接提示词，不自动开始。
