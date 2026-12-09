# 管理端统一 UI 体系 Spec

2026-11-17 立项 · **P2-E16（P2-T053～T067）已全部交付，Done / self_review_passed（2026-11-18）**；**2026-12-09 `P2-E30`（`P2-T138`～`P2-T143`）全站排版、槽位与硬守卫一致性收敛已全部交付收口（[P2-T143 证据](../issues/evidence/P2-T143.md)）**。关联 [ADR-051](../adr/ADR-051-admin-ui-system.md)、[实施计划](../plans/admin-ui-system-plan.md)、[一致性整改方案](../plans/ui-consistency-remediation-plan.md)、[验收矩阵](admin-ui-acceptance-matrix.md)、[版本快照](admin-ui-dependency-baseline.md)；交付证据见各 Issue Execution Record 与 evidence。

## 1. 目标与现状

目标：完整管理端采用基于 shadcn/ui 的统一组件与页面模式，提高复用、视觉一致性和可维护性；相关前端技术栈统一升级到最新稳定版本，保留所有已交付业务能力。

静态盘点基于 `f02fb411a9d2d9929c3b327ea73279a79344cea7`：`apps/admin-web/src` 共 101 个 TSX、50,281 行；原生 button/input/table 分别 612/135/25 处。数量用于覆盖盘点，不作为缺陷数或必须机械替换的数量。已有 `ThemeProvider/consoleThemes`、`ConsoleLayout`、`Select`、`OverlayDialog`、`DatePicker`；`f02fb41` 新增目录与日期控件属于必须保留的基线。管理端约 3,300 行的素材页和约 2,800 行文档编辑器需要按职责渐进拆分，禁止以此次迁移为由改写领域逻辑。

完整文件归属：[迁移清单](admin-ui-migration-inventory.json)。实施开始和清退时刷新清单，新增文件同样必须归属；不能只覆盖原型中的一级页面而遗漏弹层、选择器和设置子页。

## 2. 范围与非目标

覆盖登录/强制改密、Hub/组织/团队/身份、Project Shell/搜索/引导、文档/FAQ/Snippet、素材、Space/Collection/权限、API 定义、站点配置/发布、版本/设置、治理/分析、编辑器 chrome 与审阅/恢复。

正文编辑仍是 Tiptap/ProseMirror；长期格式仍是 KDoc，正文四表面渲染仍由 kdoc-renderer 负责。公开/受限 Reader 不改成 shadcn React 应用，只因共享工具链/样式变动做回归。Go、数据库、搜索、对象存储和 Astro 运行框架不在主动升级范围；共享 Node/TS/Prettier 影响的 workspace 必须兼容。API 及持久化合同零语义变更；发现真实合同缺口另立任务。

## 3. 版本与复现策略

用户明确要求最新稳定版本，采用[可核对版本快照](admin-ui-dependency-baseline.md)。T053 开工再次核对 stable/latest、发行时间、engine/peer、官方迁移说明，形成实施冻结表；不使用 canary/rc/beta/alpha，不执行无限期浮动的 latest 安装。后续任务沿用该冻结表；新引入组件依赖在所属任务首次引入时复核，若期间已有新的稳定版本，先更新冻结表并做相关兼容回归，不能悄然漂移。

升级包括 Node 最新稳定 LTS、pnpm、TypeScript、React/ReactDOM、Vite/plugin-react、Tailwind/@tailwindcss/vite、shadcn/Radix、已有 Tiptap 家族、UI 实际依赖、类型包、Prettier/Playwright 等。可选库按实际功能需要安装；不为“最新”引入未使用依赖。直接依赖精确版本、提交锁文件，workspace 同类版本一致；转依赖由锁文件固定，遇不兼容须记录冲突，不盲目 override 全依赖树。

