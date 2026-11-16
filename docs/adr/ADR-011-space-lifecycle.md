# ADR-011 — Space lifecycle and archive boundary

- Status: Accepted
- Date: 2026-10-19
- Scope: P1-T002；实现验收归 Issue 证据。Space 写入字段、no-op 和升级重放由 [ADR-050](ADR-050-space-organization-settings.md#space-decision) 增补。

## Context

P1-T001/P1-T010 之后，Space 只有合同中的 `listSpaces`/`createSpace`（未实现业务）与
`spaces` 表的 `lifecycle`/`permission_mode` 列，没有表示并发基准、创建重放记录或列表快照
存储。冻结规则 B7（Project 与 Space 归档边界）、PROTOCOL 的 cursor/幂等义务与
ADR-010 的有效权限需要一组一致的落地决定；`恢复/restore` 在冻结规则、三份关联原型
（知识空间管理、空间设置、项目设置）与 Phase 计划中均无定义。

## Decision

1. **Space 表示与并发**：`spaces.metadata_version core_token NOT NULL`（forward 0007，
   存量行以 `migrated` 起始）是 Space 设置的唯一 opaque 并发基准。getSpace/updateSpace/
   archiveSpace/createSpace 返回强 ETag = 摘要(metadata_version + 完整返回表示)；成功写
   入轮换版本。updateSpace 仅接受 `name`，要求当前强 If-Match（缺失 428、错误 412），
   Owner Project/identity 不可经 API 变更（0006 已有数据库 scope 保护）。
2. **授权**：沿用 ADR-010。可见性 = 活跃 Organization membership ∩ 显式 Project
   membership ∩（Project administrator 或 inherit 模式或 Space 直接授权）；`authorization.role`
   标签取适用来源在 viewer<editor<reviewer<administrator 严格链上的最高值——该链使
   标签与动作并集精确一致。Space 创建/改名/归档均为 Project administrator 动作
   （manage_project），Space 直接授权（含 administrator）不授予 Space 治理或发布权。
3. **显式归档命令**：`POST /projects/{projectId}/archive` 与 `POST /spaces/{spaceId}/archive`
   携带必填 Idempotency-Key、无正文；归档 Project 需 Project administrator，归档 Space 同
   且要求父 Project 未归档（父已归档返回 409 ARCHIVED）。归档是单向命令：冻结新建、
   编辑与后续新发布构建，保留既有 Revision/Publication 与线上站点，停用站点仍属 Phase 3
   的显式独立操作；`lifecycle` 值供后续来源解析使用，不触发任何 Publication 改写。
   不实现 restore——没有已冻结的恢复语义，未来需要时必须先正式扩展合同。
4. **归档命令的幂等**：对已归档目标重复归档是授权 no-op，返回当前表示与同一 ETag。
   归档后的作用域禁止改名、权限与模式变更，表示在 API 层不可再分化，因此天然重放
   即精确历史重放，不需要为归档命令增加持久重放表；并发同 key 以事务 advisory
   try-lock 表达 pending（409 IDEMPOTENCY_IN_PROGRESS）。
5. **createSpace 去重范围含路径**：PROTOCOL 规定 principal+method+path+query+key；`{name}`
   正文不含 Project，故 `space_create_requests` 以 (principal_id, project_id, request_key)
   为主键持久化 24 小时原子成功重放（含授权刷新与父归档复查），与 createProject 的语义
   一致。listSpaces 使用 `space_list_snapshots`（15 分钟、绑定 principal/project/limit/权限
   generation、快照正文固定），沿用 Project 列表的锁序：Organization generation 行 FOR
   UPDATE 后锁定可见输入、再读 generation。

## Consequences

Space 列表在授权撤销/角色变化后旧 cursor 失效（generation 变化），但 Space 改名/归档/新建
不使既有快照失效——快照行按协议固定，遍历中不插行/跳行。归档不删除任何行；管理列表仍
包含已归档 Space（lifecycle 可见）。没有恢复 API：误归档的修复需等待未来正式合同扩展，
本 ADR 不为运维通道发明规则。后续 Document/Collection 业务必须在自己的提交事务内复用
本边界的有效权限与归档检查。

## Validation

P1-T002 真实 PostgreSQL/HTTP 集成覆盖：四类角色与 restricted Space 的可见性/同形 404、
角色标签最高来源、权限过滤列表与快照/cursor 绑定（含撤销再授予）、创建原子幂等/并发/
失败回滚、If-Match 条件并发、归档前后合法与禁止写入、已批准 Revision 与历史保持、
跨 Project 不可越权与凭证撤销。离线 fixture 与生成绑定同步扩展；旧迁移字节不变。
