# KDoc Editor Engine — 任务清单（Tasks）

对应规格：[spec.md](./spec.md)。执行顺序 0→5，每步结束后运行验证并记录命令/退出码/结果。

## 步骤 0 — 基线冻结

- [x] 记录 `git status --short`、当前分支、HEAD。
- [x] `pnpm --dir apps/admin-web lint`（预期 exit 0）。
- [x] `pnpm --dir apps/admin-web test`（预期 374 pass / 0 fail）。
- [x] `pnpm --dir apps/admin-web build`（预期 exit 0）。
- [x] 浏览器基线：文档编辑器加载/输入/插图/预览；FAQ 加载/输入/插图/预览。
- [x] 证据：`docs/issues/evidence/kdoc-editor-step0.json`（命令、cwd、exit code、结果）。

## 步骤 1 — 独立包 core 抽取

- [x] 新建 `packages/kdoc-editor/{package.json,tsconfig.json,README.md}`；scripts 必须包含 lint/format/build/test。
- [x] `pnpm install` 注册 workspace 包；在 `apps/admin-web/package.json` 增加 `"@docfabric/kdoc-editor": "workspace:*"`。
- [x] 新建 `src/core/services.ts`（spec §4 接口）。
- [x] 新建 `src/core/assetPreviewStore.ts`；`components/assets/assetPreview.ts` 改为 re-export。
- [x] 迁移以下模块到 `src/core/` 并修正导入：
  `extensions.ts`、`blockInsert.ts`、`blockTransform.ts`、`insertAnchor.ts`、`dragReorder.ts`、`slashMenu.ts`、`bubbleContext.ts`、`blockFormat.ts`、`blockLink.ts`、`blockHighlight.ts`、`border.ts`、`color.ts`、`tableDisplay.ts`、`tableCommands.ts`、`tableColumnResize.ts`、`tableTextCommands.ts`、`taskItem.ts`、`imageResize.ts`、`imageUpload.ts`、`imageDisplay.ts`、`attachmentDisplay.ts`、`kdocPreview.ts`、`kdocRefNodeViews.ts`、`imageNodeView.ts`、`attachmentNodeView.ts`。
- [x] 按 spec §4 替换服务类型；确认 `src/core` 无 admin-web 导入。
- [x] 迁移 `editor.css` 到 `src/core/styles.css`；宿主改为 `import "@docfabric/kdoc-editor/styles.css"`。
- [x] 新建 `src/core/index.ts` 导出全部公共 API。
- [ ] 将纯逻辑测试迁入 `packages/kdoc-editor/tests/core/`（border、color、table-display、text-format、table-text-format、task-list、callout-kind、slash-menu、bubble-context、drag-reorder、image-display、image-resize、attachment-card、insert-anchor、block-transform、kdoc-render-parity、block-insert、table-commands、image-upload、structure-quick-actions）。— 暂保留在 admin-web（已改为导入引擎 core），避免重复改动测试路径；包内新增 core 测试。
- [x] 更新 admin-web 对已迁移模块的导入（保留 `editorSession.ts`、`draftRecovery.ts`、`previewMode.ts`）。
- [x] 验证：`pnpm --dir packages/kdoc-editor lint && test && build`；`pnpm --dir apps/admin-web lint && test && build`。
- [x] 证据：`docs/issues/evidence/kdoc-editor-step1.json`。

## 步骤 2 — React 外壳抽取 + 文档编辑器切换

