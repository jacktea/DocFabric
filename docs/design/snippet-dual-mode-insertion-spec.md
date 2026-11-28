# 复用内容（Snippet）双模式插入与解除关联 — 功能与交互规格

- 日期：2026-11-27
- 状态：**Delivered（批次 `P2-E22` 已于 2026-11-28 收口：`P2-T096`～`P2-T098` 全部 Done / `self_review_passed`（自审）；真实栈 Chromium + axe 验收证据 [P2-T098](../issues/evidence/P2-T098.md)）**
- 关联决策：[decisions.md §2026-11-27 P2-E22 增补](decisions.md) · [ADR-018 — Snippet drafts, approved exact revisions and consumer references](../adr/ADR-018-snippet-revisions-references.md) · [实施计划](../plans/snippet-dual-mode-insertion-plan.md)
- 契约影响：**零后端 API / 零 OpenAPI / 零 KDoc V1 Schema / 零 Publication / 零数据库迁移变更**（纯前端 `packages/kdoc-editor` 与 `apps/admin-web` 体验升级）

---

## 1. 背景与目标

DocFabric 现有 Snippet 仅支持以只读 `snippetRef(snippetId, revision)` 块插入文档（[ADR-018](../adr/ADR-018-snippet-revisions-references.md)），并面临三项实际写作痛点：

1. **只读不可二次加工**：日常高频写作中，复用片段多作为大段重复内容的起点，作者插入后需要就地修改、删减或二次加工，而非永远锁定为只读块；
2. **选择器与跨编辑器断层**：当前 [DocumentEditor.tsx](../../apps/admin-web/src/components/editor/DocumentEditor.tsx) 的 `pickSnippetRef()` 尚未提供真正的片段选择器弹窗（仅默认取项目内第一个已批准片段插入）；[FaqEditorView.tsx](../../apps/admin-web/src/components/faqs/FaqEditorView.tsx) 完全无法借用复用内容；[SnippetEditorView.tsx](../../apps/admin-web/src/components/snippets/SnippetEditorView.tsx) 也未开放从其他片段插入；
3. **缺少事后解绑路径**：即便初始以「关联引用」插入，后续发现某篇文档情况特殊需要本地改写时，无法将既有 `snippetRef` 原地转换为普通可编辑块。

本规格确立**路线 A（一库双模式 + 事后一键解除关联）**：
- **默认「插入为可编辑内容（副本）」**：允许直接复用已有片段正文（优先取当前语种最新已批准修订，无已批准修订时回退使用当前草稿），以普通 KDoc 块展开落入当前编辑器，后续自由编辑、不建立引用依赖；
- **显式切换「作为关联引用插入（只读同步）」**：严格保持冻结规则 #1 与 [ADR-018](../adr/ADR-018-snippet-revisions-references.md) 语义（绑定同项目、同语种、精确已批准修订号，支持引用反查与显式升级）；
- **既有 `snippetRef` 支持原地「转为可编辑内容（解除关联 / Detach）」**：单步替换并原生支持 Undo，同时提供「查看源片段」直达入口；
- **全量覆盖三类编辑器**：Document、FAQ（仅副本模式）、Snippet 编辑器共用同一套选择器与展开管线。

---

## 2. 产品语义与规则矩阵

### 2.1 三类编辑器能力矩阵

