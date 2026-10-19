# 下一会话提示词 — P1-T009（只准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行明确授权的 **P1-T009 — 产品版本与默认初始值**。本文件仅作交接；不自动认领、启动其他 Issue、推送或部署。

## 必须读取与真实基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、registry.json、phase-1/README.md、P1-T009.md；依赖 P0-EXIT、P1-T001、P1-T010 的执行记录与正式证据。读取 P1-T003 实现证据、commands、audit 与 ADR-012；旧 Blocked/历史证据保持原字节，只是规格复核材料，不是当前完成状态。

Phase 1 共用 `codex/phase-1-knowledge-core`。P1-T003 实现候选以后续提交记录为准，其后有 Done/交接记录提交；真实最新 HEAD 须在开工核实，不把候选提交当作最新交付：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- backend/internal/core/collections.go
node docs/issues/evidence/P1-T003-audit.mjs
```

main / origin/main / 旧 Phase 0 分支仍固定在 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`，P1 改动只本地。保留已有修改；建立 P1-T009 自己的固定实际基线审计，不改旧审计的固定断言去迁就新状态。

正式输入：所有 ADR（重点 009/010/011/012 与权限矩阵）；api/openapi.yaml 0.6.0、PROTOCOL、README、fixture（25 操作；26 个序列）；backend/migrations/manifest.json、0001～0008 及 README（`project_versions` 表自 0001 存在：UNIQUE(project_id,id)，projects.default_product_version_id 复合 FK）；backend/internal/core 的 projects / permissions / permissions_guard / projects_http / spaces / collections、server、四份真实 integration tests；生成 coreapi/api.gen.go / packages/core-client 和 codegen 文档。不存在 docs/plans/PHASE-1.md，详细 Phase Plan 为 docs/issues/phase-1/README.md。

产品依据：最终冻结 APPROVED 决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX；产品版本原型 `f02bdc8ccb33426b8de9c424de5f7339` 及附带纠正；冻结规则"默认产品版本只影响后续新建文档/FAQ/站点初始值，不改既有适用版本/来源规则"。

## 范围与边界

核实 P0-EXIT、P1-T001、P1-T010、P1-T003 Done 及证据有效，补齐 ProjectVersion CRUD/重名/状态与默认值接口的实际执行规格（现有 25 个正式操作中没有 ProjectVersion 端点；updateProject 已接受 defaultProductVersionId 且校验同 Project 存在，不重复发明），须正式扩展 OpenAPI、fixture 并重新生成，不伪称已有，然后 Ready → Owner/model/实际 HEAD/cwd → In Progress。

P1-T003 已交付：四个 Collection 结构操作（治理为 Project administrator/manage_project 语义；移动/排序在单事务内密集重排兄弟组并轮换 `collections.metadata_version` 令牌）、`createCollection` 24h 路径重放、`listCollections` 15 分钟快照 cursor、`getDocument`/`updateDocument` membership 整集替换（Document 作用域 edit + 同 Space/Primary 校验 + `documents.metadata_version` If-Match；清空 membership 保留 identity）。不要重做或退回这些决定；`pendingHandler` 已不含 /documents/{id} GET/PATCH 分支。P1-T004 依赖本项完成后才可开工。

版本默认值语义：新建 Project 默认 null；修改默认只影响后续新建的初始值（文档/FAQ/Site 归后续任务，本项只交付接口与规则验证）；不改既有 applicableProductVersionIds 或任何来源规则；不实现 Branch、复制或迁移。遵守 PROTOCOL 的 If-Match/Idempotency-Key/cursor 与同形 404 义务；版本操作沿用 ADR-010 权限（读沿项目可见性，治理/默认值变更按 manage_project 语义复核，如实记录选择）。若发现真实规格缺口或冻结规则冲突，记录具体来源/影响并暂停受影响部分；继续不受影响且已授权的工作。

## 验收与交付

实际 PostgreSQL/HTTP 验证：重名（同 Project 唯一）正反例、跨 Project 隔离与隐藏、默认切换前后新建对照（旧行不变）、状态（维护/归档）允许操作矩阵、无权限/归档 Project 拒绝、条件并发/幂等/失败原子性。API/fixture/mock 不代替真实业务集成。

按改动运行根 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、core:integration（当前 424 条真实响应回归）、db:smoke（显式 `PGDATABASE=docfabric_migration_smoke`）、db:constraints、server:smoke、worker:smoke；迁移 smoke 不用应用库。记录每个命令 cwd、退出码、失败修复与未验证项（db-smoke/db-constraints 与 openapi/api-protocol 测试中的表数、用例与序列计数断言需随新增表/条目同步，P1-T002/T003 已有先例）。

先 Review，单独自审或独立审查如实注明，通过后才 Done；同步 Issue、registry、STATUS 与关联 ADR/正式合同/fixture。只本地提交并报告实际 SHA，未获 push/部署授权。完成后提供下一条可复制的新会话提示词（预计 P1-T004，其依赖届时全部满足），只准备、不自动执行。
