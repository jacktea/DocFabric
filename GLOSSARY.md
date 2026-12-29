# DocFabric

DocFabric 是“统一知识核心 + 多站点发布”的知识文档平台：在统一的编校与权限体系内维护结构化文档、文件、独立画板、常见问答与 API 契约，并按受众、语言、主题与访问门槛分发为多个独立读者站点。

## Language

### 组织与知识边界

**Organization**:
平台最顶层的归属与管理边界，集中管理 **Member**、**Team** 与多个 **Project**。
_Avoid_: Tenant, Workspace, Company, 租户, 工作空间

**Project**:
**Organization** 下产品或系统级的知识隔离边界，承载独立的 **Space**、**Asset**、**Snippet**、**Drawing**、**FAQ**、**API Definition** 与 **Site**。
_Avoid_: Product, Repo, Knowledge Base, Workspace, 知识库

**Space**:
**Project** 下用于长期组织与维护 **Document** 的内容工作区，拥有独立的 **Lifecycle** 与基础授权范围。
_Avoid_: Library, Book, Category, Collection, 文库, 集合

**Space Tree**:
**Space** 内唯一的单父级内容目录树，仅容纳 **Folder** 与 **Document**，决定作者侧的层级组织与排序。
_Avoid_: Collection, Site Navigation, 目录树菜单, 分类集合

**Folder**:
**Space Tree** 中仅用于分组的容器节点，只能位于 **Space** 根或其他 **Folder** 下；它不产生 ACL 继承，也不与 **Site Navigation** 强耦合。
_Avoid_: Collection, Category, Permission Group, Section, 合集, 权限目录

### 内容实体与文档形态

**Document**:
归属且仅归属一个 **Space** 的内容实体，拥有不可变的类型（`kdoc`、`file` 或 `board`）以及独立的身份、权限例外与 **Governance Metadata**。
_Avoid_: Page, Article, Post, Note, 页面, 文章

**KDoc**:
平台自有的结构化正文语义格式，只描述文档正文结构而不承载标题、权限或受众等业务元数据。
_Avoid_: Rich Text, Markdown Source, HTML Body, AST, Editor JSON, 富文本

**Document Variant**:
`kdoc` 类型 **Document** 在单一语言下的独立编校轨道；**File Document** 与 **Board Document** 与语言无关，没有 **Document Variant**。
_Avoid_: Translation Copy, Localized Document, Language Branch, 语言副本

**File Document**:
**Space Tree** 中 `file` 类型的语言无关叶子 **Document**，按不可变文件版本演进并附带轻量审校状态，区别于 **Project** 级可复用的 **Asset**。
_Avoid_: Attachment, Asset, Media File, 附件, 素材

**Board Document**:
**Space Tree** 中 `board` 类型的语言无关叶子 **Document**，维护可变的画布草稿并按需固化不可变的里程碑 **Drawing** 快照。
_Avoid_: Whiteboard Page, Embedded Drawing, Canvas Asset, 内嵌画板

**Document Template**:
归属 **Project**、**Space** 或内置预设的可复用起草结构，用于快速创建新的 `kdoc` 类型 **Document**。
_Avoid_: Boilerplate, Starter Doc, Snippet, 片段

**Document Package**:
面向内容迁移、归档与模板复用的自包含无损交换包（`.dfpkg`），保留 **Space**、**Space Tree**、**Document** 及其引用的 **Asset**、**Snippet** 与 **Drawing**，不包含 **Site**、历史 **Revision**、**Annotation Thread** 与权限配置。
_Avoid_: Backup, Database Dump, Site Export, 全量备份

### 项目级复用与专题资产

**Asset**:
**Project** 级可复用的媒体资源，通过追加不可变版本演进，维护默认替代文本并允许单个 **KDoc** 引用按上下文覆写。
_Avoid_: Attachment, Upload, File Document, 附件, 文件文档

**Asset Folder**:
**Project** 素材库内用于归类 **Asset** 的分组容器，完全独立于 **Space Tree**。
_Avoid_: Space Folder, Media Bucket, 空间文件夹

**Snippet**:
**Project** 级可复用的 **KDoc** 片段，拥有独立的 **Working Copy** 与已批准 **Revision**，可按可编辑副本或固定精确已批准 **Revision** 的引用插入内容。
_Avoid_: Partial, Template, Document Include, Macro, 模板