Node strip-types、TS checkJs/声明生成、pnpm lockfile/安装脚本许可、Vite 插件/构建、Tailwind Preflight/类名扫描均是验收对象。T053 的冻结安装和独立 clean test/build 是前置门槛，不能把本机缓存产物当成可复现证据。

## 4. 组件和依赖架构

```text
admin-web ──→ @docfabric/ui ←── kdoc-editor 的 React chrome
   │                 │                    │
   └─业务状态/API     └─Radix/样式/交互     └─Tiptap/编辑事务
```

- `packages/ui/src/components`：基础控件；`src/lib`：类名组合等纯 UI 工具；`src/styles`：语义 token 接口。以上为待 T055 交付路径。
- `apps/admin-web/src/components/patterns`：页头、筛选栏、表单字段/动作、异步状态、分页、确认等管理端模式，待 T056 交付；不得塞入通用 UI 包。
- 业务服务、hooks、权限与路由继续由具体模块负责；必要拆分大组件时保留调用协议和状态机。
- UI 包不依赖 Core/client、admin、KDoc、renderer；不能产生 editor→admin 或 renderer→UI 反向依赖。React 为 peer，禁止重复运行时实例。
- shadcn `components.json` 在消费与共享 workspace 明确 alias/style/iconLibrary；使用 Radix base、非 RSC。包的 lint/test/build 和 exports 必须真实可执行，不用占位脚本。

## 5. 视觉与主题规范

继承 [P2-T046](../issues/phase-2/P2-T046.md) 的画布卡片流、1440px 最大容器、28px 主标题和默认深松绿，保留四主题/system/持久化。新组件不得默认覆盖为黑白主题或换一套信息架构。

| 维度 | 要求 |
| --- | --- |
| 色彩 | 原 console tokens 映射 primary/background/surface/foreground/muted/border/input/ring；补充 success/warning/danger/info 的背景、文字、边框语义；暗色有独立对比度 |
| 控件尺寸 | 标准 36px、紧凑 32px，用显式 size；触屏主要操作目标至少 44px；编辑器专用密度列出适用例外 |
| 变体 | primary/secondary/outline/ghost/destructive、loading/disabled/invalid/readOnly 由组件 API 表达；页面不覆写公共控件颜色高度 |
| 图标 | 普通控制台图标通过统一适配入口逐步收敛 Lucide；专用编辑器 SVG 保留清单；装饰图标隐藏于读屏，图标按钮有可访问名称 |
| 布局 | 间距/标题/分区/操作区/筛选和分页统一；列表保留有效横滚或详情，不挤压短标签；布局可继续 Tailwind |
| 主题作用域 | 单一主题 Provider；Portal/Drawer/Tooltip/Toast 同主题；管理端样式不能污染 KDoc 正文和 Site Theme preview |

### 5.1 弹窗（Dialog / AlertDialog）版式与比例规范

统一由 `@docfabric/ui` 的 `DialogContent`（`size` + `layout`）、`DialogHeader`、`DialogBody`、`DialogFooter` 以及编辑器内部 `EditorDialog` 承载，禁止各业务组件继续自行 `p-0` 拼接不同尺寸/边距/边框的头尾：

1. **宽度按内容体量分档（`size`）**：
   - `sm`（`sm:max-w-sm`，`384px`）：单/双短输入的轻量操作（如编辑器「插入链接」、重命名）。
   - `md`（`sm:max-w-md`，`448px`）：轻量表单或确认（2–4 字段，如新建知识空间、新建团队、修改密码、编辑版本、单步审阅确认）。
   - `lg`（`sm:max-w-lg`，`512px`，默认）：标准业务表单与引用选择器（新建项目、新建文档、新建 FAQ、新建站点、添加成员、文档/跨站引用选择器）。
   - `xl`（`sm:max-w-xl`，`576px`）：带诊断或状态明细的运维/清理弹窗（如清理未使用素材）。
   - `2xl`（`sm:max-w-2xl`，`672px`）：筛选列表、素材选择器、图片裁剪、修订历史清单。
   - `3xl`（`sm:max-w-3xl`，`768px`）与 `4xl`（`sm:max-w-5xl`，`1024px`）：多步骤导入预解析、双栏保存冲突与修订 Diff 比较。
