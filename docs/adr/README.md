# Architecture Decision Records

本目录记录 DocFabric 的关键架构决策。

## ADR Status

当前阶段只建立索引；正式 ADR 在 Phase 0 的 P0-T003 中补齐。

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
- Renderer 只读取 Publication Manifest，不读取 Knowledge Core 数据库。
- Search Index 是可重建 Projection，只面向 Active Publication。
- MVP 编辑并发使用 Optimistic Locking。
- API Contract 采用 OpenAPI First。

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
