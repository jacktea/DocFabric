# P8-T004 新会话提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 本地只处理 P8-T004「访问/反馈事件与保留期」。当前登记为 Planned / outline；收到单独执行授权后先核对注册表、P8-T003/P4-EXIT 的 Done 证据与实际 HEAD，再把规格细化为 execution、登记 Ready 并认领开工。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md 的 Phase 8、docs/issues/README.md、registry.json、phase-8/README.md、P8-T004.md，以及 P8-T003 的 Issue/证据/ADR-046、P4-T006 的搜索指标口径/ADR-031 和 P8-T001/P8-T002 的治理证据。核对当前基线：OpenAPI 0.55.0 / 167 操作 / cases 514 / protocol 1183 / 43 迁移 / 114 表 / 41 事件来源 / 60 写操作；`listProjectGovernance`、`getDocumentGovernance`/`updateDocumentGovernance`、`getDocumentHealth`/`getPublicationHealth` 与项目治理页/详情/发起复核入口已交付。不要重做治理列表、坏链检测或 owner/复审日。

范围限 Analytics 的访问/反馈事件与保留期：PV 按页面加载、UV 按匿名会话/用户日去重、有帮助率=有帮助投票/总投票数；原始明细保留 90 天，日聚合长期保留。P4-T006 已交付零结果率口径与 `search_query_metrics` 90 天明细/清理命令，但聚合表、调度、Analytics API/看板与 PV/UV/反馈投票不在其中。先核实 ADR-031 的既定口径和现有 `search_query_metrics` 结构，再决定 additive Schema/OpenAPI/迁移；不要把样例、聚合与展示计数分成互相冲突的多套口径，不得把 mock 或静态图表当业务完成。

硬边界：Analytics 只记录与展示，不改变编校状态、Revision、Site Draft、Active Publication、搜索响应或治理标记；匿名读者事件不记录身份/IP/UA 等未冻结字段；90 天明细删除与长期聚合必须可复验且可重跑；Phase 9 的 AI/实时协同不进入范围。发现冻结规则或契约冲突时记录具体文件、冲突点和影响并暂停受影响部分。

在隔离真实 Core/PostgreSQL/Worker/Reader 环境验证事件写入、PV/UV 去重、有帮助投票、零结果率与分母、90 天边界、日聚合与展示自洽、失败降级和权限/匿名路径；涉及 UI 时核对批准的分析页样式、加载/空/错/权限、键盘焦点、窄屏和响应式。执行仓库实际根命令和适用集成，记录 cwd、命令、退出码、失败与证据；先标 Review，复核后再标 Done，注明自审或独立审查并同步 Issue、registry.json、STATUS.md。只提交本 Issue 的本地改动，保持推送/部署状态。完成后报告验证、提交、未验证项及下一项的可复制提示词。
```
