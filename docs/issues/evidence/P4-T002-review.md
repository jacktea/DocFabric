# P4-T002 自审记录（自审，非独立审查）

- Reviewer: Lead (glm-5.3 / deepseek-v4.1-flash)（同一执行者连续执行与复核；会话前半 glm-5.3、尾段 deepseek-v4.1-flash。**不声称独立审查**）
- Candidate: 工作区交付物（实现 + 证据 + 自审同一轮完成，未拆分"实现提交 → 自审提交"；Review→Done 的判定顺序在提交前逐项复核，未被跳过）
- Baseline: `f095d7b`；复核日期 2026-11-02

## 复核范围

1. `git status` / `git diff` 逐文件核对：新增 18 个受管文件（迁移、search 包 7 个 Go 文件、worker 消费者、重建命令、2 个新增 fixture、集成脚本、证据 4 件、交接 1 件）+ 修改 19 个文件（worker config/main、迁移清单、3 个 smoke/迁移测试、搜索契约包 4 件与校验器/单测、ADR-030、Issue/registry/STATUS/Phase 4 README）；OpenAPI、事件契约、KDoc/Publication Schema、26 份既有迁移、11 份历史 fixture 逐字节等于基线（固定审计强制）。
2. 验收标准五条（含 handoff 四条落点）逐条对照（[证据](P4-T002.md)）。
3. 断言质量审查：是否存在"跳过即通过"路径、弱化断言、只测实现不测边界；集成脚本每条 PASS 是否都有独立反例/对照。
4. 合同自洽性：manifest（分类/交付/索引身份/引擎键）vs 两份 Schema vs Node 校验器 vs Go 校验器 vs 用例 vs README/ADR 文字是否一致。
5. 历史保护：其他 103 个 Issue、9 个 Gate、26 份迁移、89 个 OpenAPI 操作、全部既有 fixture 是否零改动。
6. 台账完整性：每条记录 cwd、命令、退出码、日志路径是否真实对应实际文件；失败轮是否如实保留。

## 发现与处置（自审期实际发现，全部已修复并复验）

1. **F1 主键字符集冲突（严重性：高，真实运行驱动）**：Meilisearch 主键值不允许 `:`，冻结的 `documentKey` 无法直接作为主键值。处置为 additive 可选 `indexId` 双射编码（历史 fixture 字节不变），Node/Go 双端同规则，manifest 与 ADR-030 补记同步。若只是把 `documentKey` 分隔符悄悄换掉，会让历史用例与跨投影判别失效——未采用。
2. **F2 收件箱外键死锁（严重性：高，真实运行命中）**：初版 0027 的 `event_id REFERENCES outbox_events(id)` 与 claim 事务的 `FOR UPDATE` 行锁冲突，worker 自锁死。改为与 `publication_build_inbox` 相同的无外键形状，迁移注释写明原因；固定审计新增"不得带该外键"的防回归断言。
3. **F3 消费者组合的语义收紧（严重性：中）**：直接复用单一 `core.change.v1` handler 会让所有非构建事件在组合后仍按"未消费即失败"死信。改为路由：已分类 kind（permission/irrelevant/candidate 与允许列表外 operation）确认不重索引，词汇外 kind 诚实死信；`PublicationBuildHandler` 自身契约与其集成测试未改。
4. **F4 集成脚本 5 轮真实失败（严重性：低一中，全部如实保留）**：Meili 就绪竞态、412（editorial ETag 绑定 principal+role）、422（archive 请求体必须显式 `revision:null`）、200 vs 204（space archive）。逐项修正后第八轮全绿。
5. **F5 断言/清单同步遗漏（严重性：低）**：`db-migrate.test.mjs` 迁移清单、`db-smoke`/`db-constraints` 表数（71→72）与 db-smoke PASS 文案（硬编码 66→由清单长度推导）。首轮失败保留在日志。
6. **F6 检查脚本自纠**：本项审计脚本自查发现"幽灵文档断言写死 14 字符长度"的笔误（`getting-started` 为 15 字符），修正后规范派生一致。

## 断言强度抽查（确认未弱化）

- 字段集：集成运行对**每条**索引文档断言字段名集合**恰好等于** Schema properties，并同时用 Node 正式校验器判 `valid`、用读者 Schema 判 `invalid` 且为单条判别器诊断。
- 权限不重索引：不是"没报错"就通过——同时断言 6 个授权事件 `processed_at` 非空、收件箱对三类 kind **0 行**、目标文档 JSON **逐字节相等**。
- 四态与指针：状态断言与精确 `reviewRevision`/`approvedRevision` 数值一起断言；批准后再存草稿证明 `bodyText` 来自 WorkingCopy 而指针不变。
- 失败路径：引擎指向死端口时等待 `attempts>=2 && processed_at IS NULL` 且 `last_error` 匹配 `admin search projection`，并断言索引为空；随后重建恢复与空项目 `written=0 deleted=0`；注入陈旧键后断言重建删除。
- 增量 vs 重建：项目索引键集合与真源键集合**完全相等**、文档逐字节一致。
- 双端：Go 测试读取共享 `cases.json`（含 2 条新用例）逐条比对 verdict+完整 issue 列表；分类表与 manifest 31 kind 逐项相等；索引身份/引擎键派生在两侧钉住。
- 数据库层：0027 的索引、主键与"无 outbox 外键"由固定审计直接断言迁移文本。

## 未发现问题的抽查项（记录口径）

- `manifest.json` 未被削弱：事件分类仍全量覆盖 31 kind；管理 trigger 集仍为 9 kind 且不含任何 publication/site 类；权限三 kind 仍为 `permission`；`permissionReindex:false`、`resolvedAt:"query-time"`、`staleIndexNeverAuthorizes:true` 未变。
- 无 OpenAPI 操作/页面/读者侧改动；`queryEntry.httpContract` 仍为 `not-delivered-in-p4-t001`。
- 浏览器禁连扫描实测 `violations:0`（新增脚本在 `scripts/`，不在扫描根内，且未引入前端代码）。
- 索引文档无 ACL：字段集断言 + Go 写入前校验双保险；`workingCopyVersion` 用库内 nonce 而非 principal 绑定 ETag（避免把用户级 token 烘进共享内容）。
- `core:integration`/四 smoke 的证明力在证据中限定为"既有业务未回归"，未当作搜索查询验收。
- 偏差 2（`deploy/README.md` 未列搜索环境变量）已如实登记为已知缺口，未静默。

## 复验（最终轮）

- 根六项、四 smoke、`pnpm core:integration`、`node scripts/admin-search-core.mjs` 全部 exit 0（见台账最终轮）。
- `node docs/issues/evidence/P4-T002-audit.mjs` exit 0。

## 结论

自审通过：本轮实际发现并修复 6 项（含 2 项高严重性的引擎主键冲突与外键死锁，均由真实运行而非静态推演暴露），范围、证据、依赖与历史保护复核无其他问题。

**本记录为同一执行者的自审，不是独立审查。** P4-T001 自审建议的"由另一执行模型独立复核 ADR-030 与契约包字段取舍（读者文档不含 spaceId、权限事件不触发重索引）"仍未发生；本项新增的"引擎键派生"设计同样建议后续由独立执行者复核。
