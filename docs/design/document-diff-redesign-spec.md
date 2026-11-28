# 文档差异对比重构（统一多视图富文本 Diff、全组件支持与全屏专注模式）— 功能与交互规格

- 日期：2026-11-28
- 状态：**Delivered（`P2-E23` 批次已收口：`P2-T099`～`P2-T102` 全部 Done / `self_review_passed`，自审；真实栈 Chromium + `@axe-core/playwright` 连续两轮 `44/44 PASS`，证据 [P2-T102.md](../issues/evidence/P2-T102.md)）**
- 关联决策：[decisions.md §2026-11-28 P2-E23 增补](decisions.md) · [实施计划](../plans/document-diff-redesign-plan.md) · [管理端工作区布局规范](admin-workspace-layout-spec.md)
- 契约影响：**零后端 API / 零 OpenAPI / 零 KDoc V1 Schema / 零 Publication / 零 `packages/kdoc-renderer` / 零数据库迁移变更**（纯前端 `@docfabric/kdoc-editor` 与 `apps/admin-web` 升级）

---

## 1. 背景与目标

当前 DocFabric 差异对比功能存在两套分裂且原始的实现，在实际审校与改写核对中认知负担过重：

1. **两套分裂的实现**：
   - 文档修订审校（[`RevisionReview.tsx`](../../apps/admin-web/src/components/editor/RevisionReview.tsx)）使用 [`compareRevisions`](../../apps/admin-web/src/editor/draftRecovery.ts) 渲染为“红色旧块卡片 + 绿色新块卡片 + 折叠黑底 Line Diff”；
   - 草稿冲突（[`DraftComparison.tsx`](../../apps/admin-web/src/components/editor/DraftComparison.tsx)）、AI 整篇改写（[`DocumentAiModal.tsx`](../../apps/admin-web/src/components/editor/DocumentAiModal.tsx)）、多语言翻译（[`VariantTranslationModal.tsx`](../../apps/admin-web/src/components/editor/VariantTranslationModal.tsx)）、FAQ 与 Snippet 对比使用 [`KdocDiffView.tsx`](../../packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx)，直接把块塞入 `<details>` 与两个 `<pre>` 纯文本框。
2. **完全丢失文档结构与全局感**：`RevisionReview` 将所有未变更块折叠进顶部 3 行截断的灰盒，且 `compareRevisions` 按“先目标版块、再将删除块统一放到末尾”排列，导致删除内容脱离原章节位置；审校者看不到变更位于哪一章哪一节，也缺少变更目录与逐处跳转能力。
3. **复杂组件被拍扁甚至退化为原始 JSON**：`renderBlockContent` 与 `kdocBlockText` 使用 `.join("")` 无分隔符递归拼接文本，导致 `table` 所有单元格粘连成单行无法对比、`bulletList`/`orderedList`/`taskList`/`steps`/`details`/`tabs` 无法下钻对齐、`image` 只剩 `[图片]`、纯格式/链接/属性变更直接吐出原始 JSON。
4. **整段上下堆叠“找茬”效率低**：长段落改一两个词仍上下展示两整段大块文本，仓库已有中英文混合字词级 `inlineTextDiff` 未接入主对比视图。
5. **强依赖 `blockId` 导致重写/AI 润色满屏假红绿**：删掉重写或 AI 结构化产生全新 `blockId` 时，被判定为“整块全删 + 整块全增”。
6. **双栏宽度与审校栏冲突**：审校页右侧常驻 384px 审校处置栏，弹窗场景宽度亦受限，缺少与 `P2-E21` 齐平的全屏专注对比能力。

本规格确立统一替代方案：