| 编辑器 | 插入入口 | 默认模式：插入为可编辑内容（副本） | 显式模式：作为关联引用（`snippetRef`） | 画布/面板「转为可编辑内容」 | 特殊约束 |
| --- | --- | --- | --- | --- | --- |
| **Document 编辑器** (`DocumentEditor.tsx`) | `/` 斜杠菜单 & 块 `+` 菜单「复用内容 (Snippet)」 | 支持（默认选中） | 支持（需显式切换 + 源片段当前语种存在已批准修订） | 画布块头 + 右侧引用面板均支持 | 保持既有「升级到 #N」「切换修订」 |
| **FAQ 编辑器** (`FaqEditorView.tsx`) | `/` 斜杠菜单 & 块 `+` 菜单「复用内容 (Snippet)」 | 支持（唯一模式） | **不支持**（`FAQ_ANSWER_RESTRICTION` 保持不变，禁止 `snippetRef` 进入 FAQ schema） | 不适用（FAQ 不写 `snippetRef`） | 片段含 FAQ 不支持块时，选择器与插入后明确提示并执行确定性安全降级 |
| **Snippet 编辑器** (`SnippetEditorView.tsx`) | `/` 斜杠菜单 & 块 `+` 菜单「复用内容 (Snippet)」 | 支持（默认选中） | 支持（需显式切换 + 源片段当前语种存在已批准修订；与 [ADR-018](../adr/ADR-018-snippet-revisions-references.md) 嵌套引用一致） | 画布块头支持 | 选择器强制排除当前正在编辑的自身 `snippetId`（防直接自循环）；接入真实 `previewHost` 展开嵌套 `snippetRef` |

### 2.2 片段可见性与内容来源解析规则

选择器在当前 `projectId` 与当前编辑器 `locale` 下列出候选 Snippet，按以下规则确定可见性与正文来源：

1. **生命周期过滤**：
   - `lifecycle === "archived"` 的已归档片段**不出现在新建插入列表中**；
   - 已存在于消费文档中的历史归档片段 `snippetRef` 维持 [ADR-018](../adr/ADR-018-snippet-revisions-references.md) 可读不破坏，且仍允许在编辑态执行「转为可编辑内容（Detach）」（读取对应历史精确修订正文展开）。
2. **语种严格匹配（不回退）**：
   - 仅读取当前消费编辑器同 `locale` 的修订与草稿，不做跨语种静默回退；
   - 若某 Snippet 在当前 `locale` 既无已批准修订、也无草稿（`404`），则在列表中明确标示「当前语言暂无内容」且不可选中插入（或默认过滤并提供切换开关/空态说明，避免误插他语种正文）。
3. **「插入为可编辑内容（副本）」来源优先级**：
   - **优先取当前 `locale` 的最新已批准修订**（按 `approvedAt !== null` 的最大 `revision` 或批准指针，来源标签显示为 `已批准 #N`）；
   - **无已批准修订时，自动回退读取当前 `locale` 的 WorkingCopy 草稿**（来源标签显示为 `草稿（未批准）`）；
   - 该机制不绕过内容治理：副本落入消费文档/FAQ/Snippet 后成为普通可编辑块，最终发布仍严格受消费方自身的审校与批准流程保护。
4. **「作为关联引用插入（只读同步）」严格门禁**：
   - 仅当目标片段在当前 `locale` **存在已批准修订** 且 **当前编辑器允许关联引用**（非 FAQ）时，该选项才可启用；
   - 若当前选中片段仅有未批准草稿（无已批准修订），模式切换控件中「作为关联引用插入」保持可见但**禁用**，并附清晰说明：`该片段在当前语言尚未有已批准修订，仅支持插入为可编辑内容`；
   - 默认绑定当前 `locale` 最新已批准修订号（严格精确正整数，无浮动 `latest`）。
5. **只读/归档宿主约束**：
   - 当消费文档、FAQ 或 Snippet 当前处于只读态（无写权限 / 归档冻结 / 预览态）时，禁止触发插入、升级与解除关联操作。

---

## 3. KDoc 块展开、ID 重映射与受限块适配规范

为保证与 KDoc V1 稳定块 ID 契约（[ADR-001](../adr/ADR-001-kdoc-stable-contract.md)）及 `packages/kdoc-editor` 现有机制一致，在 `packages/kdoc-editor/src/core/` 新增独立纯函数模块（如 `snippetCopy.ts`），统一承接「插入副本」与「解除关联（Detach）」两类展开场景。

### 3.1 块 ID 与文内锚点重映射

