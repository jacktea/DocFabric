# KDoc Editor Engine — 实施规格（Spec）

状态：**已落地（整改完成）**——步骤 0→5 均已执行并有 evidence（`docs/issues/evidence/kdoc-editor-step0～5.json`）；[tasks](tasks.md) 50/51 勾选，唯一未勾项为"纯逻辑测试暂留 admin-web（已改为导入引擎 core）"的有意保留（见 tasks.md 第 25 行注记）。
日期：2026-11-07 立项 · 2026-11-19 核定状态
授权来源：用户已批准四个决策点与步骤 0→5（见「已批准决策」）。

## 1. 背景与已核实事实

当前仓库存在两套编辑器外壳：

- 文档编辑器：[DocumentEditor.tsx](../../../apps/admin-web/src/components/editor/DocumentEditor.tsx) 中 `EditorWorkspace`（L464–约 L4199）内联实现块轨、块菜单、斜杠菜单、选区气泡、拖拽、上传、图片裁剪/灯箱、表格面板、预览模式。
- FAQ 编辑器：[FaqEditorView.tsx](../../../apps/admin-web/src/components/faqs/FaqEditorView.tsx) 中私有 `FaqEditorSurface`（L1715）、私有工具栏（L1833 `答案格式工具`）、私有预览实例 `FaqAnswerPreview`（L1867）。

已核实：

- 二者已共用扩展工厂 `createEditorExtensions` 与插入逻辑，但交互外壳未共用。
- 文档编辑器的内容级逻辑集中在 `apps/admin-web/src/editor/*`，仅少量模块依赖 admin-web 服务：
  - `imageDisplay.ts` → `AssetService`、`components/assets/assetPreview.ts`
  - `attachmentDisplay.ts` → `AssetService`、`AssetVersion`
  - `kdocPreview.ts` → `AssetService`、`EditorService`、`SnippetService`、`assetPreviews`
  - `imageNodeView.ts` → `assetPreviews`
  - `imageUpload.ts` → `CoreCreateAsset`
- `previewMode.ts` 读取 `window.location.hash`；`editorSession.ts`、`draftRecovery.ts` 绑定文档工作流。这些必须留在宿主。
- `EditorIcon.tsx` 使用 Vite 专有的 `?raw` SVG 导入（40 个图标），不能原样放进 `tsc` 构建包；需改为包内自包含的图标数据。
- `editor.css`（906 行）混有内容呈现和作者 chrome；内容呈现已通过 `@import "@docfabric/kdoc-renderer/styles.css"` 收敛。

## 2. 已批准决策（不可在本规格中更改）

1. 引擎位于 `packages/kdoc-editor`，独立 workspace 包，强制边界。
2. 内部分 `core`（框架无关：KDoc↔Tiptap、扩展/块注册、命令、限制、NodeView、样式）+ `react`（外壳：块轨、块菜单、选区气泡、斜杠菜单、拖拽、编辑/预览/差异模式切换）。
3. 差异先支持「当前草稿 vs 最近已批准修订」，但 diff 数据接口按任意两版 KDoc 设计。
4. 文档工作流 UI（提交/归档/历史/发布/构建）留在宿主；FAQ 草稿、Revision、审核/批准同样留在宿主。

补充约束：宿主与引擎只经 props/服务接口交互；引擎内禁止读取 `window.location.hash`，禁止直接依赖 admin-web 的 `EditorService`/`AssetService`。

## 3. 目标目录结构

