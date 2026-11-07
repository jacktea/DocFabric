# P4-EXIT — Phase 4 Search 联合退出判定

- cwd: `/Users/xiaogang/github/jacktea/DocFabric`
- Date: 2026-11-07（Asia/Shanghai）；Owner: ZCode (deepseek-v4.1-flash-eco)
- Baseline: `codex/phase-4-search` @ `285fd790defe37ddb11d5f54782dffab3e2fe167`（P4-T007 本地提交后；P4-T004～P4-T008 交付为本地工作树/本地提交，本项未 reset/覆盖/清理）
- Status: Done / self_review_passed（自审，非独立审查）；命令与退出码见 [台账](P4-EXIT-commands.json)，日志 `docs/issues/evidence/logs/P4-EXIT/`
- 判定性质：**只判定门禁，零产品实现**。`backend/` 无生产代码 diff，`api/` 与 `packages/` 逐字节冻结；OpenAPI **0.30.0 / 91 操作 / 59 路径**、`api/fixtures` cases **289**、protocol **694**、迁移 **28 份 / 73 表**、事件 **31 来源 / 40 写操作**、读者投影矩阵 **17 条**全部与基线一致。

## 依赖与准入

- P4-T001～P4-T008 全部 `Done / self_review_passed`（registry + 各自证据复核），P3-EXIT 保持 Done；本项依赖 8 个 Issue 无 Planned/Review 残留。
- 固定审计 `P4-EXIT-audit.mjs` 以现场 HEAD 为基线：Ready 态 exit 0（19 changed / 2029 protected / 9 条 P4-T008 工作树 sha256 pin / 28 迁移），In Progress 态复跑 exit 0，命令轮次后复跑 exit 0，Review/Done 态复跑 exit 0。
- P4-T008 交付为未提交工作树，按 sha256 pin 继承保护（Go 联合套件、`scripts/search-joint-core.mjs`、`scripts/core-integration.mjs`、P4-T008 evidence/audit/ledger/review、phase-4 记录、P4-EXIT handoff）；本项未改写其任何一个字节。
- 历史 `P4-T004/T005/T006/T007-audit.mjs` 在本基线本已 exit 1；`P4-T008-audit.mjs` 按 handoff 预期在本项认领后漂移（Gate 行 Planned→In Progress）。五份历史审计 exit 1 全部登记、不回改、不放宽。

## 标准 1 — 隔离与零泄露：Pass（2026-11-07）

要求：管理全状态按权搜索与读者 Active Publication 搜索物理隔离，拒绝路径无标题/计数泄露；由真实运行证据支持两索引/两 Schema/两查询入口、跨投影互拒、权限只在查询期解析、陈旧索引永不授权、拒绝 body 恰五字段。

1. **两索引/两 Schema/两入口**：`node scripts/search-projection-contract.mjs` exit 0 输出 `docfabric_admin_v1`/`docfabric_reader_v1`、31 kinds/40 operations、管理 9 表/读者 5 表、浏览器扫描 0 违规；`manifest.json` 断言 `sharedIndex=false`、`sharedDocumentSchema=false`、`sharedQueryEntry=false`、`crossIndexWrites=forbidden`、`browserAccess.direct=false`，两侧 `queryEntry.httpContract` 分别为 `searchProject`/`searchSite`。跨投影用例（`admin-draft`/`reader-published` 反向投递）在 17 条 fixture 中判定 invalid。
2. **跨投影互拒的真实运行**：`admin-search-core.mjs` 12 PASS 含 "cross-projection rejection"（管理消费者拒绝读者文档形状）；`reader-search-core.mjs` 17 PASS 含 "reader rebuild left the admin projection index untouched"；联合脚本 `search-joint-core.mjs` 12 PASS 同时驱动 `searchProject`/`searchSite`，管理端可见 WorkingCopy needle 而读者端只见已激活修订。
3. **权限只在查询期解析、陈旧索引永不授权**：`admin-search-query-core.mjs` 14 PASS——Worker 冻结、索引仍含全部文档时，删除真实 Space 直接授权后查询立即裁剪（200 空作用域、facets 全 0），`?spaceId=` 同形 404，索引逐字节不变，重授权在 Worker 仍未运行时立即恢复，permission 事件零投影、搜索收件箱 0 行；`reader-search-core.mjs` 17 PASS——停用后匿名查询立即同形 404，而陈旧 reader family 仍物理存在索引中；`search-joint-core.mjs` 在 Worker 冻结时撤权/停用同样即时拒绝且索引 JSON 不变。`manifest.json` 断言 `resolvedAt=query-time`、`staleIndexNeverAuthorizes=true`、`audienceAuthorizes=false`、`permissionReindex=false`。
4. **拒绝路径零泄露**：Go 联合套件对 401/跨组织 404/未激活/停用公开读取与检索逐项断言 problem body 恰 `code,status,title,traceId,type` 五字段，无 title/snippet/highlight/facets/count；Node `assertDenialShape` 在 admin/reader 查询脚本按同一口径断言；`reader-search-query-core.mjs` "denial bodies carried no content fields"，admin 查询 "Member search accurately trims forbidden space and forbidden document; total & facets zero-leakage verified"。
5. **候选永不检索**：`reader-search-core.mjs` "candidates never searchable" + 重建 "never admitted the unactivated candidate"；联合脚本 "unactivated candidates were never searchable"。

