# P4-T008 — 自审记录

- 审查类型: **自审（同一执行者；不是独立审查）**
- 审查者: ZCode (deepseek-v4.1-flash-eco)
- 审查时间: 2026-11-07（Asia/Shanghai）
- 基线: `codex/phase-4-search` @ `285fd790defe37ddb11d5f54782dffab3e2fe167`
- 范围: `docs/issues/phase-4/P4-T008.md` 的交付面、`P4-T008-audit.mjs` 四态、证据/台账/STATUS/registry 一致性

## 审查结论

通过（自审）。本项实现与证据满足 P4-T008 的 AC1–AC6；未发现需要重开设计或回滚交付的问题。下列发现均为**本项实现期真实失败或自审期修正**，已在证据中登记：

1. **problem 信封口径错误**：首轮 Go 套件按 `type,title,status,detail,code` 断言拒绝 body，真实返回是 `code,status,title,traceId,type`（无 `detail`）；修正为精确集合断言后通过。拒绝路径仍无标题/片段/高亮/facets/计数。
2. **401 响应头缺失导致契约校验失败**：`searchProject` 的 401 需要 `WWW-Authenticate`，LIVE_CONTRACT 捕获未带该响应头；补齐后 OpenAPI 响应校验通过。
3. **Meilisearch `last` 策略造成跨修订假阳性**：`closed-loop-needle-v2` 在 v1 family 命中（末位 token 可省略）；改用不共享 token 的 `quartz lantern`/`saffron beacon`/`ember drift` 后，第二修订激活前/后、回滚与 WorkingCopy 隔离断言才精确。
4. **真实栈脚本的停用顺序修正（运行前自审发现）**：原草稿在停用前断言 404；已改为先停用、`workerIdle` 后再断言 404/family 删除/拒绝零指标。
5. **浏览器键盘断言修正（运行前自审发现）**：原草稿在回滚 head 下等待 search-hit；已改为等待空态并断言 0 条，再验证 768px 结果页。
6. **截图漂移登记**：回归 `reader-search-query-core.mjs` 必然重写 4 张 P4-T005 截图；审计 `modified` 白名单显式放行并在证据登记，不放宽任何契约/生产代码文件。

## 差异与边界复核

- `git diff --stat` 与 `P4-T008-audit.mjs` 均确认：`api/`、`packages/`、`backend/internal/{core,search,worker}`、`backend/cmd` 无生产改动；唯一 `backend/` 变更是新增测试文件。
- OpenAPI 0.30.0 / 91 / 59、cases 289、protocol 694、迁移 28/73、事件 31/40、投影矩阵 17 与基线一致。
- 审计四态: Ready / In Progress / Review / Done 均 exit 0；历史审计 P4-T004–T007 exit 1 为各自冻结基线漂移，台账如实记录，未修改其脚本或放宽断言。
- 证据中的每个 `PASS:` 行均可在对应日志定位；未验证项（FAQ/API/受限站点/治理/Phase 9、并发重复投递、重建并发、独立审查）已列为 Limitations。

## 未覆盖/保留风险

- Go 套件为在同一 httptest 进程驱动闭环，直接调用 `worker.RouteCoreChange` 并提交 `processed_at`，不启动 claim 循环；真实 Worker 进程由 `search-joint-core.mjs` 与 `worker:smoke` 覆盖。
- 浏览器段只验证首个文档可检索、键盘 Enter 与 768px 既有形态，不做完整视觉回归。
- 指标聚合/PV-UV/有帮助率/热门搜索仍属 Phase 8。
- 本项 Done 不自动等于 P4-EXIT 通过；Gate 由调度方按 [P4-EXIT handoff](../handoffs/P4-EXIT-next-session.md) 另行判定。
- 交付仅本地，未 push/merge/deploy。