```
packages/kdoc-editor/
  package.json                 # scripts: lint/format/build/test（toolchain 强制）
  tsconfig.json                # NodeNext + react-jsx + declaration + dist
  README.md                    # 引擎边界与对外 API
  src/
    index.ts                   # 只导出 KdocEditor + 公共类型
    core/
      index.ts
      services.ts              # 宿主服务接口（新增）
      assetPreviewStore.ts     # 从 admin-web assetPreview.ts 抽出（新增）
      extensions.ts            # 扩展/块注册/限制/保存边界
      blockInsert.ts
      blockTransform.ts
      insertAnchor.ts
      dragReorder.ts
      slashMenu.ts
      bubbleContext.ts
      blockFormat.ts
      blockLink.ts
      blockHighlight.ts
      border.ts
      color.ts
      tableDisplay.ts
      tableCommands.ts
      tableColumnResize.ts
      tableTextCommands.ts
      taskItem.ts
      imageResize.ts
      imageUpload.ts
      imageDisplay.ts
      attachmentDisplay.ts
      kdocPreview.ts
      kdocRefNodeViews.ts
      imageNodeView.ts
      attachmentNodeView.ts
      diff.ts                  # 任意两版 KDoc/Tiptap JSON 的结构 diff（新增）
      styles.css               # 作者 chrome + @import kdoc-renderer/styles.css
    react/
      index.ts
      KdocEditor.tsx           # 唯一外壳入口
      useKdocEditor.ts
      chrome/
        BlockRail.tsx          # 从 DocumentEditor 抽出的块轨 + 手柄 + 拖拽
        BlockMenu.tsx          # `+` 插入菜单 / 块操作菜单
        SlashMenu.tsx
        SelectionBubble.tsx
        UploadOverlay.tsx
        KdocDiffView.tsx
        TableGridPicker.tsx
        TableInsertGuide.tsx
        TablePopToolbar.tsx
        BorderPanel.tsx
        ColorPickerPanels.tsx
        ImageLightbox.tsx
        ImageCropModal.tsx
        EditorIcon.tsx         # 改为包内 SVG 数据，无 ?raw
        IconButton.tsx
        dialogA11y.ts
  tests/
    boundary.test.ts           # 边界断言（禁止 admin-web/hash 导入）
    core/*.test.ts             # 从 admin-web 迁入的纯逻辑测试
    react/*.test.ts            # 外壳纯逻辑测试（如需要）
```

宿主保留文件（不迁移）：

- `apps/admin-web/src/components/editor/DocumentEditor.tsx`（文档工作流 + 使用 `KdocEditor`）
- `apps/admin-web/src/components/faqs/FaqEditorView.tsx`（FAQ 工作流 + 使用 `KdocEditor`）
- `apps/admin-web/src/components/editor/DraftComparison.tsx`、`RevisionReview.tsx`、`revisionFullText.ts`
- `apps/admin-web/src/editor/editorSession.ts`、`draftRecovery.ts`、`previewMode.ts`

## 4. 引擎服务接口（core/services.ts）

引擎只依赖下列接口；宿主在 `DocumentEditor` / `FaqEditorView` 内用具体服务实现适配器。

```ts
export interface KdocAssetVersionContent {
  mediaType: string;
  byteSize?: number;
  content: string; // base64
}

export interface KdocAssetService {
  getAsset(assetId: string): Promise<{
    value: { name: string; defaultAltText: string; currentVersion: number };
  }>;
  getAssetVersion(
    assetId: string,
    version: number,
  ): Promise<{ mediaType: string; byteSize?: number }>;
  getAssetVersionContent(
    assetId: string,
    version: number,
  ): Promise<KdocAssetVersionContent>;
}

export interface KdocDocumentTitleResolver {
  getDocumentTitle(
    documentId: string,
    locale: string,
  ): Promise<{ title: string } | null>;
}

export interface KdocSnippetResolver {
  getSnippetRevision(
    snippetId: string,
    locale: string,
    revision: number,
  ): Promise<{
    body: { content: unknown[] };
  } | null>;
}

export interface KdocPreviewHost {
  locale: string;
  assetService: KdocAssetService;
  documentTitles: KdocDocumentTitleResolver;
  snippets: KdocSnippetResolver;
}

export interface KdocPreviewHostRef {
  current: KdocPreviewHost | null;
}

export interface KdocCreateAssetInput {
  name: string;
  mediaType: string;
  content: string; // base64
}

export interface KdocUploadService {
  createAsset(input: KdocCreateAssetInput): Promise<{
    assetId: string;
    assetVersion: number;
  }>;
}
```

改造点：

