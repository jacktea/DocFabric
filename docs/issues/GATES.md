# Phase Exit Gates

Gate 状态以 [registry.json](registry.json) 为准。每个 Gate 依赖该阶段全部 Issue；依赖 Done 只是必要条件，还需以下联合验证证据。Phase 9 Deferred，不设当前退出门禁。**九个 Gate 均已判定 Done / self_review_passed**（自审口径，证据见 [evidence](evidence/P0-EXIT.md)～[P8-EXIT](evidence/P8-EXIT.md) 及各 r2/复判记录）；此文件保留为验收责任与退出标准记录，新增批次不自动重开历史 Gate。

## P0-EXIT

Phase 0 — Architecture Bootstrap

### Exit Criteria

- [x] 全套正式 ADR、KDoc/Publication Schema 与 fixture、OpenAPI/代码生成和首批 Migration 均已交付。
- [x] Go Server/Worker/Admin/Renderer 及 PostgreSQL/RustFS（S3 兼容）/Meilisearch 按 README 可启动（沿用 T018 已批准的 MinIO 替代决定，见 ADR-002）。
- [x] 根 lint/test/build/validate-contracts、迁移 smoke 与跨端兼容验证有实际结果；十项规则已承接到契约，业务验证留后续。
- [x] CI 实际执行结果齐备（显式承接 [PHASE-0 Exit Criteria](../plans/PHASE-0.md#exit-criteria)）：[远端 run 39217290737](https://github.com/jacktea/DocFabric/actions/runs/39217290737)，精确 head `7ba49cca99fe72c18474f2c7237c66809a0e1fb7`，两个 job 均 success；首次失败与修复保留在补证据中。

### Evidence Record

- Owner / environment / baseline: Codex（GPT-6），2026-10-19；cwd `/Users/xiaogang/github/jacktea/DocFabric`；本轮干净基线 `codex/p0-t001-workspace@3606314c4241cda5f7c63efb9b6b64da5389d593`；CI 候选为上述精确 head，runner Ubuntu 24.04.5 / image ubuntu-24.04。
- Completed dependencies and review: 21 项依赖 Done 及原逐项退出证据均已复核；上一轮 Blocked 后，本轮经用户授权推送/CI，In Progress → Review → 单独自审通过 → Done / self_review_passed（自审，非独立审查）。
- Actual commands / cwd / exit codes: 上轮 frozen install、六项根检查、四 Docker smoke exit 0；本轮冷输出 Renderer 9/9、root lint/test exit 0；精确候选远端 frozen install/六项根检查/db:smoke success；完整账目见 [本轮命令](evidence/P0-EXIT-CI-commands.json)，cwd 同上。
- Evidence paths / limitations: [原逐项标准](evidence/P0-EXIT.md)、[本轮补证据](evidence/P0-EXIT-CI.md)、[远端元数据与日志](evidence/P0-EXIT-CI-run.json)、[固定实际基线审计](evidence/P0-EXIT-CI-audit.mjs)。首次 CI 的 Renderer 5 项失败已用测试前置实际构建修复；完整启停仍引用 T018/T019，不证明业务授权/并发/审核/搜索隔离/发布原子性。
- Gate review: **Done / self_review_passed**；精确候选 CI 通过后先 Review，再单独自审范围、全部差异、新文件、依赖/历史保护、失败修复、运行 SHA 与状态一致性，通过后放行 Architecture Bootstrap。业务验收留相应阶段；不自动启动 Phase 1，不合并或部署。下一候选仅准备 [P1-T001](handoffs/P1-T001-next-session.md)。

## P1-EXIT

Phase 1 — Knowledge Core

### Exit Criteria

- [x] 真实 API 完成项目/空间/文档保存、精确提审/批准/退回、历史与资源管理。
- [x] 基础四角色、继承/例外、并发/归档/默认版本和素材/Snippet 修订规则有正反例。
- [x] 正式 Contract、fixture 与真实服务一致；无 UI/发布/搜索完成的越界声明。

### Evidence Record

- Owner / environment / baseline: Gemini 4 Argon (High)，2026-10-20；cwd `/Users/xiaogang/github/jacktea/DocFabric`；干净开工基线 `codex/phase-1-knowledge-core@f15025588eab1224cb23ad8a0cd7125bbabaab95`；隔离 Docker PostgreSQL 17.2 与固定摘要 RustFS 1.0.3。
- Completed dependencies and review: `P0-EXIT` 及 `P1-T001`～`P1-T012` 全部 12 项依赖均已 Done，本轮由 Gemini 4 Argon (High) 完成跨模型独立复核（并受控补勾 `P1-T002`/`T003`/`T007`/`T009` 验收复选框及修正 `P1-T003` ADR-012 相对链接）；Planned → Ready → In Progress → Review → 单独自审通过 → Done / self_review_passed。
- Actual commands / cwd / exit codes: 开工前 `node docs/issues/evidence/P1-T012-audit.mjs`、根六项（`toolchain:check`/`lint`/`test`/`build`/`validate-contracts`/`codegen:check`）、`pnpm core:integration`（12 套套件、1260 条真实 HTTP 响应、49 操作、477 条实时事件与配对审计、18 来源/24 写操作）、`PGDATABASE=docfabric_migration_smoke pnpm db:smoke`（15 迁移/43 表）、`db:constraints`、`server:smoke`、`worker:smoke` 全部 exit 0；完整账目见 [P1-EXIT-commands.json](evidence/P1-EXIT-commands.json)。
- Evidence paths / limitations: [逐项门禁复核与判定证据](evidence/P1-EXIT.md)、[候选单独复核](evidence/P1-EXIT-review.md)、[命令台账](evidence/P1-EXIT-commands.json)、[固定实际基线审计](evidence/P1-EXIT-audit.mjs)。仅本地执行与提交，未推送或触发新 HEAD 远端 CI；Admin/Renderer 仍为离线 fixture，Worker 生产注册表仅 `outbox.probe`，无完整 UI、发布、搜索或完整 V1 完成声明。
- Gate review: **Done / self_review_passed**；候选提交 `65f11a598c1252572df60ff6e81472735e770a42` 经单独同模型复核通过后正式放行 Knowledge Core（对 P1-T001～T012 为跨模型独立复核，对本 Gate 材料自身为自审，非独立审查）。不自动启动 Phase 2，不推送/合并/部署；下一候选仅准备 [P2-T001](handoffs/P2-T001-next-session.md)。

## P2-EXIT

Phase 2 — Editor & Admin Foundation

### Exit Criteria

- [x] Hub/Space/文档/资源/设置接入真实 Core API，编辑保存、冲突恢复、提审审阅可复验。**Pass（第二轮，2026-10-22，S1～S4 修复后）**：Hub（`HttpProjectService` + 显式 Organization ID）、Space（`HttpSpaceService`）、素材库/选择器（`HttpAssetService`）、复用内容库/编辑器（`HttpSnippetService`）已从第一轮的 Fixture 默认切到真实 Core 默认并保留 `?demo=fixture`；真实 Core 浏览器新增 22 段 S1～S4 PASS。新发现 D1 登记为非阻断跟进项 S6（Space 结构页内嵌新建文档的凭证共享）。第一轮 Fail 记录保留在 [P2-EXIT.md](evidence/P2-EXIT.md)。
- [x] block-first、上下文导航、五类 Audience、Locale 与安全冲突语义符合设计（Locale 追加变体因 OpenAPI 缺口受控暂停，列入补充验收项 S5）。
- [x] 适用加载/空/错/无权、键盘焦点与响应式实测；概览中未开放的后续模块明确标记。

### Evidence Record

- Owner / environment / baseline: ZCode (DeepSeek Flash)，2026-10-22；cwd `/Users/xiaogang/github/jacktea/DocFabric`；干净基线 `codex/phase-2-editor-admin@20a26320731267ca86ca78e02d0e8b6721133c71`（S1～S4 修复的本地提交）；隔离 Docker PostgreSQL 17.2、RustFS、真实 Core 与 Playwright。第一轮判定基线 `5c53e470ed1e970a812ef05d1ede90ed7434dda7` 及其 Fail 记录保留在 [P2-EXIT.md](evidence/P2-EXIT.md)。
- Completed dependencies and review: `P1-EXIT` 与 `P2-T001`～`P2-T015` 全部 15 项依赖 Done / self_review_passed。本轮对 15 份证据与自审做跨模型证据复核，并对 S1～S4 修复做页面默认服务与真实浏览器断言抽查（本模型未参与实现）；对 Gate 材料自身为单独自审，非独立审查。判定：退出标准 1/2/3 均 Pass。
- Actual commands / cwd / exit codes: 准入 `P2-EXIT-remediation-audit.mjs` exit 0（42 个修复文件、1111 个历史文件保护）、`P2-T015-audit.mjs` exit 1 仅门禁条目预期漂移；根六项、`pnpm --dir apps/admin-web test`（126/126）、`node scripts/admin-editor-core.mjs`（47 段 PASS，其中 S1～S4 共 22 段；983 次请求/响应契约校验；第一次运行的 T015 UI-create 断言竞态如实登记后重跑 exit 0）、`node scripts/admin-web-screenshots.mjs`（95 项场景、72 张截图；第一次运行选择器竞态后重跑 exit 0）全部通过；截图重摄的 4 张 T015 PNG 与 report.json 已恢复 HEAD；完整账目见 [P2-EXIT-rejudgment-commands.json](evidence/P2-EXIT-rejudgment-commands.json)。
- Evidence paths / limitations: [第二轮逐条判定、模块矩阵与缺陷归属](evidence/P2-EXIT-rejudgment.md)、[第一轮失败记录](evidence/P2-EXIT.md)、[S1～S4 修复证据](evidence/P2-EXIT-remediation.md)、[固定基线审计](evidence/P2-EXIT-rejudgment-audit.mjs)。已登记限制：S5 Locale 契约缺口；S6/D1 Space 结构页内嵌新建文档的凭证共享；403 整页分支无真实触发场景；侧边栏静态计数；文档语言筛选演示键位/批量操作/客户端分页；Shell 项目名在连接前为 fixture 标签。截图不证明权限或发布原子性。
- Gate review: **Done / self_review_passed**；退出标准 1/2/3 均 Pass，S5/S6 为非阻断补充项。不启动 Phase 3，不推送/合并/部署；下一候选仅准备 [P3-T001](handoffs/P3-T001-next-session.md)。

## P3-EXIT

Phase 3 — Publishing

### Exit Criteria

- [x] 真实公开 Help Center 从精确已批准内容构建、预览、激活与历史制品回滚。**Pass（2026-10-30）**：`TestPublishingJointIntegration` 现场复跑（编校批准→解析→Audience 门禁→快照→预览→Worker 构建→显式激活→匿名读取→精确修订冻结→故障重试→二激活→制品回滚）+ `site-reader-core.mjs` 14 PASS 段（Astro 真实远程导出 + 无头浏览器 + 旧制品字节不变 + 回滚复用历史制品）。
- [x] 来源去重、Locale 缺失/回退、Audience 风险确认、站点负责人授权、归档/停用均验证。**Pass（2026-10-30）**：去重 raw vs deduped 双套件计数断言；逐语言六桶/回退徽标；风险确认门禁 422→201（仅管理员、集合完全相等、失效派生）；viewer 403 全链 12 处/负责人准入/跨组织掩蔽/令牌主体绑定；Space 排除+告警、Project 保站+新构建 409、停用同形 404 先于存储（删制品实测）。
- [x] 固定依赖与原子激活在失败/重试/并发下保持，旧 Publication 不被编辑/批准/替换素材追写。**Pass（2026-10-30)**：`publications_immutable` 触发器拒绝可信 SQL；失败构建零 head/制品变化、显式重试、耗尽原子 BUILD_INTERRUPTED；并发单胜/A→B→A generation/令牌跨主体 409；批准/替换后旧 manifest 与制品字节不变；回滚复用历史 ZIP 不重建。

