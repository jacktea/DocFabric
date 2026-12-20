# DocFabric UI / Information Architecture Decisions

Last updated: 2026-10-16

本文件记录原型阶段形成、但不属于底层技术架构 ADR 的产品信息架构与 UI/UX 决策。

## 已确认的信息架构

### 1. Organization 与 Project 是两个明确层级

- Organization 是组织级作用域，例如“智汇科技有限公司”。
- Project 是产品/系统级知识边界，例如 AirPLM、GateFlow、DQA、ALM。
- 文档、FAQ、API 文档、复用内容、素材、Space、Site、Version、Search、Analytics、Project Members、Project Settings 均属于当前 Project。
- Organization 级页面不显示 Project 内的文档、FAQ、Space、Site 等项目级导航。

推荐导航心智模型：

```text
Organization
  └─ Project Hub
      ├─ AirPLM
      ├─ GateFlow
      └─ DQA

进入 Project 后：
Project Workspace
  ├─ Content
  ├─ Spaces
  ├─ Sites
  ├─ Versions
  └─ ...
```

### 2. Project Hub 是组织级入口

需要存在独立的组织级“项目中心 / Project Hub”，用于：

- 浏览项目
- 搜索项目
- 最近访问
- 创建项目
- 进入项目
- 查看项目负责人、内容数量、站点数量、最近更新时间等摘要

项目创建至少有两个入口：

1. Project Hub 的“新建项目”。
2. Project Workspace 左上 Project Switcher 中的“新建项目”。

Project Hub V1 原型已通过评审并冻结（APPROVED）。冻结内容包括：

- Organization Scope 的独立 Sidebar。
- “新建项目”作为一级动作。
- 最近访问 + 全部项目。
- 搜索、状态过滤、团队过滤、排序。
- Grid / List 两种视图。
- Project Card 统一展示内容数、发布站点数、知识健康度。
- Project Template 只用于创建时初始化，不形成永久 Project Type。

### 3. Project Workspace 左侧导航全部是 Project-scoped

用户选中 AirPLM 后，左侧的：

```text
总览
文档
FAQ
API 文档
复用内容
素材库
知识空间
发布站点
版本管理
搜索
访问分析
成员与权限
设置
```

默认都指向 AirPLM 的资源。

切换到 GateFlow 后，同一套导航自动切换到 GateFlow 的数据作用域。

### 4. Space 与 Site 严格区分

Space：内容组织边界，回答“知识属于哪个领域/空间”。

Site：发布渠道，回答“哪些内容以什么导航、主题、权限和域名发布给谁”。

```text
Project
  ├─ Spaces
  │   ├─ 用户指南
  │   ├─ API 规范
  │   └─ 运维交付
  │
  └─ Sites
      ├─ 帮助中心
      ├─ Developer Portal
      └─ 内部知识库
```

约束：

- Site != Space。
- 一个 Site 可以消费多个 Space。
- 同一个 Space 可以被多个 Site 使用。
- Site 不拥有独立的内容副本。

### 5. Project Overview 上的卡片是 Site

当前 Overview 中：

- 帮助中心
- Developer Portal
- 内部知识库

均为 Published Site，不是 Knowledge Space。

Overview 的该区域应明确显示标题“发布站点”。

### 6. Overview 不无限展开所有 Site

Project 可以拥有任意数量的 Site。

Overview 最多展示 3 个重点站点，不使用无限 Card 网格，也不使用 Carousel。

推荐规则：

- 支持“固定到总览 / Pin to Overview”。
- 最多固定 3 个 Site。
- 未配置 Pin 时，可按最近发布/最近访问等规则选取默认 3 个。
- 区域提供“查看全部 N 个”进入完整 Site Management 页面。

### 7. Site Management 是完整站点管理入口

“发布站点”页面负责管理 Project 下全部 Site，适合使用紧凑 Table/List，而不是无限大卡片。

需要支持：

- 新建站点
- 内容来源
- 访问方式 / Auth
- 状态
- 最近发布
- 负责人
- Preview / Open
- 配置
- Publish
- Publication History
- 固定到总览

具体页面布局待 Stitch 原型评审后冻结。

### 8. Help Center / Developer Portal / Internal Knowledge 是 Site Template

这些名称应作为创建 Site 时的模板，而不是硬编码、不可扩展的 Site Type。

推荐模板：

- Help Center
- Developer Portal
- Internal Knowledge
- Partner Portal
- Blank Site

模板仅初始化 Navigation、Theme、Content Filters 等默认配置；创建后本质上都是统一 Site 模型。


### 9. Project Hub V1 术语规范

Project Hub 已批准，以下术语作为实现规范直接修正，无需重新生成原型：

- 左侧分组“组织空间”统一改为“组织管理”，避免与 Project 内“知识空间 / Space”混淆。
- Organization 下方不使用“企业版工作空间”作为领域名称，统一简化为“企业版”或等价套餐信息。
- Organization / Project 聚合的 Content 统计使用“项”，例如“518 项知识内容”“324 项内容”；只有明确只统计 Document 时才使用“篇文档”。
- Project Template 是创建辅助能力，不是 Project Type。创建后 Project 是通用长期实体。
- Project Card 最多展示 3 个 Site 名称；超过 3 个时显示 `+N`，完整列表进入 Site Management。

Project Hub V1 冻结的主要心智模型：