1. **收集现有占用 ID**：扫描目标编辑器当前 `ProseMirrorNode` 文档全部块节点 `attrs.id`（解绑替换时排除待替换的单个 `snippetRef` 自身 ID 以外的所有 ID），构建 `usedIds: Set<string>`。
2. **全量重映射块 ID**：深度遍历源 Snippet KDoc 正文的所有块节点（含列表项、表格、Callout、Steps、Tabs、Details 等嵌套容器内块），为每个节点分配全新且不与 `usedIds` 冲突的 `newBlockId()`（`b_<shortId>`），记录 `idMap: Map<oldId, newId>`。
   - 绝对禁止直接复用源 Snippet 的原始 `blockId`（避免同一文档多次插入同一片段或不同片段间发生 `blockId` 冲突）。
3. **自引用锚点重映射**：遍历全部文本节点的 `link` mark，若 `attrs.href` 为 `#<oldId>` 且 `idMap.has(oldId)`，将其重写为 `#<idMap.get(oldId)>`；指向外部 URL、其他文档（`documentLink`）或未命中 `idMap` 的锚点保持原样不变。
4. **KDoc → Tiptap 校验**：通过 `@docfabric/kdoc-tiptap` 的 `kdocToTiptap` 完成规范转换；若源正文非法或为空数组，fail-closed 返回错误而不破坏当前文档。

### 3.2 嵌套 `snippetRef` 与受限 Schema 适配策略

| 宿主编辑器 | 源片段内的嵌套 `snippetRef` | 源片段内其他宿主不支持的块（如 FAQ 不支持的 `details` / `documentRef` / `apiRef` / `embed`） |
| --- | --- | --- |
| **Document / Snippet 编辑器**（全量 Schema） | **单层展开**：保留源片段内部的嵌套 `snippetRef` 节点（仅重映射其自身 `blockId`，保持原 `snippetId` 与 `revision`），不静默递归解绑深层合规引用 | 宿主全量支持，无损保留 |
| **FAQ 编辑器**（`FAQ_ANSWER_RESTRICTION`） | FAQ Schema 禁止 `snippetRef`：降级为中性提示段落或按可解析纯文本展开（默认：将无法写入的 `snippetRef` / `apiRef` / `documentRef` / `embed` 降级为可读说明段落，或对 `details` 保留其摘要标题与内部受支持子块展开为段落/列表），并产出结构化 `degradedKinds[]` 供 UI 提示 | 复用与 [`aiAuthoring.ts`](../../packages/kdoc-editor/src/core/aiAuthoring.ts) 同口径的 `schema.nodes[type]` 检查：容器块（如 `details`）优先保留 `summary` 段落 + 递归适配其子块，避免丢内容；纯原子不可写块降级为带可读说明的文本段落；空降级结果安全跳过 |

> **关键不变量**：降级后的结果在写入前必须能通过当前编辑器 `Schema` 与 `tiptapToKdoc` 往返校验；若片段展开后无任何可插入节点（例如全空段落），阻止插入并给出明确反馈。

### 3.3 插入与解除关联的编辑器事务语义

1. **`insertSnippetCopy(body: KDocDocument)`**：
   - 使用 `pendingInsertAnchor` 与 `pendingInsertForceAfter` 确定插入位置（与 `insertSnippetRef` / `insertDocumentRef` 完全一致）；
   - 先调用 `closeHistory(editor.state.tr)` 确保本次插入构成独立可撤销步；
   - 若当前锚点为空段落且 `!forceAfter`，原地替换为展开后的多块列表；否则插入到锚点块之后；
   - 事务提交后将光标稳妥定位到插入内容末尾并聚焦编辑器，触发正常 `onChange` 与脏态自动保存。
2. **`detachSnippetRef(blockId: string, body: KDocDocument)`**：
   - 在当前 `editor.state.doc` 中定位 `type === "snippetRef" && attrs.id === blockId` 的节点位置 `[pos, pos + node.nodeSize)`；
   - 调用 `closeHistory(editor.state.tr)` 后，在同一事务中用展开并重映射 ID 后的多块节点 `replaceWith(pos, pos + node.nodeSize, nodes)`；
   - 事务提交后聚焦编辑器、触发 `onChange`；用户按一次 `Cmd/Ctrl + Z` 即可完整还原回原 `snippetRef` 节点（含原 `blockId`、`snippetId`、`revision`）。

