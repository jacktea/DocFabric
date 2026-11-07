# 下一会话提示词 — P5-T002（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P5-T002 — 普通多分类与关联文档**。本提示词在用户授权后执行；一次只完成 `P5-T002` 一项任务，不自动遍历 Phase 5 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、正式契约与 29 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（重点 Phase 5「FAQ 支持普通多分类、未分类」与第 8 条默认版本规则）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p5-exit`。
2. 读取 Phase 5 概览与任务规格：`docs/issues/phase-5/README.md`、`docs/issues/phase-5/P5-T002.md`（当前 **Planned / outline / owner null**，须先按 Refinement 补齐 execution，经复核后才可从 Planned 转 Ready）、`docs/issues/DEPENDENCIES.md`、`docs/issues/TRACEABILITY.md`（`faq-management` / `faq-editor` 行）。
3. 读取 P5-T001 交付与边界：[P5-T001 证据](../evidence/P5-T001.md)、[自审](../evidence/P5-T001-review.md)、[台账](../evidence/P5-T001-commands.json)、[ADR-032](../../adr/ADR-032-project-faq-editorial.md)、`docs/issues/phase-5/P5-T001.md` Execution Record。确认 FAQ identity/Locale、WorkingCopy、Revision、归档与事件边界已交付且 **FAQ 不归 Space、无 Primary、无分类 ACL**。
4. 读取设计基线：`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`（FAQ 属 Project、分类不引入 Primary Collection 或 Collection 权限、编校/发布分离）、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；关联原型 FAQ 管理 `ada5d4798422499096023a1174c57049`、FAQ 编辑器 `40155919caa34f0285b7c49a3212501d`（视觉以原型索引与最终决定共同判定；本项 UI 归 P5-T003）。
5. 读取正式契约与架构：`api/openapi.yaml`（当前 **0.31.0 / 101 操作 / 65 路径**）、`api/PROTOCOL.md`（FAQ editorial 节）、`api/fixtures/cases.json`（**309**）与 `protocol.json`（**775**）、`api/events/change.schema.json`（**36 来源 / 45 写操作**）、ADR-004/015/016/019/030/032、`backend/migrations/manifest.json`（**29 迁移 / 82 表**）。重点阅读 `backend/internal/core/faqs.go`、`faq_working_copies.go`、`faq_revisions.go`、`backend/migrations/0029_faq_editorial.sql`，以及 `backend/internal/search/{classification,reader_classification}.go` 的 `irrelevant` 分类模式。
6. 现场检查 Git 状态并固定开工 HEAD：

```sh
git status --short --branch
git rev-parse HEAD
git log -3 --oneline
```

## 分支

继续使用 Phase 5 共享分支 `codex/phase-5-faq`（P5-T001 交付为本地提交，未 push）。不从 main 或 Phase 4 分支重新开线；不在 `codex/phase-4-search` 上提交。

## 任务边界

- 本项为 FAQ 普通多分类（0..N）、未分类、分类管理与关联 Document 引用。分类属于 Project，不是 Collection，不形成 `collection_documents`、不设 Primary、不设分类 ACL、不因分类产生 FAQ 副本；同一 FAQ 在同一 Locale 只有一份内容。
- 关联 Document：仅同 Project 引用；不复制文档内容、不改变文档归属 Space；引用缺失/无权/归档等状态必须明确且与既有 Document 掩码口径一致；Document 的编校状态机不应用到 FAQ。
- **不实现** UI（P5-T003）、FAQ 发布来源/读者页面（P5-T004）、FAQ 索引与搜索（P5-T005）；不激活站点、不写 Publication、不进入读者索引。
- 正式 Schema/OpenAPI/Migration 生成前不把计划文件说成已存在；契约新增走 additive，历史 fixture 逐字节保留；不以 mock/静态页面代替业务完成。
- 若新增 FAQ 分类/关联表产生 Core 事件，必须在 admin/reader 两个既有搜索投影中显式分类（预期 `irrelevant`，P5-T005 才拥有 FAQ 索引），并同步 `packages/search-projection-schema/manifest.json` 与事件 schema（如新增来源/写操作）。
- 发现与冻结规则或已发布契约冲突时记录具体文件、冲突点和影响，暂停受影响部分并报告，不自行发明产品规则。

## 实现要点（进入 execution 细化时以正式契约为准）

- 迁移从 `0030_` 开始，forward-only；manifest 追加；旧 29 份迁移字节不改。表计数与 `z_core_change` 触发器计数按实际结果更新 `scripts/db-smoke.mjs`、`scripts/db-constraints.mjs` 的硬编码断言与逐名清单，并为新约束补存储负例。
- 分类 identity、排序/重命名、归档或删除语义需在 Refinement 阶段依据设计基线确定；不得引入 Primary 或“每分类一份 FAQ”。
- 关联文档的读取必须复用当前 Project/Space 权限链；invisible/archived 引用返回明确状态，不得泄露标题或计数；写入需要相应 Project 角色与归档检查。
- 幂等 POST（如创建分类/绑定引用）沿用既有 Idempotency-Key + 24h replay、撤权/归档先于 replay、强 ETag 条件写模式；跨 Project 一律 404 同形。
- 事件/审计与内容变更同事务；不可变历史（如适用）由 DB 触发器保证；不得复用 Document/Collection ACL 语义。
- 更新计数断言：`scripts/openapi-contract.test.mjs`（operations/cases）、`scripts/api-protocol.test.mjs`（protocol）、`scripts/db-migrate.test.mjs`（迁移数）、`scripts/search-projection-contract.test.mjs`（kinds/矩阵）；新增操作需注册到 `scripts/openapi-contract.mjs` 的 `routes` 与 codegen。

## 验证要求

- 适用根检查：`pnpm toolchain:check` / `lint` / `test` / `build` / `validate-contracts` / `codegen:check`；Go PATH 用显式 `PATH=$HOME/.go/go1.25.5/bin:$PATH`（login shell 会重排 PATH）。
- 四 smoke 与 `pnpm core:integration` 按交付面复跑；新增集成覆盖分类 0..N/未分类、不产生副本、无 Primary/ACL、跨 Project 掩码、引用缺失/无权/归档、归档冻结写、重复/并发与失败回滚、事件不被搜索消费者误消费、Publication/索引不变。
- `pnpm db:smoke` / `db:constraints` 真实 PostgreSQL fresh+upgrade；如新增表/触发器，更新计数与逐名断言并补负例。
- UI 不适用本项（P5-T003）；不得以截图替代权限/原子性证据。
- 异步命令持久独立日志（`docs/issues/evidence/logs/P5-T002/`），台账分配/回写加锁，超时不算通过；失败日志保留、如实登记。
- 完成后更新 Issue Execution Record、`registry.json` 与 `STATUS.md`；实现后先 Review，自审通过才 Done（无第二执行者时注明“自审”）；准备 P5-T003 交接提示词，不自动开始。

## 已知基线风险

- FAQ 事件的 target/versions 已由 0029 的 `core_capture_faq_change` 生成并在两个投影中忽略；新增 kind 必须补齐 schema 条件并重跑 `core:integration`。
- `faq_archive_guard` 同时挂 3 张表；`db-constraints` 的 guard 名单只放单触发器名称，新增多表 guard 时沿用行为断言而不是重复列名。
- OpenAPI 的 FAQ 拒绝响应必须声明 `Cache-Control`（P5-T001 首轮曾因缺失导致生成器裸 body 别名与 spike panic）。
- Fixtures 为手写 JSON，短数组需符合 Prettier 输出；`registry.json` 编辑后运行 Prettier，避免整文件格式 churn。
