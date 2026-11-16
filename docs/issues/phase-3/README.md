2026-10-30：**P3-EXIT 联合门禁判定 Done / self_review_passed（自审，非独立审查）**，退出标准 1/2/3 均 Pass（Owner ZCode (GLM-5.3)，干净基线 `28d59fb`，零业务代码改动）。现场 HEAD 复跑：根六项、admin 227/227 + build、四 smoke、`core:integration` 1975 响应 / 89 操作 / 110 联合条目 / 78 manifest / 831 事件、读者旅程 14 PASS 段 / 183 交换、admin-sites 全段 PASS（PNG 恢复 HEAD 字节）；台账加锁串行、独立日志、无超时判过（toolchain:check 首跑环境 PATH 失败如实双录）。见 [判定证据](../evidence/P3-EXIT.md) 与 [台账](../evidence/P3-EXIT-commands.json)。**Phase 3（14 Issue + P3-EXIT）全部 Done**；仅准备 [P4-T001 交接](../handoffs/P4-T001-next-session.md)，不自动启动 Phase 4。

2026-10-30：P3-T014 发布联合验收 **Done / self_review_passed（自审，非独立审查）**（Owner ZCode (GLM-5.3)，基线 `1b9c9d3`，候选 `2e19e61` + 自审收紧断言 `a122358`）。**契约/迁移/事件零变更**（0.24.0 / 89 操作 / 57 路径、26 迁移 / 71 表、31 来源 / 40 写操作，固定审计逐字节强制）。交付 Go 联合套件 `TestPublishingJointIntegration`（publishing-joint，110 条 LIVE_CONTRACT 一条链走完编校批准→解析→Audience 门禁 422→确认→快照→预览→Worker 构建→显式激活→匿名读取→精确修订冻结→默认版本 future-only→升级失效→故障注入零 head 变化→重试→二激活→制品回滚→历史→Space 归档排除→Project 归档保站→停用 404 先于存储；viewer 403/负责人准入/管理员独占确认/跨组织掩蔽/令牌主体绑定全运行证据）+ site-reader 联合段（预览门禁→确认→真实 Astro Renderer 匿名服务 Customer 分类、同分类二次修订免重确认+stale 派生、回滚复位、升级再 422）+ runner 白名单（断言追加在旧计数断言后）。验证：根六项、admin 227/227、四 smoke、core:integration **1975 响应 / 89 操作 / 78 manifest / 831 事件**、读者旅程终轮 182 组、admin-sites 现场 HEAD 复跑全绿（119 张历史 PNG 恢复字节）；固定审计 exit 0。见 [证据](../evidence/P3-T014.md) 与 [自审](../evidence/P3-T014-review.md)。**Phase 3 14/14 Done**；仅准备 [P3-EXIT 交接](../handoffs/P3-EXIT-next-session.md)，未启动。

2026-10-30：P3-T014 发布联合验收实现及真实验证完成，进入 Review 待候选提交后单独自审。**契约/迁移/事件零变更**（OpenAPI 0.24.0 / 89 操作 / 57 路径、26 迁移 / 71 表、31 来源 / 40 写操作）。交付 Go 联合套件 `TestPublishingJointIntegration`（publishing-joint，110 条 LIVE_CONTRACT：编校批准→解析→Audience 门禁→快照→预览→Worker 构建→显式激活→匿名读取→精确冻结→默认版本→升级失效→故障重试→回滚→归档→停用 404 先于存储）+ site-reader 联合段（预览门禁→确认→真实 Renderer 匿名服务确认分类、viewer 403、默认版本 future-only、同分类免重确认、回滚复位、升级再 422）；core:integration **1975 真实响应 / 89 操作 / 78 manifest valid / 831 事件**、根六项、admin 227/227、四 smoke、admin-sites 旅程现场复跑全绿。证据 `docs/issues/evidence/P3-T014.md`。仅本地，P3-EXIT 未放行。

