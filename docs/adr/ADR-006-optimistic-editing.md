# ADR-006 — Optimistic Editing

- Status: Accepted（T010 已交付离线协议；运行时并发与恢复 UI 尚未实现）
- Date: 2026-10-17
- Scope: WorkingCopy 乐观并发、本地恢复与冲突安全

## Context

多窗口或多用户可能编辑同一文档，本地缓存也可能落后于服务器。V1 不做实时协同，但不能采用后写覆盖或在恢复时丢弃输入。[最终决定](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)冻结保存冲突采用选定 Stitch 视觉并继承本地修正版安全语义；[原型核对索引](../design/REVIEW-INDEX.md)和[本地冲突语义稿](../design/prototypes/2026-10-17/local-editor-conflict-reviewed.html)不是业务验证证据。

## Decision

1. WorkingCopy 使用服务端强制的 Optimistic Locking。保存携带读取时的并发基准；只有基准仍有效时原子写入，否则返回可识别冲突，不允许静默后写覆盖。并发令牌、错误码和 HTTP 表达由 P0-T009 / 010 的正式 OpenAPI / 并发协议定义，本次不私设字段或接口。
2. 冲突恢复比较**同文档、同批准基准**的本地缓存与服务器最新 WorkingCopy，并识别当前 Locale / 变体上下文。批准基准用于识别可比较上下文，不可代替 WorkingCopy 的并发版本：批准基准未变时服务器草稿仍可能已有新写入。基准不匹配时不能伪造同源比较或自动合并覆盖。
3. 冲突后保留本地未保存内容，提供比较、复制、继续保留本地内容的路径；失败、离线、取消都不能丢输入或显示保存成功。重新加载服务器内容前明确说明本地修改将丢失，并二次确认；取消丢弃仍保留本地输入。离开未保存页面要有提示。具体键盘焦点、对话框与响应式状态按[状态矩阵](../design/STATE-ACCEPTANCE-MATRIX.md)实测。
4. 不为冲突创建 Branch，不复制 Document identity，不引入 CRDT / OT 或后台自动合并。复制本地内容是保全输入的能力，不是新增领域分支。用户整理后再次保存仍要遵循最新并发基准，不能用“保留本地”绕过并发或授权。
5. WorkingCopy 保存不生成 Revision；提交审核固定精确 Revision，见 [ADR-004](ADR-004-working-copy-revision.md)。权限撤销与 Project / Space 归档是独立的写入拒绝条件，不能靠通过并发检查绕过，见 [ADR-002](ADR-002-modular-monolith.md)。本地缓存不是批准内容、服务器保存成功或 Publication 的证明。

## Consequences

V1 可用有限复杂度防止覆盖，同时保留用户输入。代价是客户端需维护保存基准、恢复上下文和未保存状态，并处理冲突后的再次保存。乐观锁不能消除冲突，也不承诺任意缓存期限或跨设备恢复；这些能力不能从静态原型推导为已实现。

## Alternatives

- Last-write-wins：简单但会静默覆盖他人输入，拒绝。
- 自动创建 Branch：引入冻结设计之外的产品对象和合并流程，拒绝。
- 悲观长锁或 CRDT / OT：前者有断线锁管理负担，后者属于 Phase 9 协同范围，V1 不采用。

## Follow-ups

P0-T010 已在 [正式协议](../../api/PROTOCOL.md)与 [OpenAPI](../../api/openapi.yaml)
承接唯一并发映射：PUT draft 的 If-Match 替代原 expectedWorkingCopyVersion 正文字段；
ETag 是带引号的 workingCopyVersion，批准基准独立用于比较。POST Revision 的
expectedWorkingCopyVersion 指向同一未加引号的 draft token，不把该 ETag 当成另一个
HTTP 资源的 If-Match。假 If-Match 按 HTTP 标准为 412；业务批准/精确保存版本冲突为
409 DOCUMENT_CONFLICT。授权后才返回最新 WorkingCopy/精确批准快照，跨基准不可比较。
该细化不改变上述冻结语义，不是事务/权限/UI 已完成的证明。

P0-T009 / 010 已定义离线并发协议；Phase 1 验证原子更新和过期拒绝；Phase 2 实测同文档/同批准基准比较、保留/复制、二次确认、再次冲突、离线与无权路径。没有运行时并发或浏览器恢复通过声明。
