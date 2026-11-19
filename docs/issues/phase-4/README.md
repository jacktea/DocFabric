# Phase 4 — Search

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段原有 8 个 Issue，归为 2 个 Epic，退出后新增 1 个补修 Issue。进入阶段前逐个细化，不按此目录自动批量执行。状态始终以注册表为准。


P4-T001～P4-T008 与 P4-EXIT 均已 Done / self_review_passed（P4-EXIT 2026-11-07 判定，退出标准 1/2/3 均 Pass，零产品/契约变更；证据见 [P4-EXIT](../evidence/P4-EXIT.md)）。历史执行记录见 [归档](../../history/phase-status-notes.md#phase-4执行记录)。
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

2026-11-07：P4-T008 首个文档闭环与搜索联合验收 **Done / self_review_passed（自审，非独立审查）**，Owner ZCode (deepseek-v4.1-flash-eco)，基线 `285fd79`。**零生产代码/契约变更**（OpenAPI 0.30.0/91/59、cases 289、protocol 694、迁移 28/73、事件 31/40、投影矩阵 17 条不变）。新增 Go 联合套件 `TestSearchJointIntegration`（`suite:"search-joint"`，`pnpm core:integration` 启动 pinned Meilisearch）：在真实 PG/RustFS/Meilisearch 上以真实 HTTP 走完创建→WorkingCopy 保存→冻结 Revision→提审→批准→Site/来源/导航→快照+预览→Worker 构建→显式激活→`searchProject`+`searchSite`→第二修订二次激活→回滚→查询期权限裁剪/授权恢复→项目/站点重建→停用，并断言 WorkingCopy 双面隔离、未激活候选零检索、拒绝五字段零泄露、陈旧键删除与第二次 `deleted=0`。新增真实栈脚本 `scripts/search-joint-core.mjs`（真实 Worker 二进制 + Astro remote export + Chrome）12 条固定 PASS：双面检索/高亮、第二修订切换、回滚 head 绑定、Worker 冻结时撤权即时裁剪与索引不变、引擎停机 503+重建 exit 1 不删除、重启逐字节恢复、重建幂等、读者 `/search` 最终可见首个文档、停用 404/family 删除/零指标。`scripts/core-integration.mjs` 增加 Meilisearch server-only env、`SearchJoint` 白名单与 `searchJointCaptures` 断言。验证：根六项 + 四 smoke + core:integration（**2050 响应 / 91 操作 / 881 事件 / 82 manifest / 66 条 search-joint**）+ `go test ./...` + 五个真实栈脚本全部 exit 0；`P4-T008-audit.mjs` 四态 exit 0，历史 `P4-T004–T007-audit.mjs` exit 1 如实双录。证据 [P4-T008](../evidence/P4-T008.md)、[台账](../evidence/P4-T008-commands.json)、[自审](../evidence/P4-T008-review.md)、`logs/P4-T008/`。**Phase 4 8/8 Done**；仅准备 [P4-EXIT handoff](../handoffs/P4-EXIT-next-session.md)，P4-EXIT 未放行，未 push/merge/deploy。

- [P4-T005 — 读者搜索 API 与界面](P4-T005.md)
- [P4-T006 — 基础搜索指标](P4-T006.md)
- [P4-T007 — 索引重建、事件重试与授权变更](P4-T007.md)
- [P4-T008 — 首个文档闭环与搜索联合验收](P4-T008.md)
- [P4-T009 — 管理端搜索入口与文档结果跳转](P4-T009.md)（退出后补修）

## Exit

[P4-EXIT](../GATES.md#p4-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。