### Evidence Record

- Owner / environment / baseline: ZCode (GLM-5.3)，2026-10-30；cwd `/Users/xiaogang/github/jacktea/DocFabric`；干净基线 `codex/phase-3-publishing@28d59fb35e7de31575b971977a9379043172f8c0`（P3-T014 关闭提交）；Docker 一次性 PostgreSQL/RustFS 由脚本自含。
- Completed dependencies and review: `P1-EXIT`/`P2-EXIT` 与 `P3-T001`～`P3-T014` 全部 14 项依赖 Done / self_review_passed（registry + 证据文件复核）；开工基线 `P3-T014-audit.mjs` exit 0（13 changed / 1665 protected / 89 操作 / 26 迁移）。更早 P3 固定审计被后续合法交付取代，失败属预期不作阻塞。
- Actual commands / cwd / exit codes: 现场 HEAD 复跑全部通过——根六项（Go PATH `$HOME/.go/go1.25.5/bin`；toolchain:check 首跑 exit 1 为环境 PATH 失败，`bash -c` 重跑 exit 0，如实双录）、admin-web test **227/227** + build、四 smoke、`core:integration` **1975 真实响应 / 89 操作 / 110 联合条目 / 78 manifest valid / 831 事件**、`site-reader-core.mjs` 14 PASS 段 / 183 交换、`admin-sites-core.mjs` 全段 PASS / 629+ 交换；独立日志 `logs/P3-EXIT/`、台账分配/回写加锁、无超时判过。完整账目见 [P3-EXIT-commands.json](evidence/P3-EXIT-commands.json)。
- Evidence paths / limitations: [逐项判定证据](evidence/P3-EXIT.md)、[命令台账](evidence/P3-EXIT-commands.json)、[固定基线审计](evidence/P3-EXIT-audit.mjs)（8 changed / 1674 protected / 26 迁移 / 89 操作）。如实登记限制：Phase 4～8 能力保持未开放态不在本 Gate 范围；`db-smoke.mjs` PASS 文案滞后 "66 tables"（真实断言验 71 通过）为观感项留待后续任务；截图不证明权限/原子性；自审为同模型单独自审非独立审查。
- Gate review: **Done / self_review_passed（自审，非独立审查）**；退出标准 1/2/3 均 Pass。不自动启动 Phase 4，不 push/merge/deploy；下一候选仅准备 [P4-T001](handoffs/P4-T001-next-session.md)。