```text
Organization
  └─ Project Hub
      ├─ Recent Projects
      ├─ All Projects
      └─ Create Project
           └─ Optional Project Template

Project Card
  ├─ Current Product Version
  ├─ Content Count
  ├─ Published Site Count
  ├─ Knowledge Health
  ├─ Owner Team
  └─ Last Updated
```

## 10. Document / Space / Collection 归属模型已冻结

- 一个 Document 必须且只能属于一个 Space。
- 一个 Document 可属于同一 Space 下 `0..N` 个 Collection。
- Document 最多有一个 Primary Collection，也可以没有。
- Collection membership 引用同一个 Document identity，不创建副本、镜像或同步副本。
- Collection 只负责知识组织，不是权限边界，也不是 Site Navigation。
- Space 根节点允许直接存在 Document；Collection 不是创建 Document 的前置条件。
- “添加已有文档”在 Collection 上表示为当前 Space 内既有 Document 新增 membership。跨 Space 迁移属于高影响操作“更改所属知识空间”。

推荐心智模型：

```text
Project
├─ Space A
│  ├─ Collections
│  └─ Documents
├─ Space B
│  ├─ Collections
│  └─ Documents
└─ Document Management
   └─ Project-wide projection of all Documents
```

### 11. Document Management 是 Project-wide 管理视图

Sidebar 的“文档”是管理入口，不代表 Document 在领域上脱离 Space 独立存在。

- 默认一行表示一个 Document identity。
- 多 Collection membership 在同一行中聚合展示。
- 多语言默认聚合展示 DocumentVariant，不按 Locale 复制 Document 行。
- Collection Filter 必须依赖 Space Filter。
- Document editorial state 使用 `草稿 / 审核中 / 已批准 / 已归档`，禁止使用全局“已发布”。
- Publication 由 Site 独立管理。

详细基准：`docs/design/screens/document-management-v1.md`。

### 12. Document Editor V2 采用 block-first 编辑模式

Document Editor 默认布局：

```text
Project Sidebar | Document Editor | Document Properties
```

当前 Space 的内容结构只作为可选、可收起的上下文导航：

```text
Project Sidebar | Space Content Context | Document Editor | Document Properties
```

约束：

- Space Content Context 默认收起，不是 Document Editor 自己拥有的文档树。
- Collection 的创建、重命名、移动、排序仍由 `Space Detail / Content Structure` 管理。
- 同一 Document 在多个 Collection 中出现时，必须区分 `Current Document` 与 `Active Structure Context`。
- 只有 Active Context 使用强高亮，其他 occurrence 仅弱标记为同一 Document。
- 从 Space Content Structure 进入时保留用户点击的 membership 作为 Active Context；从 Document Management 进入时优先使用 Primary Collection；无 Collection 时使用 Space root。
- 点击当前 Document 的另一个 occurrence 只切换结构上下文，不切换 Document identity，不创建 Working Copy。

编辑体验冻结为：

- 顶部 Action Bar 只放 Undo / Redo / Focus、Preview Context、Submit Review、History / More。
- Document 状态、保存状态、基准 Revision 放在 Document Header。
- Space / Collection / Audience / Product Version / Owner / Locale 放在 Properties。
- 每个 Block hover / focus 显示 `+` 与 block handle。
- `+` 与 `/` 打开同一 Block Insert Menu。
- 选中文本时显示 inline Bubble Menu。
- Table / Image / Code / Callout / API Reference 使用 block-specific contextual toolbar。
- Document Editor 不提供全局 Publish 按钮。
- GlobalTopBar 继续使用锁定的 Project App Shell；修订历史属于 Editor Action Bar，不在 GlobalTopBar 重复增加入口。

详细基准：`docs/design/screens/document-editor-v2.md`。

### 13. V1 编辑器能力边界

- Audience 固定为 `Public / Customer / Partner / Internal / Private`。
- V1 不实现实时协同与 AI 写作；协作头像与 AI 润色只可视为未来占位，不进入 Phase 2 的必需实现。
- Phase 9 再引入 Yjs / Collaboration / AI Writing。

## 2026-10-16 原型状态（历史记录）

| Screen | Status | Notes |
|---|---|---|
| Project Overview | REVISE | 主体已接近基准，待最后 Shell / 文案一致性收敛 |
| Project Hub | APPROVED | Organization Scope 正式入口 |
| Site Management | APPROVED | Site / Content Source / Publication 边界已冻结 |
| Knowledge Space Management | REVISE | 主体方向正确，待最终 Shell / 语义收敛 |
| Space Detail / Content Structure | APPROVED | Collection / membership / root Document 已冻结 |
| Space Detail / Permissions | APPROVED | Project → Space → Document 权限边界已冻结 |
| Space Detail / Settings | APPROVED | Space-owned settings 已冻结 |
| Space Detail / Overview | APPROVED | 只聚合已冻结能力 |
| Document Management | APPROVED | Project-wide Document 管理视图 |
| Document Editor V2 | APPROVED | Block-first；Space Context 可选；含少量实现时微修正 |
| Site Navigation Builder | NEXT | 下一张高风险核心原型 |

## 暂不冻结的内容

以下内容必须等待原型评审，不应在开发计划中提前固化：

- Create Project Wizard 的步骤与字段布局
- Project Switcher 的最终交互细节
- Site Management 的 Table/List 视觉实现
- Create Site Wizard 的最终步骤
- Site Pin 的具体交互位置

原型批准后，再将对应页面状态更新为 `APPROVED`。

## 2026-10-17 原型补全与自动评审

