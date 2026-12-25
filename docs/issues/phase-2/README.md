# Phase 2 — Editor & Admin Foundation

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段原批 15 个 Issue，归为 4 个 Epic；退出后陆续登记 post-gate 批次 P2-E05～P2-E17（用户实测反馈修复与管理端治理）。原批 15/15 + P2-EXIT 与各批次均 Done / self_review_passed（自审口径见各 Issue Execution Record）；早期进展记录见 [归档](../../history/phase-status-notes.md#phase-2)。状态始终以注册表为准。

## P2-E01

Shell & Content Management

- [P2-T001 — KDoc ↔ Tiptap Adapter](P2-T001.md)
- [P2-T002 — Project Hub、Shell 与切换](P2-T002.md)
- [P2-T003 — 文档管理聚合列表](P2-T003.md)
- [P2-T004 — Space 管理与内容结构四页](P2-T004.md)

## P2-E02

Structured Editing & Recovery

- [P2-T005 — Block-first Document Editor](P2-T005.md)
- [P2-T006 — Properties、Locale 与引用编辑](P2-T006.md)
- [P2-T007 — 自动保存、离线恢复与冲突](P2-T007.md)
- [P2-T008 — 精确修订审阅与差异](P2-T008.md)

## P2-E03

Resources & Administration

- [P2-T009 — 素材库、上传与选择器](P2-T009.md)
- [P2-T010 — Snippet 管理、编辑与引用升级](P2-T010.md)
- [P2-T011 — 产品版本与项目设置](P2-T011.md)
- [P2-T012 — 基础成员与有效权限 UI](P2-T012.md)

## P2-E04

Shared States & Acceptance

- [P2-T013 — 共享状态、键盘焦点与响应式](P2-T013.md)
- [P2-T014 — Project Overview 与真实聚合](P2-T014.md)
- [P2-T015 — 管理端文档闭环验收](P2-T015.md)

## P2-E05

Post-gate UX Remediation (2026-10-23 user field report)

2026-10-23 用户实测发现的管理端缺陷批次（根因已逐一现场核实并写入各 Issue）。属 P2-EXIT 判定后的修复项，不改变既有 Gate 结论；[P3-T002](../phase-3/P3-T002.md) 依赖本批次全部 Done。

- [P2-T016 — 素材库与选择器图片真实预览](P2-T016.md)
- [P2-T017 — 编辑器图片引用显示真实图片](P2-T017.md)
- [P2-T018 — 空间结构页快捷操作接线与只读预览](P2-T018.md)
- [P2-T019 — 任务列表块复选框与交互](P2-T019.md)
- [P2-T020 — 提示块（Callout）类型视觉区分与切换生效](P2-T020.md)
- [P2-T021 — 编辑器菜单对齐冻结基线与交互走查](P2-T021.md)

## P2-E06

Post-gate UX Remediation II (2026-10-24 user field report)

2026-10-24 用户实测反馈的第二批管理端缺陷/缺口（根因已逐一现场核实并写入各 Issue）。属 P2-EXIT 判定后的修复项，不改变既有 Gate 结论；与 Phase 3 发布链路无依赖，[P3-T002](../phase-3/P3-T002.md) 的依赖仍仅为 P2-E05 批次。

- [P2-T022 — 修订全文只读查看](P2-T022.md)
- [P2-T023 — 审阅页返回按钮双箭头修复](P2-T023.md)

## P2-E07

Editor capability absorption from air-editor — batch 1, zero contract change (2026-11-02 user request)

2026-11-02 用户要求分析 `/Users/xiaogang/gitea/air-editor`（基于 Tiptap 3 的独立编辑器库）并把其编辑器能力吸收进 DocFabric。分析结论：KDoc block 种类已比 air-editor 丰富，缺口主要在交互层。本批次只做**零契约变更**的纯编辑器 UI/交互层；涉及 KDoc Schema 扩展的能力（图片尺寸/对齐、文字颜色/字号/缩进、表格合并/列宽/单元格底色）留待 P2-E08 第二批，命名锚点/图片热区暂缓，画板因依赖私有库 `@drawing-board/designer` 舍弃，Word/Markdown 导入导出另立后续批次。

**对冻结基线的显式扩展（2026-10-17 拍板基线之外，用户 2026-11-02 授权）**：编辑器支持图片直传（粘贴/拖入/按钮 → `createAsset` → 插入引用），素材库选取入口保留；`docs/design/screens/document-editor-v2.md` 的"插入图片走素材库选取"据此扩展。

- [P2-T024 — 表格编辑增强](P2-T024.md)
- [P2-T025 — 图片处理优化](P2-T025.md)
- [P2-T026 — 附件块 UI](P2-T026.md)
- [P2-T027 — 块拖拽排序](P2-T027.md)
- [P2-T028 — 斜杠插入面板 + 上下文气泡菜单](P2-T028.md)

## P2-E08

Editor capability absorption from air-editor — batch 2, KDoc contract extensions (2026-11-03 prepared)

P2-E07 留给第二批的 **KDoc 契约扩展**：文字颜色/字号/对齐/缩进（T029）、图片尺寸与对齐（T030）、表格合并/列宽/底色——单元格 display-only attrs 转正（T031），外加 P2-E07 自审遗留的三个 P3 小修复（T032，零契约变更）。每项契约扩展走全链路：`kdoc-schema/schema.json` + fixtures → kdoc-tiptap/api-codegen 再生（TS + Go）→ 共享 fixture 矩阵 → 编辑器注册与 UI → openapi 版本 bump → `validate-contracts`/`go test`。交接提示词：[P2-E08-next-session.md](../handoffs/P2-E08-next-session.md)。

- [P2-T029 — 文字格式契约扩展](P2-T029.md)
- [P2-T030 — 图片显示契约扩展](P2-T030.md)
- [P2-T031 — 表格显示契约扩展](P2-T031.md)
- [P2-T032 — P2-E07 遗留小修复](P2-T032.md)

## P2-E09

Editor color/background/border contract extension (2026-11-05 user request)

2026-11-05 用户提供取色器/边框交互规范（文字颜色、文字背景、单元格底色、边框样式/粗细/颜色、透明度）。P2-E08 已落地合同内部分（统一取色器、文字颜色、单元格底色、受控黄色高亮）；本批次把其余能力以 KDoc V1 加法式扩展落地：highlight attrs（颜色/透明度）、单元格底色透明度、单元格与表格整体边框四件套，并补齐四个渲染面的统一语义。来源方案：[颜色/边框合同扩展方案](../handoffs/color-border-contract-extension-plan.md)。

- [P2-T033 — 颜色/背景/边框合同扩展](P2-T033.md)

## P2-E10

Unified KDoc presentation — WYSIWYG across editor, revision, preview and reader (2026-11-06 user request)

2026-11-06 用户报告：同一文档在编辑器编辑态、修订历史全文、站点草稿预览、发布站点读者端的样式不一致。根因不是解析（四端都用同一份 KDoc V1），而是四套独立渲染器 + 三套样式表；`packages/kdoc-renderer` 自 2026-10-19 起只有 README。本批次把内容渲染收敛为单一共享实现与单一规范样式表，编辑器保留 Tiptap 编校，但内容结构与只读表面一致。

- [P2-T034 — KDoc 四端统一渲染（所见即所得）](P2-T034.md)

## P2-E11

Asset Library Cleanup

- [P2-T035 — 清理无引用素材](P2-T035.md)，P2-EXIT 后增补。项目管理员按需扫描、确认并回收零引用素材。

## P2-E12

Project 素材库重构，P2-EXIT 后增补。设计采用一级文件夹、项目内搜索、类型筛选与按需预览。见 [重构计划](asset-library-refactor-plan.md) 和 [设计参考](../../design/screens/project-asset-library-proposal.md)。

- [P2-T036 — 素材服务端查询与当前版本摘要](P2-T036.md)
- [P2-T037 — 精确版本图片元数据与衍生预览](P2-T037.md)
- [P2-T038 — 管理列表、网格与选择器接入轻量查询](P2-T038.md)
- [P2-T039 — 一级文件夹与素材批量整理](P2-T039.md)
- [P2-T040 — 全屏预览、图片与 PDF 文件流程、联合验收](P2-T040.md)

P2-T036～P2-T040 已 Done / self_review_passed（自审）。P2-E12 五项完成；Phase 2 门禁由 [P2-EXIT](../GATES.md#p2-exit) 汇总判定。

## P2-E13

已交付界面视觉收敛，按用户确认的批次实施。

- [P2-T041 — 管理台共享视觉、项目框架与文档列表样板](P2-T041.md)
- [P2-T042 — 控制台配色重整与内容管理页面视觉收敛](P2-T042.md)
- [P2-T043 — 编辑器工具与属性面板视觉收敛](P2-T043.md)
- [P2-T044 — 审阅与发布视觉收敛](P2-T044.md)
- [P2-T045 — 读者端与 API 定义详情视觉收敛](P2-T045.md)
- [P2-T046 — 控制台主题提取、系统级切换与项目菜单视觉语言统一](P2-T046.md)

P2-T041～P2-T046 已 Done / self_review_passed（自审）。

## Exit

[P2-EXIT](../GATES.md#p2-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。

## P2-E14

### 文档引用编辑与行内契约（2026-11-16 退出后增补）

[统一 Spec](../../design/document-links-spec.md)。本 Epic 属退出后增补，状态、依赖与 Owner 以注册表为准。

- [P2-T047](P2-T047.md)：文档引用选择、章节定位与编辑闭环，Done / self_review_passed（自审）。
- [P2-T048](P2-T048.md)：行内文档引用契约与兼容演进，Done / self_review_passed（自审）。
- [P2-T049](P2-T049.md)：行内文档引用端到端实现，状态见任务注册表。

## P2-E15

知识空间元数据与设置联合验收（2026-11-16 退出后增补）。[统一计划](../../plans/settings-completion-plan.md)；初始均 Planned，未认领，不改变历史 Gate。

- [P2-T050 — 空间元数据正式契约与持久化](P2-T050.md)
- [P2-T051 — 空间表单与新建文档默认值接入](P2-T051.md)
- [P2-T052 — 空间与组织设置联合验收](P2-T052.md)

## P2-E16

管理端 shadcn/ui 组件体系与最新稳定前端技术栈（2026-11-17 退出后增补）。[Spec](../../design/admin-ui-system-spec.md) · [实施计划](../../plans/admin-ui-system-plan.md) · [ADR-051](../../adr/ADR-051-admin-ui-system.md)。15 项（`P2-T053`～`P2-T067`）已全部 `Done / self_review_passed`（单独自审，非独立审查），见 [P2-T067 联合验收与退出评审](../evidence/P2-T067.md)；本 Epic 退出通过不改变历史阶段 Gate，也不等于 V1 发布就绪。

- [P2-T053 — 最新稳定前端工具链与依赖基线](P2-T053.md)
- [P2-T054 — Tailwind CSS 4 构建与样式兼容迁移](P2-T054.md)
- [P2-T055 — shadcn 共享组件包与语义主题](P2-T055.md)
- [P2-T056 — 管理端页面模式与表单列表样板](P2-T056.md)
- [P2-T057 — 登录 Shell Hub 引导与搜索迁移](P2-T057.md)
- [P2-T058 — 组织身份团队与成员权限迁移](P2-T058.md)
- [P2-T059 — 文档 FAQ 与复用内容列表迁移](P2-T059.md)
- [P2-T060 — 空间项目设置治理与分析迁移](P2-T060.md)
- [P2-T061 — 素材库预览上传与选择器迁移](P2-T061.md)
- [P2-T062 — API 定义管理与契约阅读迁移](P2-T062.md)
- [P2-T063 — 站点配置构建激活与回滚迁移](P2-T063.md)
- [P2-T064 — 三类编辑器工具栏属性与选择器迁移](P2-T064.md)
- [P2-T065 — 精确审阅修订比较与恢复迁移](P2-T065.md)
- [P2-T066 — 旧组件清退与一致性约束](P2-T066.md)
- [P2-T067 — 管理端改造联合验收与退出评审](P2-T067.md)

`P2-E16` 已按[分层验证策略](../../design/admin-ui-acceptance-matrix.md#分层验证策略自-p2-t058-起执行)通过全部 Tier 1/2/3 关口并完成收口；无其余 `P2-E16` 后续任务（既有独立 V1 readiness 缺口与无沙箱环境 Firefox 复跑由相应专项另行承接）。

## P2-E17

实体短 ID 策略与管理端可读性治理（2026-11-18 退出后增补）。[Spec](../../design/id-readability-and-slug-spec.md) · [实施计划](../../plans/id-readability-plan.md) · [ADR-052](../../adr/ADR-052-entity-id-readability-slugs.md)。六项（`P2-T068`～`P2-T073`）均为 `Done / self_review_passed`，本地收口。[P2-T073 联合验收](../evidence/P2-T073.md)覆盖长短 ID、Slugs、公开与受限读者路由及历史制品冻结。既有 Gate 与 V1 readiness 各自沿用其验收证据。

- [P2-T068 — 共享 CopyableId 原语与成员/团队/空间/内容列表去噪](P2-T068.md)
- [P2-T069 — 站点发布/快照前端视觉反转与导航中文 Slug 兜底修复](P2-T069.md)
- [P2-T070 — 发布快照与构建单调业务序号契约与持久化](P2-T070.md)
- [P2-T071 — Core 读模型关联显示名补齐与引用/健康诊断可读化](P2-T071.md)
- [P2-T072 — 业务实体短 ID 生成器（newEntityID）与 KDoc/派生短 ID 切换](P2-T072.md)
- [P2-T073 — Document/Collection 可读 Slug 体系、动态集合路由与联合验收](P2-T073.md)

## P2-E18

知识空间统一树（左树右编）、文档复制与多语言工作流（2026-11-22 退出后增补）。[ADR-056](../../adr/ADR-056-space-unified-tree-and-authoring.md) · [Spec](../../design/space-unified-tree-spec.md) · [实施计划](../../plans/space-unified-tree-plan.md)。彻底退役多对多 Collection（Superseded ADR-012），引入统一单父级 `space_nodes`（`folder` 仅允许位于空间根或其他 `folder` 下，`document` 可位于根/`folder`/其他 `document` 下），补齐复制文档与新增语言变体，并重构管理端侧栏与空间左树右编工作台。六项（`P2-T074`～`P2-T079`）已全部 `Done / self_review_passed`（单独自审，非独立审查，见 [P2-T074 证据](../evidence/P2-T074.md)、[P2-T075 证据](../evidence/P2-T075.md)、[P2-T076 证据](../evidence/P2-T076.md)、[P2-T077 证据](../evidence/P2-T077.md)、[P2-T078 证据](../evidence/P2-T078.md)、[P2-T079 联合验收证据](../evidence/P2-T079.md)），本批次已在本地收口，不改变既有历史阶段 Gate。

- [P2-T074 — 空间统一树与复制/多语言契约收口、迁移 0059 与 Collection 退役](P2-T074.md)
- [P2-T075 — Core 空间统一树服务与权限掩码](P2-T075.md)
- [P2-T076 — Core 文档复制与新增语言变体（duplicate / variants）](P2-T076.md)
- [P2-T077 — Site Sources 与 Site Navigation 子树化解析及快照构建](P2-T077.md)
- [P2-T078 — Admin-Web 侧栏重构、空间“左树右编”工作台、复制/多语言与站点子树 UI](P2-T078.md)
- [P2-T079 — 空间统一树、复制与多语言全链路真实栈联合验收](P2-T079.md)

## P2-E19

彻底退役项目产品版本（ProjectVersion）与 Publication V3 升级（2026-11-23 退出后增补）。[ADR-057](../../adr/ADR-057-retire-product-versions-and-publication-v3.md) · [Spec](../../design/retire-product-versions-spec.md) · [实施计划](../../plans/retire-product-versions-plan.md)。彻底退役 `ProjectVersion`、项目默认版本、文档/FAQ/API 适用版本数组与站点版本过滤层（Superseded [ADR-013](../../adr/ADR-013-product-versions.md)，废止冻结规则 #8）；新立 Publication V3 与 FAQ Payload V3（V1/V2 历史只读与回滚兼容），OpenAPI 升级至 `0.80.0`，迁移 `0060` 原地清理 3 表 1 枚举与版本列。六项全部完成并自审通过：`P2-T080`（[证据](../evidence/P2-T080.md)）、`P2-T081`（[证据](../evidence/P2-T081.md)）、`P2-T082`（[证据](../evidence/P2-T082.md)）、`P2-T083`（[证据](../evidence/P2-T083.md)）、`P2-T084`（[证据](../evidence/P2-T084.md)）与 `P2-T085`（[证据](../evidence/P2-T085.md)：连续两轮 33 PASS / 1 documented unverified 的真实栈联合验收 + `0059→0060` 存量无损升级演练 + 33 个既有脚本退役接口清理，并修复读者分析 route 携带 JSON 引号的真实缺陷）。不改变既有历史阶段 Gate。

- [P2-T080 — 产品版本退役契约收口（OpenAPI 0.80.0 / Publication V3 / FAQ V3 / Search / Events）与迁移 0060](P2-T080.md)
- [P2-T081 — Core 项目与内容模块退役产品版本（Version / Project / Document / FAQ / API）](P2-T081.md)
- [P2-T082 — 发布构建升级 Publication V3 / FAQ V3 与移除站点版本过滤（Core + Worker）](P2-T082.md)
- [P2-T083 — 搜索投影清理版本维度与 Reader 索引适配 Publication V3](P2-T083.md)
- [P2-T084 — Admin-Web 清理版本界面并适配 0.80.0 与 Site-Renderer 适配 Publication V3](P2-T084.md)
- [P2-T085 — 退役产品版本全链路真实栈联合验收与 0059→0060 升级演练](P2-T085.md)

## P2-E20

内容两级删除（回收站 → 彻底删除）、单语种移除与站点强制解绑（2026-11-26 增补，**全批次 `P2-T086`～`P2-T090` 已 Done / `self_review_passed` 并已合并回 `codex/phase-9-ai`**）。[ADR-060](../../adr/ADR-060-content-deletion-trash-and-force-unbind.md) · [Spec](../../design/content-deletion-and-trash-spec.md) · [实施计划](../../plans/content-deletion-and-trash-plan.md) · [验收证据](../evidence/P2-T090.md)。为 Document（含单语种）、FAQ（含单语种）与 API 文档建立统一的「一级移入回收站（脱离 `space_nodes`、释放 slug、摘除管理搜索、支持还原与单语种 Re-open）→ 二级回收站彻底删除 / 清空回收站（不限是否含历史修订，历史线上站点与回滚零破坏）」；支持文档子节点上移（默认）/级联移入回收站，以及站点显式引用默认 409 + `force: true` 同事务原子解绑（OpenAPI `0.84.0` / 迁移 `0063`）。不改变既有历史阶段 Gate。

- [P2-T086 — 内容两级删除与回收站契约收口（OpenAPI 0.84.0 / 迁移 0063）](P2-T086.md)
- [P2-T087 — Core 文档与单语种两级删除、子文档策略、强制解绑站点与空间回收站服务](P2-T087.md)
- [P2-T088 — Core FAQ（含单语种）与 API 文档两级删除服务及 Worker 搜索/AI 联动](P2-T088.md)
- [P2-T089 — Admin-Web 删除预检/强制解绑弹窗、单语种删除与空间/FAQ/API 回收站界面](P2-T089.md)
- [P2-T090 — 内容两级删除与回收站真实栈全链路联合验收、`0062→0063` 升级演练与合并收口](P2-T090.md)

## P2-E21

管理端工作区空间优化与布局治理（2026-11-27 退出后增补，**全批次 `P2-T091`～`P2-T095` 已在分支 `codex/admin-workspace-layout` 完成并 `self_review_passed` 收口，本地未 push**，零后端 / 零 OpenAPI 契约 / 零数据库迁移变更）。[Spec](../../design/admin-workspace-layout-spec.md) · [实施计划](../../plans/admin-workspace-layout-plan.md) · [联合验收证据](../evidence/P2-T095.md)。针对 1280px/1440px 桌面视口文档编辑空间挤压、空间页头吸顶死区与全站多栏拥挤问题，分两批落地主侧栏 Icon Rail 收起与工作区联动、空间 44px 紧凑顶栏与可调宽目录树、容器净宽自适应属性抽屉与 TOC 避让、真·专注模式与三档正文宽幅（对齐 Document/FAQ/Snippet）、以及素材库/站点导航/API 契约/主题预览/项目中心全站治理与多视口 Chromium/axe 联合验收。`P2-T091`～`P2-T095` 全部 Done（[P2-T091 证据](../evidence/P2-T091.md)、[P2-T092 证据](../evidence/P2-T092.md)、[P2-T093 证据](../evidence/P2-T093.md)、[P2-T094 证据](../evidence/P2-T094.md)、[P2-T095 证据](../evidence/P2-T095.md)）；不改变既有历史阶段 Gate。

- [P2-T091 — 布局偏好底座与主侧栏 Icon Rail 收起态（含工作区自动联动）](P2-T091.md)
- [P2-T092 — 空间工作台紧凑顶栏与可调宽目录树（持久化与无障碍拖拽）](P2-T092.md)
- [P2-T093 — 属性栏容器自适应抽屉、文档头部减负与 TOC 智能避让](P2-T093.md)
- [P2-T094 — 真·专注模式（Zen Mode）、正文三档宽幅与三类编辑器壳层对齐](P2-T094.md)
- [P2-T095 — 全站多栏拥挤页面与“胖页头”治理及多视口 Chromium/axe 联合验收](P2-T095.md)

## P2-E22

复用内容（Snippet）双模式插入与解除关联（2026-11-27 退出后增补，**零后端 / 零 OpenAPI 契约 / 零 KDoc Schema / 零数据库迁移变更**；`P2-T096` 与 `P2-T097` 已 Done / 自审通过（[P2-T096 证据](../evidence/P2-T096.md) · [P2-T097 证据](../evidence/P2-T097.md)），`P2-T098` 已于 2026-11-28 Done / `self_review_passed`（自审，[证据](../evidence/P2-T098.md)：真实栈 Chromium + `@axe-core/playwright` 连续两轮 `23/23 PASS / 0 unverified`））。[decisions.md 增补](../../design/decisions.md) · [Spec](../../design/snippet-dual-mode-insertion-spec.md) · [实施计划](../../plans/snippet-dual-mode-insertion-plan.md) · [ADR-018](../../adr/ADR-018-snippet-revisions-references.md)。在保持受控精确修订引用不退化的前提下，落地默认「插入为可编辑内容（优先最新已批准修订，无批准回退当前草稿）」、显式切换「作为关联引用插入（精确已批准修订）」、既有 `snippetRef` 原地一键「转为可编辑内容（单步可撤销）」与「查看源片段」，全量接入 Document / FAQ（仅副本模式）/ Snippet（排除自身）三类编辑器。不改变既有历史阶段 Gate。

- [P2-T096 — `kdoc-editor` 复用内容展开底座、块 ID 重映射与 `snippetRef` 解除关联能力](P2-T096.md)
- [P2-T097 — 管理端「复用内容选择器」与 Document / FAQ / Snippet 三类编辑器接入](P2-T097.md)
- [P2-T098 — 复用内容双模式插入与解除关联真实栈端到端验收（多编辑器 + Chromium/axe）](P2-T098.md)

## P2-E23

文档差异对比重构：统一多视图富文本 Diff、全组件支持与全屏专注模式（2026-11-28 退出后增补立项，**零后端 / 零 OpenAPI 契约 / 零 KDoc Schema / 零 Publication / 零 `packages/kdoc-renderer` / 零数据库迁移变更**；四项 `P2-T099`～`P2-T102` 已于 2026-11-28 全部 Done / `self_review_passed`（自审）并收口（[P2-T099 证据](../evidence/P2-T099.md) · [P2-T100 证据](../evidence/P2-T100.md) · [P2-T101 证据](../evidence/P2-T101.md) · [P2-T102 联合验收证据](../evidence/P2-T102.md)：真实隔离栈 Chromium + `@axe-core/playwright` 连续两轮 `44/44 PASS / 0 unverified / 0 pageerror`）。[decisions.md 增补](../../design/decisions.md) · [Spec](../../design/document-diff-redesign-spec.md) · [实施计划](../../plans/document-diff-redesign-plan.md)。用统一结构化 Diff 引擎与多视图 `KdocDiffView`（融合对比 / 并排对比 / 源码 Markdown Git Diff + 审校只读全文）替代原有碎片卡片与 `<pre>` 纯文本对比；解决文档全局结构丢失、默认折叠含 H1～H3 章节锚点、全 19 类块（含表格二维对齐与重构兜底）、全屏专注对比与全站 6 大对比入口一致性问题。不改变既有历史阶段 Gate。

- [P2-T099 — 结构化 KDoc Diff 核心引擎、全组件递归对比与规范 Markdown 序列化器](P2-T099.md)
- [P2-T100 — 共享 `KdocDiffView` 多视图组件与安全 HTML 渲染层（融合/并排/源码/全屏）](P2-T100.md)
- [P2-T101 — 全站 6 大对比入口全面接入与 `RevisionReview` 真·专注全屏对比](P2-T101.md)
- [P2-T102 — 文档差异对比重构真实栈端到端验收（富组件/三视图/全屏/6 入口 + Chromium/axe）](P2-T102.md)

## P2-E24

管理端文档导入导出阶段 1：传输任务底座与全格式导出闭环（2026-11-29 立项规划；`P2-T103` 已完成契约与底座收口——OpenAPI `0.88.0` / 迁移 `0066`，`Done` / `self_review_passed`；`P2-T104` 已完成纯 Go 导出引擎——域与解析器、Markdown/ZIP 与 OOXML `.docx` 含基础 OMML，`Done` / `self_review_passed`；`P2-T105` 已完成 Typst PDF 出版引擎与 `worker` 离线容器升级，`Done` / `self_review_passed`；`P2-T106` 已完成 Core 导出 API、Worker 异步导出流水线与 24h 制品留存清理，`Done` / `self_review_passed`；`P2-T107` 已完成 Admin-Web 全触点导出界面、整库配置弹窗与任务抽屉，`Done` / `self_review_passed`；`P2-T108` 已完成阶段 1 导出全闭环真实栈联合验收与 `0065→0066` 无损升级演练——连续两轮 38/38 PASS（0 unverified / 0 pageerror / axe 0 critical·serious）、真实 Typst PDF/DOCX/MD ZIP 产物核验、双目标容器离线编译，`Done` / `self_review_passed`，阶段 1 收口）。[ADR-061](../../adr/ADR-061-document-import-export-and-typst-publishing.md) · [Spec](../../design/document-import-export-spec.md) · [实施计划](../../plans/document-import-export-plan.md) · [首项交接](../handoffs/P2-T103-next-session.md)。采用全 Go 原生（Markdown + 自研 OOXML `.docx` 含基础 OMML）+ 仅 `docfabric-worker` 内嵌离线 Typst/Noto CJK/`mitex` 方案，交付单篇 MD/Word/PDF 导出与整库（Space/子树）带封面/页眉页脚/章节自动编号/真实页码目录/书签/跨文档内部跳转 Typst PDF 及对称目录结构 Word/MD ZIP 导出（OpenAPI `0.88.0` / 迁移 `0066`）。不改变既有历史阶段 Gate。

- [P2-T103 — 文档导出契约与传输任务底座（OpenAPI 0.88.0 / 迁移 0066）](P2-T103.md)
- [P2-T104 — 纯 Go 导出转换引擎（树/权限/引用解析、Markdown/ZIP 与 OOXML `.docx`）](P2-T104.md)
- [P2-T105 — Typst PDF 出版引擎与 `worker` 离线容器升级](P2-T105.md)
- [P2-T106 — Core 导出 API、Worker 异步导出流水线与制品留存清理](P2-T106.md)
- [P2-T107 — Admin-Web 全触点导出界面、整库配置弹窗与任务抽屉](P2-T107.md)
- [P2-T108 — 阶段 1 文档导出全闭环真实栈联合验收与 `0065→0066` 升级演练](P2-T108.md)

## P2-E25

管理端文档导入导出阶段 2：全格式两步预检导入闭环（2026-11-29 立项规划；阶段 1 `P2-T108` 已收口；`P2-T109` 已完成阶段 2 导入契约收口——OpenAPI `0.89.0` / 242 操作 / 790 cases / 1802 protocol cases，4 个导入操作、27 Schema、5 导入错误码与 19 项降级告警分类、策略先行护栏，零迁移变更，`Done` / `self_review_passed`（自审，证据 [P2-T109.md](../evidence/P2-T109.md)）；`P2-T110` 已完成纯 Go 导入解析引擎（goldmark MD / 对称 ZIP 建树 / OOXML `.docx`，`Done` / `self_review_passed`，自审，证据 [P2-T110.md](../evidence/P2-T110.md)）；`P2-T111` 已完成 Core 两步预检与落盘、图片 SHA-256 去重/SSRF 降级与 Worker 批量 ZIP 建树（`Done` / `self_review_passed`，自审，证据 [P2-T111.md](../evidence/P2-T111.md)；`core:integration` 已删除 4 条 runtime-pending 豁免，242/242 操作真实抓包）；`P2-T112` 已完成 Admin-Web 两步导入向导与文档 `KdocDiffView` 覆盖对比 UI（`Done` / `self_review_passed`，自审，证据 [P2-T112.md](../evidence/P2-T112.md)）；2026-11-30 用户直报插入 **`P2-T114`**（导出 PDF 排版调优、文内锚点跳转修复与模板 locale 文案）已完成（`Done` / `self_review_passed`，自审，证据 [P2-T114.md](../evidence/P2-T114.md)）；阶段 2 收口项 **`P2-T113`**（阶段 2 文档导入全闭环与双向往返真实栈联合验收）已完成（`Done` / `self_review_passed`，自审，连续两轮真实隔离全栈全绿，并修复验收暴露的解析器空块 `content: null` 阻塞级缺陷；证据 [P2-T113.md](../evidence/P2-T113.md)，机读报告 [P2-T113-report.json](../evidence/P2-T113-report.json)），**阶段 2 `P2-E25` 收口（交接 [P2-E25-closeout-next-session.md](../handoffs/P2-E25-closeout-next-session.md)）**）。[ADR-061](../../adr/ADR-061-document-import-export-and-typst-publishing.md) · [Spec](../../design/document-import-export-spec.md) · [实施计划](../../plans/document-import-export-plan.md)。交付单篇 Markdown、带图片/目录树的 Markdown ZIP（双向对称目录类文档折叠 + 同包相对链接转 `documentLink` + 10 层深度与 ZIP Bomb 拦截）及 Word `.docx` 两步预检确认导入，支持新建文档/建树与文档内 `KdocDiffView` + `If-Match` 乐观锁覆盖草稿、项目内图片 SHA-256 去重与可选 SSRF 安全外链转存（OpenAPI `0.89.0`）。不改变既有历史阶段 Gate。

- [P2-T109 — 文档导入契约收口（OpenAPI 0.89.0 预检/确认/覆盖 `If-Match`）](P2-T109.md)
- [P2-T110 — 纯 Go 导入解析引擎（`goldmark` MD / 对称 ZIP 建树 / OOXML `.docx`）](P2-T110.md)
- [P2-T111 — Core 两步预检与落盘服务、图片去重/SSRF 抓图与 Worker 批量导入](P2-T111.md)
- [P2-T112 — Admin-Web 两步导入向导与文档 `KdocDiffView` 覆盖对比 UI](P2-T112.md)
- [P2-T114 — 导出 PDF 排版调优、文内锚点跳转修复与模板 locale 文案（插入项，交付顺序在 P2-T113 之前）](P2-T114.md)
- [P2-T113 — 阶段 2 文档导入全闭环与双向往返真实栈联合验收](P2-T113.md)

## P2-E26

文档划词批注与异步评论体系（2026-12-01 立项规划并已完成 `P2-T115`～`P2-T120` 六项：`P2-T115` 落地 OpenAPI `0.92.0` / 迁移 `0068`（[证据](../evidence/P2-T115.md)）；`P2-T116` 已完成 Core 12 操作运行时、4 角色权限、归档 `409`、安全 `@提及` 与收件箱 API（[证据](../evidence/P2-T116.md)）；`P2-T117` 已完成 `@docfabric/kdoc-editor` 纯外置锚定引擎、三级重定位、纯视图高亮插件与只读/编辑态触发接口（185/185 单测全绿，`self_review_passed`，[证据](../evidence/P2-T117.md)）；`P2-T118` 已完成 Admin-Web 批注服务（全 12 操作 + Fixture）、侧栏与安全 `@提及` UI、编辑态/审阅态全集成及批准非阻断提醒（[证据](../evidence/P2-T118.md)）；`P2-T119` 已于 `codex/document-annotations` 完成项目顶栏「批注收件箱」按钮与 `unreadMentionCount`（`99+`）角标、路由/焦点/45s 轮询刷新、`AnnotationInboxDrawer`（三分栏/状态/仅看未读/游标分页/标为已读/`Escape` 焦点还原）及跨文档/语种 `?annotationThreadId=` 深链定位（`admin-web` 699/699 单测、根级 `lint`/`test`/`build` 与 Chromium+axe 双主题验证全绿，`self_review_passed`，[证据](../evidence/P2-T119.md)）；[ADR-062](../../adr/ADR-062-document-inline-annotations-and-comments.md) · [Spec](../../design/document-annotations-spec.md) · [实施计划](../../plans/document-annotations-plan.md) · [下一项交接](../handoffs/P2-E26-closeout-next-session.md)）。**`P2-T120` 已于 2026-12-01 Done / `self_review_passed`（自审，无独立第二执行者）**：真实隔离全栈联合验收连续两轮 102 checks、0 fail / 0 unverified / 0 pageerror、`axe` 0 critical·serious，覆盖空库 `0001..0068`（68 迁移 / 137 表 / 42 `z_core_change`）与存量 `0067→0068` 逐表逐字节无损升级、划词/跨段/重叠/整块锚定、L2 重匹配与 L3 失锚、WorkingCopy ETag 零碰撞、4 角色权限矩阵、审阅非阻断批准、归档 `409`、软删/还原/复制/彻底删除级联、`@提及` 候选权限交集与撤权即时清零、跨空间/语种深链，以及 13 类导出/发布/搜索产物 100% 零批注污染（[证据](../evidence/P2-T120.md)；验收暴露并修复 3 处真实 a11y/契约缺陷）。批次 `P2-E26`（`P2-T115`～`P2-T120`）六项全部收口，registry 中已无 `Planned` / `Ready` / `In Progress`；后续方向由用户调度。不重开既有历史 Gate。

- [P2-T115 — 文档批注契约与数据库前向迁移底座（OpenAPI 0.92.0 / 迁移 0068）](P2-T115.md)
- [P2-T116 — Core 文档批注运行时、安全 `@提及` 候选与站内收件箱 API](P2-T116.md)
- [P2-T117 — `@docfabric/kdoc-editor` 划词与整块批注锚定引擎及高亮视图层](P2-T117.md)
- [P2-T118 — Admin-Web 文档批注侧栏、草稿/审阅双态集成、批准提示与 `@提及` UI](P2-T118.md)
- [P2-T119 — Admin-Web 顶栏未读角标、站内「批注收件箱」抽屉与深链定位](P2-T119.md)
- [P2-T120 — 文档批注全闭环真实栈联合验收、`0067→0068` 升级演练与导出/发布零污染验证](P2-T120.md)

## P2-E27

画板内容块与私有设计器集成（`codex/drawing-board-block` 已收口：2026-12-05 `P2-T121`～`P2-T126` 全部 Done / `self_review_passed`）。已冻结 [ADR-064](../../adr/ADR-064-drawing-board-block.md) · [Spec](../../design/drawing-board-block-spec.md) · [实施计划](../../plans/drawing-board-block-plan.md) 与三项产品决策：私有包 `@drawing-board/designer` 采用编译后 Vendored Tarball 仅由 `apps/admin-web` 动态懒加载（`kdoc-*`/`site-renderer` 零依赖）；`drawingBlock` 作为 KDoc 通用基础块统一开放 Document / Snippet / FAQ，源数据与图形三产物（`schema.json` + 净化 `svg` + 可选导出 `png`）存入项目级 `drawings` / `drawing_revisions` / `drawing_content_references`（OpenAPI `0.95.0` / 前向迁移 `0002_drawings.sql`）；一期不集成 `@drawing-board/ai-plugin`。六项 Issue 已于 2026-12-05 全部 `Done` / `self_review_passed`： [`P2-T121`](P2-T121.md)（[证据](../evidence/P2-T121.md)）、[`P2-T122`](P2-T122.md)（[证据](../evidence/P2-T122.md)）、[`P2-T123`](P2-T123.md)（[证据](../evidence/P2-T123.md)）、[`P2-T124`](P2-T124.md)（[证据](../evidence/P2-T124.md)）、[`P2-T125`](P2-T125.md)（[证据](../evidence/P2-T125.md)）与收口项 [`P2-T126`](P2-T126.md)（[联合验收证据](../evidence/P2-T126.md)：真实隔离栈连续两轮各 58 checks / 0 fail / 0 unverified / 0 pageerror / axe 0 critical·serious；批次收口交接 [P2-E27-closeout-next-session.md](../handoffs/P2-E27-closeout-next-session.md)）；不重开既有历史 Gate。

- [P2-T121 — Vendored 私有包接入、Vite 8 / `/admin/` DedicatedWorker 冒烟与 Docker 接线](P2-T121.md)
- [P2-T122 — 画板契约与数据库前向迁移底座（KDoc `drawingBlock` / Publication V3 / OpenAPI `0.95.0` / 迁移 `0002`）](P2-T122.md)
- [P2-T123 — Core 画板运行时 API、RustFS 三产物原子落盘与 Publication 冻结构建](P2-T123.md)
- [P2-T124 — 共享渲染、`kdoc-editor` 画板节点与 Admin/Reader 全链路集成（Document / Snippet / FAQ）](P2-T124.md)
- [P2-T125 — 画板导出导入（PDF / DOCX / EPUB / MD ZIP 往返）、搜索索引、AI 保护与孤儿版本清理](P2-T125.md)
- [P2-T126 — 画板内容块全闭环真实隔离栈联合验收、`0001→0002` 无损升级与容器构建验证](P2-T126.md)

## P2-E28

嵌套容器块交互闭环、规则约束与全链路导出治理（`codex/nested-container-blocks` 已收口：2026-12-06 `P2-T127`～`P2-T131` 全部 Done / `self_review_passed`）。已冻结 [ADR-065](../../adr/ADR-065-nested-container-blocks-authoring-and-export.md) · [Spec](../../design/nested-container-blocks-spec.md) · [实施计划](../../plans/nested-container-blocks-plan.md)：明确表格单元格支持内嵌复杂块，严格禁止直接/间接 `table`-in-`table` 与 `tabs`-in-`tabs` 且结构容器嵌套深度上限为 3（普通列表不计入深度，`ValidateIntegrity` 保持历史快照兼容）；编辑器升级任意深度插入/安全删块删表、补齐容器内局部 `+` 与子块操作菜单、根治折叠 `details`/非激活 `tab` 下的表格辅助 handler 泄露与嵌套样式冲突；同步对齐 DOCX / Typst PDF / Markdown / EPUB 导出与往返导入。五项 execution 级 Issue 已于 2026-12-06 全部 `Done` / `self_review_passed`（自审）：[`P2-T127`](P2-T127.md)（[证据](../evidence/P2-T127.md)）、[`P2-T128`](P2-T128.md)（[证据](../evidence/P2-T128.md)）、[`P2-T129`](P2-T129.md)（[证据](../evidence/P2-T129.md)）、[`P2-T130`](P2-T130.md)（[证据](../evidence/P2-T130.md)）与收口项 [`P2-T131`](P2-T131.md)（[联合验收证据](../evidence/P2-T131.md)：真实隔离栈连续两轮各 `9` checks / S1～S6 全 PASS / 0 fail / 0 unverified / 0 pageerror / `axe` 0 critical·serious，并修复单元格嵌套粘贴旁路与 `.kdoc-table-scroll` 键盘可达性两项真实缺陷；批次收口交接 [P2-E28-closeout-next-session.md](../handoffs/P2-E28-closeout-next-session.md)）；不重开既有历史 Gate。

- [P2-T127 — 嵌套容器块写时语义约束与三端一致性校验](P2-T127.md)
- [P2-T128 — `@docfabric/kdoc-editor` 嵌套交互内核重构（容器内 `+`、任意深度插删与防线）](P2-T128.md)
- [P2-T129 — 嵌套浮层可见性隔离与编辑器/读者端样式作用域治理](P2-T129.md)
- [P2-T130 — 全格式导出（DOCX / Typst PDF / Markdown / EPUB）与往返导入嵌套对齐](P2-T130.md)
- [P2-T131 — 嵌套容器块全闭环真实隔离栈联合验收](P2-T131.md)

## P2-E29

传统富文本模式、可嵌入编辑器与独立可集成文档对比组件（2026-12-07 经 `/grill-me` 对齐并于新分支 `codex/embeddable-editor-and-diff` 完成立项落盘，零 OpenAPI/零数据库迁移/零 KDoc Core 契约变更）。已冻结 [ADR-066](../../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md) · [Spec](../../design/embeddable-editor-and-standalone-diff-spec.md) · [实施计划](../../plans/embeddable-editor-and-diff-plan.md)：落地 HTML↔KDoc 双向封闭 Schema 编解码（含结构化降级告警）与统一 `KdocResourceAdapter`（宿主上传 / 外部 URL / Base64 三策略，DocFabric Core 继续强制 `assetId`）；独立拆包 `@docfabric/kdoc-diff`（零 Tiptap 编辑运行时、零 `@docfabric/ui` 强依赖，提供纯核心、React、`mountKdocDiff`、`<kdoc-diff>` Shadow DOM 与 `kdoc`/`tiptap`/`html` 双边输入）；`@docfabric/kdoc-editor` 拆出 `BlockEditorShell` / `ClassicEditorShell` + `ClassicToolbar`（`classic-standard` / `classic-full` 预设）并交付跨框架 `mountKdocEditor` 与 `<kdoc-editor>` Shadow DOM 入口；同步回接 `apps/admin-web` 全部 6 处对比入口与「块式 / 传统富文本」布局切换。六项已于 2026-12-07 全部 `Done` / `self_review_passed`（自审）：[`P2-T132`](P2-T132.md)（[证据](../evidence/P2-T132.md)）、[`P2-T133`](P2-T133.md)（[证据](../evidence/P2-T133.md)）、[`P2-T134`](P2-T134.md)（[证据](../evidence/P2-T134.md)）、[`P2-T135`](P2-T135.md)（[证据](../evidence/P2-T135.md)）与 [`P2-T136`](P2-T136.md)（[证据](../evidence/P2-T136.md)）完成包与 `admin-web` 回接；收口项 [`P2-T137`](P2-T137.md)（[证据](../evidence/P2-T137.md)）完成独立外部宿主（React / Vanilla / `<kdoc-editor>` / `<kdoc-diff>`，零 Tailwind、零 `@docfabric/ui`、冲突全局 CSS）与一次性真实隔离全栈（PostgreSQL + RustFS + Meilisearch + 真实 Go Core/Worker + built `admin-web` + site-renderer）连续两轮联合验收：每轮 `33` checks、合计 `66` checks，`0` fail / `0` unverified / `0` pageerror / `axe` `0` critical·serious；根级九项门禁全部 exit `0`；批次收口交接见 [P2-E29-closeout-next-session.md](../handoffs/P2-E29-closeout-next-session.md)。本批次不重开既有历史 Gate。

- [P2-T132 — HTML↔KDoc 双向编解码器与统一 `KdocResourceAdapter` 外部资源底座](P2-T132.md)
- [P2-T133 — 独立可集成文档对比包 `@docfabric/kdoc-diff`（纯核心 + 自包含 UI + React/Vanilla/WC）](P2-T133.md)
- [P2-T134 — `@docfabric/kdoc-editor` 传统富文本模式（`ClassicToolbar` / `ClassicEditorShell` 与能力预设）](P2-T134.md)
- [P2-T135 — 可嵌入 `@docfabric/kdoc-editor` 去耦合与跨框架适配（`mountKdocEditor` & `<kdoc-editor>`）](P2-T135.md)
- [P2-T136 — DocFabric `admin-web` 回接（迁移 `@docfabric/kdoc-diff`、块式/传统切换与 UI 边界对齐）](P2-T136.md)
- [P2-T137 — 传统富文本模式、可嵌入编辑器与独立文档对比全链路联合验收与批次收口](P2-T137.md)

## P2-E30

全站界面排版、组件槽位与读者端阅读网格一致性收敛（2026-12-09 立项规划，零后端 / 零 OpenAPI / 零数据库迁移 / 零 Publication 结构变更；当前位于分支 `codex/ui-consistency-remediation`）。设计基线见 [decisions.md Addendum 2026-12-09](../../design/decisions.md#addendum-2026-12-09--全站界面排版组件槽位与读者端阅读网格一致性收敛p2-e30--approved) 与 [实施计划](../../plans/ui-consistency-remediation-plan.md)。涵盖管理端组合层 `SummaryBar` / `ViewTabs` / `ContextBanner`、复用扩展 `AsyncState(inline)` / `CopyableId`、`ListPage` 双轨强类型化、`packages/ui` 与 `admin-web` 清零 `transition-all` 与补齐 `prefers-reduced-motion`、全站 27 个管理端视图模板与交互契约对齐、读者端阅读流 vs 宽画布双网格统一与 5 套首页模板减噪，以及跨页相对几何与静态卫生守卫。**[`P2-T138`](P2-T138.md)（[证据](../evidence/P2-T138.md)）、[`P2-T139`](P2-T139.md)（[证据](../evidence/P2-T139.md)）、[`P2-T140`](P2-T140.md)（[证据](../evidence/P2-T140.md)）、[`P2-T141`](P2-T141.md)（[证据](../evidence/P2-T141.md)）、[`P2-T142`](P2-T142.md)（[证据](../evidence/P2-T142.md)）与 [`P2-T143`](P2-T143.md)（[证据](../evidence/P2-T143.md)）六项已全部 Done / `self_review_passed`（自审）**；批次收口交接见 [P2-E30-closeout-next-session.md](../handoffs/P2-E30-closeout-next-session.md)（待用户调度分支合并或后续任务）。不重开既有历史 Gate。

- [P2-T138 — UI 一致性底座、模式扩展与静态/几何守卫脚手架](P2-T138.md)
- [P2-T139 — 管理端列表试点（全部文档、FAQ、发布站点列表）](P2-T139.md)
- [P2-T140 — 读者端阅读网格统一与 5 套首页模板减噪](P2-T140.md)
- [P2-T141 — 管理端项目级其余列表、设置与 Dashboard 收口（含素材库）](P2-T141.md)
- [P2-T142 — 详情页扁平化、组织级 7 页面对齐与空间工作台微字收口](P2-T142.md)
- [P2-T143 — 旧过渡组件清退、硬守卫接入与全量联合验收](P2-T143.md)

## P2-E31

列表三级循环与重排、标题多级编号、分栏布局块及 WPS 导入链接修复（2026-12-09 立项规划，分支 `codex/editor-numbering-columns-wps`，零数据库迁移、零新增 OpenAPI 路径；**`P2-T144`（[证据](../evidence/P2-T144.md)）、`P2-T145`（[证据](../evidence/P2-T145.md)）、`P2-T146`（[证据](../evidence/P2-T146.md)）、`P2-T147`（[证据](../evidence/P2-T147.md)）、`P2-T148`（[证据](../evidence/P2-T148.md)）与 `P2-T149`（[证据](../evidence/P2-T149.md)）六项已全部 `Done` / `self_review_passed`（单模型自审）**；批次收口交接见 [P2-E31-closeout-next-session.md](../handoffs/P2-E31-closeout-next-session.md)，待用户调度分支合并或推送）。架构决策与实施计划见 [ADR-067](../../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md) 与 [实施计划](../../plans/editor-numbering-columns-and-wps-import-plan.md)。涵盖：WPS `.docx` 复杂域（`w:fldChar`+`w:instrText`）/简单域（`w:fldSimple`）超链接解析与样式名去冗余修复；KDoc V1 增量契约扩展（`heading.attrs.{numbering,numberingStart}` 与 `columns`/`column` 分栏块）及 Go/TS 三端写时校验器与 codegen；有序列表 3 层循环（`1.→a.→i.→1.`）与无序列表 3 层循环（`•→◦→▪→•`）、有序列表点击数字下拉重排/自定义/续编、Heading 与有序列表共存及多级编号（`1 / 1.1 / 1.1.1`）自定义重排与双端 TOC 同步；横向一维分栏布局块（2～6 栏、并排双表/三图、拖拽调宽、删剩 1 栏解包、移动端单列响应）；以及 HTML Codec、Diff、AI 转换与 DOCX/Typst/EPUB/Markdown 全链路同步与联合验收。不重开既有历史 Gate。

- [P2-T144 — WPS Word（`.docx`）复杂域/简单域超链接解析修复与 URL 规范化](P2-T144.md)
- [P2-T145 — KDoc V1 契约扩展（Heading 编号属性与 `columns`/`column` 分栏块）、三端校验与代码生成](P2-T145.md)
- [P2-T146 — 列表 3 层循环样式、有序列表点击重排编号与 Heading 多级编号及重排](P2-T146.md)
- [P2-T147 — 分栏容器块（`columns`/`column`）编辑器交互、拖拽调宽与双端响应式布局](P2-T147.md)
- [P2-T148 — 列表/标题编号与分栏块全链路同步（HTML Codec、Diff、AI 转换与四格式导入导出）](P2-T148.md)
- [P2-T149 — `P2-E31` 全闭环联合验收与批次收口](P2-T149.md)

## P2-E32

PDF（Typst）导出链路鲁棒性增强与故障隔离降级体系（2026-12-18 立项登记，零数据库迁移、不重开历史 `P2-EXIT` 或 `P8-EXIT`；triage: `ready-for-agent`；见 [PDF 导出链路鲁棒性增强与故障隔离规格](../../design/pdf-export-robustness-spec.md) 与 [ADR-061](../../adr/ADR-061-document-import-export-and-typst-publishing.md)）。按两阶段高内聚垂直闭环推进：

- [P2-T150 — Phase 1：PDF 导出安全生成加固、前置媒体预检、确定性错误不重试与 Fuzz 门禁](P2-T150.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T150.md)）
- [P2-T151 — Phase 2：PDF 导出分文档隔离、有界自动降级引擎、引擎中立告警契约与故障注入验收](P2-T151.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T151.md) · [收口交接](../handoffs/P2-E32-closeout-next-session.md)）

## P2-E33

DocFabric 原生无损导入导出格式（`.dfpkg`）与 Space / Document 级无损迁移（2026-12-18 经 `/grill-me` 对齐 16 项边界并立项规划，不重开历史 `P2-EXIT` 或 `P8-EXIT`；triage: `ready-for-agent`；`P2-T152`～`P2-T157` 已全部 `Done` / `self_review_passed` 自审，`P2-E33` 批次于 2026-12-19 收口）。架构决策、功能规格与实施计划见 [ADR-078](../../adr/ADR-078-native-lossless-package-format.md) · [Spec](../../design/native-lossless-package-spec.md) · [实施计划](../../plans/native-lossless-package-plan.md)。确立统一 `.dfpkg` 流式 ZIP 容器与平台契约 `packages/package-schema/`（OpenAPI `0.105.0` / 迁移 `0014_native_package_transfer_jobs.sql`），覆盖单文档同步导出与多语言 `If-Match` 覆盖、Space/子树异步导出、Project 级新建 Space 导入（仅 Project `Administrator`）与已有 Space 导入（All-or-Nothing 事务提交）、`assets`/`drawings`/`snippets` 自包含随包打包与去重、严格守卫 `Editor` 禁批 Snippet（可选显式内联展开），以及 Admin Web 五大入口与 `docfabric` CLI 原生子命令。

- [P2-T152 — 原生包契约底座：`packages/package-schema`、OpenAPI `0.105.0` 与迁移 `0014`](P2-T152.md)（`Done` / `self_review_passed` 自审）
- [P2-T153 — 纯 Go `.dfpkg` 流式编解码引擎与引用重映射内核](P2-T153.md)（`Done` / `self_review_passed` 自审）
- [P2-T154 — Core 与 Worker 原生包导出链路（单文档同步直出 + Space/子树异步导出）](P2-T154.md)（`Done` / `self_review_passed` 自审）
- [P2-T155 — Core 与 Worker 原生包导入链路（预检、单文档覆盖、已有 Space 与新建 Space 原子导入）](P2-T155.md)（`Done` / `self_review_passed` 自审）
- [P2-T156 — Admin-Web 五大交互入口接入与 `docfabric` CLI 原生导入导出子命令](P2-T156.md)（`Done` / `self_review_passed` 自审）
- [P2-T157 — 原生无损格式（`.dfpkg`）全闭环真实隔离栈联合验收与 `0013→0014` 升级演练](P2-T157.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T157.md) · [收口交接](../handoffs/P2-E33-closeout-next-session.md)）

## P2-E34

高频编校与审阅工作流提效（`v1.2-C` 阶段 1 首发批次，2026-12-20 用户确认启动立项规划并完成设计评审修订定稿，分支 `codex/v1.2c-editorial-productivity`，基于 `main@35d05c03`；不重开历史 `P2-EXIT` 或 `P8-EXIT`）。架构决策、功能规格与实施计划见 [ADR-079](../../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md) · [Spec](../../design/editorial-productivity-spec.md) · [实施计划](../../plans/editorial-productivity-plan.md)。涵盖：Project/Space 级文档模板库（4 套 `builtin_*` 内置只读种子模板、统一项目级模板路由、建文重生成 `blockId`、引用追踪保护、复用 `.dfpkg` 导入导出不升 `formatVersion`）；服务端逐篇短事务批量编排 `POST /projects/{projectId}/documents/bulk`（≤50 篇、6 类动作且禁批量 `approve`/`publish`、覆盖团队派生成员、严禁静默强制解绑站点）；审阅指派（含 `reviewer-candidates` 候选接口）、`ProjectCounts` 实时计数与「待我审阅」视图、可选未解决批注批准门槛（默认 `'warn'` 兼容 `ADR-062` 且不污染写并发 ETag，`'block'` 后端强拦截 `409`）、项目设置独立 `"editorial"` Tab 与驳回意见模板；以及独立挂载的 `CommandPalette.tsx`（编辑区外 `Cmd/Ctrl+K`、编辑区内保留超链接 `Mod-K` 并支持 `Cmd/Ctrl+Shift+K`、兼容 Zen `Escape` 与 Dirty Guard）。`P2-T158` 已 **Done / `self_review_passed`（自审）**并交付 OpenAPI `0.106.0` / codegen 与迁移 `0018`（[证据](../evidence/P2-T158.md)）；`P2-T159` 已 **Done / `self_review_passed`（自审）**交付模板库 Core API、4 套 `builtin_*` 模板、`.dfpkg` 模板导入导出与事件/Worker noop ack（[证据](../evidence/P2-T159.md)）；`P2-T160` 已 **Done / `self_review_passed`（自审）**交付批量操作编排、项目编校策略、审阅人候选与指派、批准门槛与 Editorial ETag 隔离、列表联合过滤/计数及 Core Events 43 kinds·115 operations（[证据](../evidence/P2-T160.md)），`pnpm core:integration` 313/313 操作零豁免通过；`P2-T161` 已 **Done / `self_review_passed`（自审）**交付管理台文档模板库管理/建文入口/另存模板接入，升级 `DocumentBulkActionBar` 六动作真实批量接口、逐项失败明细与失败项保留勾选并广播 `NAV_COUNTS_CHANGED_EVENT`，抽离共享项目成员/审阅人选择器供后续复用（[证据](../evidence/P2-T161.md)）；`P2-T162` 已 **Done / `self_review_passed`（自审）**交付管理台「全部 / 待我审阅 / 我负责的 / 审核中」实时计数页签与审阅联合筛选、提审/改派/接单/取消指派 UI、`warn`/`block` 批准门槛与 `409` 处理、退回修改驳回模板、项目设置独立 `"editorial"` Tab 与独立 `CommandPalette`（`Cmd/Ctrl+K` 避让、Zen Escape、Dirty Guard 与防抖检索）（[证据](../evidence/P2-T162.md)）；`P2-T163` 已 **Done / `self_review_passed`（自审）**完成 `P2-E34` 全闭环一次性真实隔离栈验收（PostgreSQL 17.2 + RustFS + Meilisearch v1.55.0 + 真实 Go `server`/`worker`/`identity-bootstrap` + 生产 `admin-web` 构建 + Playwright Chromium + axe）：`0001..0017` 种子 → `0018` 重放幂等升级（134 表 / 44 `z_core_change` 触发器、历史数据逐字节零丢失、默认 `warn`、模板/策略/审阅人指针/决策外键约束与引用触发器/审计接线正反例）、`pnpm core:integration` 4449 HTTP 响应 / 313/313 操作零豁免 / 43 kinds·115 operations、模板与 `.dfpkg` 互操作及引用保护、批量 6 动作/团队派生负责人/幂等重放/站点引用保护/侧栏计数、审阅指派/联合筛选/warn·block/block 直调 409/退回模板/解决批注后批准、`CommandPalette` 跨空间导航/快捷建文 Dirty Guard/`Mod-K` 避让/`Mod-Shift-K`/Zen Escape 焦点归还/390 响应式与 0 pageerror、全程 Active Publication 快照不变；默认全量构建模式连续 3 轮 exit 0；根级 10 项门禁全部 exit 0；验收暴露并修复 4 处联调缺陷（顶栏命令面板可访问名称 axe、`reviewer-candidates` 超 `limit: 50` 的 400、Shell/命令面板导航绕过编辑器 Dirty Guard、`openapiimport` 操作数断言 299→313）并补回归测试（[证据](../evidence/P2-T163.md) · [机读报告](../evidence/P2-T163-report.json)）。`P2-E34` 批次已收口，下一优先批次为 `v1.2-A` 可观测性与企业生产运维（待独立立项；收口交接见 [P2-E34-closeout-next-session.md](../handoffs/P2-E34-closeout-next-session.md)）。

- [P2-T158 — 契约与迁移底座：OpenAPI `0.106.0` 与迁移 `0018_editorial_productivity.sql`](P2-T158.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T158.md) · [交接](../handoffs/P2-T159-next-session.md)）
- [P2-T159 — 文档模板库 Core API、内置种子模板与 `.dfpkg` 导入导出复用](P2-T159.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T159.md) · [交接](../handoffs/P2-T160-next-session.md)）
- [P2-T160 — 批量操作编排端点、审阅指派与未解决批注批准门槛后端](P2-T160.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T160.md) · [交接](../handoffs/P2-T161-next-session.md)）
- [P2-T161 — 管理台文档模板管理/建文入口与 `DocumentBulkActionBar` 全动作升级](P2-T161.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T161.md) · [交接](../handoffs/P2-T162-next-session.md)）
- [P2-T162 — 管理台审阅指派/待我审阅/编校策略 UI 与独立 `CommandPalette`（`Cmd/Ctrl+K`）](P2-T162.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T162.md) · [交接](../handoffs/P2-T163-next-session.md)）
- [P2-T163 — `P2-E34` 全闭环真实隔离栈验收、`0017→0018` 升级演练与批次收口](P2-T163.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T163.md) · [收口交接](../handoffs/P2-E34-closeout-next-session.md)）

## P2-E35

可复用 KDoc / Transfer Go 子模块与前端编辑器/Diff SDK 解耦及 Go `1.27.5` 升级（2026-12-21 立项，分支 `codex/kdoc-sdk-extraction`，基线 `main@586f528c` / `v1.0.12`；零数据库迁移、零 OpenAPI 变更、不重开历史 `P2-EXIT` 或 `P8-EXIT`）。架构决策、规格与实施计划见 [ADR-081](../../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md) · [Spec](../../design/reusable-kdoc-transfer-and-editor-sdk-spec.md) · [实施计划](../../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)。

- [P2-T164 — PR 0：工具链升级至 Go `1.27.5`（`go 1.27.0`）与 Docker 构建基线同步](P2-T164.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T164.md) · [交接](../handoffs/P2-T165-next-session.md)）
- [P2-T165 — PR 1：`schema.gen.go` 职责拆分与 `backend/internal/transfer` 剥离 `coreapi` 依赖](P2-T165.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T165.md) · [交接](../handoffs/P2-T166-next-session.md)）
- [P2-T166 — PR 2：独立 Go 子模块 `pkg/go.mod` 与工程链条适配、`pkg/kdoc` 迁移及 `ExtractIndex` / `ApplyBlockOps`](P2-T166.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T166.md) · [交接](../handoffs/P2-T167-next-session.md)）
- [P2-T167 — PR 3：`pkg/transfer` 迁移、`kdoc://` Markdown 双向映射与跨平台 Typst 加固](P2-T167.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T167.md) · [交接](../handoffs/P2-T168-next-session.md)）
- [P2-T168 — PR 4：前端编辑器/Diff SDK 独立打包、桌面增强与 `@docfabric/kdoc-diff` 块级可视化合并](P2-T168.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T168.md) · [收口交接](../handoffs/P2-E35-closeout-next-session.md)）

## P2-E36

企业多类型文档与独立画板支持（2026-12-23 立项并完成全部本地交付，分支 `codex/p2-e36-multi-type-documents`，基线 `main@1ad7d648`；不重开历史 `P2-EXIT` 或 `P8-EXIT`，未 push / 未合并 `main` / 未打 tag）。架构决策与规格见 [ADR-082](../../adr/ADR-082-multi-type-documents-and-standalone-board.md) · [multi-type-documents-spec.md](../../design/multi-type-documents-spec.md) · [双轴审查与整改证据](../evidence/P2-E36-code-review.md) · [批次收口交接](../handoffs/P2-E36-closeout-next-session.md)。

- [P2-T169 — 企业多类型文档与独立画板支持：功能规格与实施拆解入口](P2-T169.md)（`Done` / `self_review_passed` 自审 · [Spec](../../design/multi-type-documents-spec.md) · [审查证据](../evidence/P2-E36-code-review.md) · [收口交接](../handoffs/P2-E36-closeout-next-session.md)）
- [P2-T170 — 文件文档基础闭环：目录树叶子扩展、流式上传与安全友好下载页](P2-T170.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T170.md) · [ADR-082](../../adr/ADR-082-multi-type-documents-and-standalone-board.md) · 已合入 `codex/p2-e36-multi-type-documents@923a2303`）
- [P2-T171 — 文档中心在线预览：自研 `pdf-viewer` 纯预览接入与图片/纯文本安全预览](P2-T171.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T171.md) · 已合入 `codex/p2-e36-multi-type-documents@d38e3cff`）
- [P2-T172 — 文件不可变版本链、轻量编校审阅工作台与权限治理联动](P2-T172.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T172.md) · 已合入 `codex/p2-e36-multi-type-documents@e4bb65df`）
- [P2-T173 — 独立画板（`board`）完整闭环：高频可变草稿、里程碑快照与低频审校](P2-T173.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T173.md) · 已合入 `codex/p2-e36-multi-type-documents@95659424`）
- [P2-T174 — 发布站点（`site-renderer`）多类型发布、快照冻结与三模式读者端体验](P2-T174.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T174.md) · 已合入 `codex/p2-e36-multi-type-documents@1fdc35f9`）
- [P2-T175 — `.dfpkg` v2 原生无损迁移、跨格式导出忽略与 CLI 适配](P2-T175.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T175.md) · 已合入 `codex/p2-e36-multi-type-documents@5b987ca2`）
- [P2-T176 — 双端全文搜索投影与 AI / RAG 隔离边界](P2-T176.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T176.md) · 已合入 `codex/p2-e36-multi-type-documents@0632e49c`）
- [P2-T177 — 全闭环真实隔离栈端到端联合验收、存量升级演练与容器构建验证](P2-T177.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T177.md) · [收口交接](../handoffs/P2-E36-closeout-next-session.md) · 已合入 `codex/p2-e36-multi-type-documents@e158f185`）

## P2-E37

KDoc Block 级运行时权限控制、通用分段容器（`section`）、跨文档展开（`documentInclude`）与双轨多文档聚合（2026-12-25 经 8 轮 `/grill-me` 对齐并立项登记，分支 `jacktea/kdoc-enhance` / 基线 `d779da98`；零数据库迁移、零管理端 OpenAPI 变更、不重开历史 `P2-EXIT` 或 `P8-EXIT`；已全部收口 **Done / `self_review_passed` 自审**）。架构决策、功能规格与实施计划见 [ADR-083](../../adr/ADR-083-kdoc-block-permissions-sections-and-document-composition.md) · [Spec](../../design/kdoc-block-permissions-and-composition-spec.md) · [实施计划](../../plans/kdoc-block-permissions-and-composition-plan.md) · [双轴审查证据](../evidence/P2-E37-code-review.md) · [收口交接](../handoffs/P2-E37-closeout-next-session.md)。

- [P2-T178 — KDoc V1 Schema 扩展（`section` 与 `documentInclude`）及三端契约闭环](P2-T178.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T178.md) · 已合入 `jacktea/kdoc-enhance@213e9bc4`）
- [P2-T179 — 块级权限核心模型、TS/Go 同构防篡改校验器与通用结构约束引擎](P2-T179.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T179.md) · 已合入 `jacktea/kdoc-enhance@b9eda7b2`）
- [P2-T180 — `@docfabric/kdoc-editor` Core 事务总闸、`section` 编辑内核与 NodeView 逐块权限改造](P2-T180.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T180.md) · 已合入 `jacktea/kdoc-enhance@c8b72266`）
- [P2-T181 — 三端（React/Vanilla/WC）与双外壳（`block`/`classic`）适配、定制插槽及 `documentInclude` 展开联动](P2-T181.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T181.md) · 已合入 `jacktea/kdoc-enhance@f4771f87`）
- [P2-T182 — 渲染/Markdown/Diff 配套适配与 Track 2 多文档复合组装/拆解纯函数工具](P2-T182.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T182.md) · 已合入 `jacktea/kdoc-enhance@3971aec3`）
- [P2-T183 — DOORS 场景端到端验收 Demo、浏览器交互回归与全仓门禁收口](P2-T183.md)（`Done` / `self_review_passed` 自审 · [证据](../evidence/P2-T183.md) · 已合入 `jacktea/kdoc-enhance@e94b02f2`）
