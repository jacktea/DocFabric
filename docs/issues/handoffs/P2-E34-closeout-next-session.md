# P2-E34 批次收口交接 — `v1.2-C` 高频编校与审阅工作流提效（下一优先批次：`v1.2-A` 可观测性与企业生产运维）

- 生成时间：2026-12-20
- 已完成批次：**`P2-E34`（`v1.2-C`）** — `P2-T158`、`P2-T159`、`P2-T160`、`P2-T161`、`P2-T162`、`P2-T163` 全部 **Done / `self_review_passed`（单模型自审，非独立第二执行者审查）**
  - [`P2-T158`](../phase-2/P2-T158.md)（契约与迁移底座：OpenAPI `0.106.0` + 迁移 `0018`）
  - [`P2-T159`](../phase-2/P2-T159.md)（文档模板库 Core API、4 套 `builtin_*` 模板、`.dfpkg` 模板导入导出）
  - [`P2-T160`](../phase-2/P2-T160.md)（批量操作编排、审阅指派/候选、编校策略与批准门槛后端）
  - [`P2-T161`](../phase-2/P2-T161.md)（管理台模板库/建文入口、`DocumentBulkActionBar` 六动作升级）
  - [`P2-T162`](../phase-2/P2-T162.md)（审阅指派/待我审阅/编校策略 UI、独立 `"editorial"` Tab、`CommandPalette`）
  - [`P2-T163`](../phase-2/P2-T163.md)（全闭环真实隔离栈验收、`0017→0018` 升级演练与批次收口；[证据](../evidence/P2-T163.md) · [机读报告](../evidence/P2-T163-report.json)）
- 分支与基线：`codex/v1.2c-editorial-productivity`（基于 `main@35d05c03`；本地提交 `088abf1d` → `bd28b462` → `9c04e25f` → `962442a3` → `7520b181`，**P2-T163 改动保留在工作区未提交**；**未执行 `git push`、合并 `main`、打 tag 或发布**）
- 下一候选：**阶段 1 第二批次 `v1.2-A` 可观测性与企业生产运维**（`ROADMAP.md` 中为顺序 2，目前**尚未立项**：未建 ADR/Spec/Plan、未在 `registry.json` 登记 Issue；须用户明确调度后先立项再开工，不自动开启任务）。

---

## 1. 批次进度摘要

