# 文档链接与站点发布解析 Spec

- 日期：2026-11-16
- 状态：**部分被 [ADR-055](../adr/ADR-055-author-centric-document-links-and-excerpts.md) 取代（2026-11-21）**。P2-E14（P2-T047～T049）与 P3-E04（P3-T015～T019）的历史交付仍有效（站内编辑闭环见 [P2-T047](../issues/evidence/P2-T047.md)，联合验收见 [P3-T015](../issues/evidence/P3-T015.md) 与 [P3-T019](../issues/evidence/P3-T019.md)）；但 §4 的“目标缺失阻断构建”改为“退化为作者文字 + 告警”，§6/§7 的跨站点行内/块引用与跨站设计已退役。新模型、Publication V2 与摘录规则以 ADR-055 为准；L01–L12 保留为回归基线并按 ADR-055 调整预期。
- 基线：`codex/phase-7-internal-knowledge-access@828418c5d42a426817f045479a7292ea1537e470`；规划开始时工作树干净。执行前须重新检查。
- 目标：作者能建立同一 Project 内跨 Space 的文档／章节引用，读者能在发布页面直接跳转；错误在发布前可解释、可定位。
- 范围：先交付现有块引用闭环，再按正式合同扩展行内引用。跨 Site 单独做设计，跨 Project 不在实现范围。

## 1. 依据与现有能力

