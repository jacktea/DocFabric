# 全站界面排版与交互一致性整改方案（v2）

- 日期：2026-12-09
- 版本：v2（经独立前端设计审计与交叉评审修订）
- 状态：Implemented（批次 `P2-E30` / `P2-T138`～`P2-T143` 已全部 Done / `self_review_passed`，分支 `codex/ui-consistency-remediation` 本地收口，联合验收见 [P2-T143](../issues/evidence/P2-T143.md)）
- 范围：`packages/ui` 基础动效与降动效、`apps/admin-web` 全部 27 个顶层视图与页面模式、`apps/site-renderer` 全部 5 套主题模板与阅读/搜索/API/异常页、跨页验收守卫
- 严格不变量：
  - 零业务语义变更（不改 Organization/Project、Space/Site、Document、FAQ、API、Snippet、Asset、Publication 等领域模型）
  - 零 OpenAPI / 后端 API 契约变更、零数据库迁移
  - 历史 `Publication` V1/V2/V3 逐字节只读兼容，零破坏
  - 完整保留已冻结的 `P2-E16`（`docs/design/admin-ui-system-spec.md` §5.1 弹窗规范 / §5.2 表格行内操作规范）与 `P2-E21`（`docs/design/admin-workspace-layout-spec.md` 空间工作台紧凑栏与容器断点规范）

---

## 1. 核心结论与已拍板决策

### 1.1 总体诊断

DocFabric 管理端与读者端的不一致，并非缺少主题 Token 或基础控件，而是**组合层缺少强约束、字阶与动效缺乏底座守卫、以及部分页面向最终用户暴露了内部技术概念**：

1. **组合槽位自由生长**：`ListPage` 的 `summary`、`toolbar`、`banners` 接收任意 `ReactNode`，导致同一套壳长出 4 种统计摘要形态、按钮墙式视图切换、多套按钮高度与混合搜索模式。
2. **排版字阶与胶囊噪音失控**：管理端存在 13 个离散字号（`<= 11px` 碎字 653 处），`StatusBadge` 达 302 处且频繁用于非语义计数，`<Section>` 内嵌 `<Card>` 造成双重边框；读者端存在 20+ 离散字号（`<= 11px` 达 58 处）。
3. **读者端阅读流割裂与内部技术泄露**：FAQ 索引页误用 `wide` 1200px 宽画布使答案行宽达 ~1094px（~68 汉字/行），搜索页缺少 `<h1>`，且 5 套首页模板向最终读者暴露了 `Publication V3`、`rN` 修订号与 `01/02` 装饰编号。
4. **动效与降动效缺口**：`packages/ui`（4 处）与 `apps/admin-web`（6 处）存在 10 处 `transition-all`，且两包均为 0 处 `@media (prefers-reduced-motion: reduce)` 保护。

### 1.2 已拍板核心决策（D1–D6 + 继承项）

以下 6 项核心决策已于 2026-12-09 确认（落地前须写入 `docs/design/decisions.md` Addendum）：

| 编号 | 决策主题 | 确认方案（v2 生效口径） | 相比 v1 原稿的纠偏说明 |
|---|---|---|---|
| **D1** | 列表页统计形态 | 列表页统一使用单行水平 `SummaryBar`（纯文字 + 可选状态圆点 + `tabular-nums`）；发布站点列表弃用 4 张统计卡，统计卡片只保留在 `ProjectOverview` / `Analytics` / `Governance` 等 Dashboard 页面 | 保留原稿建议，同时明确仅限 Dashboard 页使用统计卡 |
| **D2** | 页面头部按钮高度 | `PageHeader.actions` 与 `DetailHeader.actions` 同组按钮统一等高 `size="sm"`（`32px`），通过 `variant`（`default` / `outline` / `ghost`）区分主次 | 否决 v1 的主按钮 `36px` / 次按钮 `32px` 混高，消除同组按钮基线错位 |
| **D3** | 设置页保存模型 | 所有设置页统一采用表单底部 `FormActions`（左未保存提示 + 右「取消 / 保存更改」）+ 脏态离开保护；跨后端资源、独立强 ETag 或跨生效模型（如草稿配置 vs 实时生效的 AI 开关）的分区拆为二级 Tab（参考 `OrganizationSettings`） | 否决 v1「顶部唯一保存按钮强行编排多 API」，避免半成功 `412` 冲突并守住 `SiteDraft` 与 `SiteAiSettings` 生效语义边界 |
| **D4** | 发布链路术语与步骤 | 保留准确领域三步「**发布快照 → 候选构建 → 线上生效版本**」并增设步骤条；页头消歧为「当前线上版本：#39」（不再显示「当前发布版本：快照 #39」） | 否决 v1 备选词「配置快照」（会误导以为不含正文/FAQ/API 修订）与「冻结草稿」（与 `WorkingCopy` 混淆） |
| **D5** | 读者端 FAQ 布局 | FAQ 索引页与详情页去掉 `.article-container-wide`（1200px），**不强加无关的文档左树**，居中对齐标准阅读列宽（`--content-max`，默认 `760px` / 容器 `~848px`）；移除 `.faq-eyebrow` 与 `.faq-hero` 重复大搜索框，保留页内即时过滤 + 无结果时一键跳转 `/search?kind=faq` | 采纳原稿备选方案，避免为纯 FAQ 站点或无关联的文档树强塞 260px 侧栏 |
| **D6** | 读者端 5 套首页减噪 | 移除 `developer-portal` 的 `Publication V3` kicker、移除 `partner-portal` 的 `Publication V3` 协议行与 `01/02` 装饰编号、移除 `internal-knowledge` 的 `rN` 内部修订号胶囊 | 独立前端审计新增项，消除内部技术语义向最终读者泄露 |
| **继承 D7** | 页签语义分流 | 路由级子页使用 `DetailTabs`（下划线式）；当前页内列表子视图/切面切换（如列表/回收站、全部/我的/待审）使用 `ViewTabs`（分段控件） | 延续原稿 `D3` 并统一 `DetailTabs` 字号至 `13px` |
| **继承 D8** | 素材库头部与侧栏 | 素材库升格全宽 `PageHeader`，既有可折叠文件夹栏（`w-52`）下置于页头下方 | 延续原稿 `D7` 并修正其结构归因 |

