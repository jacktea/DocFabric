# ADR-050 — Space 元数据与 Organization 基本资料扩展

- Status: Proposed（设计与计划交付；未替代现行正式合同）
- Date: 2026-11-16
- Scope: P2-T050～P2-T052、P7-T010～P7-T011

## Context

批准的空间原型包含 name 以外字段，但 ADR-011/OpenAPI 的创建与更新仅支持 name。组织设置有导航却回退到 ProjectHub，基本资料缺少独立合同。这是原型、契约和交付覆盖之间的缺口。

## Proposed decision

采用[完整设计](../design/space-organization-settings-spec.md)：Space 增加项目内唯一且创建后不可修改的 slug、描述、新文档默认值与可空人员/团队维护关联；人员/团队不授予权限。组织设置仅管理名称/描述并复用已有管理入口。强 ETag、事务授权、审计和 forward migration 作为落地要求。

ADR-011 中 updateSpace/createSpace 仅 name 的表述是现行实现边界；P2-T050 正式扩展时记录替代范围与兼容验证，在此之前不得仅按提案发送额外字段。ADR-010/039 的授权与 ADR-011 的归档规则维持。组织成员/项目成员/站点读者身份保持分离。

## Consequences and validation

不将空间 slug 当作发布 URL；不把维护负责人当 ACL；不追写现存内容或 Publication。旧数据安全回填，旧客户端兼容边界实测。S01–S05/O01–O03/U01–U02 为验收要求，不是已通过记录。实施开工复核本提案与正式契约，若发现冻结规则冲突，记录并暂停受影响实现。