遵循 [最终冻结决定](decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、[选定原型及纠正](REVIEW-INDEX.md)、[状态矩阵](STATE-ACCEPTANCE-MATRIX.md)、[文档编辑器](screens/document-editor-v2.md)，不重做已批准的主布局。

合同依据：[ADR-001](../adr/ADR-001-kdoc-stable-contract.md)、[ADR-003](../adr/ADR-003-publication-manifest.md)、[ADR-004](../adr/ADR-004-working-copy-revision.md)、[ADR-007](../adr/ADR-007-renderer-isolation.md)、[ADR-045](../adr/ADR-045-dependency-health.md)、[KDoc](../../packages/kdoc-schema/README.md)、[Publication](../../packages/publication-schema/README.md)、[OpenAPI](../../api/openapi.yaml)。阶段依据为 [总体计划 Phase 2/3](../../PLAN.md) 及对应阶段 Issue README；当前无独立 PHASE-2/3.md 文件。

2026-11-16 静态核查结果（不是本轮运行验收）：

| 能力 | 现有代码／合同 | 本批工作 |
|---|---|---|
| 块引用 | KDoc `documentRef.attrs.documentId`、可选 `blockId`；`packages/kdoc-editor/src/react/KdocEditor.tsx` 的 `insertDocumentRef` | 完善选择、修改及打开目标的用户闭环 |
| 卡片展示 | `packages/kdoc-editor/src/core/kdocRefNodeViews.ts` 显示标题并阻止默认点击 | 明确打开动作、保存保护、不可用状态 |
| 发布闭包 | `backend/internal/core/publications.go` 检查同目标 Locale 的目标文档及锚点 | 结构化、安全、可定位诊断，保持最终构建校验 |
| 读者跳转 | `apps/site-renderer/src/lib/loader.ts` / `KDocRenderer.astro` 从固定 manifest 解析 route + anchor | 真实页面、深链、刷新、回滚验收 |
| 管理预览 | `apps/admin-web/src/components/sites/PreviewReader.tsx` 拦截路由且使用 `preview-block-` DOM ID 前缀 | 检查切页后锚点转换、滚动与焦点，不预判已存在缺陷 |
| 行内引用 | 当前 link mark 为 http(s)/mailto/#blockId，documentRef 是块 | 正式合同扩展先行，不向现有封闭 Schema 偷加属性 |

## 2. 身份、范围与链接语义

1. 文档正文保存 Document identity，可选保存目标稳定 block ID；不保存管理端 URL、站点 slug 或域名。Document 仍只属于一个 Space，Collection 不形成 ACL 或发布导航。
2. 同 Project 内允许跨 Space 选择有权读取的文档。选择器不以“是否已发布”过滤，草稿可建立文档级引用；建立引用不批准、不发布、不扩大来源范围。
3. 初版章节选择器仅读取精确已批准 Revision 中的标题块；2026-11-19 按用户决定升级为方案 B：
   - **当前正在编辑的文档**直接读取编辑器实时正文标题（无需先保存或审批），并在弹层首屏置顶「本页章节」；
   - **同 Project 其他文档**同时支持读取当前 Locale 的已批准 Revision 与最新草稿（`WorkingCopy`）标题并明确标注来源（未批准目标亦可先建立草稿章节引用，仅在站点发布冻结时严格要求已批准修订与有效锚点）。不自动跨语言回退；现存引用可指向其他合法稳定块，编辑／往返不得丢弃。
4. 保存的引用不固定目标 Revision；发布时通过当前 Publication 的 documentId + targetLocale 绑定精确目标 Revision。目标章节最终须存在于该固定正文中。
5. 同一文档可以被不同 Site 发布；站内引用分别解析为各自 Publication 的路由。不会自动选择另一个 Site 作为兜底。
6. 同文档章节引用可使用 `#blockId`（普通「插入链接」弹窗同时提供可点击的「本页章节」列表，作者无需知晓或手输内部 `blockId`）；跨文档和自引用 `documentRef` 按目标身份解析（草稿期自引用卡片与健康检查对照当前上下文正文，点击直接页内定位高亮）。A→B→A 是导航链接，不递归嵌入正文，不能套用 Snippet 展开循环的拒绝规则。
7. 改标题不改变引用身份；删除／重新创建章节不做按标题猜测修复。新构建重新检查，旧 Publication 不受草稿编辑、批准或归档影响。

现有合法块引用示例：

```json
{"type":"documentRef","id":"ref-network","attrs":{"documentId":"doc-network","blockId":"network-settings"}}
```

## 3. 编辑器交互与权限

- 沿用现有块插入和上下文工具入口；文档选择弹层支持关键词、Space 筛选、分页和键盘选择。使用正式按权查询；不得全量拉取受限列表后在浏览器过滤。
- 结果显示授权可见的标题、所属 Space、Locale 和编校状态；标题相同的文档必须可区分。输入切换、翻页、切 Locale、撤权时丢弃过期结果。
- 选中整篇文档或章节后插入现有 documentRef；取消不修改正文，关闭恢复焦点，插入／更换／移除支持撤销重做。更换目标保持引用块自身 ID；只移除引用，不删除目标。
- 引用卡片提供“打开目标”“更换目标”“移除引用”。首版打开目标沿用管理端路由，保留目标 Locale／block 定位；目标不可用时不显示私有标题或泄露原因。
- 离开当前编辑器使用现有未保存保护：保存失败、离线、冲突不得静默丢弃；只读、审核历史、归档内容禁用写操作，但不凭 UI 代替服务端授权。
- 标题是显示期解析结果，不追写草稿。撤权后清除缓存显示；缺失、跨项目和不可读目标使用同一不可用口径。
- API 缺少分页筛选或精确章节读取能力时，先扩展正式 OpenAPI、fixture、生成物及服务端；不得新增前端私有数据协议。

## 4. 发布解析与诊断

流程：按来源／产品版本／Locale 解析可发布内容 → 固定精确修订与路由 → 校验全部引用闭包 → 生成候选制品 → 验证预览 → 显式激活（既有无告警自动激活规则不变）。

| 情况 | 行为 |
|---|---|
| 同 Space 或跨 Space，目标在本次可见集合 | 生成本站 target.route + 可选 #blockId |
| 目标未纳入来源／被版本规则排除 | 阻止带悬空引用的构建；有权时说明原因及修复入口 |
| 目标缺少已批准目标语言且 hide | 目标仍隐藏；可见来源文档的悬空引用阻断构建，不偷偷回退 |
| 显式 fallback 且默认语言可用 | 绑定本次快照的回退结果；保留未翻译告警并核对锚点 |
| 目标块不存在 | 阻断并定位来源引用；不静默退化为整篇链接 |
| 目标缺失／跨 Project／当前调用者不可读 | 统一不可用诊断，不返回标题、摘要、Space、隐藏计数或细分存在性 |
| 目标只在别的 Site | 不自动跨站查找；由作者修改链接或发布者调整本站来源 |

预检与正式构建共用语义，预检不是最终授权。正文、权限、来源配置变化后遵循已有预览过期机制；正式构建重验并绑定其实际候选，不复用过期成功结果。失败不修改 Active Publication。

诊断应提供可见来源文档与引用位置、可展示原因、定位操作；需支持多处引用并有明确分页／截断提示，不无限暴露内部列表。字段名称、错误码和端点属于 P3-T015 的正式 OpenAPI 交付，本 spec 不声称它们已存在。来源自身不可读时也须掩码。复用依赖健康逻辑时必须区分“当前内容健康”和“本次 Site 发布闭包”，前者不能证明目标已包含于后者。

引用不自动增加导航项，不自动发布依赖文档，不绕过 Audience 风险确认或 Site 访问权限。

## 5. 读者与预览跳转

- 读者页面只使用 manifest 内目标 route、title、固定正文；不查询业务数据库／latest。不输出管理台地址。
- 普通链接保留浏览器原生打开新标签、复制地址等行为；同文档锚点、跨页锚点、直接访问与刷新都可定位。锚点若位于折叠容器／Tab，需展开目标容器使其可见。
- 预览通过现有受控导航切换目标；在目标 DOM 就绪后把逻辑 blockId 转换成预览 DOM ID，再滚动并合理设置焦点，支持返回。预览不逃逸到公开站点，也不成为匿名可访问链接。
- restricted Site 跳转继续受服务端鉴权；未登录／过期／403 不泄露正文。链接本身不传递访问权。
- Publication 内引用绑定保持固定；浏览器两次请求间如发生激活，遵循既有 Active Publication 路由语义。不得宣称旧页面的链接能自动锁住下一次请求的旧快照；需验收切换后的安全 404／刷新行为。跨激活永久深链和重定向策略不在本批新增范围。

## 6. 行内文档引用：契约先行

期望交互：选中文字 → 插入内部文档链接 → 选择目标 → 保存、编辑、移除链接；显示文字由作者维护，不随目标标题静默改写。移除链接保留文字，链接不可嵌套。

P2-T048 先决定 inline node 或 mark、稳定引用位置标识、Publication bindings 定位、旧 V1 内容兼容和版本协商；完成正式 Schema／ADR／正反 fixtures／TS-Go 一致校验及必要 API 生成与最小消费兼容。不得让生产端先写入消费端不能识别的内容。旧不可变 Revision／Publication 不批量重写。

P2-T049 依赖该正式合同再实现 UI、Adapter 往返、复制粘贴、引用扫描、健康报告、构建诊断、预览及 Renderer。扫描需覆盖嵌套容器、Snippet 与 FAQ 使用相同 KDoc 的消费路径，不允许出现“编辑器可存，构建或治理漏检”。已定义的字段、兼容策略和写入顺序见 [ADR-048](../adr/ADR-048-inline-document-links.md)。

## 7. 跨站点：仅设计任务

P3-T016 研究显式 Site + Document 身份引用；需决策目标 Site 选择权限、Locale／版本、目标域名和路由变化、目标未发布／停用／撤权，以及取 Active 路由还是固定 Publication。独立站点无法保证原子激活，不承诺跨站快照一致性。输出 ADR 提案和后续任务，不写生产代码。跨 Project／Organization、自动反向链接图谱、外链抓取、自动依赖发布、AI 不在本批范围。现有 HTTPS 外链继续按未验证外链处理。

## 8. 验收矩阵

| 编号 | 场景 | 必须证明 |
|---|---|---|
| L01 | 同 Space／跨 Space、同名目标、分页检索 | 选中正确 identity；保存重载、撤销重做不丢失 |
| L02 | 文档／章节打开，保存失败／离线／冲突 | 管理跳转正确；当前输入保留 |
| L03 | 跨 Project／缺失／撤权及缓存 | API、UI、计数、错误及缓存均无未授权泄露 |
| L04 | 来源排除／未批准／归档／产品版本不符 | 正式构建阻断；不自动扩大来源；线上不变 |
| L05 | hide／fallback／缺失章节 | 按上表处理；回退保留告警 |
| L06 | 真实 Reader 深链、刷新、新标签、折叠内容 | 正确页面与锚点可见；原生链接有效 |
| L07 | 管理预览、切页、返回、过期 | 锚点前缀转换与焦点正确；过期不能排队 |
| L08 | 新草稿／批准／归档、失败构建、激活、回滚 | 固定旧制品不变；切换期间按当前访问边界处理 |
| L09 | restricted Site 未登录／过期／403 | 链接不绕过鉴权或泄露内容 |
| L10 | 行内格式、复制、嵌套容器、FAQ／Snippet | 正式合同往返保真，健康与发布闭包无漏检 |
| L11 | 相互引用、自引用、多个引用同一目标 | 导航可循环但不递归展开；不与 Snippet 循环混淆 |
| L12 | 加载／空／错误重试、键盘、390px／1440px | 焦点可恢复、无横向溢出、状态明确 |

需真实 Core/PostgreSQL/Worker 和浏览器证据；fixture 不代表业务集成。命令、cwd、退出码、候选 SHA、截图、未验证项进入每项 Evidence。P2-T047 的运行验收见其 Issue 证据。其余矩阵沿用各自的交付验收。

## 9. 任务与顺序

1. [P2-T047](../issues/phase-2/P2-T047.md)：现有文档引用编辑闭环。
2. [P3-T015](../issues/phase-3/P3-T015.md)：发布诊断与站内跳转联合验收。
3. [P2-T048](../issues/phase-2/P2-T048.md)：行内文档引用正式合同与兼容方案。
4. [P2-T049](../issues/phase-2/P2-T049.md)：行内文档引用端到端实现，规格按 ADR-048 细化，等待执行授权。
5. [P3-T016](../issues/phase-3/P3-T016.md)：跨站点引用设计，独立授权，仅设计。

规划初始状态为 Planned。P2-T047 和 P3-T015 已自审完成。P2-T048 的合同交付见其 Issue，[P2-T049 交接](../issues/handoffs/P2-T049-next-session.md)按该合同准备。2026-11-16：P3-T017 交付跨站点正式合同，P3-T018 交付发布解析与受控读者导航，P3-T019 交付作者入口与端到端联合验收（X01–X14、L01–L12 回归、停写回退），P3-E04 全部 Done / self_review_passed（自审，非独立审查）。历史 Phase Gate 状态沿用原判定。