2. **标准分栏式（`layout="panel"`，所有带 Title / Body / Footer 的业务弹窗默认）**：
   - **外壳**：`flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0`；若 `<form>` 同时包裹正文与页脚，`<form>` 须为 `flex min-h-0 flex-1 flex-col overflow-hidden`，保证 Header 固定、Body 独立滚动、Footer 固定贴底。
   - **Header（通栏 `border-b border-border`）**：`px-6 py-4 pr-12 text-left shrink-0`；`DialogTitle` 固定 `text-base leading-snug font-semibold`（`16px`），`DialogDescription` 固定 `text-[13px] leading-relaxed text-muted-foreground`（`13px`）。关闭按钮唯一形态为右上角 `top-3 right-4` 无边框 `ghost` `size-8`（`32×32px`）图标按钮，禁止在 Header 放置带边框的 `outline` 方框关闭按钮。
   - **Body（`DialogBody`）**：`min-h-0 flex-1 overflow-y-auto px-6 py-5 space-y-4`，水平与头尾严格对齐 `24px`，垂直留白略大于头尾；表单字段标签统一 `13px`（与 `Input`/`Textarea`/`Select` 的 `13px`、`h-9` 一致），辅助说明 `12px`（`text-xs`），避免 `12px` 标签配 `13px` 输入框或 `10px`/`11px` 碎字倒挂。
   - **Footer（通栏 `border-t border-border`）**：`bg-muted/20 px-6 py-3.5 shrink-0`；**按钮统一默认 `size="default"`（`h-9` / `36px`）**，与正文输入框等高，禁止缩水为 `size="sm"`（`32px`）或 `size="xs"`（`24px`）；常规顺序为左「取消（`outline`）」右「主操作（`default` / `destructive`）」，带左侧辅助提示时使用 `sm:justify-between`。
3. **流式无分割线（`layout="default"`，用于 `AlertDialog` / `ConfirmAction` 及无独立滚动正文的极简短确认）**：
   - 保持 `p-6 gap-4`，头/体/尾之间不添加半截悬空的 `border-t` / `border-b` 分割线；Footer 按钮同样为 `36px`。
4. **专用全屏/媒体浮层例外**：`ImageLightbox`、`AssetViewer`、`ImageCropModal` 及窄屏 `ProjectQuickSearch` 保留其全屏画布/搜索框专属布局，但遵循统一主题令牌与焦点/Esc 规范。

### 5.2 表格（Table / DataTable）行内操作按钮与交互规范

管理端表格（含 `DataTable`、`TanStackDataTable` 与静态 `Table`）的行内操作统一遵循本节规范；新开发表格直接执行，既有表格均按本节统一视觉与交互语言。

1. **列位置、对齐与空态**：
   - **固定最末列与右对齐**：操作列统一置于表格最末列，列定义使用 `id: "actions"`、`header: "操作"`、`align: "right"`，单元格 `whitespace-nowrap`。禁止左对齐或穿插于数据列之间。
   - **容器与间距**：行内按钮容器统一使用 `inline-flex items-center justify-end gap-1.5 whitespace-nowrap`；复合子组件（如 `OpenLiveSiteButton` 的 `compact` 行内模式）亦必须保持 `inline-flex shrink-0 flex-nowrap items-center whitespace-nowrap`，禁止折行导致操作列上下错位。
   - **操作列只放操作**：不得把纯状态说明（如「已默认」）与可点击按钮并排混放；当某行当前无任何可执行操作时，统一输出中性占位 `<span className="text-xs text-muted-foreground">—</span>`。