---

## 2. 现状审计证据（独立源码扫描与原稿勘误）

### 2.1 独立源码审计发现

1. **排版字阶碎裂（`apps/admin-web/src` 与 `apps/site-renderer/src/styles/`）**：
   - 管理端同时存在 13 个离散字号：`text-xs`（909 处）、`text-[11px]`（481 处）、`text-sm`（201 处）、`text-[10px]`（166 处）、`text-[13px]`（125 处）、`text-base`（21 处）、`text-2xl`（7 处）、`text-[9px]`（6 处）、`text-[15px]`（5 处）、`text-3xl`（5 处）、`text-[28px]`（4 处）、`text-lg`（4 处）、`text-xl`（4 处），其中 `<= 11px` 碎字共 **653 处**。
   - `DetailTabs` 导航字号仅 `12px`、计数徽章仅 `10px`（`PageHeader.tsx`）；`ProjectSettingsView` 未保存提示使用 `11px`。
   - 读者端存在 20+ 离散字号，`<= 11px` 共 **58 处**（`0.6875rem` 43 处、`0.625rem` 15 处）。
2. **模板与按钮分裂（全量 27 个管理端顶层视图）**：
   - 16 个含 `PageHeader.actions` 的视图中，**8 个使用 `size="sm"`（32px）**（API 定义、FAQ、内容治理、成员与权限、项目设置、知识空间、新手引导、UI Showcase），**8 个使用默认 `size="default"`（36px）**（全部文档、项目中心、发布站点、复用内容、团队管理、组织成员、API 令牌、站点渲染器）。
   - 全站 `StatusBadge` / `Badge` 达 **302 处**，大量非状态计数与项目缩写徽章冲淡了真实状态语义；`DocumentSavedViews` 以边框按钮群 + 嵌套徽章充当视图切换。
   - `<Section>` 内嵌套 `<Card>` 形成卡中卡（如 `OrganizationSiteRuntimesView`、`AnalyticsDashboardView`、`SiteManagementView`、`SpaceOverviewTab`、`SpacePermissionsTab`）。
   - `AnalyticsDashboardView`、`SpaceSettingsTab`、`AssetManagementView` 仍残留 `.console-panel` / `.console-page-title` 过渡类。
   - 5 个设置视图中 4 个（组织设置、空间设置、站点设置、API 定义设置）将保存条放在表单底部 `FormActions`，唯独 `ProjectSettingsView` 放在顶部页头，导致与下方 `ProjectAiSettingsSection` 出现「一页双保存」。
3. **动效与降动效缺口**：
   - `packages/ui`（`button.tsx`、`tabs.tsx`、`switch.tsx`、`progress.tsx` 4 处）与 `apps/admin-web`（6 处）共 **10 处 `transition-all`**。
   - `packages/ui` 与 `apps/admin-web` 均为 **0 处 `prefers-reduced-motion`**，且存在 6 处 `animate-pulse`。
4. **读者端多网格与技术泄露**：
   - `faqIndex` 在 `[...slug].astro` 中误挂 `wide={true}`，使用 `.article-container-wide`（1200px），正文宽约 1094px；同时有 `.faq-eyebrow` 与 `.faq-hero` 表单 + `#faq-inline-filter` 双搜索框。
   - `search.astro` 缺少 `<h1>`，直接从面包屑跳到 `<h2>`。
   - `index.astro` 中 `developer-portal` / `partner-portal` 暴露 `Publication V3`、`01/02` 装饰序号，`internal-knowledge` 卡片与列表行贴 `rN` 修订胶囊。

### 2.2 对 v1 原稿的勘误说明（不沿用至目标规范）

为保证文档可信度，明确纠正 v1 评审稿中的 4 处测量或认知偏差（以下旧表述均不再作为目标规范）：

1. **修正 `h1` 绝对坐标基线**：v1 原稿实测管理端 `x=80±4` 是在**主侧栏折叠为 Icon Rail（56px）+ 24px 内边距**状态下取得；默认展开态下 `ProjectSidebar` 为 `240px`（`h1.x = 264`）、`OrgSidebar` 为 `256px`（`h1.x = 280`），`2xl` 视口下内边距为 `32px`。目标守卫改用**相对容器对齐断言**。
2. **修正素材库结构归因**：v1 原稿称「标题在局部导航列内」不准确；源码中 `<h1>素材库</h1>` 位于右侧 `asset-main-canvas` 内，是被通顶 `w-52`（208px）左侧文件夹栏整体右推的结果。
3. **修正空间工作台高度现状**：v1 原稿提出的「全局头 58px + 工作区条 48px」与源码不符；现网 `TopBar` 为 `56px`（`h-14`），`SpaceWorkspaceView` 已在 `P2-T092` 收口为 `44px`（`h-11`）单行紧凑空间栏，加上 `42px` 编辑器工具栏仅 `142px`（已满足 `P2-E21` `<= 145px` 指标）。
4. **撤销与冻结规范冲突的提案**：v1 提出的新建 `CopyableValue`、新建独立 `EmptyState`、以及表格行操作压成「单按钮 + 收进 `…`」均废止——分别改用扩展既有 `CopyableId`、扩展既有 `AsyncState`，并严格执行 `admin-ui-system-spec.md §5.2` 的「`2 + 1` 上限 + `more_horiz` 图标菜单」。

