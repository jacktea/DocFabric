# Design & Rule Traceability

Created: 2026-10-17

本表同时记录设计归属与实际证据。选定 ID 来自固定候选清单，与 [原型索引及本地纠正](../design/REVIEW-INDEX.md)共同使用；最终状态/业务规则以 [人工确认章节](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)为准。候选 JSON 的历史 Pending 元数据不推翻最终确认；不改写历史评审资产。

## 52 个页面/状态模板

本轮 = P8-T006 隔离复验。历史 = 前置 Issue/Gate 实际执行结果。fixture = 界面状态证据；权限、并发和发布语义以真实服务结果为准。关联原型的局部缺口和适用边界见各行及 [P8-T006 汇总](evidence/P8-T006.md#缺口与限制)。

| Key / 页面 | 选定 ID | 关联 Issue | 运行证据 |
|---|---|---|---|
| `site-settings` / 站点设置 | `e41b45ff97e440a9b20b53388aa851a3` | [P3-T001](phase-3/P3-T001.md), [P3-T012](phase-3/P3-T012.md) | 草稿条件保存、并发与活跃头隔离 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Sites。真实浏览器草稿设置与停用 [P3-T001](evidence/P3-T001.md)、[P3-T012](evidence/P3-T012.md)（历史）。 |
| `site-management` / 发布站点管理 | `fcd50070ba2c493ea4804779461d702d` | [P3-T001](phase-3/P3-T001.md) | 创建模板、权限过滤和列表 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Sites。真实管理浏览器列表、新建和进入设置 [P3-T001](evidence/P3-T001.md)（历史）。 |
| `documents` / 文档管理 | `1bfebb39ecba44d7bc775b4dd6c84205` | [P1-T004](phase-1/P1-T004.md), [P1-T012](phase-1/P1-T012.md), [P2-T003](phase-2/P2-T003.md), [P2-T015](phase-2/P2-T015.md) | 项目范围列表、快照分页和授权裁剪 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Documents/WorkingCopies。Chromium 筛选、空态和键盘横滚 [P2-T041](evidence/P2-T041.md)（历史 fixture）。 |
| `space-content` / 空间内容结构 | `1677ec2b21ab4fd4b0f515b45758fb12` | [P1-T003](phase-1/P1-T003.md), [P2-T004](phase-2/P2-T004.md) | 同一 identity 的多集合归属、可空 Primary、并发替换 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Collections/Documents。树与移除归属 [P2-T004](evidence/P2-T004.md)（历史 fixture）。 |
| `site-history` / 发布记录 | `2525022b538e46b8a9df2f23623f71f3` | [P3-T006](phase-3/P3-T006.md), [P3-T009](phase-3/P3-T009.md) | 构建记录含失败、激活记录及历史复用 [本轮 Core](evidence/logs/P8-T006/core-integration.log) PublicationBuilds/PublicationHistory。切换后列表刷新 [本轮发布 Chromium](evidence/logs/P8-T006/publication-chromium.log)。 |
| `document-editor` / 文档编辑器 | `2a1a373c9e1b44b6a5c595b7ebe21bdc` | [P1-T004](phase-1/P1-T004.md), [P2-T001](phase-2/P2-T001.md), [P2-T005](phase-2/P2-T005.md), [P2-T006](phase-2/P2-T006.md), [P2-T007](phase-2/P2-T007.md), [P2-T008](phase-2/P2-T008.md), [P2-T015](phase-2/P2-T015.md), [P8-T001](phase-8/P8-T001.md) | 工作副本保存、正式 KDoc、授权/条件写 [本轮 Core](evidence/logs/P8-T006/core-integration.log) WorkingCopies/Revisions。旧版真实浏览器编辑及新属性抽屉 [P2-T005](evidence/P2-T005.md)、[P2-T043](evidence/P2-T043.md)（历史）。 |
| `space-overview` / 空间概览 | `55434780443a4991890f936bc704e50c` | [P2-T004](phase-2/P2-T004.md) | Space 归档/掩码底层 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Spaces。空间指标、目录引用和概览 Tab [P2-T004](evidence/P2-T004.md)（历史 fixture）。 |
| `site-theme` / 站点主题 | `10b42562c1a24b8dbde7d8efa92b3d7d` | [P3-T004](phase-3/P3-T004.md) | 主题 Draft 隔离、解析与权限 [本轮 Core](evidence/logs/P8-T006/core-integration.log) SiteTheme。桌面/窄屏预览及对比提醒 [P3-T004](evidence/P3-T004.md)（历史）。 |
| `space-permissions` / 空间权限 | `1f3ef54bcad747e49515014e99126178` | [P1-T010](phase-1/P1-T010.md), [P2-T004](phase-2/P2-T004.md), [P2-T012](phase-2/P2-T012.md), [P7-T001](phase-7/P7-T001.md), [P7-T002](phase-7/P7-T002.md) | 继承、受限 Space、文档例外和最后管理员 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Permissions。管理权限解释 [P2-T012](evidence/P2-T012.md)、[P7-EXIT-r2](evidence/P7-EXIT-r2.md)（历史，含 fixture）。 |
| `shell` / 统一 Project Shell | `56ee1707da574ef894916e0c41cb9e51` | [P0-T016](phase-0/P0-T016.md), [P2-T002](phase-2/P2-T002.md) | 项目壳和窄屏快捷搜索 [本轮搜索 Chromium](evidence/logs/P8-T006/search-chromium.log)。Project 内无组织切换、键盘导航 [P2-T002](evidence/P2-T002.md)、[P2-T041](evidence/P2-T041.md)（历史 fixture）。 |
| `organization-switcher` / 组织切换浮层 | `5dd46fc9aeaf4c1b8296a782163f52b4` | [P0-T016](phase-0/P0-T016.md), [P2-T002](phase-2/P2-T002.md) | 切换会话和跨组织掩码 [本轮 Core](evidence/logs/P8-T006/core-integration.log) LocalAccounts/OrganizationMembers。仅 Hub 入口、焦点恢复 [P2-T002](evidence/P2-T002.md)、[P2-T041](evidence/P2-T041.md)（历史 fixture）。 |
| `site-navigation` / 站点导航 | `86c772520df9411da6105aced3355644` | [P3-T003](phase-3/P3-T003.md) | 动态/手动树、路由校验、条件写和 Space 隔离 [本轮 Core](evidence/logs/P8-T006/core-integration.log) SiteNavigation。真实配置旅程 [P3-T003](evidence/P3-T003.md)（历史）。 |
| `project-switcher` / 项目切换浮层 | `31cf40a88063478583b8063f78d5694c` | [P0-T016](phase-0/P0-T016.md), [P2-T002](phase-2/P2-T002.md) | 项目可见集合 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Projects。项目切换仍限当前组织，Tab/Esc 路径 [P2-T002](evidence/P2-T002.md)、[P2-T041](evidence/P2-T041.md)（历史 fixture）。 |
| `api-operations` / 接口阅读 | `6496c78b77f64de781896dbbc65c1672` | [P6-T004](phase-6/P6-T004.md) | 精确 API 阅读、Tag 与已弃用状态 [P6-T004](evidence/P6-T004.md)、[P2-T045](evidence/P2-T045.md)（历史 UI）。固定修订及操作投影 [本轮 Core](evidence/logs/P8-T006/core-integration.log) ApiDefinition/ApiPublication。 |
| `api-security` / 安全方案 | `e101194ac1294f9bb7e9a525681c3dcf` | [P6-T004](phase-6/P6-T004.md) | 继承、显式无鉴权和 OR/AND 呈现 [P6-T004](evidence/P6-T004.md)、[P2-T045](evidence/P2-T045.md)（历史 UI）。正式导入与固定 payload [本轮 Core](evidence/logs/P8-T006/core-integration.log) ApiDefinitionImport/ApiPublication。 |
| `snippet-editor` / 复用内容编辑器 | `ede9c4384b9646c786fbd4deb1dfd8a9` | [P1-T008](phase-1/P1-T008.md), [P2-T010](phase-2/P2-T010.md) | 保存无修订、精确提审批准与并发 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Snippets。真实历史浏览器编辑与四档布局 [P2-T010](evidence/P2-T010.md)、[P2-T043](evidence/P2-T043.md)。 |
| `assets` / 素材库与选择器 | `f5f6ecadf7ca4b28b1e19c302a8c1a86` | [P1-T007](phase-1/P1-T007.md), [P2-T009](phase-2/P2-T009.md), [P2-E12 重构计划](phase-2/asset-library-refactor-plan.md) | 原件、预览、替换和发布历史 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Assets/AssetPreview/AssetAdminMedia。真实查看器/上传/选择器 [本轮素材 Chromium](evidence/logs/P8-T006/asset-chromium.log)，覆盖 T042 曾超时的非空编辑器入口。 |
| `versions` / 产品版本 | `f02bdc8ccb33426b8de9c424de5f7339` | [P1-T009](phase-1/P1-T009.md), [P2-T011](phase-2/P2-T011.md) | 生命周期、重名、默认值、条件写和冻结 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Versions。历史真实 CRUD 和 Chromium 状态 [P2-T011](evidence/P2-T011.md)。 |
| `snippets` / 复用内容 | `63686ade1939488ba596880a439ccb65` | [P1-T008](phase-1/P1-T008.md), [P2-T010](phase-2/P2-T010.md) | 反向引用裁剪、锁定精确已批准修订和显式升级 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Snippets。管理列表及查看引用 [P2-T010](evidence/P2-T010.md)（历史）。 |
| `analytics` / 访问分析 | `c8dd944262a444de981417010176c182` | [P4-T006](phase-4/P4-T006.md), [P8-T004](phase-8/P8-T004.md), [P8-T005](phase-8/P8-T005.md), [P8-T006](phase-8/P8-T006.md) | 真实报告、分桶/访客日、分母、保留期、站点权限、四态和键盘/390px [本轮联调](evidence/P8-T006.md#治理与分析联调)。原口径 [P8-T005](evidence/P8-T005.md)。 |
| `members` / 项目成员与权限 | `0b523ac9fb0c4e389336e37402f5789f` | [P1-T010](phase-1/P1-T010.md), [P2-T012](phase-2/P2-T012.md), [P7-T001](phase-7/P7-T001.md), [P7-T002](phase-7/P7-T002.md), [P7-T006](phase-7/P7-T006.md) | 四角色、直接/团队继承、撤权和锁定管理员 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Permissions/LocalAccounts；真实迁移后身份 [P7-T008](evidence/P7-T008.md)、历史管理解释 [P7-EXIT-r2](evidence/P7-EXIT-r2.md)（含 fixture）。 |
| `organization` / 组织管理与身份集成 | `e9d2f35c73af40ad81a8810966f4438a` | [P1-T001](phase-1/P1-T001.md), [P7-T001](phase-7/P7-T001.md), [P7-T002](phase-7/P7-T002.md), [P7-T003](phase-7/P7-T003.md), [P7-T006](phase-7/P7-T006.md) | 组织成员新增/移除/撤权、密码与 session 范围 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Identity/OrganizationMembers/LocalAccounts。团队与 OIDC 页面证据 [P7-EXIT-r2](evidence/P7-EXIT-r2.md)（管理 UI 有 fixture，IdP 为 stub）。 |
| `project-settings` / 项目设置 | `8c2535dcecfb4c51a60002373fcbfb38` | [P1-T002](phase-1/P1-T002.md), [P2-T011](phase-2/P2-T011.md) | 条件更新、失败原子性、归档冻结 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Projects/Versions。脏状态、取消与真实保存 [P2-T011](evidence/P2-T011.md)（历史）。 |
| `publication` / 发布详情与激活 | `18c7f9d1a4f6471e8536625f93d3e645` | [P3-T005](phase-3/P3-T005.md), [P3-T006](phase-3/P3-T006.md), [P3-T008](phase-3/P3-T008.md), [P3-T014](phase-3/P3-T014.md) | 快照、真实构建、失败/重试、精确比较/激活和权限 [本轮发布 Chromium](evidence/logs/P8-T006/publication-chromium.log)、[本轮 Core](evidence/logs/P8-T006/core-integration.log) PublicationBuilds/PublicationActivation。 |
| `rollback` / 历史发布回滚 | `0edd79c1ad1e4d6d9cea13475392bf4c` | [P3-T009](phase-3/P3-T009.md), [P3-T014](phase-3/P3-T014.md) | 第二次激活后回第一成功构建，权限和冲突 [本轮发布 Chromium](evidence/logs/P8-T006/publication-chromium.log)、[本轮 Core](evidence/logs/P8-T006/core-integration.log) PublicationHistory/PublishingJoint。历史制品缺失与拒绝 [P3-T009](evidence/P3-T009.md)。 |
| `site-overview` / 站点概览 | `e13de79e2ab144019f624893444e5325` | [P3-T001](phase-3/P3-T001.md) | 站点概要、当前发布和候选状态 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Sites/PublicationHistory。真实管理浏览器 [P3-T001](evidence/P3-T001.md)（历史）。 |
| `site-access` / 访问与鉴权 | `b66cb4a5efe4468491a2f325956e1247` | [P3-T011](phase-3/P3-T011.md), [P7-T004](phase-7/P7-T004.md), [P7-T006](phase-7/P7-T006.md) | 公开风险确认与显式停用 [本轮 Core](evidence/logs/P8-T006/core-integration.log) SiteAudienceRisk/SiteDeactivation；正式受限快照/SSO/撤权 [P7-EXIT-r2](evidence/P7-EXIT-r2.md)（历史 stub IdP）。 |
| `space-management` / 知识空间管理 | `5381cb407acd4f02b3c9dacdaa087597` | [P1-T002](phase-1/P1-T002.md), [P2-T004](phase-2/P2-T004.md) | Space 新建、同名/并发、归档与读取掩码 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Spaces。加载/空/错/归档画面 [P2-T004](evidence/P2-T004.md)（历史 fixture）。 |
| `project-hub` / 组织项目中心 | `40d2538ce25d448aa1792a7798d11432` | [P0-T016](phase-0/P0-T016.md), [P1-T001](phase-1/P1-T001.md), [P2-T002](phase-2/P2-T002.md) | 可访问项目/组织和密码会话 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Projects/LocalAccounts。网格/列表、筛选和移动导航 [P2-T041](evidence/P2-T041.md)（历史 fixture）。 |
| `faq-management` / FAQ 管理 | `ada5d4798422499096023a1174c57049` | [P5-T001](phase-5/P5-T001.md), [P5-T002](phase-5/P5-T002.md), [P5-T003](phase-5/P5-T003.md), [P5-T005](phase-5/P5-T005.md) | 项目级 FAQ、分类过滤和授权 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Faq/FaqClassification。真实管理 Chromium 保存/分类 [P5-EXIT](evidence/P5-EXIT.md)（历史），FAQ 搜索命中跳转 [本轮搜索 Chromium](evidence/logs/P8-T006/search-chromium.log)。 |
| `faq-editor` / FAQ 编辑器 | `40155919caa34f0285b7c49a3212501d` | [P5-T001](phase-5/P5-T001.md), [P5-T002](phase-5/P5-T002.md), [P5-T003](phase-5/P5-T003.md) | 普通保存、真实 412、精确提审/批准、分类与关联文档 [P5-EXIT](evidence/P5-EXIT.md)（历史真实 Chromium）和 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Faq/FaqClassification。负责人属性无当前契约。 |
| `api-overview` / API 定义概览 | `33fdcd0a6b354a5a99cd40169e3b8a08` | [P6-T003](phase-6/P6-T003.md) | 精确修订、无修订空态、负责人、权限 [P2-T045](evidence/P2-T045.md)、[P6-T003](evidence/P6-T003.md)（历史 UI 含 fixture）。定义 API [本轮 Core](evidence/logs/P8-T006/core-integration.log) ApiDefinition。 |
| `reader-article` / 文档阅读 | `556b55bfc8d04c4eb12c7f54b39b5832` | [P0-T017](phase-0/P0-T017.md), [P3-T010](phase-3/P3-T010.md), [P8-T004](phase-8/P8-T004.md) | 当前发布/资源字节和反馈端点 [本轮 Core](evidence/logs/P8-T006/core-integration.log) PublicReader/AnalyticsEvents。真实读者排版、拒绝页和反馈 Chromium [P2-T045](evidence/P2-T045.md)、[P8-T004](evidence/P8-T004.md)（历史）。 |
| `reader-faq` / FAQ 阅读 | `49c986deee8e4cf38618b3d296a18fe9` | [P5-T004](phase-5/P5-T004.md), [P5-T005](phase-5/P5-T005.md) | 从激活 manifest 取精确 FAQ、历史不变 [本轮 Core](evidence/logs/P8-T006/core-integration.log) FaqPublication。真实站点分类/过滤、回退徽标、键盘/768px [P5-EXIT](evidence/P5-EXIT.md)（历史）。 |
| `reader-home` / 帮助中心首页 | `d43385ccb5774de59345cc64c14655fc` | [P3-T010](phase-3/P3-T010.md), [P3-T014](phase-3/P3-T014.md), [P5-T004](phase-5/P5-T004.md) | 来源为激活 Publication [本轮 Core](evidence/logs/P8-T006/core-integration.log) PublicReader/PublishingJoint。真实导出首页、FAQ 分类计数及空态 [P3-T010](evidence/P3-T010.md)、[P5-EXIT](evidence/P5-EXIT.md)（历史）。 |
| `api-schemas` / 数据模型 | `3bb9df5263284834a0210234c0a17e28` | [P6-T004](phase-6/P6-T004.md) | OpenAPI 3.1 的 null、递归模型和未解析引用 [P6-T004](evidence/P6-T004.md)（历史运行，错误态有 fixture）。管理 UI 四档 [P2-T045](evidence/P2-T045.md)。 |
| `api-revisions` / 修订与验证 | `af237d437d9c4e8eab235e17cafc5371` | [P6-T001](phase-6/P6-T001.md), [P6-T002](phase-6/P6-T002.md), [P6-T003](phase-6/P6-T003.md), [P6-T005](phase-6/P6-T005.md) | 不可变修订、诊断、失败无修订号空洞 [本轮 Core](evidence/logs/P8-T006/core-integration.log) ApiDefinitionImport/ApiDefinition。浏览器修订页和诊断 [P2-T045](evidence/P2-T045.md)（历史）；端点级 diff 仍缺 [P6-EXIT](evidence/P6-EXIT.md)。 |
| `api-settings` / 设置与导入 | `cf08eb88ee664609b5e4f7f599868ea5` | [P6-T002](phase-6/P6-T002.md), [P6-T003](phase-6/P6-T003.md) | 有效/告警/阻断导入与归档/条件写 [本轮 Core](evidence/logs/P8-T006/core-integration.log) ApiDefinitionImport/ApiDefinition；导入与错误/授权状态 [P2-T045](evidence/P2-T045.md)（历史 UI 含 fixture）。 |
| `governance` / 内容治理 | `eaa393f4f38e4888bb7c00324eda484a` | [P8-T001](phase-8/P8-T001.md), [P8-T002](phase-8/P8-T002.md), [P8-T003](phase-8/P8-T003.md), [P8-T006](phase-8/P8-T006.md) | 同一真实项目的 summary、当前草稿与固定制品、权限裁剪、复核对话框及键盘/390px [本轮联调](evidence/P8-T006.md#治理与分析联调)；真实游标、Space 权限与错误矩阵 [本轮 Core](evidence/logs/P8-T006/core-integration.log) ProjectGovernance。窄屏面包屑文案缺口见联调。 |
| `project-search` / 管理端搜索 | `ce18655b44aa48dd935183fc8eae0953` | [P4-T001](phase-4/P4-T001.md), [P4-T002](phase-4/P4-T002.md), [P4-T003](phase-4/P4-T003.md), [P4-T007](phase-4/P4-T007.md), [P4-T008](phase-4/P4-T008.md), [P7-T005](phase-7/P7-T005.md) | 真实登录、焦点转交、全文/快捷结果直达、窄屏、Meili 503 及撤权 [本轮搜索 Chromium](evidence/logs/P8-T006/search-chromium.log)；索引隔离 [本轮 Core](evidence/logs/P8-T006/core-integration.log) SearchJoint。 |
| `site-sources` / 内容来源 | `6ce728d26c1242fc898d47a1f6b9d9c9` | [P3-T002](phase-3/P3-T002.md), [P3-T005](phase-3/P3-T005.md), [P3-T012](phase-3/P3-T012.md), [P5-T004](phase-5/P5-T004.md), [P6-T005](phase-6/P6-T005.md) | 去重、排除诊断、固定精确修订、缺 Locale 策略 [本轮 Core](evidence/logs/P8-T006/core-integration.log) SiteSources/SitePublications。真实来源配置与 FAQ 过滤/count [P5-EXIT](evidence/P5-EXIT.md)（历史），API 固定 [P6-EXIT](evidence/P6-EXIT.md)。 |
| `project-overview` / 项目总览 | `48767a8c08654052b7a7f1d3e6bee3e4` | [P2-T014](phase-2/P2-T014.md), [P3-T001](phase-3/P3-T001.md), [P8-T003](phase-8/P8-T003.md) | 总览至快捷搜索 [本轮搜索 Chromium](evidence/logs/P8-T006/search-chromium.log)。最多三个固定 Site/我的待审与布局 [P2-T014](evidence/P2-T014.md)、[P2-T041](evidence/P2-T041.md)（历史）；治理计数入口 [P8-T003](evidence/P8-T003.md)（历史 fixture）。 |
| `preview` / 草稿预览与解析 | `1d98e9d9bf7848bab6433741fedcdd0c` | [P3-T007](phase-3/P3-T007.md) | 快照与条件令牌、草稿变更后失效、阻断/权限/并发 [本轮 Core](evidence/logs/P8-T006/core-integration.log) SitePreviews。已授权浏览器预览 [P3-T007](evidence/P3-T007.md)（历史）。 |
| `reader-search` / 站内搜索 | `814def0976a1498d853548dcf39cbefb` | [P4-T001](phase-4/P4-T001.md), [P4-T004](phase-4/P4-T004.md), [P4-T005](phase-4/P4-T005.md), [P4-T007](phase-4/P4-T007.md), [P4-T008](phase-4/P4-T008.md), [P5-T005](phase-5/P5-T005.md), [P6-T007](phase-6/P6-T007.md), [P7-T005](phase-7/P7-T005.md) | 真实 Meili 活跃发布、文档/FAQ/API 对应范围、切换/撤权 [本轮 Core](evidence/logs/P8-T006/core-integration.log) ReaderSearch/SearchJoint/FaqPublication/ApiPublication、[P6-EXIT](evidence/P6-EXIT.md)；读者过滤/窄屏 [P5-EXIT](evidence/P5-EXIT.md)、[P2-T045](evidence/P2-T045.md)（历史）。 |
| `developer` / 开发者 API Reference | `8285f62a855f4c1991be8e483614854b` | [P6-T006](phase-6/P6-T006.md), [P6-T007](phase-6/P6-T007.md) | 当前发布固定 API Revision/Payload [本轮 Core](evidence/logs/P8-T006/core-integration.log) ApiPublication。真实发布→导航/模型/代码示例与窄屏 [P6-T006](evidence/P6-T006.md)、[P2-T045](evidence/P2-T045.md)（历史）。 |
| `internal` / 内部知识站与认证状态 | `90647191150d44a895c72d854d15d2e9` | [P7-T003](phase-7/P7-T003.md), [P7-T004](phase-7/P7-T004.md), [P7-T005](phase-7/P7-T005.md), [P7-T006](phase-7/P7-T006.md) | 受限读者 401/403/授权和即时撤权 [本轮 Core](evidence/logs/P8-T006/core-integration.log) PublicReader/ReaderSearch；正式 restricted 制品和真实 SSR/浏览器 + stub IdP [P7-EXIT-r2](evidence/P7-EXIT-r2.md)（历史）。 |
| `api-management` / API 定义管理 | `a44b3ca3da2b470d8d19ba12cbac5ab9` | [P6-T001](phase-6/P6-T001.md), [P6-T003](phase-6/P6-T003.md), [P6-T007](phase-6/P6-T007.md) | 授权、归档、导入/删除和只读历史 [本轮 Core](evidence/logs/P8-T006/core-integration.log) ApiDefinition/ApiDefinitionImport；管理列表/空态 [P6-T003](evidence/P6-T003.md)、[P2-T045](evidence/P2-T045.md)（历史，含 UI fixture）。 |
| `revision-review` / 修订审阅与差异 | `8dc9c4d65ee340aaa13d9ce165f2ce5e` | [P1-T006](phase-1/P1-T006.md), [P1-T012](phase-1/P1-T012.md), [P2-T008](phase-2/P2-T008.md) | 精确目标、理由、权限拒绝、键盘批准和发布指针原样 [本轮发布 Chromium](evidence/logs/P8-T006/publication-chromium.log)；冲突/原子性 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Revisions。 |
| `editor-conflict` / 保存恢复与并发冲突 | `b6e1151d2e204b74982b204d931d1f32` | [P1-T005](phase-1/P1-T005.md), [P2-T007](phase-2/P2-T007.md) | 并发条件写、失败保留和回滚重试 [本轮 Core](evidence/logs/P8-T006/core-integration.log) WorkingCopies；真实浏览器 412、离线恢复、复制、显式丢弃和焦点 [P2-T007](evidence/P2-T007.md)、[P2-T043](evidence/P2-T043.md)（历史）。 |
| `onboarding` / 首次使用引导 | `6ad8222f26f5413492df49823e9312d4` | [P3-T013](phase-3/P3-T013.md) | 恢复、暂停/继续、首个项目到显式激活、实际进度和权限 [P3-T013](evidence/P3-T013.md)（历史真实栈/浏览器）。本轮复跑其对应接口 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Projects/PublishingJoint。 |
| `space-settings` / 空间设置 | `fe3eb236c4dc46f6b843ff5a5cc600ff` | [P1-T002](phase-1/P1-T002.md), [P2-T004](phase-2/P2-T004.md) | Space 条件保存、越权、归档后冻结可读取 [本轮 Core](evidence/logs/P8-T006/core-integration.log) Spaces；设置与确认交互 [P2-T004](evidence/P2-T004.md)（历史 fixture）。 |
| `responsive` / 响应式与共享交互状态 | `6e31a1ecf5be41b091a4796604065458` | [P2-T013](phase-2/P2-T013.md), [P2-T015](phase-2/P2-T015.md), [P3-T014](phase-3/P3-T014.md), [P4-T008](phase-4/P4-T008.md), [P7-T006](phase-7/P7-T006.md), [P8-T006](phase-8/P8-T006.md) | 真实 Chromium 390px 治理/Analytics、键盘状态与复核 Tab/Esc [本轮联调](evidence/P8-T006.md#治理与分析联调)；审阅/发布 1024/768/390 [本轮发布 Chromium](evidence/logs/P8-T006/publication-chromium.log)；桌面和窄屏焦点基线 [P2-T013](evidence/P2-T013.md)。读屏和真实触屏待验证。 |

## 10 项冻结业务规则

| 规则 | 关联 Issue | 必须取得的验收证据 | 运行证据 |
|---|---|---|---|
| 1 — Snippet 精确已批准修订与显式升级 | [P0-T004](phase-0/P0-T004.md), [P0-T007](phase-0/P0-T007.md), [P1-T008](phase-1/P1-T008.md), [P2-T010](phase-2/P2-T010.md), [P3-T005](phase-3/P3-T005.md) | 新 Snippet 不静默改消费者；升级只改 WorkingCopy 并重新提审，历史快照保持。 | [本轮 Core](evidence/logs/P8-T006/core-integration.log) Snippets/PublishingJoint，执行精确批准、消费者显式升级后重新提审、旧修订保留。[P2-T010](evidence/P2-T010.md)。 |
| 2 — Asset 新版本与 AltText 覆写 | [P0-T004](phase-0/P0-T004.md), [P0-T007](phase-0/P0-T007.md), [P1-T007](phase-1/P1-T007.md), [P2-T009](phase-2/P2-T009.md), [P3-T005](phase-3/P3-T005.md) | 替换后旧 Asset 版本仍可读取；默认与 image 覆写独立，旧 Publication 不变。 | [本轮 Core](evidence/logs/P8-T006/core-integration.log) Assets/AssetPreview/PublishingJoint，精确版本、替换及回滚复用；独立 AltText 与浏览器选择器 [本轮素材 Chromium](evidence/logs/P8-T006/asset-chromium.log)。 |
| 3 — 四类角色与发布授权 | [P0-T003](phase-0/P0-T003.md), [P1-T010](phase-1/P1-T010.md), [P2-T012](phase-2/P2-T012.md), [P3-T008](phase-3/P3-T008.md), [P3-T009](phase-3/P3-T009.md), [P7-T006](phase-7/P7-T006.md) | 编辑/审核/查看等按动作矩阵验证；构建/激活/回滚限项目管理员或站点负责人。 | [本轮 Core](evidence/logs/P8-T006/core-integration.log) Permissions/PublicationActivation/PublicationHistory + [本轮发布 Chromium](evidence/logs/P8-T006/publication-chromium.log)，校验角色、站点负责人、跨范围拒绝与实际回滚。[P7-EXIT-r2](evidence/P7-EXIT-r2.md)。 |
| 4 — Audience 分类与公开风险确认 | [P0-T007](phase-0/P0-T007.md), [P2-T006](phase-2/P2-T006.md), [P3-T011](phase-3/P3-T011.md), [P7-T004](phase-7/P7-T004.md) | 不把标签当鉴权；公开包含非 Public 标签需管理员确认，真实受限访问另外验证。 | [本轮 Core](evidence/logs/P8-T006/core-integration.log) SiteAudienceRisk/PublishingJoint，公开非 Public 风险、精确管理员确认及拒绝。受限站单独鉴权 [P7-EXIT-r2](evidence/P7-EXIT-r2.md)。 |
| 5 — Locale 告警隐藏或显式回退 | [P0-T007](phase-0/P0-T007.md), [P0-T008](phase-0/P0-T008.md), [P3-T002](phase-3/P3-T002.md), [P3-T010](phase-3/P3-T010.md) | 缺目标语言批准变体时默认隐藏并告警；开启回退时明确实际语言/未翻译提示。 | [本轮 Core](evidence/logs/P8-T006/core-integration.log) SiteSources/SitePublications/PublishingJoint，缺变体隐藏/告警或明示 fallback；真实 Reader 回退徽标 [P5-EXIT](evidence/P5-EXIT.md)（历史）。 |
| 6 — Build/Activate 分离与可选自动激活 | [P0-T003](phase-0/P0-T003.md), [P3-T006](phase-3/P3-T006.md), [P3-T007](phase-3/P3-T007.md), [P3-T008](phase-3/P3-T008.md), [P3-T009](phase-3/P3-T009.md) | 成功构建默认待激活；自动激活须事前勾选且无告警；回滚不重建。 | [本轮 Core](evidence/logs/P8-T006/core-integration.log) PublicationActivation/PublicationHistory，显式激活、预选且零告警才自动激活、失败保留/原子切换与复用制品；[本轮发布 Chromium](evidence/logs/P8-T006/publication-chromium.log)。 |
| 7 — Project/Space 归档与显式停站 | [P1-T002](phase-1/P1-T002.md), [P3-T002](phase-3/P3-T002.md), [P3-T012](phase-3/P3-T012.md), [P3-T014](phase-3/P3-T014.md) | 归档禁止新建/编辑/构建；Space 后续解析默认排除并提示，线上保留，停用明确执行。 | [本轮 Core](evidence/logs/P8-T006/core-integration.log) Spaces/SiteDeactivation/PublishingJoint，冻结、排除告警与线上 head 保持，显式停用才返回同形 404。[P3-T012](evidence/P3-T012.md)。 |
| 8 — 默认产品版本只影响后续初始值 | [P1-T009](phase-1/P1-T009.md), [P2-T011](phase-2/P2-T011.md), [P3-T001](phase-3/P3-T001.md), [P5-T001](phase-5/P5-T001.md) | 变更默认值前后对照既有文档/站点不被改写，后续新建文档/FAQ/Site 使用新初始值。 | [本轮 Core](evidence/logs/P8-T006/core-integration.log) Versions/Faq/Sites/PublishingJoint，默认仅给后续新建用，既有来源/快照不变。[P3-T014](evidence/P3-T014.md)。 |
| 9 — 两类搜索物理隔离 | [P0-T003](phase-0/P0-T003.md), [P4-T001](phase-4/P4-T001.md), [P4-T008](phase-4/P4-T008.md), [P5-T005](phase-5/P5-T005.md), [P6-T007](phase-6/P6-T007.md), [P7-T005](phase-7/P7-T005.md) | 管理包含授权全状态；读者严格当前 Publication，无权限标题/计数不泄露，激活/回滚/撤权均回归。 | [本轮 Core](evidence/logs/P8-T006/core-integration.log) SearchJoint/ReaderSearch，管理全态与读者当前 Publication 两个索引，激活/回滚变化；[本轮搜索 Chromium](evidence/logs/P8-T006/search-chromium.log) 复跑撤权后无标题/计数。 |
| 10 — Analytics 口径与保留期 | [P4-T006](phase-4/P4-T006.md), [P8-T004](phase-8/P8-T004.md), [P8-T005](phase-8/P8-T005.md) | PV/UV/无结果率/有帮助率按冻结口径，零分母明确；明细 90 天、日聚合长期保留。 | [本轮联调](evidence/P8-T006.md#治理与分析联调) 两个 UTC 桶、6 PV、3 访客日、1/3 零结果和 2/3 有帮助率、零分母、95 天历史聚合与逾 90 天的词条裁剪。[P8-T004](evidence/P8-T004.md) 保留期命令。 |

## 额外跨阶段约束

- 保存/提审/批准/发布分离：P1-T005/006、P2-T007/008、P3-T014、P4-T008 以真实流程验证。
- 保存冲突采用原图视觉与本地修正版安全语义：P0-T010、P1-T005、P2-T007；同文档同批准基准，保留/复制输入、重新加载前二次丢弃确认、无 Branch。
- Organization/Project Shell 边界：P0-T016、P2-T002，组织切换在 Hub，不在 Project 内。
- Collection/Document/Nav 分离：P1-T003/004、P2-T004/005、P3-T003；多 occurrence 不复制 identity 或 WorkingCopy。
- 基础权限不能推迟到 Phase 7：P1-T010 必须在 Core 实际业务路径生效；Phase 7 只增强 Team/OIDC/私有运行与权限解释。
- 键盘/焦点/读屏与响应式：P2-T013 及所有模块适用状态；以 [状态验收矩阵](../design/STATE-ACCEPTANCE-MATRIX.md)逐项关联结果，截图不代替功能/权限/可访问性实测。
- P8-T006 汇总逐行运行证据。[P8-EXIT](evidence/P8-EXIT.md) 复核全部 52 个模板与 10 条规则，补跑受限站 SSO/撤权、Reader 跨域反馈及统计保留期，并记录适用的历史、fixture 和待验证边界。

## 回填规则

Issue 实现并经 Review 后，将对应行运行证据链接到该 Issue 的 Execution Record 或实际测试/截图/报告。一个 Issue 可能覆盖多行，也可能只覆盖某行的一部分；注明具体状态与尚缺模块。最终 Gate 仍须检查跨模块一致性，不能仅统计已链接的行数。

## 文档链接增补（2026-11-16，仅规划）

| 设计面 | 新增任务 | 验收范围／证据状态 |
|---|---|---|
| document-editor、保存冲突、管理搜索、共享键盘／窄屏状态 | P2-T047、P2-T048、P2-T049 | Spec L01–L03/L10–L12；未实施、未验证 |
| 内容来源、草稿预览、发布构建、Reader、受限站点、回滚 | P3-T015 | Spec L03–L09/L11/L12；未实施、未验证 |
| 跨站点引用 | P3-T016 | 仅设计，未冻结新行为，不声称既有原型已批准扩展 |

详见 [文档链接 Spec](../design/document-links-spec.md)；登记不替代历史证据或新功能验收。

## 空间与组织设置覆盖补齐（2026-11-16）

| 设计 | 缺口承接 | 验收 |
|---|---|---|
| 知识空间管理/设置原型 | P2-T050/P2-T051 | S01–S05、U01/U02 |
| 组织管理导航及新增基本资料页 | P7-T010/P7-T011 | O01–O03、U01/U02 |
| 真实联合验收 | P2-T052 | 全矩阵 |

[规格](../design/space-organization-settings-spec.md)为新增设计；尚未运行验收，不改历史完成记录。

## 2026-11-17 管理端 UI 体系改造覆盖（待实施）

P2-E16 / P2-T053～T067 覆盖全部管理端与共享编辑器 React 控件；既有 52 原型及业务规则继续有效。[文件迁移清单](../design/admin-ui-migration-inventory.json)登记 115 个 TSX 的任务归属（101 admin + 14 editor React），[U01–U12](../design/admin-ui-acceptance-matrix.md)连接工具链、主题、状态、权限、并发、发布不可变性、编辑器、可访问性、响应式、性能与清退。全部 Planned/未验证；历史业务通过记录不能自动转换为改造验收通过。
