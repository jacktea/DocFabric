# P3-T009 — 单独自审（非独立审查）

- Reviewer / model: Codex (GPT-6)，同一模型在候选提交后单独自审；没有第二执行者、外部模型或独立审查。
- Candidate: `77571b6`，共享分支 `codex/phase-3-publishing`，开工基线 `952a376557b49853c7f252f9a7812da26fb410a2`。
- Review scope: 所有新增手写Core/SQL/UI、HTTP与生成接口、正式Contract/fixture/事件变化、runner及全部实测台账；并用固定基线审计复核全历史保护。

## Findings and disposition

1. **修复：提交后刷新失败的异常和异步状态。** 候选中 `SitePublicationTab.onChanged` 的 `.get().then()` 缺少拒绝处理与页面代际检查；回滚已提交但随后GET失败可能产生未处理异常、将旧身份/页面结果送入新状态。修正为与现有激活刷新同样的seq/identity guard与明确“回滚已完成，但无法刷新”提示。历史面板也按generation忽略旧比较/写请求，连接变化清除busy/comparing；成功后的history reload与旧请求finally不能重置新请求状态。没有将刷新失败误报为事务撤销。父面板重试也并行重新读取Site当前head，避免错误消失后仍显示旧指针；浏览器核对重试后文字与服务端Publication一致。
2. **补充可复验反例。** Chrome真实回滚提交后丢失成功响应，精确key/body重放只保留一条历史；随后故意中断Site刷新，成功状态和刷新错误各自显示，最终pageerror集合仍为空。协议回归额外拒绝换目标build、隐藏policy差异、将缺失制品标为eligible。根lint/test/build均在最终修正后通过（041/042/043）；浏览器040通过（412正式交换），独立截图覆盖刷新失败及重试恢复。
3. **证据工具保护。** 浏览器wrapper改为备份实际开跑前的历史截图字节，finally恢复，避免未来重跑时覆盖后来合法修改；固定审计另判断本项的开工基线保护。不会修改Git历史或用reset恢复图片。

## Invariants reviewed

- 管理员/当前负责人准入与Project/Site归档在重放前检查；跨Site/Project404；锁顺序沿用Core admission。Token命名空间区分普通激活与回滚，绑定principal/Site/target/head generation。真实双请求单胜与A→B→A已通过。
- 当前与目标都必须是精确same-Site成功制品；size/digest、manifest、完整主题和固定资源校验沿用正式candidate verifier；缺失/损坏失败保持head。未重新运行来源漏斗，源Space归档与后续批准不会改历史。
- 24h principal/Site/key重放不重切指针；换体/换目标拒绝；晚审计故障撤销pointer/head/history/replay/events。原Publication/终态build/旧activation/队列意图不可变。SQL scope、history UPDATE/DELETE、额外policy确认和deferred pointer在fresh/upgrade均通过。
- 访问配置限定已交付Manifest V1 public，不引入伪restricted格式；Audience分类差异显式额外确认，原管理员风险确认冻结，未将标签当ACL。原因仅授权history记录可见，metadata-only事件无正文/原因。
- 不扩展到公开Reader/搜索/停站/Phase7/Phase9，无push/merge/deploy。T010仅准备handoff，其他101 Issue、9 Gate与旧契约/fixture/24SQL由固定审计保护。
- 原型承接及必要纠正、桌面/窄屏/确认截图与真实失败旅程见walkthrough；旧截图保留。截图不替代服务端权限/事务证据。

结论：**自审通过，非独立审查**；已修复全部发现，无遗留阻断项。最终浏览器wrapper040及根检查041～043均exit0，固定历史审计在Done状态再复验；最新结果见 [台账](P3-T009-commands.json)。已更新Done/self_review_passed，本文件随修正及关闭提交归档。

最终关闭审计：044/047在Done状态均通过；045混合命令因本行仍pending被审计拒绝，按证据要求拆开046 lint/047 audit而非放宽断言。最终无未通过或未完成的必需检查。
