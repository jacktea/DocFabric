# DocFabric 下一批视觉打磨交接

在 `/Users/xiaogang/github/jacktea/DocFabric` 继续用户确认的 DocFabric 界面打磨。目标是 P2-E13 下的下一项本地 Issue「内容列表与管理页视觉收敛」，候选编号 P2-T042。先核对编号和状态。待用户授权这批后，登记完整规格并通过 Ready 复核，再开始实施。

- 先阅读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md` 的 Phase 2、`docs/issues/README.md`、`registry.json`、P2-E13、P2-T041 及其证据。另读 `docs/design/decisions.md` 最终冻结章节、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`，以及本批涉及的正式 Issue、OpenAPI、ADR 和原型。沿用仓库内 `unslop` skill 与已确认方向。
- Git 以 `codex/phase-7-internal-knowledge-access` 上 P2-T041 的本地交付为参照。先核对 HEAD、分支和工作区，保留已有 `.gitignore`、`.agents/`、`logs/` 修改；记录本项实际开工基线及 Owner，核对 P2-EXIT 和各涉及模块已完成的 Issue/Gate 证据。
- 将共享间距、标题、控件、筛选与表格约定应用到 FAQ、API 列表、复用内容、素材、空间、版本、成员和设置。用各模块的真实状态与现有数据，没有状态来源时沿用已有不可用口径。保留 Space/Collection、内容编校、Audience、权限与站点契约。编辑器工具与属性、审阅发布、读者端作为后续任务。
- 运行管理端 lint、test、build。以本批代表样板在 1440、1024、768、390px 浏览器核对前后对比、加载、首次空态、筛选无结果、错误、权限反馈、键盘焦点、抽屉与滚动。已有真实联调命令复用到受影响的链路，分别记录 fixture 与真实 Core 覆盖。记录 cwd、命令、退出码、截图和限制。
- 完成后标 Review，再自审范围、原型、行为、代码差异和依赖。验收通过后同步 Issue、`registry.json`、`STATUS.md` 和必要证据，作本地提交。报告下一项可执行任务并提供可复制交接提示，等待用户发起。