---

## 3. 目标设计系统底座规范

### 3.1 字阶纪律

- **管理端锁定 4 档**：
  1. 页面主标题 `<h1>`：`28px / 36px`（`text-[28px] leading-9 font-semibold`）
  2. 分区标题 `<h2>`：`16px / 24px`（`text-base font-semibold`）
  3. 正文与首要交互控件（`DetailTabs`、`ViewTabs`、`FilterToolbar` 输入/选项、表单标签、常规按钮）：统一 **`13px` 或 `14px`**（`DetailTabs` 由 `12px` 提升至 `13px`）
  4. 表格次级元数据与紧凑行内按钮（`xs`）：`12px`（`text-xs`）
  - **纪律**：禁止在非纯技术 ID/角标处新增 `<= 11px` 碎字，分批清理现有高频 `text-[11px]` / `text-[10px]` / `text-[9px]`。
- **读者端锁定 3 档正文 + 展示标题**：
  - 文档/FAQ 正文与列表严格保持同一正文基准（`16px`），行宽受 `--content-max` 约束（标准档 `760px`）；
  - 元信息、面包屑、辅助说明统一 `13px`（`0.8125rem`）；
  - 极次要角标底线 `12px`（`0.75rem`），消除 `0.625rem`（10px）/ `0.6875rem`（11px）碎字。

### 3.2 控件高度与表格行内操作规范

- **PageHeader / DetailHeader 动作区**：同组按钮严格等高，统一采用 `size="sm"`（`32px`），以 `variant`（`default` / `outline` / `ghost`）区分主次；禁止同排混用 36px 与 32px。
- **弹窗 Footer**：维持 `admin-ui-system-spec.md §5.1` 已冻结的 `size="default"`（`36px`）。
- **表格行内操作**：严格执行 `admin-ui-system-spec.md §5.2` 与 `TableRowActions`（`24px xs` / `icon-xs`、最多 2 个平铺 `outline` 按钮 + 最右侧 `more_horiz` `ghost` 菜单、禁用文本字符 `…`）。对同义混用动词做统一收口（进入内容本体用「打开」，渲染预览用「预览」，编辑草稿用「编辑」，属性页用「查看详情」；保留「打开站点」与带 `open_in_new` 的「访问真实站点」语义区分）。

### 3.3 组件收口与增量清单（不造重复轮子）

**新增 3 个管理端组合模式（`apps/admin-web/src/components/patterns/`）**：

| 组件 | 定位 | 视觉与交互约束 | 替代对象 |
|---|---|---|---|
| `SummaryBar` | 列表页统一水平计数条 | 单行/自适应换行文本流：`全部 N · 草稿 X · 审核中 Y · 已批准 Z · 已归档 W`（`tabular-nums`，状态项可用 6px 小圆点，不用整块胶囊背景）；支持可选尾部 `hint` 说明 | `DocumentSummaryStrip`、FAQ `StatusBadge` 胶囊计数、发布站点 4 张统计卡、复用内容胶囊计数 |
| `ViewTabs` | 页内子视图分段切换器 | 连接式分段控件（`13px`），可选紧凑计数；用于「列表 / 回收站」「全部 / 我的 / 待审」等非路由切换 | `DocumentSavedViews` 按钮墙、FAQ/API 杂牌胶囊组 |
| `ContextBanner` | 上下文单行提示条 | 紧凑横幅，仅承载后台 AI 任务进度、归档只读提示、受限说明；独立置于 `PageHeader` 下方，严禁塞入筛选/表格卡片内 | `FaqAiJobsBanner` / `ApiGuideAiJobsBanner` 混入表格卡片的做法与散落手写横幅 |

**扩展 2 个既有模式组件（禁止平行新建）**：

1. **扩展 `AsyncState.tsx`**：在现有 `variant: "page" | "compact"` 基础上新增 `variant="inline"`（及可选 `surface="plain" | "dashed"`），统一接管项目总览空站点槽位、项目中心空白态与 API 空态，不新建 `EmptyState`。
2. **扩展 `CopyableId.tsx`**：支持非截断路径/URL 展示（`truncate={false}`）与紧凑纯图标触发器模式，接管站点地址、组织 ID 等复制场景，不新建 `CopyableValue`。

**`ListPage` 平滑双轨强类型化**：

- **Phase 0**：在 `ListPageProps` 新增 `summaryBar?: SummaryBarProps`、`viewTabs?: ViewTabsProps`、`filterToolbar?: FilterToolbarProps`；将旧 `summary?: React.ReactNode`、`toolbar?: React.ReactNode` 标记为 `@deprecated` 并配合静态守卫禁止新增调用，保证未迁移页面在过渡期正常编译。
- **Phase 4**：全量页面迁移完成后删除 `@deprecated` 旧插槽。

### 3.4 动效与降动效卫生

- 清除 `packages/ui`（4 处：`button.tsx`、`tabs.tsx`、`switch.tsx`、`progress.tsx`）与 `apps/admin-web`（6 处）的 `transition-all`，全部改为显式属性过渡（`transition-[color,background-color,border-color,opacity,transform] duration-150 ease-out`）。
- 在 `packages/ui` 全局样式补齐 `@media (prefers-reduced-motion: reduce)`，降低/关闭非必要动画与 `animate-pulse` 闪烁。