- **一套统一引擎覆盖全站 6 大对比入口**；
- **三视图无缝切换**（`融合对比` 单文档流式、`并排对比` 双文档水平对齐、`源码对比` 规范化 Markdown Git Diff，审校页额外保留 `只读全文`）；
- **全部 19 类 KDoc 块与行内 Marks 的组件级语义 Diff**（重点攻克 `table` 二维对齐与重构兜底，绝不退化暴露原始 JSON）；
- **默认折叠长段未变更内容 + 强制保留变更块所属 H1～H3 祖先章节锚点**；
- **章节级 Diff 大纲 + 吸顶变更步进器（`↑/↓` 与 `k/j`）+ 全屏专注模式**。

---

## 2. 产品语义与 6 大业务入口矩阵

| 入口 | 目标文件 | 默认视图 | 资源与元数据呈现 | 必须守住的产品与安全红线 |
| --- | --- | --- | --- | --- |
| **1. 文档修订审校** | `apps/admin-web/src/components/editor/RevisionReview.tsx` | **`融合对比`** | 标题在顶部 H1 原地内联 Diff；`audience` 变化显示为紧凑属性胶囊；接入 `createPreviewHost` 解析图片/附件/Snippet/文档标题；支持 `融合 / 并排 / 源码 / 只读全文` | 严格只读不可行内编辑；保留隔离保护横幅；精准修订裁定（批准不发布）；保留深链 `mode=review&view=full` 与 `highlightBlockId` / `highlightInlineTarget`；彻底清理旧 `renderDiffBlockContent`/`renderLineDiffSnippet` |
| **2. 并发草稿冲突** | `apps/admin-web/src/components/editor/DraftComparison.tsx` | **`并排对比`** | 保留顶部同基准对比卡与 `title` 差异；接入 `previewHost` 解析两侧图片/引用；支持切换 `融合 / 并排 / 源码` + 全屏展开 | 严守 2026-10-17 冻结语义：严格基于同一文档、同一语言、同一批准基准比较；不引入分支实体；保存不生成 `Revision`；保留「复制本地完整草稿」「手动降级文本框」与「重新加载服务器草稿」二次丢弃确认 |
| **3. AI 整篇改写** | `apps/admin-web/src/components/editor/DocumentAiModal.tsx` | **`融合对比`** | 「修改对比」Tab 启用两阶段相似度二次配对（应对 AI 重写生成全新 `blockId`）；接入 `previewHost`；支持切 `并排 / 源码` + 全屏展开 | 保持「效果预览 / 修改对比」双 Tab 切换；应用前写入 `WorkingCopy` 仍须手动确认，支持 `Ctrl/Cmd+Z` 单步撤销，绝不自动提审/发布 |
| **4. 多语言变体翻译** | `apps/admin-web/src/components/editor/VariantTranslationModal.tsx` | **`并排对比`** | 顶部保留或内联标题对比；正文默认并排核对原草稿与 AI 译文（支持切 `融合 / 源码` + 全屏展开） | 保持与原草稿同基线校验与 `If-Match` 应用保护 |
| **5. FAQ 草稿对比与修订历史** | `apps/admin-web/src/components/faqs/FaqEditorView.tsx` | **`融合对比`** | 3 处 `<KdocDiffView>`（当前草稿 vs 已批准修订、修订历史项展开对比等）全量升级；接入图片/附件 `previewHost`；支持切 `并排 / 源码` + 全屏 | 保持 `FAQ_ANSWER_RESTRICTION` schema 隔离不变；只读历史视图不出现编辑动作 |
| **6. Snippet 草稿对比与修订历史** | `apps/admin-web/src/components/snippets/SnippetEditorView.tsx` | **`融合对比`** | 2 处 `<KdocDiffView>` 全量升级；接入真实 `previewHost` 解析图片与嵌套 `snippetRef`；支持切 `并排 / 源码` + 全屏 | 保持 [ADR-018](../adr/ADR-018-snippet-revisions-references.md) 精确修订锁定与引用隔离语义 |

---

## 3. 结构化 KDoc Diff 引擎与 Markdown 序列化规范

所属目录：`packages/kdoc-editor/src/core/`

### 3.1 向后兼容与模块边界

