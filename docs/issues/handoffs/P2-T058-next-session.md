# 下一会话提示词：P2-T058

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T058「组织身份团队与成员权限迁移」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T058.md、admin-ui-system-plan.md，以及 docs/design/admin-ui-system-spec.md、admin-ui-dependency-baseline.md 和 JSON 快照、admin-ui-acceptance-matrix.md、admin-ui-migration-inventory.json、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、ADR-051、docs/development/toolchain.md，以及 P2-T055 / P2-T056 / P2-T057 的最终证据（docs/issues/evidence/P2-T055.md、P2-T056.md、P2-T057.md、P2-T057-commands.json）。

沿用 codex/admin-ui-shadcn。活动分支起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，规划提交、P2-T053、P2-T054、P2-T055、P2-T056 与 P2-T057（实现候选 01499efe1329fc308c80247ba644dd313c39f928 及收口提交）均在其后；先核对实际 HEAD 与工作区洁净度，不 reset、覆盖或清理其他修改。前序本地提交与合并推送授权均不代表本项应自动推送/合并/部署。

复核 registry 中 P2-T056、P7-EXIT 与 P7-T011 的真实 Done 证据（以及 P2-T057 已完成外壳/导航上下文）后，将 P2-T058 由 Planned → Ready → In Progress，登记 Owner 与精确基线。

在 P2-T053～P2-T057 已冻结基线（Node 24.12.0、pnpm 12.21.0、TypeScript 5.9.3、React 19.3.1、Vite 8.3.8、@tailwindcss/vite 4.3.5、@docfabric/ui、shadcn@4.23.0、radix-ui@1.8.1、lucide-react@1.74.0、sonner@2.0.8、react-day-picker@10.0.2、@tanstack/react-table@9.3.1、Playwright 1.65.1、@axe-core/playwright@4.14.0）与 `components/patterns/` 体系之上：
1. 将范围内的 `components/organizations/*`、`components/teams/*`、`components/identity/*`、`components/members/*` 统一迁移至 `@docfabric/ui` 与 `components/patterns/`（ListPage/SettingsPage/FilterToolbar/DataTable/PaginationBar/AsyncState/StatusBadge/Section/FormField/FormActions/ConfirmAction/DatePicker）；`OrganizationSettings.tsx` 已在 P2-T056 迁移，保持复用与回归而不重复建设。
2. 严格保持已冻结产品与权限语义：
   - 四类默认角色（Administrator/Maintainer/Editor/Viewer）、组织角色与项目角色分离、直接/继承权限来源说明与最后管理员保护完全不变；
   - 不更换 OIDC/密码/session/API token 协议；组织 API token/密钥仅展示允许的一次性明文结果，错误、日志与截图中严禁泄露敏感凭据或已撤销秘密；
   - 日期、下拉选择、菜单、危操作确认与加载态统一；危险操作提交中禁用防重入，失败保留输入并严格遵循后端授权（403/404 撤权后不得残留可见私有信息）；
   - 非 P2-T058 业务模块禁止顺带重构，必要公共适配修改须说明原因；所有交互与状态原语消费 `@docfabric/ui` / `components/patterns/`，禁止直接导入 `radix-ui`/`@radix-ui/*`/`@base-ui/*` 或越权导入 `@tanstack/react-table`。

自本项起执行 `docs/design/admin-ui-acceptance-matrix.md` 定义的**分层验证策略（Tier 1 常规业务模块）**，聚焦本模块增量风险，不再重复全局耗时的跨栈与重装校验：
1. **代码、边界与单测（必跑）**：执行 `pnpm --filter @docfabric/ui --filter @docfabric/admin-web lint`（含 `tsc --noEmit` 与 `check-ui-boundaries.mjs`）、`pnpm --filter @docfabric/ui --filter @docfabric/admin-web test`、`pnpm --filter @docfabric/admin-web build`（以及 `pnpm format` 对本次修改文件的格式同步）。若本项未改动 `package.json`、`pnpm-lock.yaml`、`backend/`、`api/`、`packages/kdoc-*`、`apps/site-renderer` 或根脚本，**免跑** `detached worktree` 干净重装、`pnpm peers check`、Go `vet/test/build`、`validate-contracts`、`codegen:check` 与 `kdoc-render-consistency.mjs`（在台账中标记 `DEFERRED_TO_T066` / `DEFERRED_TO_T067`）。
2. **本模块单次真机/浏览器回归（Chromium，必跑）**：优先复用并扩展 `scripts/identity-access-joint-core.mjs` 等既有脚本，在单次真实 Core/PostgreSQL/Chromium 链路中验证 P2-T058 核心语义与 U02–U07 适用项（四角色与撤权、最后管理员保护、OIDC/API Token 一次性展示与错误保留、键盘 Tab/Esc 焦点恢复、`@axe-core/playwright` 扫描及 `1440px`/`390px` 布局与 `pine`/`midnight` 主题抽检）。**不再**跑 WebKit、**不再**探测已知受沙箱阻塞的 Firefox、**不重复**运行其他无关模块脚本（均标 `DEFERRED_TO_T067`）。
3. **记录要求**：记录实际 cwd、工具版本、命令、退出码、候选 SHA、结果与 `DEFERRED_TO_T066`/`DEFERRED_TO_T067` 项；既有 V1 readiness 问题不因本项迁移交付自动结案。

完成先标 Review，单独自审范围/差异/证据/依赖，明确非独立审查，再标 Done；同步 Execution Record、registry、STATUS、admin-ui-migration-inventory.json 与证据。只做本地提交，不 push/merge/deploy。结束给出可直接复制的下一会话提示词 P2-T059（并延续 Tier 1 分层验证要求），含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求；不要开始下一项，并将这一交接要求继续传递。
```