## P4-EXIT

Phase 4 — Search

### Exit Criteria

- [x] 管理全状态按权搜索与读者 Active Publication 搜索物理隔离，拒绝路径无标题/计数泄露。**Pass（2026-11-07）**：`search-projection-contract.mjs` 输出两索引 `docfabric_admin_v1`/`docfabric_reader_v1`、31/40、浏览器 0 违规、矩阵 17 条；`admin-search-core.mjs` 跨投影互拒；Worker 冻结时撤权/停用即时生效且索引逐字节不变（admin-query 14 PASS / reader-core 17 PASS / joint 12 PASS）；拒绝 body 恰 `code,status,title,traceId,type` 五字段零标题/片段/高亮/facets/计数（Go 联合套件 + Node `assertDenialShape`）。
- [x] 真实索引在编辑/授权变化/激活/回滚/重建后符合查询范围，中文与适用过滤/分页正确。**Pass（2026-11-07）**：现场复跑 `admin-search-query-core.mjs`（中文 `<mark>`、四编校态、facets、分页、撤权/重授权、503、拒绝零指标）与 `reader-search-query-core.mjs`（英/中文精确修订、locale facets、查询期 head 绑定、回滚、WorkingCopy 零影响、404 同形、浏览器旅程）；`admin-search-core.mjs`/`reader-search-core.mjs` 重建幂等、失败不删除、陈旧键清理、跨投影不触碰；`worker:smoke` 复核 retry/死信/并发 claim。
- [x] 创建 → 编辑保存 → 提审批准 → 构建预览 → 激活 → 读者检索联合通过；仅认定首个文档业务闭环。**Pass（2026-11-07）**：`scripts/search-joint-core.mjs` 12 条固定 PASS（真实 PG+RustFS+Meili+Core+Worker+Astro+Chrome，含第二修订/回滚/引擎停机/重建/读者 `/search`/撤权停用）；`TestSearchJointIntegration` 66 条 LIVE_CONTRACT 在同一闭环上断言；`pnpm core:integration` 2050 响应/91 操作/881 事件/82 manifest。

