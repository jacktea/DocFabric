# ADR-003 — Publication Snapshot / Manifest

- Status: Accepted（发布合同方向已采纳；P0-T007 交付 V1 Schema，构建及激活尚未实现）
- Date: 2026-10-17
- Scope: Site 发布解析、快照、制品及生命周期

## Context

编辑保存、批准内容、API 导入与 Site 草稿变化不应影响线上读者。Site 可聚合多个来源，且 Locale、Snippet、Asset、导航与主题都影响可重复渲染。[最终冻结决定](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)规则 1～8 及[状态矩阵](../design/STATE-ACCEPTANCE-MATRIX.md)要求构建、激活、回滚分离，并保护历史站点。

## Decision

1. Publication 是一个 Site 的完整不可变 release；Manifest 是 Knowledge Core 向 Renderer 提供的发布合同。Site Draft、解析预览、候选构建和 Active Publication 分离。Publication 固定导航、路由、主题、Locale / 产品版本上下文、来源解析结果、精确内容修订、素材版本及有效 AltText。正式字段和兼容策略由 [P0-T007](../issues/phase-0/P0-T007.md)定义，不以本 ADR 代替 Schema。
2. Document / FAQ 只解析精确已批准修订，WorkingCopy 和审核中修订不能进入发布。API 是 Project 级独立来源，选择有效的精确不可变 DefinitionRevision，不套用 Document / FAQ 提审状态机。FAQ 也独立归 Project，其普通分类与 Document 的 Collection 不混同。来源按实体 identity 去重后解析，重叠来源不能重复计算内容数量。
3. 按 [ADR-001](ADR-001-kdoc-stable-contract.md)固定 Snippet 精确已批准修订；素材引用解析成具体 Asset 版本，默认 AltText 或引用覆写的有效值随快照保存。更新 Snippet、替换素材、编辑默认文本或导入新 API 不回写旧 Publication。引用及资源的可用性由构建验证，不能让 Renderer 通过 latest 或业务数据库补全缺口。
4. 选择目标 Locale 的已批准变体；缺失时默认在构建预览中告警并隐藏。可显式启用回退到默认语言，并标注未翻译；快照记录实际语言和回退结果，不能静默伪装翻译。产品版本是来源筛选上下文，与 Revision、API 版本、Publication 分离。默认产品版本仅初始化未来新建 Document / FAQ / Site，不改既有适用版本或 Site 来源规则，见 [ADR-004](ADR-004-working-copy-revision.md)。
5. 构建与激活默认分步：构建生成候选制品，成功后核对预览，再显式激活。只有触发构建前主动勾选、构建成功且无告警时才可自动激活；Locale 回退等实际告警不能被成功状态吞掉。失败、取消、预览过期或新构建完成都不自动改变当前站点。激活必须原子地切换到精确的成功 Publication，防止混合导航、正文、素材或搜索上下文；并发/重试及审计由 Phase 3 验证。
6. 回滚是重新激活保留的历史成功制品，不重新解析或重建，不覆盖历史，也不改 Site Draft。需检查权限、历史制品可用性并呈现访问策略差异；制品缺失不能声称回滚成功。[ADR-007](ADR-007-renderer-isolation.md)规定 Renderer 消费边界，[ADR-005](ADR-005-search-projection.md)规定读者搜索随 Active Publication 切换。
7. Audience 为 `Public / Customer / Partner / Internal / Private` 分类标签，与站点访问鉴权分离。公开匿名站点包含非 Public 分类时，必须显式风险提示并由管理员确认，不能以站点负责人身份代替此确认，也不能把分类当成登录保障。构建、激活、回滚归项目管理员或站点负责人；来源权限与公开风险确认分别检查，见 [ADR-002](ADR-002-modular-monolith.md)。
8. Project / Space 归档冻结相应新建、编辑与新发布构建；归档 Space 默认从后续构建解析排除并在预览提示，不能从已激活快照删除内容。Project 归档不触发新构建。现有线上站点保持原样可访问；停用站点必须显式执行。归档、批准、默认产品版本变更均不能追写不可变 Publication。

## V1 Contract Boundary — P0-T007

[正式 Schema](../../packages/publication-schema/schema.json) 与
[字段/引用/兼容说明](../../packages/publication-schema/README.md)承接上述决定。
Document/Snippet 使用正式 KDoc V1，逐块固定精确依赖与有效 AltText；FAQ/API 是
Project 来源占位封套，API 固定独立 Definition Revision，无 Document 审核状态。
Locale 结果包含 target/actual/fallback，hidden 与归档排除记录是告警，不是可见正文。
Audience 与 site.access 分开；public + 非 Public 结构合法不代表管理员已确认风险。

三种运行记录明确位于 Manifest 之外，后续 Phase 3 实现，不在本项发明数据库字段：

- 构建候选：一次构建的上下文、进度、错误/告警和精确产物引用；失败/取消/成功待
  激活均不改变线上指针。Snapshot 校验通过也不代表构建完成或已获发布资格。
- 当前激活指针：受控且可变的 Site → 精确成功 Publication/制品绑定；激活原子切换
  整套内容、路由、依赖与读者搜索上下文。不能在 Manifest 内写 active=true。
- 历史制品：保留原 Manifest 与匹配摘要的依赖字节，成功制品可被重新激活；回滚不
  重新解析/构建，不改旧快照或 Site Draft。资源字节缺失/摘要不符时不能宣称可回滚。

自动激活选择属于构建前的明确意图；必须成功且无告警，不能由 Manifest 倒推出勾选。
隐藏/回退/归档排除均产生需保留的告警含义。归档、批准与默认产品版本变更不改写
既有快照；权限、风险确认、制品可用性及原子性仍须真实业务验收。Renderer 消费包内
固定资源及安全正文，不能访问 Core 数据库补全引用。

## Consequences

读者看到同一发布上下文，可按历史制品回滚；编校和发布解耦。代价是保存完整依赖快照、版本化素材和历史制品，并处理构建过期、警告、并发激活与投影切换。精确绑定只保证依赖身份，不能代替权限、风险确认与原子性验证。

## Alternatives

- Renderer 实时查询最新 Core：耦合可变编辑状态，无法保证历史发布不变，拒绝。
- 批准即发布、构建成功即默认激活：突破内容编校与站点发布边界，拒绝。
- 回滚时用旧配置重建：依赖可能已经改变，无法保证复用历史成功内容，拒绝。

## Follow-ups

P0-T007 已交付 Schema 与最小合同正反例；P0-T008 后续交付完整 fixture。Phase 3 验证来源去重、精确绑定、Locale、风险确认、授权、归档、原子激活、失败与回滚；Phase 4 验证读者投影切换。当前没有发布业务或制品验证证据。