- 保留 [`diff.ts`](../../packages/kdoc-editor/src/core/diff.ts) 既有导出（`diffKdocBlocks`、`kdocBlockText`、`lineDiff`、`inlineTextDiff`、`tokenizeForDiff` 及现有接口类型），保证既有调用方与 [`diff.test.ts`](../../packages/kdoc-editor/tests/core/diff.test.ts) 零破坏；
- 新增结构化文档对比主入口（例如 `buildKdocDocumentDiff(leftBlocks, rightBlocks, options?)`），仅接收通用 `JSONContent[]` / KDoc 块数组与可配置参数，**不绑定具体 `Revision` 或 `admin-web` 业务服务**（严守 [`boundary.test.ts`](../../packages/kdoc-editor/tests/boundary.test.ts) 包边界）；
- 同步在 `packages/kdoc-editor/src/core/kdocToMarkdown.ts` 提供全 19 类块与全部 inline marks 的规范化 Markdown 序列化与 Git 行/词 Diff 模型。

### 3.2 两阶段块匹配、保序合并与相似度二次配对

1. **阶段 1 — 稳定 ID 精确匹配**：
   - 提取块 `attrs?.id ?? id` 作为主键（无 ID 节点退化为同类型位置键）；
   - 通过 LCS 对齐共现 ID 序列，精确区分：`unchanged`（结构与属性完全一致）、`modified`（同 ID 内容或属性变化）、`moved`（内容一致但相对顺序变化）、`moved_and_modified`（顺序与内容均变化）。
2. **阶段 2 — 相似度二次配对（可配置，默认开启，`similarityThreshold = 0.45`）**：
   - 对阶段 1 未匹配的「左删 + 右增」块，在局部顺序窗口内对**同类型**或**兼容纯文本类**（`paragraph` ↔ `heading` ↔ `blockquote`）块计算中英文字符 bigram Dice 相似度；
   - 相似度 `>= 0.45` 且最优唯一配对成功时，合并为 `modified`（标记 `matchedBy: "similarity"`），在界面给出轻量徽标「重写配对」；避免用户删除重写或 AI 润色/结构化后出现满屏假“全删 + 全增”。
3. **保序合并（True Document Order）**：
   - 以 LCS 公共骨架为锚点交织合并左右序列，确保**被删除的块原地留在原章节位置**，不再统一甩到文档末尾；
   - 发生位移的块在目标新位置展示变化，并附轻量 `顺序已移动` 徽标（可选在原位显示轻量移动锚点提示，避免重复占屏）。

### 3.3 默认折叠策略与章节标题锚点

- 默认启用 `collapseUnchanged: true`，`contextRadius = 1`（每个变更块前后各保留 1 个相邻未变更上下文块）。
- **章节标题永久锚定（强制规则）**：
  - 扫描全部变更块，追踪每个变更块向上最近的 `H1 → H2 → H3`（以至 `H4～H6`）祖先标题路径；
  - 所有处于激活变更祖先路径上的未变更 `heading` 块**强制豁免折叠**，始终展示为文档结构路标；
- **折叠组与交互**：
  - 连续 `>= 2` 个可折叠的未变更块收起为一个 `CollapsedContextGroup`（展示 `↕ 展开中间 N 个未变更块`）；单独 1 个夹在两处可见上下文之间的未变更块直接展开，不为了折叠 1 个块而多占一行折叠条；
  - 支持用户点击单段折叠条就地展开该段，亦支持顶部工具栏一键切换「展开全部上下文 / 折叠未变更」。

### 3.4 全 19 类 KDoc 块与行内 Marks 组件级对比规则（永不吐原始 JSON）

对照 [kdoc-schema/README.md](../../packages/kdoc-schema/README.md) 全部 19 类顶层块与行内节点/Marks，执行确定性结构对比：

