# ADR-030 — 隔离的管理/读者搜索投影边界

- Status: Accepted（P4-T001 合同；P4-T002/T003 管理侧投递与查询、P4-T004 读者侧投递已交付）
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

## Addendum 2026-11-06 — 读者侧投递实现（P4-T004）

P4-T004 实现读者索引写入、Worker 消费者与按站点重建时确认了以下事实；隔离语义（独立索引/形状/键命名空间/入口、候选永不检索、权限只在查询期解析、事件分类全量封闭）**不受影响**，但自此被校验器与双端测试断言：

1. **读者引擎键 `indexId`（additive）**。与 P4-T002 同因：Meilisearch v1.55 主键值只允许 `[A-Za-z0-9_-]`，冒号命名空间不能作主键值。`documentKey` 保持逻辑身份（`rdr:<siteId>:<publicationId>:<documentId>:<locale>`，字节不变，历史用例仍合法），新增**可选** `indexId` 双射（`rdr-<len(siteId)>-<siteId>-<len(publicationId)>-<publicationId>-<len(documentId)>-<documentId>-<locale>`），读者索引 `primaryKey` 改为 `indexId`。校验器在 `indexId` 出现时强制规范派生；历史 11 份用例文件逐字节保留，新增 2 份 reader 引擎键用例（矩阵 17 条）。
2. **`serving_state` 实际词汇是 `'serving'` / `'deactivated'`**。合同旧文把激活门写成 `sites.serving_state='active'`，与 0026 迁移的实际列值不符。P4-T004 按真实词汇实现并在 manifest 与校验器中更正/断言；不存在 `'active'` 查询。读者投影的入口 gate 为：`serving_state='serving'`、`current_publication_id` 非空、`site_activation_heads.build_id` 属于该 Publication 的成功构建、`publications.site_id` 与站点一致。
3. **事件到站点的定位**。`core.change.v1` 的 `target.id` 是激活/回滚/停用**记录本身**的 id，不是 Site id。消费者按记录 id 在 `publication_activations`/`publication_rollbacks`/`site_deactivations` 三表定位 `site_id`/`project_id`，校验事件 `projectId` 与记录一致，再重新读取该站点**当前** head。事件乱序或重复只会收敛到读取时的 head，不会把旧 Publication 写回；回滚事件不信任事件里的 publicationId。
4. **切换原子性与失败语义**。当前 Publication 的全部读者文档用一次 add-documents 任务写入并 await（引擎单任务原子）；写入成功后删除该站点下其他 Publication family，停用/无 head 时删除该站点全部 family。索引写入失败时旧 family 原样保留，事件按 Outbox 重试/死信；gate 数据只成立一半（有 publication 无合法 head 等）按诚实失败处理，不静默删除。查询侧（P4-T005）必须在查询期绑定数据库当前 head，陈旧 family 永不授权、永不可见。
5. **幂等收件箱复用**。沿用 `search_projection_inbox`，consumer 为 `reader-search-projection-v1`；无新迁移、无 `outbox_events` 外键，写入顺序仍是"索引写入成功 → 收件箱插入 → 事务提交"。
6. **投递状态**。`manifest.json` 的 `delivery.indexWrite.reader=true`、`consumers` 增加 `reader-search-projection-v1`、`readerIndexWriteDeliveredIn="P4-T004"`、`deferredTo.reader=["P4-T005"]`；读者 `queryEntry.httpContract` 仍为 `not-delivered-in-p4-t001`。按站点重建命令 `reader-search-rebuild --site <siteId>` 只做单站点收敛，系统性重建/重试/权限变更矩阵仍属 P4-T007。

P4-T004 的实际运行证据见 [证据](../issues/evidence/P4-T004.md)：真实 PostgreSQL + RustFS + Meilisearch + Core server + Worker 下未激活候选零写入、激活精确投影、WorkingCopy 编辑零影响、激活切换/回滚/停用、引擎故障重试与重建恢复均通过。

## Addendum 2026-11-06 — 读者查询投递（P4-T005）

P4-T005 以 additive 方式交付读者查询入口，本合同自此生效并被校验器/双端测试断言的最终事实如下；隔离语义不受影响：

