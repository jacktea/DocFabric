# 下一会话提示词 · P2-T063

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T063「站点配置构建激活与回滚迁移」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/GATES.md（P3-EXIT）、docs/issues/phase-2/{README,P2-T063}.md、docs/issues/admin-ui-system-plan.md。再读 docs/design/ 下的 admin-ui-system-spec.md、admin-ui-dependency-baseline.md、admin-ui-dependency-snapshot.json、admin-ui-acceptance-matrix.md（含分层验证策略 Tier 2）、admin-ui-migration-inventory.json、decisions.md 最终冻结章节、REVIEW-INDEX.md（发布站点/内容来源/发布详情与激活/历史发布回滚/站点导航/主题/访问与鉴权/站点设置/草稿预览与解析原型及纠正）、STATE-ACCEPTANCE-MATRIX.md 及发布链路关联原型。读 docs/development/toolchain.md、ADR-051、ADR-021/028/030（发布构建/激活/回滚）、ADR-034/038（FAQ/API payload）、ADR-049/运行时文档（跨站绑定）与 api/openapi.yaml 中 site/publication/build/activation/rollback/navigation/theme/access 正式操作。复核 docs/issues/evidence/{P3-EXIT,P3-T019,P2-EXIT,P2-T056,P2-T060,P2-T061,P2-T062}.md 与 P2-T062-commands.json。

沿用 codex/admin-ui-shadcn。活动起点为 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，P2-T062 实现候选以 registry 登记为准（01a623f，本地未 push）。先核对实际分支、HEAD、工作区与前序提交；保留已有未提交修改，不 reset、覆盖或清理其他任务工作。复核 registry 与实际证据，确认 P2-T056、P3-EXIT、P3-T019 完成条件，以实际 HEAD 登记 Owner 与精确基线，按 Planned → Ready → In Progress 执行。

沿用 P2-T053～P2-T062 冻结工具链与 @docfabric/ui / components/patterns 体系。仅迁移 components/sites（SiteManagementView 列表、来源/导航/主题/预览/发布/访问页签、PreviewReader 外壳不重写正文渲染）与相关对话框。保持：来源解析候选冻结与精确 Revision/API Definition 修订固定；公开站点非 Public 来源管理员风险确认；Locale 默认缺失告警隐藏与可选显式回退；构建与激活分离、事前勾选且无告警才自动激活；激活原子切换精确 Publication；回滚仅复用历史成功制品且不重建；停用需显式执行且既有站点保留；主题预览样式隔离不被管理端 token/Preflight 污染；加载或重新获取候选不得替换用户已确认的精确 build/Publication，失败/取消/撤权保留当前 Active 指针；过期预览与并发操作不得使用旧上下文；站内/跨站引用诊断按正式绑定投影。禁止依赖漂移、直连 Radix/Base UI、客户端替代服务端游标/排序；禁止越权重构 Worker、Reader 运行时、KDoc 或 OpenAPI 合同。既有 V1 readiness 缺口（Portal 公开制品标识、素材目录原件请求）继续跟踪，不在本项顺手修。

执行 admin-ui-acceptance-matrix.md 的 Tier 2：必跑 pnpm format、pnpm --filter @docfabric/ui --filter @docfabric/admin-web lint、test、build；如触及 @docfabric/kdoc-renderer 或根配置则扩大受影响包。领域重点真机链路（Chromium，真实 Core/PostgreSQL/Worker）：构建→激活→历史回滚全链、风险确认、失败/无权/过期预览、Active 指针与 build/manifest 前后对照、Preview 样式隔离、精确候选不被刷新替换、@axe-core/playwright 扫描、键盘 Esc/焦点归还、1440px/390px 与 pine/midnight 抽检；未覆盖项逐条说明理由。纯前端迁移若未改依赖、Go、契约/KDoc、渲染端或根脚本，跳过 clean worktree 冻结重装、peers、完整根/Go/契约/codegen/KDoc 检查与无关模块脚本，分别标 DEFERRED_TO_T066 / DEFERRED_TO_T067；WebKit 代表链按 Tier 2 要求执行并如实记录（受沙箱阻塞时记 NOT_VERIFIED 并说明）。新增浏览器/边界脚本由本项交付并记录真实命令，不假定已存在。记录实际 cwd、命令、退出码、工具版本、候选 SHA、结果、缺口与证据路径。

完成后先标 Review，再单独自审范围、差异、前置与证据（明确非独立审查），满足验收后标 Done。同步目标 Issue Execution Record、registry、STATUS、admin-ui-migration-inventory.json，以及 P2-T063.md / P2-T063-commands.json 验收证据。仅本地提交，禁止自动 push、merge 或 deploy。结束交付可直接复制的下一会话提示词（P2-T064），含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求与 Tier 2 策略（kdoc-editor 共享包必测项），继续传递交接要求。不要启动下一项。
```
