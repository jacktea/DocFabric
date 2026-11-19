# Phase README 历史进展叙述（归档）

> 2026-11-19 文档重组时从各 docs/issues/phase-N/README.md 顶部移出的日期叙述段落。仅作历史记录，不再追加；实时状态以 [registry.json](../issues/registry.json) 为准，当前阶段快照见 [STATUS.md](../../STATUS.md)。

## Phase 0

（phase-0 README 顶部原句见下方 phase-0 节内小字；其“当前只有 P0-T001 为 Ready”为任务包期初始状态。）

## Phase 1


P1-EXIT 门禁复核已 **Done / self_review_passed**（Owner Gemini 4 Argon (High)；对 `P1-T001`～`P1-T012` 为跨模型独立复核，对本 Gate 材料自身为单独自审，非独立审查）：受控补勾 `P1-T002`/`T003`/`T007`/`T009` 验收复选框并修正 `P1-T003` ADR-012 相对链接；根六项、`pnpm core:integration`（12 套套件、1260 条响应、49 操作、477 条事件与配对审计）与四项 smoke 全部 exit 0，见 [P1-EXIT 证据](../issues/evidence/P1-EXIT.md) 与 [复核记录](../issues/evidence/P1-EXIT-review.md)。仅准备 [P2-T001 下一会话提示词](../issues/handoffs/P2-T001-next-session.md)，不自动启动 Phase 2。

P1-T012 已完成真实 API 联合场景和全部验收命令，Review 后单独同模型自审通过，
**Done / self_review_passed（非独立审查）**；Phase 1 当前 **12/12 Done**。
1260 条真实响应（保留旧 1140）、477 条事件/配对审计与 P1-EXIT 退出矩阵见
[T012 证据](../issues/evidence/P1-T012.md)。四类列表已按既有 ASCII 合同修正。
候选 `55e51e0`，自审/交接修正 `30f7e9b`；P1-EXIT 仍 Planned/unowned，
十二项依赖已复核但不自动放行。仅准备 [Gate 新会话提示词](../issues/handoffs/P1-EXIT-next-session.md)。
以下保留历史执行记录，实时状态以 registry 为准。

P1-T011 已完成核心 Outbox producer、正式 V1 事件/审计契约与事务验证；候选 `fb3d52e`
经单独同模型自审，`271ccee` 修正当前运行说明；**Done / self_review_passed（非独立审查）**。
当前 Done **11/12**，证据见 [T011](../issues/evidence/P1-T011.md)。P1-EXIT 未放行；
T012 依赖均已复核，仅准备 [新会话提示词](../issues/handoffs/P1-T012-next-session.md)，保持 Planned/unowned。
下方保留历史交付记录。

P1-T008 已完成：Snippet 草稿/批准精确修订、引用位置与消费者显式升级校验，
从实际基线 fde271ced6ef59fdb74fecc0a57d4685f45e1f6d 开工，候选 157993a 经单独同模型自审，
55654e8 修正后复验通过；**Done / self_review_passed（自审，非独立审查）**。
当前 Done **10/12**；仅准备 [P1-T011 交接](../issues/handoffs/P1-T011-next-session.md)，未认领。
P1-EXIT 未放行。下方保留各项当时的历史交付与下一项记录。

P1-T007 经 Review 后单独同模型自审通过，**Done / self_review_passed（非独立审查）**：OpenAPI 0.10.0 的
Project 级 Asset 库（创建/列表/读取/默认 AltText、追加不可变版本、精确 (assetId, version) 字节读取，
真实 RustFS 对象存储）、986 条真实响应及全部根/smoke 证据见 [本项](../issues/phase-1/P1-T007.md)。
当前 Done **9/12**；P1-EXIT 未放行。
P1-T008 只准备[交接提示词](../issues/handoffs/P1-T008-next-session.md)，未认领或执行。
以下段落保留 T007 开工前的交接背景；实时状态以 registry.json 为准。