1. **查询操作 `searchSite`（`GET /public/sites/{siteId}/search`）**。显式匿名（`security: []`），是继 P3-T010 两个读操作之后第三个、也是最后一个匿名契约边界；浏览器依旧永不直连引擎（`browserAccess.direct=false` 静态扫描维持 0 违规），读者搜索页只经 Core 网关取数，网关地址与 siteId 是构建期烘焙的部署常量，无任何引擎凭证进前端。**部署的读者站是独立 origin 的静态导出，`searchSite` 是第一个浏览器跨源调用 Core 的操作**：server 仅对 `/api/v1/public/sites/*` 的 GET/OPTIONS 响应追加 `Access-Control-Allow-Origin: *`（简单 GET 无预检；认证操作永不携带该头，集成套件双向断言）。OpenAPI bump 0.29.0→0.30.0（91 操作 / 59 路径），命中字段为读者投影的封闭子集（`documentId/revision/kind/locale/actualLocale/localeFallback/title/bodySnippet/highlights/route/audience`），不携带 siteId/publicationId/引擎键与任何编校态字段。
2. **查询期 gate 复用投影写入的同一实现**。handler 每请求实时调用 `search.LoadServingPublication`（`serving_state='serving'`、`current_publication_id` 非空、head 属该 Publication 的成功构建、Publication 属该 Site）；gate 半成立诚实 503，静默站点/停用/未知/受限 access 模式与公开读取共用同一 404 body（`deny` 路径只有 problem 五字段，无标题/片段/高亮/facets/计数）。manifest `site.access.mode != "public"` 在查询期判定 404，Audience 不参与授权。
3. **引擎 filter 绑定数据库当前 head，绝不信任索引内字段**。Meilisearch 查询 filter 固定 `siteId = <site> AND publicationId = <DB 当前 head>`（+可选 `locale`）；激活/回滚切换的 add→delete 窗口内旧 family 即使残留也不可命中。真实栈证明：停 Worker→激活新 Publication→查询返回 0 条（绝不返回旧 family 内容）→Worker 恢复收敛后返回新 head；回滚同理。查询结果按命中 family 的 facets（`kind/locale`）呈现，空查询 total=0 零泄露。
4. **引擎故障诚实 503**。Meilisearch 不可达时查询返回 `SEARCH_UNAVAILABLE`（`Cache-Control: no-store`），恢复后自愈；不降级、不缓存、不回读旧数据。
5. **投递状态**。`delivery.queryHandler={admin:true, reader:true}`、`readerQueryHandlerDeliveredIn="P4-T005"`、`deferredTo={admin:[], reader:[]}`、读者 `queryEntry.httpContract="searchSite"`。指标（P4-T006）、系统性重建/重试/权限变更矩阵（P4-T007）与联合验收（P4-T008）仍未交付；受限站点运行时鉴权仍属 Phase 7。

P4-T005 的实际运行证据见 [证据](../issues/evidence/P4-T005.md)：真实 PostgreSQL + RustFS + Meilisearch + Core server + Worker + Astro remote 静态导出 + Chrome 下，精确命中/高亮/facets/分页、零泄露拒绝同形、查询期 head 绑定（陈旧 family 永不可见）、引擎 503 与恢复、读者搜索页完整浏览器旅程均通过。

## Addendum 2026-11-06 — 重建、重试与授权变更矩阵（P4-T007）

P4-T007 在不新增 HTTP 操作、事件、迁移或索引 Schema 的前提下，把既有重建命令与投递/授权实现收敛为可复验矩阵。隔离语义（两套索引/形状/键命名空间/入口、候选永不检索、权限只在查询期解析、陈旧索引永不授权、事件分类全量封闭）**不受影响**，但以下运维语义自此生效并被真实栈脚本与固定审计断言：

