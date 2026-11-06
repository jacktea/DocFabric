# P4-T006 自审记录（自审，非独立审查）

- 审查对象：本工作区全部 P4-T006 变更（实现后、标记 Review 前的完整差异）。
- 审查者：同一执行者 ZCode (deepseek-v4.1-flash-eco)。**这是自审，不是独立审查**；没有第二执行者参与。
- 基线：`codex/phase-4-search` @ `6597103`；P4-T004/P4-T005 未提交交付物以 sha256 pin 继承保护，未 reset/覆盖/清理。

## 1. 范围与差异

- `P4-T006-audit.mjs` 的 owned 集合覆盖全部 P4-T006 新增/修改文件；继承的 P4-T004/P4-T005 文件除两个真实栈脚本（有意追加指标断言）、`core-integration.mjs` 白名单与截图刷新外全部 pin 一致。
- 未修改：既有 27 份迁移逐字节、OpenAPI 0.30.0/91/59、`api/fixtures` cases 289/protocol 694、事件 31/40、读者投影 Schema/manifest 与 17 条矩阵。
- 新增 surface：ADR-031、migration 0028、`search/metrics.go`、`core/search_metrics.go`、purge 命令、两个单测文件、一个 core:integration 套件、两份 evidence/handoff、P4-T006 审计。
- 必要关联修改逐条见证据文「偏差与必要关联修改」。

## 2. 产品语义逐条对照

1. **规则 10 比率**：ADR-031 明确零结果率 = 零结果次数/总检索次数；0/0 → 不计算（不是 0%）；单测与真实栈均断言。
2. **管理/读者边界**：埋点只读响应已固定的 total，不参与授权、不改 filter、不改 head 绑定；两套行按 surface/scope 物理分开。
3. **拒绝零泄露**：400/422/401/404/503 与空 q 一律零写入；读者 404/503 与指标行均无内容字段；指标表不是 API。
4. **保留期**：90 天删除真实执行，91/100 天行删除、89 天/1 小时行保留；日聚合明确留 Phase 8，不冒充。
5. **降级**：重命名明细表后一次成功搜索仍 200 且无部分行；告警不含检索词；不产生 5xx。
6. **浏览器隔离**：本项未新增前端/引擎访问；投影校验器浏览器扫描 0 违规。

## 3. 对抗式检查（实现期发现并修复）

1. **管理端 `limit=0` 实际 422**：集成测试初版断言 400 失败，按真实生成绑定行为改为 422；仍属拒绝、零写入。
2. **管理端 `q` 无长度上限**：DB CHECK 1..200 会让超长管理检索埋点失败；改为只截断存储副本并在 ADR 明示，查询/响应不变。
3. **`db-constraints` 约束用例的 INSERT 命令标签**：`INSERT 0 2` 混入 stdout 使相等断言失败；拆成独立 INSERT + SELECT。
4. **`db-migrate.test.mjs` 迁移期望 27**：additive 0028 后按真实计划更新 28（不是放宽）。
5. **`admin-search-query-core.mjs` tsc 隐式 any**：`metricCount` 补 `@param {string}` JSDoc。
6. **审计脚本与实现的字面匹配**：migration CHECK 有空格、Go 用 `MetricSurfaceAdmin/Reader` 常量；审计断言按真实代码修正（不是放宽语义）。
7. **截图 pin 漂移**：固定工具链复跑真实栈后脚本重写 P4-T005 截图（5/6 字节变化）；按当前工作树更新 pin 并在证据登记。
8. **继承 registry 偏差**：P4-T004 仍为 Planned；按 handoff 不改别人的行，写入 P4-T007 handoff 作为调度方前置事项。

## 4. 证据与独立可复验性

- 台账 `P4-T006-commands.json` 记录实际 cwd/命令/退出码/日志；日志位于 `logs/P4-T006/`。
- 固定工具链 Go 1.25.5（默认 PATH 的 1.26.x 会先触发 `toolchain:check` 失败；台账命令已在固定 PATH 下运行）。
- 真实栈日志包含固定 `PASS:` 行，审计逐行断言；历史 `P4-T004-audit.mjs` / `P4-T005-audit.mjs` exit 1 如实双录、未放宽。
- 未验证/未交付项：聚合、PV/UV、有帮助率、看板、热门搜索、清理调度、指标读取 API、受限站点运行时鉴权（Phase 7）、独立复核。

## 5. 结论

- 本轮范围内实现、测试、真实栈与文档一致；无已知未处理的阻断缺陷。
- 状态可从 Review 进入 Done；P4-EXIT 不因本项自动放行，P4-T007 未启动。
- 再次声明：本记录为**自审**，不构成独立审查。