2026-10-30：P3-T013 首次使用引导闭环 **Done / self_review_passed（自审，非独立审查）**（Owner ZCode (GLM-5.3)，基线 `6794ffa`，候选 `7ee0bd1`）。OpenAPI 0.24.0 / 89 操作 / 57 路径：additive `getSitePreviews` 摘要列表（staleness 逐读推导，ADR-024 修订；无迁移/无事件）。十步引导全部按真实 Core 资源推导：尚未建站项目总览自动接管、已建站项目入口卡片 + 显式打开；跳过不伪造完成（不计 done、可撤销、reload 持久）、暂停为本地 UI 偏好；停用站点如实呈现无恢复入口；激活显示精确 publicationId、无 Git/部署术语。验证：根六项、admin 227/227、真实集成 1865 响应 / 89 操作全覆盖 / 738 事件、旅程第 10 轮全绿（既有项目脚本侧独立重推导互证 + 新项目接管/跳过/暂停/键盘/768/停用/部分激活/发布 tab 深链）。见 [证据](../evidence/P3-T013.md) 与 [自审](../evidence/P3-T013-review.md)。Phase 3 **13/14 Done**；仅准备 T014 交接，未启动。

2026-10-29：P3-T012 归档影响、站点停用与读者访问 **Done / self_review_passed（自审，非独立审查）**（Owner ZCode (GLM-5.3)，基线 `6ef4b61`，候选 `713204e`）。OpenAPI 0.23.0 / 88 操作 / 57 路径：`deactivateSite` 显式停用（管理员/负责人、Project 归档不阻止、24h 重放、no-op 不加行）+ `Site.servingState`；迁移 0026（26 份 / 71 表）；事件 31 来源 / 40 写操作。停用并入公开读取同形 404（先于存储访问，含删制品实测）；停用不冻结编校/构建/激活/回滚；Space 归档排除+告警、归档项目保站且仍可显式停站全部真实复验。core:integration 1860 响应 / 88 操作 / 738 事件，读者脚本 110 交换、admin 浏览器旅程（含 768px）全绿。见 [ADR-029](../../adr/ADR-029-site-deactivation-archive-reader.md) 与 [证据](../evidence/P3-T012.md)。Phase 3 **12/14 Done**；仅准备 T013 交接，未启动。

2026-10-29：P3-T010 公开 Help Center 与文档阅读 **Done / self_review_passed（自审，非独立审查）**（Owner ZCode (GLM-5.3)，基线 `50beb73`，候选 `0440395`）。OpenAPI 0.22.0 / 87 操作 / 56 路径新增两个显式匿名（`security: []`）公开读取操作——精确激活 head + 逐请求完整验制品，缺制品 503、未知/无 head/restricted 同形 404（Phase 7 前守卫）；Astro 真实模式渲染激活 Manifest：首页/文档/递归导航/TOC/PreviousNext/代码复制/表格/显式回退徽标/三档响应式/键盘路径与搜索·FAQ·API·反馈诚实未开放态，内部 ID 零泄露。验证：根六项、四 smoke、core:integration（1821 真实响应 / 87 操作全覆盖 / 61 Manifest 冻结校验 valid / 712 事件配对）、`site-reader-core.mjs`（73 组契约校验交换、9 张截图、激活/回滚一致性与旧制品字节不变）。无新迁移、无新事件。见 [ADR-028](../../adr/ADR-028-public-reader-serving.md) 与 [证据](../evidence/P3-T010.md)。Phase 3 **11/14 Done**；下一候选仅准备 T012 交接，未启动。

2026-10-29：P3-T009 发布历史与历史制品回滚 **Done / self_review_passed（自审，非独立审查）**。候选 `77571b6` 后单独自审修正并复验；85操作/54路径、0025/69表，1794真实响应/700事件、412最终浏览器交换与根检查通过。见 [证据](../evidence/P3-T009.md) 与 [自审](../evidence/P3-T009-review.md)。T010仅准备交接，P3-EXIT未放行。

