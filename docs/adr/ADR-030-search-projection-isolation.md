# ADR-030 — 隔离的管理/读者搜索投影边界

- Status: Accepted（P4-T001 合同交付；不交付索引、查询接口与消费者）
- Date: 2026-10-31
- Scope: 两套搜索投影的索引身份、文档形状、事件输入、权限上下文、查询边界与重建定位
- Supersedes: 无（承接 [ADR-005](ADR-005-search-projection.md) 未细化的隔离实现边界）

## Context

[最终冻结决定](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)规则 9 要求"管理搜索按 Space 权限检索全部编校状态；读者仅检索当前 Site 的 Active Publication；两套索引和查询物理隔离，禁止无权限标题/计数泄露"。[ADR-005](ADR-005-search-projection.md) 把搜索定为可重建投影并冻结了真源与权限覆盖范围，但没有定义两侧索引的身份、文档形状、事件订阅与事件互斥，也没有规定"重建如何定位数据来源"。

Phase 3 已交付精确 Publication 快照、构建制品、激活 head、回滚与站点停用（[ADR-022](ADR-022-publication-snapshot-generation.md)、[ADR-026](ADR-026-publication-activation.md)、[ADR-027](ADR-027-publication-history-rollback.md)、[ADR-029](ADR-029-site-deactivation-archive-reader.md)），[ADR-005](ADR-005-search-projection.md) 的 Follow-ups 明确把两套 Search API/索引/重建留给 Phase 4。P4-T001 的职责只到"契约先行"：把隔离边界写成可校验的正式合同，索引投递与查询页由 P4-T002–P4-T005 承接，指标与重建矩阵由 P4-T006/T007 承接。

## Decision

1. **两套投影是两个独立合同对象，不是一个带过滤参数的对象**。正式合同位于 [packages/search-projection-schema](../../packages/search-projection-schema/README.md)：`manifest.json` 固定隔离元数据，`admin-document.schema.json` 与 `reader-document.schema.json` 各自封闭（`additionalProperties: false`）。两侧使用不同索引 uid（`docfabric_admin_v1` / `docfabric_reader_v1`）、不同文档 Schema、不同键命名空间（`adm:` / `rdr:`）与不同查询入口。任何一侧文档都不能通过另一侧校验：`projection` 字段是精确判别器，跨索引投递得到确定性的单一诊断而不是结构错误的并集。
2. **管理投影覆盖全部编校态，真源是可访问 Core 内容**。`editorialState` 取全量四态 `draft`/`in_review`/`approved`/`archived`；正文来自 WorkingCopy（管理检索索引编辑者正在编辑的文本，未提审草稿同样可检索）；`approvedRevision`/`reviewRevision` 精确表达审批上下文，并强制满足数据库已冻结的约束（`in_review` 必须有精确审核目标、`approved` 必须有精确批准修订）。文档键内嵌 `projectId`，因此重建按 Project 定位。
3. **读者投影只接受 Site Active Publication**。文档键内嵌 `siteId` 与 `publicationId`，正文、标题、路由与精确修订全部来自 Manifest V1 的 `documents` 条目，`localeFallback` 必须与 `actualLocale` 一致（回退不得呈现为已翻译）。读者投影不携带编校态、WorkingCopy 版本、Space 归属或任何权限字段。
4. **事件输入物理互斥，且分类是全量封闭的**。`manifest.json` 的 `eventClassification` 必须覆盖 Core Events V1 的全部 31 个 target kind、且每个 kind 只有一个归属：`trigger`（触发重索引）、`permission`（只影响查询期有效权限）、`candidate`（候选态，永不使读者内容可检索）、`irrelevant`（与该投影无关）。共享用例断言：同一 kind 不得同时触发两侧；读者侧触发集只允许 `publication_activation`/`publication_rollback`/`site_deactivation`；`publication_snapshot`/`publication_build`/`publication_build_intent`/`site_preview`/`site_audience_confirmation` 恒为候选。静态数据驱动的分类使新增 Core 事件类型必须显式表态，不会默认进入检索。
5. **权限不是投影内容，只在查询期解析**。两侧均声明 `accessContext.resolvedAt = "query-time"`、`staleIndexNeverAuthorizes = true`、`denialLeaksCounts = false`、`audienceAuthorizes = false`，且 `permissionReindex = false`：`project_membership`/`space_grant`/`document_grant` 事件归为 `permission` 而不是 `trigger`。理由：把 ACL 写进索引就等于让陈旧索引成为授权来源；ADR-005 要求的标题/摘要/高亮/分页/聚合/计数覆盖必须在查询期用 Core 有效权限裁剪，拒绝路径不得返回隐藏结果计数。管理侧 `documentKey` 内嵌 `projectId`/`documentId` 正是让查询期权限合成可定位到 Space 与 Document 例外。
6. **浏览器永不直连 Meilisearch**。合同声明 `browserAccess.direct = false`、网关为 `core-server`、凭证 server-only，并由检查器扫描 `apps/` 与 `packages/` 下的前端源文件，出现 `meili` 或 `:7700` 即失败。查询入口在合同里明确标注 `httpContract: "not-delivered-in-p4-t001"`，避免把计划中的操作说成已存在。
7. **重建可以定位数据来源**。每个投影的 `rebuild` 固定重建单元与 locator：管理侧 `projectId` + 9 张 Core 内容表；读者侧 `siteId`+`publicationId` + 5 张发布表，激活门为 `site_activation_heads.build_id` 属于 `sites.current_publication_id` 的精确快照且 `sites.serving_state = 'active'`。两侧 `neverReads` 交叉互斥（管理侧不得读发布表，读者侧不得读 WorkingCopy/Variant/Revision），且 `rebuild.tables` 必须全部是冻结迁移中真实存在的表——表名漂移会立刻让合同失败。这使"重建可定位真源"从文档承诺变成可执行断言。
8. **本合同不新增 OpenAPI、迁移或事件**。OpenAPI 仍为 **0.24.0 / 89 操作 / 57 路径**，迁移 **26 份 / 71 表**，事件 **31 来源 / 40 写操作**。搜索 HTTP 操作由 P4-T003（管理）与 P4-T005（读者）以 additive 方式交付，届时必须同时补齐 fixture、codegen 与真实集成覆盖；本合同不预置占位操作，也不定义未获授权的私有格式。