---

## 4. 管理端 6 类页面模板与交互契约（全覆盖 27 个顶层视图）

### 4.1 六类页面模板定义

| 模板类型 | 覆盖范围（全部 27 个顶层视图） | 布局骨架与关键约束 |
|---|---|---|
| **1. `ListPage`（列表管理类）** | 全部文档、FAQ、API 定义、复用内容、发布站点、知识空间列表、成员与权限、项目搜索、组织成员、团队管理、API 令牌、站点渲染器（12 页）；**素材库**变体（1 页） | 固定槽位：`PageHeader` → `[ContextBanner]` → `[SummaryBar]` → `[ViewTabs]` → `FilterToolbar` → `DataSurface（Section flush + DataTable/网格）` → `[PaginationBar]`。<br>素材库采用全宽 `PageHeader`，其下放置可折叠文件夹栏（`w-52`）+ 统一 `FilterToolbar` + 自适应检查器抽屉。 |
| **2. `SettingsPage`（配置保存类）** | 项目设置、组织设置、身份集成（3 页）；以及内嵌于详情页的站点设置、空间设置、API 定义设置（3 处） | 统一使用表单底部 `FormActions`（左未保存提示 + 右「取消 / 保存更改」）+ Dirty Guard。<br>独立后端资源或不同生效模型的分区以二级 Tab 隔离（如 `ProjectSettingsView` 拆为「基本设置 / AI 能力」，对齐 `OrganizationSettings`；`SiteManagementView` 站点草稿设置与实时 `SiteAiSettingsSection` 隔离），禁止同屏双保存与跨资源强行单次提交。 |
| **3. `DetailPage`（实体详情类）** | 发布站点详情、API 定义详情、空间详情非 workspace 页签（概览/权限/设置/回收站） | 统一 `DetailHeader`（默认 `hideBreadcrumb={true}` 避免与 `TopBar` 双面包屑，保留右侧返回按钮）+ `DetailTabs`（`13px` 下划线）+ 扁平 `Section`（禁止 `Section` 内嵌 `Card`）。站点发布页补充「发布快照 → 候选构建 → 线上生效版本」步骤条与消歧页头。 |
| **4. `DashboardPage`（概览与治理类）** | 项目总览（`ProjectOverviewView` + `OnboardingPanel`）、访问分析（`AnalyticsDashboardView`）、内容治理（`GovernanceDashboardView`） | **统计卡片唯一允许出现区**。治理页移除 `h1` 上方单独返回行（动作归入 `PageHeader.actions`）；分析页将手写 `.console-panel` 迁回标准 `Section`；总览站点槽位改用 `AsyncState(variant="inline")`。 |
| **5. `Workspace & Standalone Editor`（工作台与独立编辑器）** | 空间工作台（`SpaceWorkspaceView`）、FAQ 编辑器（`FaqEditorView`）、复用内容编辑器（`SnippetEditorView`）、修订审阅台（`RevisionReview` / `ContentReviewWorkbench`） | 严格守住 `P2-E21` 已冻结的 `56px TopBar + 44px 紧凑空间栏 + 42px actionbar`（142px）与 `1120px` 容器抽屉断点及 Zen Mode；补充 1024px 下紧凑空间栏导入/导出按钮拥挤收口，清理编辑器内无必要的 `< 12px` 碎字。 |
| **6. `Hub & Auth`（门户与认证例外）** | 项目中心（`ProjectHub`）、登录页（`LoginPage`）、强制改密（`ForcePasswordChange`） | `ProjectHub` 保持组织级双区块（最近访问 + 全部项目），对齐 `PageHeader` 按钮高度、过滤栏与 `AsyncState` 空态；认证页保持独立居中表单，仅继承底座动效与字阶规范。 |

### 4.2 统一交互与文案契约

| 场景 | 规范要求 |
|---|---|
| **三类搜索契约区分** | ① **本地/轻量列表过滤**（全部文档、站点、空间、素材、成员等）：即时生效，无提交按钮，支持 `Esc` 清空与 IME 组合保护；<br>② **服务端全文检索型列表**（FAQ 管理调用 `searchService.search` 检索问答正文）：去除「检索」按钮时须配合 **350ms 防抖 + `AbortController` + 内联检索态与范围提示**（说明覆盖草稿与答案），严禁当作纯前端过滤；<br>③ **全局检索页**（`ProjectSearchView`）：保留显式提交按钮。 |
| **筛选重置 / 刷新 / 视图切换** | 有激活条件时显示「重置筛选」，否则隐藏；刷新与网格/列表切换统一置于 `FilterToolbar` 的 `trailing` 槽位，无刷新能力的页面不显示。 |
| **诚实契约降级与占位态** | 禁止在列表单元格内逐行重复渲染「未开放」；不可用数据格统一渲染中性 `—`，并在页面/分区顶部用一条说明解释契约边界。不可用筛选项按既定测试要求隐藏或显式禁用说明，**不得伪造 `0` 或破坏诚实降级契约断言**。 |
| **原始枚举与 `Audience` 映射** | 正文与常规元信息禁止裸露 `active`、`default-org` 等内部枚举/ID（`CopyableId` 与显式技术 ID 字段除外）；若 `Audience`（`Public/Customer/Partner/Internal/Private`）启用中文展示，须全站下拉、徽章、风险弹窗与管理搜索同步映射，避免中英混杂。 |
| **标题徽章规范** | `PageHeader.meta` 仅承载身份/角色/状态类信息（如「我的角色：项目管理员」），移除个别页面多余的项目缩写 `AP` 徽章。 |

