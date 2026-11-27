# 管理端工作区空间优化与布局密度规范（Admin Workspace Layout & Density Spec）

- 日期：2026-11-27
- 批次：`P2-E21`（`P2-T091`～`P2-T095`，Phase 2 退出后增补，零后端 / 零 OpenAPI 契约 / 零数据库迁移变更）
- 关联计划：[admin-workspace-layout-plan.md](../plans/admin-workspace-layout-plan.md)
- 关联规范：[decisions.md](decisions.md) · [space-unified-tree-spec.md](space-unified-tree-spec.md) · [admin-ui-system-spec.md](admin-ui-system-spec.md) · [STATE-ACCEPTANCE-MATRIX.md](STATE-ACCEPTANCE-MATRIX.md)

---

## 1. 背景与根因

在当前桌面主流视口（`1280×800`、`1440×900`）下，管理端文档编辑与多栏工作区存在三类叠加性空间挤压问题：

1. **横向多栏挤压**：`ProjectSidebar`（固定 `240px`、不可折叠）+ `SpaceTreePanel`（固定 `288px`、不可调宽、折叠不记忆）+ `EditorProperties`（`>= 1280px` 内联 `288px`）+ `.editor-page` 左右内边距（`104px`）。在 `1280px` 视口打开属性后，正文净宽跌至 **`360px`**（占屏宽 `28.1%`）；同时 `DocumentToc` 展开后宽 `228px` 且为 `position: fixed`，窄画布下直接压住正文右侧文字。
2. **纵向多层固定顶栏死区**：全局 `TopBar`（`56px`）+ 空间 `DetailHeader` 与 `DetailTabs`（外层 `overflow-hidden` 导致 `~160–200px` 永久吸顶）+ 编辑器 `editor-actionbar`（`42px`）+ 文档 `<header>`（多语言按钮条 + 状态行 + 标题 + 重复路径面包屑 `~180px`）。在 `800px` 高视口内首屏可用写作高度不足 `300px`。
3. **全局断点错位与多栏拥挤**：现有 `EditorProperties`、`AssetManagementView`、`SiteNavigationTab`、`ApiContractOperationsTab` 均以 `window.innerWidth === 1280px` 为内联展开断点，导致 `1280–1439px` 成为全站最拥挤区间；且现行编辑器「专注」模式仅隐藏属性栏，并未释放壳层空间；三类内容编辑器（Document / FAQ / Snippet）幅宽与动作条规格分裂。

---

## 2. 必须守住的产品与 UI 不变量

所有布局优化必须严格遵守以下既有冻结语义，不得以节省空间为由突破边界：

1. **隔离与纯导航不变量**：`ProjectSidebar` 绝对不包含 `OrgSwitcherPopover`，仅保留 `ProjectSwitcherPopover`；主侧栏保持纯导航定位，不出现持久创建 CTA；`OrgSidebar` 展开态保留「组织管理」分组文案。
2. **左树右编核心语义**：空间目录树保留单父级 `space_nodes` 操作、左上角目录树折叠开关原地锚定、切换文档/语言/页签时的 Dirty Guard 三选项（「保存并切换」/「放弃未保存修改并切换」/「取消」）、属性面板零 Collection 内容。
3. **语义组件与无障碍底线**：遵守 `@docfabric/ui`（shadcn）语义体系与 `apps/admin-web/scripts/check-ui-boundaries.mjs`；明暗双主题与 `axe-core` 保持 **0 违规**；所有抽屉/弹窗关闭后焦点正确返回触发器；图标态按钮必须提供可访问名称与 Tooltip。

---

## 3. 共享布局底座规范

### 3.1 统一偏好上下文（`LayoutPreferenceProvider`）

- 位置：`apps/admin-web/src/components/layout/layoutPreferences.tsx`
- 持久化键：`docfabric.admin.layout.v1`（`localStorage` 读写均须 `try/catch`，隐私模式安全降级为内存默认值）。
- 托管字段：
  - `sidebarCollapsed: boolean`（默认 `false`）
  - `autoCollapseSidebarInWorkspace: boolean`（默认 `true`）
  - `spaceTreeCollapsed: boolean`（默认 `false`）
  - `spaceTreeWidth: number`（默认 `256`，有效范围 `[200, 380]` px）
  - `editorWidthMode: "standard" | "wide" | "full"`（默认 `"standard"`）
  - `assetFolderCollapsed: boolean`（默认 `false`）
- 瞬态字段（不持久化，刷新或离开路由自动复位）：
  - `zenMode: boolean`（默认 `false`）
  - `workspaceSidebarOverride: "expanded" | "collapsed" | null`（用户在空间工作区内手动切换主侧栏时生效，离开空间工作区即清空并恢复用户全局 `sidebarCollapsed`）

### 3.2 容器净宽断点机制（`useContainerBreakpoint`）