---

## 4. 界面、交互与无障碍规格

### 4.1 复用内容选择器弹窗（`SnippetPickerModal.tsx`）

复用 `@docfabric/ui`（`Button`、`Input`、`Badge` / `StatusBadge`）与 `ModalDialog`，参照 [`DocumentReferencePicker.tsx`](../../apps/admin-web/src/components/editor/DocumentReferencePicker.tsx) 的双栏/分步浏览体验与焦点管理规范：

- **布局结构（桌面双栏 / 移动端单栏折叠）**：
  - **顶部标题区**：「插入复用内容」+ 当前编辑语种徽标（如 `zh-CN`）。
  - **左侧列表栏**：
    - 搜索框（按片段标题 / ID 实时过滤，打开弹窗自动聚焦）；
    - 状态筛选胶囊（全部 / 已有批准修订 / 仅草稿，已归档默认排除）；
    - 片段列表项：展示片段名称、内容构成标签（复用 `snippetContentKinds`）、状态徽标（`已批准 #N` 或 `草稿`）、单行简短 ID 提示；无当前语种内容的条目以弱态不可选样式展示原因。
  - **右侧预览栏**：
    - 显示当前选中片段的标题、实际将采用的版本来源说明（`来源：已批准修订 #N` 或 `来源：当前草稿（未批准）`）；
    - 渲染真实的只读正文预览（复用 `SnippetBodyPreview` / `prepareKdocPreview` 共享渲染管线，支持图片与嵌套引用展示，做到所见即所得）；
    - 若当前为 FAQ 编辑器且检测到该片段包含需降级块（`degradedKinds.length > 0`），在预览区上方展示轻量提示条（`Alert` / 提示徽标），明确列出将被展开/降级的块类型。
  - **底部动作区**：
    - **插入模式控件**（仅当 `allowLinkedRef === true` 时展示；FAQ 模式固定为可编辑副本并附一行简短说明「FAQ 仅支持以可编辑副本插入」）：
      - 清晰的双选开关或复选框/分段控件：
        - 默认选中：**插入为可编辑内容**（副文案：拷贝正文到当前文档，可自由修改）
        - 显式切换：**作为关联引用插入**（副文案：锁定已批准修订 #N，只读同步；无已批准修订时置灰并显示不可用说明）
    - 主按钮文案随模式联动：「插入可编辑内容」 / 「插入关联引用」，搭配「取消」按钮。
- **状态与无障碍**：
  - 完整覆盖加载态、空态（项目中尚无可用片段，附引导文案）、网络/权限错误态（可重试）；
  - `Esc` 关闭并恢复焦点至触发点；列表支持键盘上下键或 Tab 选择与回车确认；明暗双主题与 `1440×900` / `390×844` 零水平溢出，`axe-core` 0 违规。

### 4.2 `snippetRef` 画布操作栏与右侧引用面板对称增强

1. **画布块头（[`SnippetRefNodeView`](../../packages/kdoc-editor/src/core/kdocRefNodeViews.ts)）**：
   - 保持 `.kdoc-snippet` 规范框架不变，**绝对不修改 `packages/kdoc-renderer` 的只读/发布渲染 HTML**；
   - 在编辑器**编辑态**（`editable === true`），头部条升级为左右布局：
     - 左：标签 `关联引用` + 源片段名称（从 `host.snippets` 或已解析摘要读取，加载失败回退 `片段`）+ `修订 #N`；
     - 右：轻量操作按钮组（`type="button"`，阻止事件冒泡避免误触选区）：
       - **「转为可编辑内容」**（`data-action="detach"`）：调用宿主/编辑器解绑回调，将当前 `snippetRef` 原地展开为普通可编辑块；若当前固定修订正文读取失败（不可用），按钮禁用并提示原因；
       - **「查看源片段」**（`data-action="open-source"`，若宿主提供 `onOpenSnippet`）：在新标签页打开对应片段编辑页（`#/project/<slug>/snippets?snippetId=<id>&locale=<locale>`），避免打断当前编辑与触发丢稿风险；
   - 在编辑器**只读态 / 预览态**（`editable === false`），隐藏所有写操作按钮，仅保留「引用内容」只读呈现。