1. **重建单元与真源**。管理端重建以 `projectId` 为单元（`admin-search-rebuild --project`），只读 9 张 Core 内容表；读者端重建以 `siteId` 为单元（`reader-search-rebuild --site`），只读 5 张发布表并经 `LoadServingPublication` 的同一 gate（`serving_state='serving'`、`current_publication_id` 非空、head 属于该 Publication 的成功构建、Publication 属该 Site）。重建不读取另一侧的表，也不触碰另一侧的索引。
2. **收敛与幂等**。重建 = 先写当前真源全集，再删除该单元内**无真源**的索引键；返回的 `written`/`deleted` 键集是收敛证据。重复执行幂等：第二次 `written` 相同、`deleted=0`，索引文档逐字节不变，最终键集合精确等于真源键集合（管理端 `documents × document_variants`，读者端当前 head manifest 的 `documents`）。候选快照/构建/预览、WorkingCopy 编辑与未激活 family 永远不是读者真源，重建不得把它们写入读者索引；管理端重建照常覆盖全部编校态。
3. **失败语义**。引擎不可达时重建命令 exit 1 且**不执行删除**，旧索引/旧 serving family 原样保留；gate 半成立（有 Publication 无合法 head、head 构建未成功等）同样诚实失败，不静默删除。恢复路径只有重建命令本身；命令不做自动调度与告警。
4. **重复投递**。Outbox 投递是 at-least-once；幂等收件箱以 `(consumer,event_id)` 去重（consumer = `admin-search-projection-v1` / `reader-search-projection-v1`）。同一事件 id 的重复投递在收件箱命中时是**零索引写入、零引擎任务**的确认；索引写入成功但收件箱未提交的崩溃窗口会重放写入，按引擎主键 upsert 收敛为同一键集合。结果身份是 `documentKey`（每个 document/locale 一条），重复投递绝不产生重复结果。
5. **重试与死信**。失败时 `attempts` 递增、`last_error` 记录引擎/gate 原因、`available_at` 按 `base << (attempts-1)`（位移上限 16）后移；达到 `MaxAttempts` 后成为**原地死信**（`processed_at IS NULL AND attempts >= MaxAttempts`，不再可 claim，不会无限重放）。失败与死信不改变查询语义：读者旧 family 保留但查询期绑定数据库当前 head（旧 family 不可见），管理端索引不被改写且权限仍在查询期裁剪；死信遗漏的内容由重建命令收敛，死信行保持原位作为运行证据。
6. **授权变更只在查询期生效**。权限/访问模式变化（`project_membership`/`space_grant`/`document_grant` 事件与 `spaces.permission_mode`/`documents.permission_mode`/站点停用）被消费者确认但**零索引写入、零搜索收件箱行**；撤权、空间收紧与站点停用后查询立即生效，与索引是否新鲜无关。陈旧索引永不同意授权：管理端按 Project 成员、可访问 Space 与 custom document 例外实时裁剪（标题/片段/高亮/facets/计数一并裁剪）；读者端按 serving gate 与 `manifest.site.access.mode` 判定，停用站在 family 仍在索引中时即返回同形 404。重新授权只恢复索引中**已有**内容；索引缺失的内容不会被授权路径补齐（需重建）。Audience 不参与授权，索引不存 ACL，浏览器不直连引擎。
7. **矩阵与证据**。上述场景由三个真实栈脚本逐行断言并输出固定 `PASS:` 行：`scripts/admin-search-core.mjs`（管理端重建幂等、引擎故障不删除、重复投递/崩溃窗口重放）、`scripts/reader-search-core.mjs`（读者重建幂等/陈旧键清理/候选不混入、引擎故障保留 family、重复投递、停用 vs 陈旧索引）、`scripts/admin-search-query-core.mjs`（Worker 冻结时撤权/重授权与索引字节不变、拒绝路径零泄露/零指标）。P4-T008 按 [P4-T007 证据](../issues/evidence/P4-T007.md) 的矩阵对照表复验，不复用 mock。

## Addendum 2026-11-07 — FAQ 文档类型进入两套既有投影（P5-T005）

P5-T005 把 FAQ 作为**第二种文档类型**接入既有两套投影，没有新增第二套搜索引擎、
索引或查询入口；隔离语义（独立索引/形状/键命名空间/入口、候选永不检索、权限只在
查询期解析、拒绝零计数）不变。自此被校验器、双端矩阵与真实集成断言的事实如下：