2. **按钮尺寸与统一变体（禁止跨表混用）**：
   - **行内统一 `xs` 档（`24px` 高，`12px` 字号）**：带文案按钮使用 `@docfabric/ui` `Button` `size="xs"`（`h-6`），纯图标按钮使用 `size="icon-xs"`（`24×24px`）。禁止在同一表格或相邻模块混用 `size="sm"`（`32px`）或 `min-h-8`。
   - **带文案按钮唯一视觉变体 `outline`**：表格内所有平铺的带文案按钮（无论是纯文字还是文字+图标）**统一使用 `variant="outline"`**，保证边界清晰、在所有列表中视觉一致，并与普通单元格文本区分开；**禁止**在表格操作列内混用无边框 `ghost` 文字按钮或 `link` 按钮（`variant="link"` 仅用于第一列主名称跳转）。
   - **纯图标按钮唯一视觉变体 `ghost`**：表格内所有纯图标按钮（`more_horiz` 更多菜单、极少数单快捷图标）**统一使用 `variant="ghost"`** + `size="icon-xs"`，形成明确的主次对比。
   - **图标尺寸**：`xs` / `icon-xs` 内操作图标统一 `size={12}`；`more_horiz` 触发器统一 `size={14}`；`DropdownMenuItem` 内图标统一 `size={14}`。禁止在 `icon-xs`（`24×24px`）内传入 `size={15}` / `size={16}` 撑满按钮。
   - **禁止页面覆写样式**：唯一行内破坏性操作（仅限无溢出菜单时）由 `TableRowActions` `tone="destructive"` 统一承载语义破坏色边框与悬停态，业务页面不得自写自定义边框或 `hover:underline`。

3. **三种按钮样式的分类与使用边界**：

   | 按钮样式 | 适用场景 | 组件变体（`variant`） | 图标与文案约定 |
   | --- | --- | --- | --- |
   | **纯文字（默认）** | 绝大多数站内常规操作（2–4 字，如 `打开`、`编辑`、`提交审核`、`立即审核`、`打开工作区`、`打开站点`、`打开详情`、`修改角色`、`变更角色`、`设为默认`、`查看详情`） | 统一 `outline` + `size="xs"`（唯一行内危险操作且无更多菜单时加 `tone="destructive"`） | **站内导航/CRUD 操作一律不加装饰箭头**，保持简洁纯文字。操作列内**禁止**使用 `variant="link"` |
   | **文字 + 图标** | 严格收敛为两类明确语义：① **新开外部标签页链接**（如 `访问真实站点`）；② **带独立工具动作隐喻的操作**（如 `导出`、`下载`、`复制`、`loading` 提交中） | 统一 `outline` + `size="xs"` | **方向固定**：动作/工具类图标居左（如 `download`、`content_copy`、`loading`）；新开外部链接图标居右（仅限 `open_in_new` `↗`，不得与站内操作混用 `arrow_forward` `→`）。禁止左右混放 |
   | **纯图标** | 严格收敛为两类：①「更多操作」溢出菜单触发器；② 极少数高识别度快捷入口（仅限 `settings`、`visibility`、`content_copy`） | 统一 `ghost` + `size="icon-xs"` | 「更多操作」唯一使用 `<ConsoleIcon name="more_horiz" size={14} />`，**禁止**使用文本字符 `…` 或混用 `more_vert`。所有纯图标按钮**必须**有含实体名称的 `aria-label`（如 `更多操作：AirPLM`），快捷入口须配 `Tooltip`（禁止仅靠原生 `title`） |