### Evidence Record

- Owner / environment / baseline: ZCode (deepseek-v4.1-flash-eco)，2026-11-07；cwd `/Users/xiaogang/github/jacktea/DocFabric`；基线 `codex/phase-4-search@285fd790defe37ddb11d5f54782dffab3e2fe167`（P4-T004～T008 交付为本地工作树/本地提交）；Docker 一次性 PostgreSQL/RustFS/Meilisearch 由脚本自含（compose 固定 digest）；Go 固定 `$HOME/.go/go1.25.5/bin`。
- Completed dependencies and review: `P4-T001`～`P4-T008` 全部 8 项 Done / self_review_passed，P3-EXIT Done（registry + 证据复核）；准入 `P4-EXIT-audit.mjs` Ready/In Progress 态 exit 0（19 changed / 2029 protected / 9 条 P4-T008 sha256 pin / 28 迁移 / 91 操作），P4-T008 交付按工作树 pin 冻结未改写；历史 `P4-T004`～`P4-T008-audit.mjs` exit 1 属冻结基线漂移，如实双录未放宽。
- Actual commands / cwd / exit codes: 现场复跑全部通过——根六项（toolchain:check/lint/test/build/validate-contracts/codegen:check）、`search-projection-contract.mjs`、四 smoke（db 28 迁移/73 表、constraints fresh+upgrade、server、worker）、`core:integration`（2050 响应 / 91 操作 / 881 事件 / 82 manifest / 66 joint）、`cd backend && go test ./...`、五个真实栈脚本（joint 12 PASS、admin-core 12 PASS、reader-core 17 PASS、admin-query 14 PASS、reader-query 16 PASS）全部 exit 0；`P4-EXIT-audit.mjs` 四态加命令后复跑 exit 0。独立日志 `logs/P4-EXIT/`，完整账目见 [P4-EXIT-commands.json](evidence/P4-EXIT-commands.json)。
- Evidence paths / limitations: [逐条判定证据](evidence/P4-EXIT.md)、[命令台账](evidence/P4-EXIT-commands.json)、[固定基线审计](evidence/P4-EXIT-audit.mjs)。如实登记限制：独立复核未发生（同模型自审）；FAQ/API/受限站点/治理/Phase 9 与完整 V1 不在本 Gate；并发重复投递、重建运行中写入、站点重新激活、完整视觉回归未验证；Go 联合套件不启动 claim 循环（由 worker:smoke 与真实 Worker 脚本覆盖）；截图不证明权限/原子性。
- Gate review: **Done / self_review_passed（自审，非独立审查）**；退出标准 1/2/3 均 Pass。不自动启动 Phase 5，不 push/merge/deploy；下一候选仅准备 [P5-T001](handoffs/P5-T001-next-session.md)。