1. **同索引、独立键族、独立封闭 Schema**。管理索引新增 `kind:"faq"` 文档（
   `admin-faq-document.schema.json`），键 `admf:<projectId>:<faqId>:<locale>`，引擎键
   `admf-…`；读者索引新增 `reader-faq-document.schema.json`，键
   `rdrf:<siteId>:<publicationId>:<faqId>:<locale>`，引擎键 `rdrf-…`。Document 键
   （`adm:`/`rdr:`）逐字节不变，因此历史用例仍合法；两族键即使 identity 相遇也不碰撞。
   `kind` 是同一索引内的形状判别器，`projection` 仍是跨索引判别器。
2. **管理 FAQ 真源是 WorkingCopy，读者 FAQ 真源是冻结 payload**。管理文档取
   `faq_variants` 的编校态/审批指针与 `faq_working_copies` 的 question/answer 纯文本，
   覆盖未提审草稿；事件分类把 `faq`/`faq_variant`/`faq_working_copy`/`faq_revision`/
   `faq_editorial_decision`/`faq_category_assignment` 设为 trigger，`faq_category` 仍
   irrelevant（分类名不进入检索字段，归档解除关联由 assignment delete 承载）。读者
   文档只取当前 serving manifest `faqs[]` 与 `publication_faq_payloads`：revision/
   route/Audience/Locale 结果来自 manifest，答案正文来自 sha256 校验后的 payload，
   分类 id 归一为不透明 `cat-<12 hex>`；FAQ 编校事件在读者侧仍全部 irrelevant。
   事件分类总量随 Phase 5 的 7 个 FAQ kind 从 P4-T001 的 31 个增至 **38 个**，
   每个 kind 仍恰好一个归属。重建来源相应扩展且保持互斥：管理侧读 FAQ 编校表，读者侧只读
   `publication_faq_payloads` 并把 FAQ 编校表列入 never-reads。
3. **查询只 additive 扩展，权限与 head 绑定不变**。`searchProject` 的 `kind=faq`
   由 0 变为真实结果；FAQ 命中改用 `faqId`/`faqCategoryIds`，`spaceId`/`documentId`
   仅对 `kind:document` 必填，历史 document 用例与客户端仍合法；`categoryId` 是
   FAQ-only 新增过滤，与 Document/API/Snippet kind 组合为 422。FAQ 是 Project
   内容：每个当前 Project 成员可见，不继承 Space/Audience/分类 ACL；无 Space 的成员
   仍能看到 FAQ，Document 结果继续按查询期 Space + custom Document 例外裁剪。
   `searchSite` 新增 `kind=document|faq`、不透明 `category` 与 `faqCategories` facet；
   FAQ 命中带 `faqId`、精确 revision/manifest route，无 `documentId`，Internal 分类
   id 永不接受或回显。每请求仍实时复用 `LoadServingPublication` gate，filter 固定
   DB 当前 `siteId+publicationId`；激活/回滚整族切换、停用同形 404、引擎故障 503。
4. **指标与预算**。FAQ 搜索行与文档搜索行使用同一 ADR-031 明细/分母规则，不新增
   列、看板或聚合任务；`search_query_metrics` 的 reader 行仍只带 `siteId` + DB head。
   `<mark>` 仍是引擎固定标记对，客户端先全转义再还原。
5. **投递状态**。`manifest.json` 记录 `faqIndexWriteDeliveredIn:"P5-T005"`；两个
   `queryEntry.httpContract` 不变（`searchProject`/`searchSite`），`deferredTo` 保持空；
   共享矩阵 17→29 条（15 admin / 14 reader）。这些合同事实不证明运行已正确，运行证据
   见 P5-T005 的真实集成与真实栈脚本。

## Addendum 2026-11-08 — API 定义进入两套既有投影（P6-T007）

P6-T007 把 API 定义作为**第三种文档类型**接入既有两套投影，仍然没有第二套索引或
第二套查询入口；隔离语义（独立索引/形状/键命名空间/入口、候选永不检索、权限只在
查询期解析、拒绝零计数）不变。自此被校验器、双端矩阵与真实栈联合验收断言的事实如下：

