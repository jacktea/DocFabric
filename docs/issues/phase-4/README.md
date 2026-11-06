# Phase 4 — Search

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段 8 个 Issue，归为 2 个 Epic。进入阶段前逐个细化，不按此目录自动批量执行。状态始终以注册表为准。

## 执行记录

2026-10-31：P4-T001 管理/读者搜索隔离契约 **Done / self_review_passed（自审，非独立审查）**，共享分支 `codex/phase-4-search`（自 `ff59180` 开工），Owner Lead (deepseek-v4.1-flash)。合同先行交付：新 ADR-030 与 `packages/search-projection-schema/`（`manifest.json` 隔离元数据 + `admin-document.schema.json` + `reader-document.schema.json` + 13 条共享用例），校验器 `scripts/search-projection-contract.mjs` 接入根 `validate-contracts`/`test`/lint/format。三类隔离不变量成为可执行断言：跨投影文档互拒（`projection` 精确判别）、Core 31 个事件 kind 全量分类且两侧触发集互斥（读者仅激活/回滚/停用，候选快照/构建/预览永不进入检索）、重建表清单与冻结迁移比对且两侧 `neverReads` 交叉互斥。权限只在查询期解析（授权事件归 `permission` 而非 `trigger`，陈旧索引永不授权），浏览器禁直连由扫描 `apps/`、`packages/` 保证。OpenAPI **0.24.0 / 89 操作 / 57 路径**、迁移 **26 份 / 71 表**、事件 **31 来源 / 40 写操作** 全部不变；本项不交付索引写入、查询 API/页面、指标或重建矩阵，这些仍属 P4-T002～T008。证据 [P4-T001](../evidence/P4-T001.md)、[台账](../evidence/P4-T001-commands.json)、[自审](../evidence/P4-T001-review.md)；下一候选仅准备 [P4-T002 提示词](../handoffs/P4-T002-next-session.md)，未启动。Phase 4 **1/8 Done**。提交仅本地，未 push/merge/deploy，P4-EXIT 未放行。

2026-11-02：P4-T002 管理端内容投影与权限 **Done / self_review_passed（自审，非独立审查）**，共享分支 `codex/phase-4-search`（自 `f095d7b` 开工），Owner Lead (glm-5.3 / deepseek-v4.1-flash)。管理索引 `docfabric_admin_v1` 由真实 Worker 消费者 `admin-search-projection-v1` 事件驱动写入：9 个管理 trigger kind 按 manifest 允许的 operation 重投影，四编校态与精确审批指针取自 WorkingCopy 真源，`permission`/`irrelevant` 类事件确认但不重索引（权限只在查询期解析）。新增迁移 **0027**（`search_projection_inbox`，幂等收件箱，与 `publication_build_inbox` 同型无 outbox 外键）与 `cmd/admin-search-rebuild`（按 `projectId` 全量重算并删除无真源的陈旧键）。真实运行发现 Meilisearch 主键值不允许冒号，按 handoff 授权的 additive 路径新增**可选** `indexId` 引擎键（`documentKey` 逻辑身份字节不变，历史 fixture 逐字节保留，`cases.json` 15 条），Go/Node 双端共用同一派生校验。OpenAPI **0.24.0 / 89 操作 / 57 路径**、事件 **31/40**、既有 26 份迁移全部不变；查询 API/页面（P4-T003）、读者侧（P4-T004/T005）仍未交付。证据 [P4-T002](../evidence/P4-T002.md)、[台账](../evidence/P4-T002-commands.json)、[自审](../evidence/P4-T002-review.md)、固定审计 `P4-T002-audit.mjs` exit 0；真实集成 `scripts/admin-search-core.mjs` exit 0（PostgreSQL + RustFS + Meilisearch v1.55.0 + Core + Worker）。Phase 4 **2/8 Done**。提交仅本地，未 push/merge/deploy，P4-EXIT 未放行。