本轮覆盖52个页面/状态模板，选定稿与来源见 [原型核对索引](REVIEW-INDEX.md)。全部本轮候选保持人工确认PENDING，不覆盖此前的领域模型决策，也不把自动评审升级为人工批准。

- 来源Stitch项目：`projects/933143542166263142`；原始Operations已评审并修正，补齐API子页、内容与管理、编校、发布闭环、读者端、首次使用与共享状态。
- 固定候选清单：`prototypes/2026-10-17/selected-candidates.json`；截图/HTML/生成结果/问题记录保留，后续新增结果不自动替换人工核对目标。
- Stitch最后五页文案修改遇连接错误，保留原稿并制作本地静态语义修正版：总览、首次引导、内容来源、空间设置、保存冲突。来源映射见`local-corrections.json`，未写回Stitch，也未实现业务功能。
- API版本、定义修订、内容Revision、产品版本与Publication继续分离；API不走Document/FAQ编校审核状态机。WorkingCopy保存不生成Revision，批准只使修订具备未来解析资格。
- 当前激活Publication不因草稿、批准新修订、API导入、素材替换或新构建完成而自动改变。构建成功、显式激活、历史制品回滚分别展示。
- 默认角色/发布授权、复用依赖固定时机、素材版本与AltText、公开站点受众、Locale回退、归档影响、指标口径均为待人工确认提案，见人工清单。
- 管理端按权限检索草稿是候选提案；读者端仍只搜索当前Publication，不把管理搜索与读者投影混用。
- 键盘、焦点、读屏、权限、并发保存、发布原子性、回滚和真实响应式需要后续实现实测；静态原型不构成功能验收。

## 2026-10-17 人工评审确认与设计基线冻结（APPROVED）

用户已完成原型评审与 10 项核心业务规则拍板，设计基线正式冻结（后续细节可在功能实现后按模块级微调）：

### A. 原型交互与视觉修正决定
1. **Project 内不设组织切换器**：进入具体 Project 后，左侧 Sidebar 顶部只保留 **Project Switcher（项目切换入口）**，无需在项目内切换组织。
2. **组织切换与新建入口收敛至 Project Hub**：组织的切换与新建入口统一收敛在组织级入口 **Project Hub（组织项目中心）**。
3. **保存恢复与并发冲突（`b6e1151d2e204b74982b204d931d1f32`）视觉方案**：
   - **视觉与布局**：采用 **Stitch 原图** 的双栏卡片高对比视觉设计（含变更块摘要与行级/块级内联代码/文本 diff 预览，基于 KDoc 块级稳定 ID 与客户端内存比对即可低成本实现，无额外架构复杂度）。
   - **业务与文案约束**：继承本地修正版的安全语义——严格基于同一文档、同一批准基准比较本地缓存与服务器最新 `WorkingCopy`；不引入分支（Branch）实体、保存草稿不生成 `Revision`、重新加载服务器草稿前必须经过二次丢弃确认。
4. **其余原型页面**：全部确认通过（APPROVED），进入开发基线，后期功能实现后再做模块级微调。

### B. 10 项核心业务规则正式拍板
1. **复用内容（Snippet）依赖锁定与升级**：消费文档引用 `snippetRef` 时，绑定精确的已批准 Snippet 修订号；Snippet 更新后不静默改写消费方，需在消费方草稿（WorkingCopy）中显式升级引用并重新提审。
2. **素材（Asset）版本与 AltText 归属**：替换素材时生成新 Asset 版本，历史已激活 Publication 仍锁定旧版本不变；`AltText` 在素材库维护默认值，且允许在文档引用节点（`image` block）按上下文覆写。
3. **默认角色与站点发布权限**：保持 4 类精简角色（管理员、编辑者、审核者、查看者），站点构建 / 激活 / 回滚权限归属“项目管理员 / 站点负责人”，不单独拆分第 5 类角色。
4. **公开站点的 Audience 过滤边界**：`Audience`（Public / Customer / Partner / Internal / Private）仅作为内容分类与筛选标签，不与站点鉴权强绑定；当公开（匿名可访问）站点勾选了非 `Public` 标签时，UI 给出显式风险提示，由管理员确认后允许发布。
5. **多语言（Locale）缺失与回退策略**：站点可按语言配置策略（默认“缺失目标语言已批准变体时在构建预览中告警并隐藏该未翻译文档”，可选开启“显式回退展示默认语言并标注未翻译提示”），绝不静默伪装成已翻译变体。
6. **发布构建（Build）与激活（Activate）流程**：构建与激活默认分步执行，构建生成候选制品后需人工核对预览并显式点击“激活”；支持在触发构建时可选勾选“构建成功后若无告警则自动激活”。
7. **Project 与 Space 归档（Archive）边界**：归档后冻结新建、编辑与新发布构建；已激活的线上站点保持原样可访问（避免生产断网，下线需在站点管理中显式执行“停用站点”）；Space 归档后，新触发的站点构建默认不再解析该 Space 内容（并在构建预览中提示）。
8. **产品版本（Product Version）默认值变更**：切换默认产品版本仅作为后续新建内容（文档/FAQ）与新建站点的默认初始值，既有文档的适用版本与已配置站点的来源规则保持不变，不自动迁移或改写。
9. **管理端搜索 vs 读者端搜索范围**：管理端搜索支持按用户 Space 权限检索全部状态（含草稿 `WorkingCopy` 与审核中内容）；读者端搜索严格只索引当前站点 `Active Publication` 的内容，两套索引/查询逻辑物理隔离。
10. **访问分析（Analytics）统计口径**：PV 按页面加载计、UV 按匿名会话/用户日去重；无结果率 = 返回 0 条结果的检索次数 / 总检索次数；文档有帮助率 = 有帮助投票 / 总投票数；V1 原始明细保留 90 天，按日聚合指标长期保留。