**Drawing**:
**Project** 级结构化图形标识及其不可变版本序列，既可嵌入 **KDoc** 正文，也可作为 **Board Document** 的里程碑快照。
_Avoid_: Diagram Image, Whiteboard Asset, SVG Attachment, 画板文档

**FAQ**:
**Project** 级常见问答条目，不归属任何 **Space**，按语言维护独立的 **Working Copy** 与 **Revision**。
_Avoid_: Q&A Article, Help Document, 问答文档

**FAQ Category**:
**Project** 级 **FAQ** 分组，用于条目归类与 **Site Source** 选取，不是权限边界。
_Avoid_: Space, Collection, Tag, 空间, 集合

**API Definition**:
**Project** 级结构化 API 契约标识，通过导入并校验不可变契约修订演进，不套用文档审核流。
_Avoid_: API Document, Swagger File, Endpoint Page, 接口文章

### 编校、组合与协同

**Working Copy**:
**Document Variant**、**FAQ** 或 **Snippet** 唯一的可变编辑态；保存只就地更新它，不会生成 **Revision**。
_Avoid_: Draft Revision, Branch, Uncommitted Changes, 分支, 草稿修订

**Revision**:
面向审校与批准生成的不可变递增内容快照，永不就地改写（原项目级产品版本概念已退役）。
_Avoid_: Version, Commit, Product Version, ProjectVersion, 产品版本, 提交

**Editorial State**:
内容的编校状态（`draft`、`in_review`、`approved`、`archived`），与是否已在 **Site** 线上发布严格分离。
_Avoid_: Publish Status, Live State, Lifecycle, 发布状态

**Audience**:
内容的预期受众分类（`Public`、`Customer`、`Partner`、`Internal`、`Private`），仅用于分类标识与 **Public Risk Confirmation**，绝不替代访问鉴权。
_Avoid_: Permission, Access Mode, Visibility, ACL, 访问权限

**Annotation Thread**:
锚定到 **Document** 文本选区或内容块的外置异步讨论串，不改写 **Working Copy**，也不进入 **Publication** 或导出产物。
_Avoid_: Inline Edit, Track Changes, 正文批注, 修订痕迹

**Section**:
**KDoc** 顶层平铺的分段容器，用于承载独立的边界控制、折叠与多文档复合编辑，不可嵌套自身。
_Avoid_: Folder, Sub-document, Chapter Page, 章节文件夹

**Document Link**:
作者侧按目标 **Document** 身份建立的正文引用，在生成 **Publication** 时按目标可见性解析为站点路由或降级为纯文本（原跨站点链接概念已退役）。
_Avoid_: Hyperlink, Cross-Site Link, URL Reference, 跨站链接

**Excerpt**:
生成 **Publication** 时从目标 **Document** 冻结下来的指定内容块快照，供读者就地查阅。
_Avoid_: Snippet, Document Include, Live Transclusion, 动态摘录

**Document Include**:
在 **KDoc** 正文中就地展开另一篇 **Document** 或其 **Section** 的组合块，支持动态最新（Live）或固定到指定 **Revision**（Pinned）。
_Avoid_: Snippet, Excerpt, Copy-Paste, 片段引用

### 站点、发布与分发

**Site**:
**Project** 下向读者分发内容的发布频道，独立维护 **Site Source**、**Site Navigation**、**Site Theme**、启用语言与 **Access Mode**，与内容存储解耦。
_Avoid_: Portal, Docs Instance, Deployment, Environment, 部署环境

**Site Draft**:
**Site** 的可编辑配置草稿，仅在生成新 **Publication** 并完成 **Activation** 后才对读者生效。
_Avoid_: Staging Site, Working Copy, 测试站点

**Site Source**:
将 **Space**、**Space Tree** 子树、**FAQ Category** 或 **API Definition** 接入 **Site** 的声明规则，引用源内容而不创建副本。
_Avoid_: Content Copy, Space Mirror, 内容副本

**Site Navigation**:
面向读者的 **Site** 菜单结构（分组、单页或动态 **Space Tree** 子树），独立于作者侧的 **Space Tree**。
_Avoid_: Space Tree, Folder Structure, Sitemap, 空间目录

**Site Theme**:
**Site** 的受控视觉配置，由内置布局模板预设、语义配色与外观选项组成。
_Avoid_: Custom CSS, Skin, 自定义样式