2026-11-06：P4-T004 读者 Publication 索引与切换 **Done / self_review_passed（自审，非独立审查）**，共享分支 `codex/phase-4-search`（自 `6597103` 开工，P2-T033/P2-T034 已合入），Owner ZCode (deepseek-v4.1-flash)。读者索引 `docfabric_reader_v1` 由真实 Worker 消费者 `reader-search-projection-v1` 事件驱动：仅 `publication_activation`/`publication_rollback`/`site_deactivation` 三类记录触发，`target.id` 反查记录定位 Site 后重读数据库当前 head；候选快照/构建/自动激活意向/预览/风险确认确认且零写入。入口 gate 按实际枚举 `serving_state='serving'` + `current_publication_id` + head 属于该 Publication 的成功构建；切换先整 family 原子写再删其他 family，失败保留旧 family，停用/无 head 删除整站 family。读者契约加法式新增可选 `indexId`（`rdr-<len>-...`，`documentKey` 字节不变，历史用例保留），`cases.json` 15→**17**（9 admin / 8 reader），Reader 文档字段全部取自 `publications.manifest`，无 Space/编校态/WorkingCopy/权限字段；复用 `search_projection_inbox`，无新迁移。新增 `cmd/reader-search-rebuild --site`。真实运行发现 Meilisearch `DELETE /documents` 忽略 filter 并清空索引，读者与管理端防御路径统一改 `POST /documents/delete`（管理端隐藏缺陷同时修复）。OpenAPI **0.29.0 / 90 操作 / 58 路径**、迁移 **27 份 / 71 表**、事件 **31/40** 不变；真实栈 `scripts/reader-search-core.mjs` 与管理端回归 `admin-search-core.mjs` 均 exit 0。证据 [P4-T004](../evidence/P4-T004.md)、[台账](../evidence/P4-T004-commands.json)、[自审](../evidence/P4-T004-review.md)、固定审计 `P4-T004-audit.mjs` exit 0。Phase 4 **4/8**（含 P4-T003）；查询 API/页面（P4-T005）仍未交付。交付物按用户限制未 commit，未 push/merge/deploy，P4-EXIT 未放行。

## P4-E01

Isolated Search Projections

- [P4-T001 — 管理/读者搜索隔离契约](P4-T001.md)
- [P4-T002 — 管理端内容投影与权限](P4-T002.md)
- [P4-T003 — 管理端搜索 API 与页面](P4-T003.md)
- [P4-T004 — 读者 Publication 索引与切换](P4-T004.md)

## P4-E02

Queries, Metrics & Acceptance

2026-11-06：P4-T005 读者搜索 API 与界面 **Done / self_review_passed（自审，非独立审查）**，Owner ZCode (GLM-5.3-Flash)，基线 `6597103`（P4-T004 交付物按用户限制未 commit，本项以 sha256 pin 继承保护）。additive 新增匿名操作 `searchSite`（`GET /public/sites/{siteId}/search`，OpenAPI **0.30.0 / 91 操作 / 59 路径**，无新迁移/事件，投影 fixture 矩阵保持 17 条）；查询 handler 复用 `search.LoadServingPublication`（`serving_state='serving'` 四要素 gate）+ manifest `access.mode='public'` 判定，Meili filter 固定 DB 当前 head 的 `siteId+publicationId`（绝不信任索引字段），gate 半成立 503、静默/停用/受限与公开读取同形 404、拒绝路径仅 problem 五字段零泄露、引擎故障诚实 503；`searchSite` 为首个浏览器跨源调用 Core 的操作，server 对匿名 `/public/sites/*` GET/OPTIONS 追加通配 ACAO（认证操作永不携带，集成套件双向断言）。读者页 `/search` 落地选定原型 `814def09…`（加载/空/错误重试、locale facets 筛选、`<mark>` 高亮白名单还原、回退显式未翻译徽标、分页与 URL 状态、键盘与 768px、浏览器禁直连引擎），fixture 离线模式诚实「未接入」不伪造结果。真实栈 `scripts/reader-search-query-core.mjs`（PG+RustFS+Meili+Core+Worker+Astro remote+Chrome）**10 PASS + 6 截图**：精确命中/高亮/facets/分页、**查询期 head 绑定**（停 Worker 激活新 head 期间陈旧 family 永不可见）、404 同形、503 恢复与完整浏览器旅程；core:integration **1984 响应 / 91 操作全覆盖**；根六项 + 四 smoke + `go test ./...` + 管理端双回归全部 exit 0；`P4-T005-audit.mjs` Ready/In Progress/Review/Done 四态 exit 0，历史 `P4-T004-audit.mjs` drift=1 如实双录未放宽。指标（P4-T006）、重建矩阵（P4-T007）、联合验收（P4-T008）未交付。证据 [P4-T005](../evidence/P4-T005.md)、[台账](../evidence/P4-T005-commands.json)、[自审](../evidence/P4-T005-review.md)。交付物按用户限制未 commit，未 push/merge/deploy，P4-EXIT 未放行。