---

## 5. 读者端统一内容网格与 5 模板减噪（`apps/site-renderer`）

### 5.1 两套内容网格规范

不采取全站一刀切 `848px`，而是按页面信息密度与职责分为两套明确网格：

1. **阅读流网格**（文档页、FAQ 索引页、FAQ 详情页、站内搜索页）：
   - 统一继承站点配置的 `--content-max`（默认 `standard` 档 `760px`，外层文章容器 `~848px`；`wide` 档 `920px`），保持舒适阅读行宽（约 45–48 汉字/行）。
   - **FAQ 索引与详情页**：去掉 `[...slug].astro` 中的 `wide={true}`（从 1200px 收窄回标准阅读容器），保持**无文档左树、居中展示**；删除 `.faq-eyebrow` 胶囊；删除 `.faq-hero` 重复大搜索框（顶栏已有全局搜索 `⌘K` 与 `/search`），保留分类胶囊与工具栏内清爽的**页内即时过滤**，并在无本地匹配时提供一键跳转 `/search?kind=faq&q=...`。
   - **搜索页（`search.astro`）**：在表单上方补齐语义化 `<h1>`（如「站内搜索」），修复标题层级。
2. **宽画布网格**（首页 Portal 模式、API Catalog、API Reference）：
   - 保留 `max-width: 1200px` 宽容器，满足首页多卡概览与 API 多栏参数/代码示例的展示需求。
3. **异常与受限页**：404 页、401/403 受限鉴权页保留独立居中卡片布局，同步字阶与对比度回归。

### 5.2 五套主题模板减噪与导航统一

- **`developer-portal` / `partner-portal` / `internal-knowledge` / `help-center` / `blank`**（`index.astro`）：
  - 移除向最终读者暴露的 `Publication V3` kicker 与协议版本号行；
  - 移除 `partner-portal` 场景卡的 `01/02` 装饰序号；
  - 移除 `internal-knowledge` 文档卡片与列表行的 `rN` 内部修订号胶囊，改用纯排版元信息（更新时间或分类/语言提示）。
  - 兼容 `homeMode === "first-doc"` 首文档直达模式。
- **`Header.astro` 移动端与语言选择器**：
  - 移动端品牌名使用 CSS `truncate` + `min-w-0` + 隐藏独立副标题 span（禁止字符串取首词/去后缀切词）；搜索占位符缩短、窄屏隐藏 `⌘K`。
  - 语言选择器优先使用 CSS 统一原生 `<select>` 边框、自定义箭头与 `focus-visible` 样式，保持静态导出（SSG）零 JS 环境下完整可用。
- **兼容性说明**：所有读者端改动仅涉及 `apps/site-renderer` 渲染层，不改动 Publication Manifest/Payload 数据结构；历史 Publication V1/V2/V3 无需数据迁移，静态导出站点重新构建即可生效。

---

## 6. 全量迁移清单（无遗漏、无排期重复）

### 6.1 管理端（27 个顶层视图全覆盖）

| 归属阶段 | 页面/模块 | 现状偏差 | 目标迁移形态 |
|---|---|---|---|
| **Phase 1（试点）** | 全部文档（`DocumentManagementView`） | 自造 `DocumentSummaryStrip`、按钮墙 `DocumentSavedViews`、`36px` 按钮 | `ListPage` + `SummaryBar` + `ViewTabs` + `FilterToolbar` + `32px` 头部按钮 |
| **Phase 1（试点）** | FAQ 管理（`FaqManagementView`） | `StatusBadge` 胶囊计数、显式「检索」按钮、AI 横幅挤入卡片 | `ListPage` + `SummaryBar` + `ViewTabs` + 防抖服务端 `FilterToolbar` + `ContextBanner` |
| **Phase 1（试点）** | 发布站点列表（`SiteManagementView` 列表态） | 4 张大统计卡下推首行、`36px` 按钮 | `ListPage` + `SummaryBar` + `FilterToolbar` + `32px` 头部按钮 |
| **Phase 2** | 知识空间列表（`SpaceListView`） | 未使用 `ListPage`，统计与筛选混在同卡 | `ListPage` + `SummaryBar` + `FilterToolbar` |
| **Phase 2** | 复用内容（`SnippetManagementView`） | 胶囊计数、`36px` 按钮 | `ListPage` + `SummaryBar` + `ViewTabs` + `FilterToolbar` + `32px` 按钮 |
| **Phase 2** | API 定义列表（`ApiDefinitionManagementView`） | 自定义 summary/toolbar、杂牌胶囊、`EmptyState` 大卡 | `ListPage` + `SummaryBar` + `ViewTabs` + `FilterToolbar` + `AsyncState` |
| **Phase 2** | 成员与权限（`MembersPermissionsView`） | 未使用 `ListPage`、分段胶囊混用 | `ListPage` + `ViewTabs` + `FilterToolbar` + `Section(flush)` |
| **Phase 2** | 项目搜索（`ProjectSearchView`） | `h1` 徽章、筛选 chips 样式不统一 | `ListPage` + 统一 `FilterToolbar`（保留提交按钮）+ `PageHeader.meta` |
| **Phase 2** | 项目设置（`ProjectSettingsView`） | 顶部保存 + 底部 AI 独立保存双入口、标题多余 `AP` 徽章、`11px` 提示 | `SettingsPage` + 二级 Tab（基本设置 / AI 能力）+ 底部 `FormActions` |
| **Phase 2** | 项目总览（`ProjectOverviewView` + `OnboardingPanel`） | 站点空槽位手写虚线卡 | `DashboardPage` 骨架 + 空槽位改用 `AsyncState(variant="inline")` |
| **Phase 2** | 内容治理（`GovernanceDashboardView`） | `h1` 上方多一行返回链接导致标题下移 48px | 返回动作入 `PageHeader.actions`，恢复 `h1` 基线对齐 |
| **Phase 2** | 访问分析（`AnalyticsDashboardView`） | 手写 `.console-panel` 卡片、自制筛选区 | `Section` 替代 `.console-panel` + `FilterToolbar` |
| **Phase 2** | 素材库（`AssetManagementView`） | 通顶 `w-52` 左栏右推 `h1`、遗留 `.console-page-title`、逐行「未开放」 | **一次性完成**：全宽 `PageHeader` + 下置可折叠文件夹栏 + `FilterToolbar` + `—` 降级 |
| **Phase 3** | 发布站点详情（`SiteManagementView` 详情态） | 卡中卡、页头「快照 #39」冗余、站点头/AI 双保存 | 扁平 `Section` + `DetailTabs(13px)` + 发布步骤条 + 站点草稿与 AI 分 Tab/分区隔离 |
| **Phase 3** | API 定义详情（`ApiDefinitionDetailView`） | `Section` 嵌套、保存区与标签字号细节待对齐 | `DetailHeader(hideBreadcrumb)` + `DetailTabs(13px)` + 扁平 `Section` + `FormActions` |
| **Phase 3** | 空间详情非 workspace 页签 + 空间工作台 + 独立编辑器 | 空间工作台 `1024px` 紧凑栏导入导出按钮拥挤；编辑器高频 `<= 11px` 碎字 | 保留 `P2-E21` 44px 基线，收口 `1024px` 按钮密度与编辑器/审阅台微字（覆盖 `FaqEditorView` / `SnippetEditorView` / `RevisionReview`） |
| **Phase 3** | 组织级全部 7 个页面（`ProjectHub`、`OrganizationSettings`、`OrganizationMembersView`、`TeamsHub`、`OrganizationSiteRuntimesView`、`IdentityIntegration`、`ApiTokensView`） | `36px` 按钮、空白模板行手写、部分 `Section` 内嵌 `Card` | 统一 `32px` 头部动作、`AsyncState(inline)`、`Section` 去嵌套、`CopyableId` 扩展 |

