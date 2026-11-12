# Design & Rule Traceability

Created: 2026-10-17

本表记录计划覆盖，不是实现通过记录。选定 ID 来自固定候选清单，与 [原型索引及本地纠正](../design/REVIEW-INDEX.md)共同使用；最终状态/业务规则以 [人工确认章节](../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)为准。候选 JSON 的历史 Pending 元数据不推翻最终确认；不改写历史评审资产。

## 52 个页面/状态模板

每行关联全部相关 Issue；其中较早阶段可能仅实现骨架或部分数据，最终覆盖还需相应后续模块及 Gate。响应式/共享状态由 P2-T013 建立基础，各模块逐项接入，并由阶段 Gate 复核，不是一次性截图验收。

| Key / 页面 | 选定 ID | 关联 Issue | 运行证据 |
|---|---|---|---|
| `site-settings` / 站点设置 | `e41b45ff97e440a9b20b53388aa851a3` | [P3-T001](phase-3/P3-T001.md), [P3-T012](phase-3/P3-T012.md) | 待实现 |
| `site-management` / 发布站点管理 | `fcd50070ba2c493ea4804779461d702d` | [P3-T001](phase-3/P3-T001.md) | 待实现 |
| `documents` / 文档管理 | `1bfebb39ecba44d7bc775b4dd6c84205` | [P1-T004](phase-1/P1-T004.md), [P1-T012](phase-1/P1-T012.md), [P2-T003](phase-2/P2-T003.md), [P2-T015](phase-2/P2-T015.md) | 待实现 |
| `space-content` / 空间内容结构 | `1677ec2b21ab4fd4b0f515b45758fb12` | [P1-T003](phase-1/P1-T003.md), [P2-T004](phase-2/P2-T004.md) | 待实现 |
| `site-history` / 发布记录 | `2525022b538e46b8a9df2f23623f71f3` | [P3-T006](phase-3/P3-T006.md), [P3-T009](phase-3/P3-T009.md) | 待实现 |
| `document-editor` / 文档编辑器 | `2a1a373c9e1b44b6a5c595b7ebe21bdc` | [P1-T004](phase-1/P1-T004.md), [P2-T001](phase-2/P2-T001.md), [P2-T005](phase-2/P2-T005.md), [P2-T006](phase-2/P2-T006.md), [P2-T007](phase-2/P2-T007.md), [P2-T008](phase-2/P2-T008.md), [P2-T015](phase-2/P2-T015.md), [P8-T001](phase-8/P8-T001.md) | 待实现 |
| `space-overview` / 空间概览 | `55434780443a4991890f936bc704e50c` | [P2-T004](phase-2/P2-T004.md) | 待实现 |
| `site-theme` / 站点主题 | `10b42562c1a24b8dbde7d8efa92b3d7d` | [P3-T004](phase-3/P3-T004.md) | 待实现 |
| `space-permissions` / 空间权限 | `1f3ef54bcad747e49515014e99126178` | [P1-T010](phase-1/P1-T010.md), [P2-T004](phase-2/P2-T004.md), [P2-T012](phase-2/P2-T012.md), [P7-T001](phase-7/P7-T001.md), [P7-T002](phase-7/P7-T002.md) | 待实现 |
| `shell` / 统一 Project Shell | `56ee1707da574ef894916e0c41cb9e51` | [P0-T016](phase-0/P0-T016.md), [P2-T002](phase-2/P2-T002.md) | 待实现 |
| `organization-switcher` / 组织切换浮层 | `5dd46fc9aeaf4c1b8296a782163f52b4` | [P0-T016](phase-0/P0-T016.md), [P2-T002](phase-2/P2-T002.md) | 待实现 |
| `site-navigation` / 站点导航 | `86c772520df9411da6105aced3355644` | [P3-T003](phase-3/P3-T003.md) | 待实现 |
| `project-switcher` / 项目切换浮层 | `31cf40a88063478583b8063f78d5694c` | [P0-T016](phase-0/P0-T016.md), [P2-T002](phase-2/P2-T002.md) | 待实现 |
| `api-operations` / 接口阅读 | `6496c78b77f64de781896dbbc65c1672` | [P6-T004](phase-6/P6-T004.md) | 待实现 |
| `api-security` / 安全方案 | `e101194ac1294f9bb7e9a525681c3dcf` | [P6-T004](phase-6/P6-T004.md) | 待实现 |
| `snippet-editor` / 复用内容编辑器 | `ede9c4384b9646c786fbd4deb1dfd8a9` | [P1-T008](phase-1/P1-T008.md), [P2-T010](phase-2/P2-T010.md) | 待实现 |
| `assets` / 素材库与选择器 | `f5f6ecadf7ca4b28b1e19c302a8c1a86` | [P1-T007](phase-1/P1-T007.md), [P2-T009](phase-2/P2-T009.md), [P2-E12 重构计划](phase-2/asset-library-refactor-plan.md) | [基础素材库](evidence/P2-T009.md)、[查询](evidence/P2-T036.md)、[版本预览](evidence/P2-T037.md)；管理端接入及目录待实施 |
| `versions` / 产品版本 | `f02bdc8ccb33426b8de9c424de5f7339` | [P1-T009](phase-1/P1-T009.md), [P2-T011](phase-2/P2-T011.md) | 待实现 |
| `snippets` / 复用内容 | `63686ade1939488ba596880a439ccb65` | [P1-T008](phase-1/P1-T008.md), [P2-T010](phase-2/P2-T010.md) | 待实现 |
| `analytics` / 访问分析 | `c8dd944262a444de981417010176c182` | [P4-T006](phase-4/P4-T006.md), [P8-T004](phase-8/P8-T004.md), [P8-T005](phase-8/P8-T005.md), [P8-T006](phase-8/P8-T006.md) | 待实现 |
| `members` / 项目成员与权限 | `0b523ac9fb0c4e389336e37402f5789f` | [P1-T010](phase-1/P1-T010.md), [P2-T012](phase-2/P2-T012.md), [P7-T001](phase-7/P7-T001.md), [P7-T002](phase-7/P7-T002.md), [P7-T006](phase-7/P7-T006.md) | 待实现 |
| `organization` / 组织管理与身份集成 | `e9d2f35c73af40ad81a8810966f4438a` | [P1-T001](phase-1/P1-T001.md), [P7-T001](phase-7/P7-T001.md), [P7-T002](phase-7/P7-T002.md), [P7-T003](phase-7/P7-T003.md), [P7-T006](phase-7/P7-T006.md) | 待实现 |
| `project-settings` / 项目设置 | `8c2535dcecfb4c51a60002373fcbfb38` | [P1-T002](phase-1/P1-T002.md), [P2-T011](phase-2/P2-T011.md) | 待实现 |
| `publication` / 发布详情与激活 | `18c7f9d1a4f6471e8536625f93d3e645` | [P3-T005](phase-3/P3-T005.md), [P3-T006](phase-3/P3-T006.md), [P3-T008](phase-3/P3-T008.md), [P3-T014](phase-3/P3-T014.md) | 待实现 |
| `rollback` / 历史发布回滚 | `0edd79c1ad1e4d6d9cea13475392bf4c` | [P3-T009](phase-3/P3-T009.md), [P3-T014](phase-3/P3-T014.md) | 待实现 |
| `site-overview` / 站点概览 | `e13de79e2ab144019f624893444e5325` | [P3-T001](phase-3/P3-T001.md) | 待实现 |
| `site-access` / 访问与鉴权 | `b66cb4a5efe4468491a2f325956e1247` | [P3-T011](phase-3/P3-T011.md), [P7-T004](phase-7/P7-T004.md), [P7-T006](phase-7/P7-T006.md) | 待实现 |
| `space-management` / 知识空间管理 | `5381cb407acd4f02b3c9dacdaa087597` | [P1-T002](phase-1/P1-T002.md), [P2-T004](phase-2/P2-T004.md) | 待实现 |
| `project-hub` / 组织项目中心 | `40d2538ce25d448aa1792a7798d11432` | [P0-T016](phase-0/P0-T016.md), [P1-T001](phase-1/P1-T001.md), [P2-T002](phase-2/P2-T002.md) | 待实现 |
| `faq-management` / FAQ 管理 | `ada5d4798422499096023a1174c57049` | [P5-T001](phase-5/P5-T001.md), [P5-T002](phase-5/P5-T002.md), [P5-T003](phase-5/P5-T003.md), [P5-T005](phase-5/P5-T005.md) | P5-T003 已实现（管理列表+分类管理）；P5-T005 已实现管理列表服务端 FAQ 检索与命中导航 |
| `faq-editor` / FAQ 编辑器 | `40155919caa34f0285b7c49a3212501d` | [P5-T001](phase-5/P5-T001.md), [P5-T002](phase-5/P5-T002.md), [P5-T003](phase-5/P5-T003.md) | P5-T003 已实现（受限块编辑器+属性面板+冲突/历史；负责人字段契约未含，未交付） |
| `api-overview` / API 定义概览 | `33fdcd0a6b354a5a99cd40169e3b8a08` | [P6-T003](phase-6/P6-T003.md) | 待实现 |
| `reader-article` / 文档阅读 | `556b55bfc8d04c4eb12c7f54b39b5832` | [P0-T017](phase-0/P0-T017.md), [P3-T010](phase-3/P3-T010.md), [P8-T004](phase-8/P8-T004.md) | 待实现 |
| `reader-faq` / FAQ 阅读 | `49c986deee8e4cf38618b3d296a18fe9` | [P5-T004](phase-5/P5-T004.md), [P5-T005](phase-5/P5-T005.md) | P5-T004 已实现（FAQ index/detail、分类过滤与计数、回退徽标、键盘/768px）；P5-T005 已实现读者 FAQ 搜索/`<mark>`/分类 facet 与真实入口 |
| `reader-home` / 帮助中心首页 | `d43385ccb5774de59345cc64c14655fc` | [P3-T010](phase-3/P3-T010.md), [P3-T014](phase-3/P3-T014.md), [P5-T004](phase-5/P5-T004.md) | P3 已实现；P5-T004 新增发布 FAQ 分类/计数入口与“当前发布未包含 FAQ”空态 |
| `api-schemas` / 数据模型 | `3bb9df5263284834a0210234c0a17e28` | [P6-T004](phase-6/P6-T004.md) | 待实现 |
| `api-revisions` / 修订与验证 | `af237d437d9c4e8eab235e17cafc5371` | [P6-T001](phase-6/P6-T001.md), [P6-T002](phase-6/P6-T002.md), [P6-T003](phase-6/P6-T003.md), [P6-T005](phase-6/P6-T005.md) | 待实现 |
| `api-settings` / 设置与导入 | `cf08eb88ee664609b5e4f7f599868ea5` | [P6-T002](phase-6/P6-T002.md), [P6-T003](phase-6/P6-T003.md) | 待实现 |
| `governance` / 内容治理 | `eaa393f4f38e4888bb7c00324eda484a` | [P8-T001](phase-8/P8-T001.md), [P8-T002](phase-8/P8-T002.md), [P8-T003](phase-8/P8-T003.md), [P8-T006](phase-8/P8-T006.md) | 待实现 |
| `project-search` / 管理端搜索 | `ce18655b44aa48dd935183fc8eae0953` | [P4-T001](phase-4/P4-T001.md), [P4-T002](phase-4/P4-T002.md), [P4-T003](phase-4/P4-T003.md), [P4-T007](phase-4/P4-T007.md), [P4-T008](phase-4/P4-T008.md), [P7-T005](phase-7/P7-T005.md) | 待实现 |
| `site-sources` / 内容来源 | `6ce728d26c1242fc898d47a1f6b9d9c9` | [P3-T002](phase-3/P3-T002.md), [P3-T005](phase-3/P3-T005.md), [P3-T012](phase-3/P3-T012.md), [P5-T004](phase-5/P5-T004.md), [P6-T005](phase-6/P6-T005.md) | P3 已实现；P5-T004 新增独立 FAQ 分类来源与 FAQ 解析计数（API 定义归 Phase 6） |
| `project-overview` / 项目总览 | `48767a8c08654052b7a7f1d3e6bee3e4` | [P2-T014](phase-2/P2-T014.md), [P3-T001](phase-3/P3-T001.md), [P8-T003](phase-8/P8-T003.md) | 待实现 |
| `preview` / 草稿预览与解析 | `1d98e9d9bf7848bab6433741fedcdd0c` | [P3-T007](phase-3/P3-T007.md) | 待实现 |
| `reader-search` / 站内搜索 | `814def0976a1498d853548dcf39cbefb` | [P4-T001](phase-4/P4-T001.md), [P4-T004](phase-4/P4-T004.md), [P4-T005](phase-4/P4-T005.md), [P4-T007](phase-4/P4-T007.md), [P4-T008](phase-4/P4-T008.md), [P5-T005](phase-5/P5-T005.md), [P6-T007](phase-6/P6-T007.md), [P7-T005](phase-7/P7-T005.md) | P4-T005 文档搜索已实现；P5-T005 FAQ 类型/分类 facet/`<mark>` 已实现；API 类型归 Phase 6 |
| `developer` / 开发者 API Reference | `8285f62a855f4c1991be8e483614854b` | [P6-T006](phase-6/P6-T006.md), [P6-T007](phase-6/P6-T007.md) | 待实现 |
| `internal` / 内部知识站与认证状态 | `90647191150d44a895c72d854d15d2e9` | [P7-T003](phase-7/P7-T003.md), [P7-T004](phase-7/P7-T004.md), [P7-T005](phase-7/P7-T005.md), [P7-T006](phase-7/P7-T006.md) | 待实现 |
| `api-management` / API 定义管理 | `a44b3ca3da2b470d8d19ba12cbac5ab9` | [P6-T001](phase-6/P6-T001.md), [P6-T003](phase-6/P6-T003.md), [P6-T007](phase-6/P6-T007.md) | 待实现 |
| `revision-review` / 修订审阅与差异 | `8dc9c4d65ee340aaa13d9ce165f2ce5e` | [P1-T006](phase-1/P1-T006.md), [P1-T012](phase-1/P1-T012.md), [P2-T008](phase-2/P2-T008.md) | 待实现 |
| `editor-conflict` / 保存恢复与并发冲突 | `b6e1151d2e204b74982b204d931d1f32` | [P1-T005](phase-1/P1-T005.md), [P2-T007](phase-2/P2-T007.md) | 待实现 |
| `onboarding` / 首次使用引导 | `6ad8222f26f5413492df49823e9312d4` | [P3-T013](phase-3/P3-T013.md) | 待实现 |
| `space-settings` / 空间设置 | `fe3eb236c4dc46f6b843ff5a5cc600ff` | [P1-T002](phase-1/P1-T002.md), [P2-T004](phase-2/P2-T004.md) | 待实现 |
| `responsive` / 响应式与共享交互状态 | `6e31a1ecf5be41b091a4796604065458` | [P2-T013](phase-2/P2-T013.md), [P2-T015](phase-2/P2-T015.md), [P3-T014](phase-3/P3-T014.md), [P4-T008](phase-4/P4-T008.md), [P7-T006](phase-7/P7-T006.md), [P8-T006](phase-8/P8-T006.md) | 待实现 |