## 2026-11-17 管理端统一组件体系与最新稳定版本

用户在评估后明确：统一升级为当前最新稳定版本，将原开发分支合入并推送主干，再新建分支，改造前提供具体 Spec、计划和任务。方向据此确认：shadcn/ui（Radix 实现）+ Tailwind 4，完整管理端分模块迁移；共享 React UI 包、语义主题与管理端模式为落地方案，详见 [ADR-051](../adr/ADR-051-admin-ui-system.md)、[Spec](admin-ui-system-spec.md)。

本次授权包含旧分支合并与主干推送、新分支及本地规划，不自动启动所有实现 Issue、推送新规划分支或部署。最新稳定升级范围为相关前端技术栈，Node 采用最新稳定 LTS；既有四主题和主要交互/冻结业务规则保留。组件替换不等于重新设计组织/项目边界、搜索入口或编辑审核发布流程。

## 2026-11-21 作者侧文档链接与冻结段落摘录

用户在实测后明确作者侧不应感知 Site，只应感知 Document 与所属 Space，并确认以下产品语义：

1. 文档内链接始终可跳转；
2. 文档间链接在发布时按“目标是否属于本次 Publication 的可见集合”解析：在集合内生成跳转，不在集合内退化为作者文字并告警，不阻断构建；
3. 文档间块引用显示被引用块的内容（标记 + hover/聚焦/点按浮层），目标文档是否属于站点来源不影响内容显示；该内容必须在构建时从目标精确已批准修订冻结进制品；
4. 跨站点文档引用（显式 `siteId` 语法、作者入口、follow/arrive、handoff 与相关表）整体退役，不为兼容保留旧模型；当前数据可清理。

技术承接见 [ADR-055](../adr/ADR-055-author-centric-document-links-and-excerpts.md)，批次 `P3-E09`（`P3-T032`～`P3-T036`）与 [实施计划](../plans/document-links-excerpts-plan.md)。`P3-E09` 五项与用户直报增补 `P3-T037` 均已完成（Done / `self_review_passed`，自审）。

## 2026-11-22 知识空间统一树（左树右编）、文档复制与多语言工作流（APPROVED）

用户在复盘“文档归属知识空间”与日常编辑交互后，确认推翻原“独立文档管理主入口 + 多对多 Collection”模型（修订 §3、§10～§12，替代 `document-management-v1.md` / `document-editor-v2.md` 中的 Collection 与空间上下文树规则），正式拍板以下产品语义：

1. **多对多 Collection 彻底退役，转为统一单父级空间树（`folder` + `document`）**：
   - 删除 `Collection`、多集合 membership、`Primary Collection` 与 `Active Structure Context`；
   - 保留传统 `folder`（纯容器，无正文、无审校、无 ACL）与 `document`（承载 KDoc 正文、多语言变体与审校），在同 Space 内统一单父级树混排；
   - **严格父子边界**：`folder` **仅允许**放在 Space 根或其他 `folder` 之下（禁止放进 `document` 之下）；`document` 可放在 Space 根、`folder` 之下或另一 `document` 之下；
   - 仅允许删除**空且未被站点引用**的 `folder`（非空 `409 FOLDER_NOT_EMPTY`，被站点引用 `409 NODE_IN_USE`）；归档父文档不破坏树结构也不级联归档子文档；
   - 树结构写权限当前放开给 **Space 有效 `edit` 权限**（保留后续独立细化收紧的扩展点），且树结构本身不产生 ACL 继承。
2. **左侧栏与空间“左树右编”一体化工作台**：
   - 侧栏以 **知识空间** 为一级核心入口（直达活跃空间工作台），进入空间默认 **左树右编**（左侧统一空间树，右侧直接编辑当前文档或查看文件夹清单，空间概览/权限/设置收为顶栏入口）；
   - 原侧栏「文档」改名为 **「全部文档」** 并降级为次级聚合列表（用于跨空间查找、审核筛选与批量治理，点开文档直接跳入所属空间工作台）；兼容旧文档深链与治理定位跳转。
3. **补齐复制文档与新增语言变体**：
   - 新增「复制文档」：默认复制到当前空间同级位置，支持选择同 Project 内其他可写空间；克隆当前草稿并重映射 KDoc 块 ID 与文内锚点，不复制历史修订与独立权限；
   - 坚持“一份 Document 身份 + 多语言变体（`DocumentVariant`）”模型，补齐「为已有文档新增语言变体」正式接口与编辑器语言切换/`+ 添加语言` 交互。
4. **站点来源与动态导航子树化**：
   - `site_sources` 与 `site_navigation` 中的 `collection` 整体转为 `subtree`（绑定任意 `folder` 或父 `document`）；历史不可变 Publication 与 Reader 保持零破坏。

技术承接见 [ADR-056](../adr/ADR-056-space-unified-tree-and-authoring.md)、[功能规格](space-unified-tree-spec.md) 与 [实施计划](../plans/space-unified-tree-plan.md)，批次 `P2-E18`（`P2-T074`～`P2-T079`）；各项实现待逐项授权开工。

### Addendum 2026-11-23 — 侧栏「知识空间」单菜单与目录树开关落位修订（APPROVED）