2026-11-06：P4-T006 基础搜索指标 **Done / self_review_passed（自审，非独立审查）**，Owner ZCode (deepseek-v4.1-flash-eco)，基线 `6597103`（P4-T004/P4-T005 交付物按用户限制未 commit，本项以 sha256 pin 继承保护）。新 **ADR-031** 正式承接规则 10：零结果率 = 零结果检索次数/总检索次数，非空 `q` 的 200 才计数，400/401/404/503 与空 `q` 过滤不写明细也不进分母，管理端无可用 Space 的 200 空结果计入且零结果，零结果取响应最终 total，**分母为 0 不计算（不是 0%）**，明细保留 90 天、日聚合长期保留但聚合/调度/展示属 Phase 8（P8-T004/P8-T005），PV/UV/有帮助率本项不实现，热门搜索仍不渲染。新增 **additive 迁移 0028** `search_query_metrics`（surface CHECK 面隔离、`zero_result` 生成列；**28 份/73 表**；OpenAPI 0.30.0/91/59、事件 31/40、投影矩阵 17 条不变）；`search/metrics.go` + `core/search_metrics.go` 在两个查询面真实 200 落点 best-effort 写入（失败不影响搜索），`cmd/search-metrics-purge` 执行 90 天删除。真实栈 admin/reader 脚本各 **3 条指标 PASS**（管理 8 条明细/唯一零结果/过滤字段/空 q+404+503 零行；读者 head 绑定明细/503 零新增/埋点降级 200 不变/90 天边界删除），集成套件 `TestSearchMetricsIntegration` 覆盖空范围 200/拒绝零写/保留期；根六项 + 四 smoke + core:integration（1984/91/837）+ `go test ./...` + 双投影回归全部 exit 0；`P4-T006-audit.mjs` 四态 exit 0，历史 `P4-T004/T005-audit.mjs` exit 1 如实双录。**未交付**：聚合/Analytics/PV-UV/有帮助率/看板/热门搜索/清理调度/指标读取 API/受限站点运行时/独立复核。继承偏差：P4-T004 registry 行仍 Planned（证据 Done），未在本项修改，已写入 P4-T007 handoff。证据 [P4-T006](../evidence/P4-T006.md)、[台账](../evidence/P4-T006-commands.json)、[自审](../evidence/P4-T006-review.md)。交付物未 commit，未 push/merge/deploy，P4-EXIT 未放行。

2026-11-06：P4-T007 索引重建、事件重试与授权变更 **Done / self_review_passed（自审，非独立审查）**，Owner ZCode (deepseek-v4.1-flash-eco)，基线 `6597103`（P4-T004/T005/T006 交付物按 sha256 pin 继承保护）。**零生产代码/契约变更**（OpenAPI 0.30.0/91/59、cases 289、protocol 694、迁移 28/73、事件 31/40、投影矩阵 17 条不变），新 **ADR-030 Addendum** 冻结重建单元/幂等收敛/失败不删除/重复投递/死信/查询期授权与「陈旧索引永不授权」；三个真实栈脚本交付 M1–M14 矩阵：管理/读者重建幂等与陈旧键清理、读者候选构建零进入、引擎故障重建 exit 1 且旧索引/family 保留、跨投影索引不被触碰、重复投递零写入、崩溃窗口重放无重复结果、死信不可 claim + 重建恢复、Worker 冻结时撤权/重授权与停用立即生效且索引字节不变、拒绝路径零指标。真实栈失败全量入账（矩阵脚本 `filter=` 前缀/空转断言、body 提前消费、Docker 重启端口捕获、权限模式变更无事件、非空 q 污染 P4-T006 的 8 条指标计数）。registry 按调度方口径更正 P4-T004 行为 Done。验证：根六项 + 四 smoke + core:integration（1984/91/837）+ `go test ./...` + 四真实栈脚本全部 exit 0；`P4-T007-audit.mjs` 四态 exit 0，历史 `P4-T004/T005/T006-audit.mjs` exit 1 如实双录。证据 [P4-T007](../evidence/P4-T007.md)、[台账](../evidence/P4-T007-commands.json)、[自审](../evidence/P4-T007-review.md)。交付物按用户授权本地提交（`b75fc02` 继承批次、`4334dcb` 本项；不 push/merge/deploy），P4-EXIT 未放行，P4-T008 未启动。

- [P4-T005 — 读者搜索 API 与界面](P4-T005.md)
- [P4-T006 — 基础搜索指标](P4-T006.md)
- [P4-T007 — 索引重建、事件重试与授权变更](P4-T007.md)
- [P4-T008 — 首个文档闭环与搜索联合验收](P4-T008.md)

## Exit

[P4-EXIT](../GATES.md#p4-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。
