# ADR-055 — 作者侧文档链接、发布期降级与冻结段落摘录（退役跨站点引用）

- Status: Accepted（2026-11-21 用户确认三项产品决定：文档间链接目标不在本站点时退化为纯文本、文档间块引用采用冻结物化 + 点击/hover 浮层、跨站点文档引用入口下线且不保证兼容；当前数据可清理）
- Date: 2026-11-21
- Scope: KDoc 作者模型、Publication 解析与摘录冻结、跨站点引用机制退役、旧数据清理
- Supersedes: [ADR-049](ADR-049-cross-site-document-links.md)（跨站点文档引用）及其合同/运行时文档
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-003](ADR-003-publication-manifest.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-007](ADR-007-renderer-isolation.md)、[ADR-045](ADR-045-dependency-health.md)、[ADR-048](ADR-048-inline-document-links.md)

## Context

作者在编辑文档时只感知 Document 与它所属的 Space，不感知 Site；Site 是发布期才出现的解析上下文。ADR-049 的 V2 模型却要求正文显式携带 `siteId + documentId`，并规定“同站消费只保留文字”。实际使用中这会产生一个无法从编辑器解释的结果：作者在“跨站点文档链接”选择器里选中当前站点/当前文档，发布后链接变成纯文本，管理预览和线上站点都不可点击；构建只留下 `cross_site_text_only` 告警。相关证据已记录在 2026-11-21 的本地排查中（同一文档 `crossSiteDocumentLink` 的 `siteId` 即当前站点、`documentId` 指向自身，成功构建告警为 `["cross_site_text_only"]`）。

用户确认的目标语义是：

1. 文档内链接永远可跳转；
2. 文档间链接在发布时按“目标是否属于本次站点发布范围”解析：在范围内生成跳转，不在范围内退化为作者文字；
3. 文档间块引用显示被引用块的内容（浮动层），且不要求目标文档属于本站点来源；
4. 架构简洁优先，跨站点引用不保留兼容层，当前数据可以清理。

## Decision

### 1. 作者模型：只存 Document 身份，不存 Site

- KDoc 保持 V1，不新增版本语言。`documentLink` mark 继续使用封闭 attrs `{ occurrenceId, documentId, blockId? }`；`documentRef` 块继续使用 `{ documentId, blockId }`。
- 新语义要求 `documentRef` 必须携带 `blockId`：它表达“引用另一文档的某个块/段落”。没有 `blockId` 的整篇文档卡片退出作者入口；存量数据按清理规则处理。
- 正文不保存 `siteId`、站点标题、slug、域名、URL、Publication 或 Revision。引用不扩大来源范围、不自动增加导航项、不自动发布依赖文档。
- `documentLink` 的显示文字由作者维护；目标改名不改写文字。

### 2. 文档内链接始终按固定正文解析

- 普通 `link` mark 的 `#blockId` 只对照来源文档在本次发布中的精确正文校验；锚点存在时生成页内跳转。
- 锚点缺失时保留作者文字并产生构建告警，不生成悬空锚点，也不阻断构建。
- `documentLink` 指向来源文档自身时按同文档目标解析，行为与跨文档链接相同（见下）。

### 3. 文档间链接：按本 Publication 的可见集合解析，缺失即退化文字

对每一处 `documentLink` occurrence：

| 本次发布中的目标状态 | 渲染 | 构建 |
|---|---|---|
| 目标文档在可见集合，目标 Locale 已批准，目标块存在 | 生成本站 route + 可选锚点 | 绑定该精确目标；可点击 |
| 目标不在来源、被产品版本排除、Locale 隐藏/无已批准修订、归档、块不存在、调用者不可读 | 保留作者文字，不生成链接 | 构建继续；记录文字降级告警与可见性掩码诊断 |

- 构建**不再**因悬空文档链接阻断。发布者看到的告警/诊断必须能定位来源文档与 occurrence，但不可向读者泄露目标标题、存在性或隐藏计数。
- 同一文档被多个 Site 发布时，各 Site 按各自 Publication 的可见集合独立判定；旧 Publication 逐字节不变。
- 链接本身不授予访问权；受限 Site 的运行时鉴权不因链接存在而改变。

### 4. 文档间块引用：发布时冻结目标块内容，运行时只读制品

`documentRef + blockId` 是**内容包含**，不是导航：

