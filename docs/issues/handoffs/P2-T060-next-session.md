# 下一会话提示词 · P2-T060

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T060「空间项目设置治理与分析迁移」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/GATES.md（P2-EXIT、P8-EXIT）、docs/issues/phase-2/{README,P2-T060}.md、docs/issues/admin-ui-system-plan.md。再读 docs/design/ 下的 admin-ui-system-spec.md、admin-ui-dependency-baseline.md、admin-ui-dependency-snapshot.json、admin-ui-acceptance-matrix.md、admin-ui-migration-inventory.json、decisions.md 最终冻结章节、REVIEW-INDEX.md、STATE-ACCEPTANCE-MATRIX.md 和关联设置/总览/治理/分析原型及纠正。读 docs/development/toolchain.md，以及 ADR-011、ADR-014、ADR-044、ADR-046、ADR-047、ADR-050、ADR-051 与相应 OpenAPI/发布合同。复核 docs/issues/evidence/{P2-T052,P2-T056,P2-T059,P8-EXIT,P8-EXIT-release-readiness-r2}.md 和 P2-T059-commands.json。

沿用 codex/admin-ui-shadcn。活动起点为 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，P2-T059 实现候选为 56ee0f6ae295c4eaa80d7597adc7f1f0c1d9db6a，其后有本地收口提交。先核对实际分支、HEAD、工作区与前序提交。保留分层验证等已有未提交修改，不 reset、覆盖或清理其他工作。复核 registry 和实际证据，确认 P2-EXIT、P2-T056、P2-T052、P8-EXIT 的完成条件，以实际 HEAD 登记 Owner 与精确基线，按 Planned → Ready → In Progress 执行。

沿用 P2-T053～P2-T059 冻结工具链与 @docfabric/ui / components/patterns 体系。仅迁移 components/{spaces,settings,overview,governance,analytics} 和必要边界适配，复用 T056 版本页。覆盖空间列表/创建/详情/概览/结构/权限/设置、项目设置/归档/总览、治理详情和 Analytics 图表/筛选。保持 Collection 同 Space/同 identity、Primary 可空且最多一个、不产生 ACL 或发布导航。归档冻结新编辑及新构建并保留既有 Active Publication。治理标记不自动改变编校状态。保留 UTC 业务日、Analytics 统计口径、90 天保留期及直接 Project 管理员授权。既有 Analytics 日界失败以固定时间复现或如实记录环境，后端缺陷单独记录。禁止依赖漂移、直接引入 Radix/Base UI 或越权使用 TanStack Table。

执行 admin-ui-acceptance-matrix.md 的 Tier 1。必跑 pnpm format、pnpm --filter @docfabric/ui --filter @docfabric/admin-web lint（含 tsc 及 UI 边界）、pnpm --filter @docfabric/ui --filter @docfabric/admin-web test、pnpm --filter @docfabric/admin-web build。单次真实 Core/PostgreSQL/Chromium 联合回归，覆盖 S01–S05、O01–O03、U01–U02 中的适用项，真实治理/分析读数与拒绝、归档前后 Active Publication 对照、错误/并发/键盘焦点和 axe，抽检 1440px/390px、pine/midnight。逐项记录 U02～U08 中适用项及理由。纯前端迁移若未改依赖、Go、契约/KDoc、渲染端或根脚本，跳过 clean worktree 冻结重装、peers、完整根/Go/契约/codegen/KDoc 检查、WebKit/Firefox 和无关模块脚本，分别标 DEFERRED_TO_T066 / DEFERRED_TO_T067。记录实际 cwd、命令、退出码、工具版本、候选 SHA、结果、缺口及证据路径。既有 V1 readiness 缺口继续跟踪。

完成后先标 Review，再单独自审范围、差异、证据、依赖，明确非独立审查，满足验收后标 Done。同步目标 Issue Execution Record、registry、STATUS、admin-ui-migration-inventory.json，以及 P2-T060.md / P2-T060-commands.json 验收证据。仅本地提交，禁止自动 push、merge 或 deploy。结束交付可直接复制的下一会话提示词，含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求及 Tier 1/相关策略，继续传递交接要求。不要启动下一项。
```
