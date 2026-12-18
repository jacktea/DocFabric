# ADR-015 — WorkingCopy read, replace and comparison context

- Status: Accepted
- Date: 2026-10-20
- Scope: P1-T005; runtime evidence belongs to its Issue.

## Context

OpenAPI 0.8.0 already specifies GET/PUT draft and the 412/409 conflict payload.
ADR-004/006 separate mutable saves from exact immutable review snapshots. T004
created initial Locale drafts and Document metadata/list views; it did not save
existing drafts. No new DTO, endpoint or OpenAPI revision is needed here.

## Decision

1. GET/PUT resolve the single Document Project, require explicit Organization
   and Project admission and apply the complete ADR-010 Document exception chain.
   Read visibility covers both its draft and its exact approved Revision.
   A visible caller without edit receives 403 before conflict information;
   invisible/absent Documents and absent Locale variants receive masked 404.
   Project/Space archive blocks writes while reads remain available.
2. The transaction holds the existing Organization permission-generation lock,
   Project/Document locks and exact Locale Variant/WorkingCopy locks until commit.
   This serializes authorization/archive changes and competing saves. It checks
   every field and both concurrency conditions before writing. Failure rolls
   back, including an error after the WorkingCopy UPDATE or at commit.
3. PUT requires full title, five-value Audience, explicit complete applicability,
   formal KDoc and required nullable expectedApprovedRevision. Applicability
   validation shares T004's unique/existing/same-Project rule for every registry
   status. Missing collections never inherit the current Project default.
   Formal KDoc validation includes duplicate block IDs. There is no POST replay
   key, automatic retry, new Revision, editorial transition, approval or publish.
4. The storage version is a random nonce; the exposed workingCopyVersion hashes
   it with the complete WorkingCopy representation, principal and effective role.
   This refines the original migration documentation's raw-token mapping so
   different principals cannot reuse each other's condition. It stays opaque,
   restart-stable and independent of approval numbers and Document metadata.
   ETag is exactly the quoted exposed token. Future T006 must compare through the
   same representation helper and persist that exposed token as
   source_working_copy_version, never substitute the raw storage nonce.
5. Every successful save rotates the nonce, even if content is identical.
   Forward 0011 rotates it whenever approved_revision actually changes; a no-op
   pointer update leaves it unchanged. Thus A→B→A never restores a stale draft
   condition. That trigger also rotates Document metadata_version. No old
   migration or immutable snapshot is modified; no new tables are added.
6. Missing If-Match is 428; weak/wildcard/list/multiple/invalid tags are 400.
   A false If-Match is 412 DOCUMENT_CONFLICT, taking precedence over an approval
   mismatch. A matching tag with mismatched approval basis is 409.
   Context echoes the submitted basis and includes the complete current draft,
   exact quoted token and exact current approved Revision (or null).
   comparable means equality of approval bases, including null=null. There is
   no same-basis comparison when false, no cross-Document/Locale snapshot lookup
   and no conflict data on permission failures.
7. A successful save rotates documents.metadata_version in the same transaction
   because title/Audience/applicability appear in the Document response. Old
   metadata If-Match values therefore fail. T004's existing list snapshots keep
   their original complete representations; new traversals see saved metadata.

## Validation and limits

Real PostgreSQL/HTTP tests exercise initial drafts, full replacement, restart,
same-tag competing saves, deliberate retry, complete 412/409 contexts for null/
same/changed approval bases, exact immutable snapshots, approval A→B→A, actor/
Document/Locale/metadata token isolation, KDoc/reference validation, permission
revocation/direct exceptions, archive freeze, list snapshots and late rollback.

Approval fixtures and the additional Locale are explicit SQL seeds. Review
actions, translation creation, Owner updates, recovery UI, Asset/Snippet business
validation and publication remain outside this task. GET/POST revisions retain
their authorized 501. Organization serialization is a correctness choice, not a
throughput claim; concurrency recovery UI remains Phase 2.

---

## 2026-12-18 修订（P8-T032，显式修订 §7 并对齐 ADR-074 事务外边界）

- Status: **Accepted**（由 `P8-E10` / [P8-T032](../issues/phase-8/P8-T032.md) 显式修订，先于代码实施落盘；依据 [高并发多文档草稿编辑优化规格](../design/high-concurrency-draft-editing-spec.md) §P2）
- Related ADRs: [ADR-057](ADR-057-retire-product-versions-and-publication-v3.md) · [ADR-073](ADR-073-stateless-keyset-list-pagination.md) · [ADR-074](ADR-074-conditional-get-and-out-of-transaction-object-io.md)

保留上文 §1–§7 历史决策原文不改写，针对高并发多文档草稿编辑路径对 §7 与执行边界作出如下明确修订与补充：