## P5-EXIT

Phase 5 — FAQ

### Exit Criteria

- [x] Project FAQ 的普通分类/未分类、编辑保存/精确编校和文档引用通过。
- [x] FAQ 独立来源发布、分类页与搜索属于同一 Publication；管理/读者隔离。
- [x] 旧 Publication 与草稿隔离，FAQ 扩展不破坏文档闭环。

### Evidence Record

- Owner / environment / baseline: Codex，macOS arm64，`codex/phase-5-faq` @ `e9c1193b608a81be54affeaeab491232c09249a9` 加 P5-T004/T005 未提交交付。隔离源码副本和一次性真实栈复跑。
- Completed dependencies and review: P4-EXIT 与 P5-T001～T005 已 Done，逐项复核证据后登记 Planned → Ready → In Progress → Review → Done。
- 退出标准 1 **Pass**。真实 FAQ 编辑/分类/权限与文档引用、精确修订和真实 412 后重存。[管理走查](evidence/P5-EXIT-admin-report.json)
- 退出标准 2 **Pass**。独立来源与精确 Worker 制品，分类页和检索同一 head；草稿只在管理侧命中；活跃 head 切换及 404/503 拒绝。[FAQ 读者走查](evidence/P5-EXIT-reader-faq-report.json) · [联合证据](evidence/P5-EXIT.md)
- 退出标准 3 **Pass**。旧快照、payload 与制品字节保持，文档发布/回滚/授权/检索复跑。[文档闭环](evidence/logs/P5-EXIT/search-joint-core-rerun.log)
- Actual commands / cwd / exit codes: 指定命令均有通过记录，保留首轮失败。[命令台账](evidence/P5-EXIT-commands.json)
- Evidence paths / limitations: [完整证据](evidence/P5-EXIT.md) · [范围审计](evidence/P5-EXIT-audit.mjs)。静态导出文件的线上撤回、非 Chromium 和受限站点运行时未实测。
- Gate review: **Done / self_review_passed（自审）**。[复核记录](evidence/P5-EXIT-review.md) · [P6-T001 规格准备提示词](handoffs/P6-T001-next-session.md)

## P6-EXIT

Phase 6 — Developer Portal / OpenAPI

### Exit Criteria

- [x] API 导入/验证/取消/错误定位及独立不可变 DefinitionRevision 通过。
- [x] Operations/Schemas/Security 语义、代码示例、摘要与同修订差异计数一致。
- [x] Developer Portal 与搜索固定同一 Publication/API Revision，导入不改线上；无效定义不参与发布。

### Evidence Record

