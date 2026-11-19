# ADR-048 — 行内文档引用与冻结绑定

- 状态：Accepted，2026-11-16，P2-T048
- 合同：KDoc / Publication / FAQ payload 保持 V1，OpenAPI 0.60.0 引入语法，0.61.0 接通预览和诊断（171 个既有操作）
- 上游：[ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-003](ADR-003-publication-manifest.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-007](ADR-007-renderer-isolation.md)、[ADR-045](ADR-045-dependency-health.md)

## 表示与定位

Inline node 可以为每个链接直接承载 ID。原子节点会限制选区内的编辑和格式组合，可编辑容器则需要新的 inline 父子语法，并承担普通文本与包裹节点之间的选区、剪贴板和拆合转换。Mark 能直接覆盖现有文本和格式。代价是一个逻辑链接可能出现在多个连续 text run 上，校验和渲染都必须按 occurrence 合并。

采用 text 上的 `documentLink` mark，严格封闭 `attrs: { occurrenceId, documentId, blockId? }`。三者均使用 KDoc ID 词法。`documentId` 是同 Project 目标 Document，`blockId` 可选，指定目标章节的稳定块 ID。显示文字是作者写入的原始 text runs，目标改名不影响它。目标 URL、标题、Locale、Revision、Site 和权限字段均不属于正文 mark。

`occurrenceId` 在单份 KDoc 正文中唯一地指向一个文本块内连续非空的文本区间。格式拆合可以改变 text runs 和 JSON Pointer，必须保留相同的 occurrence 和目标元组。不同 occurrence 可相邻并指向同一目标；无 mark 的文字、hardBreak、mention 或换块会终止区间。单个 text run 禁止同时出现多个 `documentLink`，也禁止与 `link` 共存；可以和其他样式 marks 叠加。codeBlock 继续接受无 mark 的正文。

编辑同一链接的文字或目标时保留 occurrence，整段改目标须同步更新全部 runs。移动完整 occurrence 保留 ID，跨块移动时更新其来源块定位。删除或移除链接后保留正文语义；移除 mark 时原文字和其他格式保留。复制时给每个新 occurrence 分配一个新 ID，同一复制区间的不同格式 runs 使用同一个新 ID。若编辑动作把一处链接拆为两个独立区间，前段保留 ID，新区间获得新 ID。相邻且明确合成一个链接时保留其中一个 ID。撤销/重做恢复事务中的 ID。业务持久定位使用 occurrenceId，来源块 ID 用于跳转，首段 mark 的 RFC 6901 Pointer 仅定位该精确正文中的诊断。

## 冻结绑定

Document、Snippet 和固定 FAQ answer payload 继续使用 `bindings.documents[]`。行内条目含 `blockId`（来源最近文本块）、`occurrenceId`、`documentId` 和 `targetLocale`。块引用的原三字段形状保持有效，其 `blockId` 指向原 `documentRef` 块。两种身份在各正文内分开匹配。

每个 occurrence 恰有一个绑定，校验来源块、目标 Document、Locale 和正文中的目标锚点。Document / FAQ 使用条目的 target Locale，Snippet 使用该固定 Snippet 条目的 Locale。目标 Document 在同一 manifest 中按 `(documentId, targetLocale)` 匹配其固定 route、revision 和 body；目标章节从固定源正文 mark 取得，并在固定目标正文验证。自引用与相互导航允许，匹配不展开正文。权限、Locale hide/fallback、来源及发布失败沿用既有站内闭包规则。

## 演进与启用

此次增加可选语法，不改变任何既有 V1 值的结构或含义。已有 KDoc、不可变 Revision、Publication manifest 与 FAQ payload 直接读取，保留字节与哈希。当前迁移器仍以 V1 为当前版本，合法 V1 无损复制，未知版本、节点、marks 和字段显式拒绝。部署前的严格 KDoc 读端会拒绝新 mark，允许未知 mark 的旧渲染端可能只显示文字。无版本字段的能力协商由服务发布顺序完成。

1. P2-T048 先交付正式 Schema、跨端校验、API 模型和只读兼容。Adapter 与编辑器能载入并保留 mark，通用 Renderer、管理预览和 Reader 保留文字及其他格式。Worker 能核对已具备完整绑定的固定输入。Core 的 Document、FAQ、Snippet 写入口继续拒绝该 mark，现有候选生成明确阻断含新语法的内容。
2. P2-T049 接通写作与复制、FAQ/Snippet 校验、当前内容健康、冻结健康审计、发布预检和候选生成、Worker、管理预览、公开及受限 Reader、搜索投影验收。点击只使用授权目标或同快照冻结路由。共用字节与权限闭包通过真实联合验收后，所有在用消费端先就绪，再统一启用服务端写入和写作入口。混跑期间保持写入禁用，启用后回退版本也须可读。
3. 历史正文和制品继续按原快照读取。跨站引用由 P3-T016 单独处理。


### P2-T049 写入切换

- 混跑期间保持 Core 环境变量 `DOCFABRIC_INLINE_DOCUMENT_LINKS` 和管理端构建变量 `VITE_DOCFABRIC_INLINE_DOCUMENT_LINKS` 为默认关闭。先更新 Core、Worker、管理预览以及公开／受限 Renderer，并确认恢复候选具备 V1 新语法的读取能力。
- 真实联合验收和消费端就绪后，将所有写入 Core 实例的变量设为 `true`，再上线以 `VITE_DOCFABRIC_INLINE_DOCUMENT_LINKS=true` 构建的管理端。部署顺序以所有实例与消费端的就绪状态为依据。
- 需要停写时先关闭管理端入口，再关闭 Core 准入。保留支持本合同的读取、快照和 Worker 版本。已经写有新语法的草稿仍可读取，也可移除链接后保存。已固定的 Publication 继续构建、读取和回滚。
- 剪贴板在同一管理端页面内通过短期随机令牌绑定可信 ProseMirror 内容与 Project。跨 Project、跨页面运行实例以及外部 HTML 走原有富文本降级。目标可读性和同 Project 限制由 Core 写入时重新核对。
- 2026-11-19：全消费端及联合验收就绪后，按用户决策将 `server.LoadConfig` 的 `DOCFABRIC_INLINE_DOCUMENT_LINKS` 与管理端 `VITE_DOCFABRIC_INLINE_DOCUMENT_LINKS` 默认行为切为开启（`true`）；仍保留显式设为 `false` 的停写回退路径。
