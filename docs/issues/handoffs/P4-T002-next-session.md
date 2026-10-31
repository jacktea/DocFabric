# 下一会话提示词 — P4-T002（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P4-T002 — 管理端内容投影与权限**。本提示词在用户授权后执行；一次只完成 `P4-T002` 一项任务，不自动遍历 Phase 4 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 26 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（重点 Phase 4 — Search 与 10 项冻结规则第 9 条）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p4-exit`。
2. 读取本项与前置：[P4-T002 规格](../phase-4/P4-T002.md)、[P4-T001 规格](../phase-4/P4-T001.md) 与其 [证据](../evidence/P4-T001.md)（含 Limitations 与"权限只在查询期解析"的边界）、[P4-T001 自审](../evidence/P4-T001-review.md)（其结论明确建议由另一执行模型独立复核两项设计判断）；Phase 4 概览 `docs/issues/phase-4/README.md`。
3. **必读前置契约（P4-T001 交付，本项的形状来源）**：
   - [ADR-030](../../adr/ADR-030-search-projection-isolation.md) — 隔离边界、事件分类与重建定位的正式决策。
   - `packages/search-projection-schema/manifest.json` — 两个索引 uid、键命名空间、事件分类（trigger/permission/candidate/irrelevant）、权限上下文、重建 locator。
   - `packages/search-projection-schema/admin-document.schema.json` — 管理投影文档的封闭形状（本项写出的每条文档必须通过它）。
   - `packages/search-projection-schema/fixtures/cases.json` 与 `scripts/search-projection-contract.mjs` — 现有 13 条共享用例与校验器；**本项若扩展管理投影形状，必须同时扩展用例与校验器**，否则根 `validate-contracts` 会因未认领内容失败关闭。