- Owner / environment / baseline: Codex（DeepSeek-V4.1-Flash），macOS arm64，`codex/phase-6-developer-portal` @ `301b4fe`；Go 1.25.5、Node 24.12.0、pnpm 10.27.0、一次性 PostgreSQL/RustFS/Meilisearch。
- Completed dependencies and review: P6-T001～P6-T007 均 Done / self_review_passed；本门禁为**自审，非独立审查**。
- 退出标准 1 **Pass**：Definition/Revision 权限、归档、幂等、import/preflight、阻塞 422 无修订号空洞、line/column，以及零修订删除 204 / 有修订 409 `API_DEFINITION_HAS_REVISIONS` 通过。
- 退出标准 2 **Pass**：0.40.0 只读派生契约的 Operations/Schemas/Security、四语言示例、摘要/差值一致性通过；端点级 diff 为 P6-T003 已记录 limitation。
- 退出标准 3 **Pass**：真实栈固定 r1、r2 导入不改线上、激活/回滚切换、无效/归档排除、跨站零泄露与 503 通过；`api-search-core.mjs` 连续 3 次完整 15 PASS。
- Actual commands / cwd / exit codes: cwd `/Users/xiaogang/github/jacktea/DocFabric`；r4 日志见 `evidence/logs/P6-EXIT-r4/`。0.40.0 / 120 操作 / cases 370 / protocol 893 / 40 source kinds / 54 mutation operations / 34 迁移 / 91 表 / 投影 42 条（22/20）。toolchain:check、codegen:check、validate-contracts、lint、test、build、db:smoke、db:constraints、server:smoke、worker:smoke、core:integration（2332 响应、120 操作、88 manifest、1006 事件）、搜索投影/Publication fixture、`api-search-core.mjs`（3 次）、`developer-portal-core.mjs` 均 exit 0。
- Evidence paths / limitations: [完整证据](evidence/P6-EXIT.md)。未覆盖：payload 不可变触发器未进 `db:constraints`；P6-T003 owner/team 占位；非 Chromium/屏幕阅读器；交换计数随构建轮询波动。
- **删除能力复判**：`301b4fe` 的 additive `deleteApiDefinition` 仅允许删除零 Revision 定义；任何有 Revision 的定义返回 409，必须归档。该规则见 ADR-035 2026-11-08 修正案，不削弱修订不可变：被 Publication 固定引用的定义必然有 Revision，因此永不可删。三项退出标准不受影响。
- Gate review: **Done / self_review_passed（自审，非独立审查）**。删除能力补充后复判维持通过，无剩余阻塞项；不自动部署/发布，不自动进入 Phase 7。

## P7-EXIT

Phase 7 — Internal Knowledge & Access

### Exit Criteria

- [x] Team/直接/继承/Document 例外的有效权限与最后管理员保护通过。**Pass（2026-11-09）**：真实栈联合脚本 A1–A11（多来源叠加、Space restricted、Document custom、组织准入不产生 Project 角色、双向来源独立、Team-only、最后直接/Team/组织管理员 409、组织成员移除级联），`core:integration` 权限/成员套件同步通过。
- [x] OIDC、Private Site SSR/Hybrid 的登录/过期/授权/403 可复验，拒绝页无泄露。**Pass（2026-11-09 r2）**：B0–B7、E1–E2 覆盖 authorize/callback/session/logout、未绑定/撤权/过期/撤销/state 重放/`returnTo` 白名单、受限 401/403/200、零泄露、`no-store`/`Vary`、Chromium SSO/390px。受限 Publication 本轮由官方 `createSitePublication`（`accessMode: restricted`）创建，经真实 Worker 构建/激活；manifest `site.access.mode=restricted`、无授权性 policy，Publication V1 校验通过。
- [x] 受限查询和权限收回验证通过；四角色/发布授权与公开 Audience 分类分离。**Pass（2026-11-09 r2）**：C1–C4、D1–D3；restricted activation/rollback comparison 通过 OpenAPI 0.46.0 正式 Schema；`reader-search-query-core.mjs` 16 条 PASS（head 绑定、回滚、WorkingCopy 隔离、503、拒绝零泄露、浏览器旅程）。

### Evidence Record

