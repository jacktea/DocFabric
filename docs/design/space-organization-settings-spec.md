# 知识空间元数据与组织设置补充设计

日期：2026-11-16 · **P2-T050～T052 与 P7-T010/T011 已按本 Spec 交付，Done / self_review_passed**（正式合同、持久化与 UI 均已落地，证据见各 Issue Execution Record）。沿用既有已批准布局与主题，未替换 52 页基线。

## 1. 缺口核查

核查基线 `codex/phase-7-internal-knowledge-access@00da7b8d966c233741f255d2910ec04e30766af4`。

| 能力 | 已有依据 | 当前缺口与判定 |
|---|---|---|
| Space 名称、归档、权限 | OpenAPI `Space/CreateSpace/UpdateSpace`，ADR-011，P1-T002 | 已有真实服务；不能说空间整体未实现 |
| Slug、描述、默认受众/语言、团队/负责人 | 知识空间原型、`local-space-settings-reviewed.html`；CreateSpaceModal 展示字段 | 正式 CreateSpace/UpdateSpace 只有 name，HttpSpaceService 也只发 name；原型意图存在，但字段语义、合同、存储、端到端验收未闭合 |
| 组织设置 | OrgSidebar 导航来自 mockData；组织管理原型有入口 | App.tsx 仅分支处理 integrations/tokens/teams/members，settings 落到 ProjectHub；没有组织基本资料 GET/PATCH 合同。这是独立页面设计及实现遗漏 |
| 团队、成员、SSO、令牌 | P7-T001/T003/T008/T009 与现有 OpenAPI | 已有实现，不重复建设、不归类为全部无效 |

可定位源码：[表单](../../apps/admin-web/src/components/spaces/CreateSpaceModal.tsx)、[服务](../../apps/admin-web/src/services/spaceService.ts)、[组织路由](../../apps/admin-web/src/App.tsx)、[导航](../../apps/admin-web/src/fixtures/mockData.ts)、[正式 API](../../api/openapi.yaml)。这是静态源码核查，未声称本轮浏览器运行复现。

## 2. 空间字段与规则

| 字段 | 产品规则与校验 | 默认/存量 |
|---|---|---|
| name | 必填，trim 后非空，长度沿用正式 Name；不新增名称唯一约束 | 保留既有值 |
| slug | 可选机器标识，项目内唯一，3–64 位小写字母/数字/单连字符，首尾字母或数字；空值自动生成，不依赖中文转写 | 服务端生成 `space-` 加稳定 ID 摘要，唯一冲突延长摘要；迁移需验证无重复 |
| description | 可选纯文本，最多 2000 Unicode 字符；空白规范为空字符串，无 HTML | 空字符串 |
| defaultAudience | 正式 Audience 枚举 Public/Customer/Partner/Internal/Private；仅内容分类，不代表谁能访问 | Customer，保持现有创建界面初始选择；不得据此授予访问权 |
| defaultLocale | 可空；null 表示跟随 Project.defaultLocale，非空按正式 Locale 校验；显示“跟随项目（当前语言）” | null，不凭空改写历史文档语言 |
| ownerTeamId | 可空，同 Organization 的现有团队；列表按现有可读范围查询 | null，显示“未指定” |
| ownerUserId | 可空，有效 Organization 成员且具有该 Space 读取权限的项目成员（含团队继承） | null，显示“未指定” |

负责人和负责团队是维护信息，允许同时设置，不要求负责人必须属于该团队，不自动成为 Document Owner，不产生角色、ACL 或发布权。候选字段使用 ID，不提交姓名。并发撤权/移除在写事务重验；已有负责人失效时保留历史关联、显示“负责人已不可用”，不展示已无权读取的姓名；再次改派必须选择有效候选。团队/成员删除的引用处理须在合同任务中与现有删除路径统一，禁止无声重新分配。

Slug 创建后只读；不改变 spaceId、管理路由、文档归属或 Site URL。表单取消 `/spaces/` URL 前缀，文案“空间标识（创建后不可修改）”。存量链接继续使用 ID，不新增 slug 路由和重定向。归档空间保留 slug，避免复用造成误认。