| 块 / 节点类别 | 对齐与渲染规则 |
| --- | --- |
| **`paragraph` / `heading`** | 保持真实排版（标题等级字号、段落对齐与缩进），行内基于 `inlineTextDiff` 做中英文混合字词级红删绿增（~~旧词~~ `新词`）；标题 `level`（`H2 → H3`）、`align`、`indent` 变化输出右上角语义胶囊。 |
| **`table`** | **① 常规变动（增删行/列、修改单元格）**：<br>- 提取每行文本特征做行级 LCS 对齐（支持跨单元格字词相似行配对，避免中间插行导致后续整表错位）；<br>- 按表头列顺序识别新增列/删除列；<br>- 整行新增：绿底 + 行首 `+` 标记；整行删除：红底删除线 + 行首 `-` 标记；修改行仅变更单元格高亮并在格内做字词级 Diff；长表格连续超过 6 行未变时自动折叠中间未变行（可点击展开）；<br>- **② 结构重构兜底**：当检测到 `colspan` / `rowspan` 合并结构变化、表头/数据行跨度不兼容或行列数大幅重构时，不强行合并为畸形单表，而是标注「表格结构已重构」，以**真实 HTML 表格**并排或上下呈现「旧版表格」与「新版表格」。<br>- 表格外框（`borderStyle`/`borderColor` 等）及单元格底色/边框变化以轻量属性变更胶囊提示。 |
| **`codeBlock`** | 渲染为 Git 代码 Diff 视图：双列行号（旧行号 \| 新行号）+ `+` / `-` 槽位 + 红绿行底色；对相邻成对的删/增代码行追加行内词级高亮；连续超过 6 行未变更代码默认保留上下各 3 行并折叠中间行（`··· 展开 N 行未变更代码 ···`）；`language` 变化在代码块头部标注 `js → ts`。 |
| **`bulletList` / `orderedList` / `taskList` / `steps`** | **下钻到列表项级对齐**（`listItem` / `taskItem` / `step`，支持嵌套列表递归对齐）：只标绿新增项、标红删除项、修改项内部递归对比子块；`taskItem` 高亮勾选状态变更（`☐ → ☑` / `☑ → ☐`）；`orderedList` 起始编号 `start` 变化标出 `起始编号 1 → 4`。 |
| **`callout` / `blockquote`** | 保持原容器边框与外观，递归渲染内部子块 Diff；`callout.kind` 变化（如 `info → warning`）在标题条展示 `类型：提示 → 警告`。 |
| **`details`（折叠块）** | 内部子块存在任何差异时，对比视图**默认强制展开** `<details open>` 防止审校漏看；`attrs.summary` 本身同步做字词级 Diff；内部子块递归 Diff。 |
| **`tabs`（选项卡）** | 对两侧 `tab` 按稳定 ID / `label` 对齐；在含变更、新增、删除的页签按钮上显示状态标记（`•` 修改、`+` 新增、`-` 删除）；默认选中第一个含变更的页签，并提供「展开全部变更页签」一键纵向检视所有改动页签（消除隐藏 Tab 漏审风险）。 |
| **`image`** | 接入宿主 `previewHost` 异步解析两版图片：`assetId` 变更（换图）时并排展示「原图（红框）」→「新图（绿框）」；`assetId` 相同仅 `altText`/`width`/`height`/`align` 变化时展示单图，并在下方用变更胶囊标出修改前后值（显式空覆写标注为 `（显式空 AltText）`）。 |
| **`attachment`** | 接入 `previewHost` 解析资源元数据与媒体类型，以卡片语义对照显示附件变更（替换资源 / 保持未变），不直接暴露裸内部 JSON。 |
| **`snippetRef`** | 卡片头部标注源片段名（若可用）与修订变化（如 `修订 #2 → #3` 或更换源片段）；若宿主 `previewHost` 可拉取到两侧精确修订正文，支持在卡片内点击展开对比片段正文差异。 |
| **`documentRef` / `apiRef` / `embed` / `divider`** | `documentRef` 展示目标文档标题（经 `previewHost` 解析）及锚点 `blockId` 变化；`apiRef` 展示 `apiDefinitionId` 与 `operationId` 变化；`embed` 展示 `provider` 与 `resourceId` 变化；`divider` 仅作增删标记。 |
| **纯行内格式 / 链接 / 颜色 / 高亮变更** | 当相邻文本文字完全相同但 `marks`（`bold`/`italic`/`underline`/`strike`/`code`/`link`/`highlight`/`textStyle`/`documentLink`）或块级 `align`/`indent` 发生变化时，仍按富文本渲染该段落，并在文本/块旁挂出清晰人类可读的**语义变更胶囊**（例如 `链接：/old → /new`、`样式：+加粗, -斜体`、`字号：14px → 18px`、`对齐：左 → 居中`），**绝对禁止退化打印原始 JSON**。 |