1. **契约与迁移（`P2-T158`）**：OpenAPI `0.105.0 → 0.106.0`（299 → 313 操作），Go/TS codegen 再生；前向迁移 `0018_editorial_productivity.sql`（`document_templates`、`project_editorial_settings`、`document_variants.assigned_reviewer_user_id/assigned_at`、`document_editorial_decisions.reviewer_user_id`、`revision_action_requests` 扩展、`rotate_document_editorial_context`），历史迁移 `0001..0017` 字节未改；18 迁移 / 134 表 / 44 `z_core_change` 触发器。
2. **模板库（`P2-T159`）**：9 个项目级模板操作（`/projects/{projectId}/document-templates/...`、`saveDocumentAsTemplate` 挂源文档）、4 套内置只读 `builtin_prd`/`builtin_sop`/`builtin_postmortem`/`builtin_release_notes`、建文全量重生成 `blockId`/`occurrenceId`、`.dfpkg` 复用（`manifest.templateMeta`、多语种 `locale`、ADR-078 D6 `inlineMissingSnippets`、不升 `formatVersion`）、Asset/Drawing 引用追踪保护、Core Events 枚举与 Worker noop ack。
3. **批量与审阅后端（`P2-T160`）**：`POST /projects/{projectId}/documents/bulk`（≤50 篇、6 类闭集动作、逐篇独立短事务与部分成功明细、禁 `approve`/`publish`、团队派生成员 `core_project_role`、`submit_review` 定长子幂等键 `sha256(requestKey+"\x00"+documentId)`、`move_to_trash` 遇活跃站点 `409 NODE_IN_USE` 不强解绑）；`GET/PUT /projects/{projectId}/editorial-settings`（默认 `warn`、强 `If-Match`、驳回模板 ≤20）；`GET /documents/{id}/editorial/reviewer-candidates`、`PUT /documents/{id}/editorial/reviewer`；`Editorial` 写 ETag 剥离批注计数/策略/显示名；`block` 策略 `409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL`；文档列表 `assignedReviewerUserId`/`hasOpenAnnotations` 与 `locale` 联合筛选；`ProjectCounts` 增加 `assignedToMeDocuments`/`ownedByMeDocuments`；Core Events 43 kinds / 115 operations。
4. **管理台模板与批量栏（`P2-T161`）**：模板库管理视图、预览/新建/克隆/编辑/删除/导出 `.dfpkg`/导入、从模板新建（全部文档与空间新建弹窗）、编辑器「另存为模板」；`DocumentBulkActionBar` 六动作走真实批量接口，`ProjectMemberPicker`/`ReviewerPicker` 共享选择器，失败项保留勾选并广播 `NAV_COUNTS_CHANGED_EVENT`。
5. **管理台审阅与命令面板（`P2-T162`）**：`全部 / 待我审阅 / 我负责的 / 审核中` 实时计数页签与审阅联合筛选；提审/改派/接单/取消指派 UI；`warn` 确认 / `block` 阻断与 `409` 处理；退回修改驳回模板；项目设置独立 `"editorial"` Tab；独立 `CommandPalette.tsx`（编辑区外 `Cmd/Ctrl+K`、编辑区内保留 `Mod-K` 并支持 `Cmd/Ctrl+Shift+K`、`role="dialog"`、`Escape` 兼容 Zen、焦点归还、防抖检索 + `AbortController`）。
6. **全闭环验收与收口（`P2-T163`）**：
   - 新增 [`scripts/p2-t163-editorial-productivity-e2e.mjs`](../../../scripts/p2-t163-editorial-productivity-e2e.mjs)：一次性真实隔离栈（PostgreSQL 17.2 + RustFS + Meilisearch v1.55.0 + 真实 Go `server`/`worker`/`identity-bootstrap` + 生产 `admin-web` 构建与同源 `/api` 代理 + Playwright Chromium + `@axe-core/playwright`）。
   - `0001..0017` 种子 → `0018` 重放幂等升级：134 表 / 44 触发器、历史表计数与逐行 md5 零丢失、默认 `'warn'`、模板/策略/审阅人指针/决策外键约束与引用触发器/`z_core_change` 审计接线正反例全部通过。
   - API 闭环：模板/`.dfpkg` 互操作与引用保护（源文档 purge 后 Asset/Drawing 引用仍保留且不进清理候选）、候选人精确裁剪、ETag 隔离、`warn`/`block` 门槛、指派幂等、删成员/软删清指针、批量 6 动作与 Active Publication 快照不变。
   - 浏览器验收（最终代码态 `58 assertions / 0 unverified / 0 pageerror`，6 处 axe 采样 0 critical/serious，1440 + 390 视口）：模板建文/另存/导出/导入/删除保护/只读与冲突；批量负责人（团队派生）/治理日期/受众/同空间移动/跨空间禁用/提审幂等重放/回收站部分成功（失败项保留勾选、站点引用不强解绑、侧栏计数实时刷新）；待我审阅联合筛选、`warn` 确认、`block` 不可绕过弹窗 + 直调 API `409`、解决批注后批准、驳回模板退回、改派、editorial Tab 脏态拦截；命令面板跨空间/文档检索/快捷建文、Dirty Guard、`Mod-K` 超链接、`Mod-Shift-K` 面板、Zen `Escape` 焦点归还、Viewer 只读。
   - 默认全量构建模式连续 3 轮 exit 0；根级 10 项门禁（`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`、`worker:smoke`、`lint`、`test`、`build`）全部 exit 0（`core:integration`：4449 HTTP 响应 / 313/313 操作零豁免 / 43 kinds·115 operations；`worker:smoke` 通过）。
   - 验收暴露并修复 4 处联调缺陷（均补回归测试）：顶栏命令面板按钮可访问名称不匹配（axe serious）；`useEditorialReviewerCandidates` 请求 `limit: 100` 超过 API 上限 50 返回 400；Shell/命令面板直接改 hash 绕过编辑器 Dirty Guard（新增 `utils/navigationGuard.ts` 可取消导航事件 + `AppRoot`/`DocumentEditor` 接线）；`backend/internal/openapiimport/normalized_test.go` 操作数断言 `299 → 313`。
   - 新增回归测试 `apps/admin-web/src/tests/p2-t163-editorial-acceptance.test.ts`（5 项）；`admin-web` 931/931 通过。

