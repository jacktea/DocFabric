# 下一会话提示词：P2-T057

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T057「登录 Shell Hub 引导与搜索迁移」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T057.md、admin-ui-system-plan.md，以及 docs/design/admin-ui-system-spec.md、admin-ui-dependency-baseline.md 和 JSON 快照、admin-ui-acceptance-matrix.md、admin-ui-migration-inventory.json、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、ADR-051、docs/development/toolchain.md，以及 P2-T055 / P2-T056 的最终证据（docs/issues/evidence/P2-T055.md、P2-T056.md、P2-T056-commands.json）。

沿用 codex/admin-ui-shadcn。活动分支起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，规划提交、P2-T053、P2-T054、P2-T055 与 P2-T056（实现候选 3ebe44e2db6ab6b828f6ee1e709e02ba401e5aa5 及收口提交）均在其后；先核对实际 HEAD 与工作区洁净度，不 reset、覆盖或清理其他修改。前序本地提交与合并推送授权均不代表本项应自动推送/合并/部署。

复核 registry 中 P2-T056 的 Done 证据后，将 P2-T057 由 Planned → Ready → In Progress，登记 Owner 与精确基线。

在 P2-T053～P2-T056 已冻结基线（Node 24.12.0、pnpm 12.21.0、TypeScript 5.9.3、React 19.3.1、Vite 8.3.8、@tailwindcss/vite 4.3.5、@docfabric/ui、shadcn@4.23.0、radix-ui@1.8.1、lucide-react@1.74.0、sonner@2.0.8、react-day-picker@10.0.2、@tanstack/react-table@9.3.1、Playwright 1.65.1、@axe-core/playwright@4.14.0）与 `components/patterns/` 页面模式体系之上：
1. 将范围内的登录/强制改密/组织选择（`components/auth/*`）、全局导航/侧栏/抽屉/主题与用户菜单（`components/layout/*`）、Project Shell 与 WorkspaceSlot（`components/shell/*`）、Project Hub（`components/hub/*`）、引导面板（`components/onboarding/*`）、顶部快捷搜索与项目搜索页（`components/search/*`），以及 `App.tsx` / `main.tsx` 相关路由与样式统一迁移至 `@docfabric/ui` 与 `components/patterns/`（ListPage/FilterToolbar/DataTable/PaginationBar/AsyncState/StatusBadge/Section/FormField/FormActions/ConfirmAction）。
2. 严格保持已冻结产品与权限语义：
   - Project 内仅有 Project Switcher，无组织切换器；组织切换仍在 Hub/OrgShell，且 Hub 未就绪项目计数不得伪造为 0；
   - 登录、强制改密（422/401）、组织选择（`login()` 返回多组织选择）与 session 过期/退出清理保持原语义，页面迁移不存储秘密凭证；
   - 顶部搜索保持桌面原位输入 + 结果浮层、窄屏图标弹层（不改为全屏 command palette），打开/关闭与结果导航保留编辑中上下文及搜索关键词；
   - 项目切入/切出时清理未决异步请求竞态，保持空间实时授权裁剪与零无权标题/计数泄露；`VersionManagementView`/`OrganizationSettings` 等非 P2-T057 业务模块禁止顺带重构，必要公共适配修改（例如兼容层或 Shell 接缝）须说明原因；
   - 所有交互与状态原语消费 `@docfabric/ui` / `components/patterns/`，禁止直接导入 `radix-ui`/`@radix-ui/*`/`@base-ui/*` 或越权导入 `@tanstack/react-table`。

按新矩阵完成 U01、U02、U03、U04、U05、U06、U07（适用列表检索/游标分页）、U10 适用项（无关项说明原因，不静默跳过）：运行根六项、`pnpm peers check`、干净 worktree 冻结安装测试/构建、复用并运行真实 Core/PostgreSQL/Meilisearch/Chromium 联合验证脚本（`scripts/admin-search-query-core.mjs` 及其它真实登录/Hub/导航浏览器回归，覆盖真实登录/session 过期/403 越权、Hub 创建与切换、搜索高亮/授权裁剪/竞态、Tab/Esc/返回焦点、四主题及 `system` 持久化、1440/1024/768/390px 与 `@axe-core/playwright` 扫描；如当前沙箱仍阻塞 Firefox 启动须如实记为未验证）。记录 cwd、工具版本、命令、退出码、候选 SHA、结果与未验证/失败项；既有 V1 readiness 问题不因本项迁移交付自动结案。

完成先标 Review，单独自审范围/差异/证据/依赖，明确非独立审查，再标 Done；同步 Execution Record、registry、STATUS、admin-ui-migration-inventory.json 与证据。只做本地提交，不 push/merge/deploy。结束给出可直接复制的下一会话提示词 P2-T058，含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求；不要开始下一项，并将这一交接要求继续传递。
```