### 3.5 规范化 Markdown 序列化与源码 Diff（`kdocToMarkdown.ts`）

- 将全部 19 类 KDoc 节点与全部 inline marks 确定性序列化为规范 Markdown（带稳定语义注释或标准 GFM 表格/代码块/任务列表/Callout 引用块/Details HTML 折叠语义映射，保证任何块变更都能在源码 Diff 中有所体现且不丢失信息）；
- 使用 `lineDiff` + 相邻删增行配对的 `inlineTextDiff` 生成带双列行号的源码 Diff，未变更行按 Git `contextLines = 3` 折叠为 `@@ ... @@` 占位条（可点击展开），在宽屏支持切换 Unified / Split 源码呈现。

---

## 4. 多视图渲染层、全局导航与全屏专注模式规范

所属模块：`packages/kdoc-editor/src/core/diffRender.ts`、`packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx`、`packages/kdoc-editor/src/core/styles.css`

### 4.1 纯 TS 安全渲染层（`diffRender.ts`）

- 所有富文本、二维表格、Git 代码块与并排单元格 HTML 均在纯 TS `diffRender.ts` 中构造，**复用 `@docfabric/kdoc-renderer` 的 `escapeHtml` 与 `highlightCode`**，所有用户文本与属性值严格转义，禁止未转义拼接；
- 表格与代码 HTML 统一置于纯 TS 层生成（不在 `.tsx` 文件中手写原生 `<table>`），天然符合 [`check-ui-boundaries.mjs`](../../apps/admin-web/scripts/check-ui-boundaries.mjs) 护栏；
- 复用 `.kdoc-body` / `.kdoc-table` / `.kdoc-code` / `.kdoc-callout` 等样式基础并叠加语义差异变量，确保对比视图的阅读排版、明暗主题适配与编辑器/阅读器一致。

### 4.2 `KdocDiffView` 交互与布局规范

1. **吸顶控制栏（Sticky Diff Toolbar）**：
   - **视图模式分段切换**：`融合对比` | `并排对比` | `源码对比`（页面宿主如 `RevisionReview` 可通过受控属性或扩展插槽叠加第 4 态 `只读全文`）；
   - **差异统计徽标**：`+N 新增` / `~M 修改` / `-K 删除`（无差异时明确显示 `0 处变更`）；
   - **上下文开关**：默认选中 `折叠未变更`，一键切换 `展开全部`；
   - **变更步进器**：`↑ 上一处` · `当前索引 / 总变更块数` · `下一处 ↓`，支持键盘 `k` / `j` 导航（焦点位于 `<input>` / `<textarea>` / `<select>` / `[contenteditable]` 或打开弹窗时自动跳过，避免干扰输入）；跳转时若目标块或其所在表/代码块行位于折叠区内，自动展开并平滑滚动居中和施加柔和聚焦高亮；
   - **目录开关**：切换「变更目录」大纲；
   - **全屏按钮**：触发全屏对比模式（页面级联动 `zenMode`，弹窗级触发内置全屏浮层）。
2. **章节级 Diff 大纲（TOC）**：
   - 提取文档全部 H1～H3 章节（含删除/新增的标题），在含子变更的章节旁标记红/绿/黄状态指示与变更块数；
   - 桌面宽画布（含全屏专注态）可作为左侧收放侧栏（`w-56`～`w-64`）；弹窗或窄视口收拢为控制栏中的弹层，不挤占正文宽度；点击任意章节立即滚动定位并自动展开所属折叠段。