---

## 2. 关键代码、契约与证据锚点

| 锚点 | 说明 |
| :--- | :--- |
| [`docs/adr/ADR-079-editorial-productivity-templates-bulk-review-command.md`](../../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md) · [`docs/design/editorial-productivity-spec.md`](../../design/editorial-productivity-spec.md) · [`docs/plans/editorial-productivity-plan.md`](../../plans/editorial-productivity-plan.md) | `v1.2-C` 架构决策、功能规格与实施计划（均已完成） |
| [`docs/issues/evidence/P2-T163.md`](../evidence/P2-T163.md) · [`P2-T163-report.json`](../evidence/P2-T163-report.json) · [`scripts/p2-t163-editorial-productivity-e2e.mjs`](../../../scripts/p2-t163-editorial-productivity-e2e.mjs) | 验收台账、机读报告与可重复执行的隔离栈验收脚本 |
| [`api/openapi.yaml`](../../../api/openapi.yaml)（`0.106.0`, 313 操作） · [`backend/migrations/0018_editorial_productivity.sql`](../../../backend/migrations/0018_editorial_productivity.sql) · [`backend/migrations/manifest.json`](../../../backend/migrations/manifest.json) | 正式契约与迁移基线（18 迁移 / 134 表 / 44 `z_core_change`） |
| [`backend/internal/core/document_templates.go`](../../../backend/internal/core/document_templates.go) · [`documents_bulk.go`](../../../backend/internal/core/documents_bulk.go) · [`project_editorial_settings.go`](../../../backend/internal/core/project_editorial_settings.go) · [`revisions.go`](../../../backend/internal/core/revisions.go) | 模板库、批量编排、编校策略、审阅指派/门槛与 ETag 隔离实现 |
| [`apps/admin-web/src/components/templates/`](../../../apps/admin-web/src/components/templates/) · [`documents/DocumentBulkActionBar.tsx`](../../../apps/admin-web/src/components/documents/DocumentBulkActionBar.tsx) · [`shell/CommandPalette.tsx`](../../../apps/admin-web/src/components/shell/CommandPalette.tsx) · [`settings/ProjectEditorialSettingsSection.tsx`](../../../apps/admin-web/src/components/settings/ProjectEditorialSettingsSection.tsx) | 前端模板库、批量栏、命令面板与 editorial 设置 Tab |
| [`apps/admin-web/src/utils/navigationGuard.ts`](../../../apps/admin-web/src/utils/navigationGuard.ts) · [`apps/admin-web/src/tests/p2-t163-editorial-acceptance.test.ts`](../../../apps/admin-web/src/tests/p2-t163-editorial-acceptance.test.ts) | P2-T163 验收新增的导航守卫与回归测试 |
| [`docs/issues/phase-2/README.md#p2-e34`](../phase-2/README.md#p2-e34) · [`docs/issues/registry.json`](../registry.json) · [`STATUS.md`](../../../STATUS.md) · [`docs/plans/ROADMAP.md`](../../plans/ROADMAP.md) | 收口后的状态权威源与路线图（`P2-E34` 6/6 Done；`v1.2-A` 待立项） |

---

## 3. 非目标与不可破坏边界

- 不重开历史 `P0-EXIT`～`P8-EXIT` 门禁结论；`P9-E01`（Yjs 实时协同）维持 `Deferred`；不修改历史迁移 `0001..0017`。
- `v1.2-C` 批次已收口，不再向该批次追加功能；发现 `v1.2-C` 相关缺陷时按新任务或缺陷修复追踪。
- 未经用户明确授权，不执行 `git push`、合并 `main`、打 tag、部署或发布；P2-T163 工作区改动与既有本地提交保留供用户审阅。
- 严守产品边界：编校批准与线上发布分离、任何 AI/自动化流程不得绕过人工审阅激活线上站点；`space_nodes.folder` 不产生 ACL 继承、不与 Site 导航强耦合；作者界面不暴露 AST/S3/Schema/WorkingCopy 等内部术语。
- `v1.2-A` 尚未立项：不得直接按 ROADMAP 规划自行标记 `Ready`/开工，须先由用户确认范围、冻结 ADR/Spec/Plan 并在 `registry.json` 登记 Issue。
- 真实隔离栈脚本依赖本机 Docker 与 Go 1.25.5；Go/pnpm 命令前置 `PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。每轮验收自动清理容器/临时目录，无残留。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
请对 DocFabric 阶段 1 下一优先批次「v1.2-A 可观测性与企业生产运维」执行立项规划（当前尚未立项，未经我确认范围前不要写实现代码、不要修改历史门禁或发布）。

开始前按 docs/README.md 分层加载：
- AGENTS.md
- docs/issues/registry.json（确认 P2-E34 / v1.2-C 的 P2-T158～P2-T163 全部 Done / self_review_passed，当前无 In Progress 任务）
- docs/issues/handoffs/P2-E34-closeout-next-session.md
- docs/issues/evidence/P2-T163.md 与 P2-T163-report.json
- docs/plans/ROADMAP.md 阶段 1（顺序 C → A → B → D）与 v1.2-A 行
- docs/adr/README.md 与 docs/plans/editorial-productivity-plan.md（参考已完成批次的 ADR/Spec/Plan 结构）
- .agents/skills/release/SKILL.md（发布口径与已知坑，仅作边界了解，不执行发布）

背景与边界：
- 当前分支 codex/v1.2c-editorial-productivity（基于 main@35d05c03），工作区包含 P2-T163 验收修复与文档改动（未 push、未合并 main、未打 tag、未发布）；保留工作区已有修改，不 reset、不覆盖他人工作。P2-T163 验收完成时 Active Publication 未被修改，OpenAPI 0.106.0 / 迁移 0018（18 迁移 / 134 表 / 44 触发器）为当前基线。
- v1.2-A 目标（待与用户逐项确认后冻结）：Prometheus /metrics（server / worker / site-renderer）+ Grafana 看板与告警模板；管理端审计日志查询与 CSV/JSON 合规导出；通用 Outbox DLQ 与 Webhook 失败投递可视化及单条/批量重放；PostgreSQL + RustFS + Meilisearch 三件套一致性备份、校验与恢复演练。
- 约束：零新增重基础设施（不引入 Kafka/Redis）；审计查询与重放严格鉴权、保护密钥与正文不泄露；/metrics 默认与管理面/公网隔离；不破坏 ADR-071 既有通知枚举兼容边界；人工审阅与发布分离不可绕过；历史迁移 0001..0018 不改字节；未经授权不 push/合并/打 tag/发布。
- 交付物：与用户确认范围后产出一份 v1.2-A 的 ADR + Spec + Plan、在 registry.json 与 phase-2/README.md 登记 Epic/Issue（初始保持 Planned/Ready），并生成第一项任务的 handoff 与可直接复制的启动提示词；本会话不自动开工实现。
```
