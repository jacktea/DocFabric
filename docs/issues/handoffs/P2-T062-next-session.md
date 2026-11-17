# 下一会话提示词 · P2-T062

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T062「API 定义管理与契约阅读迁移」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/GATES.md（P2-EXIT、P6-EXIT）、docs/issues/phase-2/{README,P2-T062}.md、docs/issues/admin-ui-system-plan.md。再读 docs/design/ 下的 admin-ui-system-spec.md、admin-ui-dependency-baseline.md、admin-ui-dependency-snapshot.json、admin-ui-acceptance-matrix.md（含分层验证策略）、admin-ui-migration-inventory.json、decisions.md 最终冻结章节、REVIEW-INDEX.md、STATE-ACCEPTANCE-MATRIX.md 及 API 定义/契约阅读关联原型与纠正。读 docs/development/toolchain.md、ADR-051、ADR-036/037/038（API 定义正式契约）与 api/openapi.yaml 中 API definition/revision/import/security/schema 正式操作。复核 docs/issues/evidence/{P2-EXIT,P2-T056,P2-T060,P2-T061,P6-EXIT,P8-EXIT-release-readiness-r2}.md 与 P2-T061-commands.json。

沿用 codex/admin-ui-shadcn。活动起点为 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，P2-T061 实现候选以 registry 登记为准（本地未 push）。先核对实际分支、HEAD、工作区与前序提交；保留已有未提交修改，不 reset、覆盖或清理其他任务工作。复核 registry 与实际证据，确认 P2-EXIT、P2-T056、P6-EXIT 的完成条件，以实际 HEAD 登记 Owner 与精确基线，按 Planned → Ready → In Progress 执行。

沿用 P2-T053～P2-T061 冻结工具链与 @docfabric/ui / components/patterns 体系。仅迁移 components/api/（列表、创建/导入对话框、详情四标签、修订、契约阅读/安全/Schemas）与必要边界适配。保持精确 DefinitionRevision 不可变、导入有效/警告/无效三态、Schema 循环与引用校验、安全方案只读呈现、Owner/Team 权限语义与掩码 404、删除/归档 409/204 边界、精确修订阅读不带编辑状态。禁止依赖漂移、直连 Radix/Base UI、客户端替代服务端游标/排序，禁止越权重构编辑器或发布模块。Portal 公开制品标识（siteId 出现在静态 HTML）与素材目录原件请求等既有 V1 readiness 缺口继续跟踪，不在本项顺手修。

执行 admin-ui-acceptance-matrix.md 的 Tier 1。必跑 pnpm format、pnpm --filter @docfabric/ui --filter @docfabric/admin-web lint（含 tsc 与 UI 边界）、pnpm --filter @docfabric/ui --filter @docfabric/admin-web test、pnpm --filter @docfabric/admin-web build。单次真实 Core/PostgreSQL/Chromium 联合回归覆盖 U02–U08 适用项：API 导入有效/警告/无效、Schema 循环/引用失败、精确修订阅读与修订列表、四角色权限与掩码、加载/空/错/重试、键盘 Esc/焦点归还、axe 扫描、1440px/390px 与 pine/midnight 抽检；未覆盖项逐条说明理由。纯前端迁移若未改依赖、Go、契约/KDoc、渲染端或根脚本，跳过 clean worktree 冻结重装、peers、完整根/Go/契约/codegen/KDoc 检查、WebKit/Firefox 与无关模块脚本，分别标 DEFERRED_TO_T066 / DEFERRED_TO_T067。新增浏览器/边界脚本由本项交付并记录真实命令，不假定已存在。记录实际 cwd、命令、退出码、工具版本、候选 SHA、结果、缺口与证据路径。

完成后先标 Review，再单独自审范围、差异、前置与证据（明确非独立审查），满足验收后标 Done。同步目标 Issue Execution Record、registry、STATUS、admin-ui-migration-inventory.json，以及 P2-T062.md / P2-T062-commands.json 验收证据。仅本地提交，禁止自动 push、merge 或 deploy。结束交付可直接复制的下一会话提示词（P2-T063），含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求与 Tier 1 策略，继续传递交接要求。不要启动下一项。
```
