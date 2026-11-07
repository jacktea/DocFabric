# P4-EXIT — 自审记录

- 审查类型: **自审（同一执行者；不是独立审查）**
- 审查者: ZCode (deepseek-v4.1-flash-eco)
- 审查时间: 2026-11-07（Asia/Shanghai）
- 基线: `codex/phase-4-search` @ `285fd790defe37ddb11d5f54782dffab3e2fe167`
- 范围: `docs/issues/GATES.md#p4-exit` 的三条退出标准、`P4-EXIT-audit.mjs` 四态、命令台账、P4-T001～P4-T008 交付未回归、registry/STATUS/phase-4 记录一致性

## 审查结论

通过（自审）。三条退出标准均判定 **Pass（2026-11-07）**，每一条都可定位到现场复跑日志而非旧记录；未发现需要重开设计或回滚交付的问题。以下为本项执行期与自审期发现，已登记：

1. **P4-T008 交付未 commit 的继承处理**：固定审计以 9 个 sha256 pin 冻结其工作树字节（Go 联合套件、`search-joint-core.mjs`、`core-integration.mjs`、P4-T008 证据/审计/台账/自审、phase-4 记录、handoff），本项未改写任何一个字节；`P4-T008-audit.mjs` 因 Gate 行推进 exit 1，按 handoff 预期登记。
2. **截图复跑刷新**：五个真实栈脚本按 handoff 复跑，重生成 4 张 P4-T005 截图与 2 张 P4-T008 截图（同一页面状态、不同像素字节）；审计 `modified` 白名单与台账显式登记，未放宽任何契约或生产代码断言。
3. **历史审计漂移**：`P4-T004`～`P4-T008-audit.mjs` 在当前工作树全部 exit 1，均为各自冻结 registry/脚本基线被后续合法交付推进所致；未修改历史脚本、未放宽断言，双录为 drift。
4. **零产品变更核对**：`git diff 285fd79` 与审计均确认 `backend/` 无生产代码 diff（唯一 backend 文件是 P4-T008 已交付的测试，pin 未变）、`api/` 与 `packages/` 无任何变更；OpenAPI 0.30.0 / 91 / 59、cases 289、protocol 694、迁移 28/73、事件 31/40、投影矩阵 17 与基线一致。
5. **Registry/GATES 冻结**：仅 P4-EXIT Gate 行 `Planned→Ready→In Progress→Review→Done` 与 P4-T008 Issue 行继承值漂移；其余 112 个 Issue 与 8 个 Gate 保持基线值；GATES 其他 Gate 章节前后缀逐字节未改。

## 差异与边界复核

- 三条标准均有真实运行证据：标准 1 依赖 `search-projection-contract.mjs`、admin/reader core 与 admin-query 的撤权/停用/索引不变断言、Go 联合套件五字段拒绝；标准 2 依赖 admin/reader query 的中文/高亮/facets/分页与 head 绑定、回滚、重建矩阵；标准 3 依赖 `search-joint-core.mjs` 12 PASS 与 `TestSearchJointIntegration` 66 条 LIVE_CONTRACT。
- 根六项、四 smoke、`core:integration`（2050/91/881/82/66）、`go test ./...` 与五个真实栈脚本全部 exit 0；无超时判过、无仅引用旧日志的通过项。
- 未验证项（独立复核、并发重复投递、重建运行中写入、站点重新激活、完整视觉回归、FAQ/API/受限站点/治理/Phase 9）已在证据 Limitations 列明，未写"通过"。

## 未覆盖/保留风险

- 本项为门禁判定，不新增产品实现；任何后续产品规则变化必须回到对应 Issue/ADR，不能以本 Gate 记录代替。
- 浏览器段只验证首个文档可检索、键盘 Enter 与 768px 既有形态，不构成完整视觉/无障碍验收。
- Go 联合套件在同一 `httptest` 进程直接调用 `worker.RouteCoreChange`，不启动 claim 循环；真实 Worker 行为由 `worker:smoke` 与 `scripts/search-joint-core.mjs` 覆盖。
- 本 Gate Done 只表示 Phase 4 Search 退出标准通过，不表示 Phase 5～8 能力或完整 V1 可发布。
- 交付仅本地，未 push/merge/deploy；未自动启动 Phase 5，仅准备 [P5-T001 handoff](../handoffs/P5-T001-next-session.md)。