4. **操作数量上限与「更多（DropdownMenu）」收起规则**：
   - **2 + 1 上限**：每行直接平铺的可点击按钮**最多 2 个**（不含最右侧的「更多」触发器），第 3 个及以上低频、辅助或破坏性操作一律收进右侧 `DropdownMenu`。复合控件（如 `OpenLiveSiteButton compact`）在表格行内只占 1 个主按钮位，像「复制站点链接」等辅助操作同步收敛进「更多」菜单，避免出现多按钮拥挤或换行错位。
   - **从左到右顺序**：① 高频主操作 / 外部访问操作 → ② 次高频业务操作（最多 1 个）→ ③ `DropdownMenu` 触发器（永远固定在最右端）。
   - **溢出菜单规范**：使用 `DropdownMenuContent align="end"`；菜单内图标统一居左 `size={14}`（同一菜单内全有或全无图标）；不可逆/高风险操作（删除、移除授权、撤销、停用、释放）置于菜单底部，上方加 `<DropdownMenuSeparator />` 并使用 `<DropdownMenuItem variant="destructive">`。

5. **操作交互方式规范**：
   - **常驻可见，禁止 Hover 才显示**：行内操作按钮默认常驻可见，禁止隐藏至鼠标悬停才出现，确保键盘 Tab 遍历、触屏操作与视觉扫描可达。
   - **行点击 vs 按钮点击隔离**：列表默认不绑定 `<tr>` 点击，统一由第一列标题链接（`variant="link"`）或操作列按钮触发导航。仅在 Master-Detail 类表格明确需要整行点击时，必须同时满足：① 第一列保留真实 `<button>`/`Button` 作为键盘与读屏入口，`<tr>` 不得添加 `role="button"`（避免 `nested-interactive`）；② 操作列内所有按钮与菜单触发器必须 `onClick={(e) => e.stopPropagation()}` 阻止冒泡。
   - **异步忙碌与防重入**：行内直接发起请求的操作（如 `设为默认`、`启用/停用`）必须通过 `Button` 的 `loading` / `loadingText` / `disabled` 锁定当前行互斥操作，防止重复提交；失败时保留上下文并给出明确错误提示。
   - **破坏性操作与二次确认**：删除、移除、撤销、停用、释放等不可逆或高风险动作禁止点击即执行，统一经 `ConfirmAction`（`AlertDialog`，默认焦点在「取消」、`confirmVariant="destructive"`）或带校验的业务 `ModalDialog` 确认。
   - **禁用态原因可见**：因权限、归档或前置条件不可用时，使用 `disabled` 并在按钮外包裹无障碍说明 / `Tooltip`（或于菜单禁用项旁展示简短原因），不静默失效，也不单独依赖鼠标悬停才可见的原生 `title`。
   - **弹窗/菜单焦点恢复**：从行内按钮或 `DropdownMenuItem` 打开 `Dialog` / `AlertDialog` 后，关闭浮层时通过 `OverlayFocusRestorer` 或 `onCloseAutoFocus` 恢复焦点至原按钮；若入口在已关闭的 `DropdownMenuItem` 内，焦点回落至该行的 `more_horiz` 触发按钮。
   - **窄屏与触屏适配（U06）**：桌面端保持 `xs` 紧凑密度；窄屏下依赖 `DataTable` 外层 `overflow-x-auto` 保持横向可滚动、禁止挤压按钮文字成竖排，并确保行的主要导航动作在第一列标题按钮或详情页中可按 `>= 32px` / `44px` 目标触达。

新增设计只规定组件表达，冻结的双栏冲突差异、桌面原位顶部搜索、组织/项目导航边界不改变。任何主要交互变化须单独记录依据与影响。

## 6. 必须交付的组件与模式

基础：Button、Input、Textarea、Label/Field、Checkbox、RadioGroup、Switch、Select/Combobox、Dialog/AlertDialog、Sheet、Popover、DropdownMenu、Tooltip、Tabs、Badge、Card、Separator、ScrollArea、Table、Pagination、Skeleton、Alert、Progress、Calendar/DatePicker、Toast。

复合：PageHeader/Section、FilterToolbar、FormField/FormActions、AsyncState（loading/empty/no-results/error/unauthorized）、StatusBadge、PaginationBar、ConfirmAction。复杂表格按需用 TanStack adapter，但服务端 cursor/权限/排序规则不改，禁止把当前页当全量做排序或汇总。

