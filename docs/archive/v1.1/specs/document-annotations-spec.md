# 文档划词批注与异步评论体系 — 功能规格（Spec）

- 状态：**Delivered / Accepted（2026-12-01 全部落地并真实栈验收通过）**——`P2-E26` 六项 `P2-T115`～`P2-T120` 全部 `Done` / `self_review_passed`（自审，无独立第二执行者）；`P2-T120` 真实隔离全栈联合验收连续两轮 102 checks、0 fail / 0 unverified / 0 pageerror、`axe` 0 critical·serious，含空库 `0001..0068` 与存量 `0067→0068` 无损升级、划词/跨段/重叠/整块锚定、L2 重定位与 L3 失锚降级、`WorkingCopy` 零碰撞、4 角色权限矩阵、审阅非阻断、归档 `409`、软删/还原/复制/彻底删除级联、`@提及` 撤权即时清零，以及 13 类导出/发布/搜索产物 **100% 零批注污染**（[证据](../issues/evidence/P2-T120.md)）
- 关联决策：[ADR-062](../adr/ADR-062-document-inline-annotations-and-comments.md)
- 实施计划：[document-annotations-plan.md](../plans/document-annotations-plan.md)
- 所属批次：`P2-E26`（[Phase 2 目录](../issues/phase-2/README.md#p2-e26)）

---

## 1. 总体原则与产品不变量

1. **适用范围严格限定为 Document**：覆盖管理端 `DocumentEditor`（草稿编辑态）与 `RevisionReview` / `ContentReviewWorkbench`（修订审阅态），按 `(documentId, locale)` 语种变体严格隔离。一期不覆盖 FAQ、Snippet 与 API Definition。
2. **KDoc 零侵入 & 正文零碰撞**：批注与评论完全存储在外部业务表，**绝不写入 `KDoc` JSON**。发起、回复、编辑、解决或删除批注均不改写 `WorkingCopy`，不创建 `Revision`，也不变更正文强 `ETag`（不会引发作者编辑保存 `412` 冲突）。
3. **导出与站点发布 100% 零污染**：
   - 文档导出（单篇/整库 Markdown、Word `.docx`、Typst PDF）永不包含批注内容或批注角标；
   - Site Publication 构建快照与 Reader 渲染（公开/受限/静态导出）永不包含批注内容；
   - 管理端与读者端 Meilisearch 搜索索引及 Phase 9 AI 翻译、RAG 分块永不索引或读取批注正文。
4. **复用既有四类角色**：不新增第 5 类角色，全部鉴权严格依据 `backend/internal/core/permissions.go` 实时计算出的 Document 有效权限。
5. **非阻断审阅**：存在未解决批注时，审阅态「批准修订」操作仅展示明确的非阻断提醒，绝不阻止批准流程完成。

---

## 2. 锚点模型与三级重定位规范

### 2.1 封闭双形态锚点结构

每条批注线程（`AnnotationThread`）必须携带不可变初始锚点结构 `anchor` 与可选上下文 `anchorContext`：

| 锚点形态 (`kind`) | 适用目标 | 必填字段与约束 |
| --- | --- | --- |
| **`text_range`** | 单个或跨多个文本型块内的划词选区（`paragraph`、`heading`、`blockquote`、`listItem`、`taskItem`、`callout`、`tableCell`/`tableHeader`、`codeBlock` 文本选区） | `startBlockId` (`Id`)、`endBlockId` (`Id`)、`exactText` (`string`, 1..1000 字符)、`prefix` (`string`, 0..64 字符)、`suffix` (`string`, 0..64 字符)、`startOffset` (`integer >= 0`)、`endOffset` (`integer >= 0`) |
| **`block`** | 非文本原子块或对整块发起的批注（`image`、`attachment`、`codeBlock`、`table`、`mathBlock`、`mermaidBlock`、`embed`、`snippetRef`、`documentRef`、`apiRef`、`callout`、`divider`） | `blockId` (`Id`)、`blockType` (`string`, KDoc 块名)、`excerpt` (`string`, 0..200 字符，如代码块首行、图片 AltText/文件名、公式/引用标题) |

- **`anchorContext`（可选）**：`{ source: "working_copy" | "revision", revisionNumber?: integer }`。当从历史 Revision 或审阅对比态发起批注时写入，在线程卡片头展示如「发起于修订 #3」或「发起于当前草稿」。
- **选区提取规则**：
  - `startOffset` / `endOffset` 以目标块内线性纯文本（UTF-16 码元，即 JS `string.length` 语义）为基准，`hardBreak` 记作 `\n`，`inlineMath` / `mention` 等行内原子按其展示占位文本或 1 个占位符参与块内文本序列化；
  - 跨段选区时，从 `startBlockId` 的 `startOffset` 到 `endBlockId` 的 `endOffset` 按文档树遍历顺序拼接各参与块文本（块间以 `\n` 分隔），超出 1000 字符时允许提示用户缩短选区或由系统拒绝创建（前端提示“单次划词批注最多支持 1000 个字符”，避免过长高亮影响性能）；
  - `prefix` 取选区起始前最多 64 个字符（优先同块内前置文本，不足向相邻前块补足），`suffix` 取选区结束后最多 64 个字符。

### 2.2 前端三级重定位引擎（Pure Function）

前端根据当前正文的 ProseMirror 文档树，为每条线程确定性计算视觉状态 `resolvedState: "anchored" | "detached"` 及高亮范围 `ranges`：

1. **针对 `kind = "block"`**：
   - 遍历 `doc` 查找 `node.attrs.id === anchor.blockId`；命中即返回 `anchored` 及该块 `[pos, pos + node.nodeSize]`；未命中（块已删除）返回 `detached`。
2. **针对 `kind = "text_range"`**：
   - **单块模式（`startBlockId === endBlockId`）**：
     - **L1 精确检验**：定位 `startBlockId` 块；若 `[startOffset, endOffset]` 截取的文本严格等于 `exactText`，直接命中（`anchored`）。
     - **L2 上下文重匹配**：若 L1 失败，在目标块完整纯文本中搜索所有 `exactText` 出现位置；若有唯一匹配则命中；若有多个匹配，计算每个候选的前后缀与 `anchor.prefix`/`anchor.suffix` 的重合长度并叠加 `|candidateStart - startOffset|` 最近距离打分，取最高分候选（`anchored`）。
     - **L3 降级**：若目标块已不存在或块内无 `exactText` 精确子串（容错空白归一化后仍不匹配），标记为 `detached`。
   - **跨段模式（`startBlockId !== endBlockId`）**：
     - **L1 精确检验**：两块均存在且 `startBlockId` 在 `endBlockId` 之前，按块序拼接自 `(startBlockId, startOffset)` 至 `(endBlockId, endOffset)` 的文本严格等于 `exactText`，直接命中并对跨度内的每个文本块生成对应的行内高亮区间。
     - **L2 上下文重匹配**：若首尾块仍存在，分别对 `exactText` 首行（`startBlock`）和尾行（`endBlock`）尝试前缀/后缀匹配恢复区间；若首尾块均丢失或核心文本被改写，进入 L3。
     - **L3 降级**：标记为 `detached`。
3. **`detached` 表现**：正文不渲染无效或错误偏移的高亮；右侧批注卡片顶部明确展示中性标签「原文已变更」及保存的原始引用摘录（`exactText` 或 `excerpt`），所有历史回复、解决/重开/删除操作保持完整可用。

---

## 3. 角色权限、归档与生命周期矩阵

所有权限均由服务端依据调用者对该 Document 的实时有效权限（[ADR-010](ADR-010-effective-permissions.md)）判定：

| 操作 | 无文档 `read` 权限 / 软删中 | `viewer` (`read`) | `editor` (`edit`) | `reviewer` (`edit+approve`) | `administrator` | 空间 / 项目已归档 (`archived`) |
| --- | --- | :---: | :---: | :---: | :---: | :---: |
| 查看批注列表 / 详情 | `404` | 允许 | 允许 | 允许 | 允许 | **只读允许** |
| 发起新批注线程 | `404` | **允许** | 允许 | 允许 | 允许 | `409 ARCHIVE_READ_ONLY` |
| 回复已有线程 | `404` | **允许** | 允许 | 允许 | 允许 | `409 ARCHIVE_READ_ONLY` |
| 解决 (`resolve`) / 重开 (`reopen`) | `404` | **仅自己发起的线程允许**；他人线程 `403` | 允许（任意线程） | 允许（任意线程） | 允许（任意线程） | `409 ARCHIVE_READ_ONLY` |
| 删除整个批注线程 | `404` | **仅自己发起的线程允许**；他人线程 `403` | 允许（任意线程） | 允许（任意线程） | 允许（任意线程） | `409 ARCHIVE_READ_ONLY` |
| 编辑 / 软删单条回复（非主评） | `404` | 仅作者本人允许；他人 `403` | 仅作者本人允许；他人 `403` | 仅作者本人允许；他人 `403` | 允许（任意评论） | `409 ARCHIVE_READ_ONLY` |
| 单独删除线程首条主评 (`is_root`) | `404` | `409`（须删整线程） | `409`（须删整线程） | `409`（须删整线程） | `409`（须删整线程） | `409 ARCHIVE_READ_ONLY` |
| 查询 `@提及` 候选人 | `404` | **允许** | 允许 | 允许 | 允许 | 只读允许 |
| 查看批注收件箱 & 标记已读 | 实时过滤不返回 | 允许 | 允许 | 允许 | 允许 | **允许**（清理个人已读态） |

> 注：`viewer` 对他人发起的线程无 `resolve` / `reopen` / `delete` 权限，UI 上必须隐藏对应操作按钮（且服务端严格 `403` 兜底）。

---

## 4. 编辑器与审阅态交互设计

### 4.1 触发入口
1. **划词触发（编辑态 & 审阅只读态）**：
   - 在 `DocumentEditor` 中选中非空文本（非空白仅光标）时，上下文气泡工具栏在格式组旁展示「批注」按钮（带快捷键/Tooltip 提示；`viewer` 只读打开编辑器时，气泡仅展示「批注」按钮，不显示改写/格式按钮）。
   - 在 `RevisionReview` / `ContentReviewWorkbench` 的「审阅全文」视图中支持原生文本选区划词，弹出轻量浮动「批注」按钮，记录 `anchorContext = { source: "revision", revisionNumber }`（对草稿对比态记录 `working_copy`）。
2. **整块触发（非文本块 & 块菜单）**：
   - 通过 `BlockRail` / 块操作菜单、`image`/`attachment` 上下文气泡、`codeBlock`/`table` 工具栏提供「添加批注」动作，生成 `kind = "block"` 锚点。
   - 若用户处于草稿未保存态并即时发起批注：当目标块已存在于当前编辑器（块 ID 已生成）时可立即发送；批注使用当前编辑器内存文本与块 ID 作为锚点提交，不强迫先触发草稿保存，但若页面刷新后该新块未保存，则批注在重载后会自然表现为 `detached`（并在提示中温和说明「基于未保存草稿内容批注时建议保存文档」）。

### 4.2 正文高亮与双向联动
- **高亮层叠视觉**：
  - 未解决（`open`）批注在正文中以暖琥珀浅底与下划线高亮呈现；已解决（`resolved`）默认不在正文显示高亮（可通过侧栏开关或点击已解决卡片时临时高亮定位，避免长期干扰阅读）；
  - 当多个 `open` 线程选区重叠时，叠加层适当加深底色（通过透明背景叠加或固定层级 class），点击正文重叠高亮区域时：若仅命中 1 个线程则直接激活该线程卡片；若命中多个重叠线程，弹出紧凑列表让用户选择或依次高亮对应卡片；
  - 选中某条批注卡片时，正文对应锚点进入激活态（加深描边/脉冲高亮）并平滑滚动入视口（`scrollIntoView({ block: "center" })`）；点击正文高亮同样自动打开批注侧栏并滚动至对应卡片。
- **零撤销污染**：高亮 decoration 变化设置 `addToHistory: false`，绝不污染作者 `Ctrl/Cmd+Z` 撤销栈，也不触发「有未保存变更」脏状态标记。

### 4.3 右侧批注侧栏与顶栏计数
- **顶栏触发器**：文档操作栏（`ContentEditorActionBar` / 审阅头部）展示「批注」图标按钮与未解决数量徽标（`openCount > 0` 时显示数字）。
- **右侧批注侧栏（遵循 `P2-E21` 抽屉/侧栏规范）**：
  - 桌面宽屏（`>= 1280px`）可作为编辑器右侧面板展开（与属性面板/检视器互斥切换，不挤压正文至过窄）；中小屏（`< 1280px` / `390px`）以右抽屉叠加呈现，支持 `Escape` 关闭并恢复触发按钮焦点；
  - 顶部筛选 Segmented Tab：`未解决 (N)`（默认）/ `已解决 (M)` / `全部`；
  - 排序：当前正文中命中的线程按正文文档序从上到下排列；`detached` 失锚线程置于分组提示区或按最后活跃时间排在末尾并显式标注「原文已变更」；
  - **新建批注草稿卡**：点击划词/整块「批注」后，侧栏顶部或对应位置打开聚焦的输入卡片，展示被引用原文摘录（截断展示）、多行输入框（支持 `@提及`）、发布与取消按钮（`Cmd/Ctrl+Enter` 快捷提交）；
  - **线程卡片**：展示发起人头像/姓名、相对时间、来源标签（如「修订 #3」/「原文已变更」）、原文引用条、主评与按时间正序排列的回复列表、评论「已编辑」标记、快捷回复输入框，以及按权限显隐的「解决 / 重新打开」「编辑 / 删除」菜单。

### 4.4 修订批准非阻断提示
- 在 `RevisionReview` / `ContentReviewWorkbench` 中，当目标文档当前语种存在 `openCount > 0` 的未解决批注时：
  - 审阅头部显示温和提示条：「当前语种尚有 N 条未解决批注，仍可直接批准修订」；
  - 点击「批准修订」按钮时，确认文案中附带一行提醒（如「注意：仍有 N 条未解决批注，批准操作不会自动解决或关闭这些批注」），用户确认即可正常完成批准。

---

## 5. `@提及` 与站内「批注收件箱」规范

### 5.1 轻量 `@提及`
- **触发交互**：在新建批注或回复输入框内键入 `@` 后，调用 `GET /api/v1/documents/{documentId}/annotation-mention-candidates?q=...&limit=10` 弹出定位浮层；支持 `ArrowUp`/`ArrowDown` 切换、`Enter`/`Tab` 选中、`Escape` 关闭；仅展示组织内活跃且对该文档具备实时 `read` 权限的成员（展示 `displayName` 与 `@username` / 邮箱脱敏前缀）。
- **安全渲染**：评论正文以纯文本存储并解析展示 `@提及` 徽章（基于服务端返回的有效 `mentions[]` 列表与纯文本片段切分，**严禁 `dangerouslySetInnerHTML`**）。单条评论最多提及 `20` 人；若提交时某用户已失权，服务端返回 `422 ANNOTATION_MENTION_FORBIDDEN` 并提示刷新候选列表。

### 5.2 站内「批注收件箱」抽屉
- **顶栏入口**：在 `TopBar` 项目工作区区域（紧邻任务中心或主题切换旁）增加「批注收件箱」按钮与未读提及角标（`unreadMentionCount > 0` 时显示计数，`> 99` 显示 `99+`；支持页面切换、焦点回归及 45s 轻量轮询刷新）。
- **抽屉能力**：
  - 分栏 Tab：`@提到我`（默认）/ `我参与的` / `项目未解决`；
  - 辅助过滤：状态（`未解决` / `已解决` / `全部`）与「仅看未读」开关；
  - 动作：「全部标为已读」、单条点击自动标记已读（并支持独立「标为已读」按钮）；
  - **深链跳转**：点击任意收件箱条目，自动导航至对应 Space 下的目标 Document（带 `locale` 与 `?annotationThreadId=<threadId>` 参数），打开文档编辑器/查看页并自动展开批注侧栏、切换至对应状态 Tab、高亮聚焦目标线程与正文锚点；
  - 完整覆盖加载态、空态、错误态重试与 `1440×900` / `390×844` 明暗双主题响应式与键盘焦点还原。

---

## 6. 契约边界、无障碍与验收基线

- **契约与表数量**：OpenAPI 增量升至 `0.92.0`（+12 操作），前向迁移 `0068_document_annotations.sql`（+3 张表），`pnpm validate-contracts` 与 `pnpm codegen:check` 必须全程绿灯。
- **无障碍（a11y）**：所有批注按钮、浮层菜单、`@提及` 列表、侧栏与收件箱抽屉均须满足键盘全可达（Tab / Arrow / Enter / Escape）、焦点管理（弹窗/抽屉关闭后聚焦还给触发按钮）及 WCAG AA 对比度（`1440×900` & `390×844` × 明暗双主题下 `@axe-core/playwright` 0 critical / serious，0 横向溢出）。