- Owner / environment / baseline: DeepSeek-V4.1-Flash，macOS arm64，`codex/phase-7-internal-knowledge-access` @ `3987d9b` 加 P7-T007 工作树交付；Go 1.25.5（默认 shell 1.26.10 已保留失败日志并固定复跑）、Node 24.12.0、pnpm 10.27.0、Docker 29.4.0；一次性 PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker + stub OIDC IdP + Astro private SSR + Chromium。本门禁为**自审，非独立审查**。
- Completed dependencies and review: P4-EXIT、P5-EXIT、P6-EXIT 均 Done；P7-T001～P7-T007 均 Done / self_review_passed；逐项复核 Issue Execution Record、独立证据、Limitations 与现场日志，不引用 Issue 状态作为 Gate 通过依据。第一轮 Blocked 记录保留在 [P7-EXIT.md](evidence/P7-EXIT.md)，r2 证据见 [P7-EXIT-r2.md](evidence/P7-EXIT-r2.md)。
- Actual commands / cwd / exit codes: cwd `/Users/xiaogang/github/jacktea/DocFabric`；`pnpm toolchain:check`/`codegen:check`/`validate-contracts`（固定 Go 1.25.5）/`lint`/`test`/`build`/`db:smoke`（36 迁移/99 表）/`db:constraints`/`server:smoke`/`worker:smoke`/`core:integration`（2478 响应/141 操作/1026 事件/40 来源/54 写操作/93 manifest）/`node scripts/identity-access-joint-core.mjs`（A1–A11、B0–B7、C1–C4、D1–D3、E1–E2 全 PASS，274 次合同校验交换；官方 restricted Publication）/`node docs/issues/evidence/P7-T006-ui-check.mjs`/`node scripts/reader-search-query-core.mjs`（16 PASS）均 exit 0；默认 Go 下第一轮 `validate-contracts` exit 1 已作为环境失败保留。r2 日志 `evidence/logs/P7-EXIT-r2/`，台账 [P7-EXIT-r2-commands.json](evidence/P7-EXIT-r2-commands.json)。
- Evidence paths / limitations: [r2 完整证据](evidence/P7-EXIT-r2.md)、[第一轮记录](evidence/P7-EXIT.md)。未验证：真实企业 IdP、生产反代/TLS/CDN、非 Chromium/屏幕阅读器；管理端权限/身份页为 fixture 状态映射，截图不证明权限；`reader-search-query-core.mjs` 的 restricted head 仍为 P7-T005 合成 head，仅作搜索授权回归，官方发布路径由联合脚本 C1–C4 与 Go 集成测试覆盖。历史截图已恢复，重跑图另存 `P7-EXIT-r2-private-search.png`。
- **第一轮 Blocked 项（已关闭，保留历史）**：
  1. restricted Publication 无产品发布路径 —— P7-T007 关闭：官方快照接受 `public|restricted`、manifest 写入实际 mode、Publication V1 方案 A 允许无 policy 的 restricted、真实 Worker 构建/激活；predecessor 422 断言改为 201。
  2. `RollbackPolicy.access.mode` 仅 `public` —— P7-T007 关闭：OpenAPI 0.46.0 `enum: [public, restricted]`、codegen/fixtures 同步、联合脚本与 `core:integration` 全量合同校验。
- Gate review: **Done / self_review_passed（自审，非独立审查）**。标准 1/2/3 均 Pass，两项阻塞项关闭，无剩余阻塞项；Phase 8 不自动启动，不自动部署/发布。
- Post-exit extension (2026-11-09): P7-E03 的 P7-T008/P7-T009 在同一分支 Done / self_review_passed（自审），新增本地账号/密码登录/Organization-scoped session、成员账号生命周期与组织范围 API 令牌；它们不改变 T001–T007 的既有判定，也不重开本 Gate。OpenAPI 0.47.0 / 150 操作 / 37 迁移 / 101 表；证据 [P7-T008](evidence/P7-T008.md)、[P7-T009](evidence/P7-T009.md)。

## P8-EXIT

Phase 8 — Governance & Analytics

### Exit Criteria

- [x] P5-EXIT、P6-EXIT、P7-EXIT 及本阶段任务已 Done，治理标记/坏链上下文不改历史与当前 Publication。
- [x] 访问/反馈/搜索指标按冻结口径及保留期验证，展示与聚合计数自洽。
- [x] 逐项回填 TRACEABILITY 的 52 个原型及 10 项规则的运行证据，汇总功能、权限、并发、发布原子性、回滚、可访问性与响应式；未通过项明确列出，不带缺口声称完整 V1 可发布。

### Evidence Record

