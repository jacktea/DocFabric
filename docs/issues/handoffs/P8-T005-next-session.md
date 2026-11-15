# P8-T005 新会话提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 本地只处理 P8-T005「Analytics 展示与统计一致性」。当前登记为 Planned / outline；收到单独执行授权后先核对注册表、P8-T004/P8-T003 的 Done 证据、P4-EXIT 与实际 HEAD，再把规格细化为 execution、登记 Ready 并认领开工。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md 的 Phase 8、docs/issues/README.md、registry.json、phase-8/README.md、P8-T005.md，以及 P8-T004 的 Issue/证据/ADR-047、P4-T006/ADR-031、P8-T003 的治理证据。核对当前基线：OpenAPI 0.56.0 / 170 操作 / cases 524 / protocol 1202 / 44 迁移 / 120 表 / 41 事件来源 / 60 写操作；读者 PV/UV、有帮助投票、90 天明细与长期日聚合、Worker 保留期调度已交付。不要重做事件写入、去重、聚合或清理。

范围限管理端 Analytics 的读取契约与访问分析页面：按真实聚合展示 PV、UV、站内检索次数、零结果率、有帮助率、趋势、热门访问内容与未命中检索；过滤/时间范围/站点范围明确，图表量纲与去重定义自洽。读取必须遵循 ADR-047 的单一来源：已完成 UTC 日读 `analytics_daily_*`，当日读原始明细；零分母是 null/不计算，不是 0%；管理/读者检索面默认不合并；不得另建样例、静态图表或第二套计数。热门搜索若开放，必须单独定义查询文本公开阈值、权限裁剪与隐私处理；不得增加未定义搜索别名或自动转派。

关键待决点先核实再实现：P8-T004 的日聚合是 UTC 日历日，而访问分析原型显示 Asia/Shanghai 时区；不得静默把 UTC 日标签成其他时区。要么固定 UTC 口径并明确展示，要么在 90 天原始明细内显式重分桶，并记录契约/ADR 偏差。TOP 内容标题应由当前 Publication manifest 的 route 映射；未知 route 不得伪造标题。未命中检索来自 `search_query_metrics.query_text`（存储副本 ≤200 字符），只对具备项目分析权限的认证用户开放，不暴露给匿名读者；读者热门搜索区保持不渲染，除非另行定义并验证公开阈值。

权限与边界：管理端 Analytics 读取按项目与站点授权裁剪；无权限/跨项目同形 404/403；不得泄露隐藏 Space/Document 的标题、route 或计数；Analytics 只读，不改编校状态、Revision、Site Draft、Active Publication、搜索响应或治理标记；不写 Core 事件，不实现 Phase 9 AI/实时协同。

在隔离真实 Core/PostgreSQL（必要时真实 Meili 生成检索明细）环境验证聚合/展示计数自洽、零结果率与有帮助率分母、时间范围边界、站点过滤、权限/匿名路径、空/加载/错误/无数据状态与不变性。UI 核对批准的分析页样式、键盘焦点、窄屏和响应式；图表必须来自真实 API 数据，不以 fixture/截图替代业务验收。执行仓库实际根命令和适用集成，记录 cwd、命令、退出码、失败与证据；先标 Review，复核后再标 Done，注明自审或独立审查并同步 Issue、registry.json、STATUS.md、ADR（若新增读取口径）。只提交本 Issue 的本地改动，保持推送/部署状态。完成后报告验证、提交、未验证项及下一项（P8-T006）的可复制提示词。
```
