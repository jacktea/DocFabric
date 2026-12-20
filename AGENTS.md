# DocFabric — Agent Execution Rules

## 开始与任务边界

- 按 [文档地图](docs/README.md) 分层按需加载资料，勿全量通读文档树或默认读取归档目录。
- 认领前确认目标 Issue 在 [registry.json](docs/issues/registry.json) 中为 `Ready`、依赖与所属阶段门禁均已完成，并登记 Owner、状态与基线；不把 `Planned` / `Deferred` 当成已授权任务。
- 一次仅完成明确指定的 Issue，不自动遍历 Backlog；保留已有工作区修改，不 reset、覆盖或清理他人工作；新建分支默认使用 `codex/` 前缀。
- 只依赖正式 Contract（OpenAPI / Schema / Migration），缺失前置交付不得用临时私有格式绕过；fixture / mock 通过不等于业务集成完成。
- 目标 Issue 指定的文件是模块边界而非唯一可编辑白名单；必要关联修改须说明原因，不得顺手重构无关模块。
- 发现与冻结设计基线或已发布契约冲突时，记录具体文件与冲突点、暂停受影响实现并报告，不自行发明产品规则。
- 未经用户明确授权，不得执行发布、推送（push）、打 tag、部署或调用其他外部执行模型。

## 不可由静态检查替代的产品边界

- `space_nodes` 的 `folder` 不产生 ACL 继承，也不与 Site 导航强耦合（站点仅按需引用子树或动态导航）。
- 编校批准与线上发布分离；任何 AI / 自动化流程不得绕过人工审阅激活线上站点。
- 作者操作界面不暴露 AST、S3、Schema 等内部技术概念；不把 Git / PR / CI 引入为核心业务概念。

## 验证与交付

- 执行 Issue 指定验证并覆盖业务不变量、失败与权限路径，不写仅重复实现的测试。UI 变更须核对批准原型及纠正，实测加载/空/错/鉴权、保存冲突、键盘焦点与响应式（截图不能证明权限或发布原子性）。
- 如实记录工作目录、命令、退出码、结果、失败项与证据路径；工具或环境不可用记为未验证，不得写“通过”。
- 实现完成后先标 `Review`，复核范围、差异、验证证据与依赖后才可标 `Done`；单模型复核须注明“自审”，不得声称独立审查。
- 同步更新目标 Issue 的 Execution Record、[registry.json](docs/issues/registry.json) 与 [STATUS.md](STATUS.md) 快照（过程记录归 `evidence`，不写入 `STATUS.md`）；涉及契约或架构变更时同步 ADR/fixture；门禁仅由对应 Gate 证据判定。
- 标记 `Done` 收尾时，必须为下一条优先候选任务生成 `docs/issues/handoffs/<NEXT-ID>-next-session.md`（含进度摘要、代码与契约锚点、非目标边界与可直接复制的下一会话启动提示词），同步 Issue 的 `Next candidate` 与 `registry.json` 的 `handoff`，并在回复中附上该提示词；保持下一任务为 `Planned` / `Ready`，未经调度不自动开工。

## Agent skills

### Issue tracker

Issues 与规格保存在本地 `docs/issues/` 体系（`registry.json` 为状态权威源，`phase-N/` 存放规格）。See `docs/agents/issue-tracker.md`.

### Triage labels

五个标准 triage 角色沿用默认标签字符串。See `docs/agents/triage-labels.md`.

### Domain docs

单 context 布局：根目录 `GLOSSARY.md` 与 `docs/adr/`。See `docs/agents/domain.md`.

### Release pipeline

推送 main 并汇报 CI、发布 beta、发布正式版（可指定版本号）三条发布流程与本地门禁、监听配方、已知坑。See `.agents/skills/release/SKILL.md`.
