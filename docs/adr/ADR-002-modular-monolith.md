# ADR-002 — Modular Monolith

- Status: Accepted（架构方向已采纳；服务、Migration 与授权实现尚未交付）
- Date: 2026-10-17
- Scope: V1 后端模块、真源与授权责任

## Context

V1 需要统一 Knowledge Core、编校、发布、搜索及资源管理，且精确修订、权限、归档等约束跨模块生效。过早拆服务会增加事务与权限同步成本。[总体计划](../../PLAN.md)选定 Go Modular Monolith、PostgreSQL、S3 / MinIO（2026-10-19 经人工决定，本地开发基础设施以 RustFS 替代 MinIO，S3 兼容边界不变，见 P0-T018）、Meilisearch、PostgreSQL Outbox + Worker。[最终冻结决定](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)规则 3、7 冻结四类角色、发布动作与归档边界。

## Decision

1. V1 后端采用 Go 模块化单体，以明确领域模块组织 Knowledge Core、编校、资源、发布、搜索及授权。共享部署不意味着任意跨模块写表；写入经所属模块的业务边界执行，跨模块不变量在应用事务内维护。PostgreSQL 为业务真源，S3 / RustFS（S3 兼容）保存版本化素材和制品，Meilisearch 为可重建投影，见 [ADR-005](ADR-005-search-projection.md)。
2. 后台长任务经 PostgreSQL Outbox 与 Worker 执行，避免业务提交成功而任务通知丢失。Worker 是同一模块化后端的执行进程边界，不提前拆成微服务；索引及构建消费必须考虑重试、幂等和过期任务。具体表、消息与事务协议由后续正式 Contract / Migration 决定，本次不定义私有队列格式。
3. Organization 与 Project 是不同作用域；Project 工作区不提供组织切换器。Space 管理知识，Site 管理发布。Document 恰属一个 Space；同 Space 的 Collection membership 引用同一个 identity，Primary 最多一个且可空。Collection 不形成 ACL，也不决定 Site 导航。FAQ / API 独立归 Project，不能为复用授权路径而强加虚构 Space。
4. 基础角色保持管理员、编辑者、审核者、查看者四类。角色、有效权限和具体动作分开建模；Project / Space / Document 的读取及写入要在服务端鉴权，继承授权、Space 补充和 Document 例外需可解释，不能仅靠隐藏按钮。Organization 角色不能当作 Project 角色直接使用，移除直接授权不等于移除继承授权；最后管理员保护由成员模型落实。详细授权合成及正反例留 Phase 1，Team / OIDC 等增强留 Phase 7。
5. Site 构建、激活、回滚仅归项目管理员或站点负责人；站点负责人是动作授权关系，不是第 5 类默认角色。编辑者或审核者不能凭内容编辑/批准权限自动取得发布权。公开 Site 选择非 Public Audience 时还需管理员风险确认；Audience 标签本身不是授权，见 [ADR-003](ADR-003-publication-manifest.md)。REST 和后台任务必须遵守同一业务边界，见 [ADR-008](ADR-008-openapi-first.md)。
6. 归档 Project / Space 冻结对应作用域的新建、编辑及新发布构建；Space 归档后，其他可构建来源的后续解析默认排除该 Space 并提示。归档不能通过异步任务绕过，也不改写已有 Revision / Publication。已激活站点继续可访问；停用是独立显式操作，见 ADR-003。

## Consequences

事务与基础授权集中在一套领域规则中，减少分布式一致性负担，也为将来按实际瓶颈拆分保留模块边界。代价是需要防止模块互相直接写入、让 Worker 绕过归档/授权检查，以及在单体内出现隐式耦合。Outbox 不意味着投影强一致；权限撤销与发布切换仍需查询/激活边界保护。

## Alternatives

- V1 直接拆微服务：增加跨服务事务、修订与权限同步成本，当前不采用。
- 无边界单体及前端唯一鉴权：部署简单但无法维护跨入口业务不变量，拒绝。
- 新增 Publisher 默认角色：与冻结的四类角色冲突；采用项目管理员/站点负责人动作边界。

## Follow-ups

P0-T012 存储落地：[两条 PostgreSQL Migration 与关系说明](../../backend/migrations/README.md)
覆盖父计划 16 张核心表与 3 张直接角色输入表；有效权限仍由服务端合成，角色不自动授予
发布动作。WorkingCopy/精确 Revision、历史 Asset/Snippet、归档字段和未来默认产品版本
关系分离；不引入 Site/Publication 表或 Renderer 数据库访问。T013 承接不可变更新保护、
单调修订与系统性约束测试；本次真实库迁移不证明这些服务/业务路径完成。

P0-T012～015 落实 Migration / Server / Worker；Phase 1 完成基础授权、继承/例外与归档写入失败路径，Phase 3 完成发布动作边界，Phase 7 再增强。模块名、目录存在或工具链测试均不证明服务与权限已经实现。