## Consequences

- 新增契约包 `packages/search-projection-schema/`（manifest + 两份 Schema + 13 条共享用例）与校验器 `scripts/search-projection-contract.mjs`，已接入根 `pnpm validate-contracts`（未接入即失败关闭）与 `pnpm test`；`packages/search-projection-schema` 同时进入 lint/format 范围。
- 校验器把三件事变成可执行断言：跨投影拒收、事件分类全量与互斥、重建表真实存在。新增 Core 事件 kind 或重命名表都会强制合同同步更新。
- 合同明确"未交付"：没有索引写入、没有查询处理、没有 Core/Worker 消费者、没有浏览器入口。因此本 ADR 不能作为任何运行时行为已实现的证据；验收仍以 P4-T002–T005 的真实运行为准。
- 读者侧 `bodyText` 是 Manifest 正文的纯文本投影，合同不规定分词/高亮算法，也不规定 Meilisearch 的具体配置；只固定"可检索文本必须来自精确快照"。
- 受限站点（restricted）运行时鉴权仍属 Phase 7；合同中记为 `restrictedSites: "phase-7-not-delivered"`，读者投影不因 Audience 或 access 模式获得或失去可见性。

## Alternatives

- **单一索引 + 类型字段/过滤参数区分管理端与读者端**：违反冻结规则 9 的"物理隔离"，一次查询过滤漏写就会泄露草稿或未激活内容，拒绝。
- **把 ACL/角色/权限快照写进索引文档**：撤权在索引重建前持续泄露，且索引变成授权来源，违反 ADR-005 第 5 条，拒绝。
- **管理投影只索引已批准修订**：无法满足"管理检索覆盖全部编校态"，编辑者找不到自己的草稿，拒绝。
- **读者投影由内容事件（WorkingCopy/Revision/EditorialDecision）增量重建**：会让未激活内容进入读者索引，等于绕过发布与激活，拒绝。
- **本 Issue 顺手加两个 Search HTTP 操作占位**：会把 P4-T003/T005 的实现义务伪装成已交付，并与 codegen/集成覆盖冲突，拒绝（记为后续 Issue）。
- **把重建表清单写成自由文本**：无法校验，表名漂移会静默失效，拒绝（改为与冻结迁移比对）。