- `imageDisplay.ts`：`assetService: KdocAssetService`；移除对 `assetPreviews` 的直接导入，改为从 `assetPreviewStore.ts` 导出同一 `assetPreviews` 单例。
- `attachmentDisplay.ts`：同上；`downloadAssetContent(service: KdocAssetService, assetId)`。
- `kdocPreview.ts`：`KdocPreviewHost` 改为上面的接口；`DocumentRefNodeView` 调 `documentTitles.getDocumentTitle(documentId, locale)`。
- `kdocRefNodeViews.ts`：不再访问 `.value.variants`，只消费 `getDocumentTitle` 结果。
- `imageUpload.ts`：`CoreCreateAsset` 改为 `KdocCreateAssetInput`。
- `imageNodeView.ts`：导入包内 `assetPreviewStore.ts`。
- `assetPreviewStore.ts` 从 `components/assets/assetPreview.ts` 抽取 `isImageMediaType`、`base64ToBlob`、`createAssetPreviewStore`、`assetPreviews`。原 `assetPreview.ts` 改成 re-export，避免其它宿主界面出现第二份 objectURL 缓存。

## 5. KdocEditor 组件契约（react/KdocEditor.tsx）

对外唯一入口；宿主通过 props 决定能力、数据与回调。

```ts
export type KdocEditorMode = "edit" | "preview";

export interface KdocEditorProps {
  /** 已由宿主经 Adapter 转换的 Tiptap JSON。 */
  value: JSONContent;
  onChange?: (value: JSONContent) => void;
  editable?: boolean;
  mode?: KdocEditorMode;
  /** FAQ 等场景的受限块集合；缺省为文档全量。 */
  restriction?: EditorBlockRestriction;
  ariaLabel?: string;

  /** 显示期解析上下文（宿主创建稳定 ref）。 */
  imageDisplay: ImageDisplayRef;
  attachmentDisplay: AttachmentDisplayRef;
  attachmentActions?: { current: AttachmentActions | null };
  previewHost: KdocPreviewHostRef;

  /** 粘贴/拖入图片的直传入口；未接线时拦截文件粘贴。 */
  onImageFiles?: (files: File[]) => void;

  /** 允许的块插入种类（`+` 菜单与 `/` 菜单共用同一来源）。 */
  insertKinds?: readonly KdocInsertKind[];
  /** 外壳开关；FAQ 可关闭表格/裁剪等不适用能力。 */
  chrome?: {
    blockRail?: boolean;
    blockMenu?: boolean;
    slashMenu?: boolean;
    selectionBubble?: boolean;
    drag?: boolean;
    uploadOverlay?: boolean;
    imageLightbox?: boolean;
    imageCrop?: boolean;
  };

  /** 宿主选择器：引擎只发请求，不持有业务服务。 */
  onRequestImage?: (target: {
    blockId: string | null;
    assetId?: string;
  }) => void;
  onRequestAttachment?: (target: { blockId: string | null }) => void;
  onRequestDocumentRef?: (blockId: string) => void;
  onRequestSnippetRef?: (blockId: string) => void;
  onRequestLink?: (selection: { from: number; to: number }) => void;
  onPreviewImage?: (info: {
    assetId: string;
    altText?: string;
    blockId: string;
  }) => void;

  className?: string;
  /** 空文档提示文案（宿主 i18n）。 */
  emptyHint?: string;
}
```

渲染职责：

- `edit`：块轨/手柄、`+` 块菜单、斜杠菜单、选区气泡、拖拽、上传浮层、表格面板、图片裁剪/灯箱。
- `preview`：只读内容 + 图片灯箱；不渲染块轨/菜单/气泡。
- 文档标题、工作流按钮、属性面板、提交/归档/历史/对比弹窗全部由宿主在 `KdocEditor` 外部渲染。
- 引擎不读取 `window.location.hash`；预览模式由宿主传入 `mode`。

边界断言（`tests/boundary.test.ts`）：

- `src/core/**` 与 `src/react/**` 不得出现 `admin-web`、`../../services/`、`window.location.hash`。
- `src/index.ts` 只导出 `KdocEditor` 及公共类型；不得导出内部 chrome 组件。

## 6. 文档编辑器迁移（步骤 2）

从 `EditorWorkspace` 抽取以下内联区块，迁入 `react/chrome` 并由 `KdocEditor` 组装：