用户实测后确认两项 UI 交互修订：
1. **左侧栏「知识空间」收拢为单菜单**：不再在左侧边栏平铺具体空间列表或内嵌「新建空间」，改为单一「知识空间」导航项（带总数徽标），点击进入空间列表页，点击列表项正式进入对应空间的「左树右编」工作台。
2. **目录树收起/展开开关左移至工作区顶栏左端**：从空间页头右上角移至右侧主工作区左上角工具栏最左端（紧邻左树分割线与编辑器 `撤销/重做` 左侧；文件夹、审校与空态视图保持同位对齐），确保展开与收起原地触发、操作动线最短。

## 2026-11-23 彻底退役项目产品版本（ProjectVersion）与 Publication V3 收敛（APPROVED）

用户在复盘“项目产品版本”的实际效用与架构复杂度后，正式拍板采用**方案 A（彻底退役）**，废止 2026-10-17 冻结规则 #8（默认产品版本规则），同步修订 §1、§3、§9 与 §12 中的版本导航与属性栏规定，冻结以下决定：

1. **彻底移除 `ProjectVersion` 领域模型与过滤层**：
   - 删除 `ProjectVersion` 注册表、`Project.defaultProductVersionId`、Document / FAQ / API 的 `applicableProductVersionIds` 以及 `Site.productVersionId`；
   - 站点发布不再执行产品版本过滤，移除 `excludedVersionMismatch` 与 `version_excluded` 诊断；存量曾绑定版本的站点已激活线上快照不受影响，下次重新构建时直接按配置的 `space`/`subtree`/FAQ/API 来源收录全部已批准内容；
   - 文档/FAQ 不可变 `Revision`、API OpenAPI `apiVersion`/`definitionRevision`、Snippet 修订、Asset 版本与 Publication 序号均完全独立保留。
2. **新立 Publication V3 与 FAQ Payload V3（历史 V1/V2 只读兼容）**：
   - 新构建一律产出 **Publication V3**（`schema: "publication", version: 3`，彻底移除 `productVersion`）与 **FAQ Payload V3**（`schema: "faq-payload", version: 3`，彻底移除 `applicableProductVersionIds`；跳过 `version: 2` 以规避历史退役跨站封套冲突）；
   - 历史 V1/V2 Publication 与 V1 FAQ Payload 保持逐字节不变，供 Reader、预览、健康审计与历史回滚只读兼容；UI 统一移除版本徽章。
3. **数据库原地清理与 UI 收敛**：
   - 新增前向迁移 `0060_retire_product_versions.sql` 原地清洗 `sites.draft`、删除 3 张版本表、`core_version_status` 枚举与各业务表版本列（含重构 `search_query_metrics` 约束），历史 `outbox_events` / `core_change_audit` 只读保留；
   - 管理端侧栏移除「版本管理」入口与页面，全站表单/属性栏/站点配置/管理搜索清理版本控件，读者端移除版本徽章。

技术承接见 [ADR-057](../adr/ADR-057-retire-product-versions-and-publication-v3.md)、[功能规格](retire-product-versions-spec.md) 与 [实施计划](../plans/retire-product-versions-plan.md)，批次 `P2-E19`（`P2-T080`～`P2-T085`）；各项实现待逐项授权开工。

## 2026-11-26 内容两级删除（回收站 → 彻底删除）、单语种移除与站点强制解绑（APPROVED）

用户针对“文档树无法删除废弃文档、无法移除单个错误语种，以及 FAQ/API 文档对称删除诉求”完成方案评审并正式拍板以下产品语义：

1. **三类内容资产统一两级删除（回收站 → 彻底删除）**：
   - 覆盖 **Document（含单语种）**、**FAQ（含单语种）** 与 **API 文档**；明确区分「归档（只读留档下线）」与「删除（移出目录树/默认列表/管理搜索）」。
   - **一级删除（移入回收站）**：文档立即从 `space_nodes` 目录树移除（解锁空父目录删除），Document 与 API 的 `slug` 立即释放复用，管理搜索实时摘除，支持从空间/FAQ/API 回收站还原；已归档实体同样允许移入回收站（但归档 Project / Space 上下文保持 `409 ARCHIVED` 冻结）。
   - **二级彻底删除 / 清空回收站**：进入回收站的条目**无论是否包含历史 Revision/审批记录**，均允许在回收站内单个彻底删除或清空回收站；物理清除源表草稿/修订/决策/权限例外及孤儿素材引用，同时完整保留不可变操作审计流水，且**既有线上已激活站点与历史 Publication 回滚 100% 零破坏**。
2. **单语种删除闭环（Document & FAQ）**：
   - 至少保留 1 个活跃语种（最后 1 个语种禁止删除，引导改用删除整篇文档/FAQ）；
   - 一级删除后从语言栏/目录树/管理搜索隐藏并终止进行中翻译任务，支持就地恢复（安全回落 `draft`）或重新「+ 添加语言」自动 Re-open 为干净 `draft`；支持二级彻底删除该语种。
3. **文档子节点策略与活跃站点强制解绑**：
   - 删除带子文档的文档时，弹窗提供二选一：**默认将子文档上移一级（`promote`）**，或 **连同子树一并移入回收站（`cascade`）**；
   - 被活跃站点显式绑定（`site_sources(subtree/api_definition)` 或 `site_navigation(page/subtree)`）时，**默认拦截 `409 NODE_IN_USE` 并列出受影响站点**，同时提供 **`force: true` 强制删除选项**，在校验站点管理权后同事务原子解绑受影响活跃站点的草稿配置（不影响已激活线上站点）；文档间链接/摘录与 `apiRef` 不阻断删除，预检弹窗提示引用数。