不强制新增表单状态库；校验、ETag、数据请求保持既有业务层。日期允许清空、键盘输入/选择和明确的格式/时区语义，不改变后端 UTC 日界。组件示例必须展示所有可用 variants、主题、错误/禁用/loading 和嵌套弹层。

## 7. 交互和产品语义保护

- 标签、错误和描述有可访问关联；错误通过 live region 适度播报。焦点可见、Tab 顺序、Esc/点击遮罩关闭规则、嵌套弹层和关闭后恢复焦点均实测。脏表单与危险动作不能因默认 dismiss 行为丢数据。
- 异步按钮防重复；失败保留输入。Dialog 内 Select/Popover 的 Portal、scroll lock、z-index、读屏背景隔离不得互相冲突。
- 编辑器测试中文 IME、选区保存/恢复、undo/redo、slash/bubble、表格拖拽、目录、链接 occurrence；不能因重挂载丢草稿或历史。
- Organization/Project、Space/Site 分离，四角色及授权掩码不变。Collection 不产生 ACL/发布导航。默认版本仅影响后续新建。
- 保存不生成 Revision，审核固定精确 Revision，批准不发布；API 不进入文档审核状态机。Snippet/Asset 固定版本、升级只改草稿；归档冻结新编辑/构建且保留线上。
- Build/Activate 分离、风险确认、Locale 默认告警隐藏、历史制品回滚、精确候选/过期预检/幂等并发全部保持。
- 管理搜索按 Project/Space 权限全编校状态，Reader 只查当前 Active Publication；禁止隐藏标题/计数泄露。Analytics 10 项规则不调整。

## 8. 迁移与清退

依次完成工具链 → Tailwind 4 → 共享基础 → 两个真实样板 → 各模块 → 编辑器/审阅 → 清退 → 联合验收。样板是实现验收门槛，不是重新讨论是否全面迁移；最终全部范围必须覆盖。

允许短期在 `common` 保留旧 API 适配器，每个记录消费者和清退 Issue。新代码一律用新组件；T066 删除旧控件、自维护焦点锁定、过渡 CSS 别名和无用依赖。保留原生 file input/contenteditable/第三方 node view 等有理由的白名单，不机械追求零 HTML 标签。

原有源码字符串断言若与实现绑定可迁为行为测试，但原安全/权限/语义断言必须保留；不通过弱化断言换取测试通过。每个模块将真实测试脚本及结果挂到文件清单和 U 矩阵。

## 9. 完成定义和回退

[U01–U12](admin-ui-acceptance-matrix.md) 是共同验收；模块 Issue 的专项标准叠加，并自 `P2-T058` 起按验收矩阵的**三层验证策略**执行：常规业务模块（`T058`～`T062`）聚焦受影响前端包 lint/test/build 与本模块 Chromium 核心/权限/axe 增量回归；高风险跨包/编辑器/发布模块（`T063`～`T065`）补充领域与 WebKit/KDoc 必测项；全局根六项、干净冻结重装、`core:integration`、全跨浏览器矩阵与性能基线对比集中在 `T066`（静态收口）与 `T067`（最终冻结候选联合验收）一次性完整执行，才可 T067 Done。

T053 保留升级前旧主干和升级后工具链两份基线。构建 JS/CSS gzip 相对对应 T053 基线增幅超过 10%，或相同数据/设备至少 5 次采样的交互中位数退化超过 15%，必须定位、优化或明确记录评审认可的原因，不能静默放行；这是回归触发阈值，不声称已达到性能指标。

回退使用逐项本地提交和依赖逆序 revert；源码、依赖、锁文件、生成清单同批回退。无数据库迁移，不回写历史 Publication。迁移结束不自动获得 V1 发布批准，既有 readiness 未通过项保持追踪。