## 标准 2 — 真实索引语义：Pass（2026-11-07）

要求：真实索引在编辑/授权变化/激活/回滚/重建后符合查询范围，中文与适用过滤/分页正确；复跑管理与读者查询脚本（含 zh-CN、facets/分页/高亮）及重建矩阵。

1. **编辑/授权变化**：管理端 `admin-search-query-core.mjs` 中文全文命中并带 `<mark>` 高亮、四编校态同现、过滤与 facets 精确、`offset/limit` 分页、成员查询裁剪禁止 Space/Document 且 total & facets 零泄露、撤权/重授权即时生效且索引不变；读者端 `reader-search-query-core.mjs` 英文与中文文档均以精确 Revision 批准，命中 manifest 标题/正文并高亮，locale filter/facets 与索引真值一致，WorkingCopy 激活后编辑永不改变结果。
2. **激活/回滚与查询期 head 绑定**：读者查询脚本断言 "query stayed bound to the database head while the index lagged"（停 Worker、激活新 head、旧 family 仍残留时查询 0 条，绝不返回旧内容）与 "rollback moved the query context back to cycle1"；联合脚本 "second approval and activation switched both surfaces without mixing revisions"、"rollback restored the historical publication on both surfaces"。
3. **重建矩阵（M1–M14 无回归）**：`admin-search-core.mjs` 重建幂等（第二次 `deleted=0`、索引字节不变、键集=真源）、引擎停机重建 exit 1 且不删除、重复投递零写入、崩溃窗口重放无重复键；`reader-search-core.mjs` 读者重建幂等、注入陈旧 family 键 `deleted=1` → 第二次 `deleted=0`、候选/WorkingCopy 零进入、引擎故障保留 serving family、跨投影不触碰 admin 索引；`worker:smoke` 复核真实数据库 claim/retry+backoff/dead-letter 与并发 exactly-once claim。
4. **中文与适用过滤/分页**：两侧查询脚本均含中文语料（"Chinese full-text query hit with <mark> highlights verified" / "English and … Chinese documents approved with exact revisions"）；facets（kind/locale）、分页、高亮、空查询零泄露均现场复跑；联合脚本最终浏览器 `/search?q=…` 命中首个文档标题。

## 标准 3 — 首个文档闭环：Pass（2026-11-07）

要求：创建 → 编辑保存 → 提审批准 → 构建预览 → 激活 → 读者检索联合通过；仅认定首个文档业务闭环，不把 FAQ/API/私有站点/治理冒充完整 V1。

1. **真实栈联合脚本** `node scripts/search-joint-core.mjs` exit 0，12 条固定 `PASS:`：创建/保存/提审批准/冻结 Revision→Site 来源导航→不可变快照与认证预览→真实 Worker 构建→显式 Activation（构建与激活分离）→管理 `searchProject` 与匿名 `searchSite` 双面检索→第二修订二次激活→制品回滚→引擎停机 503 与重建不删除→重建幂等与陈旧键清理→读者 `/search` 页面（键盘 Enter、768px）→撤权/停用同形 404、family 删除、拒绝路径零指标。真实 PostgreSQL + RustFS + Meilisearch（compose 固定 digest）+ Core server + 真实 Worker 二进制 + Astro remote export + Chrome。
2. **Go 联合套件** `TestSearchJointIntegration` 在 `pnpm core:integration` 的真实 PostgreSQL/RustFS/Meilisearch 上以真实 HTTP 走完同一闭环（66 条 LIVE_CONTRACT），断言 WorkingCopy 双面隔离（同一 needle 管理端 1/读者端 0）、未激活候选零检索、hit 字段封闭、拒绝五字段、`ReconcileProject`/`ReconcileSite` 陈旧键删除且第二次 `deleted=0`。
3. **根集成与全量回归**：`pnpm core:integration` exit 0（**2050** 真实 HTTP 响应 / 91 操作全覆盖 / **881** 事件配对 / 82 manifest Ajv / 66 search-joint），`pnpm toolchain:check`、`lint`、`test`、`build`、`validate-contracts`、`codegen:check` 与四 smoke、`cd backend && go test ./...` 全部 exit 0；五个真实栈脚本（joint 12 PASS、admin-core 12 PASS、reader-core 17 PASS、admin-query 14 PASS、reader-query 16 PASS）全部 exit 0。
4. **闭环边界**：只认定**首个文档**业务闭环。FAQ（Phase 5）、API/Developer Portal（Phase 6）、受限站点运行时鉴权（Phase 7）、治理/Analytics 聚合（Phase 8）与 Phase 9 均未交付，不在本 Gate 声称通过。

## 命令与证据