4. **轻量权限与分支排期**：
   - 常规删除/还原/彻底删除采用轻量编辑权（Space/Document `edit` 或 Project `edit`），仅 `force: true` 触发站点草稿改写时要求受影响站点管理权；
   - 基于 `codex/phase-9-ai` 新建 `codex/content-deletion-trash` 优先实施，完成后合并回 `codex/phase-9-ai`；Phase 9 阶段 B RAG 任务（`P9-E04`）推后至本批次收口之后。

技术承接见 [ADR-060](../adr/ADR-060-content-deletion-trash-and-force-unbind.md)、[功能规格](content-deletion-and-trash-spec.md) 与 [实施计划](../plans/content-deletion-and-trash-plan.md)，批次 `P2-E20`（`P2-T086`～`P2-T090`），`P2-T086` 为 `Ready` 待授权开工。

### Addendum 2026-11-27 — 空间工作台紧凑顶栏与可调宽目录树增补（P2-T092 / APPROVED）

围绕 [管理端工作区空间优化与布局密度规范](admin-workspace-layout-spec.md)（批次 `P2-E21`），对 2026-11-22 冻结的「空间左树右编工作台」与 2026-11-23 增补条款做以下布局密度修订（不改变任何单父级树、ACL 隔离、Dirty Guard 与零 Collection 产品语义）：
1. **空间工作台双态页头**：仅在 `文档工作区（workspace）` 页签下将原 `DetailHeader + DetailTabs` 折叠为 `44px`（`h-11`）单行紧凑空间栏（左侧返回按钮 + `24px` 图标 + 单行截断 `<h1>` + 状态徽标；右侧紧凑分段页签切换），去除重复面包屑与大段元数据以释放首屏垂直写作高度；「概览 / 权限 / 设置 / 回收站」页签保持完整 `DetailHeader + DetailTabs`。所有返回与页签切换均继续受 Dirty Guard 与设置离开校验保护。
2. **左树可调宽与折叠状态持久化**：桌面端空间目录树默认宽度调整为 `256px`（替代固定 `272px`），右缘提供 `4px` 视觉宽（`12px` 热区）的无障碍垂直分隔条（支持 `[200, 380]` px 指针拖拽实时夹取、双击复位 `256px`、`ArrowLeft`/`ArrowRight` 16px 键盘微调）；目录树宽度与折叠态统一持久化至 `LayoutPreferenceProvider`（`docfabric.admin.layout.v1`），移动端抽屉内保持 `w-full`；工作区左上角目录树折叠按钮维持原地锚定。

### Addendum 2026-11-27 — 复用内容（Snippet）双模式插入与解除关联（P2-E22 / APPROVED）

用户复盘 Snippet 在日常写作中的实际效用后，在**完整保留 2026-10-17 冻结规则 #1 与 [ADR-018](../adr/ADR-018-snippet-revisions-references.md) 受控引用语义**的前提下，正式拍板采用**路线 A（一库双模式 + 事后解除关联）**（零后端 / 零 OpenAPI / 零 KDoc V1 / 零 Publication / 零数据库迁移变更）：

1. **默认「插入为可编辑内容（副本）」，显式切换才「作为关联引用插入」**：
   - 编辑器内提供完整的复用内容选择器弹窗（按当前编辑语种搜索、预览正文与内容构成，自动排除已归档片段）；
   - **默认模式（可编辑副本）**：将选中片段正文深拷贝并全量重映射不冲突的新 `blockId` 及片段内部 `#blockId` 自引用锚点，以普通可编辑 KDoc 块直接落入当前正文，后续自由修改、删除、二次加工，不建立 `snippetRef` 引用依赖；来源**优先取当前语种最新已批准修订，无已批准修订时回退使用当前语种草稿**（因副本仍须随消费方走审校批准流程，不绕过内容治理）；
   - **显式切换（关联引用 `snippetRef`）**：仅当源片段在当前语种存在已批准修订且宿主编辑器支持关联引用时启用（否则置灰提示），严格锁定精确已批准修订号，维持引用反查与显式升级语义。
2. **既有 `snippetRef` 支持一键「转为可编辑内容（解除关联 / Detach）」与「查看源片段」**：
   - 在编辑态画布 `SnippetRefNodeView` 头部栏及右侧引用面板中，提供原地「转为可编辑内容」（单步替换为重映射 `blockId` 后的普通块，原生支持 `Cmd/Ctrl+Z` 原子撤销）与新标签页「查看源片段」；只读/预览态与 `@docfabric/kdoc-renderer` 输出不变。
3. **三类编辑器全量接入（含受限块隔离）**：
   - **Document 编辑器**：完整支持双模式插入、画布/面板解绑与查看源片段；
   - **FAQ 编辑器**：接入选择器但**仅开放「插入为可编辑内容（副本）」**，`FAQ_ANSWER_RESTRICTION` 保持禁止 `snippetRef` 进入 FAQ schema；对片段中 FAQ 不支持的块在预览与插入后给出明确提示并执行确定性安全降级；
   - **Snippet 编辑器**：接入选择器（自动排除当前自身 `snippetId` 防自循环），支持双模式插入并补齐真实 `previewHost` 以展开预览/解绑嵌套 `snippetRef`。