4. 读取管理侧既有实现：`backend/internal/core/working_copies.go`、`revisions.go`（编校态与审批指针转移）、`permissions.go`/`permissions_guard.go`（有效权限合成：Project membership + Space grant + Document 例外）、`documents.go`、`spaces.go`、`collections.go`；`backend/migrations/0001_core.sql`、`0003_data_constraints.sql`、`0011_working_copy_context.sql`。
5. 读取 Worker/Outbox 语义：[ADR-002](../../adr/ADR-002-modular-monolith.md)、[ADR-019](../../adr/ADR-019-core-change-events-audit.md)、[ADR-023](../../adr/ADR-023-publication-build-candidates.md)，实现先例 `backend/internal/worker/outbox.go`（`FOR UPDATE SKIP LOCKED` claim、`MarkProcessed`/`MarkFailed`、attempts、死信）与 `backend/internal/worker/publication_builds.go`（选择性消费者 `publication-builder-v1`，只处理 `publication_build`）——**本项的搜索索引消费者应沿用同一模式**，不另造投递机制。
6. 读取事件契约 `api/events/change.schema.json`（31 来源 / 40 写操作）与 `api/events/audit.schema.json`；读取 Meilisearch 基础设施 `deploy/compose.yaml`（v1.55.0、127.0.0.1:7700、`MEILISEARCH_MASTER_KEY`）与 `deploy/README.md`（"索引由后续阶段的应用代码按需创建"）。
7. 读取原型与验收口径：`docs/design/REVIEW-INDEX.md`（管理端搜索 `ce18655b44aa48dd935183fc8eae0953`）、`docs/design/state` 中"管理搜索"行、`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved` 规则 9。注意原型纠正：管理端搜索页面**不展示**索引/同步类技术说明。
8. 先现场检查 Git 状态并复跑本项固定基线审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P4-T001-audit.mjs
```

`P4-T001-audit.mjs` **exit 0 才可开工**。它是 P4-T001 的冻结审计（基线 `ff59180`）；P4-T002 认领后 registry 推进会使它按预期失败（Gate/Issue 冻结基线的正常行为，参见 P4-T001 台账里 `150-p3-exit-audit-after-delivery.log` 的同型记录）。开工判定用**认领前**的那次运行结果，并在台账中如实登记两次。

## 分支

沿用 Phase 4 共享分支 `codex/phase-4-search`（P4-T001 已在其上完成）。不要新建分支，不要切回 `codex/phase-3-publishing` 提交。

## 任务边界（严格）

本项**只做管理侧投影与权限**，不做查询与页面：

- 交付：把授权范围内 WorkingCopy、审核中与其他编校态的当前内容投影进管理索引；实现事件驱动的增量投递（Outbox 消费者）；实现可定位重建（按 `projectId`）。
- 不交付：管理端搜索 HTTP 操作与页面（P4-T003）、读者侧任何内容（P4-T004/T005）、指标（T006）、重建/重试/权限变更完整矩阵（T007）、联合验收（T008）。
- 契约新增走 additive：`admin-document.schema.json` 若需新字段必须版本化或显式记录兼容理由，并同步 `manifest.json`/`cases.json`/校验器/单测；历史 fixture 逐字节保留。
- 可能需要新增迁移（如索引投递游标/幂等表）。若新增，必须追加 0027 并更新 `backend/migrations/manifest.json`（26→27），同步所有断言迁移数的地方（固定审计、`db:smoke`/`db:constraints` 输出、STATUS 记录）；不得修改既有 26 份迁移。
- **不要**把未实现的管理搜索查询能力写成已存在；不要预置 OpenAPI 占位操作（那属 P4-T003）。
- 浏览器侧不得出现 Meilisearch 索引名或凭证（合同已有扫描断言，违反会直接失败）。

## 必须保持的产品语义（本项最易出错的四条）

1. **权限不进索引**：`manifest.json` 已把 `project_membership`/`space_grant`/`document_grant` 定为 `permission`（`permissionReindex: false`）。索引文档不含 ACL/角色/权限快照；权限在查询期由 Core 有效权限合成。若你认为某场景必须在索引里存权限位，**先停下来记录冲突**，不要自行发明。
2. **管理侧覆盖全部编校态**：`draft`/`in_review`/`approved`/`archived` 都必须可检索；正文真源是 WorkingCopy（草稿保存即改变可检索文本），不是已批准修订。
3. **边界指针必须与库约束一致**：`in_review` 必须有 `reviewRevision`、`approved` 必须有 `approvedRevision`（`0003_data_constraints.sql` 两条 CHECK）；投影不得产生违反它们的文档，校验器会拒。
4. **管理侧不因发布而改变**：`publication_snapshot`/`publication_build`/`publication_activation`/`publication_rollback`/`site_deactivation` 在管理侧均为 `irrelevant`；不要订阅它们。

## 验收标准落点（开工细化时写进 Issue 的 execution 规格）

- **无权限标题/计数不泄露**：投影数据本身不含 ACL，因此本项要证明的是"索引中不出现权限位、且 removed/禁止的内容不会因索引残留而可见"。至少覆盖：撤权后索引不做额外保留（无权限快照可泄漏）、Document 例外（`document_grant`）不被烘焙进索引、归档 Space 的文档仍可按管理权限检索但不因此扩大范围。
- **编辑/审核目标区分正确**：`draft` 与 `in_review`/`approved` 的文档形状可区分（`editorialState` + 精确指针），且 WorkCopy 正文与已批准修订正文不混淆（不得把 approved revision 的正文写成 draft 的可检索文本或反之）。
- **删除/归档与权限变化按已定义范围更新**：Space 归档、Project 归档、文档归档（`editorial_state='archived'`）、Document 删除（若合同定义）各自的索引更新行为必须与 `manifest.json` 的事件分类一致；权限变化**不**触发重索引但查询期立即生效（本项不实现查询，因此须以"索引不存权限"的静态证据 + 后续 Issue 的运行证据衔接，不要越权声称已证明）。
- **失败与可定位性**：消费者 claim/失败/重试/死信行为沿用 Outbox 语义并留证据；重建可按 `projectId` 定位全部真源行。

## 验证要求

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。Go PATH 用 `bash -c 'export PATH=$HOME/.go/go1.25.5/bin:$PATH; ...'` 显式前置（login shell 会重排 PATH；P3-EXIT 曾因此首跑失败，需双录）。
- 四 smoke：`pnpm db:smoke`、`pnpm db:constraints`、`pnpm server:smoke`、`pnpm worker:smoke`。
- `pnpm core:integration`，并**新增管理投影的真实集成覆盖**：一次性 PostgreSQL + RustFS + 真实 Meilisearch（compose 中 `127.0.0.1:7700`；若本地未启动需在台账中如实记录环境不可用，不得以假通过替代）+ 真实 Worker 消费者。至少覆盖正反例：草稿/审核中内容进入管理索引、投影文档通过 `admin-document.schema.json` 校验、索引内不含权限字段、事件驱动增量与重建一致。
- 若新增 Meilisearch 依赖需启动服务，用受管后台任务并记录精确 URL/端口与清理方式；不要修改 `deploy/compose.yaml` 的既有服务定义（可按需在本地启动）。
- 异步命令持久独立日志到 `docs/issues/evidence/logs/P4-T002/`；台账 `docs/issues/evidence/P4-T002-commands.json` 每项记录实际 cwd、命令、退出码、结果与日志路径，**超时不算通过**。
- 完成后标记 Review → （无第二执行者时）标注"自审"的自审 → Done，并同步 `docs/issues/phase-4/P4-T002.md` Execution Record、registry（status/specification/owner/review）与 `STATUS.md`。
- 新增固定审计 `docs/issues/evidence/P4-T002-audit.mjs`，模式照 `P4-T001-audit.mjs`：固定基线字节比对、允许文件白名单、registry 仅目标 Issue 漂移、契约/迁移计数断言、台账 cwd 与退出码校验、历史文件受保护。
- 完成后**准备 P4-T003 交接提示词**（`docs/issues/handoffs/P4-T003-next-session.md`），不自动开始。

## 交付前自检清单

- [ ] `node docs/issues/evidence/P4-T002-audit.mjs` exit 0。
- [ ] 索引文档 100% 通过 `admin-document.schema.json`；跨投影仍被读者 Schema 拒收。
- [ ] `manifest.json` 未被削弱：事件分类仍全量覆盖 31 kind，管理 trigger 集未新增发布类事件。
- [ ] 索引文档不含权限/角色/ACL 字段（可加断言直接扫投影字段名）。
- [ ] 无 OpenAPI 操作、无页面、无读者侧改动。
- [ ] 迁移若新增则 manifest 与全部迁移计数断言同步（否则固定审计失败）。
- [ ] 未 push/merge/deploy；未启动 P4-T003。