| 现有位置（DocumentEditor.tsx） | 去向 |
| --- | --- |
| L527–540 菜单/弹窗状态中的块插入、转换、上传、图片裁剪部分 | `KdocEditor` 内部状态 |
| L566–580 斜杠状态/锚点 | `SlashMenu` |
| L870–954 编辑器创建 | `KdocEditor` 内部 `useKdocEditor` |
| L1291–1293 块插入 | `core/blockInsert.ts` |
| L2266–2410 上下文/块工具栏 | `SelectionBubble` + `BlockMenu` |
| L2412–2564 `+` 插入菜单 | `BlockMenu` |
| L2565–2638 斜杠面板 | `SlashMenu` |
| L2639–2700 上传卡片 | `UploadOverlay` |
| L2881–3040 选区气泡 | `SelectionBubble` |
| L3127–3134 `editor-body` | `KdocEditor` |
| L4154–4198 图片灯箱 | `ImageLightbox` |

保留在宿主的 `EditorWorkspace`：

- L1850 `editor-actionbar`（保存/提交/归档/历史/对比/locale/collection）。
- L2061–2124 `editor-columns`、`editor-context`、`editor-canvas` 外层布局。
- L2128–2265 页面头部/标题输入。
- L3135+ `editor-properties`。
- L3716 对比弹窗、`DraftComparison`、`RevisionReview`。
- `editorSession` 的全部工作流调用。

宿主适配：

```tsx
<KdocEditor
  value={editorValue}
  onChange={setEditorValue}
  editable={s.writable && !previewMode}
  mode={previewMode ? "preview" : "edit"}
  imageDisplay={imageDisplay}
  attachmentDisplay={attachmentDisplay}
  attachmentActions={attachmentActionsRef}
  previewHost={previewHost}
  onImageFiles={(files) => startImageUploadsRef.current(files)}
  insertKinds={DOCUMENT_INSERT_KINDS}
  onRequestImage={openAssetPicker}
  onRequestAttachment={openAttachmentPicker}
  onRequestDocumentRef={openDocumentRefPicker}
  onRequestSnippetRef={openSnippetPicker}
  onRequestLink={openLinkDialog}
  onPreviewImage={setLightbox}
/>
```

不回归验收：文档编辑器加载/输入/斜杠插入/块拖拽/气泡格式/图片插入/预览切换/对比弹窗全部与迁移前一致；截图与 DOM 证据记录在 `docs/issues/evidence/`（仅本任务相关文件）。

## 7. FAQ 迁移（步骤 4）

`FaqEditorView.tsx` 改为使用 `<KdocEditor>`：

- 使用 `restriction={FAQ_ANSWER_RESTRICTION}`。
- `insertKinds={FAQ_INSERT_KINDS}`（由 `FAQ_ANSWER_RESTRICTION` 推导；2026-11-23 用户直报后与文档编辑器同一套可写块：标题/列表/任务列表/表格/Tabs/Steps/附件/分隔线；仍去掉 Snippet、文档段落摘录与 API 引用）。
- 保留 FAQ 自有：自动保存、Revision、提审/批准、`ExpectedRevision`、答案 `inline` 与 `body` 双字段、错误/加载状态。
- 删除干净：
  - `FaqEditorSurface`（L1715 起）
  - 私有工具栏（L1833–1856，`答案格式工具`）
  - `FaqAnswerPreview` 私有实例（L1867 起），预览统一走 `KdocEditor mode="preview"`
  - `toolbarApiRef` / `onEditorReady` 桥接与私有插入管线
  - FAQ 私有 `useKdocEditor` 调用
- 保留 `ImageLightbox` 由引擎提供；FAQ 侧只维护 `lightbox` 状态与 `onPreviewImage`。
- FAQ 图片插入继续调用 `imageDisplay.current.record.pin(blockId, assetId, assetVersion)`，位置在宿主 `onRequestImage` 的插入回调内。

业务语义不变式（必须测试/核对）：

- FAQ 保存不生成 Revision；提审固定精确 Revision；批准不发布。
- FAQ 不调用文档提交/归档接口。
- 受限块集合仍由 `FAQ_ANSWER_RESTRICTION` 强制；宿主传入的 `insertKinds` 不得放宽 restriction。

## 8. 差异视图（步骤 5）

`core/diff.ts`：

