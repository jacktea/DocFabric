# ADR-012 — Collection structure and Document membership

- Status: **Superseded by [ADR-056](ADR-056-space-unified-tree-and-authoring.md)**（2026-11-22；多对多 Collection 与 `collection_documents` 拟在批次 `P2-E18` 彻底退役，由统一单父级空间树 `space_nodes` 取代；本文保留作 P1-T003 历史依据）
- Date: 2026-10-19
- Scope: P1-T003；实现验收归 Issue 证据。

## Context

P1-T002 之后，`collections` 表只有 id/space_id/name，没有父级、排序或并发基准；
membership 表 `collection_documents`（同 Space 复合 FK、单 Primary 部分唯一索引）仅由
P0-T013 在 SQL 层验证过。冻结规则要求 Collection 只是同 Space 的知识组织引用
（不是 ACL、不是 Site Navigation、不是物理 Folder、不复制 Document）；membership 是
同 identity 的 0..N 引用、Primary 最多一且可空、移除不删除 Document。原型
`1677ec2b21ab4fd4b0f515b45758fb12`（空间内容结构）展示嵌套集合树 + 手动排序，但合同
0.5.0 的 21 个操作中没有任何 Collection 端点，也无排序/移动语义的正式定义。

## Decision

1. **结构表示与并发**：forward 0008 为 `collections` 增加 `parent_id`（自引用，null 为
   根）、密集 1 基 `position`（存量行按 (space, parent) 内 id 序回填）与
   `metadata_version`（存量行 `migrated` 起始）。Collection ETag = 摘要(metadata_version +
   完整返回表示，含 parentId/position)；成功写轮换。排序与移动不是独立命令：
   `updateCollection` 以 {name?, parentId?, position?} 三选一起改，position 是目标槽位，
   服务端在同一事务内对受影响的两个兄弟组密集重排，并轮换每个 position/parent 变化集合的
   metadata_version——这使跨条目重排对旧 If-Match 表现为 412，符合 PROTOCOL"任一表示值
   变化必须轮换"的规则。仅改名不触碰兄弟位置与令牌。
2. **结构治理授权**：Collection 创建/改名/移动/排序沿用 ADR-011 的 Space 治理语义
   （manage_project：Project administrator 专属）；Space 直接授权（含 administrator）不授予
   结构治理。可见性与 Space 完全一致（组织 ∩ 项目成员 ∩ 管理员/inherit/直接授权），
   restricted Space 对普通成员同形 404（列表亦 404，不返回空列表）。
3. **结构不变量**：父级必须同 Space 存在；自身/后代为父、缺失、跨 Space 父级一律
   422 语义无效输入（统一无泄露）。结构写经 loadProject(FOR UPDATE)+loadSpace/loadCollection
   锁序串行；环检查沿 parent 链上行。不实现 Collection 删除（任何冻结规则未定义其语义），
   不改写 membership 行。
4. **创建幂等与列表快照**：`createCollection` 携带必填 Idempotency-Key，
   `collection_create_requests` 以 (principal, space, key) 为主键持久 24 小时原子精确重放
   （重放复查治理资格、父级归档并刷新表示角色）；`listCollections` 使用
   `collection_list_snapshots`（15 分钟、绑定 principal/space/limit/权限 generation，
   快照正文固定、collectionId 升序），沿用 Project/Space 列表的锁序。
5. **membership 替换**：实现合同既有 `PATCH /documents/{documentId}`（edit 有效权限 +
   强 If-Match + Project/Space 归档检查）。If-Match 基准为 `documents.metadata_version` 的
   Document 完整表示（identity + membership + variants + authorization）；整集替换
   （DELETE+INSERT 同事务），同 Space 存在、去重、Primary∈集合且可空在服务端验证；
   缺失/跨 Space 集合统一 422。移除全部 membership 不触碰 Document 行或 variants；
   Primary 迁移原子完成（部分唯一索引兜底）。并发替换以 Document 行 FOR UPDATE 串行，
   双写恰一次成功、另一次 412。`getDocument` 是该操作的读取基准（read 可见性沿 ADR-010
   Document 例外链），一并交付；Document 创建/列表/聚合归 P1-T004，本项不实现。

## Consequences

排序的持久化是密集整数槽位：每次移动重排受影响兄弟组并轮换其令牌，客户端持有被移动
兄弟的旧 ETag 会得到 412——这是表示真实的反映，不是额外锁。`position` 无唯一索引，
稠密性由事务锁序保证并由集成测试验证；未来如需数据库层兜底须正式扩展迁移。Document
ETag 覆盖 variants 表示，后续 T005/T006 的正文写必须轮换 `documents.metadata_version`
以保持该不变量。Collection 删除、恢复、跨 Space 移动与发布导航均不存在——需要时先正式
扩展合同。P1-T004 的列表/创建路径必须复用本边界的同 Space/Primary 验证，不得另行发明。

## Validation

P1-T003 真实 PostgreSQL/HTTP 集成覆盖：同形 404 与角色标签、受限 Space 列表掩蔽、
快照 cursor 绑定/过期/generation 失效、创建幂等重放/失败回滚/降级重授权、
改名-移动-排序事务与兄弟令牌轮换、边界与环拒绝、归档冻结（Space/Project）与读取保持、
Document 可见性（custom/restricted/跨项目）、membership 整集替换/清空保留 identity/
Primary 切换/语义拒绝/条件并发/并发恰一次。离线 fixture 与生成绑定同步扩展；
旧迁移与历史证据字节不变。