- 位置：`apps/admin-web/src/components/layout/useContainerBreakpoint.ts`
- 使用 `ResizeObserver` 监听右侧工作区实际容器宽度，不再以 `window.innerWidth === 1280px` 作为内联 Inspector 的唯一依据。
- 统一阈值：`INLINE_INSPECTOR_MIN_WIDTH = 1120`（px）。
  - 工作区净宽 `< 1120px`：右侧属性/详情检查器一律以非模态/模态右侧抽屉（`Sheet`）渲染，**0px 挤压主画布**。
  - 工作区净宽 `>= 1120px`：允许内联停靠（`288px` / `w-72`）。
  - 无法取得容器 ref 时的回退媒体查询统一上调为 `(max-width: 1535px)`。

---

## 4. 模块级交互与视觉规格

### 4.1 主侧栏 Icon Rail 收起态（`ProjectSidebar` & `OrgSidebar`）

- **尺寸**：桌面常驻态（`>= 1024px`）展开保持 `w-60`（`240px`，Project）/ `w-64`（`256px`，Org），收起为 `w-14`（`56px`），过渡 `transition-[width] duration-150`；移动端 `NavigationDrawer` 内强制 `collapsed={false}`。
- **顶部切换器**：
  - `ProjectSidebar` 收起态仅居中渲染 `size-8` 项目 code 方块（`{currentProject.code}`），保留点击弹出 `ProjectSwitcherPopover`（`side="right"` / `align="start"`），悬停 `Tooltip` 显示「{项目名} · 切换项目」。
  - `OrgSidebar` 收起态仅居中渲染 `size-8` 组织双字缩写方块，多组织权限下可弹出 `OrgSwitcherPopover`。
- **导航项与分组**：
  - 每项居中渲染 `16px–18px` `ConsoleIcon`，保持左侧激活竖条 `before:bg-primary`、`aria-current="page"`、`aria-label={item.label}` 与 `data-testid="sidebar-nav-*"`。
  - 统一使用 `@docfabric/ui` `Tooltip`（`side="right"`）显示完整菜单名与可选实时计数（如「知识空间 · 4」）；收起态不渲染拥挤的数字胶囊。
  - 分组标题在收起态改为水平分割线 `<Separator className="mx-auto my-2 w-6" />`。