```ts
export type KdocChangeKind = "added" | "removed" | "changed" | "moved";

export interface KdocBlockChange {
  id: string;
  kind: KdocChangeKind;
  left?: JSONContent;
  right?: JSONContent;
}

/** 任意两版 Tiptap JSON / KDoc 块数组的结构 diff（按稳定块 ID）。 */
export function diffKdocBlocks(
  left: readonly JSONContent[],
  right: readonly JSONContent[],
): KdocBlockChange[];

/** 行级差异（长文本/属性变化时回退显示）。 */
export function lineDiff(left: string, right: string): DiffLine[] | null;
```

`react/chrome/KdocDiffView.tsx`：

```ts
export interface KdocDiffViewProps {
  left: { label: string; blocks: readonly JSONContent[] };
  right: { label: string; blocks: readonly JSONContent[] };
  emptyCopy?: string;
}
```

接线：

- 文档对比：宿主 `s.comparison?.draft.value.body` vs 当前 `s.draft.body`，交给 `KdocDiffView`；`DraftComparison` 的基准校验/复制/覆盖逻辑保留在宿主。
- FAQ 对比：当前草稿 `body` vs 最近已批准 Revision 的 `body`；宿主负责查询「最近已批准修订」，引擎只接收两版块数据。
- 该接口同时接受任意两版 KDoc，后续扩展任意 Revision 对比不改签名。

## 9. 验证矩阵

每步执行并记录命令、cwd、退出码、结果（写入 `docs/issues/evidence/kdoc-editor-<step>.json` 或 PR 描述；不新建无关文档）。

| 步骤 | 命令 | 通过标准 |
| --- | --- | --- |
| 0 | `pnpm --dir apps/admin-web lint` / `test` / `build` | 374 tests pass，build 成功（基线） |
| 1 | `pnpm --dir packages/kdoc-editor lint` / `test` / `build`；`pnpm --dir apps/admin-web lint` / `test` / `build` | 包构建成功；admin-web 无类型/测试回归 |
| 2 | 同上 + 浏览器：文档编辑器加载、输入、`/` 插入、图片插入后继续输入、预览切换、对比弹窗 | 无控制台错误；行为与基线一致；截图/DOM 证据 |
| 3 | `pnpm --dir packages/kdoc-editor lint` + `tests/boundary.test.ts` | 无 admin-web/hash 依赖 |
| 4 | admin-web 全量 test/build + FAQ 浏览器流程：编辑、插图、预览、保存、提审、批准、受限块 | FAQ 无私有工具栏/`FaqEditorSurface`；业务语义不变 |
| 5 | 包测试 + admin-web 测试 + 文档/FAQ 对比流程 | 任意两版 diff 正确；最近批准修订对比可用 |

浏览器入口：

- FAQ：`http://127.0.0.1:5199/#/project/airplm/faq?faqId=faq-sso-config&demo=fixture`
- 文档：`http://127.0.0.1:5199/#/project/project-airplm/documents?documentId=doc-1&locale=zh-CN&demo=editor`

## 10. 非目标

- 不改 KDoc schema、OpenAPI、后端、发布流程。
- 不引入协同、AI、Yjs。
- 不把文档提交/归档状态机复用到 FAQ。
- 不重写表格/图片/颜色算法，只迁移与解耦。
- 不修改与本任务无关的未提交改动；不 reset、不推送、不部署。

## 11. 风险与回退

| 风险 | 缓解 |
| --- | --- |
| 抽取外壳导致文档编辑器回归 | 先迁移纯逻辑与新包构建，再切换文档编辑器；逐步截图/DOM 对照；保留 `DocumentEditor` 的宿主逻辑不动 |
| `?raw` SVG 无法被 `tsc` 构建 | `EditorIcon` 改为包内 SVG 字符串表；保留同名 `EditorIconName` 类型 |
| admin-web 测试在包 dist 未构建时失败 | 先 `pnpm --dir packages/kdoc-editor build`，再跑 admin-web；测试迁移到包内后大部分测试不依赖 dist |
| 宿主服务适配遗漏 | `core/services.ts` 编译期强制；边界测试拦截 admin-web 导入 |
| FAQ 私有 UI 删除不彻底 | 步骤 4 后用 grep 断言 `FaqEditorSurface`/`答案格式工具`/`FaqAnswerPreview` 不再存在 |

## 12. 审批

请确认本规格后进入实施。批准后按 `tasks.md` 的步骤 0→5 执行，并在步骤 2、步骤 4 分别单独汇报，最终结论放在终止回复。