## Follow-ups

P4-T002/T004 按本合同实现索引投递与 Worker 消费者（含幂等、重试与死信，沿用 [ADR-002](ADR-002-modular-monolith.md)/[ADR-023](ADR-023-publication-build-candidates.md) 的 Outbox 语义）；P4-T003/T005 以 additive OpenAPI 交付两侧查询操作，并补齐权限裁剪的真实集成覆盖（标题/摘要/高亮/分页/聚合/计数，拒绝路径零计数泄露）；P4-T006 定义指标口径（零结果率、PV/UV、90 天明细、日聚合）但实现留待 Phase 8；P4-T007 交付重建/重试/权限变更矩阵；P4-T008 做联合验收。若未来需要 FAQ/API 进入管理检索，须以 V2 Schema 与新增 `kind` 值 additive 扩展，并同步本 ADR。

## Addendum 2026-11-02 — 管理侧投递实现（P4-T002）

P4-T002 实现管理侧索引写入与消费者时发现并解决了三个本合同未预见的实现约束；隔离语义（不同索引/形状/键命名空间/入口、权限只在查询期解析、事件分类全量封闭）**不受影响**，但以下事实自此生效并被校验器断言：

1. **引擎键 `indexId`（additive、向后兼容）**。Meilisearch v1.55 的主键值只允许 `[A-Za-z0-9_-]`，合同冻结的 `documentKey` 冒号命名空间（`adm:<projectId>:<documentId>:<locale>`）无法直接作为主键值（真实运行得到 `invalid_document_id`）。解法：`documentKey` 保持为**逻辑身份**（字节不变，历史用例全部仍合法），新增**可选**字段 `indexId` 作为其双射长度前缀编码（`adm-<len(projectId)>-<projectId>-<len(documentId)>-<documentId>-<locale>`），索引主键改为 `indexId`。校验器在 `indexId` 出现时强制规范派生；历史 11 份用例文件逐字节保留。
2. **消费者组合与已分类事件的确认语义**。`core.change.v1` 由路由组合两个选择性消费者（Publication builder + 管理投影）：管理侧 9 个 trigger kind 只在允许的 operation 下重投影；`permission`/`irrelevant` 类 kind 以及 trigger 允许列表外的 operation 被**确认而不产生索引写入**（撤权在查询期生效，索引不成为授权来源）；不在 Core Events V1 词汇内的 kind 诚实失败并按 Outbox 语义死信。管理投影的幂等收件箱 `search_projection_inbox` 与 `publication_build_inbox` 同型：不设 `outbox_events` 外键（claim 事务持有该行 `FOR UPDATE`，跨连接外键检查会自锁死），写入顺序为"索引写入成功后再提交收件箱"。
3. **投递状态**。`manifest.json` 的 `delivery` 自此记录管理侧 `indexWrite=true`、consumer `admin-search-projection-v1`、`deferredTo.admin` 收敛为 `["P4-T003"]`；两侧 `queryEntry.httpContract` 仍为 `not-delivered-in-p4-t001`（查询属 P4-T003/T005）。索引在创建时固定 filterable attributes（`projectId`/`spaceId`/`documentId`/`locale`/`editorialState`）：前三项供查询期权限合成定位，后两项供过滤，`projectId` 同时是重建枚举单元。

P4-T002 的实际运行证据见 [证据](../issues/evidence/P4-T002.md)：真实 PostgreSQL + RustFS + Meilisearch + Core server + Worker 下四编校态投影、权限事件零重索引、失败重试/死信与按 `projectId` 重建恢复均通过。
