# Architecture Decision Records

[ADR-019 — Core change events and atomic audit](ADR-019-core-change-events-audit.md)
is Accepted for P1-T011: private V1 event schemas, transaction-local actor context,
eighteen row producers, immutable paired audit and honest unregistered Worker
retry/dead-letter behavior. Runtime acceptance remains in the Issue evidence.

[ADR-018 — Snippet drafts, approved exact revisions and consumer references](ADR-018-snippet-revisions-references.md)
is Accepted for P1-T008; runtime acceptance and review remain in its Issue evidence.

本目录记录 DocFabric 的关键架构决策。

## ADR Status

[ADR-017 — Asset identity, immutable versions and default AltText](ADR-017-asset-versions.md)
为 Accepted，承接 P1-T007 的 Project 级 Asset 库、追加不可变版本、精确 (assetId, version) 引用、
默认/覆写 AltText 分离、对象存储写入与事务失败恢复，forward 0013。

[ADR-016 — Exact Revision and editorial decisions](ADR-016-exact-revision-review.md)
为 Accepted，承接 P1-T006 的正式审核动作、精确修订、历史与事务协议，forward 0012。

[ADR-015 — WorkingCopy read, replace and comparison context](ADR-015-working-copy-save.md)
为 Accepted，承接 P1-T005 的条件保存、完整冲突上下文、独立令牌与 forward 0011；验收归 P1-T005。

[ADR-014 — Document creation and management lists](ADR-014-document-creation-management.md)
为 Accepted，承接 P1-T004 的真实创建、Owner/Locale 元数据与权限过滤快照列表；验收归 P1-T004。

2026-10-17，P0-T003 将已冻结方向写成八份正式 ADR。`Accepted` 表示技术决策已采纳，不表示 Schema、服务、UI、权限或发布流程已经实现。任务验收与自审见 [P0-T003 证据](../issues/evidence/P0-T003.md)。