2026-11-16：**P3-T019 跨站点作者入口与端到端联合验收 Done / self_review_passed（自审，非独立审查）**，基线 `7c84d17`，候选仅本地。OpenAPI 0.64.0 / 172 操作（`listCrossSiteDocumentTargets` 注册；`EditorialKDoc` 联合正式 KDoc V1／V2），迁移 0046（46／124 表），`DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS` 默认关闭；编辑器块与行内跨站点引用、联合权限选择器、审批路径、预览与告警反馈接通；真实同名双站、公开静态与受限 SSR、受管 follow／arrive 与 Chromium 按 X01–X14 联合验收，L01–L12 回归与 P3-T018 运行时回归重跑通过，停写回退读取 V2 并保存显式 V1 投影；根测试/构建、`core:integration` 3190 响应 / 172 操作、证据见 [P3-T019](../evidence/P3-T019.md)。未 push／merge／deploy。

# Phase 3 — Publishing

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段 14 个 Issue，归为 3 个 Epic。统一在共享分支 `codex/phase-3-publishing` 开发。P3-T001～P3-T014 已完成 execution 细化和实现验证，单独自审后 Done / self_review_passed（**14/14**）；P3-EXIT 联合门禁已于 2026-10-30 判定 **Done / self_review_passed（自审，非独立审查）**，退出标准 1/2/3 均 Pass。状态始终以注册表为准。

2026-10-29：P3-T008 显式/无告警自动激活 **Done / self_review_passed（自审，非独立审查）**。实现 `6e31602`、自审修正 `4d983b9`，提交仅本地。OpenAPI 0.20.0 / 82操作 / 52路径、0024 / 66表、29来源/38写操作；根六项、211前端测试、四smoke、1731真实响应/677事件、358浏览器交换与固定历史保护审计通过。见 [证据](../evidence/P3-T008.md)；仅准备T009交接，不启动下一任务。

2026-10-28：P3-T011 公开访问与 Audience 风险确认 Done / self_review_passed（自审，非独立审查）；OpenAPI 0.19.0 / 78 操作，迁移 0023（23 份 / 62 表）。`getSiteAudienceRisk`/`confirmSiteAudienceRisk`、共享漏斗提取、生成门禁确认感知放行（未确认/过期维持逐文档 422）、仅管理员确认、metadata-only 事件、管理端「访问与鉴权」tab 与显式确认对话；真实集成 1661 响应 / 78 操作 / 621 事件与浏览器 299 组交换通过，见 [证据](../evidence/P3-T011.md)。

2026-10-27：P3-T007 草稿预览与过期检测 Done / self_review_passed（自审，非独立审查）；OpenAPI 0.18.0 / 76 操作，迁移 0022（22 份 / 60 表）。独立受限预览、实时过期判定、服务端过期构建拦截和固定素材字节；见 [证据](../evidence/P3-T007.md)。P3-T011 只准备交接，未启动；T008 仍等待 T011 依赖。

2026-10-27：P3-T006 Outbox 构建任务与候选制品 Done / self_review_passed（单独自审，非独立审查）——OpenAPI 0.17.0 / 72 操作，迁移 0021（21 份 / 58 表），选择性 Worker 消费构建事件、固定快照/资源 ZIP、持久 inbox、失败重试与管理端下载；自审修复投递重试耗尽后的永久活动状态，真实 Worker/集成与根检查复验通过。成功仍待激活；详见 [证据](../evidence/P3-T006.md)。P3-T007 仅准备交接，未启动。

2026-10-25：P3-T005 不可变 Publication 快照生成交付——OpenAPI 0.16.0 / 68 操作新增快照创建/列表/详情（39 路径），迁移 0020（20/53 表）写后不可变 `publications` 行，ADR-021 漏斗物化为 Manifest V1（精确批准修订/显式回退/归档排除）、navNode 与主题降维、逐块依赖固定、restricted/fallback≠default/Audience 风险前置 422 门禁，真实 manifest 经正式 Ajv 快照完整性校验，全部真实 Core 实测；证据见 [P3-T005](../evidence/P3-T005.md)。

2026-10-24：P3-T004 主题与读者呈现配置交付——OpenAPI 0.15.0 / 65 操作新增主题读取/替换/解析（37 路径），迁移 0019（19/50 表），封闭 8 令牌覆写、跟随品牌主色、五模板预设目录共享冻结基线、对比度六对提示不阻断、激活基线字段就位而未发布差异为显式占位，管理端「主题」页全部真实 Core 实测；证据见 [P3-T004](../evidence/P3-T004.md)。

