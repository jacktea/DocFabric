# 下一会话提示词 — P1-T004（只准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行明确授权的 **P1-T004 — Document identity、Variant 与元数据**。本文件仅作交接；不自动认领、启动其他 Issue、推送或部署。

## 必须读取与真实基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、registry.json、phase-1/README.md、P1-T004.md；依赖 P0-EXIT、P1-T003、P1-T009 的执行记录与正式证据。读取 P1-T009 实现证据、commands、audit 与 ADR-013；旧 Blocked/历史证据保持原字节，只是规格复核材料，不是当前完成状态。

Phase 1 共用 `codex/phase-1-knowledge-core`。P1-T009 实现候选以后续提交记录为准，其后有 Done/交接记录提交；真实最新 HEAD 须在开工核实，不把候选提交当作最新交付：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- backend/internal/core/versions.go
node docs/issues/evidence/P1-T009-audit.mjs
```

main / origin/main / 旧 Phase 0 分支仍固定在 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`，P1 改动只本地。保留已有修改；建立 P1-T004 自己的固定实际基线审计，不改旧审计的固定断言去迁就新状态。

正式输入：所有 ADR（重点 009/010/011/012/013 与权限矩阵）；api/openapi.yaml 0.7.0（16 路径 29 操作，合同已含 `createDocument`/`listProjectDocuments`/`listSpaceDocuments` 但仍诚实 501）、PROTOCOL、README、fixture（96 操作用例；247 个序列交换 / 28 个序列）；backend/migrations/manifest.json、0001～0009 及 README（`project_versions` 现有 key/status/metadata_version 与 `UNIQUE(project_id,key)`；documents/variants/working_copies 表结构）；backend/internal/core 的 projects / permissions / permissions_guard / projects_http / spaces / collections、versions、server、五份真实 integration tests；生成 coreapi/api.gen.go / packages/core-client 和 codegen 文档。不存在 docs/plans/PHASE-1.md，详细 Phase Plan 为 docs/issues/phase-1/README.md。

产品依据：最终冻结 APPROVED 决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX；文档管理原型 `1bfebb39ecba44d7bc775b4dd6c84205` 与文档编辑器原型 `2a1a373c9e1b44b6a5c595b7ebe21bdc` 及附带纠正（Editor V2 五条微修正）；冻结规则见 AGENTS.md。合同中 `CreateDocument` 的 `applicableProductVersionIds` 约定：省略才以 Project 默认初始化（默认 null 时 []），显式 [] 为没有选择；保存请求必须明确完整集合。

## 范围与边界

核实 P0-EXIT、P1-T003、P1-T009 Done 及证据有效，补齐三个文档操作的实际执行规格后 Ready → Owner/model/实际 HEAD/cwd → In Progress。合同 0.7.0 已定义三个端点，不需要新增路径：实现 `createDocument`（唯一 Space 归属、初始 Locale WorkingCopy、membership 同 Space/Primary 校验、KDoc 正文经正式 validator、`applicableProductVersionIds` 显式集合或默认初始化——引用须为同 Project 存在的版本并复用 ADR-013 注册表语义，不重复发明）、`listSpaceDocuments`、`listProjectDocuments`（权限过滤聚合、按 identity 聚合不复制、快照 cursor）。 Locale variant 唯一、audience 五枚举、owner 元数据。如确需合同扩展（例如新字段/错误语义），先正式扩展 OpenAPI、fixture 并重新生成，不伪称已有。

P1-T003 已交付 getDocument/updateDocument（membership 整集替换，documents.metadata_version If-Match）；P1-T009 已交付版本注册表与默认值规则（updateProject 默认资格校验、状态矩阵）。不要重做或退回这些决定；Document 行现在仍由测试 SQL 种子构造，本项把它改为正式 HTTP 创建路径。`/draft` GET/PUT 与 `/revisions` POST/GET 归 P1-T005/T006，保持 501。遵守 PROTOCOL 的 If-Match/Idempotency-Key/cursor 与同形 404 义务；编辑权限沿 ADR-010 Document 例外链。若发现真实规格缺口或冻结规则冲突，记录具体来源/影响并暂停受影响部分；继续不受影响且已授权的工作。

## 验收与交付

实际 PostgreSQL/HTTP 验证：创建（省略/显式/空集合的适用版本初始化对照、无效引用与跨 Project 版本拒绝、KDoc 非法正文拒绝、同 Space membership/Primary 违例、locale/audience 形状、幂等重放与失败原子性）、列表（Space 作用域与 Project 聚合、权限过滤不泄露标题/计数、Collection 过滤依赖同 Space、cursor 绑定/失效）、唯一 Space 归属与跨 Project 掩蔽 404、归档 Project/Space 拒绝创建、并发创建恰一次。API/fixture/mock 不代替真实业务集成。

按改动运行根 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、core:integration（当前 494 条真实响应回归）、db:smoke（显式 `PGDATABASE=docfabric_migration_smoke`）、db:constraints、server:smoke、worker:smoke；迁移 smoke 不用应用库。记录每个命令 cwd、退出码、失败修复与未验证项（若新增表/条目，db-smoke/db-constraints 与 openapi/api-protocol 测试中的计数断言需同步；P1-T002/T003/T009 已有先例）。

先 Review，单独自审或独立审查如实注明，通过后才 Done；同步 Issue、registry、STATUS 与关联 ADR/正式合同/fixture。只本地提交并报告实际 SHA，未获 push/部署授权。完成后提供下一条可复制的新会话提示词（预计 P1-T005 或 P1-T007，按届时依赖满足情况确定），只准备、不自动执行。