1. **显式修订 §7（消除纯正文保存的 `documents` 表双写与事件放大）**：
   - 鉴于 `ProductVersion` 已通过 [ADR-057](ADR-057-retire-product-versions-and-publication-v3.md) 彻底退役，`GET /documents/{documentId}` 与文档列表响应在 WorkingCopy 层面仅暴露各 Locale 变体的 `title`、`audience` 与 `hasUnapprovedChanges`（由迁移 `0007` 引入并经迁移 `0013` 升级为 `body_sha256` 定长摘要比较维护），不包含草稿 `body`。
   - 因此，当一次草稿保存前后 `title` 与 `audience` 均未发生变化（即**纯正文内容更新**）时，Core 不再执行 `UPDATE documents SET metadata_version = ...`：免除对 `documents` 热表及其复合索引的额外行更新，并将单次保存触发的 `outbox_events` 与 `core_change_audit` 写放大减半为仅发射 `document_working_copy` 变更事件。
   - 仅当 `title` 或 `audience` 任一发生变更时，Core 仍必须在同一写事务内旋转 `documents.metadata_version`，使持旧元数据 `ETag` 的竞争请求按原语义返回 `412 RESOURCE_CONFLICT`。
2. **`documents.updated_at` 兼容语义明确化**：
   - 配合上述去双写，`documents.updated_at`（由 `documents_touch_updated_at` 触发器维护并支撑 `documents_project_updated_idx` / `documents_space_updated_idx` Keyset 排序）明确语义为 **Document 级元数据、标题、受众、编校/审阅指针或变体生命周期变更时间**；每次草稿正文保存的精确修改时间由 `document_working_copies.updated_at` 持续记录，保证列表与治理视图按 `updated_at` 排序结果确定且可预期。
3. **单往返响应并发令牌同步语义（衔接 P8-T030）**：
   - 当 `title` 或 `audience` 变化触发 `documents.metadata_version` 旋转时，保存响应同事务计算并返回最新的强 `X-Document-ETag` 与 `X-Document-Governance-ETag`。
   - 当纯正文保存未修改 `title` 与 `audience` 时，`documents.metadata_version` 保持不变：
     - `X-Document-Governance-ETag` 仅依赖 `documents` 行自身字段，以零额外 SQL 查询计算并始终返回当前有效的强 ETag；
     - 若本次正文保存导致 `has_unapproved_changes` 状态发生翻转（`false <-> true`，例如已批准变体首次偏离已批准 Revision，或正文改回与已批准 Revision 等价），`GET /documents/{documentId}` 的表示已变化，响应在同事务计算并返回匹配 `GET /documents/{documentId}` 的最新强 `X-Document-ETag`；
     - 若 `title`、`audience` 与 `has_unapproved_changes` 均未变化，则 `GET /documents/{documentId}` 的 JSON 表示与强 `ETag` 均未发生任何变化，按 OpenAPI `0.104.0` 可选响应头语义省略 `X-Document-ETag`，从而免除写事务内的空间树放置 CTE 与全变体聚合查询，客户端继续沿用已持有的 `documentEtag`。
4. **与 ADR-074 对齐的事务外纯 CPU 边界与锁协议边界**：
   - 将 WorkingCopy 替换请求中不依赖数据库状态的所有纯 CPU 步骤——请求体解析、KDoc V1 Schema 与重复块 ID 校验、PG JSONB 规范文本摘要 `body_sha256` 计算、规范化字节序列化以及单次遍历提取 `documentLink` / `documentRef` / `snippetRef` / Asset / Drawing 引用集合——全部前移至开启 PostgreSQL 事务和获取任何行锁之前执行；合法凭据+合法 `If-Match`+含 `body` 字段请求中的非法 KDoc / 重复块 ID 在开启事务前直接拒绝，实现零数据库连接消耗。
   - 保持 §4 对 `workingCopyVersion` 的定义（storage nonce + principal + effective role + 完整 WorkingCopy 表示）语义逐字节等价，在事务内直接复用前置规范 JSON 字节串构建更新后 `WorkingCopy` 并计算新版本令牌，消除更新前后对大体积 `body` 的两次全量 JSON 编解码；在迁移 `0013` 中通过 `body_sha256` 定长摘要比较与增量式轻量化引用同步（配合 `fillfactor=75` 与紧凑 `autovacuum` 调优）替代每次保存的 JSONB 深度比较与 4 次全树 `$.**` 扫描，同时保留直接 SQL / 导入等路径的兼容回退计算。
   - 本修订**不放宽** §2 及 [ADR-073](ADR-073-stateless-keyset-list-pagination.md) 约定的 `organizations` / `projects` `FOR SHARE` 并发锁序协议；是否需要调整父级共享锁留待 `P8-T034` 真实 1,000 并发压测实证后按需另立 ADR 决策。