### 6.2 读者端（`apps/site-renderer` 全覆盖）

| 归属阶段 | 页面/组件 | 现状偏差 | 目标迁移形态 |
|---|---|---|---|
| **Phase 1** | FAQ 索引与详情（`[...slug].astro`） | `wide={true}` 1094px 过宽、`.faq-eyebrow`、双搜索框 | 去掉 `wide`，居中标准阅读列宽（`<= 760px`），去 eyebrow 与 hero 搜索框，保留页内即时过滤 + 全站跳转 |
| **Phase 1** | 站内搜索（`search.astro`） | 缺少 `<h1>` | 补齐语义化 `<h1>`，对齐标准阅读流主容器 |
| **Phase 1** | 5 套首页模板（`index.astro`） | 暴露 `Publication V3`、`01/02` 编号、`rN` 胶囊 | 清除内部技术词与装饰编号，保留 `first-doc` 与 5 套模板风貌 |
| **Phase 1** | 顶栏与全局样式（`Header.astro`、`reader.css`、`api.css`） | 移动端切词截断、原生 select 样式不齐、`<= 11px` 碎字 | CSS `truncate` + 隐藏副标题；`<select>` 样式统一；清理 `<= 11px` 字号；保留 API/Portal 1200px 宽画布及 404/401/403 回归 |

---

## 7. 可执行验收标准与自动化守卫

### 7.1 跨页相对几何断言（固定 Fixture、主侧栏展开、`standard` 宽幅、无公告栏）

1. **管理端页头基线对齐**：所有 `ListPage` / `SettingsPage` / `DashboardPage` 页面：
   - `h1.left - mainContent.left` 跨页最大差值 `<= 2px`；
   - `h1.top - topBar.bottom` 跨页最大差值 `<= 2px`；
   - `PageHeader.actions` / `DetailHeader.actions` 同组可见按钮高度差 `=== 0px`（均等高 `32px`）。
2. **管理端首屏数据面收敛**：不含 `ContextBanner` 与 `ViewTabs` 的标准 `ListPage`（`1440×900` 单行未折行条件下），首个数据面 `top` 坐标跨页离散度从当前 `~300px` 收敛至 `<= 40px`；`FilterToolbar` 与 `SummaryBar` 单行基线高度 `<= 60px`（允许窄屏合法 `flex-wrap`）。
3. **读者端阅读流对齐与行宽**：默认 `help-center` + `standard` 档下，文档页、FAQ 索引页、FAQ 详情页、搜索页的内容主容器 `left` 与 `width` 彼此偏差 `<= 4px`，且正文（`.kdoc-body` / `.faq-item-body`）计算宽度 `<= 760px`；搜索页存在唯一 `<h1>`。
4. **横向零溢出**：`1440×900`、`1024×768`、`390×844` 三档视口下，`document.documentElement.scrollWidth === document.documentElement.clientWidth`（数据表格允许自身外层 `.overflow-x-auto` 容器内横向滚动）。

### 7.2 交互与静态代码卫生守卫

