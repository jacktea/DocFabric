# P3-E09 批次收口复核 — 下一会话提示词

> 本文件用于 **P3-E09 批次收口的独立复核**，不是新任务。批次已由 P3-T036 交付并自审收口（`P3-T032`～`P3-T036` 全部 Done / `self_review_passed`，见 [registry.json](../registry.json)）。本会话不实现新功能、不重开已拍板的产品决定、不 push/部署/合并；只核对关闭条件与证据可复现性，给出独立复核结论。

你是 DocFabric 仓库的复核执行模型。用户以本提示词授权开工；只做 P3-E09 收口复核，不自动启动后续批次。

## 一、阅读

1. `AGENTS.md` → `docs/README.md` → `docs/issues/registry.json` 中 P3-T032～P3-T036 与 P3-E09 条目。
2. `docs/issues/phase-3/README.md#p3-e09`、`docs/issues/phase-3/P3-T036.md`（Execution Record）。
3. `docs/adr/ADR-055-author-centric-document-links-and-excerpts.md`、`docs/plans/document-links-excerpts-plan.md`。
4. 证据：[P3-T032](../evidence/P3-T032.md)、[P3-T033](../evidence/P3-T033.md)、[P3-T034](../evidence/P3-T034.md)、[P3-T035](../evidence/P3-T035.md)、[P3-T036](../evidence/P3-T036.md)。
5. 当前 Git 状态与 HEAD（预计 `f470894` 之后的 P3-T036 交付提交）；工作树应干净，保留他人修改，不 reset/clean。

## 二、复核范围（只读核对 + 可复现验证）

1. **状态一致性**：registry、P3-T036 Execution Record、Phase 3 README、DEPENDENCIES、实施计划状态行、STATUS 快照章节是否都把 `P3-T032`～`P3-T036` 标为 Done / `self_review_passed`，且 registry 无遗留 Planned/Ready 任务。发现叙述冲突以 registry 为准并记录（不擅自改历史证据）。
2. **合同与迁移口径**：OpenAPI `0.77.0` / 189 操作 / 599 cases / 1339 protocol；迁移 `0057` / 57 迁移 / 128 表；KDoc V1-only；Publication V2 `excerpts[]`。`pnpm validate-contracts`、`pnpm codegen:check` 应 exit 0。
3. **真实栈证据可复现性**：按本机工具链重跑 `node scripts/p3-t036-links-excerpts-e2e.mjs`（隔离 stacks；Go 1.25.5 置前；预计 **41 PASS / 0 unverified / exit 0**）与 `node scripts/p3-t036-cleanup-drill.mjs`（预计 **55 迁移/130 表 → 57/128 表**、三张跨站表删除、清理归零）。若环境不可用，如实记为未验证，不写“通过”。
4. **代码回归**：`pnpm --dir apps/admin-web lint test build`（580 tests）、`pnpm --dir apps/site-renderer lint test build`（113）、`pnpm --dir packages/kdoc-renderer lint test build`（36）、`pnpm core:integration`（3479 响应/189 操作/1284 事件）、`pnpm db:smoke`（57/128）、`pnpm db:constraints`、根 `pnpm lint` / `pnpm test` / `pnpm build`。
5. **交付边界**：确认 P3-T036 只做了验收/清理演练与 3 处验收暴露的交互修复（触屏 tap、Admin 预览 hover→click、锚点跳转高亮），未恢复跨站点能力、未重写历史证据、未扩展 FAQ/Snippet 摘录、未做生产迁移/压测。
6. **未验证项**：核对 evidence 已如实登记开发库未清理、退役制品为维护事务注入模拟、未做并发/生产迁移/真机 AT、Admin 普通成员发布页为通用 403 边界。

## 三、明确不做

- 不改 Core/Worker/Admin/Reader 产品行为（复核中发现的新缺陷只记录，另立 Issue）。
- 不重开 ADR-055 已拍板事项（作者只存 Document/Space、目标缺失退化文字、冻结摘录浮层、跨站点退役不保留兼容）。
- 不重写历史 evidence/handoff；不改 registry 状态（除非发现明确状态不一致且用户确认）。
- 不 push/部署/合并；不清理他人工作树。

## 四、输出

- 复核结论：Pass / Blocked（附具体文件、命令、退出码、证据路径）。
- 若 Pass：在 `docs/issues/evidence/P3-E09-closeout.md` 新建独立复核记录（注明执行者、HEAD、命令与结果、未验证项），并报告“P3-E09 收口复核通过；registry 无 Planned/Ready 任务，后续批次需用户调度”。
- 若 Blocked：列出阻断项与最小修复建议，暂停，不自行改产品行为。
- 报告实际工作目录、命令、退出码、结果、未通过项与证据路径；工具缺失/环境不可用如实记为未验证。

## 五、当前基线事实（P3-T036 交付后）

- `P3-T032`～`P3-T036` 全部 Done / `self_review_passed`（自审；不是独立审查）。
- 真实栈验收脚本 `scripts/p3-t036-links-excerpts-e2e.mjs`：一次性隔离 PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker + 单多站点 Renderer + 生产 Admin build + Chromium；四站点、链接/摘录/风险/交互/axe/生命周期/权限/搜索/Admin；41 PASS。
- 清理演练 `scripts/p3-t036-cleanup-drill.mjs`：0055 存量库 → §4.1 六表预检 → §4.2 事务重写并提交 → 0056/0057；10 行重写、作者文字保留、57/128、三表删除。
- 验收暴露并修复：`packages/kdoc-renderer/src/excerptPopover.ts`（触屏 tap 指针归属）、`apps/admin-web/src/components/sites/PreviewReader.tsx`（Admin 预览 hover→click）、`packages/kdoc-renderer/src/anchors.ts` + `styles.css`（锚点跳转 2.4s 高亮）；新增 2 个 happy-dom 回归用例。
- 开发库仍有 T032 dry-run 的 `crossSite`/`version:2` 内容；部署新代码前必须按实施计划 §4.4 在维护窗口执行清理。