空间设置仍是 Space-owned：基本信息、维护归属、新建文档默认值、独立归档危险区。不加入 Project 版本管理、Site 发布选项或恢复操作。Project administrator 可创建/更新；直接 Space administrator 和指定负责人不因本补充获得治理权。Project/Space 归档后禁止设置变更；归档/发布边界沿用 ADR-011。

## 3. 新文档默认值

1. 创建入口获取当前选定 Space 的正式设置。优先级：用户显式输入 > Space 设置；语言为 Space 非空值 > Project.defaultLocale。产品版本继续来自 Project 默认，不添加 Space 版本覆盖。
2. 创建窗口切换 Space 时，只重算用户尚未编辑的受众/语言；显式输入保留并清楚展示，Collection 按既有同 Space 规则清理。异步旧响应不得覆盖新 Space。
3. 为兼容已有客户端，CreateDocument 的现有必填字段不静默变为可选。前端读取默认值后显式提交 audience/locale；后端把提交值当作显式选择，不在提交时重新覆盖。外部客户端同样先读 Space/Project 再填写。
4. 配置修改只影响之后打开/初始化的新建流程，已打开的表单保留所见值；已建 Document、Locale variant、FAQ、API、Snippet、Revision、Publication 均不追写。FAQ 不归 Space。
5. 读取失败时禁止用硬编码值假装成功；保留输入、提供重试。新建与重试的幂等键必须绑定同一完整请求，改字段后使用新键。

## 4. 空间交互

新建弹窗：名称、描述在前；“更多设置”包含标识、默认值及维护归属。底部固定取消/创建，只有名称必填；显示真实默认值，不预填虚构人员。创建成功才关闭并刷新列表；失败保留全部输入。存量设置页显示同一字段与只读标识，底部“取消修改 / 保存修改”；无更改禁用保存。

沿用当前 console 主题令牌与 UiSelect。移除“契约未提供”“真实 Core 模式”等内部说明；版本不支持时不呈现可保存的假字段，仅显示“此版本暂不支持编辑更多空间信息”，保留名称功能。新增能力必须在服务就绪后开放，禁止 demo/fixture 冒充后端。

保存 412 显示“设置已被其他人修改”，允许复制本地值、查看最新值、明确确认后重新载入；不能盲重试覆盖。422 字段旁显示原因，slug 冲突提示换一个标识；401 转登录并防止跨组织恢复草稿，403 只读/撤权，404 隐藏不可访问目标，409 归档冲突要求刷新。离开有修改时确认，提交中禁止重复提交及意外关闭。

## 5. 组织设置独立页面

组织 Hub 导航 → 组织设置；建议稳定 hash `#/org/settings`，当前组织由已验证的组织会话决定，URL 不允许越过 session 切换组织。进入、刷新、后退/前进均保持正确页面；TopBar 为“组织设置”，不继续显示“项目中心”。组织切换或登出丢弃旧查询缓存；有未保存值先确认。

页面沿用 Organization Shell，无 Project Sidebar。页头“组织设置”，副文案“维护组织基本资料”；主体宽度沿用控制台，桌面双栏、窄屏单栏。

- **基本资料卡**：组织名称（必填，沿用 Name）、组织描述（可选，纯文本 ≤2000 字符）、只读组织 ID（可复制）。名称是显示名称，可重名，不是登录域名或业务路由；不提供 Slug、Logo 上传或任意 URL。
- **管理入口卡**：团队、成员、身份集成、API 令牌，跳转已有真实模块；按现有授权显示，不重复内嵌编辑。不显示虚构人数、配额或费用。
- **底部操作**：取消修改、保存修改，dirty/saving/saved/error，成功后刷新组织切换器、Hub、TopBar 与会话显示名称；跨标签页在重新获取时收敛，不能依赖旧 session 名称永久覆盖新值。
- **权限**：当前活跃组织成员可读取基本资料；仅组织 administrator 可更新。项目 administrator 不自动等于组织 administrator；普通成员只读，隐藏写按钮。跨组织/不可见目标同形 404，未登录 401，同组织无写权限 403。
- **安全边界**：名称/描述更新不修改 membership、密码、OIDC issuer/client、token、项目权限或站点内容；不触发退出所有会话。不引入组织删除/转让、账单、SCIM、域名认证、成员自动授权或新的组织创建流程。

