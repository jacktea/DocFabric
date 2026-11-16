# P3-T015 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 仅执行 P3-T015「发布引用诊断与站内跳转联合验收」。

先检查 `git status --short --branch`、`git rev-parse HEAD` 和工作树／暂存区差异。以 `codex/phase-7-internal-knowledge-access` 上已自审的 P2-T047 本地交付提交为接续基线。用 `git log -1 --format=%H --grep='^feat(editor): close document reference editing$'` 核对该提交，登记实际 HEAD 与差异，保留工作树里的其他规划，不 reset 或覆盖。

必读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-3/README.md`、`phase-3/P3-T015.md`、`docs/design/document-links-spec.md`、冻结 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX 和本 Issue 关联发布／预览原型。按 Spec 读 ADR-001/003/004/007/045、KDoc／Publication Schema 和 OpenAPI，并复核 P2-T047、P3-EXIT、P7-EXIT、P8-T002 的 Done 和实际证据。开工资格满足后登记 Planned → Ready → In Progress、Owner 和实际基线。

只实现本次站点发布闭包的结构化诊断和站内 documentRef／章节跳转。复用 `backend/internal/core/publications.go`、精确快照和权限判断，先补正式诊断 OpenAPI、fixtures 和生成物，再接管理界面。预览和 Reader 只消费其对应快照允许的路由与锚点，支持跨页面、直接访问、刷新、新标签、折叠锚点及预览返回。覆盖来源／产品版本排除、Locale hide／显式 fallback、缺失章节、安全掩码、过期与正式构建重验、失败时 Active 保留、激活／回滚和 restricted 鉴权。保持既有跨激活请求语义。不自动纳入依赖文档，不启动行内引用、跨 Site／Project、永久重定向或后续 Issue。

按 L03–L09、L11、L12 验收。执行合同、`codegen:check`、适用的 lint/test/build、真实 Core/PostgreSQL/Worker 与受控预览和 Reader 浏览器证据。记录 cwd、命令、退出码、候选 SHA、失败／未验证项与证据路径，fixture 不充当真实集成。先标 Review，再单独复核范围、差异、依赖与证据，通过才标 Done/self_review_passed（自审，非独立审查）。同步 Issue、registry、STATUS，且仅本地提交 P3-T015 相关改动，不 push/merge/deploy。完成后报告提交和验证结果，并提供下一条可执行任务的可复制提示词。
