# ADR-008 — OpenAPI First

- Status: Accepted（P0-T009/010 已交付首批 OpenAPI 与离线统一协议；P0-T011 已增加 codegen spike，业务服务尚未交付）
- Date: 2026-10-17
- Scope: DocFabric REST 合同、并发错误及领域边界

## Context

Admin、后端、集成与测试需要共同合同；仅从实现推导文档容易让字段、错误和授权漂移。[总体计划](../../PLAN.md)规定 REST OpenAPI V1 独立于 Go / React 实现。[最终冻结决定](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)规则 3、7、9 还要求基础授权、归档及搜索隔离不能延迟到 UI 后补。

## Decision

1. DocFabric 平台 REST 采用 OpenAPI First：先提交并验证正式 OpenAPI，再生成/实现适用客户端与服务端约束。KDoc 和 Publication 有独立 JSON Schema，通过正式引用/兼容验证衔接，不能在各端复制私有结构。P0-T009 已创建 [api/openapi.yaml](../../api/openapi.yaml) 与 [请求响应/授权/状态说明](../../api/README.md)，P0-T010 统一错误与并发协议后复验；P0-T011 已交付 [可复现 codegen spike](../../tools/codegen/README.md) 与 fixture-only HTTP 适配，当前无业务服务。
2. 合同要明确成功与校验失败、无权、未找到、归档拒绝、并发冲突等路径，表达 WorkingCopy 的乐观并发和精确 Revision 审核语义。协议细节由相应任务决定；本项不发明请求字段、状态码或端点。生成类型不能代替运行时校验、事务或鉴权，错误也不能泄露无权对象标题/计数，见 [ADR-006](ADR-006-optimistic-editing.md)。
3. 四类默认角色为管理员、编辑者、审核者、查看者。服务端按 Project / Space / Document 有效权限执行基础读取、编辑、提审和审核；Collection membership 不构成 ACL。Organization 与 Project 作用域分离，FAQ / API 的独立 Project 归属不能被接口强行映射成 Space 文档。详细基础授权在 Phase 1，发布动作在 Phase 3，增强在 Phase 7，见 [ADR-002](ADR-002-modular-monolith.md)。
4. Site 构建、激活、回滚的授权为项目管理员或站点负责人，不能从文档批准权限自动推出；不新增 Publisher 默认角色。公开 Site 选非 Public Audience 需管理员风险确认，Audience 分类不替代鉴权。Project / Space 归档禁止相应新建、编辑、新发布构建；保留当前线上站点，停用另行显式执行。前端、REST 与 Worker 必须一致执行这些限制。
5. 保存 WorkingCopy、固定精确 Revision 提审、批准资格、Site 构建与激活是不同操作语义，见 [ADR-004](ADR-004-working-copy-revision.md)及 [ADR-003](ADR-003-publication-manifest.md)。默认产品版本变更只影响未来新对象的初始值，不能被接口实现为批量迁移既有对象。管理与读者搜索采用独立合同入口及执行路径，遵守 [ADR-005](ADR-005-search-projection.md)的物理隔离、数据范围与权限过滤。
6. 平台自身 REST OpenAPI 与用户维护的 API 文档是两个概念。后者作为 Project 级 ApiDefinition / 不可变 DefinitionRevision 管理，具有自己的 API 版本与导入验证，不走 Document / FAQ 提审状态机；无效定义不参与发布，导入不改现有 Publication。API Reference 的 OpenAPI 规范版本也不等于产品版本或 DefinitionRevision。

## Consequences

调用者与实现能在同一合同上并行，错误与并发更可复验。代价是每次接口变更需同步正式合同、生成兼容检查与运行验证；不能靠 mock 或临时私有格式绕过尚未交付的 Schema / OpenAPI。权限规范写入合同仍需实际服务拒绝路径验证。

## Alternatives

- Code First 后补接口文档：容易产生多端结构与失败语义漂移，不采用。
- GraphQL / 私有 JSON RPC 代替既定 REST：增加当前范围外协议，不采用。
- 只依赖生成类型或 UI 角色开关：无法保证运行时授权、原子保存与归档限制，拒绝。

## Follow-ups

P0-T010 已更新 [统一 HTTP 协议](../../api/PROTOCOL.md)，版本 0.2.0 的正式 OpenAPI
保留首批全部 15 操作，真实验证 problem+json、强 ETag/If-Match、409/412 分流、
权限 masking、全部列表 Cursor 和四类 POST Idempotency-Key。T009 的 56 条示例已
迁移并配对复验；新增协议交换/序列不是业务服务或授权/持久化通过证据。T011 只在
该完整合同基线上做 codegen spike，仍不能据生成类型放行 P0-EXIT。

P0-T011 基于 0.2.0 正式输入生成两端绑定；Go 直接处理 KDoc `$defs` 失败，采用断言保留的临时引用展开，逆变换测试比较完整 Schema，原合同逐字节不变。生成物不编辑，重复生成核查全部字节；nullable、problem+json、ETag/If-Match 和 Revision 正文版本均保留。默认绑定错误需适配成正式 problem 响应，生成类型仍需运行时验证，不构成 ACL/事务/持久化幂等证据。

P0-T009 / 010 / 011 已交付平台合同、统一协议、离线 fixture 和 codegen spike。Phase 1 / 3 / 4 / 7 分别验证基础业务、发布、搜索与增强授权。P0-T003 决策记录本身不交付实现；目前仍无业务接口服务或 API 导入功能。