## 10 项冻结业务规则

| 规则 | 关联 Issue | 必须取得的验收证据 |
|---|---|---|
| 1 — Snippet 精确已批准修订与显式升级 | [P0-T004](phase-0/P0-T004.md), [P0-T007](phase-0/P0-T007.md), [P1-T008](phase-1/P1-T008.md), [P2-T010](phase-2/P2-T010.md), [P3-T005](phase-3/P3-T005.md) | 新 Snippet 不静默改消费者；升级只改 WorkingCopy 并重新提审，历史快照保持。 |
| 2 — Asset 新版本与 AltText 覆写 | [P0-T004](phase-0/P0-T004.md), [P0-T007](phase-0/P0-T007.md), [P1-T007](phase-1/P1-T007.md), [P2-T009](phase-2/P2-T009.md), [P3-T005](phase-3/P3-T005.md) | 替换后旧 Asset 版本仍可读取；默认与 image 覆写独立，旧 Publication 不变。 |
| 3 — 四类角色与发布授权 | [P0-T003](phase-0/P0-T003.md), [P1-T010](phase-1/P1-T010.md), [P2-T012](phase-2/P2-T012.md), [P3-T008](phase-3/P3-T008.md), [P3-T009](phase-3/P3-T009.md), [P7-T006](phase-7/P7-T006.md) | 编辑/审核/查看等按动作矩阵验证；构建/激活/回滚限项目管理员或站点负责人。 |
| 4 — Audience 分类与公开风险确认 | [P0-T007](phase-0/P0-T007.md), [P2-T006](phase-2/P2-T006.md), [P3-T011](phase-3/P3-T011.md), [P7-T004](phase-7/P7-T004.md) | 不把标签当鉴权；公开包含非 Public 标签需管理员确认，真实受限访问另外验证。 |
| 5 — Locale 告警隐藏或显式回退 | [P0-T007](phase-0/P0-T007.md), [P0-T008](phase-0/P0-T008.md), [P3-T002](phase-3/P3-T002.md), [P3-T010](phase-3/P3-T010.md) | 缺目标语言批准变体时默认隐藏并告警；开启回退时明确实际语言/未翻译提示。 |
| 6 — Build/Activate 分离与可选自动激活 | [P0-T003](phase-0/P0-T003.md), [P3-T006](phase-3/P3-T006.md), [P3-T007](phase-3/P3-T007.md), [P3-T008](phase-3/P3-T008.md), [P3-T009](phase-3/P3-T009.md) | 成功构建默认待激活；自动激活须事前勾选且无告警；回滚不重建。 |
| 7 — Project/Space 归档与显式停站 | [P1-T002](phase-1/P1-T002.md), [P3-T002](phase-3/P3-T002.md), [P3-T012](phase-3/P3-T012.md), [P3-T014](phase-3/P3-T014.md) | 归档禁止新建/编辑/构建；Space 后续解析默认排除并提示，线上保留，停用明确执行。 |
| 8 — 默认产品版本只影响后续初始值 | [P1-T009](phase-1/P1-T009.md), [P2-T011](phase-2/P2-T011.md), [P3-T001](phase-3/P3-T001.md), [P5-T001](phase-5/P5-T001.md) | 变更默认值前后对照既有文档/站点不被改写，后续新建文档/FAQ/Site 使用新初始值。 |
| 9 — 两类搜索物理隔离 | [P0-T003](phase-0/P0-T003.md), [P4-T001](phase-4/P4-T001.md), [P4-T008](phase-4/P4-T008.md), [P5-T005](phase-5/P5-T005.md), [P6-T007](phase-6/P6-T007.md), [P7-T005](phase-7/P7-T005.md) | 管理包含授权全状态；读者严格当前 Publication，无权限标题/计数不泄露，激活/回滚/撤权均回归。 |
| 10 — Analytics 口径与保留期 | [P4-T006](phase-4/P4-T006.md), [P8-T004](phase-8/P8-T004.md), [P8-T005](phase-8/P8-T005.md) | PV/UV/无结果率/有帮助率按冻结口径，零分母明确；明细 90 天、日聚合长期保留。 |