- **触发器与联动**：
  - 底部区域提供显式折叠切换按钮（`panel_left_close` / `panel_left_open`，`data-testid="sidebar-collapse-toggle"`），支持全局快捷键 `Cmd/Ctrl + \`（焦点位于 `<input>` / `<textarea>` / `[contenteditable]` 内时不拦截，避免干扰编辑）。
  - 进入「知识空间 → 文档工作区」（`activeRoute === "spaces" && activeSpaceId && spaceTab === "workspace"`）且 `autoCollapseSidebarInWorkspace === true` 时，自动展示为 Icon Rail；若用户手动展开则记录会话覆写，离开空间工作区后恢复原状。

### 4.2 空间工作台紧凑顶栏与可调宽目录树（`SpaceWorkspaceView` & `SpaceTreePanel`）

- **双态空间页头**（对 [space-unified-tree-spec.md](space-unified-tree-spec.md) §3.1 的正式增补）：
  - `activeTab === "workspace"` 时，折叠为 **单行紧凑空间栏（`h-11` / `44px`）**：
    - 左侧：`← 返回` 图标按钮（接入 Dirty Guard）+ 空间 `24px` 图标 + 空间名称（`<h1>` 截断，保持 `headingRef` 挂载）+ 活跃/已归档 `StatusBadge`。
    - 右侧：紧凑分段 Tab 切换（`文档工作区 (N)` / `概览` / `权限` / `设置` / `回收站 (N)`），切换全程走 `requestWithDirtyGuard` 与 `settingsLeaveCheck`。
    - 去除工作区态下与 `TopBar` 重复的面包屑及占用首屏的大段描述/统计/`CopyableId`。
  - `activeTab !== "workspace"`（概览 / 权限 / 设置 / 回收站）时，维持完整 `DetailHeader + DetailTabs` 展示全部空间元信息与 `CopyableId`。
- **可调宽目录树**（对 [space-unified-tree-spec.md](space-unified-tree-spec.md) §3.1 `272px` 固定宽度的正式增补）：
  - 桌面端左树默认 `256px`，在右缘提供 `4px` 视觉宽（`12px` 热区）拖拽分隔条（`role="separator"`、`aria-orientation="vertical"`、`aria-valuemin={200}`、`aria-valuemax={380}`、`aria-valuenow`、`tabIndex={0}`）。
  - 支持指针拖拽、双击复位 `256px`、键盘 `ArrowLeft`/`ArrowRight` 按 `16px` 步进调整；宽度与折叠状态均持久化至 `LayoutPreferenceProvider`。
  - 移动端 `< 1024px` `Sheet` 抽屉内保持 `w-full` 不受拖拽宽度影响。

### 4.3 编辑器属性抽屉、文档头部减负与 TOC 智能避让

- **属性面板 `EditorProperties`**：
  - 接入 `containerRef` 容器宽度判断（`< 1120px` 走右侧 `Sheet` 抽屉，不挤占画布；`>= 1120px` 允许内联停靠 `w-72`）。
- **文档头部单行收敛（`DocumentEditor`）**：
  - 将正文顶部冗长的多语言按钮条 + 状态行合并为单行紧凑元信息栏：左侧为紧凑**语言切换下拉菜单**（显示当前语种、编校态与批准修订号；展开项提供全部语种切换、单语种删除与「+ 添加语言」），中部展示草稿保存状态与修订基线，右侧保持 AI 文档操作入口；
  - 嵌入空间工作区（`embeddedInWorkspace`）时，移除正文内与 `TopBar`/左树重复的第三层路径面包屑，压缩 `<header>` 上下间距。
  - 属性面板中的「语言变体」区保留完整语言管理与「已删除语言」恢复/彻底删除能力。
- **浮动目录 `DocumentToc` 智能避让（`packages/kdoc-editor`）**：
  - 计算 `.editor-page` 右缘到 `.editor-canvas` 可视右缘的留白 `rightGutter`：
    - `rightGutter >= 244px`：允许外置展开贴右侧留白，零压字。
    - `rightGutter < 244px`：展开态标记 `data-toc-overlay="true"` 作为浮层展示，点击正文外部区域、点击标题完成跳转或按 `Esc` 均自动收起为轻量胶囊并恢复焦点。

### 4.4 真·专注模式（Zen Mode）、宽幅切换与三类编辑器对齐

- **真·专注模式（Zen Mode）**：
  - 快捷键 `Cmd/Ctrl + Shift + F`（编辑器或工作区激活时）或点击 `editor-actionbar` 中的「专注」按钮触发；
  - 开启时全链路隐藏 `TopBar`、`ProjectSidebar`、空间紧凑栏、`SpaceTreePanel`、`EditorProperties`，画布全屏展开，顶部仅保留 `40px` 轻量 `editor-actionbar` 与显眼「退出专注 (Esc)」按钮；
  - 按 `Esc`（无活跃弹窗/菜单/预览态时）、点击退出按钮、或路由/Tab 切换时自动复位 `zenMode = false`。
- **正文三档宽幅切换（`EditorWidthToggle`）**：
  - `standard`：`max-w-[924px]`（正文 `820px`）
  - `wide`：`max-w-[1184px]`（正文 `1080px`）
  - `full`：`max-w-none`（铺满可用画布）
  - 偏好持久化至 `LayoutPreferenceProvider`，切换时自动触发 `DocumentToc` 留白重算。
- **三类内容编辑器对齐（`DocumentEditor` / `FaqEditorView` / `SnippetEditorView`）**：
  - `FaqEditorView` 与 `SnippetEditorView` 接入统一的 `EditorWidthToggle`、真·专注模式与容器自适应 `EditorProperties`，统一 `editor-actionbar` 控件分区与视觉密度。

### 4.5 全站拥挤多栏与“胖页头”专项治理

1. **素材库（`AssetManagementView`）**：左侧文件夹栏（`w-52`）支持折叠与持久化；右侧 `console-inspector` 改为基于容器净宽（`< 1120px` 抽屉化）。
2. **站点导航编排（`SiteNavigationTab`）**：默认 3 栏改为 2 栏（导航树主区 + 右侧属性编辑），原左侧只读「可用内容」列表改为按需打开的侧抽屉（`Sheet`），导航树直接增加 `220px`。
3. **API 契约与 Schema 阅读（`ApiContractOperationsTab` / `ApiContractSchemasTab`）**：移除独立 `xl:w-56` Tag 侧栏，将搜索与 Tag 筛选合并到列表区顶部，3 栏变 2 栏（清单 `xl:w-72` + 宽阔详情区）。
4. **站点主题与模板（`SiteThemeTab`）**：调整 5 模板网格在 `1280px` 下的列数密度，并为右侧实时预览增加「放大预览（Dialog）」入口。
5. **项目中心与详情页头（`ProjectHub` / `PageHeader`）**：
   - `ProjectHub` 在非 `demo` 模式下隐藏全为「未提供」的占位统计栏；
   - `DetailHeader` 支持 `hideBreadcrumb?: boolean`，避免与 `TopBar` 产生三重重复面包屑。

---

## 5. 量化验收矩阵

| 视口 | 测试场景 | 预期最低标准 |
| :--- | :--- | :--- |
| `1280×800` | 空间文档工作区（默认态） | 主侧栏自动 `56px`，空间栏 `44px`，正文净宽 `>= 840px`，首屏固定顶栏总高 `<= 145px` |
| `1280×800` | 空间文档工作区（打开属性） | 属性以右侧抽屉渲染，正文净宽保持 `>= 840px`，关闭后焦点回到「属性」按钮 |
| `1280×800` | 真·专注模式 | `TopBar`/主侧栏/左树/空间栏/属性全部隐藏，净编辑高度 `>= 740px`，`Esc` 可退出 |
| `1440×900` | 宽幅/全宽切换 + TOC | 三档宽幅生效；窄留白时 TOC 浮层点击外侧/跳转自动收起 |
| `1280×800` | 素材库 / 站点导航 / API 契约 | 零水平滚动溢出，主列表/导航树/契约详情净宽 `>= 700px` |
| `390×844` | 移动端抽屉与响应式 | 侧栏抽屉保持完整展开态，左树抽屉 `w-full`，`axe-core` 0 违规 |