业务语义以 [最终设计决策](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)为准；旧原型/状态表中的待确认提案由该最终章节覆盖。[选定稿及纠正](../design/REVIEW-INDEX.md)、[状态矩阵](../design/STATE-ACCEPTANCE-MATRIX.md)仍是后续实现验收依据。范围按 [PHASE-0 P0-T003](../plans/PHASE-0.md#p0-t003-建立-adr)承接，未重开设计审批。

| ADR                                         | Topic                               | Status   |
| ------------------------------------------- | ----------------------------------- | -------- |
| [ADR-001](ADR-001-kdoc-stable-contract.md)  | KDoc as Stable Document Contract    | Accepted |
| [ADR-002](ADR-002-modular-monolith.md)      | Modular Monolith                    | Accepted |
| [ADR-003](ADR-003-publication-manifest.md)  | Publication Snapshot / Manifest     | Accepted |
| [ADR-004](ADR-004-working-copy-revision.md) | Working Copy and Immutable Revision | Accepted |
| [ADR-005](ADR-005-search-projection.md)     | Search as Rebuildable Projection    | Accepted |
| [ADR-006](ADR-006-optimistic-editing.md)    | Optimistic Editing                  | Accepted |
| [ADR-007](ADR-007-renderer-isolation.md)    | Renderer Isolation                  | Accepted |
| [ADR-008](ADR-008-openapi-first.md)         | OpenAPI First                       | Accepted |
| [ADR-009](ADR-009-initial-identity.md)      | Initial identity and Project scope  | Accepted |

[ADR-010 — Effective Core permissions](ADR-010-effective-permissions.md) 为 Accepted，承接 2026-10-19 用户确认的 Document 例外合成规则；验收归 P1-T010。
[ADR-011 — Space lifecycle and archive boundary](ADR-011-space-lifecycle.md) 为 Accepted，承接 P1-T002 的 Space 表示/并发、显式单向归档命令与冻结边界；验收归 P1-T002。
[ADR-012 — Collection structure and Document membership](ADR-012-collection-structure-membership.md) — P1-T003，**Superseded by [ADR-056](ADR-056-space-unified-tree-and-authoring.md)（2026-11-22）**；多对多 Collection 拟在 `P2-E18` 彻底退役并由单父级空间树取代，本文保留作历史依据。
[ADR-013 — Product versions and the default initial value](ADR-013-product-versions.md) — P1-T009，**Superseded by [ADR-057](ADR-057-retire-product-versions-and-publication-v3.md)（2026-11-23）**；项目产品版本拟在 `P2-E19` 彻底退役，本文保留作历史依据。

## Frozen Direction

- KDoc 是平台级稳定正文协议，不能依赖 Tiptap。
- KDoc 使用 JSON Schema 和显式 schema version。
- Backend V1 为 Go Modular Monolith。
- Working Copy 可变，Revision immutable。
- Publication 代表一次完整 Site Release。
- Publication 固定精确文档/Snippet 修订与 Asset 版本；构建、激活、历史制品回滚分离，归档不改写当前线上快照。
- Renderer 只读取 Publication Manifest，不读取 Knowledge Core 数据库。
- Search Index 是可重建 Projection：管理端按 Space 权限检索全部编校状态（含 WorkingCopy 和审核中内容）；读者端仅检索当前 Site 的 Active Publication，两套索引与查询逻辑物理隔离。
- MVP 编辑并发使用 Optimistic Locking。
- WorkingCopy 保存不生成 Revision；冲突保留本地输入，重新加载前明确确认丢弃，不新增 Branch。
- API Contract 采用 OpenAPI First。
- 四类默认角色与发布动作授权、Audience/鉴权分离、Locale 回退、默认产品版本及 Analytics 口径均继承最终决定；正式 ADR 记录技术承接，不重开已完成的产品拍板。

## Ten Frozen Rules → ADR

编号对应最终决定 B 节；此表关联技术决策，业务运行证据仍归后续 Issue / Gate，不能用 ADR 或 fixture 替代。

| 规则                                                                           | 技术承接                                                                                                                                                  | 后续交付边界                                                              |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 1 Snippet 精确已批准修订；消费者显式升级草稿并重新提审                         | [001](ADR-001-kdoc-stable-contract.md)、[003](ADR-003-publication-manifest.md)、[004](ADR-004-working-copy-revision.md)                                   | P0-T004 / 007 合同；Phase 1 / 2 / 3 模型、编辑与快照                      |
| 2 Asset 替换新版本；默认 AltText / 引用覆写；旧 Publication 不变               | [001](ADR-001-kdoc-stable-contract.md)、[003](ADR-003-publication-manifest.md)                                                                            | P0-T004 / 007 正式表达；Phase 1 / 2 / 3 实现                              |
| 3 四类角色；构建/激活/回滚归项目管理员或站点负责人                             | [002](ADR-002-modular-monolith.md)、[003](ADR-003-publication-manifest.md)、[008](ADR-008-openapi-first.md)                                               | Phase 1 基础授权、Phase 3 发布、Phase 7 增强；无第 5 类角色               |
| 4 Audience 是分类；公开 Site 包含非 Public 时由管理员风险确认                  | [002](ADR-002-modular-monolith.md)、[003](ADR-003-publication-manifest.md)、[007](ADR-007-renderer-isolation.md)、[008](ADR-008-openapi-first.md)         | Phase 3 来源/风险确认、Phase 7 受限访问；分类不能替代鉴权                 |
| 5 Locale 缺失默认告警隐藏；显式回退并标记未翻译                                | [001](ADR-001-kdoc-stable-contract.md)、[003](ADR-003-publication-manifest.md)                                                                            | P0-T007 / 008 合同与 fixture；Phase 3 解析/渲染                           |
| 6 构建/激活分离；事前勾选且成功无告警才自动激活                                | [003](ADR-003-publication-manifest.md)、[007](ADR-007-renderer-isolation.md)                                                                              | Phase 3 实测原子激活与历史成功制品回滚；不重建历史                        |
| 7 Project / Space 归档冻结写入/新构建；线上保留；停站显式执行                  | [002](ADR-002-modular-monolith.md)、[003](ADR-003-publication-manifest.md)、[008](ADR-008-openapi-first.md)                                               | Phase 1 写入限制、Phase 3 排除归档 Space 并提示及独立停用                 |
| 8 默认产品版本仅初始化未来新建 Document / FAQ / Site                           | [003](ADR-003-publication-manifest.md)、[004](ADR-004-working-copy-revision.md)、[008](ADR-008-openapi-first.md)                                          | Phase 1 / 2 / 3；不改既有适用版本、Site 来源与快照                        |
| 9 管理全状态按权搜索；Reader 仅当前 Site Active Publication；索引/查询物理隔离 | [005](ADR-005-search-projection.md)、[030](ADR-030-search-projection-isolation.md)、[007](ADR-007-renderer-isolation.md)、[008](ADR-008-openapi-first.md) | Phase 4；权限过滤覆盖标题/摘要/计数，拒绝路径不得泄露                     |
| 10 PV / UV / 无结果率 / 有帮助率及 90 天明细、日聚合长期保留                   | [005](ADR-005-search-projection.md)、[031](ADR-031-search-metrics.md)、[047](ADR-047-analytics-events-retention.md)                                       | Phase 4 基础搜索统计；P8-T004 访问/反馈事件、日聚合与保留期；P8-T005 展示 |

父计划额外要求：[001](ADR-001-kdoc-stable-contract.md) / [003](ADR-003-publication-manifest.md)明确 FAQ / API 的 Project 独立来源；[004](ADR-004-working-copy-revision.md)明确保存不生成 Revision、精确提审、批准不发布；[006](ADR-006-optimistic-editing.md)明确同文档/同批准基准冲突、保留输入、重新加载前二次确认、不新增 Branch；[002](ADR-002-modular-monolith.md) / [008](ADR-008-openapi-first.md)明确 Project / Space / Document 基础授权、继承/例外和归档边界。

## Contract Availability

P0-T003 当时只交付 ADR。后续 P0-T004 已落实 [正式 KDoc V1 Schema](../../packages/kdoc-schema/schema.json)、[结构与引用边界](../../packages/kdoc-schema/README.md)及根最小验证链路；P0-T005 已交付[共享 fixture 矩阵与 TS/Go validator](../../packages/kdoc-schema/fixtures/cases.json)，两端对同一 fixture 结论一致且错误可定位；P0-T006 已交付 [current-version 迁移接口与约定](../../packages/kdoc-schema/MIGRATION.md)，合法 V1 无损复制，不支持版本失败，两端结果一致，无实际历史版本转换。P0-T007 已交付 [Publication V1 Schema](../../packages/publication-schema/schema.json)、[固定快照/引用说明与最小正反例](../../packages/publication-schema/README.md)，真实接入根合同验证；构建候选/激活指针/历史制品边界见 ADR-003。P0-T008 已交付 [完整 AirPLM fixture](../../packages/publication-schema/fixtures/airplm/README.md)。P0-T009 已交付 [正式首批 OpenAPI](../../api/openapi.yaml)、[请求响应/授权/状态与 T010 承接](../../api/README.md)及真实离线验证。P0-T010 已交付 [统一 HTTP 协议](../../api/PROTOCOL.md)及真实离线交换/序列验证；P0-T011 已增加 [Go/TS codegen spike](../../tools/codegen/README.md)、可复现生成与 fixture-only HTTP 验证。P0-T012 已增加 [首批 PostgreSQL Migration 与字段/关系说明](../../backend/migrations/README.md)，真实空库版本化执行；T013 约束深化、业务服务仍未交付。P0-EXIT 仍需全部依赖及联合证据，单项合同完成不放行 Gate。

## Site draft governance

[ADR-020 — Site identity, draft settings and overview pins](ADR-020-site-draft-governance.md) records the P3-T001 unified model, one-time templates, current Publication isolation and Project pin limit.

## Site content sources and resolution

[ADR-021 — Site content sources and locale resolution](ADR-021-content-source-resolution.md) records the P3-T002 Space/Collection draft sources, identity dedup, archived-Space exclusion, exact-approval consumption and hide/fallback Locale policy.
[ADR-022 — Immutable Publication snapshot generation](ADR-022-publication-snapshot-generation.md) records the P3-T005 write-once snapshot transaction: funnel materialization into Manifest V1, navigation/theme lowering, exact dependency bindings, contract-scope gates and the metadata-only event.

## ADR Template

每份 ADR 至少包含：

```text
Title
Status
Date
Context
Decision
Consequences
Alternatives Considered
Follow-ups
```

架构变更不得只修改代码；如果推翻已冻结方向，必须新增或 supersede 对应 ADR。

- [ADR-023 — Outbox Publication build candidates](ADR-023-publication-build-candidates.md)（P3-T006）

- [ADR-024 — Authenticated Site draft previews and expiry](ADR-024-site-draft-preview.md)

- [ADR-026 — Exact Publication activation and queue-time automatic intent](ADR-026-publication-activation.md)（P3-T008）

- [ADR-027 — Publication history and retained artifact rollback](ADR-027-publication-history-rollback.md) — P3-T009 / OpenAPI 0.21.0 / forward 0025.
- [ADR-028 — 公开 Reader 读取接口与静态渲染边界](ADR-028-public-reader-serving.md) — P3-T010 / OpenAPI 0.22.0 / 无新迁移。
- [ADR-029 — 站点显式停用与归档读者边界](ADR-029-site-deactivation-archive-reader.md) — P3-T012 / OpenAPI 0.23.0 / forward 0026。
- [ADR-030 — 隔离的管理/读者搜索投影边界](ADR-030-search-projection-isolation.md) — P4-T001 / 无 OpenAPI、无迁移、无事件变更。
- [ADR-031 — 基础搜索指标的口径、记录与保留边界](ADR-031-search-metrics.md) — P4-T006 / additive 迁移 0028 / 无 OpenAPI、无事件变更；聚合、PV/UV 与展示留 Phase 8。

- [ADR-032 — Project FAQ and exact editorial revisions](ADR-032-project-faq-editorial.md) — P5-T001.
- [ADR-033 — Project FAQ categories and typed related Documents](ADR-033-faq-categories-related-documents.md) — P5-T002 / OpenAPI 0.32.0 / forward 0030.
- [ADR-034 — FAQ publication sources, pinned payloads and reader pages](ADR-034-faq-publication-sources-and-reader.md) — P5-T004 / OpenAPI 0.34.0 additive / forward 0031 / Publication V1 zero change.
- [ADR-035 — Project API Definitions, immutable Definition Revisions and API versions](ADR-035-api-definitions-and-immutable-revisions.md) — P6-T001 / OpenAPI 0.36.0 additive / forward 0032 / import、验证与发布留 P6-T002/T005。
- [ADR-036 — OpenAPI 导入边界、阻塞语义与 Normalized API Model 落点](ADR-036-openapi-import-validation.md) — P6-T002 / OpenAPI 0.37.0 additive / forward 0033 / 规范化阅读留 P6-T004，发布固定留 P6-T005。
- [ADR-037 — 只读派生契约阅读端点](ADR-037-read-only-derived-contract.md) — P6-T004 / OpenAPI 0.38.0 additive / 无迁移 / 无持久化 / 发布固定留 P6-T005、读者页留 P6-T006、搜索留 P6-T007。
- [ADR-038 — API 发布 payload 与精确修订固定](ADR-038-api-publication-payload.md) — P6-T005 / OpenAPI 0.39.0 additive / forward 0034 / `audience=Public` 契约缺口 / 读者页留 P6-T006、搜索留 P6-T007。
- [ADR-039 — Team 与继承授权增强](ADR-039-team-inherited-authorization.md) — P7-T001 / OpenAPI 0.41.0 additive / forward 0035 / 不新增第五类角色 / Collection 不参与 ACL / API Definition owner 仅为元数据。
- [ADR-040 — Organization OIDC identity, explicit binding and browser sessions](ADR-040-oidc-sso-identity.md) — P7-T003 / OpenAPI 0.42.0 additive / forward 0036 / secret 只写且服务端加密 / state+nonce+PKCE / 显式绑定无 JIT / 登录不授予项目权限。
- [ADR-041 — Private Site 的运行时鉴权与 Hybrid SSR](ADR-041-private-site-runtime-access.md) — P7-T004 / OpenAPI 0.43.0 additive / 公开读取可选凭证 / 受限模式实时查 Project 继承角色 / 401/403 零内容泄露 / 公开静态、受限按请求 SSR / no-store。
- [ADR-042 — 成员管理与有效权限解释](ADR-042-member-administration-and-permission-explanation.md) — P7-T002 / OpenAPI 0.45.0 additive / 无新迁移 / 组织角色仅准入、不产生 Project 角色 / 直接、团队、组织来源分离 / 移除成员级联团队归属与直接授权 / 最后组织管理员保护。
- [ADR-043 — 本地账号、会话与组织 API 令牌](ADR-043-local-accounts-console-sessions.md) — P7-T008/P7-T009 / OpenAPI 0.47.0 additive / forward 0037 / 全局邮箱+Argon2id 密码账号 / 组织范围 session 与控制台 cookie / 多组织选择令牌 / 单组织账号管理边界 / 组织范围用户 API 令牌 / CSRF 与登录限流；2026-11-19 修订：全局唯一用户名与双入口登录、密码下限 8 位（0051 / OpenAPI 0.70.0）。
- [ADR-044 — Document 治理元数据与派生健康标记](ADR-044-document-governance-metadata.md) — P8-T001 / OpenAPI 0.53.0 additive / forward 0042 / owner+复审日+过期日 / UTC 读时判定 / 不改编校态、Revision 或 Active Publication / 治理 ETag 排除派生标记 / 无 180 天自动周期。
- [ADR-045 — 当前内容坏链检测与冻结 Publication 闭包审计](ADR-045-dependency-health.md) — P8-T002 / OpenAPI 0.54.0 additive / 无迁移、无事件 / 当前草稿与当前 review/approved Revision / 不可读目标统一掩码 / 外链只标 unverified / Publication 健康只读冻结 manifest 与不可变 payload / 不修复、不重建、不追写。
- [ADR-046 — 项目治理 Dashboard、过滤清单与发起复核入口](ADR-046-project-governance-dashboard.md) — P8-T003 / OpenAPI 0.55.0 additive / forward 0043 仅短期 cursor 快照 / 完整 summary 分母与重叠标记计数 / 确定性 urgency/date 排序 / 隐藏 Document/Space 不进 items 或计数 / 发起复核复用既有 WorkingCopy→Revision→editorial submit / 无工单、自动下线或 Publication 写入。
- [ADR-047 — 读者访问/反馈事件、日聚合与 90 天保留期](ADR-047-analytics-events-retention.md) — P8-T004 / OpenAPI 0.56.0 additive / forward 0044 / PV 按页面加载、UV 按站点+UTC 日+匿名会话哈希去重 / 有帮助投票按站点+route+日+会话唯一 / 日聚合长期保留、原始明细 90 天 / Worker 调度与 advisory lock / 无 Core 事件、无身份/IP/UA。

- [ADR-048 — 行内文档引用与冻结绑定](ADR-048-inline-document-links.md) — P2-T048，KDoc / Publication V1 可选扩展，OpenAPI 0.60.0，消费端先行。
- [ADR-049 — 同 Project 跨站点文档引用](ADR-049-cross-site-document-links.md) — P3-T016，**Superseded by [ADR-055](ADR-055-author-centric-document-links-and-excerpts.md)（2026-11-21）**；D1–D6 与 P3-T017/T018/T019 的历史交付仅作归档，不再是实现依据。

- [ADR-050 — Space 元数据与 Organization 基本资料扩展](ADR-050-space-organization-settings.md)：Proposed；设置缺口补齐，正式合同尚待实施。

- [ADR-051 — 管理端 shadcn/ui 组件体系与稳定版本升级](ADR-051-admin-ui-system.md)：Accepted（用户确认方向）；P2-E16 已收口。

- [ADR-052 — 实体短 ID 策略、业务序列号与可读展示/路由规范](ADR-052-entity-id-readability-slugs.md)：Proposed；规划 `P2-E17`（`P2-T068`～`P2-T073`），实现与契约扩展待逐项授权。

- [ADR-053 — 统一站点渲染运行时、受管访问入口与后台直达闭环](ADR-053-unified-site-runtime-and-entrypoints.md)：Accepted（2026-11-19 用户确认四项关键决策）；`P3-E05`（`P3-T020`～`P3-T025`）已 Done / `self_review_passed`。2026-11-20 增补「访问入口生命周期：撤销、还原与释放」，取代原「不可逆撤销」表述；`P3-E06` 的 `P3-T026` 还原与 `P3-T027` 释放均已 Done / `self_review_passed`（OpenAPI `0.74.0` / 迁移 `0054`），联合收口已于 2026-11-20 完成（Done / `self_review_passed`）。同日再次增补「站点 slug 与默认托管地址 1:1 派生」（`P3-E08` 的 `P3-T030`/`P3-T031` 均已 Done / `self_review_passed`，自审；`P3-E08` 收口待授权）：`managed_default` 改为原地派生、无撤销/还原/释放，`custom_domain`/`external` 生命周期不变（证据 [P3-T030](../issues/evidence/P3-T030.md)、[P3-T031](../issues/evidence/P3-T031.md)）。

- [ADR-054 — 管理端嵌入 Core 与部署打包收口](ADR-054-console-embedding-and-deployment-packaging.md)：Accepted（2026-11-20 用户确认方向与否决项）；`P3-E07`（`P3-T028`～`P3-T029`）已交付——admin-web 生产产物 `go:embed` 嵌入 `docfabric-server`（`/admin`）、renderer 容器镜像与 compose `apps` profile、部署凭证仅经环境注入（UI 密钥生成/展示/动态修改与 renderer 维护页已否决并记录）。两项均 Done / `self_review_passed`（零契约变更，证据 [P3-T028](../issues/evidence/P3-T028.md)、[P3-T029](../issues/evidence/P3-T029.md)）。

- [ADR-055 — 作者侧文档链接、发布期降级与冻结段落摘录（退役跨站点引用）](ADR-055-author-centric-document-links-and-excerpts.md)：Accepted（2026-11-21 用户确认三项产品决定与数据可清理）；作者只存 Document 身份，文档间链接在发布期按可见集合解析、缺失退化为文字；`documentRef + blockId` 冻结目标块到 Publication V2 `excerpts[]`，Reader 以标记 + hover/聚焦/点按浮层呈现；KDoc 保持 V1，Publication 升 V2；ADR-049 跨站点语法/入口/follow-arrive/handoff 与三张表整体退役，迁移 `0056`。`P3-E09`（`P3-T032`～`P3-T036`）与增补 `P3-T037` 均已完成（Done / `self_review_passed`）。

- [ADR-056 — 知识空间统一单父级树（Folder + Document）、空间左树右编与多语言/复制补齐（退役多对多 Collection）](ADR-056-space-unified-tree-and-authoring.md)：Accepted（2026-11-22 用户确认四项细节）；彻底退役多对多 Collection 与 `collection_documents`（Superseded ADR-012），引入统一单父级 `space_nodes`（`folder` 仅允许置于 Space 根或其他 `folder` 下，`document` 可置于根/`folder`/其他 `document` 下，支持混排与删除空且未被站点引用的 `folder`）；补齐 `POST /documents/{documentId}/duplicate`（支持同空间与同项目跨空间、KDoc 块 ID 与锚点重映射）与 `POST /documents/{documentId}/variants`（新增语言变体）；`site_sources` 与 `site_navigation` 转向 `subtree`；管理端侧栏以知识空间为一级入口、空间内左树右编、原「文档」降级为次级「全部文档」台账。批次 `P2-E18`（`P2-T074`～`P2-T079`）已全部 Done / `self_review_passed`。

- [ADR-057 — 彻底退役项目产品版本（ProjectVersion）并升级 Publication V3 / FAQ Payload V3](ADR-057-retire-product-versions-and-publication-v3.md)：Accepted（2026-11-23 用户拍板方案 A 与三项技术边界）；彻底退役 `ProjectVersion`、项目默认版本、文档/FAQ/API 适用版本数组与站点版本过滤层（Superseded ADR-013，废止冻结规则 #8）；新立 Publication V3（`schema-v3.json`，移除 `productVersion`）与 FAQ Payload V3（`faq-payload-v3.schema.json`，移除 `applicableProductVersionIds` 并跳过历史退役跨站 v2 封套号），V1/V2 保留历史只读与回滚兼容；OpenAPI 升级至 `0.80.0`（190 → 186 操作）、前向迁移 `0060_retire_product_versions.sql` 原地删 3 表 1 枚举与关联列并清洗 `sites.draft`（历史 `outbox_events` / `core_change_audit` 只读保留）；规划批次 `P2-E19`（`P2-T080`～`P2-T085`），`P2-T080` 就绪待授权开工。

- [ADR-058 — 站点模板体系（5 套双模式预设）、受控外观配置与读者端阅读体验升级](ADR-058-site-templates-appearance-and-reader-ux.md)：Accepted（2026-11-24 用户完成 `/grill-me` 设计对齐、离线样板及可折叠文档树确认并正式立项 `P3-E10`）；落实 5 套声明模板独立布局骨架与浅/深双模式 WCAG AA 默认色板（消除单色基线）、支持浅色/深色/跟随系统三态与自定义品牌主色暗色自适应、新增零自定义 CSS/JS 的受控 `SiteAppearance`（Logo/Favicon 复用素材库并在构建期冻结精确版本，迁移 `0061`、`OpenAPI 0.81.0`、Publication V3 可选 `theme.appearance` 向后兼容历史 V1/V2/V3）；概览页采用“80% 从 Manifest 自动派生 + 20% 轻量覆写”及无 API/FAQ 动态降级；补齐可折叠文档树（Folder 仅折叠 / 父文档可打开也可折叠）、`Cmd/Ctrl+K` 快速搜索弹层、TOC Scrollspy + 锚点复制、双模式代码高亮与图片 Lightbox；后台「主题与模板」统一收口并移除设置页裸文本 `themePreset`。规划批次 `P3-E10`（`P3-T038`～`P3-T043`），`P3-T038` 就绪待授权开工。

- [ADR-059 — Phase 9 AI 能力：写作、结构化翻译、双端语义检索与 RAG 知识问答](ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md)：Accepted（2026-11-25 用户完成 `/grill-me` 对齐架构边界与先写作翻译、后知识问答的交付顺序，并经 `/plan` 立项 `P9-E02`～`P9-E04`）；确定组织级 OpenAI-Compatible 配置（Chat/Embedding/预留 Vision 槽位）+ 部署 env 兜底 + 密文/SSRF/分层开关/网关限流与零正文计量；编辑器行内流式对比采纳（Document & FAQ 共享、受控 KDoc 转换）+ Worker 异步整篇 `DocumentVariant` 结构化保真翻译（`If-Match` 乐观锁应用）；复用 Meilisearch v1.55 物理隔离 `admin_chunks` / `reader_chunks` 与多维度 `userProvided` 向量，支持双端混合检索降级与 Grounded RAG 多轮问答（`#blockId` 溯源与受限站实时鉴权零泄露）；预留 `ai_jobs` 与 `vision_config` 供二期跨实体知识生成复用。阶段 A（`P9-T001`～`P9-T006`）已 Done；阶段 B（`P9-E04`：`P9-T007`～`P9-T010`）于 2026-11-26 顺延至 `P2-E20` 完成后启动（迁移号顺延至 `0064`、OpenAPI 顺延至 `0.85.0`）。

- [ADR-060 — 内容两级删除（回收站 → 彻底删除）、单语种移除与站点强制解绑（Document / FAQ / API）](ADR-060-content-deletion-trash-and-force-unbind.md)：Accepted（2026-11-26 用户确认四项设计细节及跨资产范围并立项 `P2-E20`）；为 Document（含单语种）、FAQ（含单语种）与 API 文档建立统一的「一级移入回收站（脱离 `space_nodes`、部分唯一索引释放 slug、摘除管理搜索、支持还原与单语种 Re-open）→ 二级回收站彻底删除 / 清空回收站（不限是否含历史修订，受控门控清理源表与孤儿素材引用，移除 `publication_api_payloads` 历史外键，保障不可变审计与既有线上站点/历史回滚 100% 零破坏）」；文档子节点支持 `promote`（默认）/`cascade`；活跃站点显式引用默认 `409 NODE_IN_USE` 并提供 `force: true` 同事务原子解绑选项；轻量编辑权。规划批次 `P2-E20`（`P2-T086`～`P2-T090`，OpenAPI `0.84.0` / 迁移 `0063`），在基于 `codex/phase-9-ai` 新建的 `codex/content-deletion-trash` 分支优先实施并在收口后合并回 `codex/phase-9-ai`；`P2-T086` 为 `Ready` 待授权开工。

- [ADR-061 — 管理端文档导入导出体系（Markdown / Word `.docx` / Typst PDF）](ADR-061-document-import-export-and-typst-publishing.md)：Accepted（2026-11-29 用户通过 `/grill-me` 逐项拍板并经 `/plan` 批准两阶段立项 `P2-E24` 与 `P2-E25`）；采用全 Go 原生引擎（`goldmark` Markdown + 自研面向 KDoc 20 类块的 OOXML `.docx` 读写含基础 OMML 公式）+ 仅 `docfabric-worker` 容器内嵌离线 `typst` 单二进制、Noto CJK/等宽字体与离线 `mitex` 公式包（`docfabric-server` 保持零 shell distroless）；混合同步/异步执行模型与 RustFS 制品留存（导出 24h / 导入预检 1h，仅发起人或项目管理员鉴权下载）；管理端三格式对称导出、整库目录类文档同名目录 ZIP 规则、单一 Locale 与已批准跳过告警、无权限静默防泄露；导入统一两步预检确认（文档内覆盖复用 `KdocDiffView` + `If-Match`）、Markdown ZIP 双向对称树映射与同包相对链接转 `documentLink`、图片 SHA-256 去重与可选 SSRF 外链转存；导入限 `Editor+` 且归档 `409`，单篇导出含 `Viewer`、整库导出限 `Editor+`、已归档允许导出留存。两阶段规划：`P2-E24`（`P2-T103`～`P2-T108`，导出闭环，OpenAPI `0.88.0` / 迁移 `0066`）→ `P2-E25`（`P2-T109`～`P2-T113`，导入闭环，OpenAPI `0.89.0`）；`P2-T103` 为 `Ready` 待授权开工。

- [ADR-062 — 文档划词批注与异步评论体系（纯外置双因子锚点与零污染隔离）](ADR-062-document-inline-annotations-and-comments.md)：Accepted（2026-12-01 用户拍板四项产品边界并立项 `P2-E26`）；坚持 KDoc V1 零侵入、导出/站点/搜索/AI 零污染、不改写 `WorkingCopy`/不触发 `If-Match` `412` 冲突；采用纯外置双因子锚点（`text_range` 单块/跨段划词 + `block` 非文本整块）与前端 L1/L2/L3 三级重定位和 `detached`（「原文已变更」）降级，覆盖编辑态与审阅态（批准非阻断提示）、复用 4 角色权限矩阵、安全 `@提及`（实时 `read` 权限裁剪）与站内「批注收件箱」抽屉深链定位（OpenAPI `0.92.0` / 迁移 `0068`）。规划批次 `P2-E26`（`P2-T115`～`P2-T120`），`P2-T115` 为 `Ready` 待授权开工。

- [ADR-063 — Phase 9 AI 二期：跨实体知识生成（文档 → FAQ 草稿与 OpenAPI → 入门指南）](ADR-063-ai-phase2-cross-entity-generation.md)：Accepted（2026-12-02 用户拍板四项产品边界并立项 `P9-E05`）；复用 `0062_ai_foundation.sql` 零新迁移、仅依赖纯文本 Chat LLM（零 Embedding/Vision 依赖，Vision 素材 AltText 继续延后）；交付「文档 → FAQ 草稿（单篇与多选 ≤5 篇批量提取，预览勾选编辑与 KDoc `documentLink` 关联源文档）」与「OpenAPI 精确修订 → 入门指南（契约裁剪与 `apiRef` 白名单核验，预览确认在指定 Space 新建文档草稿）」；严守零批注读取、防越权探测（`422 AI_SOURCE_SCOPE_INVALID`）、归档 `409`、防重复提交锁（`409 AI_JOB_ALREADY_APPLIED`）与零正文计量（OpenAPI `0.93.0`）。规划批次 `P9-E05`（`P9-T011`～`P9-T016`），`P9-T011` 为 `Ready` 待授权开工。

- [ADR-064 — 画板内容块（`drawingBlock`）与私有设计器组件集成（Vendored Tarball + 不可变三产物快照）](ADR-064-drawing-board-block.md)：Accepted（2026-12-04 用户拍板三项决策并立项 `P2-E27`）；KDoc V1 新增轻量封闭块 `drawingBlock`（锁定精确 `drawingId` + `version`，无空壳脏块），在 Document / Snippet / FAQ 三类编辑器统一开放；画板源数据与图形产物脱离 KDoc 与素材库，存入项目级 `drawings` / `drawing_revisions` / `drawing_content_references`（迁移 `0002`，RustFS 原子落盘 `schema.json` + 净化 `svg` + 可选导出 `png`）；私有包 `@drawing-board/designer` 以编译后 Vendored Tarball 仅由 `apps/admin-web` 动态懒加载（`kdoc-*` / `site-renderer` 零依赖）；读者端与预览端统一 `<img>` 隔离渲染冻结 SVG；一期不集成 `@drawing-board/ai-plugin`（OpenAPI `0.95.0`）。规划批次 `P2-E27`（`P2-T121`～`P2-T126`），`P2-T121` 为 `Ready` 待授权开工。

- [ADR-065 — 嵌套容器块交互闭环、写时语义约束与全链路导出治理](ADR-065-nested-container-blocks-authoring-and-export.md)：Accepted（2026-12-06 用户确认评估排布、表格单元格支持复杂块嵌套与 `table`/`tabs` 自嵌套禁令并立项 `P2-E28`；2026-12-06 `P2-T127`～`P2-T131` 全部 Done 并已合入 `main@d8c90bfc` / `v1.0.2`）；在零 KDoc Schema 破坏性改动、零 OpenAPI 变更（保持 `0.95.0`）、零数据库迁移变更（保持 `0002`）的前提下，三端写时校验层新增 `nested_table`、`nested_tabs`、`max_nesting_depth <= 3`（普通列表不计入深度，`ValidateIntegrity` 保持历史快照兼容）；`@docfabric/kdoc-editor` 抽离纯逻辑 `nestingPolicy` 与深度感知的容器内 `+`/子块菜单/任意深度安全删块删表及粘贴拖放防线，彻底根治折叠 `details`/非激活 `tab` 下 `TableInsertGuide` 等浮层泄露并收紧嵌套样式作用域；同步对齐 DOCX / Typst PDF / Markdown / EPUB 导出与导入往返的嵌套支持。
- [ADR-066 — 传统富文本模式、跨框架可嵌入编辑器与独立可集成文档对比组件](ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)：Accepted（2026-12-07 经 `/grill-me` 7 项核心架构与产品边界确认，在新分支 `codex/embeddable-editor-and-diff` 启动 `P2-E29` 立项规划）；保持零 OpenAPI 变更（`0.95.0`）、零数据库迁移变更（`0002`）与 Core 写时强制 `assetId` 不变；独立拆包 `@docfabric/kdoc-diff`（零 Tiptap 编辑运行时与 `@docfabric/ui` 强依赖，提供纯核心、React、`mountKdocDiff`、`<kdoc-diff>` Shadow DOM 及 `kdoc`/`tiptap`/`html` 双边输入）；`@docfabric/kdoc-editor` 拆出 `BlockEditorShell` / `ClassicEditorShell` + `ClassicToolbar`（`classic-standard` / `classic-full` 预设与 `variant` 切换）、HTML↔KDoc 双向编解码器与结构化降级告警、统一 `KdocResourceAdapter`（宿主上传 / 外部 URL / Base64 三策略）及 `mountKdocEditor` / `<kdoc-editor>` Shadow DOM 跨框架入口；同步回接 `apps/admin-web` 全站 6 处对比入口与双模式编辑切换。规划批次 `P2-E29`（`P2-T132`～`P2-T137`），`P2-T132` 为 `Ready` 待授权开工。

- [ADR-067 — 列表三级循环与重排、标题多级编号共存、分栏布局块及 WPS 导入链接修复](ADR-067-heading-numbering-list-cycles-and-columns-block.md)：Accepted（2026-12-09 立项 `P2-E31`）；补全 WPS `.docx` 复杂域（`w:fldChar` + `w:instrText`）与简单域（`w:fldSimple`）超链接解析及样式名识别；确立有序/无序列表 3 层循环标记规则并复用 `orderedList.attrs.start` 支持任意项点击重排；向后兼容扩展 `heading.attrs.{numbering,numberingStart}` 实现标题与有序列表共存及多级自动编号与自定义重排；新增横向一维容器块 `columns`/`column`（2～6 栏、百分比列宽、嵌套约束与移动端单列响应），规划批次 `P2-E31`（`P2-T144`～`P2-T149`），`P2-T144` 为 `Ready` 待授权开工。

- [ADR-068 — 站点 SEO 基础设施、实时 301 重定向与 AI-Ready 分发](ADR-068-seo-redirects-and-ai-ready-distribution.md)：Accepted（2026-12-10 用户完成 4 项边界拍板并立项 `P3-E11`）；新增迁移 `0003_site_seo_and_redirects.sql`（`site_distribution_settings` 与 `site_redirects`，140 → 142 表）与 OpenAPI `0.96.0`（+6 管理端操作 + `RuntimeEntrypointResolution` 向后兼容扩展），保持 Publication Schema 零变更；交付站点自动 SEO 元数据（Canonical/OpenGraph/JSON-LD/`sitemap.xml`/`robots.txt`）、站点级实时 301 重定向（含环路检测与导航改 slug 一键补 301 建议）、共享 `@docfabric/kdoc-renderer/markdown` 序列化器及 AI-Ready 端点（`/llms.txt`、`/llms-full.txt` 上限截断、单页 `*.md` 与阅读页「复制为 Markdown」）；严格执行受限站点先实时鉴权再下发重定向/Markdown 与 `robots.txt` 固定禁收防线。规划批次 `P3-E11`（`P3-T044`～`P3-T049`），`P3-T044` 为 `Ready` 待授权开工。

- [ADR-069 — DocFabric 双端 MCP Server（读者侧 `/_mcp` 与管理侧 `/mcp/v1`）](ADR-069-dual-mcp-server.md)：Accepted（2026-12-11 用户完成 4 项边界拍板并立项 `P3-E12`）；采用无状态 Streamable HTTP（`POST` JSON-RPC 返回 `application/json`、`notifications/*` 返回 `202`、`GET`/`DELETE` 返回 `405` + `Allow: POST`，零新增基础设施）；新增前向迁移 `0004_mcp_and_token_scopes.sql`（`site_distribution_settings.mcp_enabled` 默认 `true`、`identity_credentials.access_scope` 默认 `'read_write'` 支持 `'read_only'`，142 表不变）与 OpenAPI `0.97.0`（272 操作不变，向后兼容字段扩展）；`read_only` Bearer 令牌在 `/mcp/v1` 与 `/api/v1/*` 双重阻断写操作；读者侧 `/{mountPrefix}/_mcp` 绑定 Active Publication 与受限站实时鉴权（鉴权先于 `mcpEnabled`，`/_mcp` 纳入重定向保留前缀与公开 `robots.txt` 默认禁收），提供 6 个只读工具与 `resources/*`；管理侧 `/mcp/v1` 强制 Bearer-only（拒收 Cookie 防 CSRF），提供 11 个只读工具与 6 个受控写工具（经 `transfer/markdown` 落 KDoc V1、强 `If-Match`、富块损毁拦截确认、事务审计 `mcp.<tool>`、绝不暴露批准/激活/回滚/删除/ACL/密钥工具），配套管理端分发设置开关与 API 令牌只读级别/接入指引 UI。规划批次 `P3-E12`（`P3-T050`～`P3-T055`），`P3-T050` 为 `Ready` 待授权开工。

- [ADR-070 — DocFabric 单二进制 Go CLI 与 CI/CD 推送集成](ADR-070-go-cli-and-ci-integration.md)：Accepted（2026-12-11 用户完成 6 项范围拍板并立项 `P3-E13`）；采用 `backend/cmd/docfabric` 单静态二进制（仅 Go 标准库、零新增依赖、零服务端契约/迁移变更），交付 `api push`（API 定义身份解析/可选创建、preflight、不可变修订导入与幂等键）、`doc sync`（Markdown/ZIP/目录预览→提交，默认只落 Space 草稿，零提审/批准/发布，增量非镜像）、`site build`（构造候选 Publication Build 并轮询，永不激活）与 `docfabric mcp --endpoint ...`（NDJSON stdio ↔ 无状态 Streamable HTTP 透明桥接，SSE/会话头/错误封套适配）；配置与 Token 仅从 env/文件读取且不落日志，稳定退出码 `0..6`；CI 交付 GitHub Actions 与 Gitea 的 CLI CI/手动发布模板，Token 经 Secrets/env 注入，不把 Git/PR 或发布审批引入领域模型。规划批次 `P3-E13`（`P3-T056`～`P3-T062`），已于 2026-12-11 全部 `Done` / `self_review_passed`（两轮真实隔离全栈验收各 `30` checks、根级门禁 `10/10`）。

- [ADR-071 — Outbound Webhooks 与外部通知闭环](ADR-071-outbound-webhooks-and-notifications.md)：Accepted（2026-12-11 用户完成 4 项范围拍板并立项 `P3-E14`）；在 PostgreSQL `outbox_events` 之上以「同事务分发触发器 + 独立投递循环」交付组织/项目双层 Webhook 订阅：`webhook_subscriptions` 支持渠道（通用 Webhook / 飞书 / 企微 / 钉钉 / Slack / SMTP）与事件过滤（8 类业务事件 `notification.event.v1` + 可选全量 `core.change.v1` 原始事件，`{"business": [...], "raw": bool}`），`webhook_deliveries` 记录至少一次投递与 `30s→24h` 八级指数退避、可重试/不重试分类与死信终态（默认保留 30 天），同事务 `UNIQUE (subscription_id, event_id)` 保证分发幂等；通用 Webhook 以 `X-DocFabric-Signature: sha256=<hex>`（签名内容 `<timestamp>.<body>`）防伪造，IM 渠道按各自群机器人协议与加签（钉钉/飞书 `timestamp+sign`、企微 URL key、Slack mrkdwn），SMTP 走组织级 1:1 配置与 Go 标准库 `net/smtp`（零新增依赖）；secret/密码以 AES-256-GCM 密文存储（独立 AAD `docfabric-notify-v1`）且仅创建/轮换时返回一次明文，目标 URL 在写入与投递双重 SSRF 校验（复用既有 SSRF-safe 客户端语义）；发射点覆盖审核决策触发器、批注提及触发器、站点激活触发器，并新增 Worker 构建失败发射与每日过期扫描（确定性事件 ID 幂等、不重复告警）；通知只投递事件元数据、摘要与深链，绝不外发正文或作为权限旁路。计划批次 `P3-E14`（`P3-T063`～`P3-T069`），`P3-T064` 为 `Ready` 待认领开工。

- [ADR-072 — 管理侧 MCP 建模与素材能力扩展及本地文件传图桥接](ADR-072-mcp-authoring-and-asset-ingestion.md)：Accepted（2026-12-12 用户完成范围、方案 A 通道、`.avif` 转码及树模型指引拍板，立项 `P3-E15`）；复用 OpenAPI `0.98.0` 与迁移 `0001`～`0005`（零 REST/DB 变更）；扩展无状态 MCP 内核 `initialize.instructions` 明确 Space 树 10 层与「文档套文档 vs 目录套文档」规则及 `document` 节点下禁建 `folder` 约束；管理侧 `/mcp/v1` 新增 3 只读（`list_organizations`、`list_assets`、`get_asset`）+ 5 受控写（`create_project`、`create_space`、`create_space_folder`、`import_asset_from_url`、`upload_asset`）并增强文档草稿 `position` 排序与 `assetRefs`/`docfabric://asset/` 图片绑定；`transfer/markdown` 安全提取 `<img ...>` 并兼容空格路径；采用方案 A 在单一 `docfabric` CLI 维持纯标准库静态构建，`docfabric mcp` 桥接器注入并拦截 `upload_local_asset`（零 base64 进 LLM、SHA-256 查重、`.avif` 宿主机转码 PNG 后走 Core REST 上传）并配套 `docfabric asset upload` 子命令；严守只落草稿、`read_only` 阻断、`core_change_audit` 审计及零批准/激活/删除/权限写红线。计划批次 `P3-E15`（`P3-T070`～`P3-T074`），`P3-T071` 为 `Ready` 待调度开工。

- [ADR-073 — 列表分页由全量快照表迁移为无状态签名 Keyset 游标](ADR-073-stateless-keyset-list-pagination.md)：Accepted（2026-12-12 依据全系统整改计划 `B-P0-2` 立项 `P8-T014`，自审收口）；在 OpenAPI `0.99.0` 内修正 5 处列表描述（零 Schema/路径/迁移变更）；废除 17 张 `*_list_snapshots` 类全量快照表（停用并保持空表，物理删除归后续前向迁移），列表 `GET` 全程只发 `SELECT`；`nextCursor` 改为绑定 操作名/principal/scope/权限代数/`limit`/筛选摘要、签发后 15 分钟过期的 `base64url(payload)_base64url(HMAC-SHA256)` 无状态游标，篡改/跨上下文/权限代数变化/过期一律 `400 INVALID_CURSOR`；可见性与 `total` 由同一条 SQL 权限谓词决定（文档读可见性对照 Go `documentRow.role()`、空间角色对照 `core_project_role`/`core_space_role` 的集合式转写，均由 `core:integration` 钉住等价）；每页实时读取已提交数据（不再冻结续页内容）；`Snippet.referenceCount` 与 `listSnippetReferences` 同权限口径。数据库强制只读事务因与 `FOR SHARE` 权限代数同步协议冲突（`25006`）被否决，改由驱动层 tracer 断言零写入。计划批次 `P8-E05`，`P8-T015` 为 Wave 1 余项。

- [ADR-074 — 高频读按页批量组装、对象 I/O 移出数据库事务、GET 以单个强 ETag 重验证](ADR-074-conditional-get-and-out-of-transaction-object-io.md)：Accepted（2026-12-12 依据全系统整改计划 `B-P0-4`～`B-P0-6`、`B-P1-3` 立项 `P8-T015`，自审收口）；OpenAPI 升至 `0.100.0`（292 操作不变，零路径/迁移变更），35 个 JSON 读与 6 个字节读新增 `If-None-Match` → `304`，清单由 `backend/internal/core/testdata/conditional_get.json` 双向钉住；只认单个强 `ETag` 的精确匹配，鉴权与状态检查先于 `304`；内容寻址字节以 `"<sha256>"` 为标签、匹配时不读对象存储并输出 `private, max-age=31536000, immutable`，其余保持 `no-store`；高频读按页批量组装（`getDocument` 固定 5 条语句、`hasUnapprovedChanges` 改读 `0007` 投影、发布历史不再逐构建解压归档）；对象读推迟到事务提交之后，对象写改为「验证事务 → 事务外 I/O → 权威事务」两遍执行并保持「对象先于元数据」；暂存键重命名与 outbox 异步补写被否决。未覆盖：MCP 写工具上传与 Worker 进程内的对象 I/O 仍在事务内。Wave 1 `P8-E05` 至此全部 `Done`。

- [ADR-075 — 管理端 API 契约在线调试执行代理（Try It）与多层结构阅读](ADR-075-admin-api-try-it-proxy.md)：Accepted（2026-12-14 用户确认方案 B 与管理端开放范围，修订 ADR-037；自审）；OpenAPI 升至 `0.103.0`（additive，零数据库迁移），新增 `POST /api-definitions/{apiDefinitionId}/revisions/{revision}/try-it`（`executeApiDefinitionTryIt`）；Phase 1 短事务鉴权与修订检查后立即回滚，事务外复用 `ai/ssrf.go` 拨号级 SSRF 防护与重定向拒绝执行目标 HTTP 请求，过滤逐跳头并限制超时与响应体上限，凭证零落库、零变更事件；读者端保持只读静态展示并同步升级嵌套 Schema 展开与锚点跳转。

- [ADR-076 — docfabric CLI 多平台制品分发与 MCP stdio 接入指引](ADR-076-cli-multi-platform-distribution-and-stdio-guides.md)：Accepted（2026-12-14 用户直报立项 `P3-E16`；自审）；`scripts/cli-dist.sh` 定义唯一平台矩阵（`linux`/`darwin`/`windows` × `amd64`/`arm64`，版本戳 + `SHA256SUMS`），CLI CI 保留工作流产物、Release 以 tag 版本构建并附加到 GitHub Release（重跑 `--clobber` 刷新），server 镜像内置 `/opt/docfabric/cli`；新增 OpenAPI `0.104.0` 只读操作 `listCliDownloads` / `downloadCliBuild`（任意已认证主体，`no-store`，未知文件名掩码 `404`，目录缺失 `available:false`）使部署内可下载；管理端两处 MCP 指引增加 HTTP / stdio 传输选择与 `docfabric mcp` 模板，API 令牌页提供按平台下载与校验。Supersedes ADR-070 否决项「直接下载预编译二进制」（私有仓库与内网部署不可达 GitHub Release 附件）。

- [ADR-077 — Agent Skill 随 docfabric CLI 分发与一条命令安装](ADR-077-agent-skill-bundled-with-cli-and-one-command-install.md)：Accepted（2026-12-14 用户拍板立项 `P3-E17`：Agent Skill 作为产品的一部分发给自部署客户，默认 stdio 桥接，继续不做代码签名，新建分支开工；自审）；Agent Skills 开放标准只标准化格式而不标准化安装路径，plugin + marketplace 无跨厂商标准且私有仓库无源，故否决 plugin 为主路径。skill 源包位于 `backend/cmd/docfabric/skills/docfabric/`，经 `go:embed` 随单静态 CLI 同版本分发，复用既有六平台制品、镜像内置目录与 `listCliDownloads` / `downloadCliBuild` 下载端点（零 OpenAPI / 迁移 / 服务端变更）。新增 `docfabric agent install`：落 skill 到 `~/.agents/skills/docfabric/`（Codex 原生读取）并为根目录已存在的客户端建相对符号链接（失败回退复制）；读写 `~/.config/docfabric/config.json` 仅设 `baseUrl` 与相对 `tokenFile`，令牌存 `0600` 文件；MCP 注册条目为 `docfabric` 可执行文件绝对路径 + `mcp --endpoint <部署地址>/mcp/v1`，**不含令牌**；对已安装的 Claude Code / Codex / Gemini CLI / pi 调用其官方 `mcp remove` + `mcp add`（参数数组直接 exec，不经 shell），其余客户端输出粘贴片段，不解析、不改写第三方配置；安装后 `initialize` + `tools/list` 自检并告警版本不一致；`agent doctor` 复检、`agent uninstall` 按清单清理。速查表工具名集合由测试钉到新增的 `mcp.AdminMCPReadToolNames` ∪ `AdminMCPWriteToolNames` ∪ `upload_local_asset`。Revises ADR-076 决策 5：一条命令安装路径下默认传输改为 stdio，手工配置仍默认 HTTP 直连。2026-12-14 `P3-T078`～`P3-T081` 已 Done / 自审（仅本地分支，未合并 `main`）；同日按用户决定 skill 设为仅由用户显式调用（Claude Code `disable-model-invocation: true`、Codex `agents/openai.yaml` 的 `policy.allow_implicit_invocation: false`），前者为 Agent Skills 规范外字段，官方校验器 `skills-ref` 因此退出码 `1`，属已知偏离。

- [ADR-078 — DocFabric 原生无损导入导出格式（`.dfpkg`）与 Space / Document 级无损迁移](ADR-078-native-lossless-package-format.md)：Accepted（2026-12-18 经 `/grill-me` 三轮共 16 项产品与技术边界确认并立项 `P2-E33`）；确立内容级迁移/归档/模板复用定位，采用标准 ZIP 流式容器 + 统一后缀 `.dfpkg`（MIME `application/vnd.docfabric.package+zip`）与内容寻址 `blobs/<sha256>`，提升为正式平台契约 `packages/package-schema/`；无损保留 Space 元数据（含封面图）、`space_nodes` 树与 Folder 多语言 `labels`、全部（或筛选）locale 的 `DocumentVariant` 与原始 KDoc V1 正文，并自包含随包打包被引用的 `assets`（≤8 MiB、任意合法 MIME）、精确版本 `drawings`（Schema/SVG/PNG）与精确已批准 `snippets`；不打包 Site/FAQ/OpenAPI 本体、历史修订、批注与 RBAC 权限表，导入后统一落 `draft` WorkingCopy；冲突一律「新建副本 + ID 全量重映射 + slug `-2/-3` 避让」，严格守卫 `Editor` 禁批 Snippet（可选显式内联降级）与 `Administrator` 专属新建 Space 权限边界，Space 级导入采用 `ADR-074` 事务外预上传 + 单 PostgreSQL 事务 All-or-Nothing 提交（OpenAPI `0.105.0` / 迁移 `0014_native_package_transfer_jobs.sql`）。规划批次 `P2-E33`（`P2-T152`～`P2-T157`，已全部 `Done`）。

- [ADR-079 — 高频编校与审阅工作流提效：文档模板库、批量操作编排、审阅指派与批准门禁及全局命令面板](ADR-079-editorial-productivity-templates-bulk-review-command.md)：Accepted（2026-12-20 用户确认 `v1.2-C` 为阶段 1 首发批次并立项 `P2-E34`）；新增 Project/Space 级 `document_templates`（内置 4 套种子模板、建文重生成 `blockId`、直接复用 `.dfpkg` 载体不升 `formatVersion`）；新增 `POST /projects/{projectId}/documents/bulk`（单次 ≤50 篇、逐篇独立短事务、6 类动作且禁批量 `approve`/`publish`、严禁静默强制解绑站点）；`document_variants` 增加审阅指派（不新增第 5 类角色）并新增 `project_editorial_settings`（默认 `unresolved_annotation_policy='warn'` 兼容 `ADR-062`，支持 `block` 强拦截返回 `409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL` 及驳回意见模板）；管理台挂载独立 `CommandPalette.tsx`（不破 `ProjectQuickSearch.tsx` 断言，编辑区保留 `Mod-K` 超链接快捷键并用 `Cmd/Ctrl+Shift+K` 唤起）；planned OpenAPI `0.106.0` / 迁移 `0018_editorial_productivity.sql`。规划批次 `P2-E34`（`P2-T158`～`P2-T163`，已全部 `Done`）。

- [ADR-080 — 可观测性与企业生产运维：隔离 `/metrics`、双账本审计查询导出、Outbox DLQ/Webhook 重放与三件套一致性备份恢复](ADR-080-observability-audit-dlq-and-backup-ops.md)：Accepted（2026-12-20 用户拍板全部 7 项立项决策并授权立项 `P8-E11`，分支 `codex/v1.2a-observability-ops`、基线 `main@dadd0100` / `v1.0.12-beta.5`）；三进程（`server`/`worker`/`site-renderer`）通过独立可选 `DOCFABRIC_METRICS_ADDR`（默认关闭、可选 `DOCFABRIC_METRICS_TOKEN` Bearer 鉴权）暴露低基数 Prometheus `/metrics`（Go 侧 `prometheus/client_golang` + 15s DB 快照缓存，`site-renderer` 纯 TS 零第三方运行时依赖守住镜像体积基线），配 `deploy/observability/` Grafana 看板与告警模板；消费 `core_change_audit` + `organization_change_audit` 提供两级 Keyset 查询与同步流式 CSV（防公式注入）/JSON 导出（硬上限 10,000 条、超限 `422`、归档允许导出、成员/OIDC/Token/登录审计留归 `v1.2-B`），并修复 `history_cleanup` 删除已处理 `outbox_events` 撞 `core_change_audit_event_id_fkey` 的 30 天冲突；Webhook `dead` 非测试投递原地重置重放（兼容唯一约束，不破 `ADR-071` 8 类枚举），Outbox DLQ 仅对幂等投影/无副作用事件开放重放、构建/AI/导出终态事件仅允许查看与显式 `discard` 核销（`ops_replay_requests` 幂等 + 强审计）；`docfabric-worker` 内置 `rebuild-search`/`object-backup`/`object-restore`/`backup-verify` 并配纯 Bash `deploy/scripts/docfabric-backup.sh` 完成 PostgreSQL + RustFS 一致性备份、引用完备校验与恢复后 Meilisearch 重建（零新增 Kafka/Redis，用户态 `docfabric` CLI 维持零 DB/S3 直连凭证边界）；OpenAPI `0.107.0`（318 → 330）/ 迁移 `0019_observability_audit_dlq.sql`（135 → 136 表，`z_core_change` 保持 45）。批次 `P8-E11`（`P8-T035`～`P8-T040`）已全部 **Done / `self_review_passed`（自审）**，`P8-T040` 全闭环隔离栈验收（2 轮 exit `0`）、真实灾备恢复演练与 10 项根门禁全部通过（[证据](../issues/evidence/P8-T040.md) · [机读报告](../issues/evidence/P8-T040-report.json)）；下一优先批次 `v1.2-B` 收口交接见 [P8-E11-closeout-next-session.md](../issues/handoffs/P8-E11-closeout-next-session.md)（尚未立项，待用户调度）。

- [ADR-081 — 可复用 KDoc / Transfer Go 子模块与前端编辑器/Diff SDK 解耦及 Go 1.27.5 升级](ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)：Accepted（2026-12-21 用户确认全部评审项并授权立项 `P2-E35`，分支 `codex/kdoc-sdk-extraction`、基线 `main@586f528c` / `v1.0.12`）；全仓升级至 Go `1.27.5`（`go 1.27.0`）并同步 `backend.Dockerfile` multi-arch digest；拆分 `schema.gen.go`（`kdoc` 仅内嵌 KDoc V1 Schema，10 份服务端 Schema 迁回 `backend/`）并切断 `transfer` 对 `coreapi`/`oapi-codegen/nullable` 的反向依赖；设立纯 Go 无 CGO 独立子模块 `pkg/`（public 子模块 `pkg/v0.x.y`），`pkg/kdoc` 沿用 `map[string]any` 载体并交付逐块 `ExtractIndex` 与分层 `ApplyBlockOps`（自由块容器递归 + 结构壳节点保护），`pkg/transfer` 保留 `ExportBundle`/`MermaidResolver`/`epub`/`nativepkg`、统一 `kdoc://doc|asset` Markdown 双向映射（兼容 `docfabric://asset/`）并加固跨平台 Typst（`FontPaths[]`/`PackageCacheDir`/`sandboxEnv`）；5 个 `@docfabric/kdoc-*` 前端包补齐 `"files"`/展平 CSS 与 KaTeX 字体（优先私有 npm + `pnpm pack:editor-sdk`），补齐 `allowLoopbackHttp`/`allowedImageSchemes`、`KdocEditorHandle.replaceDocument`（含 `emitUpdate:false` 与按块保选区）、`ignoredShortcuts`/`onHostShortcut` 及 `@docfabric/kdoc-diff` 块级可视化合并（`mergeKdocDiff`）。规划批次 `P2-E35`（`P2-T164`～`P2-T168`）。

- [ADR-082 — 多类型文档（`kdoc` / `file` / `board`）与独立画板支持](ADR-082-multi-type-documents-and-standalone-board.md)：Accepted（2026-12-23，批次 `P2-E36` / 首票 `P2-T170`）；修订 `ADR-056`（`documents` 扩展不可变 `document_kind` 与 `description`，`file`/`board` 严格叶子节点且与 KDoc 表隔离）、`ADR-064`（同时支持独立 `board` 文档类型并复用三产物快照与 `drawing_content_references`）、`ADR-078`（含非 KDoc 时 `.dfpkg` 升级 `formatVersion: 2`）与 `ADR-057`（Publication V3 可选字段向后兼容冻结）；统一前向迁移 `0020_multi_type_documents.sql`（136 → 142 表、`z_core_change` 保持 45）；文件存储前缀 `files/<projectId>/<documentId>/v<n>` 与 `assets` 物理隔离，支持默认 100 MiB 流式上传、HTTP `Range` 读取与强制安全下载头；并显式记录上游 `@jacktea/pdf-viewer-component@0.1.29` 首帧后无条件调用 `getData()` 等已知限制（不改外部仓源码）。

- [ADR-083 — KDoc Block 级运行时权限控制、通用分段容器（`section`）、跨文档展开（`documentInclude`）与多文档复合组装](ADR-083-kdoc-block-permissions-sections-and-document-composition.md)：Accepted（2026-12-25 用户确认并立项 `P2-E37`，`P2-T178`～`P2-T183`，`P2-T178` 为 `Ready` 待调度，尚未编码）；零数据库迁移、零管理端 OpenAPI 变更。确立彻底领域无关的纯运行时外置 6 能力位权限模型（区分自身结构位与子树继承位）、顶层专用零 `attrs` 分段容器 `section`（不计 3 层结构嵌套额度）、正交于 `ADR-055` 的跨文档展开节点 `documentInclude`（Live/Pinned/防环/TOC 联动）、通用拓扑白名单与可插拔结构约束钩子、Track 1/Track 2 双轨多文档聚合（新增零 DOM `@docfabric/kdoc-tiptap/compose`）、ProseMirror `blockPermissionPlugin` 唯一事务总闸（预留 `remote` 协同 bypass 与 `clearHistory()`）、双层定制插槽以及 TS + Go `pkg/kdoc` 同构确定性防篡改校验器。