- 构建时读取目标文档在目标 Locale 的**精确已批准 Revision**，取出 `blockId` 对应的块子树并冻结进本 Publication 的 `excerpts[]`；目标文档是否属于本站点来源、是否进入导航、是否满足本站产品版本筛选，都不影响“是否冻结内容”（受限/自定义权限 Space 的边界见 §6）。
- 线上渲染为引用标记 + 浮动层：鼠标悬停、键盘聚焦/打开、触屏点按都会显示冻结内容；关闭/Escape 恢复焦点。悬停只是指针设备的增强，不是唯一入口。
- 目标文档同时属于本站点可见集合时，引用标记额外获得“打开原文”链接（指向本站固定 route + 锚点）；不属于时只显示内容，不显示链接，也不暗示目标站点存在。
- 内容不满足第一版冻结范围（见 §5）时，冻结为 `available:false` 占位并产生告警，构建继续；不得静默丢失引用或回退成标题泄露。
- 目标后续编辑、批准、归档、撤权或站点重新发布都不追写已激活 Publication；回滚继续复用历史成功制品。

### 5. 摘录冻结范围（第一版）

- 只允许**文本承载块**及其子树：paragraph、heading、blockquote、codeBlock、divider、bulletList、orderedList、taskList、table、callout、steps、tabs、details。
- 子树中不得包含 `image`、`attachment`、`snippetRef`、`documentRef`、`apiRef`、`embed`；不得递归摘录。出现任一绑定型块时该 excerpt 记为不可用并告警 `excerpt_binding_unsupported`。
- 摘录内容中的 `link` 与 `documentLink` mark 降级为纯文字；其他格式 mark 保留。块 ID 不进入来源页面 DOM 的唯一 ID 空间。
- 目标块必须属于目标文档已批准正文；块不存在、目标无已批准目标语言、目标 Space/Document 归档或构建者不可读时，`available:false` 并告警。
- 第一版不做目标语言回退：目标 Locale 缺失已批准修订即不可用。后续扩展需单独决策。

### 6. 权限、Audience 与风险

- 构建时按**发起构建的会话权限**读取目标块；不可读即不可用，不泄露目标是否存在。
- **受限边界**：目标 Space 的 `permission_mode` 不是 `inherit`（或目标 Document 为 `custom` 权限）时，摘录只在目标 Space 已被该 Site 明确列入来源时可用；否则 `available:false` + 告警 `excerpt_scope_restricted`。不允许通过摘录绕过站点来源选择或 Space/Document 权限隔离。
- 公开 Site 的摘录目标若 Audience 非 `Public`，必须进入既有 Audience 风险确认的覆盖集合；构建产生 `excerpt_audience_risk` 告警，自动激活因告警不成立，必须显式确认后激活。
- 摘录来自站点来源之外（且目标为普通 `inherit` Space）时产生 `excerpt_outside_sources` 告警，并在发布诊断中列出（仅发布者可见）。这是显式内容包含，不是来源扩展；不改变站点来源配置，也不自动把目标文档加入导航。
- 归档 Space 的目标不参与新构建的摘录冻结；既有 Publication 不变。

### 7. Publication 合同 V2

- Publication Manifest 升为 `schema: "publication", version: 2`：完整保留 V1 字段，新增顶层 `excerpts[]`。V1 继续被 Reader 读取；新生成的 Publication 一律写 V2（`excerpts` 可为空）。
- `excerpts[]` 条目：`sourceBlockId`（来源 `documentRef` 块 ID）、`available`；可用时附 `target { documentId, revision, locale, title, blockId, content }`，`content` 是该块的 KDoc 块子树（沿用 KDoc V1 块定义，不新增语言版本）。不可用条目不携带目标身份、标题或计数。
- `bindings.documents[]` 只为**已解析目标**生成：目标在可见集合且锚点有效。悬空 `documentLink` 没有 binding，Reader 渲染文字；每个 `documentRef` 必须恰有一个 `excerpts[]` 条目（可用或不可用），但 binding 可选。
- 公共读者制品直接使用 `publications.manifest`；跨站点的 Reader V2 封套、candidate V2、handoff V1 与 `publication_cross_site_candidates` 全部退役。V1 Publication 继续可读。
- FAQ/Snippet 第一版不产生摘录；FAQ payload V1 保持。后续扩展单独立项。

### 8. 跨站点引用机制整体退役

删除而不是保留兼容：

- KDoc V2（`crossSiteDocumentRef` / `crossSiteDocumentLink`）、Publication Reader V2、FAQ payload V2、candidate V2、handoff V1；
- 显式跨站点作者入口、`listCrossSiteDocumentTargets`、跨站点写入开关与配置；
- Renderer 的 `/_docfabric/follow`、`/_docfabric/arrive`、handoff 表与运行时校验；
- `cross_site_handoffs`、`cross_site_target_snapshots`、`publication_cross_site_candidates` 三张表（迁移 `0056` 删除）；
- ADR-049、跨站点合同/运行时/验收文档改为历史归档，不再作为实现依据。

