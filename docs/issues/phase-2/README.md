# Phase 2 — Editor & Admin Foundation

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

2026-10-22 当前 P2-T001～P2-T014 已 Done（14/15），P2-T014（Project Overview 与真实聚合）已完成自审通过（Done / self_review_passed，见 [证据](../evidence/P2-T014.md)），P2-T015 保持 Planned / outline，未启动；下段为 P2-T002 时的历史进展记录，当前状态以注册表为准。

本阶段 15 个 Issue，归为 4 个 Epic。2026-10-20 经用户授权正式进入 Phase 2：Phase 1 已推送并合并远端 main（`9b509bf`），所有 Phase 2 任务共用 `codex/phase-2-editor-admin` 分支。P2-T001 已交付 Adapter（Done / self_review_passed）；P2-T002 已交付 Project Hub、Shell 与切换（Done / self_review_passed，Owner Gemini 3.8 Flash，根六项与 7 项前端测试全绿，8 个场景截图捕获），见 [证据](../evidence/P2-T002.md)。Phase 2 当前已交付 2/15 项；下一候选仅准备 [P2-T003 提示词](../handoffs/P2-T003-next-session.md)，未执行，其余 13 项保持 Planned / outline；按项细化，不按此目录自动批量执行。状态始终以注册表为准。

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

## Exit

[P2-EXIT](../GATES.md#p2-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。
