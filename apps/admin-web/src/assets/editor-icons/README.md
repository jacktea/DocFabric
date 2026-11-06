# Editor icon set

编辑器（气泡工具栏、表格工具栏、块手柄、菜单等）的全部图标都放在这里。

## 约定

- 一个图标一个 `.svg`，**文件名就是 `EditorIcon` 的 `name`**（kebab-case）。
- 画布统一 `viewBox="0 0 24 24"`，线宽 2，圆角端点/连接。
- 只用 `currentColor` 着色，不要写死 `fill`/`stroke` 颜色；需要显示“当前颜色”
  的图标（文字色、底色、边框）把该部分画成
  `stroke="var(--editor-icon-accent, currentColor)"`。
- 不要写 `width` / `height`，尺寸由 `EditorIcon` 的 `size` 控制。
- 不要在业务组件里内联 `<svg>`；新增图标 = 放入同名文件 + 在
  `components/editor/EditorIcon.tsx` 增加一行 import。

## 整体替换图标集

从 iconfont / Lucide / Tabler 等平台下载同名 SVG，覆盖本目录对应文件即可；
保持 viewBox 与 `currentColor` 约定，业务代码无需改动。仅当文件名变化时，
同步修改 `EditorIcon.tsx` 的 import。
