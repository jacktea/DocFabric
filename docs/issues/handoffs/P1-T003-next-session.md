# 下一会话提示词 — P1-T003（只准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行明确授权的 **P1-T003 — Collection membership 与结构操作**。本文件仅作交接；不自动认领、启动其他 Issue、推送或部署。

## 必须读取与真实基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、registry.json、phase-1/README.md、P1-T003.md；依赖 P0-EXIT、P1-T002 的执行记录与正式证据。读取 P1-T002-implementation 证据、commands、audit 与 ADR-011；旧 Blocked/历史证据保持原字节，只是规格复核材料，不是当前完成状态。

Phase 1 共用 `codex/phase-1-knowledge-core`。P1-T002 实现候选为 `69eed8ccca7f51e30e47a6f620b06b912a0410c0`，其后有 Done/交接记录提交；真实最新 HEAD 须在开工核实，不把候选提交当作最新交付：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- backend/internal/core/spaces.go
node docs/issues/evidence/P1-T002-audit.mjs
```

main / origin/main / 旧 Phase 0 分支仍固定在 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`，P1 改动只本地。保留已有修改；建立 P1-T003 自己的固定实际基线审计，不改旧审计的固定断言去迁就新状态。

正式输入：所有 ADR（重点 002/004/006/008/009/010/011）；api/openapi.yaml 0.5.0、PROTOCOL、README、fixture（21 操作；space 生命周期与双归档已运行）；backend/migrations/manifest.json、0001～0007 及 README；backend/internal/core 的 projects / permissions / permissions_guard / projects_http / spaces、server、三份真实 integration tests；生成 coreapi/api.gen.go / packages/core-client 和 codegen 文档。不存在 docs/plans/PHASE-1.md，详细 Phase Plan 为 docs/issues/phase-1/README.md。

产品依据：最终冻结 APPROVED 决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX；空间内容结构 `1677ec2b21ab4fd4b0f515b45758fb12` 及附带纠正。

## 范围与边界

核实 P0-EXIT、P1-T002 Done 及证据有效，补齐 Collection CRUD/排序/membership 操作的实际执行规格（现有 17 个正式操作中没有 Collection 端点，须正式扩展 OpenAPI、fixture 并重新生成，不伪称已有），然后 Ready → Owner/model/实际 HEAD/cwd → In Progress。

P1-T002 已交付：六个 Space 生命周期操作、`spaces.metadata_version` ETag/If-Match、权限过滤快照 cursor（`space_list_snapshots`）、含路径 Project 的 24h 创建重放（`space_create_requests`）、`archiveProject`/`archiveSpace`（无正文 POST + Idempotency-Key，已归档 no-op，父归档 409）、归档冻结与既有历史保持；`authorization.role` 取适用来源最高链值（ADR-011）。不要重做或退回这些决定；`pendingHandler` 已不含 spaces 分支。

Collection 不形成 ACL、不是发布导航、不是物理 Folder；membership 是同 Space 同 identity 的引用（0..N、Primary 最多一且可空），移除 membership 不删除/归档 Document。结构操作（创建/重命名/移动/排序）与 membership 替换须在自己的提交事务内复用有效权限（`manage_project` 语义沿用 ADR-010/011：Project administrator 治理结构）与归档检查；遵守 PROTOCOL 的 If-Match/Idempotency-Key/cursor 与同形 404 义务。Document identity 本身归 P1-T004，本项不创建 Document。若发现真实规格缺口或冻结规则冲突，记录具体来源/影响并暂停受影响部分；继续不受影响且已授权的工作。

## 验收与交付

实际 PostgreSQL/HTTP 验证：同 Space/跨 Space membership 正反例、Primary 约束（含唯一部分索引）、移除 membership 保留 Document、结构操作事务一致、归档拒绝、权限/并发/失败原子性与隐藏泄露。API/fixture/mock 不代替真实业务集成。

按改动运行根 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、core:integration（当前 309 条真实响应回归）、db:smoke（显式 `PGDATABASE=docfabric_migration_smoke`）、db:constraints、server:smoke、worker:smoke；迁移 smoke 不用应用库。记录每个命令 cwd、退出码、失败修复与未验证项（注意 db-smoke/db-constraints 与 openapi/api-protocol 测试中的表数、用例与序列计数断言需随新增表/条目同步，P1-T002 已有先例）。

先 Review，单独自审或独立审查如实注明，通过后才 Done；同步 Issue、registry、STATUS 与关联 ADR/正式合同/fixture。只本地提交并报告实际 SHA，未获 push/部署授权。完成后提供下一条可复制的新会话提示词，只准备、不自动执行。