## 额外跨阶段约束

- 保存/提审/批准/发布分离：P1-T005/006、P2-T007/008、P3-T014、P4-T008 以真实流程验证。
- 保存冲突采用原图视觉与本地修正版安全语义：P0-T010、P1-T005、P2-T007；同文档同批准基准，保留/复制输入、重新加载前二次丢弃确认、无 Branch。
- Organization/Project Shell 边界：P0-T016、P2-T002，组织切换在 Hub，不在 Project 内。
- Collection/Document/Nav 分离：P1-T003/004、P2-T004/005、P3-T003；多 occurrence 不复制 identity 或 WorkingCopy。
- 基础权限不能推迟到 Phase 7：P1-T010 必须在 Core 实际业务路径生效；Phase 7 只增强 Team/OIDC/私有运行与权限解释。
- 键盘/焦点/读屏与响应式：P2-T013 及所有模块适用状态；以 [状态验收矩阵](../design/STATE-ACCEPTANCE-MATRIX.md)逐项关联结果，截图不代替功能/权限/可访问性实测。
- 完整 V1 证据由 P8-T006 与 [P8-EXIT](GATES.md#p8-exit) 汇总；未通过或未覆盖必须明确列出，不将 Phase 4 文档闭环当作全产品完成。

## 回填规则

Issue 实现并经 Review 后，将对应行运行证据链接到该 Issue 的 Execution Record 或实际测试/截图/报告。一个 Issue 可能覆盖多行，也可能只覆盖某行的一部分；注明具体状态与尚缺模块。最终 Gate 仍须检查跨模块一致性，不能仅统计已链接的行数。
