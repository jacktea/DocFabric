# 下一会话提示词 — P4-T001（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P4-T001 — 管理/读者搜索隔离契约**。本提示词在用户授权后执行；一次只完成 `P4-T001` 一项任务，不自动遍历 Phase 4 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 26 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（重点 Phase 4 — Search 与 10 项冻结规则，尤其"管理搜索全状态按权检索；读者搜索只查 Active Publication"）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p3-exit` 与 `#p4-exit`。
2. 读取 Phase 4 概览与任务规格：`docs/issues/phase-4/README.md`、`docs/issues/phase-4/P4-T001.md`（当前 Planned / outline / owner null，须先按 Refinement 补齐 execution）；`docs/issues/DEPENDENCIES.md`、`docs/issues/TRACEABILITY.md` 中搜索相关映射。
3. 读取 [P3-EXIT 判定证据](../evidence/P3-EXIT.md)（Done / self_review_passed，退出标准 1/2/3 均 Pass）与其 [台账](../evidence/P3-EXIT-commands.json)；确认 Phase 3 的 14 项 Done 证据、Active Publication 语义（精确 head、不可变制品、回滚复用）与既有真实 Core/Worker/RustFS 基础设施边界。
4. 读取设计基线：`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`（尤其搜索隔离、Audience 分类、权限矩阵）、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；关联原型：管理端搜索 `ce18655b44aa48dd935183fc8eae0953`、站内搜索 `814def0976a1498d853548dcf39cbefb`（视觉与本地纠正以原型索引和最终决定共同判定）。
5. 读取正式契约与架构：`api/openapi.yaml`（当前 **0.24.0 / 89 操作 / 57 路径**）、`api/PROTOCOL.md`、`api/fixtures/cases.json` 与 `protocol.json`、`api/events/change.schema.json`（31 来源 / 40 写操作）、[ADR 索引](../../adr/README.md)（至少 ADR-005 两套索引/查询物理隔离、ADR-019 事件边界、ADR-020～029 发布链相关）、`backend/migrations/manifest.json`（26 迁移 / 71 表）、Meilisearch 基础设施（`deploy/compose.yaml`，127.0.0.1:7700）与 Worker Outbox 消费先例（`backend/internal/worker/publication_builds.go`）。
6. 先现场检查 Git 状态、固定实际开工 HEAD，并复跑 P3-EXIT 固定基线审计（确认退出码 0；本任务认领后的登记性漂移属预期，按既有模式处理）：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P3-EXIT-audit.mjs
```

## 分支

Phase 4 无既有共享分支。经用户授权后自 `codex/phase-3-publishing` 现场 HEAD（P3-EXIT 判定提交）建立共享分支（默认 `codex/` 前缀，建议 `codex/phase-4-search`），后续 Phase 4 任务统一在该分支；不在 `codex/phase-3-publishing` 上继续提交。

## 任务边界

- 本项为**契约先行**：定义物理隔离的管理/读者索引与查询边界、事件输入与权限上下文（管理端含全部编校态按 Space 权限；读者只接受 Site Active Publication；浏览器不直接访问 Meilisearch；重建可定位数据来源）。不实现索引投递/查询页面（P4-T002～T005）、不实现指标（T006）、不做重建/重试矩阵（T007）。
- 正式 Schema/OpenAPI/Migration 生成前不把计划文件说成已存在；契约新增走 additive，历史 fixture 逐字节保留。
- 发现与冻结规则或已发布契约冲突时记录并暂停受影响部分，不自行发明产品规则。

## 验证要求（进入 execution 细化时落为具体命令）

- 适用根检查（`pnpm toolchain:check`/`lint`/`test`/`build`/`validate-contracts`/`codegen:check`，Go PATH 用 `$HOME/.go/go1.25.5/bin`；注意 login shell 可能重排 PATH，需要 `bash -c` 显式前置）。
- 四 smoke 与 `pnpm core:integration` 按交付面复跑；新增集成覆盖隔离边界正反例（无权限标题/计数不泄露、读者索引不含草稿/审核中内容）。
- 异步命令持久独立日志（`logs/P4-T001/` 建议沿用仓库惯例 `docs/issues/evidence/logs/P4-T001/`），台账分配/回写加锁，超时不算通过。
- 完成后准备 P4-T002 交接提示词，不自动开始。