P1-T006 经 Review 后单独同模型自审通过，**Done / self_review_passed（非独立审查）**：OpenAPI 0.9.0 的精确 Revision
和正式编校动作、886 条真实响应及全部根/smoke 证据见 [本项](../issues/phase-1/P1-T006.md)。
P1-T007 只准备[交接提示词](../issues/handoffs/P1-T007-next-session.md)，未认领或执行。
以下段落保留 T006 开工前的交接背景；实时状态以 registry.json 为准。

P1-T005 已经 Review 后同模型单独自审通过，Done / self_review_passed（非独立审查）；
真实条件保存与完整冲突上下文及 706 条 HTTP 响应证据见 [本项](../issues/phase-1/P1-T005.md)。

[总入口](../issues/README.md) · [注册表](../issues/registry.json) · [依赖](../issues/DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段 12 个 Issue，归为 4 个 Epic。P0-EXIT 已 Done；P1-T001 / P1-T010 / P1-T002 / P1-T003 / P1-T009 / P1-T004 / P1-T005 Done / 自审通过（7/12），其余仍 Planned。Phase 1 全部任务共用 `codex/phase-1-knowledge-core`，每项仍须单独授权及开工复核。状态始终以注册表为准。下一候选仅准备 [P1-T006 交接](../issues/handoffs/P1-T006-next-session.md)，不自动执行。


---

## Phase 2

2026-10-22 当前 P2-T001～P2-T014 已 Done（14/15），P2-T014（Project Overview 与真实聚合）已完成自审通过（Done / self_review_passed，见 [证据](../issues/evidence/P2-T014.md)），P2-T015 保持 Planned / outline，未启动；下段为 P2-T002 时的历史进展记录，当前状态以注册表为准。

本阶段 15 个 Issue，归为 4 个 Epic。2026-10-20 经用户授权正式进入 Phase 2：Phase 1 已推送并合并远端 main（`9b509bf`），所有 Phase 2 任务共用 `codex/phase-2-editor-admin` 分支。P2-T001 已交付 Adapter（Done / self_review_passed）；P2-T002 已交付 Project Hub、Shell 与切换（Done / self_review_passed，Owner Gemini 3.8 Flash，根六项与 7 项前端测试全绿，8 个场景截图捕获），见 [证据](../issues/evidence/P2-T002.md)。Phase 2 当前已交付 2/15 项；下一候选仅准备 [P2-T003 提示词](../issues/handoffs/P2-T003-next-session.md)，未执行，其余 13 项保持 Planned / outline；按项细化，不按此目录自动批量执行。状态始终以注册表为准。


---

## Phase 3（标题前日志）

2026-10-30：**P3-EXIT 联合门禁判定 Done / self_review_passed（自审，非独立审查）**，退出标准 1/2/3 均 Pass（Owner ZCode (GLM-5.3)，干净基线 `28d59fb`，零业务代码改动）。现场 HEAD 复跑：根六项、admin 227/227 + build、四 smoke、`core:integration` 1975 响应 / 89 操作 / 110 联合条目 / 78 manifest / 831 事件、读者旅程 14 PASS 段 / 183 交换、admin-sites 全段 PASS（PNG 恢复 HEAD 字节）；台账加锁串行、独立日志、无超时判过（toolchain:check 首跑环境 PATH 失败如实双录）。见 [判定证据](../issues/evidence/P3-EXIT.md) 与 [台账](../issues/evidence/P3-EXIT-commands.json)。**Phase 3（14 Issue + P3-EXIT）全部 Done**；仅准备 [P4-T001 交接](../issues/handoffs/P4-T001-next-session.md)，不自动启动 Phase 4。

2026-10-30：P3-T014 发布联合验收 **Done / self_review_passed（自审，非独立审查）**（Owner ZCode (GLM-5.3)，基线 `1b9c9d3`，候选 `2e19e61` + 自审收紧断言 `a122358`）。**契约/迁移/事件零变更**（0.24.0 / 89 操作 / 57 路径、26 迁移 / 71 表、31 来源 / 40 写操作，固定审计逐字节强制）。交付 Go 联合套件 `TestPublishingJointIntegration`（publishing-joint，110 条 LIVE_CONTRACT 一条链走完编校批准→解析→Audience 门禁 422→确认→快照→预览→Worker 构建→显式激活→匿名读取→精确修订冻结→默认版本 future-only→升级失效→故障注入零 head 变化→重试→二激活→制品回滚→历史→Space 归档排除→Project 归档保站→停用 404 先于存储；viewer 403/负责人准入/管理员独占确认/跨组织掩蔽/令牌主体绑定全运行证据）+ site-reader 联合段（预览门禁→确认→真实 Astro Renderer 匿名服务 Customer 分类、同分类二次修订免重确认+stale 派生、回滚复位、升级再 422）+ runner 白名单（断言追加在旧计数断言后）。验证：根六项、admin 227/227、四 smoke、core:integration **1975 响应 / 89 操作 / 78 manifest / 831 事件**、读者旅程终轮 182 组、admin-sites 现场 HEAD 复跑全绿（119 张历史 PNG 恢复字节）；固定审计 exit 0。见 [证据](../issues/evidence/P3-T014.md) 与 [自审](../issues/evidence/P3-T014-review.md)。**Phase 3 14/14 Done**；仅准备 [P3-EXIT 交接](../issues/handoffs/P3-EXIT-next-session.md)，未启动。

2026-10-30：P3-T014 发布联合验收实现及真实验证完成，进入 Review 待候选提交后单独自审。**契约/迁移/事件零变更**（OpenAPI 0.24.0 / 89 操作 / 57 路径、26 迁移 / 71 表、31 来源 / 40 写操作）。交付 Go 联合套件 `TestPublishingJointIntegration`（publishing-joint，110 条 LIVE_CONTRACT：编校批准→解析→Audience 门禁→快照→预览→Worker 构建→显式激活→匿名读取→精确冻结→默认版本→升级失效→故障重试→回滚→归档→停用 404 先于存储）+ site-reader 联合段（预览门禁→确认→真实 Renderer 匿名服务确认分类、viewer 403、默认版本 future-only、同分类免重确认、回滚复位、升级再 422）；core:integration **1975 真实响应 / 89 操作 / 78 manifest valid / 831 事件**、根六项、admin 227/227、四 smoke、admin-sites 旅程现场复跑全绿。证据 `docs/issues/evidence/P3-T014.md`。仅本地，P3-EXIT 未放行。

2026-10-30：P3-T013 首次使用引导闭环 **Done / self_review_passed（自审，非独立审查）**（Owner ZCode (GLM-5.3)，基线 `6794ffa`，候选 `7ee0bd1`）。OpenAPI 0.24.0 / 89 操作 / 57 路径：additive `getSitePreviews` 摘要列表（staleness 逐读推导，ADR-024 修订；无迁移/无事件）。十步引导全部按真实 Core 资源推导：尚未建站项目总览自动接管、已建站项目入口卡片 + 显式打开；跳过不伪造完成（不计 done、可撤销、reload 持久）、暂停为本地 UI 偏好；停用站点如实呈现无恢复入口；激活显示精确 publicationId、无 Git/部署术语。验证：根六项、admin 227/227、真实集成 1865 响应 / 89 操作全覆盖 / 738 事件、旅程第 10 轮全绿（既有项目脚本侧独立重推导互证 + 新项目接管/跳过/暂停/键盘/768/停用/部分激活/发布 tab 深链）。见 [证据](../issues/evidence/P3-T013.md) 与 [自审](../issues/evidence/P3-T013-review.md)。Phase 3 **13/14 Done**；仅准备 T014 交接，未启动。

2026-10-29：P3-T012 归档影响、站点停用与读者访问 **Done / self_review_passed（自审，非独立审查）**（Owner ZCode (GLM-5.3)，基线 `6ef4b61`，候选 `713204e`）。OpenAPI 0.23.0 / 88 操作 / 57 路径：`deactivateSite` 显式停用（管理员/负责人、Project 归档不阻止、24h 重放、no-op 不加行）+ `Site.servingState`；迁移 0026（26 份 / 71 表）；事件 31 来源 / 40 写操作。停用并入公开读取同形 404（先于存储访问，含删制品实测）；停用不冻结编校/构建/激活/回滚；Space 归档排除+告警、归档项目保站且仍可显式停站全部真实复验。core:integration 1860 响应 / 88 操作 / 738 事件，读者脚本 110 交换、admin 浏览器旅程（含 768px）全绿。见 [ADR-029](../adr/ADR-029-site-deactivation-archive-reader.md) 与 [证据](../issues/evidence/P3-T012.md)。Phase 3 **12/14 Done**；仅准备 T013 交接，未启动。

2026-10-29：P3-T010 公开 Help Center 与文档阅读 **Done / self_review_passed（自审，非独立审查）**（Owner ZCode (GLM-5.3)，基线 `50beb73`，候选 `0440395`）。OpenAPI 0.22.0 / 87 操作 / 56 路径新增两个显式匿名（`security: []`）公开读取操作——精确激活 head + 逐请求完整验制品，缺制品 503、未知/无 head/restricted 同形 404（Phase 7 前守卫）；Astro 真实模式渲染激活 Manifest：首页/文档/递归导航/TOC/PreviousNext/代码复制/表格/显式回退徽标/三档响应式/键盘路径与搜索·FAQ·API·反馈诚实未开放态，内部 ID 零泄露。验证：根六项、四 smoke、core:integration（1821 真实响应 / 87 操作全覆盖 / 61 Manifest 冻结校验 valid / 712 事件配对）、`site-reader-core.mjs`（73 组契约校验交换、9 张截图、激活/回滚一致性与旧制品字节不变）。无新迁移、无新事件。见 [ADR-028](../adr/ADR-028-public-reader-serving.md) 与 [证据](../issues/evidence/P3-T010.md)。Phase 3 **11/14 Done**；下一候选仅准备 T012 交接，未启动。

2026-10-29：P3-T009 发布历史与历史制品回滚 **Done / self_review_passed（自审，非独立审查）**。候选 `77571b6` 后单独自审修正并复验；85操作/54路径、0025/69表，1794真实响应/700事件、412最终浏览器交换与根检查通过。见 [证据](../issues/evidence/P3-T009.md) 与 [自审](../issues/evidence/P3-T009-review.md)。T010仅准备交接，P3-EXIT未放行。

2026-11-16：**P3-T019 跨站点作者入口与端到端联合验收 Done / self_review_passed（自审，非独立审查）**，基线 `7c84d17`，候选仅本地。OpenAPI 0.64.0 / 172 操作（`listCrossSiteDocumentTargets` 注册；`EditorialKDoc` 联合正式 KDoc V1／V2），迁移 0046（46／124 表），`DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS` 默认关闭；编辑器块与行内跨站点引用、联合权限选择器、审批路径、预览与告警反馈接通；真实同名双站、公开静态与受限 SSR、受管 follow／arrive 与 Chromium 按 X01–X14 联合验收，L01–L12 回归与 P3-T018 运行时回归重跑通过，停写回退读取 V2 并保存显式 V1 投影；根测试/构建、`core:integration` 3190 响应 / 172 操作、证据见 [P3-T019](../issues/evidence/P3-T019.md)。未 push／merge／deploy。


### Phase 3（导语后日志）


2026-10-29：P3-T008 显式/无告警自动激活 **Done / self_review_passed（自审，非独立审查）**。实现 `6e31602`、自审修正 `4d983b9`，提交仅本地。OpenAPI 0.20.0 / 82操作 / 52路径、0024 / 66表、29来源/38写操作；根六项、211前端测试、四smoke、1731真实响应/677事件、358浏览器交换与固定历史保护审计通过。见 [证据](../issues/evidence/P3-T008.md)；仅准备T009交接，不启动下一任务。

2026-10-28：P3-T011 公开访问与 Audience 风险确认 Done / self_review_passed（自审，非独立审查）；OpenAPI 0.19.0 / 78 操作，迁移 0023（23 份 / 62 表）。`getSiteAudienceRisk`/`confirmSiteAudienceRisk`、共享漏斗提取、生成门禁确认感知放行（未确认/过期维持逐文档 422）、仅管理员确认、metadata-only 事件、管理端「访问与鉴权」tab 与显式确认对话；真实集成 1661 响应 / 78 操作 / 621 事件与浏览器 299 组交换通过，见 [证据](../issues/evidence/P3-T011.md)。

2026-10-27：P3-T007 草稿预览与过期检测 Done / self_review_passed（自审，非独立审查）；OpenAPI 0.18.0 / 76 操作，迁移 0022（22 份 / 60 表）。独立受限预览、实时过期判定、服务端过期构建拦截和固定素材字节；见 [证据](../issues/evidence/P3-T007.md)。P3-T011 只准备交接，未启动；T008 仍等待 T011 依赖。

2026-10-27：P3-T006 Outbox 构建任务与候选制品 Done / self_review_passed（单独自审，非独立审查）——OpenAPI 0.17.0 / 72 操作，迁移 0021（21 份 / 58 表），选择性 Worker 消费构建事件、固定快照/资源 ZIP、持久 inbox、失败重试与管理端下载；自审修复投递重试耗尽后的永久活动状态，真实 Worker/集成与根检查复验通过。成功仍待激活；详见 [证据](../issues/evidence/P3-T006.md)。P3-T007 仅准备交接，未启动。

2026-10-25：P3-T005 不可变 Publication 快照生成交付——OpenAPI 0.16.0 / 68 操作新增快照创建/列表/详情（39 路径），迁移 0020（20/53 表）写后不可变 `publications` 行，ADR-021 漏斗物化为 Manifest V1（精确批准修订/显式回退/归档排除）、navNode 与主题降维、逐块依赖固定、restricted/fallback≠default/Audience 风险前置 422 门禁，真实 manifest 经正式 Ajv 快照完整性校验，全部真实 Core 实测；证据见 [P3-T005](../issues/evidence/P3-T005.md)。

2026-10-24：P3-T004 主题与读者呈现配置交付——OpenAPI 0.15.0 / 65 操作新增主题读取/替换/解析（37 路径），迁移 0019（19/50 表），封闭 8 令牌覆写、跟随品牌主色、五模板预设目录共享冻结基线、对比度六对提示不阻断、激活基线字段就位而未发布差异为显式占位，管理端「主题」页全部真实 Core 实测；证据见 [P3-T004](../issues/evidence/P3-T004.md)。

2026-10-24：P3-T003 独立 Site Navigation Builder 交付——OpenAPI 0.14.0 / 62 操作新增导航读取/替换/解析（36 路径），迁移 0018（18/49 表），手动 group/page 节点与动态 Collection 引用、生成子节点只读漏斗、写时路由阻断、来源失效三态、转手动与管理端「导航」三栏 Builder 全部真实 Core 实测；证据见 [P3-T003](../issues/evidence/P3-T003.md)。

2026-10-24：P3-T002 内容来源与 Locale 解析交付——OpenAPI 0.13.0 / 59 操作新增来源配置与解析预览（34 路径），迁移 0017（17/48 表），Space/Collection 来源草稿、同实体去重、归档 Space 排除、精确批准修订消费与 hide/fallback 语言漏斗、管理端「内容来源」页全部真实 Core 实测；证据见 [P3-T002](../issues/evidence/P3-T002.md)。

2026-10-23：用户授权的 Phase 2 → main 快进和远程推送已完成（`f38fa437e92bf12bde30180accd355ad0681c6c8`）。P3-T001 Site/草稿/负责人/最多三个总览固定项使用真实 Core；证据见 [P3-T001](../issues/evidence/P3-T001.md)。


---

## Phase 4（执行记录）


2026-11-07：**P4-EXIT 联合门禁判定 Done / self_review_passed（自审，非独立审查）**，退出标准 1/2/3 均 Pass，Owner ZCode (deepseek-v4.1-flash-eco)，基线 `285fd79`（P4-T004～T008 交付为本地工作树/本地提交，P4-T008 以 9 个 sha256 pin 冻结未改写）。**零产品/契约变更**（OpenAPI 0.30.0/91/59、cases 289、protocol 694、迁移 28/73、事件 31/40、投影矩阵 17 逐字节不变）。固定审计 `P4-EXIT-audit.mjs` Ready/In Progress/命令后/Review/Done 均 exit 0（19 changed / 2029 protected）；现场复跑根六项 + `search-projection-contract.mjs` + 四 smoke + `core:integration`（**2050 响应 / 91 操作 / 881 事件 / 82 manifest / 66 joint**）+ `go test ./...` + 五个真实栈脚本（joint 12 PASS、admin-core 12 PASS、reader-core 17 PASS、admin-query 14 PASS、reader-query 16 PASS）全部 exit 0；历史 `P4-T004`～`T008-audit.mjs` exit 1 属冻结基线漂移，如实双录未放宽；截图复跑刷新已登记。三条标准证据见 [P4-EXIT](../issues/evidence/P4-EXIT.md)、[台账](../issues/evidence/P4-EXIT-commands.json)、[自审](../issues/evidence/P4-EXIT-review.md)。**Phase 4（8 Issue + P4-EXIT）全部 Done**；仅准备 [P5-T001 交接](../issues/handoffs/P5-T001-next-session.md)，不自动启动 Phase 5，未 push/merge/deploy。

2026-10-31：P4-T001 管理/读者搜索隔离契约 **Done / self_review_passed（自审，非独立审查）**，共享分支 `codex/phase-4-search`（自 `ff59180` 开工），Owner Lead (deepseek-v4.1-flash)。合同先行交付：新 ADR-030 与 `packages/search-projection-schema/`（`manifest.json` 隔离元数据 + `admin-document.schema.json` + `reader-document.schema.json` + 13 条共享用例），校验器 `scripts/search-projection-contract.mjs` 接入根 `validate-contracts`/`test`/lint/format。三类隔离不变量成为可执行断言：跨投影文档互拒（`projection` 精确判别）、Core 31 个事件 kind 全量分类且两侧触发集互斥（读者仅激活/回滚/停用，候选快照/构建/预览永不进入检索）、重建表清单与冻结迁移比对且两侧 `neverReads` 交叉互斥。权限只在查询期解析（授权事件归 `permission` 而非 `trigger`，陈旧索引永不授权），浏览器禁直连由扫描 `apps/`、`packages/` 保证。OpenAPI **0.24.0 / 89 操作 / 57 路径**、迁移 **26 份 / 71 表**、事件 **31 来源 / 40 写操作** 全部不变；本项不交付索引写入、查询 API/页面、指标或重建矩阵，这些仍属 P4-T002～T008。证据 [P4-T001](../issues/evidence/P4-T001.md)、[台账](../issues/evidence/P4-T001-commands.json)、[自审](../issues/evidence/P4-T001-review.md)；下一候选仅准备 [P4-T002 提示词](../issues/handoffs/P4-T002-next-session.md)，未启动。Phase 4 **1/8 Done**。提交仅本地，未 push/merge/deploy，P4-EXIT 未放行。

2026-11-02：P4-T002 管理端内容投影与权限 **Done / self_review_passed（自审，非独立审查）**，共享分支 `codex/phase-4-search`（自 `f095d7b` 开工），Owner Lead (glm-5.3 / deepseek-v4.1-flash)。管理索引 `docfabric_admin_v1` 由真实 Worker 消费者 `admin-search-projection-v1` 事件驱动写入：9 个管理 trigger kind 按 manifest 允许的 operation 重投影，四编校态与精确审批指针取自 WorkingCopy 真源，`permission`/`irrelevant` 类事件确认但不重索引（权限只在查询期解析）。新增迁移 **0027**（`search_projection_inbox`，幂等收件箱，与 `publication_build_inbox` 同型无 outbox 外键）与 `cmd/admin-search-rebuild`（按 `projectId` 全量重算并删除无真源的陈旧键）。真实运行发现 Meilisearch 主键值不允许冒号，按 handoff 授权的 additive 路径新增**可选** `indexId` 引擎键（`documentKey` 逻辑身份字节不变，历史 fixture 逐字节保留，`cases.json` 15 条），Go/Node 双端共用同一派生校验。OpenAPI **0.24.0 / 89 操作 / 57 路径**、事件 **31/40**、既有 26 份迁移全部不变；查询 API/页面（P4-T003）、读者侧（P4-T004/T005）仍未交付。证据 [P4-T002](../issues/evidence/P4-T002.md)、[台账](../issues/evidence/P4-T002-commands.json)、[自审](../issues/evidence/P4-T002-review.md)、固定审计 `P4-T002-audit.mjs` exit 0；真实集成 `scripts/admin-search-core.mjs` exit 0（PostgreSQL + RustFS + Meilisearch v1.55.0 + Core + Worker）。Phase 4 **2/8 Done**。提交仅本地，未 push/merge/deploy，P4-EXIT 未放行。

2026-11-06：P4-T004 读者 Publication 索引与切换 **Done / self_review_passed（自审，非独立审查）**，共享分支 `codex/phase-4-search`（自 `6597103` 开工，P2-T033/P2-T034 已合入），Owner ZCode (deepseek-v4.1-flash)。读者索引 `docfabric_reader_v1` 由真实 Worker 消费者 `reader-search-projection-v1` 事件驱动：仅 `publication_activation`/`publication_rollback`/`site_deactivation` 三类记录触发，`target.id` 反查记录定位 Site 后重读数据库当前 head；候选快照/构建/自动激活意向/预览/风险确认确认且零写入。入口 gate 按实际枚举 `serving_state='serving'` + `current_publication_id` + head 属于该 Publication 的成功构建；切换先整 family 原子写再删其他 family，失败保留旧 family，停用/无 head 删除整站 family。读者契约加法式新增可选 `indexId`（`rdr-<len>-...`，`documentKey` 字节不变，历史用例保留），`cases.json` 15→**17**（9 admin / 8 reader），Reader 文档字段全部取自 `publications.manifest`，无 Space/编校态/WorkingCopy/权限字段；复用 `search_projection_inbox`，无新迁移。新增 `cmd/reader-search-rebuild --site`。真实运行发现 Meilisearch `DELETE /documents` 忽略 filter 并清空索引，读者与管理端防御路径统一改 `POST /documents/delete`（管理端隐藏缺陷同时修复）。OpenAPI **0.29.0 / 90 操作 / 58 路径**、迁移 **27 份 / 71 表**、事件 **31/40** 不变；真实栈 `scripts/reader-search-core.mjs` 与管理端回归 `admin-search-core.mjs` 均 exit 0。证据 [P4-T004](../issues/evidence/P4-T004.md)、[台账](../issues/evidence/P4-T004-commands.json)、[自审](../issues/evidence/P4-T004-review.md)、固定审计 `P4-T004-audit.mjs` exit 0。Phase 4 **4/8**（含 P4-T003）；查询 API/页面（P4-T005）仍未交付。交付物按用户限制未 commit，未 push/merge/deploy，P4-EXIT 未放行。