- **交互断言**：
  - 列表页搜索（本地过滤与防抖服务端检索）不出现提交按钮，`Esc` 可清空（IME 组合期间不触发）；全局检索页保留提交按钮；
  - 每个可见设置页表单视图（Tab）仅存在唯一底部 `FormActions`；
  - 列表单元格不出现逐行「未开放」；非技术字段不泄露原始内部枚举/ID；
  - 读者端首页与正文不出现 `Publication V` 泄露文本。
- **静态代码守卫（AST/正则 CI 门禁）**：
  - `packages/ui` 与 `apps/admin-web` 中 `transition-all` 命中数 `=== 0`；
  - `packages/ui` 包含 `@media (prefers-reduced-motion: reduce)`；
  - 业务页无新增 `ListPage` 自由 `ReactNode` `summary`/`toolbar` 用法；
  - 无新增 `<Section>` 内直接嵌套 `<Card>`；
  - `apps/admin-web/src/components` 中 `.console-panel` / `.console-page-title` 清零。

### 7.3 可访问性与主题回归

- `axe-core` 扫描：**0 critical、0 serious** 违规；焦点环可见、标题层级连续（`h1 → h2 → h3`）。
- 覆盖范围：管理端 **4 套主题 × 明暗双态**，读者端 **5 套模板 × 明暗双态**，三档视口（`1440×900`、`1024×768`、`390×844`）全量冒烟；视觉截图作为人工/发布前核对资产保留，不作为易抖动的 CI 硬阻断门槛。

---

## 8. 分阶段实施路线（Phase 0 ～ Phase 4）

- **前置门禁（本方案写入后、拆 Issue 前）**：将附录 A 合入 `docs/design/decisions.md` 并登记附录 B 批次 `P2-E30` 至 `docs/issues/registry.json`（待用户授权）。
- **Phase 0（底座与守卫，不改业务页）**：实现 `SummaryBar`、`ViewTabs`、`ContextBanner`；扩展 `AsyncState(inline)` 与 `CopyableId`；`ListPage` 双轨强类型化；`packages/ui` 清 `transition-all` 与补 `prefers-reduced-motion`；建立相对几何与静态守卫脚本。
- **Phase 1（双端高收益试点）**：
  - 管理端：全部文档、FAQ（含防抖服务端检索确认）、发布站点列表；
  - 读者端：FAQ 索引/详情收窄与减噪、搜索页补 `h1`、5 套首页模板清技术泄露、`Header.astro` 移动端与 `<select>` 统一样式。
  - **门禁**：试点页几何断言、交互契约与人工视觉验收全部通过后方进入 Phase 2。
- **Phase 2（管理端其余项目级页面 + 素材库全宽改造）**：迁移知识空间列表、复用内容、API 定义列表、成员与权限、项目搜索、项目设置（拆基本/AI 双 Tab + 底部 `FormActions`）、项目总览空态、内容治理（修 `h1`）、访问分析（清 `.console-panel`），以及**一次性完成素材库全宽 `PageHeader` 改造**。
- **Phase 3（详情页、组织级 7 页面与字阶微字收口）**：站点详情与 API 定义详情扁平化、`DetailTabs` 提字至 `13px`、发布步骤条与页头消歧；统一全部 7 个组织级页面；空间工作台 `1024px` 紧凑栏收口与高频 `<= 11px` 碎字清理。
- **Phase 4（清退与硬门禁接入）**：删除 `DocumentSummaryStrip`、`DocumentSavedViews`、废弃 `ListPage` 自由插槽与残留 `.console-*` 类；接入相对几何 + 静态卫生 + axe 回归守卫；更新相关设计文档与验收矩阵。

---

## 附录 A：`docs/design/decisions.md` Addendum 变更文本（已正式合入）

> 已正式合入 `docs/design/decisions.md` 末尾（`Addendum 2026-12-09 / APPROVED`）：

```markdown
### Addendum 2026-12-09 — 全站界面排版、组件槽位与读者端阅读网格一致性收敛（P2-E30 / APPROVED）

围绕 [界面排版与交互一致性整改方案 v2](../plans/ui-consistency-remediation-plan.md)（批次 `P2-E30`，零后端 / 零 OpenAPI 契约 / 零数据库迁移 / 零 Publication 结构变更），在完整保留 `P2-E16`（`admin-ui-system-spec.md §5.1/§5.2`）与 `P2-E21`（`admin-workspace-layout-spec.md`）既有冻结规范的前提下，正式确认以下 6 项界面与交互收敛决定：

1. **列表页统计统一为 `SummaryBar`**：管理端列表页不再使用 4 张统计卡或彩色胶囊计数墙，统一采用单行水平 `SummaryBar`（纯文字 + 可选状态圆点 + `tabular-nums`）；指标统计卡仅保留在总览、访问分析、内容治理等 Dashboard 页面。
2. **页面头部按钮统一等高**：`PageHeader.actions` 与 `DetailHeader.actions` 内同组按钮统一使用 `size="sm"`（`32px`）等高对齐，通过 `variant` 区分主次；弹窗 Footer 维持 `36px`，表格行内维持 `xs (24px)` 与 `2+1 + more_horiz` 上限。
3. **设置页保存模型统一底部 `FormActions` 与按资源分 Tab**：所有设置页统一采用表单底部 `FormActions` + 脏态离开保护；不同后端资源、独立强 ETag 或不同生效边界的分区（如项目设置 vs 项目 AI 能力、站点草稿设置 vs 站点实时 AI 检索开关）以二级 Tab 或明确独立分区隔离，不跨资源强行单次提交。
4. **发布链路术语规范与步骤条**：保留「发布快照 → 候选构建 → 线上生效版本」三步模型并增设可见步骤条；页头消歧为「当前线上版本：#N」，不再显示「当前发布版本：快照 #N」。
5. **读者端双内容网格与 FAQ 居中阅读流**：区分阅读流网格（文档、FAQ 索引/详情、搜索，继承 `--content-max` 默认 `760px`）与宽画布网格（首页 Portal、API 目录/接口，`1200px`）。FAQ 页面去掉 `wide` 宽画布，不强加无关文档左树，居中对齐标准阅读宽度并移除 `.faq-eyebrow` 与重复 hero 搜索框；搜索页补齐 `<h1>`。
6. **读者端 5 套主题模板减噪与字阶/动效基线**：移除读者首页中暴露给最终用户的 `Publication V*`、`rN` 内部修订号胶囊与 `01/02` 装饰序号；管理端锁定 4 档字阶（首要交互控件/页签 `>= 13px`）与读者端 3 档正文字阶，全面清除 `transition-all` 并补全 `prefers-reduced-motion` 降动效保护。
```