页面支持 skeleton、资料为空、错误重试、未登录/无权限、保存冲突和撤权；失败保留输入但不得向另一组织恢复。冲突处理与空间一致。身份设置继续位于已有集成页。

## 6. 待实现的正式合同与数据演进

以下是目标设计，不是已存在接口；具体 OpenAPI 版本号/迁移编号由实施时基线分配。

- 扩展 Space/CreateSpace/UpdateSpace 正式 schema 与 TS/Go 生成物、protocol fixtures；slug 仅创建可写，UpdateSpace 不允许变更；PATCH 缺省字段保持原值，可空字段 null 清空。
- Space 创建保留 Idempotency-Key；全部字段参与请求指纹。更新复用强 ETag/If-Match、428/412 与现有授权/归档检查。完整响应参与 ETag；实际更新同事务记录审计/Outbox，no-op 不制造变更事件。
- 新增组织资料 `GET /organizations/{organizationId}` 与 `PATCH /organizations/{organizationId}`，返回 organizationId/name/description/authorization 与强 ETag。PATCH 只接受 name/description，至少一个字段，必需 If-Match。名称/描述不改变 ID 或权限代际语义；专用 metadata version 不复用权限 generation。
- forward migration 增补字段/约束/并发版本，旧迁移不改；空库与存量升级均验收。Space 存量默认值不触碰 Document；组织存量 description 为空。扩展 Core 事件/审计契约前先登记目标种类与写操作清单，不自行伪造已有事件。
- 成员/团队候选优先复用现有查询；若现有权限或分页无法满足 Space 合法候选，必须在合同任务中扩展正式查询，不能把整个组织成员列表当作有 Space 权限的集合。
- 合同滚动兼容需验证旧 name-only 创建与只改 name 的客户端；扩展读取响应是否被旧严格 validator 拒绝须实测。部署配套客户端/服务端的要求写明，不声称所有旧客户端天然兼容。

## 7. 验收矩阵（待运行）

| ID | 必须复验的结果 |
|---|---|
| S01 | 全字段创建→列表→详情→刷新，读取值一致；空值/边界/中文名称、自动 slug、并发重名 slug、幂等重放 |
| S02 | 更新 428/412、失败保留输入、no-op、审计与事务回滚；只读标识不能从 API 绕过 |
| S03 | 四类项目角色、Space 直接管理员、负责人无额外权、跨组织团队/人员、候选撤权不泄露 |
| S04 | 显式文档输入优先、语言继承、切换 Space 竞态、旧 name-only 客户端、存量升级 |
| S05 | 修改默认值前后既有文档/FAQ/Revision/Publication 不变，Project/Space 归档拒写 |
| O01 | settings 独立页面、深链/刷新/历史、切换组织、页头/导航与数据作用域一致 |
| O02 | GET/PATCH 资料持久化、ETag 冲突、组织管理员与项目管理员区别、跨组织 404、撤权 |
| O03 | 改名后所有 Shell 名称刷新；OIDC/密码/令牌/项目 ACL/Publication 未变；已有四个入口回归 |
| U01 | 加载/空/错/重试、dirty 离开确认、离线/401/403/404/409/412/422、提交防重复 |
| U02 | 1440/1024/768/390px，标签关联、Tab/Shift-Tab、焦点锁定与恢复、Esc、错误播报、主题对比度 |

截图只证明外观；权限、持久化、默认值和发布不变性须真实 Core/PostgreSQL 证据。

## 8. 承接

[实施计划](../plans/settings-completion-plan.md)；[ADR-050 提案](../adr/ADR-050-space-organization-settings.md)。现有合同仍有效；ADR-011 的 name-only 限制在正式合同任务完成时才由增补取代，其他授权/归档规则不变。本设计不是 V1 发布批准。