1. **同索引、独立键族、独立封闭 Schema**。管理索引新增 `kind:"api_contract"` 文档
   （`admin-api-document.schema.json`），键 `adma:<projectId>:<apiDefinitionId>`
   （三段、locale-neutral），引擎键
   `adma-<len(projectId)>-<projectId>-<len(apiDefinitionId)>-<apiDefinitionId>`；读者索引
   新增 `reader-api-document.schema.json`，键
   `rdra:<siteId>:<publicationId>:<apiDefinitionId>:<locale>`，引擎键 `rdra-…`。
   Document/FAQ 键逐字节不变；`kind` 仍是同索引形状判别器，`projection` 仍是跨索引
   判别器。管理 API 文档不产生 locale 副本，因为 ADR-035 的 API 定义是 Project-owned、
   locale-neutral 且没有编校状态机；读者 API 文档按 payload locale 生成，Locale 结果
   来自冻结 payload。
2. **真源与触发**。管理侧真源是 `api_definitions` 加每定义最新一行
   `api_definition_revisions`；`api_definition`（create/update/archive）与
   `api_definition_revision`（revision-import）在管理侧是 trigger，归档定义仍进入管理
   索引（管理端覆盖全部编校状态，但没有 `editorialState`）。读者侧真源是当前 serving
   manifest `apis[]` 与不可变 `publication_api_payloads`；两类 API kind 在读者侧仍为
   irrelevant，族重建只由 activation/rollback/deactivation 驱动。管理/读者 `neverReads`
   继续互斥：管理侧不读 `publication_api_payloads`，读者侧不读
   `api_definitions`/`api_definition_revisions`。
3. **派生契约永不索引**。ADR-037 的 `ApiDefinitionContract`（Operation/Schema/示例）
   只是可重建的只读派生对象，不写入任何索引。管理文档的可检索文本只有定义 `name` 与
   `description`；读者文档只有冻结 payload 的 `title` 与 `description`。因此不存在
   Operation/Schema 全文检索，也不存在“索引里的旧契约继续授权/继续渲染”的路径。
   投影前逐项校验 payload 的 path/sha256/byte size 与 identity
   （`projectId`/`apiDefinitionId`/`definitionRevision`/`apiVersion`/`locale`/`title`），
   任一不符则拒绝整批写入而不是静默降级。
4. **查询只 additive 扩展**。`searchProject` 的 `kind=api_contract` 由零变为真实结果；
   API 命中携带 `apiDefinitionId`/`definitionRevision`/`apiVersion`/`openapiVersion`/
   `lifecycle`/`validationState`，不携带 `spaceId`/`locale`/`editorialState`/`audience`/
   `ownerUserId`。API 是 Project 内容：任何当前 Project 成员可见，不叠加 Space grant；
   `kind=api_contract` 与 `spaceId`/`categoryId`/`locale`/`editorialState` 组合为 422。
   `searchSite` 的 `kind` 增加 `api_contract`，命中带 `apiDefinitionId` 并把 `revision`
   解释为精确 `definitionRevision`；`kind=api_contract` + `category` 按既有公开族语义
   返回 400 MALFORMED_REQUEST，未知/未激活/受限 Site 仍为同形 404，引擎故障 503。
5. **投递状态与矩阵**。`manifest.json` 记录
   `apiSchema`（admin/reader）与 `apiIndexWriteDeliveredIn:"P6-T007"`；共享矩阵
   29→42 条（22 admin / 20 reader），含跨 projection 拒收、键/引擎键不一致、以及
   admin API 文档夹带 `locale`/`editorialState` 的失败用例。事件分类总量 40 个 kind
   保持全量封闭。运行证据见 `docs/issues/evidence/P6-T007.md` 与
   `scripts/api-search-core.mjs`。
6. **P7-T005 受限读者搜索**。`searchSite` 增加可选 bearer/session 凭证与 401/403，
   但查询期隔离不变：受限模式在读取数据库当前 head 后实时鉴权，随后仍只查询
   reader 索引并固定 `siteId` + 当前 `publicationId`，admin 索引永不参与；撤权后
   下一请求即拒绝，拒绝体不携带任何命中、计数或建议词。公开模式的匿名查询与
   400/404/503 集合不变。契约 0.44.0，操作数仍 136。
