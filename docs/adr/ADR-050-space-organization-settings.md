# ADR-050 — Space 元数据与 Organization 基本资料扩展

- Status: Accepted for Space metadata (P2-T050, OpenAPI 0.65.0 / migration 0047) and the Organization profile contract (P7-T010, OpenAPI 0.66.0 / migration 0048).
- Date: 2026-11-16
- Scope: P2-T050～P2-T052、P7-T010～P7-T011

## Context

批准的空间原型包含 name 以外字段，但 ADR-011/OpenAPI 的创建与更新仅支持 name。组织设置有导航却回退到 ProjectHub，基本资料缺少独立合同。这是原型、契约和交付覆盖之间的缺口。

## Space decision

采用[补充设计](../design/space-organization-settings-spec.md)的 Space 部分。OpenAPI 0.65.0 与迁移 0047 取代 ADR-011 的 name-only 请求字段边界。可空字段 PATCH 显式传 null 清空，省略保留。实际写入轮换 metadata version 并提交原有 `space-create` / `space-update` 审计和 Outbox。当前 If-Match 下的相同设置返回原 ETag。slug 由项目内数据库唯一约束保护，创建后由数据库拒绝修改。生成值取 Space ID 的 SHA-256 十六进制前缀，遇占用延长，归档继续保留标识。名称沿用正式 Name 的非空语义，写入前 trim。描述是纯文本，保留非空白文本的原样，消费端按文本渲染。

ADR-010/039 的授权、ADR-011 的 Space / Project 归档边界继续适用。候选接口只向有效项目管理员返回同组织团队或有目标 Space 读权限的有效项目成员。对拟创建的 inherit Space 按项目权限判断。负责人和团队 ID 可同时设置，写事务校验新关联。当前角色、团队和用户有效性检查与权限写入共享组织锁，关联对象的行锁覆盖并发删除或停用。移除授权、成员或团队后保留历史 ID，按 ID 查询候选返回空页，供页面显示“负责人已不可用”。没有成员或权限从维护关联派生。候选快照固定有序 ID，后续页重新核验当页对象，响应只含 ID 和名字。

## Compatibility

迁移 0047 保留存量 Space 名称、ID、归档以及有效列表游标。旧创建记录的 name-only 指纹和历史创建名保留，读取时将新增默认字段与 slug 补进旧重放响应并返回重放专用 ETag。客户端更新设置前须 GET 当前空间以取强 ETag。name-only 请求继续有效。旧版严格响应校验器会拒绝新增字段，使用该校验器的客户端须配套升级。部署先迁移，再协调切换 Core 版本。混用新旧 Core 处理 Space 请求会产生不一致的 ETag 和游标表示。详情见 [API 协议](../../api/PROTOCOL.md#p2-t050-space-metadata-openapi-0650)。

新建 Document 的语言和受众仍由调用者显式提交。空间默认值只用于初始化，已有 Document、FAQ、Revision 和 Publication 不随之写入。slug 不参与路由。服务端验收与限制见 [P2-T050 证据](../issues/evidence/P2-T050.md)。

## Organization profile decision

Adopt the API portion of the [supplementary design](../design/space-organization-settings-spec.md). Organization display name reuses the Name nonblank rule after trim. New name input uses the existing AuthSession and AuthOrganization limit of 200 Unicode code points so a profile write stays within both identity contracts. Existing stored names are carried forward verbatim. The non-unique name is display text. Description is also text, at most 2,000 code points. A whitespace-only description is cleared to an empty string. Clients render these values as text.

OpenAPI 0.66.0 adds getOrganizationProfile / updateOrganizationProfile. A scoped session or token must match the path and active members may read. The Organization administrator role authorizes the write. The same masked 404 covers missing and inaccessible organizations. The role and credential are checked in the update transaction. The authorization row is acquired before the credential lock to serialize against Organization membership removal and token revocation. Strong ETags bind the profile representation and metadata version. A normalized no-op holds the validator and skips persistence. A committed save has no effect on permission generation or the identity/session scope. Previously issued cookies read the new name directly from the existing join to organizations.

Forward migration 0048 adds profile metadata and a separate [Organization-scoped event and audit contract](../../api/events/README.md#p7-t010-organization-profile), keeping the Project-driven Publication worker outside the write path. Each actual update commits the metadata token, event and paired audit in one transaction. Existing session and Organization list schemas retain their prior shapes. Deploy 0048 before enabling the new endpoints.

O02/O03 server acceptance is recorded in [P7-T010](../issues/evidence/P7-T010.md). Organization Shell UI and O01–O03/U01–U02 browser acceptance are tracked in P7-T011.
