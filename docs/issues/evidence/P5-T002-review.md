# P5-T002 自审记录

- 审查人：ZCode (deepseek-v4.1-flash-eco)（同一执行模型，**自审，非独立审查**）
- 日期：2026-11-07；基线：`codex/phase-5-faq` @ `5271106`
- 审查对象：本项工作树实现、契约、迁移、测试与证据。

## 结论

**通过（self_review_passed）**。范围与 Issue/P5-EXIT 标准一致；未引入 Primary、分类 ACL、Collection 语义、FAQ 副本、Publication 或索引写入；历史契约/迁移/证据未被改写；失败与未验证项如实登记。

## 逐项审查

### 1. 范围与冻结规则

- Issue Scope：0..N 分类、未分类、分类管理、关联 Document 引用。实现未越过 P5-T003（UI）、P5-T004（发布/读者）、P5-T005（搜索）。
- 设计基线：分类是 Project 组织元数据；无 Primary/ACL；不形成 Collection membership；分类不产生 FAQ 副本；未分类仅筛选口径。ADR-033 与 OpenAPI 描述一致。
- 关联文档仍是 KDoc V1 既有 `documentRef`，不复制内容、不改 Space 归属；Document 编校态不门禁 FAQ。

### 2. 契约

- OpenAPI 0.32.0 / 109 操作 / 70 路径；8 个新操作均有 request+response 成功 fixture 与每个声明错误状态的 protocol fixture；cases 333 / protocol 833；历史条目 0 删除（`git diff --numstat` 为纯追加）。
- 全部新拒绝响应声明 `Cache-Control`；`problem+json` 5 字段口径与既有模型一致。
- `Faq.categories` 为可选加法字段；`listFaqs` 仅追加可选 query；未改写历史 `Faq` 必填字段。
- `sortOrder` 的 32 位上限同时进入 OpenAPI 与服务端；负例 fixture/集成断言覆盖。

### 3. 数据与约束

- forward 0030：2 表、2 事件触发器、3 分类守卫；旧 29 份迁移字节不变；manifest 登记与 `db-migrate.test` 30 份一致。
- 身份/命名/排序/归档终态/同 Project/active 分类/未归档 FAQ/Project 冻结均有存储负例；fresh+upgrade 双库通过。
- `faq_list_snapshots.filter_key` 与 `faqs.organization_version` 为加法列；未复用内容/编校 ETag。
- 无 `primary`/`acl`/`role` 列（集成信息架构断言 0 命中）；FAQ identity 行数不因分类变化。

### 4. 服务与授权

- 分类读：Project membership；写：`edit`；Project 归档冻结写、读保留；跨 Project/未知同形 404。
- 成员全量替换：强 actor/role 绑定 ETag、24h 精确 replay、撤权/归档先于 replay；失败不消耗 key。
- 归档分类同事务解除成员；已归档新 key 为授权 no-op，零事件。
- 关联文档保存/冻结/提审/批准校验同 Project + 当前主体可读；缺失/跨 Project/无权同形 422 `/answer` 且无 identity 泄露。
- 解析器状态 `available|archived|unavailable|missing`；后两者 title/summary/spaceId 为空；归档 Space 仍可读并标 `archived`。
- 集成实测 viewer 403、org-only/foreign/跨 Project 404、撤权后 replay 404、Project 归档 409、失败回滚 500 + 全量回滚。

### 5. 并发与幂等

- 分类创建/归档与成员替换使用既有 advisory lock + 24h replay；同 key 重放返回精确成功体；改指纹/撤权/归档路径返回既有错误。
- 成员替换在 `FOR UPDATE` FAQ 行下计算快照并做差集写入，避免无变化的全量 delete/insert 事件噪声。
- 分类行 `FOR UPDATE` + Project 行写锁；未构建跨资源锁环。

### 6. 事件与搜索隔离

- 新事件 `faq_category` / `faq_category_assignment` 与 4 个写操作通过正式 schema + 审计配对；937 条 live 事件的 38 kinds/49 ops 全部覆盖。
- admin/reader 两个既有投影显式 `irrelevant`；FAQ 索引仍归 P5-T005；无 Publication/索引写入（集成计数断言）。
- 新 kind 的 target/versions 条件已补齐（category metadataVersion、assignment relatedId + 空 versions）。

### 7. 审查中发现并已修复的问题

| 问题 | 处置 |
|---|---|
| 分类列表按 `sortOrder` 排序与统一列表“identity 严格升序”契约冲突；`listIdentity` 不识别 `categoryId` | 列表改 `categoryId` 升序；`sortOrder` 明确为展示提示；校验器补 `categoryId`；ADR/OpenAPI 同步 |
| 分类列表快照 SELECT `filter_key,items` 与 Scan 顺序错位，同 filter continuation 400 | 按列序修正 Scan |
| `sortOrder` 接受 int64 但 DB 列为 32 位 integer，超界会 500 | 契约 `maximum` + 服务端 422；新增 fixture/断言 |
| `faqDocumentRefsIn` 直接对 `coreapi.KDoc` 做 `map[string]any` 断言，跨 Project 引用被错误放行 | JSON 归一化后遍历（与 snippetOccurrences 同构） |
| 分类 ETag 因表示含 `authorization.role` 而角色绑定；测试曾用 viewer ETag 做 editor PATCH | 测试改以 editor 读取 ETag；行为本身符合“同一表示”口径，无需改代码 |
| 0030 PL/pgSQL 行首 `BEGIN` 被迁移加载器拒绝 | 改为 `/* Core trigger body */ BEGIN` 同列 |
| 存储验收种子插入已归档 project2 | 改用独立活动 project3/project4，分别验证冻结/删除 |
| 集成 runner `-run` 正则未匹配新测试 | 增加 `FaqClassification` 分支 |

### 8. 证据与声明边界

- 数字与最终日志一致：OpenAPI 0.32.0 / 109 / 70、cases 333（invalid 102）、protocol 833、事件 38/49、迁移 30/84/38、core:integration 2181 响应 / 937 事件 / 82 manifest / 66 search-joint。
- 未声称：UI、发布来源/读者页面、FAQ 索引/搜索、独立审查、push/merge/deploy、容量/并发负载结论。
- 失败日志全部保留（`logs/P5-T002/`），台账逐条登记 exit code 与原因；未以放宽断言换取绿色（`sortOrder` 上限、列表顺序、掩码断言均为收紧/修正契约）。
- `git status` 仅包含本项交付与既有 P5-T001 文档更新；未清理、重置或覆盖他项工作。

## 复核建议（给独立复核者）

1. 优先复跑 `pnpm core:integration` 与 `pnpm db:constraints`，重点看 `TestFaqClassificationIntegration` 的掩码/归档/事件断言。
2. 检查 `faqs.go` 的筛选快照与 `faq_categories.go` 的 Scan/ETag 口径是否与最终契约一致。
3. 对 `0030` 的三个守卫与 `core_capture_faq_category_change` 做存储层复核；确认无 Primary/ACL 语义漂移。
