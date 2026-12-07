# 用户直报 2026-12-07（弹窗 header 说明文字收敛为 "?" 提示）

## 范围

用户截图直报：`AI 整篇文档处理`、`从其他语言 AI 译入`、`导入文档` 等弹窗在标题下方常驻一段说明文字，抬高 header。要求排查系统内同类弹窗，把 header 中的说明性文字改为标题旁 `?` 提示。

1. 新增共享模式 `apps/admin-web/src/components/patterns/DialogTitleWithHelp.tsx`：标题 + `?` 同一 flex 行，`?` 不进入 heading 元素；提示内容使用既有 `HelpTip`（Radix Tooltip，focus 即展开）。默认 `side="bottom"`。
2. 转换 53 处可见 header 说明（文案逐字保留）：
   - `ModalDialog` 调用方 20 处：`titleAction={<HelpTip … />}`，移除 `description`。
     覆盖 `DocumentAiModal`、`VariantTranslationModal`、`ImportSpaceWizardModal`、`ImportOverwriteModal`、`AddLocaleVariantModal`、`DuplicateDocumentModal`、`GenerateApiGuideModal`、`GenerateFaqDraftsModal`、`ContentConflictDialog`、`SpaceNodeModals`（4）、`SpaceWorkspaceView`（脏稿守卫）、`DeleteDocumentModal`（3）、`DeleteVariantModal`、`TrashConfirmDialogs`（批量彻底删除）、`FaqEditorView`（添加语言变体）。
   - 直接 `DialogHeader + DialogDescription` 33 处：改为 `DialogTitleWithHelp`。
     覆盖账号/成员/团队、项目与文档创建、FAQ 分类、API 定义与修订导入、站点创建/停用/入口/发布/回滚/主题/预览/导航、复用内容创建等。
3. 焦点行为：`packages/ui/src/components/dialog.tsx` 的 `DialogContent` 在 `onOpenAutoFocus` 中检测首个可 Tab 元素；若它是 `[data-dialog-help-tip]`，则跳过并聚焦下一个可操作元素。`HelpTip` trigger 增加 `data-dialog-help-tip="true"`。打开弹窗不会停在 `?` 上或自动展开提示；键盘 Tab / Shift+Tab 仍可到达 `?` 并展开。
4. 保留 `sr-only` description（`DrawingBoardModal`、`ProjectQuickSearch`）与 `ConfirmAction`（AlertDialog 确认框）的可见后果说明；Sheet 抽屉不在本次“弹窗”范围内，未改。
5. 登记产物：`DialogTitleWithHelp.tsx` 写入 `docs/design/admin-ui-migration-inventory.json`（`user-report-2026-12-07-dialog-help-tips`），`p2-t066` 边界计数 212 → 213。

## 非目标

- 未改任何业务逻辑、表单字段、提交/发布/权限规则、契约或 fixture。
- 未改 `ConfirmAction`（AlertDialog）确认框的可见 description；未改 Sheet/Drawer header、`dev/UiShowcasePage` 演示页与 `sr-only` 描述。
- 未新增文案，未改写原有说明语义。

## 验证

| 项目 | 结果 |
| --- | --- |
| `pnpm --dir apps/admin-web lint` | exit 0（prettier + tsc + `check-ui-boundaries`，213 TSX） |
| `pnpm --dir apps/admin-web test` | 725 pass / 0 fail |
| `pnpm --dir apps/admin-web build` | exit 0（仅既有 chunk > 500 kB 提示） |
| `pnpm --dir packages/ui lint && test` | lint exit 0；10 pass / 0 fail |
| 浏览器（vite dev 5174 `--force` + `?demo=fixture`，1440×900） | 导入文档、AI 整篇处理、AI 译入、添加语言变体、修改密码 header 均为单行标题 + `?`；打开后 `document.activeElement` 分别为文件选择、`重写 / 改写`、来源语言选择、English (en-US)、当前密码输入，均非 `?`；聚焦 `?` 时工具提示显示原文；截图见会话 artifacts。 |