2026-10-24：P3-T003 独立 Site Navigation Builder 交付——OpenAPI 0.14.0 / 62 操作新增导航读取/替换/解析（36 路径），迁移 0018（18/49 表），手动 group/page 节点与动态 Collection 引用、生成子节点只读漏斗、写时路由阻断、来源失效三态、转手动与管理端「导航」三栏 Builder 全部真实 Core 实测；证据见 [P3-T003](../evidence/P3-T003.md)。

2026-10-24：P3-T002 内容来源与 Locale 解析交付——OpenAPI 0.13.0 / 59 操作新增来源配置与解析预览（34 路径），迁移 0017（17/48 表），Space/Collection 来源草稿、同实体去重、归档 Space 排除、精确批准修订消费与 hide/fallback 语言漏斗、管理端「内容来源」页全部真实 Core 实测；证据见 [P3-T002](../evidence/P3-T002.md)。

2026-10-23：用户授权的 Phase 2 → main 快进和远程推送已完成（`f38fa437e92bf12bde30180accd355ad0681c6c8`）。P3-T001 Site/草稿/负责人/最多三个总览固定项使用真实 Core；证据见 [P3-T001](../evidence/P3-T001.md)。

## P3-E01

Site Configuration & Resolution

- [P3-T001 — Site 管理、概览与草稿设置](P3-T001.md)
- [P3-T002 — 内容来源与 Locale 解析](P3-T002.md)
- [P3-T003 — 独立 Site Navigation Builder](P3-T003.md)
- [P3-T004 — 主题与读者呈现配置](P3-T004.md)
- [P3-T005 — 不可变 Publication 快照生成](P3-T005.md)

## P3-E02

Build, Preview & Activation

- [P3-T006 — Outbox 构建任务与候选制品](P3-T006.md)
- [P3-T007 — 草稿预览与过期检测](P3-T007.md)
- [P3-T008 — 显式激活与无告警自动激活](P3-T008.md)
- [P3-T009 — 发布历史与历史制品回滚](P3-T009.md)

## P3-E03

Reader & Publishing Acceptance

- [P3-T010 — 公开 Help Center 与文档阅读](P3-T010.md)
- [P3-T011 — 公开访问与 Audience 风险确认](P3-T011.md)
- [P3-T012 — 归档影响、站点停用与读者访问](P3-T012.md)
- [P3-T013 — 首次使用引导闭环](P3-T013.md)
- [P3-T014 — 发布联合验收](P3-T014.md)

## Exit

[P3-EXIT](../GATES.md#p3-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。

## P3-E04

### 文档链接发布与跨站设计（2026-11-16 退出后增补）

[统一 Spec](../../design/document-links-spec.md)。依赖与 Owner 以注册表为准。历史阶段门禁沿用原判定。

- [P3-T015](P3-T015.md)：发布引用诊断与站内跳转联合验收，Done / self_review_passed（自审）。
- [P3-T016](P3-T016.md)：跨站点文档引用规则与契约设计，见 [ADR-049](../../adr/ADR-049-cross-site-document-links.md)。
- [P3-T017](P3-T017.md)：正式合同与消费兼容，Done / self_review_passed（自审），见[合同说明](../../design/cross-site-document-links-contract-v2.md)与[证据](../evidence/P3-T017.md)。
- [P3-T018](P3-T018.md)：发布解析与受控读者导航，Done / self_review_passed（自审），见[运行时说明](../../design/cross-site-reader-runtime.md)与[证据](../evidence/P3-T018.md)。
- [P3-T019](P3-T019.md)：作者入口与端到端联合验收，Done / self_review_passed（自审），见[证据](../evidence/P3-T019.md)。

ADR-049 D1–D6 已人工确认。P3-T017 已交付合同；P3-T018 已完成解析与受控 Reader 导航；P3-T019 已交付作者入口（OpenAPI 0.64.0 / 172 操作、`EditorialKDoc` 联合 V1／V2、`DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS` 默认关闭的写入开关、联合权限选择读、真实两站与停写回退联合验收）；P3-E04 全部交付，未 push／merge／deploy。