- [x] 新建 `src/react/useKdocEditor.ts`（从 admin-web 迁入）。
- [x] 新建 `src/react/chrome/` 组件：`BlockRail`、`BlockMenu`、`SlashMenu`、`SelectionBubble`、`UploadOverlay`、`TableGridPicker`、`TableInsertGuide`、`TablePopToolbar`、`BorderPanel`、`ColorPickerPanels`、`ImageLightbox`、`ImageCropModal`、`EditorIcon`、`IconButton`、`dialogA11y`。（外壳统一在 `KdocEditor.tsx` 内组装，未拆成独立文件）
- [x] `EditorIcon` 改为包内 SVG 字符串表，移除 `?raw` 导入；保持 `EditorIconName` 与被用图标一致。
- [x] 新建 `src/react/KdocEditor.tsx`（spec §5 契约），内部组装外壳并只经 props 交互。
- [x] 新建 `src/react/index.ts` 与 `src/index.ts`（只导出 `KdocEditor` + 公共类型）。
- [x] 修改 `DocumentEditor.tsx`：删除被迁移的内联 JSX/状态，保留工作流、标题、属性面板、弹窗；接入 `<KdocEditor>`。
- [x] 删除 admin-web 中被迁移的组件文件（避免第二套实现）。
- [x] 验证：包 lint/test/build；admin-web lint/test/build；浏览器文档编辑器全流程（spec §6 不回归验收）。
- [x] 证据：`docs/issues/evidence/kdoc-editor-step2.json` + 截图。
- [x] **单独汇报步骤 2 完成情况。**

## 步骤 3 — 引擎边界收口

- [x] 新增 `tests/boundary.test.ts`：扫描 `src/core`、`src/react`，禁止 `admin-web`、`../services/`、`window.location.hash`。
- [x] 全局 grep 确认引擎内无 `EditorService`/`AssetService` 具体类型、无 hash 读取。
- [x] 验证：包 lint/test/build；admin-web lint/test/build。
- [x] 证据：`docs/issues/evidence/kdoc-editor-step3.json`。

## 步骤 4 — FAQ 接入并删除私有外壳

- [x] `FaqEditorView.tsx` 接入 `<KdocEditor mode={...} restriction={FAQ_ANSWER_RESTRICTION} insertKinds={FAQ_INSERT_KINDS}>`。
- [x] 删除 `FaqEditorSurface`（L1715 起）。
- [x] 删除私有工具栏（L1833–1856，`答案格式工具`）。
- [x] 删除 `FaqAnswerPreview` 私有实例（L1867 起）；预览改用 `KdocEditor mode="preview"`。
- [x] 删除 `toolbarApiRef` / `onEditorReady` 桥接与私有插入/转换管线。
- [x] 宿主补 `onRequestImage/Attachment/DocumentRef/SnippetRef/Link` 适配；图片插入后保留 `record.pin`。
- [x] grep 断言：`FaqEditorSurface`、`答案格式工具`、`FaqAnswerPreview` 在 admin-web 中不再存在。
- [x] 验证：admin-web lint/test/build；FAQ 浏览器全流程（编辑/插图/预览/保存/提审/批准/受限块）；确认 FAQ 不调用文档提交接口。
- [x] 证据：`docs/issues/evidence/kdoc-editor-step4.json` + 截图。
- [x] **单独汇报步骤 4 完成情况。**

## 步骤 5 — 通用差异视图

- [x] 新建 `src/core/diff.ts`：`diffKdocBlocks`、`lineDiff`、`KdocBlockChange`。
- [x] 新建 `src/react/chrome/KdocDiffView.tsx`（任意两版块数组）。
- [x] 文档对比接线：`s.draft.body` vs `s.comparison?.draft.value.body`；保留宿主基准校验/复制/覆盖逻辑。
- [x] FAQ 对比接线：当前草稿 `body` vs 最近已批准 Revision `body`；宿主查询修订。
- [x] 验证：包测试（新增 diff 单测）；admin-web test/build；文档/FAQ 对比浏览器流程。
- [x] 证据：`docs/issues/evidence/kdoc-editor-step5.json`。

## 最终交付

- [x] 汇总每条命令、cwd、退出码、结果与未验证项。
- [x] 确认未 reset/推送/部署，未覆盖他人未提交修改。
- [x] 终止回复给出改动范围、验证结论、遗留项与后续建议。

## 验证命令速查

```bash
pnpm --dir packages/kdoc-editor lint
pnpm --dir packages/kdoc-editor test
pnpm --dir packages/kdoc-editor build

pnpm --dir apps/admin-web lint
pnpm --dir apps/admin-web test
pnpm --dir apps/admin-web build
```
