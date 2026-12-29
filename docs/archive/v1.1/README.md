# DocFabric v0 ～ v1.1 历史归档

本目录保存 `v0` 至 `v1.1` 阶段已完成功能的历史规格文档（`specs/`），仅作只读查阅，Agent 默认不读取。

## 已封存于 Git Tag 的资产

以下大体积或已完结过程资产已从工作树移除，完整内容封存于本地/远端只读 Git Tag **`archive/v1.1-legacy-docs`**（切换前最后一次提交）：

- `docs/issues/`：Phase 0～9 本地任务规格、389 份已完成 Issue、`registry.json`、handoffs 与验证证据（`evidence/`）
- `docs/plans/*-plan.md` 与 `docs/plans/PHASE-0.md`：历史批次实施计划
- `PLAN.md`：初代总体计划（包含已按 ADR-056/057 退役的 `Collection` / `ProjectVersion` 概念）
- `docs/design/prototypes/`、`review-archive/`、`review-gallery.html`、`site-templates-prototype/`、`theme-design-spec.html`、`kdoc-editor/tasks.md`：静态原型与评审画廊

如需按需查看任意历史文件：

```sh
git show archive/v1.1-legacy-docs:docs/issues/registry.json
git show archive/v1.1-legacy-docs:docs/issues/evidence/<ID>.md
```

## 当前活文档与任务入口

- 文档地图：[docs/README.md](../../README.md)
- 演进路线图：[docs/plans/ROADMAP.md](../../plans/ROADMAP.md)
- 架构决策记录：[docs/adr/README.md](../../adr/README.md)
- 新任务追踪：GitHub Issues（约定见 [docs/agents/issue-tracker.md](../../agents/issue-tracker.md)）