---

## 附录 B：拆 Issue 清单（批次 `P2-E30`，已正式登记 `registry.json`）

> 已于 2026-12-09 正式登记至 `docs/issues/registry.json` 与 `docs/issues/phase-2/`，批次 `P2-E30`（`P2-T138`～`P2-T143` 已全部完成并通过 `P2-T143` 全量联合验收与自审，详见 [P2-T143 证据](../issues/evidence/P2-T143.md) 与 [收口交接](../issues/handoffs/P2-E30-closeout-next-session.md)）：

| 候选 ID | 对应阶段 | 标题与核心交付范围 | 关键验证点 |
|---|---|---|---|
| **P2-T138** | Phase 0 | **UI 一致性底座、模式扩展与静态/几何守卫脚手架**<br>新增 `SummaryBar`/`ViewTabs`/`ContextBanner`；扩展 `AsyncState(inline)` 与 `CopyableId`；`ListPage` 双轨强类型化；清理 `packages/ui` 4 处 `transition-all` 并补齐 `prefers-reduced-motion`；搭建跨页相对几何与静态卫生测试脚本。 | 现有单测全绿；`packages/ui` 无 `transition-all`；守卫脚本可在 demo fixture 下运行输出基线指标。 |
| **P2-T139** | Phase 1-Admin | **管理端列表试点（全部文档、FAQ、发布站点列表）**<br>全部文档迁入 `SummaryBar + ViewTabs + FilterToolbar`；FAQ 改用 `SummaryBar + ViewTabs + ContextBanner + 350ms 防抖服务端检索`；发布站点列表撤除 4 张统计卡改用 `SummaryBar`；三页头部统一 `32px` 按钮。 | 3 个试点页 `h1` 与首个数据面相对对齐；FAQ 防抖检索与 `AbortController` 实测通过；`P2-T063` 等既有契约/权限测试更新并全绿。 |
| **P2-T140** | Phase 1-Reader | **读者端阅读网格统一与 5 套首页模板减噪**<br>FAQ 索引/详情去掉 `wide` 收窄居中并去 eyebrow/双搜索；`search.astro` 补 `<h1>`；`index.astro` 清理 `Publication V3`/`rN`/`01` 噪音；`Header.astro` 移动端 `truncate` 与原生 `<select>` 样式统一；清理 `reader.css`/`api.css` `<= 11px` 碎字。 | 文档/FAQ/搜索内容宽度 `<= 760px` 且对齐误差 `<= 4px`；5 套模板 × 明暗模式 + `first-doc` + 404/401/403 回归全绿；API/Portal 保留 1200px 宽画布。 |
| **P2-T141** | Phase 2 | **管理端项目级其余列表、设置与 Dashboard 收口（含素材库）**<br>迁移知识空间列表、复用内容、API 定义列表、成员与权限、项目搜索；`ProjectSettingsView` 拆基本/AI 双 Tab 并统一底部 `FormActions`；`ProjectOverviewView` 空槽位改 `AsyncState(inline)`；`GovernanceDashboardView` 移除 `h1` 上方返回行；`AnalyticsDashboardView` 清理 `.console-panel`；`AssetManagementView` 一次性完成全宽 `PageHeader` 与 `—` 降级。 | 全部项目级列表/设置/Dashboard 页 `h1` 相对对齐 `<= 2px`；无单页双保存；素材库全宽标题与文件夹折叠/抽屉回归通过。 |
| **P2-T142** | Phase 3 | **详情页扁平化、组织级 7 页面对齐与空间工作台微字收口**<br>站点详情与 API 定义详情去除 `<Section>` 内嵌 `<Card>`、`DetailTabs` 提字至 `13px`、补齐发布步骤条与「当前线上版本：#N」消歧；对齐全部 7 个组织级页面；空间工作台保持 `44px` 基线并收口 `1024px` 紧凑栏密度；清理 `admin-web` 其余 `transition-all` 与高频 `<= 11px` 碎字。 | 详情页与组织级 7 页面相对对齐、零卡中卡、零溢出；空间工作台 `1280×800`/`1024×768` 布局与 Dirty Guard 回归全绿。 |
| **P2-T143** | Phase 4 | **旧过渡组件清退、硬守卫接入与全量联合验收**<br>删除 `DocumentSummaryStrip`、`DocumentSavedViews`、`ListPage` 废弃自由插槽与残留 `.console-*` 类；将相对几何断言、静态代码卫生守卫与 `axe-core`（0 critical/serious）接入回归测试；同步更新设计 Spec 与验收文档。 | 全局 lint/test/build 全绿；管理端 4 主题 + 读者端 5 模板三档视口实测通过并留存验收证据。 |
