# DocFabric — Agent Execution Rules

## 开始与任务边界

- 按 [文档地图](docs/README.md) 分层按需加载资料，勿全量通读文档树或默认读取 `docs/archive/`、`docs/history/`。
- 认领任务前通过 `gh` 核实目标 GitHub Issue 状态、标签与原生阻塞依赖（`issue_dependencies_summary.blocked_by == 0` 才可开工）；一次仅完成明确指定的任务，不自动遍历 Backlog。
- 保留已有工作区修改，不 reset、覆盖或清理他人工作；新建分支默认使用 `codex/` 前缀。
- 只依赖正式 Contract（OpenAPI / Schema / Migration），缺失前置交付不得用临时私有格式绕过；fixture / mock 通过不等于业务集成完成。
- 目标 Issue 指定的文件是模块边界而非唯一可编辑白名单；必要关联修改须说明原因，不得顺手重构无关模块。
- 发现与冻结设计基线或已发布契约冲突时，记录具体文件与冲突点、暂停受影响实现并报告，不自行发明产品规则。
- 未经用户明确授权，不得执行发布、推送（push）、打 tag、部署或调用其他外部执行模型。

## 不可由静态检查替代的产品边界

- `space_nodes` 的 `folder` 不产生 ACL 继承，也不与 Site 导航强耦合（站点仅按需引用子树或动态导航）。
- 编校批准与线上发布分离；任何 AI / 自动化流程不得绕过人工审阅激活线上站点。
- 作者操作界面不暴露 AST、S3、Schema 等内部技术概念；不把 Git / PR / CI 引入为核心业务概念。

## 验证与交付

- 执行任务要求的验证并覆盖业务不变量、失败与权限路径，不写仅重复实现的测试。UI 变更须核对批准原型及纠正，实测加载/空/错/鉴权、保存冲突、键盘焦点与响应式（截图不能证明权限或发布原子性）。
- 如实记录工作目录、命令、退出码、结果与失败项；工具或环境不可用记为未验证，不得写“通过”。
- 单模型复核须注明“自审”，不得声称独立审查。
- 验证摘要与自审结论写入目标 GitHub Issue 评论或 PR 说明；涉及架构或发布基线变更时同步 `docs/adr/` 或 [STATUS.md](STATUS.md)（历史流水账归入 `docs/history/`，不追加到 `STATUS.md`）。

## Agent skills

### Issue tracker

Issues 与 Spec 保存在本仓库 GitHub Issues（`jacktea/DocFabric`，使用 `gh` CLI、原生 Sub-issues 与阻塞依赖）。See `docs/agents/issue-tracker.md`.

### Triage labels

使用 GitHub 上的 5 个标准 triage labels（`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`）。See `docs/agents/triage-labels.md`.

### Domain docs

单 context 布局：根目录 [GLOSSARY.md](GLOSSARY.md) 与 [docs/adr/](docs/adr/README.md)。See [docs/agents/domain.md](docs/agents/domain.md).

### Release pipeline

推送 main 并汇报 CI、发布 beta、发布正式版（可指定版本号）三条发布流程与本地门禁、监听配方、已知坑。See `.agents/skills/release/SKILL.md`.
