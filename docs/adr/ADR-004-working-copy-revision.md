# ADR-004 — Working Copy and Immutable Revision

- Status: Accepted（编校模型已采纳；存储和工作流实现尚未交付）
- Date: 2026-10-17
- Scope: Document / FAQ 编校、精确审核及产品版本初始值

## Context

自动保存需要频繁更新草稿，而审核需要固定可比较的内容。若保存即生成修订或批准直接改变线上站点，会混淆作者、审核者和发布者的责任。[编辑器基准](../design/screens/document-editor-v2.md)、[状态矩阵](../design/STATE-ACCEPTANCE-MATRIX.md)与[最终冻结决定](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)规则 1、8 明确了草稿升级引用及默认产品版本的边界。

## Decision

1. WorkingCopy 可变，保存只更新工作副本，不生成 Revision；失败或离线不显示已保存，并保留本地输入。提审时固定精确的不可变 Revision，审核、差异、批准/退回均绑定该修订，不能随工作副本移动。修订正文不可原地修改，编校决定作为针对精确修订的记录保留。
2. 批准只赋予该修订供未来发布解析的资格，不触发 Site 构建或激活，也不保证所有 Site 永久准入。后续编辑形成/更新工作副本，不能改写已提交、已批准或已被 Publication 引用的内容。审核过期上下文需显式识别，不能批准界面已不再对应的对象；并发协议遵循 [ADR-006](ADR-006-optimistic-editing.md)。
3. Document 的编校展示为草稿 / 审核中 / 已批准 / 已归档，没有跨 Site 的全局“已发布”状态。Document identity、Locale 变体、内容 Revision、产品版本与 Site Publication 分开。一个文档可被多个 Site 的不同 Publication 引用；某个 Site 激活不回写文档为全局 Published。
4. Snippet 引用固定精确已批准修订；消费者显式升级只改自己的 WorkingCopy，重新提审后才取得新的发布解析资格。Document / FAQ 采用上述编校边界；API 定义使用独立的不可变 DefinitionRevision 和验证语义，不强套文档审核流程，见 [ADR-008](ADR-008-openapi-first.md)。
5. 切换 Project 默认产品版本只影响以后新建 Document / FAQ 的适用版本初始值及新建 Site 的初始配置，不改既有对象、历史 Revision、既有 Site 来源规则或 Publication。不为产品版本创建 Branch，也不复制文档 identity。
6. 归档写入限制与审核动作鉴权在服务端实施，遵循 [ADR-002](ADR-002-modular-monolith.md)。归档/编校变化不能改写 [ADR-003](ADR-003-publication-manifest.md)的历史快照或停用线上站点。

## Consequences

频繁保存不会污染修订历史，审核证据可定位，线上发布保持独立。代价是必须分别维护工作副本并发状态、不可变内容和审核结果，查询/UI 也要区分当前草稿、批准基准与某个 Site 的激活内容。结构验证不能证明精确审核与发布隔离，需要实际事务及并发测试。

## Alternatives

- 每次自动保存生成 Revision：使修订噪声与审核目标不稳定，不采用。
- 审核永远指向最新 WorkingCopy：审批过程中内容可能变化，无法证明批准的内容，拒绝。
- 批准即发布或默认版本变更批量迁移既有对象：会改变现有站点/内容，违背冻结规则，拒绝。

## Follow-ups

P0-T009 / 010 / 012 / 013 落实正式接口、并发协议、存储及约束；Phase 1 / 2 实测保存不生成 Revision、精确提审、过期审核、批准不发布和默认版本不迁移；Phase 3 验证快照隔离。本项不交付这些接口或表。