2. **右侧「文档属性 → 引用」面板（[`DocumentEditor.tsx`](../../apps/admin-web/src/components/editor/DocumentEditor.tsx#L4512-L4547)）**：
   - 在 `snippetRef` 引用卡片操作行中，保留既有「升级到 #N」「切换修订」，新增：
     - **「转为可编辑内容」**（`data-testid="snippet-detach-${ref.blockId}"`）：拉取该 `snippetRef` 当前固定修订的正文后调用 `kdocRef.current.detachSnippetRef(ref.blockId, rev.body)`，并在顶部 notice 给出轻量反馈（如「已将关联引用转为可编辑内容，可按 Cmd/Ctrl+Z 撤销」）；
     - **「查看源片段」**（`data-testid="snippet-open-${ref.blockId}"`）：新标签页打开对应 Snippet 编辑页。

### 4.3 编辑器菜单与说明文案微调

- `packages/kdoc-editor/src/core/extensions.ts` 中 `insertKinds` 的 `snippetRef` 条目标签可由「复用片段 (Snippet)」统一为「复用内容 (Snippet)」（保持 key `"snippetRef"` 向后兼容既有调用方与测试，或在 FAQ 中通过同一触发通道进入选择器）。
- `apps/admin-web/src/components/faqs/FaqEditorView.tsx`：
  - `FAQ_INSERT_KINDS` 新增复用内容插入项；
  - 答案区说明文案由「支持文档同款内容块；暂不支持复用内容、文档摘录与 API 引用。」更新为「支持文档同款内容块与插入复用内容（可编辑副本）；暂不支持关联引用、文档摘录与 API 引用。」。
- `apps/admin-web/src/components/snippets/SnippetEditorView.tsx`：
  - `SNIPPET_INSERT_KINDS` 恢复复用内容插入入口，并接入 `SnippetPickerModal`（传入 `excludeSnippetId={snippetId}`）；
  - 为 `SnippetEditorSurface` 补齐真实的 `previewHost`（复用与 `DocumentEditor` 相同的 `snippetService` / `assetService` 读取能力），使嵌套 `snippetRef` 在 Snippet 编辑器中可以真实展开预览、查看源片段与一键解绑。

---

## 5. 不变量与红线（必须保持）

1. **零后端 / 零契约 / 零迁移**：不得改动 `api/openapi.yaml`、`packages/kdoc-schema/`、`packages/publication-schema/`、`packages/kdoc-renderer/`、`backend/`、`apps/site-renderer/`。
2. **关联引用语义零退化**：显式选择的关联引用仍严格遵循 [ADR-018](../adr/ADR-018-snippet-revisions-references.md) 与 2026-10-17 冻结规则 #1——固定同项目、同语种、精确正整数已批准修订，不引入浮动 `latest`，新批准 Snippet 绝不自动改写消费方草稿/修订/Publication。
3. **副本彻底独立**：以「可编辑内容」插入或「转为可编辑内容」解绑后，消费文档草稿中不得残留指向源 Snippet 的 `snippetRef`，保存后源 Snippet 的引用反查列表中相应减少该处引用；且全量新分配 `blockId`，不产生重复块 ID。
4. **FAQ Schema 隔离**：`FAQ_ANSWER_RESTRICTION` 继续禁止 `snippetRef` 节点进入 FAQ 正文，任何插入到 FAQ 的内容都必须以合法 FAQ KDoc 块形式落盘。
5. **UI 边界规范**：新增组件优先复用 `@docfabric/ui` 原语，通过 `apps/admin-web/scripts/check-ui-boundaries.mjs`、`admin-ui-migration-inventory.json` 与既有不变量单测。
