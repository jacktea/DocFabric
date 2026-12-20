# ADR-073 — 列表分页由全量快照表迁移为无状态签名 Keyset 游标

- Status: **Accepted**（2026-12-12，Wave 1 `P8-E05` / `P8-T014`，依据 [全系统整改计划](../plans/system-audit-remediation-plan.md) 审计编号 `B-P0-2` 立项；自审收口，非独立审查）
- Date: 2026-12-12
- Scope: OpenAPI `0.99.0` 内的 5 处列表描述修正（零 Schema、零路径、零迁移变更）；`backend/internal/core` 17 处列表读取路径；17 张 `*_list_snapshots` 类快照表停用（保留为空表）。不改 Worker 队列模型，不改 `admin-web` 组件。

---

## Context

ADR-011/012/013/014/022/023/033 确立的列表游标协议是「15 分钟、绑定 principal/scope/limit/权限代数」的**数据库快照**：首页把全部可见行查进 Go、过滤后整包 JSON 写入 `*_list_snapshots`，每翻一页读回整包、反序列化、切片，再把整包复制写入新行并懒清理过期行。2026-12-12 的全量审计（`B-P0-2`）确认它带来三类系统性成本：

1. **写放大**：只读 `GET` 全部退化为写事务，每页复制整包 JSON，代价随 行数² / 页大小 增长；17 张表各自维护同构逻辑与各自的失效删除。
2. **全量物化**：首页即把项目内全部可见行加载进内存，分页的 `LIMIT` 形同虚设；文档列表的行表示组装又按空间、按文档重复查询（1,000 文档 / 50 空间下 `limit=50` 一页发出 262 条语句）。
3. **陈旧内容**：续页读取的是首页时刻的快照，期间的标题修改、新增与权限变化不会反映，游标只能靠权限代数整体拒绝来兜底。

前两项是性能问题，第三项是产品语义问题：整改计划要求「SQL 权限下推 + 无状态 Keyset 分页 + 精确 `total`」，并以 Wave 1 出口指标（`counts` < 30ms、空间含计数 < 50ms、文档翻页零写事务且 < 50ms）验收。

---

## Decision

### 1. 无状态签名 Keyset 游标

- 游标是 `base64url(JSON payload)_base64url(HMAC-SHA256)`，负载含 `v`、操作名、principal、scope、权限代数、`limit`、筛选/排序参数摘要、Keyset 键元组与过期时间；服务端不存任何分页状态。
- 解码时逐项比对当前请求上下文：签名、版本、操作名、principal、scope、权限代数、`limit`、筛选摘要、键元组长度、过期时间，任一不符返回既定 `400 INVALID_CURSOR`。Keyset 键取「本页最后一行的排序键」，查询用 `键 > ($keys) ORDER BY ... LIMIT $limit+1`。
- 过期时间为**签发时刻 + 15 分钟**（旧快照是「首页 + 15 分钟」）；续页签发的新游标重新计时。
- 签名密钥：显式 `WithCursorSecret`，否则由部署级身份密钥（`DOCFABRIC_OIDC_SECRET_KEY`，服务端必填）与渲染器密钥经带域分隔前缀的 SHA-256 派生。同配置的多个 Core 实例密钥一致，游标可跨实例校验；不在 `core` 包内直接读取环境变量，不新增配置项。
- 仍使用数据库校验的游标（`listProjectTransferJobs` 的 HMAC 游标、`listSiteRedirects` 等）保持各自实现不变。

**未采用：数据库强制的只读事务。** 整改目标写的是「纯只读事务」，实测 PostgreSQL 在 `READ ONLY` 事务中拒绝一切 `SELECT ... FOR SHARE`（`25006`），而每个 `projectOperation` 都依赖 `organizations` 行与凭据行的 `FOR SHARE` 与 ACL 触发器（排他锁 + `permission_generation` 递增）同步（`P8-T010` 的锁降级设计）。放弃该同步协议换取数据库级只读不值得，因此「零写入」改由驱动层保证：`core:integration` 用 `pgx` tracer 断言列表请求电池只发出 `SELECT`/`WITH`/`BEGIN`/`COMMIT`。

### 2. SQL 权限下推与精确 `total`

- 可见性谓词与 `COUNT(*)` 在同一条 SQL 中求值，`items` 与 `total` 永远同口径；无权限资源不会出现在二者任一处。
- 两处权限语义以 SQL 转写落地，并由测试钉住：
  - 文档读可见性（`readableDocumentPredicateSQL`）逐条对应 Go 的 `documentRow.role()`：项目成员资格 → 管理员或 inherit 链的项目角色 → 非 custom 文档的空间直授/团队授予 → 文档直授，取高非空即可读。
  - 空间角色（`spaceRolesCTE`）逐行对应 `core_project_role` / `core_space_role`：项目角色仅在管理员或空间 `inherit` 时适用，空间直授不看项目成员资格（因此列表另行要求项目成员资格），团队空间授予要求项目成员资格。
