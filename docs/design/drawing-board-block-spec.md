# 画板内容块（`drawingBlock`）与私有设计器集成 — 功能规格（Spec）

- 状态：**Implemented / Acceptance Passed（2026-12-05，`P2-E27` 全批次收口）**——[ADR-064](../adr/ADR-064-drawing-board-block.md) 与三项产品决策已落地；`P2-T121`～`P2-T126` 全部 Done / `self_review_passed`，连续两轮真实隔离栈验收各 `58 checks / 0 fail / 0 unverified / 0 pageerror / axe 0 critical·serious`（[联合证据](../issues/evidence/P2-T126.md)）。
- 关联决策：[ADR-064](../adr/ADR-064-drawing-board-block.md)
- 实施计划：[drawing-board-block-plan.md](../plans/drawing-board-block-plan.md)
- 所属批次：`P2-E27`（[Phase 2 目录](../issues/phase-2/README.md#p2-e27)）

---

## 1. 目标、范围与非目标

### 1.1 目标
1. 在 DocFabric 富文本体系中引入专业级自由画板与语义图编排能力，底层由私有组件 `@drawing-board/designer`（Web Component `<drawing-board-designer>`）驱动。
2. 保持 KDoc 正文轻量与可读性，确保 `WorkingCopy` 自动保存性能、历史 `Revision` 严格不可变、`Cmd/Ctrl+Z` 撤销重做、结构化 Diff 对比、Publication 快照冻结与离线全格式导出（PDF/DOCX/EPUB/Markdown ZIP 往返）全链路闭环。
3. 将私有组件依赖严格收敛于管理端 `apps/admin-web`（编译后 Vendored Tarball 按需懒加载），保持 `site-renderer` 读者端、共享 `kdoc-renderer`、`kdoc-editor` 与后端零私有组件/无头浏览器依赖。

### 1.2 适用范围
- **实体范围（KDoc 通用基础块）**：与 `image`、`attachment`、`mathBlock`、`mermaidBlock` 保持一致，在 **Document（普通文档）**、**Snippet（可复用片段）** 与 **FAQ（常见问题答案）** 三类编辑器中统一开放 `drawingBlock`。
- **端侧覆盖**：
  - 管理端：`DocumentEditor`、`SnippetEditorView`、`FaqEditorView`、`RevisionReview`、`PreviewReader`、`KdocDiffView`；
  - 读者端：`site-renderer`（公开站、受限站及 SSG 静态导出）；
  - 后台引擎：Core API、Worker Publication 构建与孤儿清理、Transfer 导出/导入、Meilisearch 文本搜索投影、AI 写作/翻译结构保护与批注。

### 1.3 非目标（一期明确不做）
- ❌ **不集成 `@drawing-board/ai-plugin`**：避免与 DocFabric Phase 9 组织/项目级 AI 配置及零正文计量双轨冲突。
- ❌ **不接入外部业务模型树协调器**：向 `<drawing-board-designer>` 注入 `modelElements = []`，专注自由画板、内置图表模板与 Mermaid 一键转画板能力。
- ❌ **不新增项目级独立「画板库管理台账」页**：画板仅作为文档/片段/FAQ 块资产随内容生命周期管理，孤儿版本由 Worker 按保护期自动回收。
- ❌ **不在 KDoc 正文内嵌 `ViewSchema` 源 JSON**：KDoc 仅存 `(drawingId, version)` 指针及展示属性。

---

## 2. 领域模型与版本不可变语义

### 2.1 存储隔离（与 Project `assets` 素材库解耦）
画板数据使用项目级独立模型，不写入 `assets` / `asset_versions`，避免编辑草稿污染素材库或受 `image` 块无版本锁定的限制：
- **`drawings`**：项目级画板身份（`id` 采用 `drw_` 前缀、`project_id`、`title`、`current_version`、`created_by`、`created_at`、`updated_at`）。
- **`drawing_revisions`**：append-only 不可变快照，主键 `(drawing_id, version)`（`version = 1, 2, 3...`）。每次保存追加新版本，永不覆写历史版本。单版本绑定 RustFS 三产物：
  1. `schema_object_key`（`ViewSchema` JSON，≤ 4 MiB）：供再次打开工作台编辑；
  2. `svg_object_key`（经静态安全净化的独立 SVG，≤ 4 MiB）：供全端预览、读者端与 Typst/EPUB/MD 导出；
  3. `png_object_key`（可选浅色白底 PNG，≤ 8 MiB）：供 OOXML `.docx` 嵌入与 Typst 矢量失败兜底。
  同时在表内落盘 `width_px`、`height_px` 与 `extracted_text`（服务端从 `ViewSchema` 提取的纯文本标签摘要，≤ 32 KB）。
- **`drawing_content_references`**：由数据库触发器维护的引用账本，追踪 `document_working_copies`、`document_revisions`、`snippet_working_copies`、`snippet_revisions`、`faq_working_copies`、`faq_revisions` 与 `publications` 中实际引用的 `(drawing_id, version)`。

### 2.2 不可变性、Undo/Redo 与生命周期
1. **Revision 严格不可变**：文档 Revision 1 锁定 `(drw_123, version: 1)`；作者在 `WorkingCopy` 继续修改画板保存出 `version: 2`，Revision 1、已提审修订及既有线上 Publication 永远维持 `version: 1` 不变。
2. **编辑器 Undo / Redo**：编辑保存新版本后，工作台仅提交一条 ProseMirror Transaction 更新节点 `attrs.version`（及 `attrs.title`）。用户按 `Cmd/Ctrl+Z` 撤销即回退至上一 `version` 并立即重新渲染对应历史 SVG；`Cmd/Ctrl+Y` / `Cmd/Ctrl+Shift+Z` 重做可切回新版。
3. **跨文档复制 / Copy-on-Write**：
   - 同项目内复制文档、从 Snippet 拆解或跨文档粘贴 `drawingBlock` 时，直接复用不可变 `(drawingId, version)`，零存储放大；
   - 因版本只追加不篡改，复用后的各自编辑默认只推进 `version`（历史引用仍精确锁旧 `version`）；若需彻底隔离历史演进（例如跨文档各自独立迭代时避免 `current_version` 混用），可在编辑端或保存时显式按需创建新 `drawingId`（v1），具体行为以共享编辑服务封装为准（默认对同一文档内编辑追加 `version`，跨文档首次编辑 fork 新 `drawingId` 或维持单向追加均不破坏历史不可变性，推荐对不同 `sourceDocumentId` 的引用在保存时可选择追加或 fork，一期先采用统一追加版本 + 精确锁 `(drawingId, version)` 保不可变）。
4. **孤儿清理保护期**：仅当某个 `(drawingId, version)` 在 `drawing_content_references` 中引用计数为 `0` 且 `created_at` 距今超过 **24 小时**（防止用户编辑画板尚未点击保存文档草稿或频繁 Undo/Redo 时误删）才允许 Worker 物理清理其 RustFS 对象与行记录。

---

## 3. KDoc V1 `drawingBlock` 契约

在 [packages/kdoc-schema/schema.json](../../packages/kdoc-schema/schema.json) 的 `#/$defs/block` 新增封闭定义：

```json
"drawingBlock": {
  "type": "object",
  "properties": {
    "type": { "const": "drawingBlock" },
    "id": { "$ref": "#/$defs/id" },
    "attrs": {
      "type": "object",
      "properties": {
        "drawingId": { "$ref": "#/$defs/id" },
        "version": { "type": "integer", "minimum": 1, "maximum": 9007199254740991 },
        "title": { "type": "string", "maxLength": 200 },
        "width": { "type": "integer", "minimum": 1, "maximum": 2000 },
        "align": { "enum": ["left", "center", "right"] }
      },
      "required": ["drawingId", "version"],
      "additionalProperties": false
    }
  },
  "required": ["type", "id", "attrs"],
  "additionalProperties": false
}
```

- **插入约束（无空壳块）**：`/` 斜杠菜单（「画板」/「Drawing」）或顶部插入菜单触发时，**先打开画板工作台 Modal**；仅当用户完成绘制并点击「关闭」（工作台有实际修改时关闭即自动保存）且 Core API 返回 `201`（`(drawingId, version: 1)`）后，才向编辑器插入 `drawingBlock`；无实际修改直接关闭，或保存失败后显式选择「放弃更改并关闭」，则不插入任何节点。

---

## 4. 编辑器交互、工作台 Modal 与视觉状态

### 4.1 文内节点卡片（`drawingNodeView.ts`）
- **常态呈现**：渲染 `<figure class="kdoc-drawing" data-node="drawingBlock">`，内部以 `<div class="kdoc-drawing-surface"><img src="..." alt="..." /></div>` 呈现矢量 SVG（支持跟随 `width` 与 `align: left|center|right`），下方可选显示 `title` 标题；
- **暗黑模式适配**：因画板内部图元色值由 `ViewSchema` 明确指定（常见深色线条与文字），深色模式下 `.kdoc-drawing-surface` 提供高对比浅色画布托底圆角卡片，确保图元文字 100% 清晰可读；
- **悬浮/选中工具栏**（对齐 `imageNodeView` / `mermaidNodeView` 风格）：
  - 可编辑态：`编辑画板`（双击卡片亦可触发）、`放大查看`（Lightbox）、`左/中/右对齐`、`预设宽幅`（标准/加宽/原始，对应 `width`）、`下载 SVG`、`整块批注`；
  - 只读/审阅/归档态：隐藏 `编辑画板` 与修改布局按钮，保留 `放大查看`、`下载 SVG`（及审阅允许时的 `整块批注`）。
- **异常与加载态**：
  - 加载中显示带高度骨架屏；
  - `404` / 缺失 / 网络失败显示中性错误占位「画板内容不可用」（含无障碍 `role="img"` / 文本说明，可编辑态提供重试按钮，绝不暴露内部存储 key 或跨项目存在性）。

### 4.2 近似全屏画板工作台（`DrawingBoardModal.tsx`）
- **形态与尺寸**：基于 `@docfabric/ui` `Dialog` 原语（合规注册到 `docs/design/admin-ui-migration-inventory.json`），视口占满 `96vw × 94vh`（移动端自适应全屏）；
- **动态懒加载**：打开弹窗时才执行 `await import("@drawing-board/designer")`，期间显示居中 Loading 骨架，加载失败显示友好错误提示与重试；
- **组件初始化配置**：
  - `modelElements = []`；
  - 新建时 `viewSchema = null`，编辑已有版本时先拉取 `GET .../revisions/{v}/schema` 注入；
  - `config`：
    - `initialViewport: { fit: "content", maxScale: 1 }`（100% 下内容完整可见时以 100% 居中打开，仅当内容超出可视区时才缩放适配画布）；
    - `theme: { mode: currentAppearanceMode }`（与当前 DocFabric 亮/暗主题同步，仅作用于设计器 UI 外壳，不改画布输出颜色）；
    - `features`: `{ saveCommand: false, modeSwitch: false, themeToggle: false, decorationPalette: true, inspector: true, contextualToolbar: true, undoRedo: true, svgExport: true, pngExport: true, schemaExport: true, sourceEditor: true, svgImport: true, minimap: true }`；
- **顶部工作台栏**：单一 `关闭` 按钮与未保存变更徽标（「未保存」）；关闭即提交——有实际修改时先自动保存再关闭，无实际修改时直接关闭，不产生空修订或空画板块；
- **退出保护与焦点恢复**：
  - 监听组件 `schema-change` / `dirty-change` 事件记录 `isDirty`；`关闭`、`Esc`（非画板内部控件捕获时）与点击遮罩走同一路径：有修改则自动保存后关闭，无修改直接关闭。保存失败时保留弹窗与本地草稿并显示错误，同时在错误提示内提供「放弃更改并关闭」显式逃生口（二次确认后放弃），绝不静默丢失修改；
  - 关闭弹窗后将焦点精确恢复到触发编辑的画板卡片或按钮。
- **保存提交流程**：
  1. 使用 `prepareViewSchema` 校验当前 `viewSchema` 并序列化 JSON（校验 ≤ 4 MiB）；
  2. 调用 `designer.toSvg()` 生成标准独立 SVG；
  3. 调用 `svgToPngBlob(svg, { scale, backgroundColor: "#ffffff" })` 生成浅色导出用 PNG（根据 SVG `viewBox` 尺寸动态夹取 `scale = Math.min(2, 2400 / Math.max(width, height, 1))`，若极端大图光栅异常则降级为空 PNG、仅告警不阻断保存）；
  4. 调用 `createProjectDrawing`（新建）或 `createDrawingRevision`（编辑）写入后端；
  5. 拿到 `{ drawingId, version }` 后插入或更新 Tiptap 节点，随后关闭弹窗。

---

## 5. 权限矩阵、SVG 安全与读者端隔离

### 5.1 权限与生命周期矩阵

| 操作 | 无 Project 成员权限 / 跨项目 | `viewer` | `editor` | `reviewer` | `administrator` | Project 已归档 (`archived`) |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| 读取版本元数据 / SVG / Schema（管理端） | `404` | 允许 | 允许 | 允许 | 允许 | **只读允许** |
| 新建画板 (`POST .../drawings`) | `404` | `403 FORBIDDEN` | 允许 | 允许 | 允许 | `409 ARCHIVED` |
| 追加画板新版本 (`POST .../revisions`) | `404` | `403 FORBIDDEN` | 允许 | 允许 | 允许 | `409 ARCHIVED` |
| 编辑器/审阅 UI 操作 | — | 隐藏编辑入口，仅保留放大/下载 | 完整编辑 | 完整编辑 | 完整编辑 | 隐藏编辑入口，仅保留放大/下载 |
| 读者端访问（公开/受限站） | 公开站可匿名读；受限站无 Project `read` 返回 `401`/`403` | 只读冻结 SVG | 只读冻结 SVG | 只读冻结 SVG | 只读冻结 SVG | 既有线上站保留可读 |

### 5.2 SVG 强安全防线
1. **服务端入库校验**：
   - 使用完整 XML 流解析（复用 `svgDetected`）校验根元素必须为 `<svg>`，禁止截断或非 XML 内容；
   - 静态扫描拒绝 `<script`、任何 `on[a-z]+\s*=` 事件属性、`javascript:` / `vbscript:` / `data:text/html`、`http(s)://` 外部资源引用、`<foreignObject` 以及 CSS `@import`（保证离线容器安全且无 XSS 向量），违反返回 `422 DRAWING_SVG_UNSAFE`。
2. **HTTP 响应头隔离**：
   - `GET .../revisions/{version}/svg` 响应强制附带：
     - `Content-Type: image/svg+xml; charset=utf-8`
     - `X-Content-Type-Options: nosniff`
     - `Content-Security-Policy: sandbox`
     - `Cache-Control: private, max-age=31536000, immutable`
3. **渲染端零内联原则**：无论是 `kdoc-renderer`、`kdoc-editor` 还是 `site-renderer`，**严禁**使用 `innerHTML` 注入画板 SVG，必须全部使用 `<img src="..." alt="..." loading="lazy" />` 挂载。

---

## 6. 全链路联动规格

1. **Publication V3 冻结（Document / Snippet / FAQ）**：
   - 构建快照时，`publications.go` 与 `faq_publications.go` 扫描所有纳入站点的文档正文、展开后的 `snippetRef` 正文以及 FAQ 答案，收集全部 `drawingBlock` 的 `(drawingId, version)`；
   - 将引用记录写入 `bindings.drawings[]` 与顶层 `drawings[]`，Worker 在构建制品包时将对应版本的 `svg_object_key` 复制冻结到站点制品 `assets/drawings/<drawingId>-v<version>.svg` 并计算 `sha256`；
   - 若引用目标丢失（异常孤儿或跨项目非法 ID），构建期记录结构化告警并降级为中性占位，历史已激活制品与回滚 100% 不受影响。
2. **`site-renderer` 读者端**：
   - `lib/loader.ts` 校验并解析 Manifest V3 中的 `drawings[]`（未携带 `drawings` 的 V1/V2/旧 V3 清单正常兼容）；
   - 通过 `resolveDrawing(blockId, attrs)` 映射为站点同源静态路径（公开站 `/_pub/{hash}/assets/drawings/...`、受限站按会话鉴权路由或 Export SSG 本地相对路径）；
   - 点击画板支持 Reader 既有 Lightbox 放大查看（复用图片灯箱能力）；全程零 `@drawing-board/designer` 加载、零 Core API 访问。
3. **导入与导出（`backend/internal/transfer/`）**：
   - **Typst PDF**：嵌入 SVG 文件（`#image(...)`，当 SVG 解析异常时自动回退嵌入同版本 PNG），支持可选标题图注；
   - **OOXML `.docx`**：嵌入同版本预生成的 PNG 图片（无 PNG 时降级输出含标题的提示框并附导出告警）；
   - **EPUB / 单篇 Markdown**：打包 `.svg` 资源文件并输出 `![title](assets/drawings/<id>-v<n>.svg)`；
   - **Space Markdown ZIP 导出/导入往返**：导出 ZIP 在写入 `.svg` 的同时写入 `.drawing.json`（源 `ViewSchema`）并标注画板标记；导入到新 Space 时识别成对资源，自动调用画板落盘逻辑创建新 `drawingId`（`version: 1`）并绑定至新文档 `drawingBlock`。
4. **搜索、AI 与批注 / Diff**：
   - **搜索**：[backend/internal/search/text.go](../../backend/internal/search/text.go) 从画板版本元数据补充 `title` 与 `extracted_text` 进纯文本投影，使搜索架构图内的服务名/节点文字可命中所属文档或 FAQ；
   - **AI**：[backend/internal/ai/kdoc_translate.go](../../backend/internal/ai/kdoc_translate.go)、`kdoc_conv.go`、`kdoc_stream.go`、`cross_entity.go` 将 `drawingBlock` 纳入受保护非文本块，翻译变体原样保留 `(drawingId, version)`；
   - **划词批注**：[annotationAnchor.ts](../../packages/kdoc-editor/src/core/annotationAnchor.ts) 将 `drawingBlock` 加入 `BLOCK_ANCHOR_TYPES`，支持从块菜单发起 `kind: "block"` 整块批注；
   - **结构化 Diff（`KdocDiffView`）**：[diff.ts](../../packages/kdoc-editor/src/core/diff.ts) 与 [diffRender.ts](../../packages/kdoc-editor/src/core/diffRender.ts) 比对 `drawingId`、`version`、`title`、`width`、`align`，当版本变化时并排展示旧版 SVG 与新版 SVG。

---

## 7. 页面 × 状态验收矩阵

| 表面 | 适用状态 | 验收要点 |
| --- | --- | --- |
| **Document / Snippet / FAQ 编辑器** | 加载 / 空画布新建 / 编辑升级 / Undo-Redo / 冲突 `412` / 只读 / 归档 / 错误态 | 新建无改动关闭不留空块；保存后立即渲染 SVG；`Cmd+Z` 精准回退 `version`；`WorkingCopy` 保存遇 `412` 保留画板新版本引用不丢；只读/归档隐藏编辑按钮 |
| **画板工作台 Modal** | 懒加载中 / 加载失败 / 就绪 / 有修改关闭自动保存 / 保存失败放弃入口 / 保存提交中 / 明暗双主题 | 触发 5 个 DedicatedWorker（含 Mermaid 导入）无 404；单「关闭」动作自动保存且无实际修改不产生空修订；保存失败可显式放弃；`Esc` 与关闭后焦点恢复原卡片；`1440×900` & `390×844` 零溢出、`axe 0` |
| **Revision 审阅 & Diff 对比** | 历史修订只读 / `KdocDiffView` 并排对比 | 修订永远锁定历史 `version`，不受后续草稿改图影响；`v1 → v2` 并排显示差异图片 |
| **站点预览 & 读者端（公开/受限/SSG）** | 公开渲染 / 受限 401→登录→200→撤权 403 / 历史回滚 / 暗黑模式 | 网络面板零 `@drawing-board/designer` JS 与零 Core 请求；回滚旧版即时切换旧 SVG；暗黑模式浅色底托清晰可读；`axe 0` |
| **离线导出与导入往返** | 单篇 & 整库 Typst PDF / DOCX / EPUB / Space MD ZIP 往返 | PDF 为真矢量图形；DOCX 正确嵌图；ZIP 导入新 Space 后可再次打开画板二次编辑 |