**Access Mode**:
**Site** 的运行时访问门槛（`public` 匿名可访问，或 `restricted` 需经认证并实时核验 **Project** 读权限）。
_Avoid_: Audience, Visibility, Role, 受众分类

**Public Risk Confirmation**:
当 `public` 类型的 **Site** 拟发布内容包含非 `Public` 的 **Audience** 条目时，须由管理员显式确认的风险闸门。
_Avoid_: Publish Approval, Access Override, 审批放行

**Missing Locale Policy**:
内容缺少 **Site** 启用语言的已批准翻译时的处理策略，包括隐藏条目（`hide`）或回退到指定语言并标记未翻译（`fallback`）。
_Avoid_: Auto-Translation, Language Redirect, 自动翻译

**Publication**:
一次完整的不可变 **Site** 发布快照，精确固定已批准的 **Revision**、**Asset** 版本、**Snippet** 修订、**Drawing** 修订、**FAQ** 与 **API Definition** 修订。
_Avoid_: Deploy, Release Branch, Live Draft, 上线草稿

**Publication Build**:
将 **Publication** 打包为可服务候选制品的异步构建过程，与 **Activation** 分离。
_Avoid_: CI Pipeline, Publish, Activation, 上线

**Activation**:
将 **Site** 线上流量原子切换到指定已构建 **Publication**（或回滚到历史已构建 **Publication**）的显式动作；任何编校批准或自动化流程均不得绕过人工审阅触发。
_Avoid_: Approval, Build, Deploy, 批准发布

**Site Preview**:
基于 **Site Draft** 生成的受鉴权、可过期的候选 **Publication** 预览，永不可直接激活为线上版本。
_Avoid_: Staging Deployment, Live Draft, 预发布环境

**Serving State**:
**Site** 当前是否对外提供阅读服务（`serving` 或 `deactivated`），独立于 **Lifecycle**；归档不会自动下线正在服务的 **Site**。
_Avoid_: Lifecycle, Archive State, 归档状态

**Site Entrypoint**:
读者访问 **Site** 的入口地址，分为平台默认托管地址、已验证自定义域名与外部地址三类。
_Avoid_: URL, Domain Record, Reverse Proxy, 域名配置

**Site Redirect**:
**Site** 级的路径跳转规则，用于承接旧读者路径迁移而不改变内容身份。
_Avoid_: Alias, URL Rewrite, 路由别名

### 身份、权限与治理

**Member**:
被准入某个 **Organization** 并持有组织级 **Role** 的用户；加入组织本身不自动授予任何 **Project** 内容权限。
_Avoid_: Account, User, Collaborator, 账号

**Team**:
**Organization** 内的 **Member** 集合，用于统一授予可继承的 **Project** 或 **Space** 级 **Role**。
_Avoid_: Group, Department, Role, 角色组

**Role**:
全系统固定的四类角色（`administrator`、`editor`、`reviewer`、`viewer`），复用于 **Organization**、**Project**、**Space** 与 **Document** 作用域，不增设第五类角色。
_Avoid_: Permission Set, Group, Access Level, 权限集

**Effective Permission**:
综合直接授权、**Team** 授权与 **Document** 级例外后解析出的有效操作集；**Folder** 不参与授权计算。
_Avoid_: Folder Permission, Inherited ACL, 文件夹权限

**Lifecycle**:
**Project**、**Space**、**Snippet**、**FAQ Category** 或 **API Definition** 的活跃状态（`active` 或 `archived`）；归档会冻结写入与新构建，同时保留既有线上 **Publication**。
_Avoid_: Editorial State, Serving State, Trash, 编校状态

**Trash**:
**Document**、**FAQ** 与 **API Definition** 两级删除的第一阶段，移出活跃树与管理检索并允许还原；显式清理后才彻底删除且不破坏既有线上 **Publication**。
_Avoid_: Archive, Hard Delete, Hidden, 归档

**Governance Metadata**:
附加在 **Document** 上的负责人、复审日与过期日元数据，用于实时派生健康标记（`needs_review`、`expired`、`broken`、`unassigned`），不改变 **Editorial State** 或线上 **Publication**。
_Avoid_: Workflow State, Expiration Policy, 工作流状态

**Search Projection**:
物理隔离的两套检索视图之一：管理端投影按权限覆盖全部 **Editorial State**，读者端投影仅覆盖各 **Site** 当前激活的 **Publication**。
_Avoid_: Unified Index, Full-Text Database, 统一搜索