同源 `_gateway`、受限站点登录、SiteRuntime/入口解析等**非跨站点**能力保留。

### 9. 编辑器与预览行为

- 移除“插入跨站点文档链接/引用”入口；文档引用选择器提供**块级**选择（文本承载块），不再只列标题。
- 编辑态预览使用目标文档当前草稿/已批准正文解析摘录内容（作者有权读取，刷新沿用既有 15 秒节奏）；发布预览与线上只使用 Publication V2 的冻结内容。
- 编辑器预览中点击同文档锚点滚动/高亮目标；点击文档链接打开目标文档；摘录标记支持 hover/聚焦/点按浮层。
- 发布后缺失目标链接显示为作者文字，不显示“不可用”图标；摘录不可用显示中性占位，不泄露目标身份。

### 10. 搜索与分析

- 摘录内容不单独进入读者搜索索引，避免同一内容重复命中；摘录来源文档仍是唯一搜索主体。
- 阅读/反馈统计归属来源页面，不为浮层单独计数。

## Consequences

- 作者只面对 Document/Space；站点解析完全在发布期发生，编辑器不需要站点选择，也不再出现“选了同站却变成文字”的不可解释结果。
- 构建不再因普通跨 Space 链接而阻断；发布者需要阅读告警/诊断，含告警时自动激活不成立。
- 摘录让站点可以显式包含来源之外的内容；这扩大了内容边界，必须用构建告警与 Audience 风险确认约束，不能当作来源扩展。
- 删除跨站点链路后，KDoc、Publication、Renderer 与 Admin 的合同面显著缩小；代价是一次性清理旧 V2 数据与历史候选制品。
- 冻结摘录增加 Publication 体积与构建读取量；第一版限制为无绑定文本块，避免递归闭包、素材版本和权限组合爆炸。

## Alternatives Considered（否决记录）

1. **保留 ADR-049 跨站点模型，要求作者选择目标站点**：与作者只感知 Space 的心智冲突；同站目标必然退化为文字，正是本次问题的来源。否决。
2. **运行时从目标站点/数据库补全链接或摘录内容**：违反 ADR-003/ADR-007 的不可变制品与 Renderer 隔离；跨站点无法保证原子激活，且会把受限内容与凭证带入来源站。否决。
3. **作者插入块时把目标内容复制进当前正文**：丢失来源身份、更新与撤权语义，产生重复内容与搜索重复；不是“引用”。否决。
4. **保留“目标缺失即阻断构建”**：普通跨 Space 写作会被发布期来源配置反复阻断；用户明确要求退化为文字。否决。
5. **为摘录新增 KDoc V3 节点**：现有 `documentRef + blockId` 已精确表达身份；只需改发布期投影与呈现，KDoc V1 无需再版本化。否决。
6. **保留 V2 读取兼容层**：跨站点语法已无作者入口，保留只会让两套模型长期共存；用户明确不为此付出设计成本。否决。

## Migration & Cleanup

跨站点语法与 reader/candidate/handoff 数据不再兼容，部署新代码前必须完成一次性清理：

1. 备份数据库并停止写入；
2. 重写 6 张内容表（`document_working_copies`、`document_revisions`、`faq_working_copies`、`faq_revisions`、`snippet_working_copies`、`snippet_revisions`）：删除 `crossSiteDocumentLink` mark（保留文字与其余格式），把 `crossSiteDocumentRef` 块替换为 `label` 文字段落，`version:2` 归一为 `version:1`；Revision 不可变触发器需由表 owner 在维护事务内临时关闭；
3. 迁移 `0056` 删除 `cross_site_handoffs`、`cross_site_target_snapshots`、`publication_cross_site_candidates`；
4. 部署新代码后重新生成/构建/激活站点；历史跨站点构建不再作为回滚目标，当前 V1 Publication 可继续由新 Reader 读取。

可执行 SQL、校验查询与回滚边界见 [实施计划 §数据清理](../plans/document-links-excerpts-plan.md#4-数据清理与部署顺序)。

## Follow-ups

- [P3-T032](../issues/phase-3/P3-T032.md)：合同收口、Publication V2、跨站点退役与迁移 `0056`
- [P3-T033](../issues/phase-3/P3-T033.md)：Core/Worker 链接降级、摘录冻结、诊断与风险
- [P3-T034](../issues/phase-3/P3-T034.md)：Admin 块级引用、移除跨站入口、编辑预览
- [P3-T035](../issues/phase-3/P3-T035.md)：Renderer Publication V2 摘录浮层与跨站运行时代码删除
- [P3-T036](../issues/phase-3/P3-T036.md)：真实栈联合验收与数据清理演练