- 空间角色按**集合**求值：项目角色每请求一次、各空间角色聚合一次，取代「每行、每个谓词各调一次函数」（空间列表曾在 `WHERE` 与 `SELECT` 中重复求值 6 次/行）。转写只有一处（`spaceRoleSourcesSQL`），项目内与按 ID 两种范围共用。
- 排序键取数据库实际比较的值：名称排序游标携带 `lower(name)` 的数据库结果而非 Go 侧 `strings.ToLower`，避免两边大小写折叠规则不一致造成漏项/重复。

### 3. 行表示组装批量化

Keyset 只取回一页行，行表示必须随之改为按页批量：文档列表的 Space 树放置信息（父节点、可见位置、祖先路径）由「每文档一次默认语种查询 + 每空间四次全树查询」改为整页 5 条语句，页内 Space 只解析一次。放置语义不变（隐藏父文档上浮、可见兄弟稠密编号），仍由 `projectVisibleSpaceTree` 单一实现给出。

### 4. `Snippet.referenceCount` 的权限口径

`includeCounts=true` 带回的 `referenceCount` 与 `listSnippetReferences` 同口径，等于其 `total`：只统计调用方可读文档的草稿与未删除语种修订中 `type=snippetRef` 且 `attrs.snippetId` 精确匹配的出现次数。实现用 strict 模式 jsonpath 递归匹配（与 Go 的 `snippetOccurrences` 逐条一致；lax 模式会重复上报嵌套节点），整项目只遍历一次供页内全部 Snippet 共用。

### 5. 快照表处置与兼容性

- 17 张表**停用**：不再有读写路径，各实体清除流程中针对快照行的级联删除一并移除。本任务不新增迁移：表结构保留为空表（`core:integration` 全套用例结束后断言 0 行），物理删除与迁移 `0007` 中随之冗余的 3 个 `expires_at` 索引留给后续前向迁移统一处理。
- 部署前签发的随机快照句柄一律 `400 INVALID_CURSOR`；客户端从第一页重新开始即可。
- 分页内容不再冻结：每页读取查询时刻的已提交数据。该行为与既有的 `queryAssets` 契约一致，客户端契约已在 `api/PROTOCOL.md` 写明。

---

## Consequences

- 列表 `GET` 不再产生任何写入，也不再随行数增长分配整包 JSON；1,000 文档 / 50 空间下 `documents?limit=50` 由 262 条语句 / 129–139ms 降到 16 条 / 约 26–31ms，`spaces?includeCounts=true&limit=50` 由 67–70ms 降到约 4–6ms，`counts` 由 20–26ms 降到约 5ms。
- 代价是失去跨页快照隔离：遍历期间的并发写入可能造成跨页漏项或重复项。对管理端列表而言这是可接受的取舍（与 `queryAssets` 一致），且消除了「续页展示已改名/已删除标题」的陈旧内容问题。
- 伪造游标的影响面被限制在完整性与健壮性：攻击者需同时猜中权限代数，且每页查询仍在 SQL 中重新做权限过滤，伪造游标无法读取任何本不可见的数据。
- 集合式角色转写是对数据库函数的第二次表达。若将来修改 `core_space_role` 的来源规则，必须同步修改 `spaceRoleSourcesSQL`；`TestP8T014KeysetIntegration/spaces_list_matches_canonical_role_functions` 会在两者不一致时失败。
- 本决策只处理分页机制与行表示的批量加载。`listFaqs`、`listApiDefinitions` 等逐行组装、`snippetReferences` 逐文档两次查询、`getDocument` 加载全 Space 树、`has_unapproved_changes` 投影未启用等仍按计划归 `P8-T015`。

---

## Follow-ups

- `P8-T015`：消除剩余 N+1 与全量 TOAST 解压，S3 I/O 移出事务，GET `304` 与不可变缓存头。
- `P8-T016` / `P8-T017`：`admin-web` 接入 `counts` 与服务端分页筛选，并按「每页实时、可能漏项/重复」的语义处理翻页期间的并发写入。
- 后续前向迁移：物理删除 17 张空快照表及迁移 `0007` 中针对其中 3 张表的 `expires_at` 索引（**已于 2026-12-20 通过前向迁移 `0017_drop_legacy_list_snapshots.sql` 完成**，public 表数 `149 → 132`，`z_core_change` 保持 `42`）。
