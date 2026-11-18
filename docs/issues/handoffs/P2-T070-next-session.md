# 下一会话提示词：P2-T070

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T070「发布快照与构建单调业务序号契约与持久化」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T070.md、docs/issues/id-readability-plan.md、docs/design/id-readability-and-slug-spec.md、docs/adr/ADR-052-entity-id-readability-slugs.md，以及 P2-T069、P3-EXIT 的最终 Done 证据。

沿用当前活动分支（先核对 git status、实际 HEAD 与 P2-T069 提交，不 reset、覆盖或清理其他任务的工作）。复核 registry 中 P2-T069 与 P3-EXIT 的 Done 证据后，将 P2-T070 由 Planned→Ready→In Progress，登记 Owner 与精确基线。

本项为 Phase B-1（Additive OpenAPI 契约与 PostgreSQL 正向增量迁移）：
1. 契约与生成物：
   - 更新 `api/openapi.yaml`、`api/PROTOCOL.md`，为 PublicationSnapshot / PublicationSnapshotDetail / PublicationBuild / ActivationComparison / RollbackComparison / PublicationHistoryItem 等（按 DTO 实际引用核实）添加只增不删可选或正式 `snapshotNo` / `buildNo` 整数字段；执行 `pnpm codegen` 并通过 `pnpm codegen:check` 与 `pnpm validate-contracts`。
2. 数据库迁移：
   - 新增 `backend/migrations/0049_publication_sequence_numbers.sql`（同步 `backend/migrations/manifest.json`）：
     - `publications` 新增 `snapshot_no integer NOT NULL` 及站点维度的唯一约束 `(site_id, snapshot_no)`，按 `(created_at, id)` 为存量数据回填 `1..N`；
     - `publication_builds` 新增 `build_no integer NOT NULL` 及站点维度的唯一约束 `(site_id, build_no)`，按 `(created_at, id)` 为存量数据回填 `1..N`。
3. Core 事务与读模型：
   - 在 `backend/internal/core/{publications,publication_builds,publication_history,publication_activation,site_previews,sites}.go` 中于站点行锁下原子分配下一个 `snapshot_no` / `build_no`（幂等重放返回同一序号，失败重试不复用旧号），并在读模型中返回 `snapshotNo` / `buildNo`；保持 `Publication V1` Manifest Schema 与历史已激活制品字节零改动。
4. 前端接入：
   - 更新 `apps/admin-web/src/components/sites/` 优先消费服务端权威 `snapshotNo` / `buildNo`（替代 P2-T069 的前端列表推断序号 `chronologicalIndexMap`），保留 `<CopyableId />` 审计入口。

验证与交付：
- 执行 `pnpm toolchain:check`、`pnpm format`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 执行真实 Docker PostgreSQL / RustFS / Meilisearch / Core / Worker 验证：`pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`（含并发创建、幂等重放与存量升级回填及 `ActivePublication` SHA-256 零漂移校验）及站点发布/回滚浏览器回归。
- 记录工作目录、命令、退出码、候选 SHA、未验证项与证据到 `docs/issues/evidence/P2-T070.md` 和 `P2-T070-commands.json`。
- 完成后先标 Review，单独自审范围/差异/验证与依赖（注明自审，非独立审查），再标 Done；同步 Execution Record、`registry.json`、`STATUS.md` 与 `ADR-052`。只做本地提交，不 push/merge/deploy。结束时给出下一候选 P2-T071 的可复制提示词。
```