3. **并排对比的对齐行网格（Aligned Row Grid）**：
   - 不使用两个独立滚动面板靠 JS 强同步 `scrollTop`（高度不等必错位）；改为按对齐槽位逐行渲染 `grid-cols-2`：左侧放旧版块、右侧放新版块，天生水平对齐、共用同一主滚动条；
   - 单侧缺失槽位填充淡灰斜线空态占位（带 `aria-label="此版本无该块"`）；宽表格/代码块在各自单元格内支持独立横向滚动；
   - 视口宽度 `< 768px` 时自动切回单栏融合呈现并显示友好提示条，确保移动端零水平溢出。
4. **全屏 / 专注模式（Zen Fullscreen Diff）**：
   - **文档修订审校页（`RevisionReview`）**：
     - 接入全局 `LayoutPreferenceProvider.zenMode`（复用 `EditorZenControls` 同源 `Cmd/Ctrl + Shift + F` 快捷键、`Esc` 退出、路由切换自动复位）；
     - 全屏开启时全链路隐藏全局 `TopBar`、`ProjectSidebar`、空间顶栏、`SpaceTreePanel`，并将右侧 384px「审校处置与属性检查器」收起为顶部紧凑栏中的 **「审校处置」按钮**（点击弹出右侧 `Sheet` 抽屉完成批注、批准或退回，不丢失已输入的批注草稿）；
     - 在非全屏常规态下，若用户切换为 `并排对比` 且容器净宽 `< 1040px`（基于 `useContainerBreakpoint`），控制栏给出轻量提示并高亮「全屏对比」按钮。
   - **弹窗级对比入口**（`DraftComparison`、`DocumentAiModal`、`VariantTranslationModal`、`FaqEditorView`、`SnippetEditorView`）：
     - `KdocDiffView` 内置全屏状态切换（或受控全屏钩子），开启后切换为近全视口覆盖层（`fixed inset-3 z-50` / `96vw × 92vh`），按 `Esc` 优先退出全屏、再次 `Esc` 才关闭宿主弹窗。

---

## 5. 不变量、无障碍与验收红线

1. **零后端 / 零契约 / 零迁移 / 零破坏**：不改 `api/`、`backend/`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`apps/site-renderer/`。
2. **已冻结业务语义 100% 保持**：
   - 审校页绝不出现可编辑画布或直接发布动作，精准作用于目标 `Revision`；
   - 草稿冲突严格守住同文档/同语言/同批准基准约束、不引入分支、保存不生成 `Revision`；
   - `FAQ_ANSWER_RESTRICTION` 与 `snippetRef` 精确修订语义不变。
3. **无障碍与双主题规范**：
   - 明暗双主题（light / dark + 四套控制台主题）全部使用语义 CSS 变量（`bg-card` / `border-border` / `destructive` / `success` / `warning`），文字对比度符合 WCAG AA（`>= 4.5:1`）；
   - **色觉无障碍**：所有增删改不仅靠红/绿颜色区分，必须叠加删除线（`<del>`）、下划线/着重框（`<ins>`）与 `+` / `-` / `~` 文本徽标；
   - 所有交互按钮、视图切换、折叠条、步进器、大纲项与全屏切换均可纯键盘 Tab/Enter/Space 操作且聚焦可见，`axe-core` **0 违规**；
   - `1440×900`、`1280×800`、`390×844` 三档视口下整体页面零水平滚动溢出（宽表格/代码限内部滚动容器）。
4. **仓库边界护栏**：
   - `packages/kdoc-editor/tests/boundary.test.ts` 通过（引擎不引入 `admin-web`、host services、直接 Radix）；
   - `apps/admin-web/scripts/check-ui-boundaries.mjs` 与 `docs/design/admin-ui-migration-inventory.json` 100% 通过。
