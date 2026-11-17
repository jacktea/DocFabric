# 下一会话提示词：P2-T059

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T059「文档 FAQ 与复用内容列表迁移」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T059.md、admin-ui-system-plan.md，以及 docs/design/admin-ui-system-spec.md、admin-ui-dependency-baseline.md 和 JSON 快照、admin-ui-acceptance-matrix.md、admin-ui-migration-inventory.json、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、ADR-051、docs/development/toolchain.md，以及 P2-T056 / P2-T058 / P5-EXIT 的最终证据（docs/issues/evidence/P2-T056.md、P2-T058.md、P2-T058-commands.json、P5-EXIT.md）。

沿用 codex/admin-ui-shadcn。活动分支起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，规划提交及 P2-T053～P2-T058（P2-T058 实现候选 108ab31227253c545ac6374c65b05bda050f0637 及收口提交）均在其后；先核对实际 HEAD 与工作区洁净度（保留工作区已有分层验证文档等未提交修改），不 reset、覆盖或清理其他修改。前序本地提交与合并推送授权均不代表本项应自动推送/合并/部署。

复核 registry 中 P2-T056 与 P5-EXIT 的真实 Done 证据（以及 GATES.md#p5-exit）后，将 P2-T059 由 Planned → Ready → In Progress，登记 Owner 与精确基线。

在 P2-T053～P2-T058 已冻结基线（Node 24.12.0、pnpm 12.21.0、TypeScript 5.9.3、React 19.3.1、Vite 8.3.8、@tailwindcss/vite 4.3.5、@docfabric/ui、shadcn@4.23.0、radix-ui@1.8.1、lucide-react@1.74.0、sonner@2.0.8、react-day-picker@10.0.2、@tanstack/react-table@9.3.1、Playwright 1.65.1、@axe-core/playwright@4.14.0）与 `components/patterns/` 体系之上：
1. 将范围内的 `components/documents/*`、`components/faqs/{FaqManagementView,CreateFaqModal}.tsx`（含关联 `faqList` 等辅助状态）、`components/snippets/{SnippetManagementView,CreateSnippetModal}.tsx` 统一迁移至 `@docfabric/ui` 与 `components/patterns/`（ListPage/FilterToolbar/DataTable 或按需隔离的 TanStackDataTable/PaginationBar/AsyncState/StatusBadge/Section/FormField/FormActions/ConfirmAction），并纳入 `apps/admin-web/scripts/check-ui-boundaries.mjs` 清单校验；
2. 严格保持已冻结产品与领域语义：
   - 编辑器正文和审阅由 P2-T064/P2-T065 实施，本项不重构三类编辑器，不统一 Document / FAQ / Snippet 生命周期；
   - Document 保持单一 Space、Locale、Audience、适用版本、Collection membership 同 Space/Primary 最多一个且可空且不形成 ACL；
   - FAQ 分类保持无 Primary、不形成 ACL、沿用 P5 真实规则；Snippet 保持精确批准修订与消费者升级语义隔离；
   - 长标题、无权限、归档只读（冻结新建/编辑/批量改写）、筛选/切项目竞态防护（AbortController / 序列号覆盖防护）、批量动作部分失败精确 API 反馈及防重复提交全部保持；
   - 非 P2-T059 业务模块禁止顺带重构，必要公共适配修改须说明原因；禁止直接导入 `radix-ui`/`@radix-ui/*`/`@base-ui/*` 或越权导入 `@tanstack/react-table`。

延续执行 `docs/design/admin-ui-acceptance-matrix.md` 定义的**分层验证策略（Tier 1 常规业务模块）**：
1. **代码、边界与单测（必跑）**：执行 `pnpm format`、`pnpm --filter @docfabric/ui --filter @docfabric/admin-web lint`（含 `tsc --noEmit` 与 `check-ui-boundaries.mjs`）、`pnpm --filter @docfabric/ui --filter @docfabric/admin-web test`、`pnpm --filter @docfabric/admin-web build`。若未改动 `package.json`、`pnpm-lock.yaml`、`backend/`、`api/`、`packages/kdoc-*`、`apps/site-renderer` 或根脚本，**免跑** `detached worktree` 干净重装、`pnpm peers check`、Go `vet/test/build`、`validate-contracts`、`codegen:check` 与 `kdoc-render-consistency.mjs`（在台账中标记 `DEFERRED_TO_T066` / `DEFERRED_TO_T067`）。
2. **本模块单次真机/浏览器回归（Chromium，必跑）**：在单次真实 Core/PostgreSQL/Chromium 链路中验证 Document/FAQ/Snippet 创建、列表、筛选、保存视图、分页、批量操作部分失败、四角色与归档只读、防重入/并发竞态、键盘 Tab/Esc 焦点还原、`@axe-core/playwright` 扫描及 `1440px`/`390px` 密集表格与 `pine`/`midnight` 主题抽检。**不再**跑 WebKit、**不再**探测已知受沙箱阻塞的 Firefox、**不重跑**其他无关模块脚本（均标 `DEFERRED_TO_T067`）。
3. **记录要求**：记录实际 cwd、工具版本、命令、退出码、候选 SHA、结果与 `DEFERRED_TO_T066`/`DEFERRED_TO_T067` 项；既有 V1 readiness 问题不因本项迁移交付自动结案。

完成先标 Review，单独自审范围/差异/证据/依赖，明确非独立审查，再标 Done；同步 Execution Record、registry、STATUS、admin-ui-migration-inventory.json 与证据。只做本地提交，不 push/merge/deploy。结束给出可直接复制的下一会话提示词 P2-T060（延续 Tier 1 分层验证要求），含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求；不要开始下一项，并将这一交接要求继续传递。
```
