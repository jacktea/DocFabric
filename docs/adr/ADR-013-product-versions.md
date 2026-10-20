# ADR-013 — Product versions and the default initial value

- Status: Accepted
- Date: 2026-10-20
- Scope: P1-T009；实现验收归 Issue 证据。

## Context

`project_versions` 自 0001 起只有 id/project_id/name/created_at，仅被
`projects.default_product_version_id` 的复合 FK 引用；合同 0.6.0 的 25 个操作没有任何
版本端点，`updateProject` 只校验默认值指向同 Project 存在的版本。冻结规则确认：产品
版本是 Project 内的分类元数据（原型 `f02bdc8ccb33426b8de9c424de5f7339`：版本标识 +
显示名称 + 适用状态徽章 + 默认标记，创建抽屉只有可编辑的 key 与说明文案），绝不是
Git 分支、继承或合并模型；**默认产品版本变更只影响后续新建文档/FAQ/站点的默认初始
值，不改既有适用版本与来源规则**。Issue 要求交付重名校验、默认/维护/归档状态与
默认值接口。

## Decision

1. **实体表示**：版本 = `key`（同 Project 唯一标识，如 `v3.1`，创建后不可变，形状
   `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`）+ `name`（可变显示名称）+ `status`
   （active/maintenance/archived）。forward 0009 增列并回填存量行（key←id、status←
   active、`metadata_version`←`migrated`），`UNIQUE(project_id, key)` 落库。重名 =
   同 Project 内 key 重复，返回 409 `VERSION_KEY_EXISTS`（新 problem，加入
   CreationProblem 联合）；同一 key 在其他 Project 合法存在，拒绝响应不泄露其他
   Project。显示名称不参与唯一性——它是标签，不是身份。
2. **授权与归档**：版本没有独立 ACL——可见性就是 Project 可见性（loadProject 的
   组织 ∩ 项目成员掩蔽 404），任何 Project 成员可读全部注册表（角色标签取 Project
   角色）。治理（创建/改名/状态推进）沿用 manage_project 语义：Project administrator
   专属（与 updateProject 改默认值同一边界，ADR-010）；归档 Project 冻结版本写
   （409 ARCHIVED），读取/列表保持 200。此为记录在案的选择：版本注册表是 Project
   级设置数据，编辑者/审核者不经手。
3. **状态矩阵（单向）**：允许 active→maintenance、maintenance→archived 与直接
   active→archived；逆向（maintenance→active、archived→任意）为 422 语义无效输入，
   同值写入是保值 no-op（轮换令牌）。archived 是冻结终态：一切 PATCH 返回 409
   ARCHIVED、读取保持。与 Project/Space 的二态显式 archive 命令不同，三态分类的
   推进经 `updateProjectVersion` 的 status 字段在同一强 If-Match 事务内完成，不设
   恢复（无冻结语义，不发明）。**归档当前 Project 默认版本被拒绝（422 /status）**：
   必须先显式清除或切换默认值，服务端不做任何隐式改写。
4. **默认值规则**：`updateProject` 的 `defaultProductVersionId` 在既有"同 Project
   存在"校验上追加资格校验——archived 版本不可成为默认（422 /defaultProductVersionId，
   与缺失/跨 Project 同形）。默认指针只存在于 Project 表示：切换默认不轮换任何版本
   令牌、不改写任何既有 `applicable_product_version_ids`（working copy/Revision 的
   JSONB 快照）或未来 Site 来源规则。新建 Project 默认 null（既有行为）。
5. **协议表**：`createProjectVersion` 携带必填 Idempotency-Key，
   `project_version_create_requests` 以 (principal, path Project, key) 为主键持久
   24 小时原子精确重放（重放复查治理资格与归档并刷新表示角色）；
   `listProjectVersions` 使用 `project_version_list_snapshots`（15 分钟、绑定
   principal/project/limit/权限 generation，versionId 升序、快照正文固定）。版本
   ETag = 摘要(metadata_version + 完整表示)；成功写轮换。创建固定 active 状态，无
   初始状态/Site 关联/membership 输入——版本创建不得触碰 Site 草稿或来源配置（原型
   明确移除"初始关联发布站点"）。不实现删除（无冻结语义）。适用版本引用的业务校验
   （引用存在性、同 Project）归 P1-T004 的文档创建路径，本项只交付注册表与默认规则。

## Consequences

`key` 不可变意味着"改标识"只能新建版本；这是有意的——版本标识被既有
applicability/来源引用，可变会破坏精确引用语义。默认资格校验使
`updateProject` 对 archived 版本从"接受"变为 422：这是本任务授权内的规则补全，不是
破坏性合同变更（0.6.0 从未表示过 archived 默认合法，因为状态本身尚不存在）。版本
status 不参与任何读取可见性或发布解析——解析行为归其所属阶段（Site 来源、构建）。
后续 P1-T004 创建文档时的 `applicableProductVersionIds` 校验必须复用本注册表
（存在 + 同 Project），并可自行决定对 archived 版本的处理，但不得在本层之外另行
发明重名或默认规则。

## Validation

P1-T009 真实 PostgreSQL/HTTP 集成覆盖：同形 404 与角色标签、注册表全员可读、快照
cursor 绑定/limit/scope/generation 失效、创建治理（viewer/editor 403、归档 409）、
重名正反例与跨 Project 隔离、幂等精确重放/换体拒绝/失败回滚、key/name 形状拒绝、
改名-推进与 If-Match 428/400/412、逆向与同值矩阵、归档终态冻结与读取保持、归档
默认版本拒绝与清除后放行、archived 默认值 422、默认切换不改写既有 applicability
（SQL 断言）、默认切换不轮换版本 ETag、并发单胜（412）与并发重名单胜（409）。
离线 fixture/协议/生成绑定与计数同步扩展；旧迁移与历史证据字节不变。