技术承接见 [功能与交互规格](snippet-dual-mode-insertion-spec.md) 与 [实施计划](../plans/snippet-dual-mode-insertion-plan.md)，批次 `P2-E22`（`P2-T096`～`P2-T098`，`P2-T096` 为 `Ready` 待用户调度开工）。

### Addendum 2026-11-28 — 文档差异对比重构：统一多视图富文本 Diff、全组件支持与全屏专注模式（P2-E23 / APPROVED）

用户在复盘现有“block 散列卡片 / `<pre>` 纯文本”对比体验后，确认原有实现认知负担过高、缺乏文档全局结构感、且表格等富组件无法对比，正式拍板采用**统一多视图富文本 Diff 方案**（零后端 API / 零 OpenAPI / 零 KDoc V1 Schema / 零 Publication / 零 `packages/kdoc-renderer` / 零数据库迁移变更）：

1. **一套统一引擎 + 三视图切换（按场景默认，随时可切）**：
   - **融合对比（Unified Rich Diff）**：单文档流式排版，左侧变色标识条 + 中英文混合字词级红删绿增 + 格式/链接变更语义胶囊；默认用于文档修订审校、AI 整篇改写、FAQ 与 Snippet 对比；
   - **并排对比（Split Rich Diff）**：采用对齐行网格左右水平对齐（共用主滚动条、单侧缺失淡灰斜线占位，`< 768px` 自动降级单栏）；默认用于并发草稿冲突与多语言变体翻译对比；
   - **源码对比（规范化 Markdown Git Diff）**：全 19 类 KDoc 块确定性序列化为规范 Markdown，展示双列行号、行内词级高亮与 `@@` 上下文折叠；文档修订审校页继续保留第 4 态「只读全文」。
2. **全局结构感与默认折叠规则**：
   - 两阶段块匹配（稳定 `blockId` 精确匹配 + 局部窗口中英文 bigram Dice 相似度二次配对）与 LCS 保序合并，**被删除的块原地留在原章节位置**，不再集中甩到文末；
   - 默认折叠长段未变更内容（`contextRadius = 1`），但**强制保留所有变更块所属 H1～H3 祖先章节标题不被折叠**，并提供章节级 Diff 大纲、点击展开折叠段及 `↑/↓`（`k/j`）吸顶变更步进器。
3. **全 19 类 KDoc 块与表格二维结构化对比（永不吐原始 JSON）**：
   - `table` 支持行级相似度 LCS 对齐、增删列识别与单元格内字词级 Diff，发生合并单元格（`colspan/rowspan`）结构重构时自动降级展示旧表 vs 新表真实 HTML 表格对照；
   - `codeBlock` 支持 Git 行号与词级 Diff；列表/步骤/待办下钻到项级；`details` 有变更默认自动展开；`tabs` 标示改动页签并支持展开全部；`image`/`attachment` 接入 `previewHost` 对比换图或属性调整；纯格式/链接变更输出可读语义胶囊。
4. **全屏 / 专注对比与全站 6 大入口统一接入**：
   - 覆盖文档修订审校（接入 `LayoutPreferenceProvider.zenMode` 全屏专注，隐藏壳层并将右侧审校栏收敛为「审校处置」抽屉按钮）、并发草稿冲突、AI 整篇改写、多语言变体翻译、FAQ 草稿/历史（3 处）与 Snippet 草稿/历史（2 处）；弹窗场景内置全屏展开并支持 `Esc` 分层退出；严守审校只读不直接发布、并发冲突同基准保护、`FAQ_ANSWER_RESTRICTION` 与 `snippetRef` 精确修订等全部既有冻结语义。

技术承接见 [功能与交互规格](document-diff-redesign-spec.md) 与 [实施计划](../plans/document-diff-redesign-plan.md)，批次 `P2-E23`（`P2-T099`～`P2-T102`，`P2-T099` 为 `Ready` 待新会话调度开工）。

### Addendum 2026-12-09 — 全站界面排版、组件槽位与读者端阅读网格一致性收敛（P2-E30 / APPROVED）