| 类别 | 命令（cwd 仓库根；`go test` 在 `backend/`） | 退出码 | 关键结果 | 日志 |
| --- | --- | --- | --- | --- |
| 准入门 | `node docs/issues/evidence/P4-EXIT-audit.mjs`（Ready / In Progress / 命令后 / Review / Done） | 0 / 0 / 0 / 0 / 0 | 19 changed / 2029 protected / 9 pins / 28 迁移；仅 Gate 行与自身面漂移 | `logs/P4-EXIT/audit-*.log` |
| 根六项 | `pnpm toolchain:check`、`lint`、`test`、`build`、`validate-contracts`、`codegen:check` | 全部 0 | 0.30.0 / 91 / 59、cases 289、protocol 694 | 同名日志 |
| 投影契约 | `node scripts/search-projection-contract.mjs` | 0 | 两索引、31/40、矩阵 17、浏览器 0 违规 | `node-scripts-search-projection-contract.mjs.log` |
| 四 smoke | `pnpm db:smoke`、`db:constraints`、`server:smoke`、`worker:smoke` | 全部 0 | 28 迁移 / 73 表；fresh+upgrade；启动/鉴权；claim/retry/dead-letter/并发 | 同名日志 |
| 根集成 | `pnpm core:integration` | 0 | 2050 响应 / 91 操作 / 881 事件 / 82 manifest / 66 joint | `pnpm-core-integration.log` |
| Go | `cd backend && go test ./...` | 0 | 全部包通过（缓存命中） | `go-test-all.log` |
| 真实栈 | `node scripts/search-joint-core.mjs` | 0 | 12 PASS 首个文档闭环 | `search-joint-core.log` |
| 真实栈 | `node scripts/admin-search-core.mjs` | 0 | 12 PASS 管理投影/重建矩阵 | `admin-search-core.log` |
| 真实栈 | `node scripts/reader-search-core.mjs` | 0 | 17 PASS 读者投影/重建矩阵 | `reader-search-core.log` |
| 真实栈 | `node scripts/admin-search-query-core.mjs` | 0 | 14 PASS 中文/facets/分页/撤权/503/指标 | `admin-search-query-core.log` |
| 真实栈 | `node scripts/reader-search-query-core.mjs` | 0 | 16 PASS 中文/facets/head 绑定/回滚/浏览器 | `reader-search-query-core.log` |
| 历史审计 | `P4-T004`～`P4-T008-audit.mjs` | 1×5 | 冻结基线漂移，如实双录未放宽 | `historical-P4-*-audit.log` |

完整账目（命令、cwd、退出码、结果、日志）见 [P4-EXIT-commands.json](P4-EXIT-commands.json)。

## 偏差与必要关联修改

1. **P4-T008 工作树 pin**：P4-T008 交付未 commit，`P4-EXIT-audit.mjs` 以 9 个 sha256 pin 冻结其字节；本项未改写。固定审计 `P4-T008-audit.mjs` 因 Gate 行推进 exit 1，按 handoff 预期登记。
2. **截图复跑刷新**：按 handoff 复跑五个真实栈脚本会重生 4 张 P4-T005 截图与 2 张 P4-T008 截图（同状态不同像素字节）；审计 `modified` 白名单显式放行并在台账登记，不放宽契约/生产代码。
3. **registry**：仅 P4-EXIT Gate 行 `Planned→Ready→In Progress→Review→Done` 漂移；P4-T008 Issue 行为继承交付（Done/execution/owner/self_review_passed），其余 112 个 Issue 与 8 个 Gate 保持基线值。
4. **GATES/STATUS/phase-4 README**：写入本 Gate 判定与执行记录；P5-EXIT 及后续 Gate 章节逐字节冻结。
5. **未新增**：无 OpenAPI/迁移/事件/投影 Schema/ADR 变更；无产品代码、无测试重写、无 Phase 5+ 任务。

## Limitations（如实登记）

- **独立复核未发生**：同一执行者完成自审（[P4-EXIT-review.md](P4-EXIT-review.md)，注明「自审」，非独立审查），不声称独立审查。
- **未验证项**：FAQ/API/受限站点/治理/Phase 9 与完整 V1 不在本 Gate；并发重复投递、重建运行中写入、站点重新激活、独立视觉回归仍未验证；浏览器段只覆盖首个文档可检索、键盘 Enter 与 768px 既有形态。
- **历史审计漂移**：`P4-T004`～`P4-T008-audit.mjs` 在当前工作树 exit 1 是各自冻结基线的预期漂移，不是产品失败；本项未改写历史脚本、未放宽断言。
- **Go 联合套件不启动 Worker claim 循环**：在同一 `httptest` 进程直接调用 `worker.RouteCoreChange`，claim/退避由 `worker:smoke` 与真实 Worker 二进制脚本覆盖；真实栈脚本使用真实 Worker 进程。
- **指标范围**：只回归 P4-T006 明细与 90 天删除；日聚合/PV-UV/有帮助率/热门搜索仍属 Phase 8。
- **未 push/merge/deploy**：交付仅本地工作树；未自动启动 Phase 5（仅准备 P5-T001 handoff）。

## Gate review

**Done / self_review_passed（自审，非独立审查）**：标准 1/2/3 均 Pass，证据可定位到现场复跑日志与命令台账。Phase 4（8 Issue + P4-EXIT）全部 Done；不 push/merge/deploy，不自动启动 Phase 5。
