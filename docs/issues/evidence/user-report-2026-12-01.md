# 用户直报 2026-12-01（导出弹窗 header / footer 说明收敛为 "?" 提示）

## 范围

用户截图直报：导出「知识空间 / 子树」弹窗顶部说明段与底部保留期说明占用垂直空间，改为标题旁与页脚的 "?" 图标提示。

1. 新增共享模式 `apps/admin-web/src/components/patterns/HelpTip.tsx`：`?` 幽灵图标按钮 + Radix Tooltip；按钮保留键盘焦点，焦点进入即显示提示（不依赖鼠标 hover），并由 Radix 把提示内容关联为按钮的可访问描述。
2. `ExportSpaceModal`：
   - header 移除常驻 `description`（「按当前账号实时可见权限裁剪导出范围…」），改为标题右侧 `?`，`side="bottom"`。
   - footer 移除常驻「导出制品存于隔离存储并保留 24 小时…」文案，改为左侧 `?`（默认向上弹出）。
   - 文案内容与原文逐字一致，未改导出语义、表单字段或提交逻辑。
3. `ModalDialog`（两个可选能力，向后兼容）：
   - `titleAction`：渲染在标题同一行但不进入 heading 元素，保持 dialog 可访问名称为纯标题（避免朗读成「导出知识空间 查看导出范围说明」）。
   - `initialFocusRef`：打开动画不再默认聚焦首个可 Tab 元素；导出弹窗显式聚焦首个格式单选（`export-space-format-pdf`），避免打开即自动聚焦 "?" 并弹出提示。
4. TSX 迁移清单登记 `HelpTip.tsx`（`docs/design/admin-ui-migration-inventory.json`，`user-report-2026-12-01`），`p2-t066` 边界断言同步 193 → 194。

## 非目标

- 未改其他 ModalDialog 调用方的 `description` 呈现。
- 未改导出契约、服务端、PDF 选项与 fixture 数据。

## 验证

| 项目 | 结果 |
| --- | --- |
| `pnpm --dir apps/admin-web lint` | exit 0（prettier + tsc + `check-ui-boundaries`，194 TSX） |
| `pnpm --dir apps/admin-web test` | 687 pass / 0 fail |
| `pnpm --dir apps/admin-web build` | exit 0（仅既有 chunk > 500 kB 提示） |
| 浏览器（vite dev 5173 + `?demo=fixture`） | 弹窗可访问名称 `导出知识空间`；打开后 `document.activeElement` 为 `export-space-format-pdf`，工具提示未自动展开；Shift+Tab 聚焦标题 `?` 时提示内容出现（`data-side=bottom`）；页脚 `?` 聚焦时提示 `data-side=top`；1440 宽与 390×844 截图检查标题行、页脚行无溢出 |