围绕 [界面排版与交互一致性整改方案 v2](../plans/ui-consistency-remediation-plan.md)（批次 `P2-E30`，零后端 / 零 OpenAPI 契约 / 零数据库迁移 / 零 Publication 结构变更），在完整保留 `P2-E16`（[admin-ui-system-spec.md](admin-ui-system-spec.md#51-弹窗dialog--alertdialog版式与比例规范) §5.1 / §5.2）与 `P2-E21`（[admin-workspace-layout-spec.md](admin-workspace-layout-spec.md)）既有冻结规范的前提下，正式确认以下 6 项界面与交互收敛决定：

1. **列表页统计统一为 `SummaryBar`**：管理端列表页不再使用 4 张统计卡或彩色胶囊计数墙，统一采用单行水平 `SummaryBar`（纯文字 + 可选状态圆点 + `tabular-nums`）；指标统计卡仅保留在项目总览、访问分析、内容治理等 Dashboard 页面。
2. **页面头部按钮统一等高**：`PageHeader.actions` 与 `DetailHeader.actions` 内同组按钮统一使用 `size="sm"`（`32px`）等高对齐，通过 `variant`（`default` / `outline` / `ghost`）区分主次；弹窗 Footer 维持 `36px`，表格行内维持 `xs`（`24px`）与 `2 + 1 + more_horiz` 上限。
3. **设置页保存模型统一底部 `FormActions` 与按资源分 Tab**：所有设置页统一采用表单底部 `FormActions` + 脏态离开保护；不同后端资源、独立强 ETag 或不同生效边界的分区（如项目基本设置 vs 项目 AI 能力、站点草稿设置 vs 站点实时 AI 检索开关）以二级 Tab 或明确独立分区隔离，不跨资源强行单次提交。
4. **发布链路术语规范与步骤条**：保留「发布快照 → 候选构建 → 线上生效版本」三步模型并增设可见步骤条；页头消歧为「当前线上版本：#N」，不再显示「当前发布版本：快照 #N」。
5. **读者端双内容网格与 FAQ 居中阅读流**：区分阅读流网格（文档、FAQ 索引/详情、搜索，继承 `--content-max` 默认 `760px`）与宽画布网格（首页 Portal、API 目录/接口，`1200px`）。FAQ 页面去掉 `wide` 宽画布，不强加无关文档左树，居中对齐标准阅读宽度并移除 `.faq-eyebrow` 与重复 hero 搜索框；搜索页补齐 `<h1>`。
6. **读者端 5 套主题模板减噪与字阶/动效基线**：移除读者首页中暴露给最终用户的 `Publication V*`、`rN` 内部修订号胶囊与 `01/02` 装饰序号；管理端锁定 4 档字阶（首要交互控件/页签 `>= 13px`）与读者端 3 档正文字阶，全面清除 `transition-all` 并补全 `prefers-reduced-motion` 降动效保护。

实施承接见 [界面排版与交互一致性整改方案 v2](../plans/ui-consistency-remediation-plan.md)，批次 `P2-E30`（`P2-T138`～`P2-T143`）已全部交付并通过全量联合验收收口（见 [P2-T143 证据](../issues/evidence/P2-T143.md)）。

### Addendum 2026-12-20 — 「模板库」升为项目一级入口、批量操作迁入知识空间与下线「全部文档」（APPROVED）

用户在实测 `v1.2-C`（`P2-E34`）后提出两项交互修正，并确认一并下线「全部文档」入口（零后端 / 零 OpenAPI `0.106.0` / 零数据库迁移变更）：

1. **「模板库」升为项目一级入口**：置于项目左侧导航栏「内容资产」分组（与 FAQ / API 文档 / 复用内容 / 素材库 并列），独立路由 `#/projects/{projectId}/templates`；命令面板页面导航收录「模板库」，快捷动作「从模板新建文档」直达 `#/projects/{projectId}/templates?createDoc=open`。
2. **批量操作迁入知识空间**：在知识空间工作台新增独立 **「文档管理」** Tab（`#/projects/{projectId}/spaces/{spaceId}/documents`），并在左侧目录树顶部新增「批量管理」快捷按钮、在文件夹详情页新增「批量管理此目录」快捷跳转（均经由 Dirty Guard），承接目录子树/状态/受众/语言/负责人/审阅人/未解决批注联合筛选、快捷页签与完整批量操作栏（6 类批量动作 + AI 生成 FAQ）。
3. **下线「全部文档」入口**：从项目侧栏与命令面板移除「全部文档」，删除冗余的 `DocumentManagementView.tsx`；保留 `#/projects/{projectId}/documents/{documentId}` 与 `?documentId=` 旧文档深链重定向，裸 `/documents` 重定向至 `/spaces`（`?createMode=template` 重定向至 `/templates?createDoc=open`）；跨空间「待我审阅」由项目总览「我的待审」承接并补齐「指派给我」筛选（复用 `/counts` 既有 `assignedToMeDocuments`，保持冷启动 6 请求预算不变）。

### Addendum 2026-12-20 (b) — 树形空间文档管理、项目级模板分类、单行弹窗 Header 与独立 Block 模板编辑页（APPROVED）

用户二次实测反馈后确认并完成以下 4 项改进（同步扩展 `0018` 与 OpenAPI `0.106.0` 至 `135` 表 / `45` 触发器 / `318` 操作）：

1. **「文档管理」树形化**：将空间「文档管理」列表改造为与文档工作区一致的树形表格（`SpaceDocumentTreeTable.tsx`），提供文件夹与父/子文档缩进、折叠/展开、「全部收起/全部展开」、文件夹三态复选框批量勾选及筛选保留上级文档上下文，移除冗余「目录位置」列并删除原平铺 `DocumentTable.tsx`。
2. **弹窗 Header 规范整改**：严格对齐 [user-report-2026-12-07-dialog-help-tips.md](../issues/evidence/user-report-2026-12-07-dialog-help-tips.md)，所有模板弹窗（新建、分类管理、导入 `.dfpkg`、预览、从模板建文、另存为模板）与批量操作弹窗均移除常驻高 `DialogDescription`，改为单行标题 + `?` `HelpTip`。
3. **轻量新建 + 独立 Block 模板编辑页**：删除内嵌编辑器的 `TemplateEditModal.tsx`，新建弹窗仅收集基础元数据并直达 `#/projects/{projectId}/templates/{templateId}`（`TemplateEditorView.tsx`）；独立页默认 Block 模式（支持切换 Classic），采用画布内联改名 + 全能力 `KdocEditor` + 右侧 `EditorProperties` 属性面板（宽屏默认展开可收起、窄屏右侧抽屉，维护分类/说明/默认语言/默认受众/标题模式预览及只读信息与快捷/危险操作），共享统一保存、`Cmd/Ctrl+S` 与脏态离开拦截。
4. **项目级自定义模板分类**：模板库顶栏新增「分类管理」入口（`TemplateCategoryManagerModal.tsx`），支持增改删项目自定义分类（内置 5 类只读；删除自定义分类自动将关联模板归回「自定义」）。