- Owner / environment / baseline: Codex，2026-11-15（Asia/Shanghai），本地隔离环境；`codex/phase-7-internal-knowledge-access@2462ffd47ad1224e646a385044b51e1b57018368`，认领前暂存区为空。
- Completed dependencies and review: P4-EXIT 至 P7-EXIT 和 P8-T001～T006 的 Done 记录已核对；单独授权后 Ready → In Progress。
- Actual commands / cwd / exit codes: [实际命令台账](evidence/P8-EXIT-commands.json)。Core / Chromium、受限 SSR、Reader 跨域及保留期均通过；根 lint 1、根 TypeScript 2。
- Evidence paths / limitations: [逐项判定和缺口](evidence/P8-EXIT.md)、[52 模板与 10 条规则追溯](TRACEABILITY.md)。
- Gate review: **Done / self_review_passed（自审）**。先登记 Review，后复核三项标准、报告、证据、失败项和暂存差异。三项均 Pass，本地 Phase 8 退出。
- 2026-11-15 V1 发布准备复核：候选 `fdd941bb20530bad8b3d493370bacb89498baaff`，**Done / self_review_passed（自审）**，判定为 **V1 未就绪**。 [复核证据](evidence/P8-EXIT-release-readiness.md) · [命令台账](evidence/P8-EXIT-release-commands.json)
- 2026-11-17 V1 发布就绪复判 r2：Owner Codex，候选 `3a644e8a6d29431dd7162282d632c9c728d1a04e`，已从 Review 完成单独自审，**Done / self_review_passed**，判定 **V1 未就绪**。 [复判报告](evidence/P8-EXIT-release-readiness-r2.md) · [命令台账](evidence/P8-EXIT-release-r2-commands.json)
- 2026-12-13 P8-T026 V1 发布就绪复判：Owner ZCode 子代理（`deepseek-v4.1-flash-eco`），候选 `codex/p8-t026` @ `a89686c8`（验收代码 `73fbc35d`，其后仅证据/测试隔离提交），**Done / self_review_passed（自审）**，判定 **V1 未就绪**。两轮真实隔离全栈各 `19` checks 全过、`10/10` 根门禁；未 ready 仅因 P8-EXIT r2 的 Portal 公开制品 `siteId` 与素材目录窗口两项残余未关闭。 [复判证据](evidence/P8-T026.md) · [两轮报告](evidence/P8-T026-report.json) · [门禁台账](evidence/P8-T026-gates.json)
- 2026-12-13 V1 发布就绪复判 r3：Owner Codex，基线 `codex/perf-bugfix` @ `5f175db0` 叠加本次最小修复与口径对齐，**Done / self_review_passed（自审）**，判定 **`not_ready`**。素材目录切换原件竞态与 `ready` SVG 误读已修复（`@docfabric/admin-web` 837/837、`asset-viewer-core` 适配两轮 36/36 + 10 轮 SVG CDP 0 残留/0 ready `/content`），`P6-T006` 与 [ADR-047](../adr/ADR-047-analytics-events-retention.md) 已完成同源 `_gateway/analytics` 零 `siteId` 与 `export` 模式 `data-reader-analytics-config` 设计例外对齐并双模式实测落库，Clean Worktree 冷安装与主仓 `10/10` 根门禁全绿、`pnpm console:embed` 已刷新；保留 `not_ready` 仅因严格不放宽既有断言时，`export` 模式 `developer-portal-core.adr056` 行 616 仍退出 `1` 及原版 pre-`ADR-056` 脚本因 `Collection` 退役退出 `1`。 [复判报告 r3](evidence/P8-EXIT-release-readiness-r3.md) · [门禁台账 r3](evidence/P8-EXIT-release-readiness-r3-gates.json) · [下步交接](handoffs/V1-merge-and-release-next-session.md)
- 2026-12-13 V1 发布就绪复判 r4：Owner ZCode（GLM-5.4），基线 `codex/perf-bugfix` @ `1160cd37`（仅同步两套历史验收脚本与 ADR-047 一处表述，产品代码未变），**Done / self_review_passed（自审）**，判定 **`ready`**。经用户授权把 `scripts/developer-portal-core.mjs` 与 `scripts/asset-viewer-core.mjs` 同步到 ADR-056 与 ADR-047 例外；一次性隔离容器各实跑一轮均退出 `0`（Portal 12 条 PASS，含默认 Multi-Site 6 路由 + 2 脚本零 `siteId` / `coreBaseUrl`；素材 36/36，第 22 步零原件断言未改），`lint` 退出 `0`。10/10 根门禁本次未重跑（用户确认；根门禁不执行这两套脚本，产品代码自 r3 未变，沿用 r3 台账）。 [复判报告 r4](evidence/P8-EXIT-release-readiness-r4.md) · [台账 r4](evidence/P8-EXIT-release-readiness-r4-gates.json) · [下步交接](handoffs/V1-merge-to-main-next-session.md)
