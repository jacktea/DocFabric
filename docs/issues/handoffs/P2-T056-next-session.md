# 下一会话提示词：P2-T056

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T056「管理端页面模式与表单列表样板」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T056.md、admin-ui-system-plan.md，以及 docs/design/admin-ui-system-spec.md、admin-ui-dependency-baseline.md 和 JSON 快照、admin-ui-acceptance-matrix.md、admin-ui-migration-inventory.json、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、ADR-051、docs/development/toolchain.md，以及 P2-T055 的最终证据（docs/issues/evidence/P2-T055.md、P2-T055-commands.json 与 packages/ui/UPSTREAM-PROVENANCE.json）。

沿用 codex/admin-ui-shadcn。活动分支起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，规划提交、P2-T053、P2-T054 与 P2-T055（实现候选 7c5871f4724c9243482765eda300eb67f4f57aa6 及收口提交）均在其后；先核对实际 HEAD 与工作区洁净度，不 reset、覆盖或清理其他修改。前序本地提交与合并推送授权均不代表本项应自动推送/合并/部署。

复核 registry 中 P2-T055 的 Done 证据后，将 P2-T056 由 Planned → Ready → In Progress，登记 Owner 与精确基线。

在 P2-T053 / P2-T054 / P2-T055 已冻结基线（Node 24.12.0、pnpm 12.21.0、TypeScript 5.9.3、React 19.3.1、Vite 8.3.8、@tailwindcss/vite 4.3.5、@docfabric/ui、shadcn@4.23.0、radix-ui@1.8.1、lucide-react@1.74.0、sonner@2.0.8、react-day-picker@10.0.2、Playwright 1.65.1、@axe-core/playwright@4.14.0）之上：
1. 在 `apps/admin-web/src/components/patterns/` 交付可复用页面模式，明确列表、设置、详情三种页面构成，统一交付 `PageHeader`、`Section`、`FilterToolbar`、`FormField`、`FormActions`、`AsyncState`（loading / empty / no-results / error / unauthorized）、`StatusBadge`、`PaginationBar` 与 `ConfirmAction`；所有基础交互原语一律消费 `@docfabric/ui`（禁止业务/模式代码直接导入 `radix-ui` / `@radix-ui/*` / `@base-ui/*` 或按页覆写颜色/尺寸）。
2. 收敛 `apps/admin-web/src/components/common/ConsoleLayout.tsx` 与 `ListStates.tsx`（与既有消费者保持兼容或在范围样板页率先切换）；基础服务端分页 `Table` 与按需可引入的 TanStack `@tanstack/react-table` 适配器清晰分离，严禁把当前服务端分页/cursor 切片当全量在前端做客户端排序或伪分页，必须保留服务端 cursor、筛选与授权掩码/计数。
3. 以两条真实业务路径证明页面模式复用成立，且不复制控件样式：
   - 组织设置（`apps/admin-web/src/components/organizations/OrganizationSettings.tsx`）：严格保持强 `If-Match` 条件写、脏表单离开保护、412/428/422 错误保留用户输入、确认重载与最后管理员/组织资料语义；
   - 版本管理（`apps/admin-web/src/components/versions/VersionManagementView.tsx`）：严格保持版本重名校验、默认版本切换/维护/归档与“默认产品版本仅影响后续新建文档/FAQ/站点初始值、不追写既有记录”的产品语义。
4. 将两页模式与全部可用状态纳入 `#/ui-showcase` 展示，禁止借机重构或提前迁移 P2-T057..T065 其他业务模块（必要公共适配修改须说明原因）；如安装任何新增已冻结依赖（如复杂列表确需 `@tanstack/react-table@9.3.1` 时），必须经 `pnpm peers check`、prettier 化 `pnpm-lock.yaml`、`pnpm codegen && pnpm codegen:check` 并核对 Go/TS 生成物零语义漂移。

按新矩阵完成 U02、U03、U04、U05、U06、U07、U10 适用项（无关项说明原因，不静默跳过）：运行根六项、干净 worktree 冻结安装测试/构建、复用并扩充 `scripts/settings-joint-core.mjs` 中适用组织与版本真实 Core/DB API 旅程（涵盖四角色权限、强 `If-Match` 412 冲突恢复、失败保留输入、版本默认值与归档规则）、@axe-core/playwright 扫描、四主题与 `1440/1024/768/390px` 及键盘焦点/确认弹窗浏览器实测（如当前沙箱仍阻塞 Firefox 启动须如实记为未验证）。记录 cwd、工具版本、命令、退出码、候选 SHA、结果与未验证/失败项；既有 V1 readiness 问题不因模式样板交付自动结案。

完成先标 Review，单独自审范围/差异/证据/依赖，明确非独立审查，再标 Done；同步 Execution Record、registry、STATUS、admin-ui-migration-inventory.json 与证据。只做本地提交，不 push/merge/deploy。结束给出可直接复制的下一会话提示词 P2-T057，含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求；不要开始下一项，并将这一交接要求继续传递。
```
