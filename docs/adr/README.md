# Architecture Decision Records

本目录记录 DocFabric 的关键架构决策。

## ADR Status

当前阶段只建立索引；正式 ADR 在 Phase 0 的 P0-T003 中补齐。

2026-10-17 校准：52 个页面/状态模板与 10 项业务规则已人工确认，设计前置条件已满足。下述 `Planned` 表示 ADR 文件尚待编写，不表示已冻结方向仍待审批。业务规则以 [最终设计决策](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)为准，具体承接见 [P0-T003](../plans/PHASE-0.md#p0-t003-建立-adr)。

| ADR | Topic | Status |
|---|---|---|
| ADR-001 | KDoc as Stable Document Contract | Planned |
| ADR-002 | Modular Monolith | Planned |
| ADR-003 | Publication Snapshot / Manifest | Planned |
| ADR-004 | Working Copy and Immutable Revision | Planned |
| ADR-005 | Search as Rebuildable Projection | Planned |
| ADR-006 | Optimistic Editing | Planned |
| ADR-007 | Renderer Isolation | Planned |
| ADR-008 | OpenAPI First | Planned |

## Frozen Direction Before Formal ADR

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
