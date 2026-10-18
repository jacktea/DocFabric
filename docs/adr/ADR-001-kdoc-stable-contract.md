# ADR-001 — KDoc as Stable Document Contract

- Status: Accepted（技术决策已采纳；KDoc V1 Schema 与 TS/Go 共享 validator 已由 P0-T004 / P0-T005 交付，Adapter 与运行验证尚未交付）
- Date: 2026-10-17
- Scope: KDoc 正文、引用与发布依赖边界

## Context

正文需要跨编辑器、后台、站点与导入导出长期保存。Tiptap / ProseMirror 的编辑器 JSON 会随插件演进，不能充当永久领域协议。[总体计划](../../PLAN.md)明确区分 KDoc、REST OpenAPI 和 Publication 三类平台合同。[最终冻结决定](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)规则 1、2、5 要求精确 Snippet 修订、素材版本与 AltText、显式 Locale 解析，不能让渲染时的浮动依赖改写历史站点。

## Decision

1. KDoc 是平台自有、与 React / Tiptap / Go / Astro 无关的结构化正文合同，以 JSON Schema 和显式版本演进。V1 根标识为 `schema=kdoc`、`version=1`、`type=document`；块级节点具有稳定 ID，编辑、转换及往返不得无故重建 ID。节点与 Marks 的完整清单由 [P0-T004](../plans/PHASE-0.md#p0-t004-定义-kdoc-v1-json-schema)落实，本 ADR 不另造一套 Schema。
2. KDoc 只描述正文，不承载 title、slug、owner、Audience、适用产品版本等业务元数据。Tiptap JSON 仅通过 Adapter 与 KDoc 转换；不能把编辑器专用节点直接写进领域存储。版本升级要有显式迁移与兼容验证，未知结构不能静默丢弃。禁止任意 HTML；Embed 受白名单约束，不能借扩展节点注入任意脚本。
3. `documentRef`、`snippetRef`、`apiRef` 使用实体 ID 引用。`snippetRef` 必须固定精确的已批准 Snippet 修订，不能存成浮动 latest。Snippet 新修订不追写消费者；显式升级只改消费者 WorkingCopy，并按 [ADR-004](ADR-004-working-copy-revision.md)重新提审。
4. `image` 以 `assetId` 引用素材，不持久化存储 URL。素材替换产生新 Asset 版本；引用处 AltText 可覆写素材默认值。发布解析将引用固定为具体 Asset 版本，并快照有效 AltText（引用覆写优先，否则采用解析时的素材默认值），不在站点运行时读取可变默认值。KDoc 的引用表达与 Manifest 的版本绑定分别由 P0-T004 / P0-T007 正式定义；此处不新增私有字段。历史 Publication 保留原版本及有效文本，见 [ADR-003](ADR-003-publication-manifest.md)。
5. Locale 是同一 Document identity 的变体，不能通过复制 identity 代替；发布选择目标语言的精确已批准修订。默认缺失告警并隐藏，只有显式启用回退才展示默认语言并标记未翻译；解析结果固定进 Publication。
6. Document 只属于一个 Space；FAQ 与 API 是 Project 级独立来源，不伪装成 Space 文档。复用正文格式不改变来源所有权，也不把 API 定义塞成普通文章。API 的独立 DefinitionRevision 与文档 Revision 分开；跨来源解析由 Publication 合同承接。

## Consequences

正文寿命与编辑器发布周期解耦，块链接与精确依赖可稳定重放。代价是 Adapter、Schema 兼容、迁移和依赖解析都需显式维护；仅验证 JSON 结构不能证明引用已批准、同作用域、可访问或 Locale 可用，这些检查属于领域及发布边界。正文不存 URL，需要素材解析和受控交付。

## Alternatives

- 直接存 Tiptap JSON：初期省去转换，但把领域格式绑定编辑器和插件，拒绝。
- 任意 HTML / Markdown 作为唯一真源：难以保持块 identity、结构化引用和安全边界，不作为长期主合同；Markdown 可作为适配格式。
- Snippet 使用 latest、素材运行时取最新：会让已批准内容或历史站点随依赖变化，拒绝。

## Follow-ups

[P0-T004](../issues/phase-0/P0-T004.md)交付正式 Schema；P0-T005 已交付 fixture、TS/Go validator 与跨端一致矩阵，P0-T006 已落实 [current-version 迁移边界](../../packages/kdoc-schema/MIGRATION.md)及双端共享用例（V1 无损复制、不支持版本明确失败，无实际历史版本转换）；[P0-T007](../issues/phase-0/P0-T007.md)固化发布依赖。后续 Adapter 往返需验证稳定 ID、引用、AltText 与不支持节点的失败路径。ADR Decision 与冻结语义不变。

2026-10-17 P0-T004 落实：[KDoc V1 Schema](../../packages/kdoc-schema/schema.json)与[引用说明](../../packages/kdoc-schema/README.md)规定 snippetId + 精确整数 revision、image.assetId 及可省略 altText（空字符串为显式覆写）、ID 词法和 Embed provider/resourceId 白名单。KDoc 不携带 Asset 版本；构建解析绑定具体版本并快照有效文本，Manifest 字段仍待 P0-T007。结构通过不证明审批、授权或跨保存 ID 稳定性；ADR Decision 不变。
